import { clampView } from './physicalMapView';

export const SPEED_FRESH_MS = 1500;
export const POSE_FRESH_MS = 2000;
export const HEALTH_FRESH_MS = 3000;
export const LOCALIZATION_FRESH_MS = 5000;

const POSE_MIN_DELTA_M = 0.002;
const POSE_MIN_DELTA_YAW_RAD = 0.0035;
const POSE_MIN_DELTA_SPEED_MPS = 0.005;
const POSE_FAST_JUMP_M = 0.05;
const POSE_FAST_JUMP_YAW_RAD = 0.08;
const POSE_UI_MIN_INTERVAL_MS = 60;

export function computeTelemetryFreshnessKey(
  { speedAt = 0, healthAt = 0, poseAt = 0, locAt = 0 } = {},
  now = Date.now(),
) {
  const speedFresh = speedAt > 0 && now - speedAt <= SPEED_FRESH_MS ? 1 : 0;
  const healthFresh = healthAt > 0 && now - healthAt <= HEALTH_FRESH_MS ? 1 : 0;
  const poseFresh = poseAt > 0 && now - poseAt <= POSE_FRESH_MS ? 1 : 0;
  const locFresh = locAt > 0 && now - locAt <= LOCALIZATION_FRESH_MS ? 1 : 0;
  return `${speedFresh}${healthFresh}${poseFresh}${locFresh}`;
}

export function shouldCommitRobotPose(prevPose, nextPose, lastCommitAt = 0, now = Date.now()) {
  if (!nextPose || ![nextPose.x, nextPose.y, nextPose.yaw].every(Number.isFinite)) return false;
  if (!prevPose || !lastCommitAt) return true;

  const dist = Math.hypot(nextPose.x - prevPose.x, nextPose.y - prevPose.y);
  const rawYaw = nextPose.yaw - prevPose.yaw;
  const yawDiff = Math.abs(Math.atan2(Math.sin(rawYaw), Math.cos(rawYaw)));
  const speedDiff = Math.abs((nextPose.linearVelocity || 0) - (prevPose.linearVelocity || 0));

  if (dist < POSE_MIN_DELTA_M && yawDiff < POSE_MIN_DELTA_YAW_RAD && speedDiff < POSE_MIN_DELTA_SPEED_MPS) {
    return false;
  }
  if (dist >= POSE_FAST_JUMP_M || yawDiff >= POSE_FAST_JUMP_YAW_RAD) {
    return true;
  }
  return now - lastCommitAt >= POSE_UI_MIN_INTERVAL_MS;
}

export function robotMapStatus({ connected, runtime, mapId, poseAt, localized, now = Date.now() }) {
  if (!connected) return 'offline';
  if (runtime.mode === 'STARTING') return 'starting';
  if (runtime.activeMap && runtime.activeMap !== mapId) return 'otherMap';
  if (runtime.mode !== 'NAVIGATION' || !runtime.activeMap) return 'inactive';
  if (!poseAt || now - poseAt > POSE_FRESH_MS) return 'waiting';
  return localized ? 'located' : 'estimate';
}

// The canvas rotates around its centre after projection. Pan in the unrotated frame.
export function focusRobotView(pose, width, height, geometry, zoom, project) {
  const view = { zoom: Math.max(2, zoom), panX: 0, panY: 0 };
  const point = project(pose.x, pose.y, width, height, { ...geometry, view });
  return clampView({ ...view, panX: width / 2 - point.x, panY: height / 2 - point.y }, width, height, geometry);
}

export function drawMapRobot(ctx, { x, y, scale, yaw, estimated }) {
  const color = estimated ? '#B66009' : '#00786D';
  const dark = estimated ? '#733C0D' : '#073F40';
  ctx.save();
  ctx.translate(x, y);
  ctx.setLineDash([]);
  if (yaw == null) {
    // Escort telemetry can contain a position without heading.
    ctx.beginPath();
    ctx.arc(0, 0, 8, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
    return 24;
  }

  ctx.rotate(-yaw);
  // The chassis keeps its 33 × 17 cm footprint. Only the locator and arrow use screen pixels.
  const w = scale * 0.33, h = scale * 0.17;
  const radius = Math.max(17, Math.hypot(w, h) / 2 + 5);
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, 2 * Math.PI);
  ctx.fillStyle = color + '16';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = color + '99';
  if (estimated) ctx.setLineDash([4, 4]);
  ctx.stroke();
  ctx.setLineDash([]);

  const rect = (left, top, width, height, fill, corner) => {
    ctx.beginPath();
    ctx.roundRect(left, top, width, height, corner);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  rect(-w / 2, -h * 0.4, w, h * 0.8, color, h * 0.17);
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  for (const sign of [-1, 1]) {
    rect(-w * 0.3, h * (sign * 0.425 - 0.075), w * 0.6, h * 0.15, '#162B36', h * 0.06);
    rect(-w * 0.45, h * (sign * 0.2 - 0.065), w * 0.055, h * 0.13, '#FFB484', h * 0.02);
  }
  rect(w * 0.32, -h * 0.22, w * 0.08, h * 0.44, '#E9FFFA', h * 0.07);
  ctx.beginPath();
  ctx.arc(0, 0, Math.max(2.5, h * 0.19), 0, 2 * Math.PI);
  ctx.fillStyle = dark;
  ctx.fill();
  ctx.strokeStyle = '#ECFFFC';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, Math.max(1, h * 0.07), 0, 2 * Math.PI);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(radius + 11, 0);
  ctx.lineTo(radius - 3, -8);
  ctx.lineTo(radius, 0);
  ctx.lineTo(radius - 3, 8);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
  return radius + 20;
}
