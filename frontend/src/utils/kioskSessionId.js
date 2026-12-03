export function createKioskSessionId() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `session_kiosk_${suffix}`;
}
