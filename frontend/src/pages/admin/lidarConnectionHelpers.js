import { piRequestErrorMessage } from './exploreResult';

/**
 * Verify that Pi 5 RPLiDAR is already streaming live scans before forcing a
 * serial reconnect, avoiding unnecessary sensor resets and proxy timeouts.
 */
export async function ensurePiLidarReady({
  piApiBase,
  piIp,
  fallbackMessage = 'Pi opened the port but RPLiDAR is not producing scan data.',
  timeoutMs = 30000,
  fetchImpl = fetch,
}) {
  try {
    const statusRes = await fetchImpl(`${piApiBase}/map/lidar_status`, {
      signal: AbortSignal.timeout(5000),
    });
    const statusJson = await statusRes.json().catch(() => null);
    if (statusRes.ok && statusJson?.data_live === true) {
      return statusJson;
    }
  } catch {
    // Fall back to explicit connect_lidar when status probe fails.
  }

  let lidarResponse;
  try {
    lidarResponse = await fetchImpl(`${piApiBase}/map/connect_lidar`, {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(piRequestErrorMessage(err, piIp));
  }

  const lidarResult = await lidarResponse.json().catch(() => null);
  if (!lidarResponse.ok || lidarResult?.status !== 'SUCCESS') {
    throw new Error(lidarResult?.message || lidarResult?.detail || fallbackMessage);
  }
  return lidarResult;
}

/**
 * Pause Rosbridge auto-reconnect while WSL2 restarts bridge processes.
 */
export function pauseRosbridgeReconnect(client) {
  if (!client) return;
  client.autoReconnect = false;
  client.disconnect();
}

/**
 * Resume Rosbridge auto-reconnect and initiate a fresh socket connection.
 */
export function resumeRosbridgeReconnect(client) {
  if (!client) return;
  client.autoReconnect = true;
  client.connect();
}
