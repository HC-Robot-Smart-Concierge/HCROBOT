import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Camera,
  CheckCircle2,
  Cpu,
  Gauge,
  HelpCircle,
  Network,
  Radar,
  Radio,
  RefreshCw,
  Wifi,
  XCircle,
} from 'lucide-react';
import { getAuthHeaders } from '../../../services/authApi';

const AUTO_REFRESH_MS = 3000;

const DEVICE_ICONS = {
  wifi: Wifi,
  pi5: Cpu,
  lidar: Radar,
  camera: Camera,
  esp32: Radio,
  motor: Gauge,
  mqtt: Activity,
  ros2: Network,
};

const STATUS_STYLE = {
  online: {
    label: 'Đã kết nối',
    labelEn: 'Connected',
    badge: 'bg-[#E7F3EC] text-[#286342] border-[#C5DEC9]',
    dot: 'bg-[#286342]',
    Icon: CheckCircle2,
  },
  degraded: {
    label: 'Chập chờn / Cảnh báo',
    labelEn: 'Warning',
    badge: 'bg-[#FDF6E3] text-[#7A5D18] border-[#E8D5A3]',
    dot: 'bg-[#B78420]',
    Icon: AlertTriangle,
  },
  offline: {
    label: 'Mất kết nối',
    labelEn: 'Disconnected',
    badge: 'bg-[#FBEAE8] text-[#9C3B36] border-[#E8C5C2]',
    dot: 'bg-[#9C3B36]',
    Icon: XCircle,
  },
  unknown: {
    label: 'Chưa xác định',
    labelEn: 'Unknown',
    badge: 'bg-[#F2ECE1] text-[#4E4A42] border-[#D3BF9C]',
    dot: 'bg-[#8A8173]',
    Icon: HelpCircle,
  },
};

function formatLatencyQuality(latencyMs, isEn) {
  if (typeof latencyMs !== 'number' || !Number.isFinite(latencyMs)) return null;
  if (latencyMs <= 50) return isEn ? 'Fast' : 'Nhanh';
  if (latencyMs <= 150) return isEn ? 'Normal' : 'Ổn định';
  return isEn ? 'Slow' : 'Chậm';
}

export default function PhysicalMapHardwareStatusPanel({
  pi5Ip,
  isPiConnected,
  isRosConnected,
  rosbridgeUrl,
  nav2Runtime,
  language = 'VI',
}) {
  const isEn = language === 'EN';
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [reconnectingLidar, setReconnectingLidar] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [fetchError, setFetchError] = useState(null);
  const [clientRttMs, setClientRttMs] = useState(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const inFlightRef = useRef(false);

  const fetchStatus = useCallback(
    async ({ manual = false } = {}) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      if (manual) setRefreshing(true);

      const started = performance.now();
      try {
        const query = pi5Ip ? `?target_ip=${encodeURIComponent(pi5Ip)}` : '';
        const res = await fetch(`/api/v1/operations/robot/hardware-status${query}`, {
          headers: getAuthHeaders(),
          cache: 'no-store',
        });
        const rtt = Math.round(performance.now() - started);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = await res.json();
        setPayload(data);
        setClientRttMs(rtt);
        setFetchError(null);
        setLastUpdatedAt(new Date());
      } catch (err) {
        setFetchError(err?.message || (isEn ? 'Failed to query hardware status' : 'Không kiểm tra được trạng thái phần cứng'));
      } finally {
        setLoading(false);
        setRefreshing(false);
        inFlightRef.current = false;
      }
    },
    [pi5Ip, isEn]
  );

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const id = setInterval(() => {
      fetchStatus();
    }, AUTO_REFRESH_MS);
    return () => clearInterval(id);
  }, [autoRefresh, fetchStatus]);

  const handleReconnectLidar = async () => {
    setReconnectingLidar(true);
    try {
      await fetch('/api/v1/operations/robot/pi5/map/connect_lidar', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      });
    } catch {
      // fetchStatus below will report the latest state
    } finally {
      setReconnectingLidar(false);
      fetchStatus({ manual: true });
    }
  };

  const devices = useMemo(() => {
    const base = Array.isArray(payload?.devices) ? [...payload.devices] : [];

    // Bo sung trang thai Pi 5 WebSocket ngay tren card Pi 5
    const enriched = base.map((item) => {
      if (item.id !== 'pi5') return item;
      const metrics = Array.isArray(item.metrics) ? [...item.metrics] : [];
      metrics.push(isPiConnected ? 'WS Live' : 'WS Off');
      return { ...item, metrics };
    });

    // Them card MQTT (Mosquitto) Bridge neu backend tra ve trang thai mqtt
    const mqttInfo = payload?.mqtt;
    if (mqttInfo && typeof mqttInfo === 'object') {
      const brokerUp = Boolean(mqttInfo.broker_connected);
      const robotUp = mqttInfo.robot_online === true;
      const lwtOffline = brokerUp && mqttInfo.robot_online === false;
      const mqttSpeedParts = [];
      if (typeof mqttInfo.last_ack_rtt_ms === 'number') {
        mqttSpeedParts.push(`ACK ${Math.round(mqttInfo.last_ack_rtt_ms)} ms`);
      }
      if (typeof mqttInfo.sensor_hz === 'number' && mqttInfo.sensor_hz > 0) {
        mqttSpeedParts.push(`${mqttInfo.sensor_hz} Hz`);
      }
      const mqttMetrics = [`${mqttInfo.broker_host || '127.0.0.1'}:${mqttInfo.broker_port || 1883}`];
      if (robotUp) {
        mqttMetrics.push('QoS 1 Cmd', 'QoS 0 Sensors', 'LWT Ready');
      } else if (lwtOffline) {
        mqttMetrics.push(`LWT: ${mqttInfo.lwt_reason || 'offline'}`);
      } else {
        mqttMetrics.push('HTTP/UDP Fallback');
      }
      enriched.push({
        id: 'mqtt',
        name: 'MQTT Bridge (Mosquitto)',
        category: 'bridge',
        connected: brokerUp && robotUp,
        status: brokerUp && robotUp ? 'online' : brokerUp ? 'degraded' : 'unknown',
        speed: mqttSpeedParts.length > 0 ? mqttSpeedParts.join(' · ') : (brokerUp ? 'QoS 1 / QoS 0' : null),
        latency_ms: typeof mqttInfo.last_ack_rtt_ms === 'number' ? mqttInfo.last_ack_rtt_ms : null,
        endpoint: `${mqttInfo.broker_host || '127.0.0.1'}:${mqttInfo.broker_port || 1883}`,
        metrics: mqttMetrics,
        detail:
          brokerUp && robotUp
            ? (isEn ? 'Pi 5 online via MQTT (QoS 1 commands, QoS 0 sensors)' : 'Pi 5 đang online qua MQTT (QoS 1 lệnh, QoS 0 cảm biến)')
            : lwtOffline
              ? (isEn ? `Pi 5 reported offline by LWT (${mqttInfo.lwt_reason || 'disconnected'})` : `LWT báo Pi 5 mất kết nối (${mqttInfo.lwt_reason || 'disconnected'}) — fallback HTTP/UDP`)
              : brokerUp
                ? (isEn ? 'Mosquitto connected, waiting for Pi 5 MQTT client' : 'Đã nối Mosquitto, đang chờ Pi 5 kết nối (fallback HTTP/UDP)')
                : (isEn ? 'Mosquitto offline — automatically using HTTP/UDP fallback' : 'Mosquitto chưa chạy — đang tự động dùng HTTP/UDP fallback'),
      });
    }

    // Them card ROS 2 / ROSBridge tu trang thai ket noi thuc te tren trinh duyet
    const navMode = nav2Runtime?.mode || 'OFFLINE';
    enriched.push({
      id: 'ros2',
      name: 'ROS 2 / ROSBridge',
      category: 'bridge',
      connected: Boolean(isRosConnected),
      status: isRosConnected ? 'online' : 'offline',
      speed: isRosConnected ? `Nav2: ${navMode}` : null,
      latency_ms: null,
      endpoint: rosbridgeUrl,
      metrics: [rosbridgeUrl || 'ws://127.0.0.1:9090'],
      detail: isRosConnected
        ? (isEn ? 'ROSBridge WebSocket connected' : 'Đã kết nối ROSBridge WebSocket')
        : (isEn ? 'ROSBridge WebSocket is offline' : 'Chưa kết nối được tới ROSBridge WebSocket'),
    });

    return enriched;
  }, [payload, isPiConnected, isRosConnected, rosbridgeUrl, nav2Runtime, isEn]);

  const summary = useMemo(() => {
    const total = devices.length;
    const online = devices.filter((d) => d.status === 'online').length;
    const degraded = devices.filter((d) => d.status === 'degraded').length;
    const overall =
      total > 0 && online === total
        ? 'online'
        : online === 0 && degraded === 0
          ? 'offline'
          : 'degraded';
    return { total, online, degraded, overall };
  }, [devices]);

  const overallStyle = STATUS_STYLE[summary.overall] || STATUS_STYLE.unknown;
  const piOnline = Boolean(devices.find((d) => d.id === 'pi5')?.connected);

  return (
    <div className="space-y-2.5 text-[#252823]">
      {/* Tong quan & dieu khien lam moi */}
      <div className="p-2.5 rounded-xl bg-[#F2ECE1] border border-[#D3BF9C] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Activity className="w-3.5 h-3.5 text-[#9E8055] shrink-0" />
            <span className="text-xs font-semibold truncate">
              {isEn ? 'Hardware Connectivity' : 'Kết nối phần cứng'}
            </span>
          </div>
          <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 ${overallStyle.badge}`}>
            {summary.online}/{summary.total} {isEn ? 'Online' : 'Sẵn sàng'}
          </span>
        </div>

        <div className="flex items-center justify-between gap-1.5 text-[10px] text-[#4E4A42]">
          <div className="flex items-center gap-2 min-w-0 truncate">
            <span>
              {lastUpdatedAt
                ? `${isEn ? 'Checked' : 'Cập nhật'}: ${lastUpdatedAt.toLocaleTimeString('vi-VN', { hour12: false })}`
                : (isEn ? 'Checking...' : 'Đang kiểm tra...')}
            </span>
            {clientRttMs != null && (
              <span className="font-mono text-[#252823]">· API {clientRttMs}ms</span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`px-1.5 py-0.5 rounded border text-[10px] font-medium cursor-pointer transition-colors ${
                autoRefresh
                  ? 'bg-[#9E8055] text-[#FAF6EB] border-[#9E8055]'
                  : 'bg-white text-[#4E4A42] border-[#D3BF9C] hover:bg-[#FAF6EB]'
              }`}
              title={isEn ? 'Auto refresh every 3s' : 'Tự cập nhật mỗi 3 giây'}
            >
              {autoRefresh ? 'Auto 3s' : (isEn ? 'Paused' : 'Tạm dừng')}
            </button>
            <button
              type="button"
              onClick={() => fetchStatus({ manual: true })}
              disabled={refreshing}
              className="p-1 rounded border border-[#D3BF9C] bg-white hover:bg-[#FAF6EB] text-[#252823] cursor-pointer disabled:opacity-50"
              title={isEn ? 'Refresh now' : 'Kiểm tra lại ngay'}
            >
              <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {fetchError && (
          <div className="px-2 py-1.5 rounded-lg bg-[#FBEAE8] border border-[#E8C5C2] text-[10.5px] text-[#9C3B36]">
            {fetchError}
          </div>
        )}
      </div>

      {/* Danh sach tung thiet bi phan cung */}
      {loading && !payload ? (
        <div className="p-4 rounded-xl bg-[#F2ECE1] border border-[#D3BF9C] text-center text-[11px] text-[#4E4A42] flex items-center justify-center gap-2">
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#9E8055]" />
          <span>{isEn ? 'Scanning hardware devices...' : 'Đang kiểm tra các thiết bị phần cứng...'}</span>
        </div>
      ) : (
        <div className="space-y-2">
          {devices.map((device) => {
            const Icon = DEVICE_ICONS[device.id] || Cpu;
            const style = STATUS_STYLE[device.status] || STATUS_STYLE.unknown;
            const speedQuality = formatLatencyQuality(device.latency_ms, isEn);

            return (
              <div
                key={device.id}
                className="p-2.5 rounded-xl bg-white border border-[#D3BF9C] space-y-1.5"
              >
                {/* Header: Ten thiet bi + trang thai ket noi */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="w-6 h-6 rounded-lg bg-[#F2ECE1] border border-[#E2D8C8] flex items-center justify-center shrink-0 text-[#4E4A42]">
                      <Icon className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-[11.5px] font-semibold text-[#252823] truncate">
                        {device.name}
                      </div>
                      <div className="text-[10px] text-[#4E4A42] leading-tight">
                        {device.connected
                          ? (isEn ? 'Reachable' : 'Kết nối được')
                          : (isEn ? 'Unreachable' : 'Không kết nối được')}
                      </div>
                    </div>
                  </div>

                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 ${style.badge}`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${style.dot}`} />
                    {isEn ? style.labelEn : style.label}
                  </span>
                </div>

                {/* Ten mang Wi-Fi (SSID) cho card Wi-Fi Pi 5 */}
                {device.id === 'wifi' && (
                  <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-[#FAF6EB] border border-[#E5DCCD] text-[10.5px]">
                    <span className="text-[#4E4A42]">
                      {isEn ? 'Wi-Fi Name' : 'Tên Wi-Fi'}
                    </span>
                    <span className="font-mono font-semibold text-[#252823] truncate max-w-[180px]" title={device.ssid || ''}>
                      {device.ssid || '—'}
                    </span>
                  </div>
                )}

                {/* Toc do ket noi */}
                <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-[#FAF6EB] border border-[#E5DCCD] text-[10.5px]">
                  <span className="text-[#4E4A42]">
                    {device.id === 'wifi'
                      ? (isEn ? 'Wi-Fi Speed' : 'Tốc độ Wi-Fi')
                      : (isEn ? 'Speed' : 'Tốc độ')}
                  </span>
                  <div className="flex items-center gap-1.5 font-mono font-semibold text-[#252823]">
                    <span>{device.speed || '—'}</span>
                    {speedQuality && device.connected && (
                      <span className="text-[9.5px] font-sans font-medium px-1.5 py-0.2 rounded bg-white border border-[#D3BF9C] text-[#4E4A42]">
                        {speedQuality}
                      </span>
                    )}
                  </div>
                </div>

                {/* Chi tiet & ly do */}
                {device.detail && (
                  <p className="text-[10.5px] text-[#4E4A42] leading-snug break-words">
                    {device.detail}
                  </p>
                )}

                {/* Thong so phu (cong, baudrate, dien ap, do phan giai...) */}
                {Array.isArray(device.metrics) && device.metrics.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {device.metrics.map((metric, idx) => (
                      <span
                        key={`${device.id}-m-${idx}`}
                        className="px-1.5 py-0.5 rounded bg-[#F2ECE1] border border-[#E2D8C8] text-[9.5px] font-mono text-[#4E4A42]"
                      >
                        {metric}
                      </span>
                    ))}
                  </div>
                )}

                {/* Cam bien con cua ESP32 (Sonar, IMU, Encoder) */}
                {Array.isArray(device.sub_devices) && device.sub_devices.length > 0 && (
                  <div className="grid grid-cols-3 gap-1 pt-0.5">
                    {device.sub_devices.map((sub) => (
                      <div
                        key={sub.id}
                        className={`px-1.5 py-1 rounded-lg border text-center ${
                          sub.ok
                            ? 'bg-[#E7F3EC] border-[#C5DEC9] text-[#286342]'
                            : 'bg-[#FBEAE8] border-[#E8C5C2] text-[#9C3B36]'
                        }`}
                      >
                        <div className="text-[9.5px] font-semibold">{sub.name}</div>
                        <div className="text-[9px] font-mono opacity-90">{sub.label}</div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Nut ket noi lai nhanh cho LiDAR khi Pi 5 online ma LiDAR offline */}
                {device.id === 'lidar' && piOnline && !device.connected && (
                  <button
                    type="button"
                    onClick={handleReconnectLidar}
                    disabled={reconnectingLidar}
                    className="w-full mt-1 px-2 py-1 rounded-lg text-[10.5px] font-semibold bg-[#9E8055] text-[#FAF6EB] hover:bg-[#3A3D36] transition-colors cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
                  >
                    <RefreshCw className={`w-3 h-3 ${reconnectingLidar ? 'animate-spin' : ''}`} />
                    {reconnectingLidar
                      ? (isEn ? 'Reconnecting LiDAR...' : 'Đang kết nối lại LiDAR...')
                      : (isEn ? 'Reconnect LiDAR' : 'Kết nối lại LiDAR')}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
