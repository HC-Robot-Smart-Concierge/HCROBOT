"""Wait for a blocked drawn route; after 30 seconds try to back up / turn and drive around the obstacle.

The controller's collision check and the Pi's sonar/LiDAR brake stay active on the detour.
"""
import math
import time

from obstacle_detour import front_obstacle_blocked, plan_detour

DETOUR_AFTER_SEC = 30.0
DETOUR_RETRY_SEC = 5.0
MAX_DETOUR_RETRY_SEC = 30.0
DETOUR_TIMEOUT_SEC = 60.0
REJOIN_TOLERANCE_M = 0.30
SONAR_KEEPALIVE_SEC = 1.0
STATUS_SUCCEEDED, STATUS_CANCELED = 4, 5
ESCAPE_BACKUP_M = 0.15
ESCAPE_TURN_RAD = math.radians(30)
ESCAPE_MARGIN_CM = 2.0


DEFAULT_LIDAR_ESCAPE_THRESHOLDS = {
    'front': 28.0,
    'backward': 22.0,
    'left': 18.0,
    'right': 18.0,
}


def _open_side(gaps, thresholds):
    if any(gaps.get(side) is None or thresholds.get(side) is None for side in ('left', 'right')):
        return None
    side = 'left' if gaps['left'] > gaps['right'] else 'right'
    return side if gaps[side] > thresholds[side] + ESCAPE_MARGIN_CM else None


class ObstacleDetourMixin:
    detour_at = None            # when the current blockage may be driven round
    detour_tried = False
    detour_retry_sec = DETOUR_RETRY_SEC
    turn_escape_tried = False
    front_escape_tried = False
    stuck_notified = False
    sonar_requested_at = -math.inf

    def _sonar(self):
        fresh = self.health_at and time.monotonic() - self.health_at <= 3
        return self.health.get('pi_sonar') if fresh else None

    def _front_obstacle_blocked(self):
        lidar_front = None
        scan_age = self.health.get('last_scan_age_sec')
        if scan_age is not None and scan_age + time.monotonic() - self.health_at <= 1.5:
            lidar_front = (self.health.get('lidar_clearances_cm') or {}).get('front')
        return front_obstacle_blocked(self._sonar(), lidar_front,
                                      fallback_limit_cm=DEFAULT_LIDAR_ESCAPE_THRESHOLDS['front'])

    def _keep_sonar_alive(self):
        """The Pi stops reporting sonar 10 s after its last command; ask while standing still."""
        now = time.monotonic()
        if now - self.sonar_requested_at >= SONAR_KEEPALIVE_SEC:
            self.sonar_requested_at = now
            self.request_sonar()

    def _mark_blocked(self):
        if self.detour_at is None:
            self.detour_at = time.monotonic() + DETOUR_AFTER_SEC
            self.detour_tried = False

    def _clear_blocked(self):
        self.detour_at, self.detour_tried = None, False
        self.detour_retry_sec = DETOUR_RETRY_SEC
        self.turn_escape_tried = False
        self.front_escape_tried = False
        self.stuck_notified = False

    def _emit_stuck_once(self, message):
        if self.stuck_notified:
            return
        self.stuck_notified = True
        self.emit('ROBOT_STUCK', message)

    def _escape_readings(self):
        received_age = time.monotonic() - self.health_at
        scan_age = self.health.get('last_scan_age_sec')
        if scan_age is None or scan_age + received_age > 1.5:
            return None
        lidar = self.health.get('lidar_clearances_cm') or {}
        snapshot = self._sonar()
        if snapshot is None:
            # Fallback thuần LiDAR khi ESP32 (siêu âm) mất kết nối
            if not self.health.get('lidar_odom_active'):
                return None
            gaps = {side: lidar[side] for side in ('left', 'right', 'rear') if lidar.get(side) is not None}
            if not gaps:
                return None
            return gaps, dict(DEFAULT_LIDAR_ESCAPE_THRESHOLDS), lidar.get('turn')
        sonar = snapshot.get('sonar') or {}
        gaps = {}
        for side in ('left', 'right', 'rear'):
            sonar_gap, lidar_gap = sonar.get(side), lidar.get(side)
            if lidar_gap is not None and (side != 'rear' or sonar_gap is not None):
                gaps[side] = min(lidar_gap, sonar_gap) if sonar_gap is not None else lidar_gap
        return gaps, snapshot.get('thresholds') or {}, lidar.get('turn')

    def _try_turn_escape(self):
        if self.turn_escape_tried or not self.health.get('pi_turn_blocked'):
            return
        readings = self._escape_readings()
        if readings is None:
            return
        gaps, thresholds, _ = readings
        side = _open_side(gaps, thresholds)
        rear_limit = thresholds.get('backward')
        if (side is None or rear_limit is None
                or gaps.get('rear', 0) <= ESCAPE_BACKUP_M * 100 + rear_limit + ESCAPE_MARGIN_CM):
            return
        tight = 'right' if side == 'left' else 'left'
        if gaps[tight] > thresholds[tight] + ESCAPE_MARGIN_CM:
            return

        self.turn_escape_tried = True
        self.emit('STEP_RETRY', 'Pi chặn xoay. Kiểm tra và thử lùi thẳng 15 cm để lấy chỗ quay.')
        if not self._back_up_for_escape(ESCAPE_BACKUP_M):
            return

        scan = self.health.get('scan_packets')
        until = time.monotonic() + 2.5
        while time.monotonic() < until:
            self._keep_sonar_alive()
            if self.spin_checked(waiting_for_path=True):
                continue
            if self.health.get('scan_packets') == scan:
                continue
            readings = self._escape_readings()
            if readings is not None:
                gaps, thresholds, turn_gap = readings
                side = _open_side(gaps, thresholds)
                if side and turn_gap is not None and turn_gap > ESCAPE_MARGIN_CM:
                    label = 'trái' if side == 'left' else 'phải'
                    self.emit('STEP_RETRY', f'Đã lùi ra. Thử quay nhẹ sang {label}, phía thoáng hơn.')
                    yaw = ESCAPE_TURN_RAD if side == 'left' else -ESCAPE_TURN_RAD
                    if self._spin_for_escape(yaw):
                        return
                    break
        self.emit('STEP_RETRY', 'Đã lùi ra. Chưa xác nhận được hướng quay an toàn; xe tiếp tục chờ.')

    def _try_front_obstacle_escape(self):
        """Khi vật cản chắn trước mặt và chưa có đường lách: ưu tiên lùi 15 cm rồi quay sang bên thoáng hơn.

        Trả về True nếu đã lùi hoặc quay thành công để caller lập lại đường né ngay.
        """
        if self.front_escape_tried:
            return False
        readings = self._escape_readings()
        if readings is None:
            return False
        gaps, thresholds, turn_gap = readings
        side = _open_side(gaps, thresholds)
        rear_limit = thresholds.get('backward')
        can_backup = (
            rear_limit is not None
            and gaps.get('rear', 0) > ESCAPE_BACKUP_M * 100 + rear_limit + ESCAPE_MARGIN_CM
        )
        can_spin_now = side is not None and turn_gap is not None and turn_gap > ESCAPE_MARGIN_CM

        if not can_backup and not can_spin_now:
            return False

        self.front_escape_tried = True
        moved = False

        if can_backup:
            self.emit('STEP_RETRY', 'Gặp vật cản phía trước. Thử lùi lại 15 cm để lấy khoảng hở chuyển hướng.')
            if self._back_up_for_escape(ESCAPE_BACKUP_M):
                moved = True
                scan = self.health.get('scan_packets')
                until = time.monotonic() + 2.5
                while time.monotonic() < until:
                    self._keep_sonar_alive()
                    if self.spin_checked(waiting_for_path=True):
                        continue
                    if self.health.get('scan_packets') == scan:
                        continue
                    fresh = self._escape_readings()
                    if fresh is not None:
                        gaps, thresholds, turn_gap = fresh
                        side = _open_side(gaps, thresholds)
                        can_spin_now = side is not None and turn_gap is not None and turn_gap > ESCAPE_MARGIN_CM
                        break

        if can_spin_now and side is not None:
            label = 'trái' if side == 'left' else 'phải'
            self.emit('STEP_RETRY', f'Quay sang hướng {label} (thoáng hơn) để né vật cản.')
            yaw = ESCAPE_TURN_RAD if side == 'left' else -ESCAPE_TURN_RAD
            if self._spin_for_escape(yaw):
                moved = True

        return moved

    def _wait_or_detour(self, samples, lengths, progress, deadline):
        """Returns (seconds that do not count against the route deadline, progress)."""
        since = time.monotonic()
        self._try_turn_escape()
        while not self._wait_route_front_clear(self.detour_at):
            rejoined = self._drive_detour(samples, lengths, progress)
            self.detour_tried = True
            # Keep checking the original path continuously. Only failed detour
            # attempts back off, so a clear front still releases the wait early.
            self.detour_at = time.monotonic() + self.detour_retry_sec
            if rejoined is not None:
                progress = rejoined
                break
        return time.monotonic() - since, progress

    def _drive_detour(self, samples, lengths, progress):
        """Index on the route where the robot rejoined it, or None."""
        plan = plan_detour(self.costmap, self._route_robot_pose(), samples, lengths, progress, self._sonar())
        if plan is None and self._try_front_obstacle_escape():
            plan = plan_detour(self.costmap, self._route_robot_pose(), samples, lengths, progress, self._sonar())
        if plan is None:
            if not self.detour_tried:
                self.emit('STEP_RETRY', 'Vật cản vẫn đứng đó nhưng chưa có lối lách an toàn. Xe tiếp tục chờ.')
            self._emit_stuck_once('Robot bị chắn trên tuyến và không tìm được lối lách an toàn qua vật cản.')
            return None
        path, rejoin = plan
        self.emit('STEP_RETRY', 'Đang thử đường lách để quay lại tuyến.')
        until = time.monotonic() + DETOUR_TIMEOUT_SEC
        future = self._send_follow_path(path, until)
        while not future.done():
            self.spin_checked()
            if time.monotonic() >= until:
                raise TimeoutError('Quá thời gian lách vật cản.')
        result = future.result()
        if self.goal is not None:
            self.finished_goal_ids.add(bytes(self.goal.goal_id.uuid))
        self.goal = self.goal_future = None
        self._refresh_active_goals()
        if result.status == STATUS_CANCELED:
            if self._is_relocalizing(settle_sec=0.25):
                self._raise_localization_hold(self.localization.get('reason') or 'Mất định vị khi tránh vật cản.')
            raise RuntimeError('Tuyến bị dừng từ bên ngoài (dừng khẩn cấp, lỗi encoder hoặc lệnh dừng).')
        if result.status != STATUS_SUCCEEDED:
            self.detour_retry_sec = min(MAX_DETOUR_RETRY_SEC, 2 * self.detour_retry_sec)
            detail = getattr(getattr(result, 'result', None), 'error_msg', '')
            reason = detail or f'trạng thái Nav2 {result.status}'
            self.emit('STEP_RETRY', f'Nav2 chưa hoàn thành đường lách ({reason}). Xe chờ đường thông để thử lại.')
            self._emit_stuck_once(f'Robot bị kẹt, chưa hoàn thành đường lách vật cản ({reason}).')
            return None
        if math.dist(self._route_robot_xy(), samples[rejoin][:2]) > REJOIN_TOLERANCE_M:
            self.detour_retry_sec = min(MAX_DETOUR_RETRY_SEC, 2 * self.detour_retry_sec)
            self.emit('STEP_RETRY', 'Xe chưa tới điểm nhập lại tuyến. Xe chờ đường thông để thử lại.')
            self._emit_stuck_once('Robot bị kẹt khi nhập lại tuyến sau khi tránh vật cản.')
            return None
        self.detour_retry_sec = DETOUR_RETRY_SEC
        self.emit('STEP_RETRY', 'Đã lách qua vật cản, xe đi tiếp trên tuyến.')
        return rejoin
