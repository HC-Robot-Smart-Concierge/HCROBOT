import { getAuthHeaders } from './authApi';

export async function requestMotion(robotId, command, options = {}) {
  const response = await fetch('/api/v1/operations/robot/control', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    signal: AbortSignal.timeout(3000),
    body: JSON.stringify({ ...options, robot_id: robotId, command, require_ack: true }),
  });
  const data = await response.json();
  if (!response.ok || data?.ack?.ok !== true || data.command_sent !== command) {
    throw new Error(data?.detail || data?.message || 'Pi chưa xác nhận lệnh.');
  }
  return data.ack;
}

export async function requestPiMotion(base, ip, path, body) {
  const proxy = base.startsWith('/');
  const query = proxy ? '?target_ip=' + encodeURIComponent(ip) : '';
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  const response = await fetch(base + '/map/' + path + query, {
    method: 'POST',
    headers: proxy ? getAuthHeaders(headers) : headers,
    signal: AbortSignal.timeout(3000),
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok || data?.status !== 'SUCCESS') {
    throw new Error(data?.detail || data?.message || 'Pi chưa xác nhận lệnh.');
  }
  return data;
}

export function cancelRosMotion(client) {
  if (!client?.isConnected) return;
  try {
    client.publish('/robot/nav_cancel', 'std_msgs/Empty', {});
    client.publishManualCmdVel(0, 0);
  } catch (err) {
    console.warn('Không gửi được lệnh hủy qua ROS 2', err);
  }
}

export async function latchEmergencyStop(robotId, base, ip) {
  const replies = await Promise.allSettled([
    requestMotion(robotId, 'emergency_stop'),
    requestPiMotion(base, ip, 'emergency_stop'),
  ]);
  return replies.some(reply => reply.status === 'fulfilled' && reply.value.emergency_stopped === true);
}

export async function fetchMotionLink(robotId, signal) {
  const response = await fetch('/api/v1/operations/robot/mqtt-status?robot_id=' + encodeURIComponent(robotId), {
    headers: getAuthHeaders(),
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new Error('MQTT status unavailable');
  return response.json();
}

export function describeMotionLink(data, rc) {
  if (!data) return { label: rc('No data'), style: '' };
  if (!data.broker_connected || data.robot_online === false) {
    return { label: rc('Disconnected'), style: 'is-warning' };
  }
  if (data.robot_online !== true || !Number.isFinite(data.sensor_age_sec) || data.sensor_age_sec > 3) {
    return { label: rc('No recent telemetry'), style: 'is-warning' };
  }
  const link = data.motion_link;
  const hasAck = Number.isFinite(data.last_ack_age_sec) && data.last_ack_age_sec <= 15
    && Number.isFinite(data.last_ack_rtt_ms);
  const limited = Number.isFinite(link?.pwm_limit);
  const warning = data.ack_timed_out || link?.weak || limited || (hasAck && data.last_ack_rtt_ms >= 400);
  const label = [
    link?.weak && rc('Weak signal'),
    data.ack_timed_out ? rc('ACK timeout')
      : hasAck ? 'ACK ' + Math.round(data.last_ack_rtt_ms) + ' ms' : rc('No recent ACK'),
    limited && 'PWM ≤ ' + link.pwm_limit + '%',
  ].filter(Boolean).join(' · ');
  const title = [
    data.robot_id,
    Number.isFinite(link?.age_ms) && rc('Command delay {0} ms', [link.age_ms]),
    link && rc('Late commands {0} · Watchdog stops {1} · Disconnects {2}',
      [link.dropped, link.timeouts, link.disconnects]),
    rc('ACK timeouts {0}', [data.ack_timeouts ?? 0]),
  ].filter(Boolean).join('\n');
  return { label, title, style: warning ? 'is-warning' : hasAck ? 'is-live' : '' };
}
