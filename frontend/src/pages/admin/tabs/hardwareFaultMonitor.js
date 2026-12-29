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
 * Return only faults severe enough to auto-open the hardware alert modal.
 * Non-critical warnings (e.g. weak Wi-Fi, historical Pi 5 undervoltage flag) remain
 * visible in the Hardware Status panel and rail badge without interrupting the admin.
 */
export function filterPopupFaults(faults) {
  if (!Array.isArray(faults) || faults.length === 0) return [];
  return faults.filter((fault) => fault && fault.severity === 'critical');
}

/**
 * Deterministic key list representing current active faults (id:status).
 */
export function buildFaultKeys(faults) {
  if (!Array.isArray(faults) || faults.length === 0) return [];
  return faults.map((fault) => `${fault.id}:${fault.status}`).sort();
}

/**
 * Merge newly acknowledged faults into previously acknowledged keys for the session.
 */
export function mergeAcknowledgedFaultKeys(existingKeys = [], faults = []) {
  const merged = new Set(Array.isArray(existingKeys) ? existingKeys.filter(Boolean) : []);
  buildFaultKeys(faults).forEach((key) => merged.add(key));
  return Array.from(merged).sort();
}

/**
 * Increment consecutive-poll counters for active faults and return only faults
 * that have persisted for at least `minConsecutive` polls.
 */
export function updateFaultStreaks(prevStreaks = {}, faults = [], minConsecutive = 2) {
  const threshold = Math.max(1, Number(minConsecutive) || 1);
  const nextStreaks = {};
  const persistentFaults = [];

  if (!Array.isArray(faults) || faults.length === 0) {
    return { nextStreaks, persistentFaults };
  }

  faults.forEach((fault) => {
    if (!fault) return;
    const key = `${fault.id}:${fault.status}`;
    const count = (prevStreaks[key] || 0) + 1;
    nextStreaks[key] = count;
    if (count >= threshold) {
      persistentFaults.push(fault);
    }
  });

  return { nextStreaks, persistentFaults };
}

const ACK_STORAGE_PREFIX = 'aurora:hw-fault-ack:';

export function buildAckStorageKey(target) {
  return `${ACK_STORAGE_PREFIX}${String(target || 'default')}`;
}

export function readSessionAcknowledgedKeys(target, storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null) {
  if (!storage) return [];
  try {
    const raw = storage.getItem(buildAckStorageKey(target));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string' && item) : [];
  } catch {
    return [];
  }
}

export function writeSessionAcknowledgedKeys(target, keys, storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null) {
  if (!storage) return;
  try {
    const normalized = Array.isArray(keys) ? Array.from(new Set(keys.filter(Boolean))).sort() : [];
    storage.setItem(buildAckStorageKey(target), JSON.stringify(normalized));
  } catch {
    // Ignore storage quota or private-mode failures.
  }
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
