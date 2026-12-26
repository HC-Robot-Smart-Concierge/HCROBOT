// The robot screen tells the backend about a guest during a parallel run:
// REQUEST stops the vehicle, ENGAGED keeps it stopped, DONE lets it continue.
export async function reportGuest(state, idleMs = 0, robotId = 'RC-001', context = {}, controller = new AbortController()) {
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch('/api/v1/workflows/runs/guest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ ...context, robot_id: robotId, state, idle_ms: Math.min(600000, Math.max(0, Math.round(idleMs))) }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

// One sender per physical stop. Finishing the UI and receiving the server's ACK
// are separate events. Never retry an unscoped DONE against a legacy backend.
export function createGuestReporter({ run_id, robot_id, guest_hold_id: hold_id }, onAccepted) {
  let pending;
  let retry;
  let delay = 1000;
  let finished = false;
  let disposed = false;

  async function send(state) {
    if (disposed || pending) return;
    const request = new AbortController();
    pending = request;
    let accepted = false;
    try {
      const result = await reportGuest(state, 0, robot_id, { run_id, hold_id }, request);
      accepted = result.accepted === true && result.run_id === run_id && result.hold_id === hold_id;
    } catch {
      // A dropped response may still mean the server committed the report.
    }
    if (disposed || pending !== request) return;
    pending = null;
    if (accepted) onAccepted(state);
    if (!accepted && state === 'DONE' && hold_id) {
      retry = setTimeout(() => send('DONE'), delay);
      delay = Math.min(delay * 2, 10000);
    }
  }

  return {
    engage() {
      if (!finished) send('ENGAGED');
    },
    finish() {
      if (finished || disposed) return;
      finished = true;
      pending?.abort();
      pending = null;
      send('DONE');
    },
    dispose() {
      disposed = true;
      clearTimeout(retry);
      pending?.abort();
    },
  };
}
