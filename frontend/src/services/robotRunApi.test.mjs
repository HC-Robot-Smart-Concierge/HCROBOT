import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGuestReporter } from './robotRunApi';
import { activeParallelRun } from '../utils/workflowParallelRun';

const run = {
  parallel: true, run_id: 'patrol', robot_id: 'sim', status: 'RUNNING', phase: 'GUEST_HOLD',
  guest_hold_id: 'stop-1', no_interaction_sec: 20, received_at: 0,
};
const ack = { accepted: true, run_id: run.run_id, hold_id: run.guest_hold_id };
const response = (body) => ({ ok: true, json: async () => body });
const hang = (_, { signal }) => new Promise((_, reject) => {
  signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
});

describe('parallel workflow guest reports', () => {
  let reporter;
  let accepted;
  let post;
  beforeEach(() => {
    vi.useFakeTimers();
    post = vi.fn().mockResolvedValue(response(ack));
    vi.stubGlobal('fetch', post);
    accepted = vi.fn();
    reporter = createGuestReporter(run, accepted);
  });
  afterEach(() => {
    reporter.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(['offline', 'rejected', 'wrong hold', 'timeout', 'HTTP 530'])('retries DONE on %s and stops on a matching ACK', async (failure) => {
    if (failure === 'offline') post.mockRejectedValueOnce(new Error('offline'));
    if (failure === 'rejected') post.mockResolvedValueOnce(response({ ...ack, accepted: false }));
    if (failure === 'wrong hold') post.mockResolvedValueOnce(response({ ...ack, hold_id: 'other' }));
    if (failure === 'timeout') post.mockImplementationOnce(hang);
    if (failure === 'HTTP 530') post.mockResolvedValueOnce({ ok: false, status: 530 });
    reporter.finish();
    reporter.finish();
    reporter.engage();
    await vi.advanceTimersByTimeAsync(failure === 'timeout' ? 5999 : 999);
    expect(post).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60000);
    expect(post).toHaveBeenCalledTimes(2);
    for (const [path, options] of post.mock.calls) {
      expect(path).toBe('/api/v1/workflows/runs/guest');
      expect(JSON.parse(options.body)).toEqual({
        state: 'DONE', run_id: 'patrol', hold_id: 'stop-1', robot_id: 'sim', idle_ms: 0,
      });
    }
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(accepted).toHaveBeenCalledWith('DONE');
  });

  it('aborts the pending heartbeat before finishing and cancels retries on a new hold', async () => {
    post.mockImplementationOnce(hang).mockRejectedValueOnce(new Error('offline'));
    reporter.engage();
    reporter.engage();
    reporter.finish();
    expect(post.mock.calls[0][1].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    reporter.dispose();
    await vi.advanceTimersByTimeAsync(60000);
    expect(post).toHaveBeenCalledTimes(2);
    expect(accepted).not.toHaveBeenCalled();
  });

  it('keeps the same talk through a short socket outage and expires after loss of both channels', async () => {
    reporter.engage();
    await vi.advanceTimersByTimeAsync(1);
    expect(accepted).toHaveBeenCalledWith('ENGAGED');
    expect(activeParallelRun(run, 26000)).toBe(run);
    expect(activeParallelRun(run, 301000, 200000)).toBe(run);
    expect(activeParallelRun(run, 501000, 200000)).toBeNull();
    expect(activeParallelRun({ ...run, phase: 'MOVING' }, 26000, 25000)).toBeNull();
    expect(activeParallelRun({ ...run, phase: 'CHARGING' }, 1)).toBeNull();
    expect(activeParallelRun({ ...run, status: 'CANCELLED' }, 1)).toBeNull();
  });
});
