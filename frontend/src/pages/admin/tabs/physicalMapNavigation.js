import { createGoalPoseMsg, ROS_MSG_TYPES, ROS_TOPICS } from '../../../services/rosbridgeService';
import { segmentDistance, segmentsIntersect } from './physicalMapZones';
import { friendlyEncoderFault, friendlyLocalizationReason } from './robotIssueText';

export function amclPoseIsReliable(msg) {
  const pose = msg?.pose?.pose;
  const covariance = msg?.pose?.covariance;
  if (!pose || !Array.isArray(covariance) || covariance.length !== 36
    || ![pose.position?.x, pose.position?.y, pose.orientation?.z, pose.orientation?.w,
    covariance[0], covariance[1], covariance[6], covariance[7], covariance[35]].every(Number.isFinite)
    || covariance[0] < 0 || covariance[7] < 0 || covariance[35] < 0) return false;
  const xy = (covariance[1] + covariance[6]) / 2;
  // Bound uncertainty along the worst horizontal axis, including x/y correlation.
  const maxVariance = (covariance[0] + covariance[7]
    + Math.hypot(covariance[0] - covariance[7], 2 * xy)) / 2;
  if (xy * xy > covariance[0] * covariance[7] + 1e-12) return false;
  return maxVariance <= 0.25 ** 2 && covariance[35] <= (20 * Math.PI / 180) ** 2;
}

// Trang thai tu localization_manager.py tren robot (/localization/state, phat 5 Hz). Co tin moi
// => Web CHI hien thi trang thai nay (manager da so LiDAR voi map, khong chi covariance). Im lang
// qua lau (stack cu khong co manager) => fresh=false, Web dung kiem tra AMCL rieng.
export const LOCALIZATION_STALE_MS = 5000;

export function localizationFromManager(msg, receivedAt, now = Date.now()) {
  if (!msg || !receivedAt || now - receivedAt > LOCALIZATION_STALE_MS) {
    return {
      fresh: false,
      localized: false,
      relocalizing: false,
      relocalizePhase: '',
      candidates: [],
      label: '',
      reason: '',
      tone: 'neutral',
    };
  }
  const match = Number.isFinite(msg.score) ? ` · khớp bản đồ ${Math.round(msg.score * 100)}%` : '';
  const reason = friendlyLocalizationReason(msg.reason);
  const relocalizing = Boolean(msg.relocalizing);
  const relocalizePhase = typeof msg.relocalize_phase === 'string' ? msg.relocalize_phase : '';
  const candidates = Array.isArray(msg.candidates) ? msg.candidates : [];
  const meta = { relocalizing, relocalizePhase, candidates };
  switch (msg.state) {
    case 'LOCALIZED':
      if (msg.motion_allowed === false) {
        return { fresh: true, localized: false, ...meta, label: `Tạm dừng kiểm tra vị trí${match}`,
          reason: 'Xe đã dừng để chờ LiDAR và vị trí trên bản đồ khớp lại.', tone: 'busy' };
      }
      return { fresh: true, localized: true, ...meta, label: `Đã định vị${match}`, reason, tone: 'good' };
    case 'LOCALIZING': {
      const busyLabel = relocalizePhase === 'PROBE_TURN' || relocalizePhase === 'PROBE_ADVANCE'
        ? 'Đang tự xoay/nhích phá đối xứng'
        : relocalizePhase === 'SPIN_AMCL'
          ? 'Đang kiểm tra vị trí bằng LiDAR'
          : relocalizing
            ? `Đang quét tìm vị trí${match}`
            : `Đang xác minh vị trí${match}`;
      return { fresh: true, localized: false, ...meta, label: busyLabel, reason, tone: 'busy' };
    }
    case 'LOCALIZATION_LOST':
      return { fresh: true, localized: false, ...meta, label: 'Mất định vị', reason, tone: 'bad' };
    default:
      return { fresh: true, localized: false, ...meta, label: 'Chưa định vị', reason, tone: 'bad' };
  }
}

export function composeMapPose(mapToOdom, odom) {
  if (!mapToOdom || !odom) return null;
  const c = Math.cos(mapToOdom.yaw);
  const s = Math.sin(mapToOdom.yaw);
  return {
    x: mapToOdom.x + c * odom.x - s * odom.y,
    y: mapToOdom.y + s * odom.x + c * odom.y,
    yaw: mapToOdom.yaw + odom.yaw,
    linearVelocity: odom.linearVelocity || 0,
    angularVelocity: odom.angularVelocity || 0,
  };
}

// parseLaserScan supplies degrees + distance; LiDAR is centred on base_link.
export function laserPointToMap(point, pose) {
  if (!Number.isFinite(point.distance) || !Number.isFinite(point.angle)) return null;
  const angle = pose.yaw + point.angle * Math.PI / 180;
  return {
    // LiDAR is centred on the 33 x 17 cm body (base_link); no extra XY offset.
    x: pose.x + point.distance * Math.cos(angle),
    y: pose.y + point.distance * Math.sin(angle),
  };
}

// Xe 33 x 17 cm xoay tai cho quet vong ban kinh ~18.6 cm; Pi chi cho xoay khi sieu am ben quay
// > 11 cm (mo khoa lai tu 13 cm) => tam xe can cach tuong ~21.5 cm. Lay 25 cm (= robot_geometry
// TURN_CLEARANCE_RADIUS_M, frontier_explorer goal_clearance_m) cho ca sai so o costmap.
export const TURN_CLEARANCE_M = 0.25;
export const ROUTE_WALL_CLEARANCE_M = 0.15;
export const ENDPOINT_SCAN_MAX_AGE_MS = 1000;

export function endpointScanPose(mapToOdom, odomSamples, stamp) {
  if (!mapToOdom || !Number.isFinite(stamp) || stamp <= 0) return null;
  let nearest = null;
  let bestDifference = 150;
  for (const pose of odomSamples) {
    const difference = Math.abs(pose.stamp - stamp);
    if (difference < bestDifference) {
      nearest = pose;
      bestDifference = difference;
    }
  }
  return composeMapPose(mapToOdom, nearest);
}

const WAIT_MAP = 'Chờ tải bản đồ đã lưu để kiểm tra khoảng hở với tường.';

function routeGrid(map, image, clearance = ROUTE_WALL_CLEARANCE_M) {
  const yaw = map.originYaw ?? 0;
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const gridPoint = (point) => {
    const dx = point.x - map.originX, dy = point.y - map.originY;
    return { x: (dx * cos + dy * sin) / map.resolution, y: (-dx * sin + dy * cos) / map.resolution };
  };
  const occupancy = (cx, cy) => {
    const value = image.data[4 * ((image.height - 1 - cy) * image.width + cx)] / 255;
    return map.negate ? value : 1 - value;
  };
  return { gridPoint, occupancy, radius: clearance / map.resolution,
    free: map.freeThreshold ?? 0.196, occupied: map.occupiedThreshold ?? 0.65 };
}

function pointCellGap(point, col, row) {
  return Math.hypot(Math.max(col - point.x, point.x - col - 1, 0), Math.max(row - point.y, point.y - row - 1, 0));
}

export function routePointWallViolation(point, map, image, clearance = ROUTE_WALL_CLEARANCE_M) {
  if (!image) return WAIT_MAP;
  const { gridPoint, occupancy, radius, free, occupied } = routeGrid(map, image, clearance);
  const position = gridPoint(point);
  const { x, y } = position;
  const col = Math.floor(x), row = Math.floor(y);
  if (col < 0 || row < 0 || col >= image.width || row >= image.height) {
    return 'Chọn điểm tuyến trong ô trống đã quét trên bản đồ.';
  }
  const tooClose = `Điểm quá sát tường hoặc vật cản (dưới ${Math.round(clearance * 100)} cm).`;
  const value = occupancy(col, row);
  if (value > occupied) return tooClose;
  if (value >= free) return 'Điểm nằm trong vùng chưa quét.';
  for (let gy = Math.max(0, Math.floor(y - radius)); gy < Math.min(image.height, Math.floor(y + radius) + 1); gy += 1) {
    for (let gx = Math.max(0, Math.floor(x - radius)); gx < Math.min(image.width, Math.floor(x + radius) + 1); gx += 1) {
      if (occupancy(gx, gy) > occupied && pointCellGap(position, gx, gy) < radius - 1e-9) {
        return tooClose;
      }
    }
  }
  return null;
}

function segmentCellGap(a, b, col, row) {
  const corners = [{ x: col, y: row }, { x: col + 1, y: row },
    { x: col + 1, y: row + 1 }, { x: col, y: row + 1 }];
  if (corners.some((c, index) => segmentsIntersect(a, b, c, corners[(index + 1) % corners.length]))) return 0;
  return Math.min(pointCellGap(a, col, row), pointCellGap(b, col, row),
    ...corners.map((corner) => segmentDistance(corner, a, b)));
}

export function routeLegWallViolation(start, end, map, image) {
  if (!image) return WAIT_MAP;
  const { gridPoint, occupancy, radius, free, occupied } = routeGrid(map, image);
  const a = gridPoint(start), b = gridPoint(end);
  if (a.x === b.x && a.y === b.y) return null;
  const firstCol = Math.max(0, Math.floor(Math.min(a.x, b.x) - radius));
  const lastCol = Math.min(image.width - 1, Math.floor(Math.max(a.x, b.x) + radius));
  const firstRow = Math.max(0, Math.floor(Math.min(a.y, b.y) - radius));
  const lastRow = Math.min(image.height - 1, Math.floor(Math.max(a.y, b.y) + radius));

  for (let row = firstRow; row <= lastRow; row += 1) {
    for (let col = firstCol; col <= lastCol; col += 1) {
      const value = occupancy(col, row);
      if (value < free) continue;
      const gap = segmentCellGap(a, b, col, row);
      if (value > occupied && gap < radius - 1e-9) return `Đường nối cắt hoặc cách tường/vật cản dưới ${Math.round(ROUTE_WALL_CLEARANCE_M * 100)} cm. Thêm điểm trung gian để đi vòng.`;
      if (value <= occupied && gap === 0) return 'Đường nối đi qua vùng chưa quét. Đổi tuyến qua phần bản đồ đã quét.';
    }
  }
  return null;
}

// Khoang cach (m) tu (x, y) toi TAM o vat can that (100 = tuong / vung cam han) gan nhat trong
// ban kinh radiusM; khong co o nao (hoac khong co costmap) => Infinity. O 1..99 (dem inflation)
// khong tinh: do chi la chi phi, khong phai vat can.
export function obstacleClearanceAt(costmap, x, y, radiusM) {
  if (!costmap?.info || (!Array.isArray(costmap.data) && !ArrayBuffer.isView(costmap.data))) return Infinity;
  const { width, height, resolution: res, origin } = costmap.info;
  const yaw = 2 * Math.atan2(origin.orientation?.z || 0, origin.orientation?.w ?? 1);
  const dx = x - origin.position.x;
  const dy = y - origin.position.y;
  const lx = Math.cos(yaw) * dx + Math.sin(yaw) * dy; // toa do trong khung costmap
  const ly = -Math.sin(yaw) * dx + Math.cos(yaw) * dy;
  const r = Math.ceil(radiusM / res);
  const cx = Math.floor(lx / res);
  const cy = Math.floor(ly / res);
  let best = Infinity;
  for (let j = Math.max(0, cy - r); j <= Math.min(height - 1, cy + r); j += 1) {
    for (let i = Math.max(0, cx - r); i <= Math.min(width - 1, cx + r); i += 1) {
      if (costmap.data[j * width + i] < 100) continue;
      const d = Math.hypot((i + 0.5) * res - lx, (j + 0.5) * res - ly);
      if (d <= radiusM && d < best) best = d;
    }
  }
  return best;
}

export function endpointObstacleClearance(costmap, scan, x, y, now = Date.now()) {
  let best = obstacleClearanceAt(costmap, x, y, TURN_CLEARANCE_M);
  if (!scan || now - scan.receivedAt >= ENDPOINT_SCAN_MAX_AGE_MS) return best;
  for (const hit of scan.hits) {
    const distance = Math.hypot(hit.x - x, hit.y - y);
    if (distance < TURN_CLEARANCE_M && distance < best) best = distance;
  }
  return best;
}

export function isRepeatedEndpointRequest(previous, current) {
  return previous?.id === current.id && current.time - previous.time <= 500;
}

export function navigationBlockingReason({ connected, runtime, mapId, physical, localized, localizationReason,
  poseAt = 0, costmapAt = 0, health, healthAt = 0, now = Date.now() }) {
  if (!connected) return 'Chế độ tự đi chưa bật. Bấm nút “Bật định vị bản đồ” để bật cho khu vực này.';
  if (runtime.mode !== 'NAVIGATION') return runtime.mode === 'STARTING'
    ? 'Chế độ tự đi đang khởi động (khoảng 20-30 giây), vui lòng đợi.'
    : 'Chế độ tự đi chưa bật cho khu vực này. Bấm nút “Bật định vị bản đồ”.';
  if (runtime.activeMap !== mapId) return 'Robot đang dùng bản đồ của khu vực khác. Bấm “Bật định vị bản đồ” để chuyển sang khu vực đang chọn.';
  if (physical && health?.encoder_valid === false) {
    const fault = friendlyEncoderFault(health.encoder_fault);
    return `${fault.title}. ${fault.hint}`;
  }
  if (physical && !localized) {
    return localizationReason
      || 'Robot chưa biết mình đang ở đâu. Bấm “Chọn trên map” để đánh dấu vị trí và hướng robot (hoặc “Đặt tại Dock” nếu robot đang ở dock), rồi đợi xác nhận.';
  }
  if (!poseAt || now - poseAt > 2000) return 'Đang cập nhật vị trí robot, vui lòng đợi vài giây. Nếu kéo dài, hãy đặt lại vị trí robot trên bản đồ.';
  if (!costmapAt || now - costmapAt > 3000) return 'Đang tải bản đồ vật cản cho chế độ tự đi, vui lòng đợi vài giây.';
  if (physical && (!healthAt || now - healthAt > 3000 || !health?.pi_ws_connected || !health?.lidar_live
    || !(health.encoder_packets > 0) || !Number.isFinite(health.last_encoder_age_sec) || health.last_encoder_age_sec > 1.5)) {
    return 'Robot chưa kết nối đủ (mạng, cảm biến quét hoặc cảm biến bánh xe). Kiểm tra robot đã bật và cùng mạng Wi-Fi.';
  }
  return null;
}

export function sendNav2Endpoint(client, state, target, config, costmap) {
  const reason = navigationBlockingReason({ ...state, connected: !!client?.isConnected });
  if (reason) throw new Error(reason);
  if (![target.x, target.y, target.yaw].every(Number.isFinite)) throw new Error('Điểm đến không hợp lệ. Hãy chọn lại trên bản đồ.');
  if (target.x < config.originX || target.y < config.originY
    || target.x >= config.originX + config.widthMeters || target.y >= config.originY + config.heightMeters) {
    throw new Error('Điểm đến nằm ngoài khu vực bản đồ. Hãy chọn điểm bên trong.');
  }
  if (!costmap || String(costmap.header?.frame_id).replace(/^\//, '') !== 'map') {
    throw new Error('Bản đồ vật cản chưa sẵn sàng. Đợi vài giây rồi thử lại.');
  }
  const { width, height, resolution, origin } = costmap.info;
  const yaw = 2 * Math.atan2(origin.orientation?.z || 0, origin.orientation?.w ?? 1);
  const dx = target.x - origin.position.x;
  const dy = target.y - origin.position.y;
  const cx = Math.floor((Math.cos(yaw) * dx + Math.sin(yaw) * dy) / resolution);
  const cy = Math.floor((-Math.sin(yaw) * dx + Math.cos(yaw) * dy) / resolution);
  const value = costmap.data?.[cy * width + cx];
  if (cx < 0 || cy < 0 || cx >= width || cy >= height || !Number.isFinite(value) || value < 0 || value >= 99) {
    throw new Error('Điểm đến quá sát tường/vật cản hoặc nằm trong vùng cấm. Hãy chọn chỗ trống khác.');
  }
  if (!client.publish(ROS_TOPICS.GOAL_POSE, ROS_MSG_TYPES.POSE_STAMPED,
    createGoalPoseMsg(target.x, target.y, target.yaw))) {
    throw new Error('Mất kết nối khi gửi lệnh tới robot. Kiểm tra mạng rồi thử lại.');
  }
}
