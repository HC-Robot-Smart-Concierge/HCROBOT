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
        const params = new URLSearchParams();
        if (pi5Ip) params.set('target_ip', pi5Ip);
        params.set('lang', isEn ? 'en' : 'vi');
        const res = await fetch(`/api/v1/operations/robot/hardware-status?${params.toString()}`, {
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
    const id = setInterval(() => {
      fetchStatus();
    }, AUTO_REFRESH_MS);
    return () => clearInterval(id);
  }, [fetchStatus]);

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

                {/* Khoang cach 4 mat sieu am (Sonar cm) realtime */}
                {device.id === 'esp32' && device.sonar_distances && (
                  <div className="pt-1 space-y-1">
                    <div className="flex items-center justify-between text-[9.5px] text-[#4E4A42]">
                      <span className="font-semibold">
                        {isEn ? 'Ultrasonic Distance (cm)' : 'Khoảng cách siêu âm (cm)'}
                      </span>
                      <span className="font-mono text-[9px] opacity-85">
                        {isEn
                          ? `Stop ≤${device.sonar_thresholds?.front ?? 15}/${device.sonar_thresholds?.rear ?? 12}cm`
                          : `Phanh ≤${device.sonar_thresholds?.front ?? 15}/${device.sonar_thresholds?.rear ?? 12}cm`}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {[
                        { key: 'front', vi: 'Trước', en: 'Front' },
                        { key: 'rear', vi: 'Sau', en: 'Rear' },
                        { key: 'left', vi: 'Trái', en: 'Left' },
                        { key: 'right', vi: 'Phải', en: 'Right' },
                      ].map((s) => {
                        const raw = device.sonar_distances[s.key];
                        const hasVal = typeof raw === 'number' && Number.isFinite(raw);
                        const stopLimit = Number(device.sonar_thresholds?.[s.key] ?? (s.key === 'rear' ? 12 : 15));
                        const tone = !hasVal
                          ? 'bg-[#FAF6EB] border-[#E5DCCD] text-[#8A8173]'
                          : raw <= stopLimit
                            ? 'bg-[#FBEAE8] border-[#E8C5C2] text-[#9C3B36]'
                            : raw <= 60
                              ? 'bg-[#FDF6E3] border-[#E8D5A3] text-[#7A5D18]'
                              : 'bg-[#E7F3EC] border-[#C5DEC9] text-[#286342]';
                        return (
                          <div
                            key={s.key}
                            className={`px-1 py-1 rounded-lg border text-center ${tone}`}
                            title={`${isEn ? s.en : s.vi}: ${hasVal ? `${raw.toFixed(1)} cm` : 'None'} (stop ≤ ${stopLimit} cm)`}
                          >
                            <div className="text-[9px] font-medium opacity-85">
                              {isEn ? s.en : s.vi}
                            </div>
                            <div className="text-[10px] font-mono font-bold leading-tight">
                              {hasVal ? `${raw.toFixed(0)}cm` : '—'}
                            </div>
                          </div>
                        );
                      })}
                    </div>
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
