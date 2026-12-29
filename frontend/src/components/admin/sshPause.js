export const sshPauseKey = id => 'hcrobot:ssh-paused:' + id;
export const SSH_PAUSE_EVENT = 'hcrobot:ssh-pause';

export function pauseSsh(id, paused) {
  try {
    if (paused) localStorage.setItem(sshPauseKey(id), '1');
    else localStorage.removeItem(sshPauseKey(id));
  } catch { /* The current terminal also keeps its own in-memory flag. */ }
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent(SSH_PAUSE_EVENT, { detail: { id, paused: Boolean(paused) } }));
  }
}

export function sshPaused(id) {
  try { return localStorage.getItem(sshPauseKey(id)) === '1'; }
  catch { return false; }
}
