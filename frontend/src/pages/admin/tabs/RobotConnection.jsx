import React from 'react';
import { ChevronDown, RefreshCw, Wifi, SignalLow, WifiOff } from 'lucide-react';
import './robot-connection.css';

const statusLabels = {
  online: ['Đã kết nối', 'Connected'],
  weak: ['Sóng yếu', 'Weak signal'],
  offline: ['Mất Wi-Fi', 'Wi-Fi offline'],
  switching: ['Đang đổi mạng', 'Switching network'],
  unreachable: ['Pi không phản hồi', 'Pi unreachable'],
  unavailable: ['Mất cập nhật', 'Updates unavailable'],
  unknown: ['Chưa có dữ liệu', 'No data'],
  loading: ['Đang kiểm tra', 'Checking'],
};

function Signal({ connection, vi, compact = false }) {
  const { status, percent, dbm, latencyMs, event } = connection;
  const label = statusLabels[status][vi ? 0 : 1];
  const Icon = status === 'weak' ? SignalLow : ['offline', 'unreachable'].includes(status) ? WifiOff
    : status === 'switching' || event === 'roamed' ? RefreshCw : Wifi;
  const strength = percent != null ? `${percent}%` : dbm != null ? `${dbm} dBm` : null;
  const showNumber = strength && ['online', 'weak'].includes(status);
  return <span className="pm-signal" data-state={event === 'roamed' && status === 'online' ? 'switching' : status}>
    <Icon size={16} aria-hidden="true" />
    <span className="pm-signal-text">{compact && showNumber ? strength : label}</span>
    {compact && latencyMs != null && showNumber && <span className="pm-latency">{Math.round(latencyMs)} ms</span>}
  </span>;
}

export function ConnectionButton({ connection, vi, expanded, onClick, buttonRef }) {
  const { status, ssid, percent, latencyMs } = connection;
  const label = [vi ? 'Kết nối robot' : 'Robot connection', 'Wi-Fi', ssid, statusLabels[status][vi ? 0 : 1],
    percent != null && `${percent}%`, latencyMs != null && `${Math.round(latencyMs)} ms`].filter(Boolean).join(' · ');
  return <button className="pm-connection-button" ref={buttonRef} type="button" aria-label={label} title={label}
    onClick={onClick} aria-expanded={expanded} aria-haspopup="dialog">
    <Signal connection={connection} vi={vi} compact />
    <ChevronDown size={13} aria-hidden="true" />
  </button>;
}

const timeOfDay = (timestamp) => new Date(timestamp).toLocaleTimeString('vi-VN', { hour12: false });

export function ConnectionDetails({ connection, vi }) {
  const { status, ssid, bssid, percent, dbm, latencyMs, latencySource, samples, packetLoss, internet,
    mqttConnected, rosConnected, mode, speed, receivedAt, event } = connection;
  const text = (vn, en) => vi ? vn : en;
  const missing = text('Chưa có dữ liệu', 'No data');
  const link = (value) => value == null ? missing
    : value ? text('Đã kết nối', 'Connected') : text('Mất kết nối', 'Disconnected');
  const strength = [dbm != null && `${dbm} dBm`, percent != null && `${percent}%`].filter(Boolean).join(' · ');
  const latencyLabel = latencySource === 'mqtt' ? text('Phản hồi MQTT', 'MQTT ACK')
    : latencySource === 'http' ? text('Phản hồi Pi (HTTP)', 'Pi response (HTTP)')
      : text('Độ trễ tới router', 'Gateway latency');
  const roamLabel = {
    switching: text('Đang chuyển điểm phát', 'Switching access points'),
    deferred: text('Chờ robot dừng', 'Waiting for idle robot'),
    profile_locked: text('Kiểm tra cấu hình Wi-Fi', 'Check Wi-Fi profile'),
    no_better_ap: text('Chưa có điểm tốt hơn', 'No better access point'),
    scan_failed: text('Chưa quét được', 'Scan unavailable'),
    cooldown: text('Chờ kiểm tra lại', 'Cooling down'),
  }[connection.roaming];
  const outcome = {
    roamed: text('Đã chuyển', 'Switched'), restored: text('Đã về điểm cũ', 'Rolled back'),
    unchanged: text('Không đổi', 'Unchanged'), unverified: text('Chưa xác minh', 'Unverified'),
  }[connection.lastRoam];
  const rows = [
    [text('Tín hiệu', 'Signal'), strength],
    [latencyLabel, latencyMs != null ? `${Number(latencyMs.toFixed(1))} ms` : null],
    [text('Mất gói tới router', 'Gateway loss'), packetLoss != null
      ? `${packetLoss}% · ${samples} ${text('gói', 'probes')}` : null],
    [text('Tốc độ liên kết', 'Link speed'), speed],
    [text('Điểm phát (BSSID)', 'Access point (BSSID)'), bssid],
    [text('Tự đổi điểm phát', 'Smart roaming'), connection.smartRoaming == null ? missing
      : connection.smartRoaming ? roamLabel || text('Đang theo dõi', 'Monitoring') : text('Tắt', 'Off')],
    ...(outcome ? [[text('Lần thử gần nhất', 'Last attempt'), outcome]] : []),
    [text('Giảm tải Wi-Fi', 'Wi-Fi load reduction'), connection.limited == null ? missing
      : connection.limited ? text('Đang giảm tải', 'Active') : text('Bình thường', 'Normal')],
    ...(connection.roamedAt ? [[text('Đổi điểm phát lúc', 'Last AP change'), timeOfDay(connection.roamedAt)]] : []),
    ['Internet', link(internet), internet],
    ['Pi → Backend', link(connection.backend), connection.backend],
    ['Pi → MQTT', link(connection.piMqtt), connection.piMqtt],
    ['MQTT', link(mqttConnected), mqttConnected],
    ['ROS 2', mode === 'pi' ? text('Cục bộ trên Pi', 'Local on Pi') : link(rosConnected), rosConnected],
    [text('Điều khiển', 'Controller'), mode === 'pi' ? 'Pi 5' : mode === 'ros' ? 'WSL / ROS 2' : null],
  ];
  return <div className="pm-net-details">
    <div className="pm-net-summary">
      <strong title={ssid || undefined}>{ssid || 'Wi-Fi'}</strong>
      <Signal connection={connection} vi={vi} />
    </div>
    {event === 'roamed' && <p role="status">{text('Đã chuyển điểm phát cùng mạng.', 'Switched access points on this network.')}</p>}
    <dl>
      {rows.map(([label, value, ok]) => <div key={label}>
        <dt>{label}</dt>
        <dd data-state={!value || value === missing ? 'unknown' : ok === true ? 'online' : ok === false ? 'offline' : undefined}>
          {value || missing}
        </dd>
      </div>)}
    </dl>
    <p className="pm-net-time">{receivedAt
      ? `${text('Cập nhật phần cứng', 'Hardware update')} · ${timeOfDay(receivedAt)}`
      : statusLabels[status][vi ? 0 : 1]}</p>
  </div>;
}

export function WorkflowConnection({ connection, vi }) {
  return <details className="pm-net-workflow">
    <summary>
      <strong>{vi ? 'Kết nối robot' : 'Robot connection'}</strong>
      <Signal connection={connection} vi={vi} compact />
      <ChevronDown size={15} aria-hidden="true" />
    </summary>
    <ConnectionDetails connection={connection} vi={vi} />
  </details>;
}

const notices = {
  weak: ['Wi-Fi yếu', 'Weak Wi-Fi'],
  limited: ['Đang giảm tải camera và bản đồ', 'Reducing camera and map traffic'],
  offline: ['Robot đã mất Wi-Fi', 'Robot Wi-Fi disconnected'],
  unreachable: ['Pi không phản hồi · Chưa có trạng thái mới', 'Pi unreachable · No new status'],
  unavailable: ['Chưa cập nhật được kết nối robot', 'Robot connection update unavailable'],
  switching: ['Robot đang chuyển mạng Wi-Fi', 'Robot is switching Wi-Fi networks'],
  roamed: ['Đã chuyển điểm phát Wi-Fi', 'Wi-Fi access point changed'],
  network: ['Đã đổi mạng Wi-Fi', 'Wi-Fi network changed'],
  recovered: ['Đã nhận lại trạng thái robot', 'Robot updates resumed'],
  internet: ['Đã có Internet trở lại', 'Internet restored'],
  stronger: ['Tín hiệu Wi-Fi đã ổn định', 'Wi-Fi signal recovered'],
  noInternet: ['Pi chưa truy cập được Internet', 'Pi cannot reach the Internet'],
  backend: ['Pi mất kết nối backend', 'Backend unreachable from Pi'],
  mqtt: ['Mất kết nối MQTT', 'MQTT disconnected'],
};

export function ConnectionNotice({ connection, vi }) {
  const { status, event, internet, ssid } = connection;
  const key = !['weak', 'online'].includes(status) ? status
    : internet === false ? 'noInternet' : connection.backend === false ? 'backend'
      : connection.piMqtt === false || connection.mqttConnected === false ? 'mqtt'
        : connection.limited ? 'limited' : notices[status] ? status : event;
  const label = notices[key]?.[vi ? 0 : 1];
  if (!label) return null;
  const Icon = ['roamed', 'switching', 'network'].includes(key) ? RefreshCw
    : ['offline', 'unreachable', 'unavailable', 'noInternet'].includes(key) ? WifiOff : Wifi;
  return <div className="pm-net-notice" data-state={key} role="status">
    <Icon size={15} aria-hidden="true" /><span>{label}{ssid && ` · ${ssid}`}</span>
  </div>;
}
