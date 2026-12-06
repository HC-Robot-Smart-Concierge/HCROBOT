import { useEffect, useState } from 'react';

const PI5_IP = import.meta.env.VITE_PI5_IP || '100.93.152.7';
export const PI5_API_BASE = `http://${PI5_IP}:8000/api/v1`;
const BACKEND_POWER_URL = '/api/v1/operations/robot/power';

export function resolveRobotPowerUrl(protocol = typeof window !== 'undefined' ? window.location.protocol : 'http:') {
  return protocol === 'https:' ? BACKEND_POWER_URL : `${PI5_API_BASE}/system/power`;
}

/**
 * Estimated battery % from the Pi 5 (time-based, no sensing circuit), polled from
 * backend proxy on HTTPS (avoiding Mixed Content) or Pi 5 directly on local HTTP.
 */
export function useRobotBattery({ intervalMs = 15000 } = {}) {
  const [percent, setPercent] = useState(null);

  useEffect(() => {
    let isMounted = true;
    const poll = async () => {
      try {
        const res = await fetch(resolveRobotPowerUrl());
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const value = data?.battery?.available ? Number(data.battery.percent) : NaN;
        if (isMounted) setPercent(Number.isFinite(value) ? value : null);
      } catch {
        if (isMounted) setPercent(null);
      }
    };

    poll();
    const timer = setInterval(poll, intervalMs);
    return () => {
      isMounted = false;
      clearInterval(timer);
    };
  }, [intervalMs]);

  return percent;
}
