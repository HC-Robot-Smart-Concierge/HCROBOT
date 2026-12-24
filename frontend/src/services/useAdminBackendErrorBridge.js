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
  config: 'MQTT · Config',
  backend: 'MQTT · Backend',
  broker: 'MQTT · Broker',
  broker_or_network: 'MQTT · Broker/Network',
  pi5_lwt: 'MQTT · Pi 5 Offline',
  pi5_not_publishing: 'MQTT · Pi 5 Idle',
  pi5_command_exec: 'MQTT · Pi 5 Command',
  pi5_stuck: 'Robot · Stuck',
  pi5_alert: 'Robot · Alert',
  telemetry_stale: 'MQTT · Telemetry Stale',
  sensor_missing: 'MQTT · Sensor Missing',
  hardware_missing: 'MQTT · Hardware Missing',
};

function mapMqttSource(errorSource) {
  return MQTT_SOURCE_LABELS[errorSource] || 'MQTT · Telemetry';
}

/**
 * Pure extractor: converts raw /telemetry-trace and /map/ros2/runtime responses
 * into normalized error items with deterministic deduplication keys.
 */
export function extractBackendBridgeErrors(traceData, ros2RuntimeData) {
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
      const source = mapMqttSource(diagnosis.error_source);
      const key = `mqtt:diag:${diagnosis.error_source || 'issue'}:${missingFields.join(',')}:${staleFields.join(',')}`;
      const detailParts = [diagnosis.reason, diagnosis.suggestion ? `Gợi ý: ${diagnosis.suggestion}` : ''].filter(Boolean);
      pushItem(key, {
        level,
        source,
        message: diagnosis.title || 'Lỗi luồng MQTT/cảm biến từ Pi 5',
        detail: detailParts.join('\n'),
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
      const level = ev.status === 'error' ? 'ERROR' : 'WARNING';
      const source = mapMqttSource(ev.error_source);
      const message = missingList.length > 0
        ? `Backend nhận sensors nhưng THIẾU: [${missingList.join(', ')}]`
        : (ev.summary || 'Cảnh báo MQTT từ Backend');
      const key = missingList.length > 0
        ? `mqtt:missing:${ev.robot_id || ''}:${missingList.join(',')}`
        : `mqtt:ev:${ev.id || ev.summary}`;
      pushItem(key, {
        level,
        source,
        message,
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
    if (!issue?.message) continue;
    const level = issue.level === 'WARNING' ? 'WARNING' : 'ERROR';
    const source = issue.source || 'ROS2 · Runtime';
    pushItem(`ros2:${source}:${issue.message.slice(0, 120)}`, {
      level,
      source,
      message: issue.message,
      detail: issue.detail || '',
      meta: { mode: ros2RuntimeData?.mode, status: ros2RuntimeData?.status },
    });
  }

  return items;
}

export function useAdminBackendErrorBridge({ enabled = true, pollIntervalMs = DEFAULT_POLL_MS } = {}) {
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

      const detected = extractBackendBridgeErrors(traceData, ros2Data);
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

      // Drop resolved keys so a future recurrence is logged and alerted again.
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
  }, [enabled]);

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
