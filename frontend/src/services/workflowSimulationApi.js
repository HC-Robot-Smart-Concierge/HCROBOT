import { getStoredToken } from './authApi';

const screenEndpoint = (sessionId) => `/api/v1/workflows/simulation-screen/${encodeURIComponent(sessionId)}`;

export function createSimulationSessionId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function publishSimulationScreen(sessionId, frame, options = {}) {
  const response = await fetch(screenEndpoint(sessionId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getStoredToken() || ''}` },
    body: JSON.stringify(frame),
    ...options,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const count = response.headers.get('X-Simulation-Viewers');
  return count === null ? null : Number(count);
}

export async function fetchSimulationScreen(sessionId, viewerId, signal) {
  const path = `${screenEndpoint(sessionId)}?viewer=${encodeURIComponent(viewerId)}`;
  const response = await fetch(path, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}
