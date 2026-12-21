import { useCallback, useEffect, useMemo, useState } from 'react';
import { listRobotProfiles } from '../services/operationsApi';

export const SELECTED_ROBOT_STORAGE_KEY = 'hcrobot_selected_robot_id';
const FALLBACK_PI5_IP = import.meta.env.VITE_PI5_IP || '100.93.152.7';

const readStoredRobotId = (fallbackId = 'RC-001') => {
  try {
    const stored = sessionStorage.getItem(SELECTED_ROBOT_STORAGE_KEY);
    if (stored && stored.trim()) return stored.trim();
  } catch {
    // ignore storage errors
  }
  return fallbackId;
};

const writeStoredRobotId = (robotId) => {
  try {
    if (robotId) sessionStorage.setItem(SELECTED_ROBOT_STORAGE_KEY, robotId);
  } catch {
    // ignore storage errors
  }
};

/**
 * Shared hook that loads declared robots from the fleet API and synchronizes
 * the active Pi 5 IP address across Camera, Phone Camera, and Control tabs.
 */
export function useFleetRobotSelector(initialRobotId, { enabled = true } = {}) {
  const [fleetRobots, setFleetRobots] = useState([]);
  const [selectedRobotId, setSelectedRobotId] = useState(() =>
    readStoredRobotId(initialRobotId || 'RC-001')
  );
  const [robotIp, setRobotIp] = useState(FALLBACK_PI5_IP);

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    listRobotProfiles({ signal: controller.signal })
      .then((list) => {
        if (controller.signal.aborted || !Array.isArray(list) || list.length === 0) return;
        setFleetRobots(list);
        setSelectedRobotId((prevId) => {
          const match = list.find((r) => r.id === prevId) || list[0];
          if (match?.ip_address) {
            setRobotIp(match.ip_address);
          }
          if (match?.id) {
            writeStoredRobotId(match.id);
            return match.id;
          }
          return prevId;
        });
      })
      .catch(() => {
        // Keep fallback IP when backend fleet list is temporarily unreachable
      });
    return () => controller.abort();
  }, [enabled]);

  const selectedRobot = useMemo(
    () => fleetRobots.find((r) => r.id === selectedRobotId) || null,
    [fleetRobots, selectedRobotId]
  );

  const selectRobot = useCallback(
    (nextRobotId) => {
      setSelectedRobotId(nextRobotId);
      writeStoredRobotId(nextRobotId);
      const found = fleetRobots.find((r) => r.id === nextRobotId);
      if (found?.ip_address) {
        setRobotIp(found.ip_address);
      } else if (nextRobotId === 'RC-001') {
        setRobotIp(FALLBACK_PI5_IP);
      }
    },
    [fleetRobots]
  );

  return {
    fleetRobots,
    selectedRobotId,
    selectedRobot,
    robotIp,
    setRobotIp,
    selectRobot,
  };
}
