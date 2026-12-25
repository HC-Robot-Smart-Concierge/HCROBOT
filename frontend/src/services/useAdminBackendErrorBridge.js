/**
 * Background Admin bridge that streams Backend MQTT/Sensor/ROS2 runtime issues
 * directly into adminErrorLogger and exposes the latest live alert for the UI.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { getAuthHeaders } from './authApi';
import { recordAdminError } from './adminErrorLogger';

const DEFAULT_POLL_MS = 4500;
const TRACE_URL = '/api/v1/operations/robot/telemetry-trace';
const ROS2_RUNTIME_URL = '/api/v1/map/ros2/runtime';

const MQTT_SOURCE_LABELS = {
  config: { vi: 'MQTT · Cấu hình Backend', en: 'MQTT · Backend Config' },
  backend: { vi: 'MQTT · Backend FastAPI', en: 'MQTT · Backend FastAPI' },
  broker: { vi: 'MQTT · Mosquitto Broker', en: 'MQTT · Mosquitto Broker' },
  broker_or_network: { vi: 'MQTT · Mạng / Broker', en: 'MQTT · Network / Broker' },
  pi5_lwt: { vi: 'MQTT · Pi 5 Mất kết nối', en: 'MQTT · Pi 5 Offline' },
  pi5_not_publishing: { vi: 'MQTT · Pi 5 Chưa gửi dữ liệu', en: 'MQTT · Pi 5 Idle' },
  pi5_command_exec: { vi: 'MQTT · Lệnh trên Pi 5', en: 'MQTT · Pi 5 Command' },
  pi5_stuck: { vi: 'Robot · Kẹt vật cản', en: 'Robot · Stuck' },
  pi5_alert: { vi: 'Robot · Cảnh báo', en: 'Robot · Alert' },
  telemetry_stale: { vi: 'MQTT · Dữ liệu trễ', en: 'MQTT · Stale Telemetry' },
  sensor_missing: { vi: 'MQTT · Thiếu cảm biến', en: 'MQTT · Missing Sensor' },
  hardware_missing: { vi: 'MQTT · Thiếu phần cứng', en: 'MQTT · Missing Hardware' },
};

const FIELD_LABELS = {
  pose: { vi: 'vị trí robot', en: 'robot pose' },
  sonar: { vi: 'cảm biến siêu âm', en: 'sonar sensors' },
  'sonar.front': { vi: 'siêu âm trước', en: 'front sonar' },
  'sonar.rear': { vi: 'siêu âm sau', en: 'rear sonar' },
  'sonar.left': { vi: 'siêu âm trái', en: 'left sonar' },
  'sonar.right': { vi: 'siêu âm phải', en: 'right sonar' },
  imu: { vi: 'cảm biến góc IMU', en: 'IMU sensor' },
  encoders: { vi: 'encoder bánh xe', en: 'wheel encoders' },
  lidar: { vi: 'RPLiDAR 360', en: 'RPLiDAR 360' },
  wifi: { vi: 'Wi-Fi Pi 5', en: 'Pi 5 Wi-Fi' },
  motor: { vi: 'động cơ', en: 'motor driver' },
  battery: { vi: 'pin robot', en: 'battery' },
  power: { vi: 'nguồn PMIC', en: 'PMIC power' },
};

function mapMqttSource(errorSource, isEn) {
  const entry = MQTT_SOURCE_LABELS[errorSource];
  if (entry) return isEn ? entry.en : entry.vi;
  return isEn ? 'MQTT · Telemetry' : 'MQTT · Truyền nhận dữ liệu';
}

function formatFieldList(fields, isEn) {
  return fields.map((f) => FIELD_LABELS[f]?.[isEn ? 'en' : 'vi'] || f).join(', ');
}

/**
 * Pure extractor: converts raw /telemetry-trace and /map/ros2/runtime responses
 * into localized error items with deterministic deduplication keys.
 */
export function extractBackendBridgeErrors(traceData, ros2RuntimeData, language = 'VI') {
  const isEn = language === 'EN';
  const items = [];
  const seen = new Set();

  const pushItem = (key, item) => {
    if (!key || seen.has(key)) return;
    seen.add(key);
    items.push({ key, ...item });
  };

  if (traceData && typeof traceData === 'object') {
    const diagnosis = traceData.diagnosis;
    const missingFields = Array.isArray(traceData.missing_fields) ? traceData.missing_fields : [];
    const staleFields = Array.isArray(traceData.stale_fields) ? traceData.stale_fields : [];

    if (diagnosis?.has_issue) {
      const level = traceData.overall_status === 'degraded' ? 'WARNING' : 'ERROR';
      const source = mapMqttSource(diagnosis.error_source, isEn);
      const key = `mqtt:diag:${traceData.robot_id || ''}:${diagnosis.error_source || 'issue'}:${[...missingFields].sort()}:${[...staleFields].sort()}`;
      const missingReadable = formatFieldList(missingFields, isEn);
      const title = isEn
        ? (missingFields.length > 0
            ? `Missing telemetry fields: ${missingReadable}`
            : (diagnosis.title || 'MQTT telemetry issue detected'))
        : (missingFields.length > 0
            ? `Thiếu dữ liệu ${missingReadable}`
            : (diagnosis.title || 'Phát hiện sự cố luồng MQTT/cảm biến từ Pi 5'));
      const hint = diagnosis.suggestion
        ? `${isEn ? 'Suggestion' : 'Gợi ý'}: ${diagnosis.suggestion}`
        : '';
      pushItem(key, {
        level,
        source,
        message: title,
        hint: diagnosis.reason || hint,
        detail: [diagnosis.reason, hint].filter(Boolean).join('\n'),
        meta: {
          robotId: traceData.robot_id,
          missingFields,
          staleFields,
          errorSource: diagnosis.error_source,
        },
      });
    }

    const events = Array.isArray(traceData.events) ? traceData.events.slice(0, 15) : [];
    for (const ev of events) {
      if (!ev || (ev.status !== 'error' && ev.status !== 'warn')) continue;
      const missingList = Array.isArray(ev.missing_fields) ? ev.missing_fields : [];
      if (missingList.length > 0 && diagnosis?.has_issue) {
        // Already summarized cleanly by diagnosis above; avoid duplicate alert noise.
        continue;
      }
      const level = ev.status === 'error' ? 'ERROR' : 'WARNING';
      const source = mapMqttSource(ev.error_source, isEn);
      const readableMissing = formatFieldList(missingList, isEn);
      const message = missingList.length > 0
        ? (isEn
            ? `Telemetry missing: ${readableMissing}`
            : `Thiếu dữ liệu cảm biến: ${readableMissing}`)
        : (ev.summary || (isEn ? 'Backend MQTT warning' : 'Cảnh báo MQTT từ Backend'));
      const key = missingList.length > 0
        ? `mqtt:missing:${ev.robot_id || ''}:${missingList.join(',')}`
        : `mqtt:ev:${ev.id || ev.summary}`;
      pushItem(key, {
        historical: true,
        level,
        source,
        message,
        hint: ev.detail || '',
        detail: [ev.summary, ev.detail].filter(Boolean).join('\n'),
        meta: {
          stage: ev.stage,
          direction: ev.direction,
          channel: ev.channel,
          missingFields: missingList,
        },
      });
    }
  }

  const ros2Issues = Array.isArray(ros2RuntimeData?.issues) ? ros2RuntimeData.issues : [];
  for (const issue of ros2Issues) {
    if (!issue?.message && !issue?.message_en) continue;
    const level = issue.level === 'WARNING' ? 'WARNING' : 'ERROR';
    const source = isEn
      ? (issue.source_en || issue.source || 'ROS 2 · Runtime')
      : (issue.source || 'ROS 2 · Hệ thống');
    const message = isEn ? (issue.message_en || issue.message) : (issue.message || issue.message_en);
    const hint = isEn ? (issue.suggestion_en || issue.suggestion || '') : (issue.suggestion || '');
    pushItem(`ros2:${issue.source_en || source}:${(issue.message_en || message).slice(0, 120)}`, {
      level,
      source,
      message,
      hint,
      detail: issue.detail || '',
      meta: { mode: ros2RuntimeData?.mode, status: ros2RuntimeData?.status },
    });
  }

  return items;
}

// Trace events describe past occurrences. Only the current diagnosis and ROS
// issues belong in the sidebar. A failed request cannot clear another source.
export function updateRuntimeIssues(previous, trace, runtime, language) {
  const items = extractBackendBridgeErrors(trace, runtime, language);
  const next = new Map();
  for (const item of items) {
    const key = `${item.level}:${item.key}`;
    next.set(key, { ...item, dismissed: previous.get(key)?.dismissed ?? false });
  }
  for (const [key, item] of previous) {
    if (item.key.startsWith('mqtt:') ? !trace : !runtime) next.set(key, item);
  }
  return next;
}

export function summarizeRuntimeIssues(issues) {
  const live = [...issues.values()].filter((issue) => !issue.historical && !issue.dismissed);
  if (!live.length) return null;
  const primary = live.find((issue) => issue.level === 'ERROR') || live[0];
  return { ...primary, totalActive: live.length };
}

export function useAdminBackendErrorBridge({
  enabled = true,
  pollIntervalMs = DEFAULT_POLL_MS,
  language = 'VI',
} = {}) {
  const [activeBanner, setActiveBanner] = useState(null);
  const issuesRef = useRef(new Map());
  const inFlightRef = useRef(false);

  const pollNow = useCallback(async (signal) => {
    if (!enabled || inFlightRef.current) return;
    if (typeof localStorage !== 'undefined' && !localStorage.getItem('aurora_jwt_token')) return;
    inFlightRef.current = true;

    try {
      const headers = getAuthHeaders();
      const read = (url) => fetch(url, { headers, cache: 'no-store', signal })
        .then((response) => response.ok ? response.json() : null)
        .catch(() => null);
      const [trace, runtime] = await Promise.all([read(TRACE_URL), read(ROS2_RUNTIME_URL)]);
      if (signal.aborted || (!trace && !runtime)) return;
      const next = updateRuntimeIssues(issuesRef.current, trace, runtime, language);
      // The log prepends entries. Write past events first so live issues stay visible.
      const entries = [...next].sort(([, a], [, b]) => Number(!!b.historical) - Number(!!a.historical));
      for (const [key, item] of entries) {
        if (!issuesRef.current.has(key)) {
          recordAdminError({
            level: item.level,
            source: item.source,
            message: item.message,
            detail: item.detail || item.hint,
            meta: item.meta,
            persistToBackend: false,
          });
        }
      }
      issuesRef.current = next;
      const summary = summarizeRuntimeIssues(next);
      setActiveBanner((prev) => prev?.key === summary?.key && prev?.level === summary?.level
        && prev?.totalActive === summary?.totalActive && prev?.message === summary?.message
        && prev?.source === summary?.source ? prev : summary);
    } catch {
      // Ignore transient network errors or aborts; next poll cycle will retry.
    } finally {
      inFlightRef.current = false;
    }
  }, [enabled, language]);

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    pollNow(controller.signal);
    const intervalId = setInterval(() => pollNow(controller.signal), pollIntervalMs);
    return () => {
      controller.abort();
      clearInterval(intervalId);
    };
  }, [enabled, pollIntervalMs, pollNow]);

  const dismissBanner = useCallback(() => {
    for (const issue of issuesRef.current.values()) issue.dismissed = true;
    setActiveBanner(null);
  }, []);

  return { activeBanner, dismissBanner };
}
