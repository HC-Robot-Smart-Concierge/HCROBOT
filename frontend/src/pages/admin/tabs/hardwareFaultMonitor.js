/**
 * Pure fault detection and alert-deduplication helpers for robot hardware devices.
 */

const FAULT_PRIORITY = {
  pi5: 0,
  lidar: 1,
  esp32: 2,
  motor: 3,
  camera: 4,
  wifi: 5,
  ros2: 6,
  mqtt: 7,
};

const SEVERITY_RANK = {
  critical: 0,
  warning: 1,
};

/**
 * Extract faulty (offline or degraded) hardware devices sorted by severity and priority.
 */
export function extractHardwareFaults(devices) {
  if (!Array.isArray(devices) || devices.length === 0) return [];

  return devices
    .filter((device) => device && (device.status === 'offline' || device.status === 'degraded'))
    .map((device) => ({
      id: String(device.id || device.name || 'unknown'),
      name: device.name || String(device.id || 'Thiết bị'),
      status: device.status,
      severity: device.status === 'offline' ? 'critical' : 'warning',
      detail: device.detail || (device.status === 'offline' ? 'Thiết bị mất kết nối' : 'Thiết bị hoạt động bất thường'),
      endpoint: device.endpoint || null,
      metrics: Array.isArray(device.metrics) ? device.metrics : [],
    }))
    .sort((a, b) => {
      const sevDiff = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9);
      if (sevDiff !== 0) return sevDiff;
      return (FAULT_PRIORITY[a.id] ?? 99) - (FAULT_PRIORITY[b.id] ?? 99);
    });
}

/**
 * Deterministic key list representing current active faults (id:status).
 */
export function buildFaultKeys(faults) {
  if (!Array.isArray(faults) || faults.length === 0) return [];
  return faults.map((fault) => `${fault.id}:${fault.status}`).sort();
}

/**
 * Return true when at least one active fault has not yet been acknowledged by the admin.
 */
export function shouldOpenFaultPopup(faults, acknowledgedKeys = []) {
  const currentKeys = buildFaultKeys(faults);
  if (currentKeys.length === 0) return false;
  const ackSet = new Set(Array.isArray(acknowledgedKeys) ? acknowledgedKeys : []);
  return currentKeys.some((key) => !ackSet.has(key));
}
