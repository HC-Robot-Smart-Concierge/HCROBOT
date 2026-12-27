import { useEffect, useState } from 'react';
import { fetchRobotMission } from '../../../services/operationsApi';

const states = {
  IDLE: 'Chưa có nhiệm vụ', STARTING: 'Đang chờ Nav2 nhận đích', RUNNING: 'Đang tự đi',
  SUCCEEDED: 'Đã tới đích', CANCELED: 'Đã hủy chuyến đi', FAILED: 'Không hoàn thành chuyến đi',
  INTERRUPTED: 'Chuyến đi bị gián đoạn, cần giao đích lại',
};
const errors = {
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

const obstacleStages = {
  observing: 'Đã dừng, đang quan sát vật cản',
  checking: 'Đang kiểm tra khoảng trống hai bên',
  planning: 'Đang tìm đường vòng',
  detouring: 'Đang tránh vật cản để nhập lại tuyến',
  waiting: 'Chưa có lối tránh phù hợp, xe dừng chờ hỗ trợ',
};

export function usePiMission(profile, physical, mapId) {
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

  return piMissionView(physical && sample?.profile === profile ? sample : null, physical, mapId);
}

export function piMissionView(current, physical, mapId) {
  const active = ['STARTING', 'RUNNING'].includes(current?.state);
  if (physical && !current) return { checking: true, lock: 'Chưa xác nhận máy điều khiển robot.' };
  if (!current?.enabled) return {};
  const offline = 'Mất kết nối với Pi. Chưa xác nhận được vị trí hoặc trạng thái xe.';
  const lock = !current.online ? offline
    : current.map_id !== mapId ? `Pi đang dùng bản đồ ${current.map_id}.`
      : errors[current.blocked] || current.blocked;
  const validPose = Array.isArray(current.pose) && current.pose.length === 3 && current.pose.every(Number.isFinite);
  const poseStatus = !current.online ? 'offline' : current.map_id !== mapId ? 'otherMap'
    : !validPose || current.blocked === 'not_localized' ? 'waiting' : 'located';
  const reason = errors[current.detail] || (current.state === 'FAILED' ? current.detail : '');
  const progress = current.progress;
  const route = progress && current.target?.points
    ? { ...current.target, point_index: progress.point_index } : null;
  const stage = route && `Vòng ${progress.lap}/${route.repeat_count} · Điểm ${progress.point_index + 1}/${route.points.length}`;
  const state = route && current.state === 'SUCCEEDED' ? 'Đã hoàn tất tuyến'
    : route && current.state === 'INTERRUPTED' && current.route_recovery ? 'Tuyến bị gián đoạn, đã lưu tiến trình' : states[current.state];
  const avoidance = active && current.online && current.map_id === mapId && route && current.avoidance;
  const phase = avoidance && obstacleStages[avoidance.phase];
  const elapsed = phase && avoidance.phase !== 'detouring' && Number.isFinite(avoidance.elapsed_sec)
    ? ` (${avoidance.elapsed_sec}s)` : '';
  const description = [phase ? phase + elapsed : state, stage, reason, lock].filter(Boolean).join(' · ');
  const routeLock = lock || (current.follow_path_ready === true ? '' : errors.follow_path_offline);
  return { ...current, active, route, lock, routeLock, poseStatus,
    pose: poseStatus === 'located' ? current.pose : null, label: current.online ? description : offline };
}
