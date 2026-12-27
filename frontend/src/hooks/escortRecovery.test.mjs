import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { useRobotEscort } from './useRobotEscort';
import { clearCompletedEscort, escortCacheKey, readEscort, saveEscort, statusDecision, escortRetryDelay, escortRequestWithDeadline } from './escortRecovery';
import { reduceMedia } from './useKioskBandwidth';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('kiosk network recovery', () => {
  it.each([401, 403, 409, 404])('retains stop and the trip lock after HTTP %i until a verified terminal status', async code => {
    vi.useFakeTimers();
    vi.stubGlobal('window', new EventTarget());
    const storage = new Map();
    vi.stubGlobal('sessionStorage', { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) });
    const key = escortCacheKey(12, 'RC-001');
    saveEscort(key, { confirmation: 'leg1', name: 'WC', issuedAt: Date.now() });
    let response = code;
    const requests = [];
    vi.stubGlobal('fetch', async (url, options) => {
      const action = url.split('/').pop();
      requests.push([action, JSON.parse(options.body).confirmation]);
      if (action === 'cancel') return { ok: true, json: async () => ({ status: 'CANCELLING' }) };
      return { ok: response === 200, status: response, json: async () => response === 200 ? { status: 'CANCELLED' } : {} };
    });
    let escort;
    let view;
    function Kiosk() {
      escort = useRobotEscort(true, 'session', vi.fn(), vi.fn(), key);
      return null;
    }
    await act(async () => { view = create(createElement(Kiosk)); });
    // Backoff polls at 14.4s, then 20.4s, the first one past the 404 grace period.
    await act(async () => { await vi.advanceTimersByTimeAsync(21000); });
    expect(escort.unverified).toBeTruthy();
    expect(escort.context().stage).toBe('moving');
    expect(escort.atDestination).toBe(false);
    expect(readEscort(key, 'tab').confirmation).toBe('leg1');
    await act(async () => { await escort.cancel(); });
    expect(escort.active).toBeTruthy();
    expect(requests.at(-1)).toEqual(['cancel', 'leg1']);
    response = 200;
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(escort.active).toBeNull();
    expect(escort.unverified).toBeNull();
    expect(readEscort(key, 'tab')).toBeNull();
    expect(requests.every(([action]) => action === 'status' || action === 'cancel')).toBe(true);
    act(() => view.unmount());
  });
  it('keeps only one status lookup per kiosk and robot and cannot replay a command', () => {
    const map = new Map();
    vi.stubGlobal('sessionStorage', { setItem: (k, v) => map.set(k, v), getItem: k => map.get(k), removeItem: k => map.delete(k) });
    const key = escortCacheKey(22, 'RC-001');
    const trip = { confirmation: 'visit1', name: 'WC', en: false, issuedAt: 2000, previous: { confirmation: 'old' }, action: 'start' };
    saveEscort(key, trip);
    clearCompletedEscort(key, 'old');
    const recovered = readEscort(key, 'fresh', 3000);
    expect(recovered).toMatchObject({ confirmation: 'visit1', sessionId: 'fresh', name: 'WC', recovered: true });
    expect(recovered.action).toBeUndefined();
    expect(recovered.previous).toBeUndefined();
    expect(readEscort(escortCacheKey(22, 'RC-002'), 'fresh', 3000)).toBeNull();
    expect(readEscort(escortCacheKey(23, 'RC-001'), 'fresh', 3000)).toBeNull();
    expect(readEscort(key, 'fresh', 902000)).toMatchObject({ recovered: true, confirmation: 'visit1' });
    clearCompletedEscort(key, 'visit1');
    expect(readEscort(key, 'fresh', 3000)).toBeNull();
    map.set(key, '{');
    expect(readEscort(key, 'test')).toBeNull();
  });
  it('handles a lost response and eventual consistency without treating an outage as a cancellation', () => {
    expect(statusDecision(404, 4, 12000)).toBe('retry');
    expect(statusDecision(404, 1, 19000)).toBe('retry');
    expect(statusDecision(404, 3, 19000)).toBe('missing');
    expect(statusDecision(409, 1, 0)).toBe('invalid');
    expect(statusDecision(503, 8, 40000)).toBe('retry');
    expect(statusDecision(undefined, 0, 40000)).toBe('retry');
    expect([0,1,2,3,4,20].map(escortRetryDelay)).toEqual([1200,1200,2400,4800,6000,6000]);
  });
  it('bounds a hung start request without issuing another start', async () => {
    vi.useFakeTimers();
    const send = vi.fn((action, payload, signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('lost response')));
    }));
    const result = expect(escortRequestWithDeadline(send, 'start', {}, undefined, 500)).rejects.toThrow('lost response');
    await vi.advanceTimersByTimeAsync(15000);
    await result;
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('limits background media on weak links and leaves unmeasured networks alone', () => {
    expect(reduceMedia({})).toBe(false);
    expect(reduceMedia({ onLine: false })).toBe(true);
    expect(reduceMedia({ connection: { rtt: 300 } })).toBe(true);
    expect(reduceMedia({ connection: { effectiveType: '3g' } })).toBe(true);
    expect(reduceMedia({ connection: { effectiveType: '4g', rtt: 40 } })).toBe(false);
  });
});
