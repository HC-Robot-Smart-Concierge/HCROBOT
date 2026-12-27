// The API scopes this confirmation to one kiosk and one run, for 15 minutes.
// Never persist a pending choice or a command to execute on reconnect.
export function escortCacheKey(userId, robotId) {
  return userId && robotId ? `hc.escort:${userId}:${robotId}` : null;
}

export function saveEscort(key, trip) {
  if (!key) return;
  try {
    if (!trip) return sessionStorage.removeItem(key);
    const { confirmation, name, en, patrolRunId, communicateStepId, lines, issuedAt } = trip;
    sessionStorage.setItem(key, JSON.stringify({ confirmation, name, en, patrolRunId, communicateStepId, lines, issuedAt }));
  } catch { /* A kiosk with storage disabled can still reconcile an in-flight request in memory. */ }
}

export function clearCompletedEscort(key, confirmation) {
  // A final status from the previous leg can arrive after dispatch of the next one.
  if (!key) return;
  try {
    if (JSON.parse(sessionStorage.getItem(key))?.confirmation === confirmation) saveEscort(key, null);
  } catch { /* Storage may be disabled. */ }
}

export function readEscort(key, sessionId, now = Date.now()) {
  if (!key) return null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    if (saved && typeof saved.confirmation === 'string' && saved.confirmation &&
        typeof saved.name === 'string' && Number.isFinite(saved.issuedAt)
        && saved.issuedAt <= now && now - saved.issuedAt < 900_000) {
      const { confirmation, name, en, patrolRunId, communicateStepId, lines, issuedAt } = saved;
      return { confirmation, name, en, patrolRunId, communicateStepId, lines, issuedAt, sessionId, recovered: true, scope: key };
    }
  } catch { /* Ignore damaged state. */ }
  return null;
}

export function statusDecision(status, missingCount, elapsedMs) {
  // A slow /start can still be committing while the first /status reports 404.
  if (status === 401 || status === 403 || status === 409) return 'invalid';
  if (status === 404 && missingCount >= 3 && elapsedMs >= 15000) return 'missing';
  return 'retry';
}

export function escortRetryDelay(failures) {
  return Math.min(6000, 1200 * 2 ** Math.min(3, Math.max(0, failures - 1)));
}

export async function escortRequestWithDeadline(request, action, payload, signal, timeoutMs = 6000) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, timeoutMs);
  try {
    return await request(action, payload, controller.signal);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
