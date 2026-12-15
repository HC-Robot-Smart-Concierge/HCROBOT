/**
 * Centralized Admin runtime error store (in-memory + sessionStorage + best-effort backend persistence).
 * Captures API failures, hardware faults, map/camera errors, and uncaught browser exceptions.
 */

import { getAuthHeaders } from './authApi';

const STORAGE_KEY = 'hc_admin_runtime_errors_v1';
const MAX_ERROR_ENTRIES = 200;
const DEDUP_WINDOW_MS = 15000;
const CLIENT_ERROR_ENDPOINT = '/api/v1/logs/client-error';

let entries = loadStoredEntries();
let listeners = new Set();
let globalListenersInstalled = false;
let rawFetchRef = null;

function loadStoredEntries() {
  try {
    if (typeof sessionStorage === 'undefined') return [];
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_ERROR_ENTRIES) : [];
  } catch {
    return [];
  }
}

function saveEntries(nextEntries) {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(nextEntries));
    }
  } catch {
    // Ignore quota/private-mode storage errors
  }
}

function notifyListeners() {
  const snapshot = [...entries];
  listeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // Isolate subscriber errors
    }
  });
}

function normalizeLevel(level) {
  const upper = String(level || 'ERROR').trim().toUpperCase();
  if (upper === 'WARN' || upper === 'WARNING') return 'WARNING';
  if (upper === 'CRITICAL') return 'CRITICAL';
  if (upper === 'INFO') return 'INFO';
  return 'ERROR';
}

function forwardToBackend(entry) {
  const fetchImpl = rawFetchRef || (typeof window !== 'undefined' ? window.fetch?.bind(window) : null);
  if (!fetchImpl || typeof localStorage === 'undefined') return;
  if (!localStorage.getItem('aurora_jwt_token')) return;

  fetchImpl(CLIENT_ERROR_ENDPOINT, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      level: entry.level,
      source: entry.source,
      message: entry.message,
      detail: entry.detail || null,
      meta: entry.meta || null,
    }),
  }).catch(() => {
    // Never recursively log telemetry-forwarding failures
  });
}

export function recordAdminError({
  level = 'ERROR',
  source = 'System',
  message = 'Unknown error',
  detail = '',
  meta = null,
  persistToBackend = true,
  nowMs = Date.now(),
} = {}) {
  const normalizedLevel = normalizeLevel(level);
  const cleanSource = String(source || 'System').trim().slice(0, 80);
  const cleanMessage = String(message || 'Unknown error').trim().slice(0, 500);
  const cleanDetail = detail ? String(detail).trim().slice(0, 2000) : '';
  const isoTime = new Date(nowMs).toISOString();

  const existingIndex = entries.findIndex(
    (item) =>
      item.level === normalizedLevel &&
      item.source === cleanSource &&
      item.message === cleanMessage &&
      nowMs - (item.lastSeenMs || 0) <= DEDUP_WINDOW_MS
  );

  if (existingIndex >= 0) {
    const existing = entries[existingIndex];
    const updated = {
      ...existing,
      count: (existing.count || 1) + 1,
      lastSeenAt: isoTime,
      lastSeenMs: nowMs,
      detail: cleanDetail || existing.detail,
      meta: meta || existing.meta,
    };
    entries = [updated, ...entries.slice(0, existingIndex), ...entries.slice(existingIndex + 1)];
    saveEntries(entries);
    notifyListeners();
    return updated;
  }

  const created = {
    id: `err_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
    level: normalizedLevel,
    source: cleanSource,
    message: cleanMessage,
    detail: cleanDetail,
    meta: meta && typeof meta === 'object' ? meta : null,
    count: 1,
    firstSeenAt: isoTime,
    lastSeenAt: isoTime,
    lastSeenMs: nowMs,
  };

  entries = [created, ...entries].slice(0, MAX_ERROR_ENTRIES);
  saveEntries(entries);
  notifyListeners();

  if (persistToBackend) {
    forwardToBackend(created);
  }
  return created;
}

export function getAdminErrorLogs() {
  return [...entries];
}

export function clearAdminErrorLogs() {
  entries = [];
  saveEntries(entries);
  notifyListeners();
}

export function subscribeAdminErrorLogs(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  listener([...entries]);
  return () => {
    listeners.delete(listener);
  };
}

function extractUrlString(input) {
  if (typeof input === 'string') return input;
  if (input && typeof input.url === 'string') return input.url;
  return '';
}

export function installGlobalAdminErrorListeners() {
  if (globalListenersInstalled || typeof window === 'undefined') return;
  globalListenersInstalled = true;

  window.addEventListener('error', (event) => {
    const msg = event?.message || event?.error?.message || 'Uncaught JavaScript error';
    const location = event?.filename ? `${event.filename}:${event.lineno || 0}:${event.colno || 0}` : '';
    recordAdminError({
      level: 'ERROR',
      source: 'Runtime JS',
      message: msg,
      detail: event?.error?.stack || location,
      meta: location ? { location } : null,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason;
    if (reason?.name === 'AbortError') return;
    const msg = reason?.message || (typeof reason === 'string' ? reason : 'Unhandled Promise rejection');
    recordAdminError({
      level: 'ERROR',
      source: 'Runtime Promise',
      message: msg,
      detail: reason?.stack || '',
    });
  });

  if (typeof window.fetch === 'function') {
    const originalFetch = window.fetch.bind(window);
    rawFetchRef = originalFetch;

    window.fetch = async (input, init) => {
      const url = extractUrlString(input);
      const isApiRequest = url.startsWith('/api/') || url.includes('/api/v1/');
      const isErrorEndpoint = url.includes(CLIENT_ERROR_ENDPOINT);
      try {
        const res = await originalFetch(input, init);
        if (isApiRequest && !isErrorEndpoint && (res.status >= 500 || res.status === 401 || res.status === 403)) {
          recordAdminError({
            level: res.status >= 500 ? 'ERROR' : 'WARNING',
            source: 'API',
            message: `HTTP ${res.status} ${init?.method || 'GET'} ${url.split('?')[0]}`,
            detail: `Request failed with status ${res.status} (${res.statusText || 'Error'})`,
            meta: { status: res.status, url, method: init?.method || 'GET' },
            persistToBackend: res.status >= 500,
          });
        }
        return res;
      } catch (err) {
        if (isApiRequest && !isErrorEndpoint && err?.name !== 'AbortError' && !init?.signal?.aborted) {
          recordAdminError({
            level: 'ERROR',
            source: 'API Network',
            message: `Network error ${init?.method || 'GET'} ${url.split('?')[0]}`,
            detail: err?.message || 'Unable to reach server',
            meta: { url, method: init?.method || 'GET' },
            persistToBackend: false,
          });
        }
        throw err;
      }
    };
  }
}
