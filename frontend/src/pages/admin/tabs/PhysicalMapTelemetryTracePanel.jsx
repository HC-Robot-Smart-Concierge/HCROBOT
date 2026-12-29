import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Navigation,
  RefreshCw,
  ScrollText,
  Trash2,
  XCircle,
} from 'lucide-react';
import { getAuthHeaders } from '../../../services/authApi';

const REFRESH_MS = 2500;

const OVERALL_STYLE = {
  healthy: {
    label: 'Ổn định',
    labelEn: 'Healthy',
    badge: 'bg-[#E7F3EC] text-[#286342] border-[#C5DEC9]',
  },
  degraded: {
    label: 'Thiếu / Chậm',
    labelEn: 'Degraded',
    badge: 'bg-[#FDF6E3] text-[#7A5D18] border-[#E8D5A3]',
  },
  error: {
    label: 'Đang lỗi',
    labelEn: 'Error',
    badge: 'bg-[#FBEAE8] text-[#9C3B36] border-[#E8C5C2]',
  },
};

const STAGE_STYLE = {
  ok: {
    dot: 'bg-[#286342]',
    box: 'bg-white border-[#C5DEC9]',
    text: 'text-[#286342]',
    Icon: CheckCircle2,
  },
  warn: {
    dot: 'bg-[#B78420]',
    box: 'bg-[#FDF6E3]/70 border-[#E8D5A3]',
    text: 'text-[#7A5D18]',
    Icon: AlertTriangle,
  },
  error: {
    dot: 'bg-[#9C3B36]',
    box: 'bg-[#FBEAE8]/80 border-[#E8C5C2]',
    text: 'text-[#9C3B36]',
    Icon: XCircle,
  },
  idle: {
    dot: 'bg-[#8A8173]',
    box: 'bg-[#FAF6EB] border-[#E2D8C8]',
    text: 'text-[#4E4A42]',
    Icon: Clock,
  },
};

const ERROR_SOURCE_LABELS = {
  config: { vi: 'Cấu hình Backend (.env)', en: 'Backend Config (.env)' },
  backend: { vi: 'Backend FastAPI', en: 'Backend FastAPI' },
  broker: { vi: 'Mosquitto Broker', en: 'Mosquitto Broker' },
  broker_or_network: { vi: 'Mạng / Mosquitto Broker', en: 'Network / Mosquitto Broker' },
  network_or_broker: { vi: 'Mạng / Mosquitto Broker', en: 'Network / Mosquitto Broker' },
  network_or_pi5: { vi: 'Mạng / Raspberry Pi 5', en: 'Network / Raspberry Pi 5' },
  pi5_lwt: { vi: 'Raspberry Pi 5 (LWT Offline)', en: 'Raspberry Pi 5 (LWT Offline)' },
  pi5_not_publishing: { vi: 'Raspberry Pi 5 (chưa gửi)', en: 'Raspberry Pi 5 (not publishing)' },
  pi5_or_network: { vi: 'Pi 5 / Đường truyền mạng', en: 'Pi 5 / Network' },
  pi5_command_exec: { vi: 'Thực thi lệnh trên Pi 5', en: 'Pi 5 Command Exec' },
  pi5_stuck: { vi: 'Robot bị kẹt (Pi 5)', en: 'Robot Stuck (Pi 5)' },
  pi5_alert: { vi: 'Cảnh báo từ Pi 5', en: 'Pi 5 Alert' },
  telemetry_stale: { vi: 'Gián đoạn đường truyền', en: 'Stale Telemetry' },
  sensor_missing: { vi: 'Thiếu dữ liệu cảm biến/vị trí', en: 'Missing Sensor/Pose Data' },
  hardware_missing: { vi: 'Thiếu dữ liệu phần cứng', en: 'Missing Hardware Data' },
};

export default function PhysicalMapTelemetryTracePanel({ language = 'VI' }) {
  const isEn = language === 'EN';
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [filterMode, setFilterMode] = useState('all'); // 'all' | 'issues' | 'commands'
  const [fetchError, setFetchError] = useState(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const inFlightRef = useRef(false);

  const fetchTrace = useCallback(
    async ({ manual = false } = {}) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      if (manual) setRefreshing(true);

      try {
        const res = await fetch(`/api/v1/operations/robot/telemetry-trace?lang=${isEn ? 'en' : 'vi'}`, {
          headers: getAuthHeaders(),
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        setData(json);
        setFetchError(null);
        setLastUpdatedAt(new Date());
      } catch (err) {
        setFetchError(
          err?.message || (isEn ? 'Failed to load telemetry trace' : 'Không tải được log chẩn đoán MQTT')
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
        inFlightRef.current = false;
      }
    },
    [isEn]
  );

  useEffect(() => {
    fetchTrace();
  }, [fetchTrace]);

  useEffect(() => {
    const id = setInterval(() => {
      fetchTrace();
    }, REFRESH_MS);
    return () => clearInterval(id);
  }, [fetchTrace]);

  const handleClearLog = async () => {
    setClearing(true);
    try {
      await fetch('/api/v1/operations/robot/telemetry-trace/clear', {
        method: 'POST',
        headers: getAuthHeaders(),
      });
    } catch {
      // fetchTrace below will sync current state
    } finally {
      setClearing(false);
      fetchTrace({ manual: true });
    }
  };

  const filteredEvents = useMemo(() => {
    const list = Array.isArray(data?.events) ? data.events : [];
    if (filterMode === 'issues') {
      return list.filter((ev) => ev.status === 'error' || ev.status === 'warn' || (ev.missing_fields?.length || 0) > 0);
    }
    if (filterMode === 'commands') {
      return list.filter((ev) =>
        ['cmd_motion', 'cmd_system', 'command_ack', 'command_ack_timeout', 'fallback_transport'].includes(ev.stage)
      );
    }
    return list;
  }, [data, filterMode]);

  const overallKey = data?.overall_status || 'error';
  const overallStyle = OVERALL_STYLE[overallKey] || OVERALL_STYLE.error;
  const diagnosis = data?.diagnosis || null;
  const stages = Array.isArray(data?.stages) ? data.stages : [];
  const missingFields = Array.isArray(data?.missing_fields) ? data.missing_fields : [];
  const staleFields = Array.isArray(data?.stale_fields) ? data.stale_fields : [];
  const latestPose = data?.latest_pose || null;
  const counters = data?.counters || {};

  const errorSourceLabel = diagnosis?.error_source
    ? (ERROR_SOURCE_LABELS[diagnosis.error_source]?.[isEn ? 'en' : 'vi'] || diagnosis.error_source)
    : null;

  return (
    <div className="space-y-2.5 text-[#252823]">
      {/* Header tong quan */}
      <div className="p-2.5 rounded-xl bg-[#F2ECE1] border border-[#D3BF9C] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <ScrollText className="w-3.5 h-3.5 text-[#9E8055] shrink-0" />
            <span className="text-xs font-semibold truncate">MQTT Trace & Log</span>
          </div>
          <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 ${overallStyle.badge}`}>
            {isEn ? overallStyle.labelEn : overallStyle.label}
          </span>
        </div>

        <div className="flex items-center justify-between gap-1.5 text-[10px] text-[#4E4A42]">
          <div className="flex items-center gap-1.5 min-w-0 truncate">
            <span>
              {lastUpdatedAt
                ? `${isEn ? 'Updated' : 'Cập nhật'}: ${lastUpdatedAt.toLocaleTimeString('vi-VN', { hour12: false })}`
                : (isEn ? 'Loading...' : 'Đang tải...')}
            </span>
            {data?.broker && <span className="font-mono text-[#252823] truncate">· {data.broker}</span>}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleClearLog}
              disabled={clearing}
              className="p-1 rounded border border-[#D3BF9C] bg-white hover:bg-[#FAF6EB] text-[#4E4A42] hover:text-[#9C3B36] cursor-pointer disabled:opacity-50"
              title={isEn ? 'Clear trace log' : 'Xóa nhật ký trace'}
            >
              <Trash2 className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => fetchTrace({ manual: true })}
              disabled={refreshing}
              className="p-1 rounded border border-[#D3BF9C] bg-white hover:bg-[#FAF6EB] text-[#252823] cursor-pointer disabled:opacity-50"
              title={isEn ? 'Refresh now' : 'Làm mới ngay'}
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

      {loading && !data ? (
        <div className="p-4 rounded-xl bg-[#F2ECE1] border border-[#D3BF9C] text-center text-[11px] text-[#4E4A42] flex items-center justify-center gap-2">
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#9E8055]" />
          <span>{isEn ? 'Loading MQTT diagnostics...' : 'Đang tải chẩn đoán luồng MQTT...'}</span>
        </div>
      ) : (
        <>
          {/* 1. Chan doan loi hien tai: loi do cai gi, loi o dau */}
          {diagnosis && (
            <div
              className={`p-2.5 rounded-xl border space-y-1 ${
                !diagnosis.has_issue
                  ? 'bg-[#E7F3EC] border-[#C5DEC9] text-[#286342]'
                  : overallKey === 'degraded'
                    ? 'bg-[#FDF6E3] border-[#E8D5A3] text-[#7A5D18]'
                    : 'bg-[#FBEAE8] border-[#E8C5C2] text-[#9C3B36]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="text-[11px] font-semibold leading-snug">{diagnosis.title}</div>
                {errorSourceLabel && (
                  <span className="px-1.5 py-0.5 rounded bg-white/80 border border-current/20 text-[9.5px] font-semibold shrink-0">
                    {errorSourceLabel}
                  </span>
                )}
              </div>
              {diagnosis.reason && (
                <p className="text-[10.5px] leading-snug opacity-90 break-words">{diagnosis.reason}</p>
              )}
              {diagnosis.suggestion && (
                <p className="text-[10px] leading-snug pt-0.5 border-t border-current/15 opacity-95">
                  <span className="font-semibold">{isEn ? 'Fix: ' : 'Gợi ý: '}</span>
                  {diagnosis.suggestion}
                </p>
              )}
            </div>
          )}

          {/* 2. Luong du lieu 4 chang */}
          <div className="p-2.5 rounded-xl bg-white border border-[#D3BF9C] space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-[#252823]">
                {isEn ? 'Data Pipeline (4 Hops)' : 'Luồng dữ liệu (4 chặng)'}
              </span>
              <span className="text-[10px] font-mono text-[#4E4A42]">
                {counters.sensor_hz || 0} Hz · {counters.sensors_received || 0}s / {counters.hardware_received || 0}hw
              </span>
            </div>

            <div className="space-y-1.5">
              {stages.map((st) => {
                const style = STAGE_STYLE[st.status] || STAGE_STYLE.idle;
                const Icon = style.Icon;
                return (
                  <div
                    key={st.id}
                    className={`px-2 py-1.5 rounded-lg border flex items-start gap-2 ${style.box}`}
                  >
                    <Icon className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${style.text}`} />
                    <div className="min-w-0 flex-1">
                      <div className="text-[10.5px] font-semibold text-[#252823] leading-tight">
                        {isEn ? (st.title_en || st.title) : st.title}
                      </div>
                      <div className="text-[10px] text-[#4E4A42] leading-snug break-words">{st.summary}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 3. Tom tat gon Robot Pose (MQTT) & truong dang bi thieu */}
          <div className="p-2.5 rounded-xl bg-white border border-[#D3BF9C] space-y-1.5">
            <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-[#FAF6EB] border border-[#E5DCCD] text-[10.5px]">
              <span className="inline-flex items-center gap-1 text-[#4E4A42]">
                <Navigation className="w-3 h-3 text-[#9E8055]" />
                {isEn ? 'Pose (MQTT)' : 'Vị trí (MQTT)'}
              </span>
              <span className="font-mono font-semibold text-[#252823]">
                {latestPose
                  ? `x=${Number(latestPose.x ?? 0).toFixed(2)} y=${Number(latestPose.y ?? 0).toFixed(2)} ${Math.round(Number(latestPose.yaw ?? 0))}°`
                  : (isEn ? 'Missing' : 'Chưa có')}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1 text-[9.5px]">
              <span className="text-[#4E4A42] font-medium mr-0.5">
                {isEn ? 'Missing:' : 'Đang thiếu:'}
              </span>
              {missingFields.length === 0 && staleFields.length === 0 ? (
                <span className="px-1.5 py-0.5 rounded bg-[#E7F3EC] border border-[#C5DEC9] text-[#286342] font-semibold">
                  {isEn ? 'None (all fields OK)' : 'Không có (đủ dữ liệu)'}
                </span>
              ) : (
                <>
                  {staleFields.map((sf) => (
                    <span
                      key={`stale-${sf}`}
                      className="px-1.5 py-0.5 rounded bg-[#FDF6E3] border border-[#E8D5A3] text-[#7A5D18] font-mono"
                    >
                      {isEn ? 'stale:' : 'cũ:'} {sf}
                    </span>
                  ))}
                  {missingFields.map((mf) => (
                    <span
                      key={`miss-${mf}`}
                      className="px-1.5 py-0.5 rounded bg-[#FBEAE8] border border-[#E8C5C2] text-[#9C3B36] font-mono"
                    >
                      -{mf}
                    </span>
                  ))}
                </>
              )}
            </div>
          </div>

          {/* 4. Khung Nhat ky Trace Log */}
          <div className="p-2.5 rounded-xl bg-white border border-[#D3BF9C] space-y-2">
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-[11px] font-semibold text-[#252823]">
                {isEn ? 'Live Trace Log' : 'Nhật ký gửi / nhận'}
              </span>
              <div className="flex items-center gap-1">
                {[
                  { id: 'all', vi: 'Tất cả', en: 'All' },
                  { id: 'issues', vi: 'Lỗi/Thiếu', en: 'Issues' },
                  { id: 'commands', vi: 'Lệnh/ACK', en: 'Cmd' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilterMode(tab.id)}
                    className={`px-1.5 py-0.5 rounded text-[9.5px] font-medium border cursor-pointer transition-colors ${
                      filterMode === tab.id
                        ? 'bg-[#9E8055] text-[#FAF6EB] border-[#9E8055]'
                        : 'bg-[#FAF6EB] text-[#4E4A42] border-[#D3BF9C] hover:bg-[#F2ECE1]'
                    }`}
                  >
                    {isEn ? tab.en : tab.vi}
                  </button>
                ))}
              </div>
            </div>

            {filteredEvents.length === 0 ? (
              <div className="py-4 px-2 text-center text-[10.5px] text-[#4E4A42] bg-[#FAF6EB] rounded-lg border border-dashed border-[#D3BF9C]">
                {isEn ? 'No trace events yet.' : 'Chưa có sự kiện nào phù hợp bộ lọc.'}
              </div>
            ) : (
              <div className="max-h-72 overflow-y-auto space-y-1.5 pr-0.5">
                {filteredEvents.map((ev) => {
                  const evStyle = STAGE_STYLE[ev.status] || STAGE_STYLE.idle;
                  const srcLabel = ev.error_source
                    ? (ERROR_SOURCE_LABELS[ev.error_source]?.[isEn ? 'en' : 'vi'] || ev.error_source)
                    : null;
                  return (
                    <div
                      key={ev.id}
                      className="p-2 rounded-lg bg-[#FAF6EB] border border-[#E5DCCD] space-y-0.5 text-[10px]"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${evStyle.dot}`} />
                          <span className="font-mono text-[9.5px] text-[#4E4A42] shrink-0">{ev.time_str}</span>
                          <span className="inline-flex items-center gap-0.5 text-[9.5px] font-mono text-[#7A5D18] truncate">
                            <ArrowRight className="w-2.5 h-2.5 shrink-0" />
                            {ev.direction}
                          </span>
                        </div>
                        <span className="px-1 py-0.2 rounded bg-white border border-[#D3BF9C] font-mono text-[9px] text-[#4E4A42] shrink-0">
                          {ev.channel}
                        </span>
                      </div>

                      <div className="font-semibold text-[#252823] leading-snug break-words">
                        {ev.summary}
                      </div>

                      {ev.detail && (
                        <div className="text-[9.5px] text-[#4E4A42] leading-snug break-words">
                          {ev.detail}
                        </div>
                      )}

                      {(srcLabel || (ev.missing_fields && ev.missing_fields.length > 0)) && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {srcLabel && (
                            <span className="px-1.5 py-0.5 rounded bg-[#FBEAE8] border border-[#E8C5C2] text-[#9C3B36] text-[9px] font-semibold">
                              {isEn ? 'Source: ' : 'Lỗi tại: '}
                              {srcLabel}
                            </span>
                          )}
                          {Array.isArray(ev.missing_fields) && ev.missing_fields.map((mf) => (
                            <span
                              key={`${ev.id}-${mf}`}
                              className="px-1.5 py-0.5 rounded bg-[#FDF6E3] border border-[#E8D5A3] text-[#7A5D18] text-[9px] font-mono"
                            >
                              -{mf}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
