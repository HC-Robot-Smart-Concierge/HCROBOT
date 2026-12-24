import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Edit3,
  RefreshCw,
  ScrollText,
  Send,
  Sliders,
  AlertTriangle,
  XCircle,
} from 'lucide-react';
import {
  fetchRobotActivityLogs,
  fetchRobotPiConfig,
  updateRobotPiConfig,
} from '../../services/operationsApi';
import { useAppDialog } from '../../context/AppDialogContext';
import { formatSystemDateTime } from '../../utils/systemTimezone';

const DEFAULT_PI_CONFIG = {
  robot_id: 'hc_pi5_01',
  robot_name: 'Rora Smart Concierge Robot',
  default_speed_percent: 50,
  invert_left_direction: false,
  invert_right_direction: true,
  front_stop_cm: 15,
  rear_stop_cm: 12,
  left_stop_cm: 15,
  right_stop_cm: 15,
  turn_clearance_cm: 6,
  lidar_safety: true,
  mqtt_enabled: true,
  mqtt_broker_host: '127.0.0.1',
  mqtt_broker_port: 1883,
  sensor_interval_sec: 0.5,
  hardware_interval_sec: 2.0,
};

const TRANSPORT_LABELS = {
  pi5_http_api: { vi: 'Pi 5 HTTP API (Hot-apply + YAML)', en: 'Pi 5 HTTP API (Hot-apply + YAML)' },
  pi5_ssh_yaml: { vi: 'Pi 5 SSH (settings.yaml)', en: 'Pi 5 SSH (settings.yaml)' },
  offline: { vi: 'Pi 5 ngoại tuyến', en: 'Pi 5 offline' },
};

const EVENT_TYPE_BADGES = {
  PI5_CONFIG_APPLIED: { vi: 'Cấu hình Pi 5', en: 'Pi 5 Config', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  PI5_CONFIG_FAILED: { vi: 'Lỗi cấu hình Pi', en: 'Pi Config Error', cls: 'bg-rose-50 text-rose-800 border-rose-200' },
  PI5_VERIFY_CONNECTION: { vi: 'Xác thực MAC/Pi', en: 'MAC/Pi Verify', cls: 'bg-amber-50 text-amber-900 border-amber-200' },
  ROBOT_PROFILE_CREATED: { vi: 'Khai báo Robot', en: 'Robot Created', cls: 'bg-[#F2ECE1] text-[#252823] border-[#D3BF9C]' },
  ROBOT_PROFILE_UPDATED: { vi: 'Cập nhật hồ sơ', en: 'Profile Updated', cls: 'bg-[#F2ECE1] text-[#252823] border-[#D3BF9C]' },
  MULTI_MAP_NAVIGATION_START: { vi: 'Đổi bản đồ Nav2', en: 'Multi-Map Nav', cls: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  WORKFLOW_RUN_STARTED: { vi: 'Chạy Workflow', en: 'Workflow Start', cls: 'bg-cyan-50 text-cyan-900 border-cyan-200' },
  WORKFLOW_RUN_FINISHED: { vi: 'Xong Workflow', en: 'Workflow Done', cls: 'bg-teal-50 text-teal-900 border-teal-200' },
};

const PI_CONFIG_CACHE_PREFIX = 'hcrobot_pi5_last_config:';

const readCachedPiConfig = (robotId) => {
  if (!robotId) return null;
  try {
    const raw = localStorage.getItem(`${PI_CONFIG_CACHE_PREFIX}${robotId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.config === 'object' && parsed.config) {
      return {
        config: { ...DEFAULT_PI_CONFIG, ...parsed.config },
        syncedAt: parsed.syncedAt || null,
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
};

const writeCachedPiConfig = (robotId, config) => {
  if (!robotId || !config) return;
  try {
    localStorage.setItem(
      `${PI_CONFIG_CACHE_PREFIX}${robotId}`,
      JSON.stringify({ config, syncedAt: new Date().toISOString() })
    );
  } catch {
    // ignore storage errors
  }
};

export const Pi5ConfigAndLogPanel = ({
  robotId,
  host,
  macAddress,
  isRobotOnline = false,
  isEN = false,
  systemTimezone,
  externalLogs = [],
  onToast,
  onPiStatusSync,
}) => {
  const askDialog = useAppDialog();
  const initialCache = readCachedPiConfig(robotId);
  const [loadedConfig, setLoadedConfig] = useState(() => initialCache?.config || null);
  const [lastSyncedAt, setLastSyncedAt] = useState(() => initialCache?.syncedAt || null);
  const [form, setForm] = useState(() => initialCache?.config || DEFAULT_PI_CONFIG);
  const [piMeta, setPiMeta] = useState(null);
  const [isEditing, setIsEditing] = useState(false);
  const [isLoadingConfig, setIsLoadingConfig] = useState(false);
  const [isPushing, setIsPushing] = useState(false);
  const [lastReceipt, setLastReceipt] = useState(null);
  const [configError, setConfigError] = useState('');

  const [serverLogs, setServerLogs] = useState([]);
  const [localLogs, setLocalLogs] = useState([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);
  const [logFilter, setLogFilter] = useState('all'); // 'all' | 'config' | 'connection' | 'map'
  const onPiStatusSyncRef = useRef(onPiStatusSync);
  useEffect(() => {
    onPiStatusSyncRef.current = onPiStatusSync;
  }, [onPiStatusSync]);

  const appendLocalLog = useCallback((entry) => {
    setLocalLogs((prev) => [
      {
        id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        robot_id: robotId,
        ...entry,
      },
      ...prev,
    ].slice(0, 40));
  }, [robotId]);

  const loadLogs = useCallback(async () => {
    setIsLoadingLogs(true);
    try {
      const res = await fetchRobotActivityLogs(robotId, 40);
      setServerLogs(Array.isArray(res?.items) ? res.items : []);
    } catch {
      // Keep existing logs if API temporarily unavailable
    } finally {
      setIsLoadingLogs(false);
    }
  }, [robotId]);

  const loadConfigFromPi = useCallback(async ({ silent = false } = {}) => {
    if (!host) {
      setPiMeta(null);
      setLoadedConfig(null);
      setConfigError(isEN ? 'Set a Pi 5 IP address first to read hardware configuration.' : 'Cần nhập địa chỉ IP Pi 5 để đọc cấu hình trực tiếp từ bo mạch.');
      return;
    }
    setIsLoadingConfig(true);
    setConfigError('');
    try {
      const res = await fetchRobotPiConfig(robotId);
      setPiMeta(res);
      if (onPiStatusSyncRef.current) onPiStatusSyncRef.current(Boolean(res?.ok));
      if (res?.ok && res.config) {
        const merged = { ...DEFAULT_PI_CONFIG, ...res.config };
        setLoadedConfig(merged);
        setForm(merged);
        setLastSyncedAt(new Date().toISOString());
        writeCachedPiConfig(robotId, merged);
        if (!silent) {
          appendLocalLog({
            level: 'INFO',
            event_type: 'PI5_CONFIG_APPLIED',
            actor_id: 'admin',
            message: isEN
              ? `[${robotId}] Read live settings.yaml from Pi 5 (${res.hostname || host} · ${res.transport} · ${res.latency_ms ?? '—'}ms)`
              : `[${robotId}] Đã đọc cấu hình thực tế từ Pi 5 (${res.hostname || host} · ${res.transport} · ${res.latency_ms ?? '—'}ms)`,
            metadata: {
              transport: res.transport,
              latency_ms: res.latency_ms,
              config_path: res.config_path,
              macs: res.mac_addresses,
            },
          });
        }
      } else {
        const err = res?.error || (isEN ? 'Pi 5 is offline.' : 'Pi 5 đang ngoại tuyến.');
        if (!silent) {
          setConfigError(err);
          appendLocalLog({
            level: 'WARNING',
            event_type: 'PI5_CONFIG_FAILED',
            actor_id: 'admin',
            message: `[${robotId}] ${err}`,
          });
        }
      }
    } catch (err) {
      const msg = err?.message || (isEN ? 'Failed to read Pi 5 config.' : 'Không đọc được cấu hình Pi 5.');
      if (!silent) {
        setConfigError(msg);
        appendLocalLog({
          level: 'ERROR',
          event_type: 'PI5_CONFIG_FAILED',
          actor_id: 'admin',
          message: `[${robotId}] ${msg}`,
        });
      }
    } finally {
      setIsLoadingConfig(false);
    }
  }, [host, robotId, isEN, appendLocalLog]);

  // Load cached previous config & logs when switching robot
  useEffect(() => {
    const cached = readCachedPiConfig(robotId);
    setLocalLogs([]);
    setLastReceipt(null);
    setPiMeta(null);
    setConfigError('');
    setIsEditing(false);
    setLoadedConfig(cached?.config || null);
    setLastSyncedAt(cached?.syncedAt || null);
    setForm(cached?.config || DEFAULT_PI_CONFIG);
    loadLogs();
  }, [robotId, host, loadLogs]);

  // Only fetch fresh live config from Pi 5 when the robot is Online; keep previous data when Offline
  useEffect(() => {
    if (isRobotOnline && host) {
      loadConfigFromPi({ silent: true });
    } else {
      setPiMeta(null);
      setConfigError('');
      setIsEditing(false);
    }
  }, [isRobotOnline, host, robotId, loadConfigFromPi]);

  const changedFields = useMemo(() => {
    const base = loadedConfig || DEFAULT_PI_CONFIG;
    const readOnlyKeys = new Set(['robot_id', 'robot_name']);
    const diff = {};
    for (const key of Object.keys(DEFAULT_PI_CONFIG)) {
      if (readOnlyKeys.has(key)) continue;
      if (String(form[key]) !== String(base[key])) {
        diff[key] = form[key];
      }
    }
    return diff;
  }, [form, loadedConfig]);

  const hasChanges = Object.keys(changedFields).length > 0;

  const handleCancelEdit = () => {
    setForm(loadedConfig || DEFAULT_PI_CONFIG);
    setConfigError('');
    setIsEditing(false);
  };

  const handlePushConfig = async (e) => {
    e.preventDefault();
    if (!host || isPushing || !isEditing) return;

    const base = loadedConfig || DEFAULT_PI_CONFIG;
    const mqttHostChanged = String(form.mqtt_broker_host || '').trim() !== String(base.mqtt_broker_host || '').trim();
    const mqttPortChanged = Number(form.mqtt_broker_port) !== Number(base.mqtt_broker_port);
    const mqttEnabledChanged = Boolean(form.mqtt_enabled) !== Boolean(base.mqtt_enabled);

    if (mqttHostChanged || mqttPortChanged || mqttEnabledChanged) {
      const changedMqttLabels = [
        mqttHostChanged ? 'MQTT Broker Host' : null,
        mqttPortChanged ? 'MQTT Port' : null,
        mqttEnabledChanged ? (isEN ? 'MQTT Bridge Enabled' : 'Bật cầu nối MQTT') : null,
      ].filter(Boolean).join(', ');
      const confirmed = await askDialog(
        isEN
          ? `You changed MQTT settings (${changedMqttLabels}) for ${robotId}. If this does not match Mosquitto, MQTT telemetry and control may stop working. Save & Apply anyway?`
          : `Bạn đang thay đổi cấu hình MQTT (${changedMqttLabels}) cho ${robotId}. Nếu không khớp với Mosquitto, kết nối MQTT giữa Pi 5 và server có thể bị gián đoạn. Bạn có chắc muốn lưu & áp dụng không?`,
        { tone: 'warning' }
      );
      if (!confirmed) return;
    }

    const payloadToSend = hasChanges ? changedFields : {
      default_speed_percent: Number(form.default_speed_percent),
      front_stop_cm: Number(form.front_stop_cm),
      rear_stop_cm: Number(form.rear_stop_cm),
      left_stop_cm: Number(form.left_stop_cm),
      right_stop_cm: Number(form.right_stop_cm),
      turn_clearance_cm: Number(form.turn_clearance_cm),
      lidar_safety: Boolean(form.lidar_safety),
      invert_left_direction: Boolean(form.invert_left_direction),
      invert_right_direction: Boolean(form.invert_right_direction),
    };

    // Coerce numeric fields cleanly
    const normalized = {};
    for (const [k, v] of Object.entries(payloadToSend)) {
      if (['default_speed_percent', 'mqtt_broker_port'].includes(k)) normalized[k] = Number(v);
      else if (['front_stop_cm', 'rear_stop_cm', 'left_stop_cm', 'right_stop_cm', 'turn_clearance_cm', 'sensor_interval_sec', 'hardware_interval_sec'].includes(k)) normalized[k] = Number(v);
      else if (k === 'mqtt_broker_host') normalized[k] = String(v || '').trim();
      else normalized[k] = v;
    }

    setIsPushing(true);
    setConfigError('');
    try {
      const res = await updateRobotPiConfig(robotId, normalized);
      setPiMeta(res);
      setLastReceipt(res);
      if (res?.config) {
        const synced = { ...DEFAULT_PI_CONFIG, ...res.config };
        setLoadedConfig(synced);
        setForm(synced);
        setLastSyncedAt(new Date().toISOString());
        writeCachedPiConfig(robotId, synced);
      }
      setIsEditing(false);
      if (onPiStatusSync) onPiStatusSync(true);
      if (res?.log_entry) {
        appendLocalLog(res.log_entry);
      }
      if (onToast) {
        onToast(
          isEN
            ? `Pushed & verified config on Pi 5 (${res.hostname || host}, ${res.latency_ms}ms).`
            : `Đã đẩy và xác thực cấu hình xuống Pi 5 (${res.hostname || host} · ${res.latency_ms}ms).`
        );
      }
      setTimeout(() => { loadLogs(); }, 450);
    } catch (err) {
      const msg = err?.message || (isEN ? 'Failed to push config to Pi 5.' : 'Đẩy cấu hình xuống Pi 5 thất bại.');
      setConfigError(msg);
      if (onPiStatusSync) onPiStatusSync(false);
      appendLocalLog({
        level: 'ERROR',
        event_type: 'PI5_CONFIG_FAILED',
        actor_id: 'admin',
        message: `[${robotId} · ${host}] ${msg}`,
      });
      if (onToast) onToast(msg, true);
      setTimeout(() => { loadLogs(); }, 450);
    } finally {
      setIsPushing(false);
    }
  };

  const mergedLogs = useMemo(() => {
    const all = [...externalLogs, ...localLogs, ...serverLogs];
    const seen = new Set();
    const deduped = [];
    for (const item of all) {
      const key = `${item.event_type || ''}|${item.message || ''}|${String(item.timestamp || '').slice(0, 19)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(item);
    }
    deduped.sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());
    if (logFilter === 'config') {
      return deduped.filter((x) => ['PI5_CONFIG_APPLIED', 'PI5_CONFIG_FAILED'].includes(x.event_type));
    }
    if (logFilter === 'connection') {
      return deduped.filter((x) => ['PI5_VERIFY_CONNECTION', 'ROBOT_PROFILE_CREATED', 'ROBOT_PROFILE_UPDATED'].includes(x.event_type));
    }
    if (logFilter === 'map') {
      return deduped.filter((x) => x.event_type === 'MULTI_MAP_NAVIGATION_START');
    }
    if (logFilter === 'workflow') {
      return deduped.filter((x) => ['WORKFLOW_RUN_STARTED', 'WORKFLOW_RUN_FINISHED'].includes(x.event_type));
    }
    return deduped;
  }, [externalLogs, localLogs, serverLogs, logFilter]);

  const formatTime = (iso) => {
    if (!iso) return '--:--:--';
    return formatSystemDateTime(
      iso,
      {
        ...(systemTimezone ? { timeZone: systemTimezone } : {}),
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        day: '2-digit',
        month: '2-digit',
      },
      isEN ? 'en-US' : 'vi-VN'
    ) || String(iso);
  };

  const transportInfo = TRANSPORT_LABELS[piMeta?.transport] || null;
  const canEditPiConfig = Boolean(host && isRobotOnline && piMeta?.ok && !isLoadingConfig);

  return (
    <div className="space-y-3">
      {/* 1. PER-PI 5 CONFIGURATION CARD */}
      <form
        onSubmit={handlePushConfig}
        className="rounded-xl border bg-white p-3 sm:p-5 space-y-4"
        style={{ borderColor: '#D3BF9C' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: '#E0D0B4' }}>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Sliders className="w-4 h-4 text-[#9E8055]" />
              <h3 className="text-sm font-bold">
                {isEN ? `Pi 5 Hardware & Runtime Config — ${robotId}` : `Cấu hình trực tiếp trên Pi 5 — ${robotId}`}
              </h3>
              {piMeta?.ok && isRobotOnline ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                  <CheckCircle2 className="w-3 h-3" />
                  {transportInfo ? (isEN ? transportInfo.en : transportInfo.vi) : 'Connected'}
                  {piMeta.latency_ms != null ? ` · ${piMeta.latency_ms}ms` : ''}
                </span>
              ) : isRobotOnline && isLoadingConfig ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  {isEN ? 'Syncing from Pi 5…' : 'Đang đồng bộ từ Pi 5…'}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#FAF6EB] text-[#4E4A42] border border-[#D3BF9C]">
                  <Cpu className="w-3 h-3" />
                  {!host
                    ? (isEN ? 'No Pi IP' : 'Chưa có IP Pi')
                    : lastSyncedAt
                      ? (isEN ? `Offline · Last synced ${formatTime(lastSyncedAt)}` : `Ngoại tuyến · Dữ liệu lúc ${formatTime(lastSyncedAt)}`)
                      : (isEN ? 'Offline · Previous data' : 'Ngoại tuyến · Dữ liệu trước')}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isEditing ? (
              <button
                type="button"
                disabled={!canEditPiConfig}
                onClick={() => setIsEditing(true)}
                title={
                  canEditPiConfig
                    ? (isEN ? 'Edit Pi 5 config' : 'Chỉnh sửa cấu hình Pi 5')
                    : (isEN ? 'Robot must be Online and synced to edit Pi 5 config' : 'Chỉ mở chỉnh sửa khi robot đang Online và đã đồng bộ')
                }
                className="px-3.5 py-1.5 rounded-lg text-xs font-bold text-white bg-[#9E8055] hover:bg-[#86693F] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer inline-flex items-center gap-1.5"
              >
                <Edit3 className="w-3.5 h-3.5" />
                {isEN ? 'Edit' : 'Chỉnh sửa'}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={isPushing || isLoadingConfig}
                  onClick={handleCancelEdit}
                  className="rounded-lg px-3 py-1.5 text-xs font-semibold text-[#4E4A42] hover:bg-[#F2ECE1] disabled:opacity-50 cursor-pointer"
                >
                  {isEN ? 'Cancel' : 'Hủy'}
                </button>
                <button
                  type="submit"
                  disabled={!host || isPushing || isLoadingConfig}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-bold text-white bg-[#252823] hover:bg-[#3A3D36] disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  {isPushing
                    ? (isEN ? 'Saving & Applying…' : 'Đang lưu & áp dụng…')
                    : (isEN ? 'Save & Apply' : 'Lưu & Áp dụng')}
                </button>
              </>
            )}
          </div>
        </div>

        {configError && (
          <div className="px-3 py-2 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-800 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{configError}</span>
          </div>
        )}

        {lastReceipt?.ok && (
          <div className="px-3 py-2 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-900 space-y-0.5">
            <div className="font-bold flex flex-wrap items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-700" />
              <span>
                {isEN ? 'Verified applied on Raspberry Pi 5' : 'Đã xác thực ghi & áp dụng thành công trên Raspberry Pi 5'}
              </span>
              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white border border-emerald-200">
                {lastReceipt.hostname || lastReceipt.host} · {lastReceipt.latency_ms}ms · {lastReceipt.transport}
              </span>
            </div>
            <div className="text-[11px] font-mono">
              {isEN ? 'Applied fields: ' : 'Tham số đã ghi settings.yaml: '}
              {(lastReceipt.applied_fields || []).join(', ') || 'all'}
              {Array.isArray(lastReceipt.runtime_applied) && lastReceipt.runtime_applied.length > 0 && (
                <> · Hot-applied runtime: {lastReceipt.runtime_applied.join(', ')}</>
              )}
            </div>
          </div>
        )}

        {!isEditing ? (
          <div className="space-y-4 text-xs">
            <dl className="grid grid-cols-2 sm:grid-cols-3 gap-4">
              <div>
                <dt className="text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
                  {isEN ? 'Default Speed (PWM %)' : 'Tốc độ mặc định (PWM %)'}
                </dt>
                <dd className="font-mono font-bold text-sm text-[#252823]">{form.default_speed_percent}%</dd>
              </div>
              <div>
                <dt className="text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
                  {isEN ? 'Front Brake (cm)' : 'Phanh trước Sonar (cm)'}
                </dt>
                <dd className="font-mono text-sm text-[#252823]">{form.front_stop_cm} cm</dd>
              </div>
              <div>
                <dt className="text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
                  {isEN ? 'Rear Brake (cm)' : 'Phanh sau Sonar (cm)'}
                </dt>
                <dd className="font-mono text-sm text-[#252823]">{form.rear_stop_cm} cm</dd>
              </div>
              <div>
                <dt className="text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
                  {isEN ? 'Left Brake (cm)' : 'Phanh trái Sonar (cm)'}
                </dt>
                <dd className="font-mono text-sm text-[#252823]">{form.left_stop_cm} cm</dd>
              </div>
              <div>
                <dt className="text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
                  {isEN ? 'Right Brake (cm)' : 'Phanh phải Sonar (cm)'}
                </dt>
                <dd className="font-mono text-sm text-[#252823]">{form.right_stop_cm} cm</dd>
              </div>
              <div>
                <dt className="text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
                  {isEN ? 'Turn Clearance (cm)' : 'Khoảng trống xoay (cm)'}
                </dt>
                <dd className="font-mono text-sm text-[#252823]">{form.turn_clearance_cm} cm</dd>
              </div>
            </dl>

            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-3 border-t border-[#EFE6D7]">
              <div>
                <dt className="text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">MQTT Broker Host</dt>
                <dd className="font-mono text-sm text-[#252823] break-words">{form.mqtt_broker_host || '—'}</dd>
              </div>
              <div>
                <dt className="text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">MQTT Port</dt>
                <dd className="font-mono text-sm text-[#252823]">{form.mqtt_broker_port}</dd>
              </div>
              <div>
                <dt className="text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
                  {isEN ? 'Sensor Interval (s)' : 'Chu kỳ cảm biến (giây)'}
                </dt>
                <dd className="font-mono text-sm text-[#252823]">{form.sensor_interval_sec}s</dd>
              </div>
              <div>
                <dt className="text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
                  {isEN ? 'Hardware Interval (s)' : 'Chu kỳ phần cứng (giây)'}
                </dt>
                <dd className="font-mono text-sm text-[#252823]">{form.hardware_interval_sec}s</dd>
              </div>
            </dl>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-3 border-t border-[#EFE6D7]">
              {[
                { label: isEN ? 'LiDAR Safety Guard' : 'Khóa an toàn LiDAR', value: Boolean(form.lidar_safety) },
                { label: isEN ? 'Invert Left Motor' : 'Đảo chiều Motor trái', value: Boolean(form.invert_left_direction) },
                { label: isEN ? 'Invert Right Motor' : 'Đảo chiều Motor phải', value: Boolean(form.invert_right_direction) },
                { label: isEN ? 'MQTT Bridge' : 'Cầu nối MQTT', value: Boolean(form.mqtt_enabled) },
              ].map((item) => (
                <div key={item.label} className="inline-flex items-center gap-1.5">
                  <span className="text-[#4E4A42] font-medium">{item.label}:</span>
                  <span className={`font-bold ${item.value ? 'text-emerald-700' : 'text-[#5A544A]'}`}>
                    {item.value ? (isEN ? 'ON' : 'Bật') : (isEN ? 'OFF' : 'Tắt')}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : (
        <>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="block text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
              {isEN ? 'Default Speed (PWM %)' : 'Tốc độ mặc định (PWM %)'}
            </label>
            <input
              type="number"
              min={20}
              max={100}
              value={form.default_speed_percent}
              onChange={(e) => setForm((p) => ({ ...p, default_speed_percent: e.target.value }))}
              className="w-full px-2.5 py-1.5 rounded-lg border font-mono font-bold border-[#D3BF9C]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
              {isEN ? 'Front Brake (cm)' : 'Phanh trước Sonar (cm)'}
            </label>
            <input
              type="number"
              step="0.5"
              min={5}
              max={150}
              value={form.front_stop_cm}
              onChange={(e) => setForm((p) => ({ ...p, front_stop_cm: e.target.value }))}
              className="w-full px-2.5 py-1.5 rounded-lg border font-mono border-[#D3BF9C]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
              {isEN ? 'Rear Brake (cm)' : 'Phanh sau Sonar (cm)'}
            </label>
            <input
              type="number"
              step="0.5"
              min={5}
              max={150}
              value={form.rear_stop_cm}
              onChange={(e) => setForm((p) => ({ ...p, rear_stop_cm: e.target.value }))}
              className="w-full px-2.5 py-1.5 rounded-lg border font-mono border-[#D3BF9C]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
              {isEN ? 'Left Brake (cm)' : 'Phanh trái Sonar (cm)'}
            </label>
            <input
              type="number"
              step="0.5"
              min={5}
              max={150}
              value={form.left_stop_cm}
              onChange={(e) => setForm((p) => ({ ...p, left_stop_cm: e.target.value }))}
              className="w-full px-2.5 py-1.5 rounded-lg border font-mono border-[#D3BF9C]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
              {isEN ? 'Right Brake (cm)' : 'Phanh phải Sonar (cm)'}
            </label>
            <input
              type="number"
              step="0.5"
              min={5}
              max={150}
              value={form.right_stop_cm}
              onChange={(e) => setForm((p) => ({ ...p, right_stop_cm: e.target.value }))}
              className="w-full px-2.5 py-1.5 rounded-lg border font-mono border-[#D3BF9C]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
              {isEN ? 'Turn Clearance (cm)' : 'Khoảng trống xoay (cm)'}
            </label>
            <input
              type="number"
              step="0.5"
              min={0}
              max={80}
              value={form.turn_clearance_cm}
              onChange={(e) => setForm((p) => ({ ...p, turn_clearance_cm: e.target.value }))}
              className="w-full px-2.5 py-1.5 rounded-lg border font-mono border-[#D3BF9C]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
              MQTT Broker Host
            </label>
            <input
              type="text"
              value={form.mqtt_broker_host}
              onChange={(e) => setForm((p) => ({ ...p, mqtt_broker_host: e.target.value }))}
              className="w-full px-2.5 py-1.5 rounded-lg border font-mono border-[#D3BF9C] bg-white text-[#252823]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
              MQTT Port
            </label>
            <input
              type="number"
              min={1}
              max={65535}
              value={form.mqtt_broker_port}
              onChange={(e) => setForm((p) => ({ ...p, mqtt_broker_port: e.target.value }))}
              className="w-full px-2.5 py-1.5 rounded-lg border font-mono border-[#D3BF9C] bg-white text-[#252823]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
              {isEN ? 'Sensor Interval (s)' : 'Chu kỳ cảm biến (giây)'}
            </label>
            <input
              type="number"
              step="0.1"
              min={0.2}
              max={10}
              value={form.sensor_interval_sec}
              onChange={(e) => setForm((p) => ({ ...p, sensor_interval_sec: e.target.value }))}
              className="w-full px-2.5 py-1.5 rounded-lg border font-mono border-[#D3BF9C]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase mb-1 text-[#4E4A42]">
              {isEN ? 'Hardware Interval (s)' : 'Chu kỳ phần cứng (giây)'}
            </label>
            <input
              type="number"
              step="0.5"
              min={0.5}
              max={30}
              value={form.hardware_interval_sec}
              onChange={(e) => setForm((p) => ({ ...p, hardware_interval_sec: e.target.value }))}
              className="w-full px-2.5 py-1.5 rounded-lg border font-mono border-[#D3BF9C]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
          <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
            <input
              type="checkbox"
              checked={Boolean(form.lidar_safety)}
              onChange={(e) => setForm((p) => ({ ...p, lidar_safety: e.target.checked }))}
              className="rounded border-[#D3BF9C]"
            />
            <span>{isEN ? 'LiDAR Safety Guard' : 'Khóa an toàn LiDAR'}</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
            <input
              type="checkbox"
              checked={Boolean(form.invert_left_direction)}
              onChange={(e) => setForm((p) => ({ ...p, invert_left_direction: e.target.checked }))}
              className="rounded border-[#D3BF9C]"
            />
            <span>{isEN ? 'Invert Left Motor' : 'Đảo chiều Motor trái'}</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
            <input
              type="checkbox"
              checked={Boolean(form.invert_right_direction)}
              onChange={(e) => setForm((p) => ({ ...p, invert_right_direction: e.target.checked }))}
              className="rounded border-[#D3BF9C]"
            />
            <span>{isEN ? 'Invert Right Motor' : 'Đảo chiều Motor phải'}</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
            <input
              type="checkbox"
              checked={Boolean(form.mqtt_enabled)}
              onChange={(e) => setForm((p) => ({ ...p, mqtt_enabled: e.target.checked }))}
              className="rounded border-[#D3BF9C]"
            />
            <span>
              {isEN ? 'MQTT Bridge Enabled' : 'Bật cầu nối MQTT'}
            </span>
          </label>
        </div>
        </>
        )}
      </form>

      {/* 2. FRONTEND LIVE ACTIVITY & CONFIGURATION LOG PANEL */}
      <div className="rounded-xl border bg-white p-3 sm:p-5 space-y-3" style={{ borderColor: '#D3BF9C' }}>
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b" style={{ borderColor: '#E0D0B4' }}>
          <div className="flex items-center gap-2">
            <ScrollText className="w-4 h-4 text-[#9E8055]" />
            <h3 className="text-sm font-bold">
              {isEN ? `Pi 5 Configuration & Connection Logs — ${robotId}` : `Nhật ký cấu hình & kết nối Pi 5 — ${robotId}`}
            </h3>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#FAF6EB] border border-[#D3BF9C] text-[#4E4A42]">
              {mergedLogs.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: 'all', vi: 'Tất cả', en: 'All' },
              { id: 'config', vi: 'Cấu hình Pi', en: 'Pi Config' },
              { id: 'connection', vi: 'Kết nối / MAC', en: 'MAC / Conn' },
              { id: 'map', vi: 'Đa bản đồ', en: 'Multi-Map' },
              { id: 'workflow', vi: 'Workflow', en: 'Workflow' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setLogFilter(tab.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                  logFilter === tab.id
                    ? 'bg-[#252823] text-white border-[#252823]'
                    : 'bg-[#FAF6EB] text-[#4E4A42] border-[#D3BF9C] hover:bg-[#F2ECE1]'
                }`}
              >
                {isEN ? tab.en : tab.vi}
              </button>
            ))}
            <button
              type="button"
              onClick={loadLogs}
              disabled={isLoadingLogs}
              className="p-1.5 rounded-lg border bg-[#FAF6EB] border-[#D3BF9C] hover:bg-[#F2ECE1] cursor-pointer disabled:opacity-50"
              title={isEN ? 'Refresh logs' : 'Làm mới nhật ký'}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingLogs ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {mergedLogs.length === 0 ? (
          <div className="py-6 text-center text-xs text-[#4E4A42] rounded-lg border border-dashed border-[#D3BF9C] bg-[#FAF6EB]">
            {isEN
              ? 'No logs yet for this robot. Click "Verify Pi 5" or "Push & Apply to Pi 5" to record live proof.'
              : 'Chưa có nhật ký cho robot này. Bấm "Kiểm tra Pi 5" hoặc "Đẩy & Áp dụng xuống Pi 5" để ghi log kiểm chứng.'}
          </div>
        ) : (
          <div className="max-h-72 overflow-y-auto space-y-1.5 pr-1 font-mono text-[11px]">
            {mergedLogs.map((item, idx) => {
              const lvl = String(item.level || 'INFO').toUpperCase();
              const isErr = lvl === 'ERROR' || lvl === 'CRITICAL';
              const isWarn = lvl === 'WARNING';
              const badge = EVENT_TYPE_BADGES[item.event_type];
              return (
                <div
                  key={item.id || `${item.timestamp}-${idx}`}
                  className={`p-2.5 rounded-lg border flex flex-col gap-1 ${
                    isErr
                      ? 'bg-rose-50/70 border-rose-200'
                      : isWarn
                        ? 'bg-amber-50/70 border-amber-200'
                        : 'bg-[#FAF6EB] border-[#E5DCCD]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {isErr ? (
                        <XCircle className="w-3.5 h-3.5 text-rose-700 shrink-0" />
                      ) : isWarn ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      )}
                      <span className="text-[10px] text-[#4E4A42]">{formatTime(item.timestamp)}</span>
                      {badge && (
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-sans font-bold border ${badge.cls}`}>
                          {isEN ? badge.en : badge.vi}
                        </span>
                      )}
                      {item.actor_id && (
                        <span className="text-[10px] text-[#4E4A42]">by {item.actor_id}</span>
                      )}
                    </div>
                    <span className="text-[10px] font-bold text-[#4E4A42]">{lvl}</span>
                  </div>
                  <div className="font-sans text-xs font-medium text-[#252823] break-words">
                    {item.message}
                  </div>
                  {item.metadata && Object.keys(item.metadata).length > 0 && (
                    <div className="text-[10px] text-[#5A544A] break-all">
                      {item.metadata.transport ? `transport=${item.metadata.transport}` : ''}
                      {item.metadata.latency_ms != null ? ` · rtt=${item.metadata.latency_ms}ms` : ''}
                      {item.metadata.pi_hostname ? ` · host=${item.metadata.pi_hostname}` : ''}
                      {item.metadata.detected_mac ? ` · mac=${item.metadata.detected_mac}` : ''}
                      {item.metadata.verified_from_disk ? ' · verified_on_pi_disk=true' : ''}
                      {item.metadata.map_name ? ` · map=${item.metadata.map_name}` : ''}
                      {item.metadata.workflow_name ? ` · wf=${item.metadata.workflow_name}` : ''}
                      {item.metadata.status ? ` · status=${item.metadata.status}` : ''}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
