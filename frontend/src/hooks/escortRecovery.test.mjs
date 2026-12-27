import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearCompletedEscort, escortCacheKey, readEscort, saveEscort, statusDecision, escortRetryDelay, escortRequestWithDeadline } from './escortRecovery';
import { reduceMedia } from './useKioskBandwidth';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('kiosk network recovery', () => {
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
    expect(readEscort(key, 'fresh', 902000)).toBeNull();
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
