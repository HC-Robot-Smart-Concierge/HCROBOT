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
      const key = `mqtt:diag:${diagnosis.error_source || 'issue'}:${missingFields.join(',')}:${staleFields.join(',')}`;
      const missingReadable = formatFieldList(missingFields, isEn);
      const title = isEn
        ? (missingFields.length > 0
            ? `Missing telemetry fields: ${missingReadable}`
            : (diagnosis.title || 'MQTT telemetry issue detected'))
        : (missingFields.length > 0
            ? `Đang thiếu dữ liệu cảm biến: ${missingReadable}`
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

export function useAdminBackendErrorBridge({
  enabled = true,
  pollIntervalMs = DEFAULT_POLL_MS,
  language = 'VI',
} = {}) {
  const [activeBanner, setActiveBanner] = useState(null);
  const seenKeysRef = useRef(new Set());
  const inFlightRef = useRef(false);

  const pollNow = useCallback(async (signal) => {
    if (!enabled || inFlightRef.current) return;
    if (typeof localStorage !== 'undefined' && !localStorage.getItem('aurora_jwt_token')) return;
    inFlightRef.current = true;

    try {
      const headers = getAuthHeaders();
      const [traceRes, ros2Res] = await Promise.allSettled([
        fetch(TRACE_URL, { headers, cache: 'no-store', signal }),
        fetch(ROS2_RUNTIME_URL, { headers, cache: 'no-store', signal }),
      ]);

      let traceData = null;
      if (traceRes.status === 'fulfilled' && traceRes.value.ok) {
        traceData = await traceRes.value.json();
      }
      let ros2Data = null;
      if (ros2Res.status === 'fulfilled' && ros2Res.value.ok) {
        ros2Data = await ros2Res.value.json();
      }

      const detected = extractBackendBridgeErrors(traceData, ros2Data, language);
      const activeKeySet = new Set(detected.map((item) => item.key));

      let newestItem = null;
      for (const item of detected) {
        if (!seenKeysRef.current.has(item.key)) {
          seenKeysRef.current.add(item.key);
          recordAdminError({
            level: item.level,
            source: item.source,
            message: item.message,
            detail: item.detail,
            meta: item.meta,
            persistToBackend: false,
          });
          if (!newestItem || (newestItem.level === 'WARNING' && item.level === 'ERROR')) {
            newestItem = item;
          }
        }
      }

      for (const prevKey of Array.from(seenKeysRef.current)) {
        if (!activeKeySet.has(prevKey)) {
          seenKeysRef.current.delete(prevKey);
        }
      }

      if (newestItem) {
        setActiveBanner({
          ...newestItem,
          totalActive: detected.length,
          at: new Date().toLocaleTimeString('vi-VN', { hour12: false }),
        });
      }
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
    setActiveBanner(null);
  }, []);

  return { activeBanner, dismissBanner };
}
