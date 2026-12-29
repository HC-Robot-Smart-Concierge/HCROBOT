import { useEffect, useState } from 'react';
import { fetchRobotMission } from '../../../services/operationsApi';

const statesVi = {
  IDLE: 'Chưa có nhiệm vụ', STARTING: 'Đang chờ Nav2 nhận đích', RUNNING: 'Đang tự đi',
  SUCCEEDED: 'Đã tới đích', CANCELED: 'Đã hủy chuyến đi', FAILED: 'Không hoàn thành chuyến đi',
  INTERRUPTED: 'Chuyến đi bị gián đoạn, cần giao đích lại',
};
const statesEn = {
  IDLE: 'No active mission', STARTING: 'Waiting for Nav2 to accept goal', RUNNING: 'Navigating',
  SUCCEEDED: 'Goal reached', CANCELED: 'Trip canceled', FAILED: 'Trip failed',
  INTERRUPTED: 'Trip interrupted, please resend goal',
};

const errorsVi = {
  undervoltage: 'Pi báo thiếu áp. Kiểm tra nguồn trước khi tiếp tục.',
  brake_unconfirmed: 'Chưa xác nhận xe đã phanh. Kiểm tra Pi trước khi chạy lại.',
  cancel_timeout: 'Nav2 chưa xác nhận hủy chặng cũ. Kiểm tra xe trước khi chạy lại.',
  invalid_grid: 'Bản đồ vật cản hoặc vùng cấm không hợp lệ.',
  leg_not_reached: 'Chưa xác nhận xe đã đến điểm bắt buộc sau khi tránh vật cản.',
  switching: 'Đang chuyển quyền điều khiển. Chờ Pi xác nhận.',
  safety_offline: 'Kiểm tra ESP32 và khóa an toàn trên Pi.',
  lidar_offline: 'Mất dữ liệu LiDAR.', encoder_offline: 'Mất dữ liệu encoder.',
  not_localized: 'Chờ Pi xác nhận vị trí trên bản đồ.', nav2_offline: 'Nav2 chưa sẵn sàng.',
  stale_costmap: 'Bản đồ vật cản chưa cập nhật.', missing_zone_masks: 'Thiếu lớp vùng an toàn.',
  stopped: 'Đã dừng.', nav2_rejected: 'Nav2 từ chối điểm đến.',
  follow_path_offline: 'Bộ điều khiển bám tuyến chưa sẵn sàng.',
  unsafe_leg: 'Chặng đường bị chặn hoặc nằm ngoài vùng cho phép.',
  unsafe_target: 'Điểm đến nằm trong vùng cấm hoặc bị chặn.',
  route_timeout: 'Quá thời gian thực hiện chặng.',
  local_control_offline: 'Mất kết nối nội bộ trên robot.',
};
const errorsEn = {
  undervoltage: 'Pi reports undervoltage. Check power before continuing.',
  brake_unconfirmed: 'Robot brake not confirmed. Check Pi before resuming.',
  cancel_timeout: 'Nav2 did not confirm canceling the previous leg.',
  invalid_grid: 'Obstacle costmap or keep-out zone is invalid.',
  leg_not_reached: 'Required waypoint after obstacle avoidance was not confirmed.',
  switching: 'Switching control authority. Waiting for Pi confirmation.',
  safety_offline: 'Check ESP32 and safety lock on Pi.',
  lidar_offline: 'LiDAR data lost.', encoder_offline: 'Encoder data lost.',
  not_localized: 'Waiting for Pi to confirm pose on the map.', nav2_offline: 'Nav2 is not ready.',
  stale_costmap: 'Obstacle costmap is stale.', missing_zone_masks: 'Safety zone masks are missing.',
  stopped: 'Stopped.', nav2_rejected: 'Nav2 rejected the destination.',
  follow_path_offline: 'Path follower controller is not ready.',
  unsafe_leg: 'Route leg is blocked or outside allowed area.',
  unsafe_target: 'Destination is inside a restricted zone or blocked.',
  route_timeout: 'Route leg timed out.',
  local_control_offline: 'Robot internal control link is offline.',
};

const obstacleStagesVi = {
  observing: 'Đã dừng, đang quan sát vật cản',
  checking: 'Đang kiểm tra khoảng trống hai bên',
  planning: 'Đang tìm đường vòng',
  detouring: 'Đang tránh vật cản để nhập lại tuyến',
  waiting: 'Chưa có lối tránh phù hợp, xe dừng chờ hỗ trợ',
};
const obstacleStagesEn = {
  observing: 'Stopped, observing obstacle',
  checking: 'Checking side clearance',
  planning: 'Planning detour path',
  detouring: 'Avoiding obstacle to rejoin route',
  waiting: 'No safe detour found, waiting for assistance',
};

export function usePiMission(profile, physical, mapId, vi = true) {
  const [sample, setSample] = useState(null);
  useEffect(() => {
    if (!physical) return;
    let disposed = false;
    let timer;
    const poll = async () => {
      try {
        const status = await fetchRobotMission(profile);
        if (disposed) return;
        setSample({ ...status, profile });
        // Keep polling in WSL mode so other admin tabs see controller changes.
      } catch {
        if (disposed) return;
        setSample((prev) => prev?.profile === profile && prev.enabled ? { ...prev, online: false } : null);
      }
      timer = setTimeout(poll, 1200);
    };
    poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [physical, profile]);

  return piMissionView(physical && sample?.profile === profile ? sample : null, physical, mapId, vi);
}

export function piMissionView(current, physical, mapId, vi = true) {
  const t = (vn, en) => (vi ? vn : en);
  const states = vi ? statesVi : statesEn;
  const errors = vi ? errorsVi : errorsEn;
  const obstacleStages = vi ? obstacleStagesVi : obstacleStagesEn;

  const active = ['STARTING', 'RUNNING'].includes(current?.state);
  if (physical && !current) return { checking: true, lock: t('Chưa xác nhận máy điều khiển robot.', 'Robot controller not confirmed yet.') };
  if (!current?.enabled) return {};
  const offline = t('Mất kết nối với Pi. Chưa xác nhận được vị trí hoặc trạng thái xe.', 'Lost connection to Pi. Pose and robot status unconfirmed.');
  const lock = !current.online ? offline
    : current.map_id !== mapId ? t(`Pi đang dùng bản đồ ${current.map_id}.`, `Pi is using map ${current.map_id}.`)
      : errors[current.blocked] || current.blocked;
  const validPose = Array.isArray(current.pose) && current.pose.length === 3 && current.pose.every(Number.isFinite);
  const poseStatus = !current.online ? 'offline' : current.map_id !== mapId ? 'otherMap'
    : !validPose || current.blocked === 'not_localized' ? 'waiting' : 'located';
  const reason = errors[current.detail] || (current.state === 'FAILED' ? current.detail : '');
  const progress = current.progress;
  const route = progress && current.target?.points
    ? { ...current.target, point_index: progress.point_index } : null;
  const stage = route && t(
    `Vòng ${progress.lap}/${route.repeat_count} · Điểm ${progress.point_index + 1}/${route.points.length}`,
    `Lap ${progress.lap}/${route.repeat_count} · Point ${progress.point_index + 1}/${route.points.length}`
  );
  const state = route && current.state === 'SUCCEEDED' ? t('Đã hoàn tất tuyến', 'Route completed')
    : route && current.state === 'INTERRUPTED' && current.route_recovery ? t('Tuyến bị gián đoạn, đã lưu tiến trình', 'Route interrupted, progress saved') : states[current.state];
  const avoidance = active && current.online && current.map_id === mapId && route && current.avoidance;
  const phase = avoidance && obstacleStages[avoidance.phase];
  const elapsed = phase && avoidance.phase !== 'detouring' && Number.isFinite(avoidance.elapsed_sec)
    ? ` (${avoidance.elapsed_sec}s)` : '';
  const description = [phase ? phase + elapsed : state, stage, reason, lock].filter(Boolean).join(' · ');
  const routeLock = lock || (current.follow_path_ready === true ? '' : errors.follow_path_offline);
  return { ...current, active, route, lock, routeLock, poseStatus,
    pose: poseStatus === 'located' ? current.pose : null, label: current.online ? description : offline };
}
