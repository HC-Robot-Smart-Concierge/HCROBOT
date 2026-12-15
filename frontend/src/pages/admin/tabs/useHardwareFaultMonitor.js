import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAuthHeaders } from '../../../services/authApi';
import { recordAdminError } from '../../../services/adminErrorLogger';
import {
  buildFaultKeys,
  extractHardwareFaults,
  shouldOpenFaultPopup,
} from './hardwareFaultMonitor';

const HARDWARE_POLL_INTERVAL_MS = 5000;

export function useHardwareFaultMonitor({
  pi5Ip,
  isRosConnected,
  rosbridgeUrl,
  enabled = true,
  language = 'VI',
}) {
  const isEn = language === 'EN';
  const [devices, setDevices] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [isPopupOpen, setIsPopupOpen] = useState(false);
  const acknowledgedKeysRef = useRef([]);
  const loggedKeysRef = useRef(new Set());
  const inFlightRef = useRef(false);

  const pollHardware = useCallback(
    async ({ manual = false, signal } = {}) => {
      if (!enabled || inFlightRef.current) return;
      inFlightRef.current = true;
      if (manual) setRefreshing(true);
      try {
        const query = pi5Ip ? `?target_ip=${encodeURIComponent(pi5Ip)}` : '';
        const res = await fetch(`/api/v1/operations/robot/hardware-status${query}`, {
          headers: getAuthHeaders(),
          cache: 'no-store',
          signal,
        });
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data?.devices)) {
          setDevices(data.devices);
        }
      } catch {
        // Ignore transient aborts or network hiccups; next cycle will retry.
      } finally {
        inFlightRef.current = false;
        if (manual) setRefreshing(false);
      }
    },
    [enabled, pi5Ip]
  );

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    pollHardware({ signal: controller.signal });
    const intervalId = setInterval(() => {
      pollHardware({ signal: controller.signal });
    }, HARDWARE_POLL_INTERVAL_MS);
    return () => {
      controller.abort();
      clearInterval(intervalId);
    };
  }, [enabled, pollHardware]);

  const faults = useMemo(() => {
    if (devices.length === 0) return [];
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
  }, [devices, isRosConnected, rosbridgeUrl, isEn]);

  useEffect(() => {
    if (faults.length === 0) {
      acknowledgedKeysRef.current = [];
      loggedKeysRef.current.clear();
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

    if (shouldOpenFaultPopup(faults, acknowledgedKeysRef.current)) {
      setIsPopupOpen(true);
    }
  }, [faults]);

  const dismissPopup = useCallback(() => {
    acknowledgedKeysRef.current = buildFaultKeys(faults);
    setIsPopupOpen(false);
  }, [faults]);

  const openPopup = useCallback(() => {
    setIsPopupOpen(true);
  }, []);

  const refreshNow = useCallback(() => {
    pollHardware({ manual: true });
  }, [pollHardware]);

  return {
    faults,
    isPopupOpen,
    refreshing,
    dismissPopup,
    openPopup,
    refreshNow,
  };
}
