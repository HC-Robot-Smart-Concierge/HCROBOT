import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAuthHeaders } from '../../../services/authApi';
import { recordAdminError } from '../../../services/adminErrorLogger';
import {
  extractHardwareFaults,
  filterPopupFaults,
  mergeAcknowledgedFaultKeys,
  readSessionAcknowledgedKeys,
  shouldOpenFaultPopup,
  updateFaultStreaks,
  writeSessionAcknowledgedKeys,
} from './hardwareFaultMonitor';

const HARDWARE_POLL_INTERVAL_MS = 5000;
const CONSECUTIVE_POLLS_FOR_POPUP = 2;

export function useHardwareFaultMonitor({
  pi5Ip,
  robotId,
  isRosConnected,
  rosbridgeUrl,
  enabled = true,
  monitorFaults = true,
  piNav = false,
  language = 'VI',
}) {
  const isEn = language === 'EN';
  const target = `${robotId}:${pi5Ip}`;
  const [sample, setSample] = useState(null);
  const hardware = enabled && sample?.target === target ? sample : null;
  const [refreshing, setRefreshing] = useState(false);
  const [isPopupOpen, setIsPopupOpen] = useState(false);
  const [acknowledgedKeys, setAcknowledgedKeys] = useState(() => readSessionAcknowledgedKeys(target));
  const acknowledgedKeysRef = useRef(acknowledgedKeys);
  const faultStreaksRef = useRef({});
  const lastPollAtRef = useRef(null);
  const loggedKeysRef = useRef(new Set());
  const inFlightRef = useRef(null);

  useEffect(() => {
    const persisted = readSessionAcknowledgedKeys(target);
    acknowledgedKeysRef.current = persisted;
    setAcknowledgedKeys(persisted);
    faultStreaksRef.current = {};
    lastPollAtRef.current = null;
    loggedKeysRef.current.clear();
    setIsPopupOpen(false);
  }, [target]);

  const pollHardware = useCallback(
    async ({ manual = false } = {}) => {
      if (!enabled || inFlightRef.current) return;
      const controller = new AbortController();
      inFlightRef.current = controller;
      const timeout = setTimeout(() => controller.abort(), 10000);
      if (manual) setRefreshing(true);
      try {
        const query = new URLSearchParams();
        if (pi5Ip) query.set('target_ip', pi5Ip);
        // Keep non-default robots on their own IP. The server aliases unknown MQTT IDs to the default Pi.
        if (robotId === 'RC-001') query.set('robot_id', robotId);
        else if (robotId) query.set('eco_profile', robotId);
        query.set('lang', isEn ? 'en' : 'vi');
        const res = await fetch(`/api/v1/operations/robot/hardware-status?${query}`, {
          headers: getAuthHeaders(),
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!res.ok) throw new Error('Hardware status unavailable');
        const data = await res.json();
        if (!Array.isArray(data?.devices)) throw new Error('Missing devices');
        if (inFlightRef.current === controller) {
          setSample({ target, data, receivedAt: Date.now() });
        }
      } catch {
        if (inFlightRef.current === controller) {
          setSample((last) => ({ ...(last?.target === target ? last : {}), target, unavailable: true }));
        }
      } finally {
        clearTimeout(timeout);
        if (inFlightRef.current === controller) {
          inFlightRef.current = null;
          if (manual) setRefreshing(false);
        }
      }
    },
    [enabled, pi5Ip, robotId, target, isEn]
  );

  useEffect(() => {
    if (!enabled) return undefined;
    setRefreshing(false);
    pollHardware();
    const intervalId = setInterval(pollHardware, HARDWARE_POLL_INTERVAL_MS);
    return () => {
      inFlightRef.current?.abort();
      inFlightRef.current = null;
      clearInterval(intervalId);
    };
  }, [enabled, pollHardware]);

  const faults = useMemo(() => {
    const devices = hardware?.data?.devices;
    if (!monitorFaults || !devices?.length) return [];
    if (piNav) return extractHardwareFaults(devices);
    const combined = [
      ...devices,
      {
        id: 'ros2',
        name: 'ROS 2 / ROSBridge',
        status: isRosConnected ? 'online' : 'offline',
        endpoint: rosbridgeUrl || 'ws://127.0.0.1:9090',
        detail: isRosConnected
          ? (isEn ? 'ROSBridge connected' : 'Đã kết nối ROSBridge')
          : (isEn ? 'ROSBridge WebSocket is offline' : 'Mất kết nối ROSBridge WebSocket'),
      },
    ];
    return extractHardwareFaults(combined);
  }, [hardware?.data, monitorFaults, piNav, isRosConnected, rosbridgeUrl, isEn]);

  // Only critical disconnects auto-open the modal; non-critical warnings (e.g. weak Wi-Fi,
  // historical Pi 5 undervoltage) stay visible in the Hardware Status panel and rail badge.
  const popupFaults = useMemo(() => filterPopupFaults(faults), [faults]);

  useEffect(() => {
    if (faults.length === 0) {
      loggedKeysRef.current.clear();
      faultStreaksRef.current = {};
      setIsPopupOpen(false);
      return;
    }

    const activeKeys = new Set();
    faults.forEach((fault) => {
      const key = `${fault.id}:${fault.status}`;
      activeKeys.add(key);
      if (!loggedKeysRef.current.has(key)) {
        loggedKeysRef.current.add(key);
        recordAdminError({
          level: fault.severity === 'critical' ? 'ERROR' : 'WARNING',
          source: `Hardware · ${fault.name}`,
          message: fault.detail,
          detail: fault.endpoint ? `Endpoint: ${fault.endpoint}` : '',
          meta: { deviceId: fault.id, status: fault.status, metrics: fault.metrics },
        });
      }
    });
    for (const prevKey of Array.from(loggedKeysRef.current)) {
      if (!activeKeys.has(prevKey)) {
        loggedKeysRef.current.delete(prevKey);
      }
    }

    const pollStamp = hardware?.receivedAt ?? null;
    if (pollStamp && pollStamp !== lastPollAtRef.current) {
      lastPollAtRef.current = pollStamp;
      const { nextStreaks, persistentFaults } = updateFaultStreaks(
        faultStreaksRef.current,
        popupFaults,
        CONSECUTIVE_POLLS_FOR_POPUP
      );
      faultStreaksRef.current = nextStreaks;
      if (shouldOpenFaultPopup(persistentFaults, acknowledgedKeysRef.current)) {
        setIsPopupOpen(true);
      }
    }
  }, [faults, popupFaults, hardware?.receivedAt]);

  const dismissPopup = useCallback(() => {
    const keys = mergeAcknowledgedFaultKeys(acknowledgedKeysRef.current, faults);
    acknowledgedKeysRef.current = keys;
    setAcknowledgedKeys(keys);
    writeSessionAcknowledgedKeys(target, keys);
    setIsPopupOpen(false);
  }, [faults, target]);

  const openPopup = useCallback(() => {
    setIsPopupOpen(true);
  }, []);

  const refreshNow = useCallback(() => {
    pollHardware({ manual: true });
  }, [pollHardware]);

  const hasUnacknowledgedFaults = useMemo(
    () => shouldOpenFaultPopup(popupFaults, acknowledgedKeys),
    [popupFaults, acknowledgedKeys]
  );

  return {
    hardware,
    faults,
    hasUnacknowledgedFaults,
    isPopupOpen,
    refreshing,
    dismissPopup,
    openPopup,
    refreshNow,
  };
}
