"""Pure readiness checks shared by the physical workflow worker and its tests."""
import math
import os


def route_segment_end(steps, start):
    """Group only MOVE points from the same FOLLOW_ROUTE occurrence, never plain MOVE/WAIT."""
    params = steps[start].get('params') or {}
    source = params.get('source_route_step_id') or params.get('source_route_id')
    if steps[start]['type'] != 'MOVE' or not source:
        return start
    end = start
    while end < len(steps):
        step, p = steps[end], steps[end].get('params') or {}
        if step['type'] != 'MOVE' or (p.get('source_route_step_id') or p.get('source_route_id')) != source:
            break
        end += 1
        if p.get('next_step_id'):
            break
    return end


def route_pose_targets(steps):
    """Intermediate poses point along the route; only its final pose keeps endpoint yaw."""
    targets = [dict(step['params']) for step in steps]
    for index, target in enumerate(targets[:-1]):
        for following in targets[index + 1:]:
            dx = following['target_x'] - target['target_x']
            dy = following['target_y'] - target['target_y']
            if math.hypot(dx, dy) > 1e-6:
                target['target_yaw'] = math.atan2(dy, dx)
                break
    return targets


def route_rejoin_xy(targets, robot):
    """Project onto the interrupted segment only, even on overlapping return legs."""
    x, y = targets[0]['target_x'], targets[0]['target_y']
    if len(targets) == 1:
        return x, y
    dx, dy = targets[1]['target_x'] - x, targets[1]['target_y'] - y
    length_sq = dx * dx + dy * dy
    if length_sq < 1e-12:
        return x, y
    t = ((robot[0] - x) * dx + (robot[1] - y) * dy) / length_sq
    t = max(0.0, min(1.0, t))
    return x + t * dx, y + t * dy


def route_window_end(targets, start, robot, clearance=0.35):
    """Avoid a final pose already encountered earlier in a closed/repeated route.

    Nav2's Jazzy goal checker only knows the final XY/yaw, not route progress.
    Extend this window before its end is reached, using action preemption.
    """
    for end in range(len(targets), start, -1):
        last = targets[end - 1]
        x, y = last['target_x'], last['target_y']
        if math.hypot(x - robot[0], y - robot[1]) <= clearance:
            continue
        if all(math.hypot(x - p['target_x'], y - p['target_y']) > clearance
               for p in targets[start:end - 1]):
            return end
    return start


def readiness_reason(localization, loc_at, health, health_at, map_id, now):
    if not loc_at or now - loc_at > 3:
        return 'Không có trạng thái định vị mới.'
    if localization.get('map') != map_id:
        return WRONG_MAP_REASON
    if localization.get('state') != 'LOCALIZED':
        return localization.get('reason') or 'Robot chưa định vị hoặc đã mất định vị.'
    if localization.get('motion_allowed') is False or localization.get('relocalizing'):
        return 'Xe đang dừng để xác minh lại vị trí bằng LiDAR.'
    if not health_at or now - health_at > 3:
        return HEALTH_UNAVAILABLE_REASON
    if not health.get('pi_ws_connected') or not health.get('lidar_live'):
        return LIDAR_UNAVAILABLE_REASON
    # Khi ESP32 offline nhung cau ROS 2 da bat LiDAR scan-to-scan odometry fallback,
    # cho phep Workflow chay thuan LiDAR (chi chan neu co loi encoder phan cung that).
    if health.get('encoder_fault'):
        return health['encoder_fault']
    if health.get('lidar_odom_active') is True:
        return None
    if health.get('encoder_valid') is not True:
        return health.get('encoder_fault') or 'Encoder chưa được xác nhận hợp lệ.'
    age = health.get('last_encoder_age_sec')
    if not isinstance(age, (int, float)) or not math.isfinite(age) or not 0 <= age <= MAX_ENCODER_AGE_SEC:
        return 'Dữ liệu encoder đã cũ.'
    return None


MAX_ENCODER_AGE_SEC = float(os.getenv('HCROBOT_MAX_ENCODER_AGE_SEC', '1.5'))
WRONG_MAP_REASON = 'Map đang định vị không khớp map của workflow.'
HEALTH_UNAVAILABLE_REASON = 'Mất dữ liệu sức khỏe robot.'
LIDAR_UNAVAILABLE_REASON = 'Pi hoặc LiDAR không sẵn sàng.'
WAITABLE_PATH_HEALTH_REASONS = (HEALTH_UNAVAILABLE_REASON, LIDAR_UNAVAILABLE_REASON)
READINESS_GRACE_SEC = 2.0
WORKFLOW_READINESS_GRACE_SEC = float(os.getenv('HCROBOT_READINESS_GRACE_SEC', '6.0'))
# Allow the manager's cooldown, global search and final AMCL confirmation.
RELOCALIZE_WAIT_TIMEOUT_SEC = float(os.getenv('HCROBOT_RELOCALIZE_WAIT_SEC', '75.0'))
MAX_RELOCALIZE_RETRIES = int(os.getenv('HCROBOT_MAX_RELOCALIZE_RETRIES', '3'))


def is_auto_relocalizing(localization, loc_at, map_id, now, *, max_age_sec=3.0):
    """True when localization_manager lost lock and is actively auto-relocalizing on the same map.

    Returns False on UNLOCALIZED (failed/ambiguous/excessive-spin), wrong map, stale telemetry,
    or when state is LOCALIZED (so external E-Stop / manual cancel is never mistaken for relocalization).
    """
    if not loc_at or now - loc_at > max_age_sec:
        return False
    if not isinstance(localization, dict) or localization.get('map') != map_id:
        return False
    state = localization.get('state')
    if state == 'LOCALIZATION_LOST':
        return bool(localization.get('auto_relocalize'))
    return state == 'LOCALIZING' and localization.get('relocalizing') is True


class ReadinessDebouncer:
    """Không hủy cả lượt chạy vì lỗi thoáng qua (encoder trễ một gói, định vị chập chờn khi quay).

    Chỉ trả lý do khi xe "không sẵn sàng" LIÊN TỤC quá grace_sec (đổi loại lỗi vẫn tính tiếp).
    Trong lúc chờ: bridge vẫn chặn motor khi encoder lỗi, Pi vẫn chặn theo sonar, local
    costmap (khung odom) vẫn tránh vật cản. Sai map thì báo ngay, không chờ.
    """

    def __init__(self, grace_sec=READINESS_GRACE_SEC):
        self.grace_sec = grace_sec
        self.since = None

    def update(self, reason, now):
        if not reason:
            self.since = None
            return None
        if reason == WRONG_MAP_REASON:
            return reason
        if self.since is None:
            self.since = now
        return reason if now - self.since >= self.grace_sec else None


def goal_cell_allowed(grid, x, y):
    info = grid.info
    q = info.origin.orientation
    yaw = math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y*q.y + q.z*q.z))
    dx, dy = x - info.origin.position.x, y - info.origin.position.y
    gx = math.floor((math.cos(yaw)*dx + math.sin(yaw)*dy) / info.resolution)
    gy = math.floor((-math.sin(yaw)*dx + math.cos(yaw)*dy) / info.resolution)
    if not 0 <= gx < info.width or not 0 <= gy < info.height:
        return False
    return 0 <= grid.data[gy * info.width + gx] < 100
