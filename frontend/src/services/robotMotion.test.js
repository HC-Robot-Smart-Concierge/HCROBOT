import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeMotionLink, fetchMotionLink, cancelRosMotion, latchEmergencyStop, requestMotion, requestPiMotion } from './robotMotion';

vi.mock('./authApi', () => ({
  getAuthHeaders: (headers) => ({ ...headers, Authorization: 'Bearer test' }),
}));

const reply = (data, ok = true) => ({ ok, json: async () => data });
const locked = { command_sent: 'emergency_stop', ack: { ok: true, emergency_stopped: true } };

describe('Robot motion confirmations', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends both emergency requests and accepts an explicit latch from the Pi', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply({ detail: 'offline' }, false))
      .mockResolvedValueOnce(reply({ status: 'SUCCESS', emergency_stopped: true }));
    vi.stubGlobal('fetch', fetch);
    const result = latchEmergencyStop('sim', 'http://pi.test/api/v1', 'pi.test');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await result).toBe(true);
    const [, backend] = fetch.mock.calls[0];
    expect(JSON.parse(backend.body)).toMatchObject({ command: 'emergency_stop', robot_id: 'sim' });
    expect(backend.headers.Authorization).toBe('Bearer test');
    expect(fetch.mock.calls[1][1].headers.Authorization).toBeUndefined();
  });

  it('accepts a matching MQTT ACK when the HTTP route is unavailable', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply(locked)).mockRejectedValueOnce(new Error('offline'));
    vi.stubGlobal('fetch', fetch);
    expect(await latchEmergencyStop('sim', '/proxy', 'pi.test')).toBe(true);
    expect(fetch.mock.calls[1][0]).toBe('/proxy/map/emergency_stop?target_ip=pi.test');
  });

  it('never interprets HTTP errors, a plain stop or a rejected ACK as a latched stop', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply(locked, false))
      .mockResolvedValueOnce(reply({ status: 'SUCCESS' }))
      .mockResolvedValueOnce(reply({ command_sent: 'stop', ack: { ok: false } }))
      .mockResolvedValueOnce(reply({ status: 'REJECTED' }));
    vi.stubGlobal('fetch', fetch);
    expect(await latchEmergencyStop('sim', '/proxy', 'pi.test')).toBe(false);
    await expect(requestMotion('sim', 'stop')).rejects.toThrow();
    await expect(requestPiMotion('/proxy', 'pi.test', 'navigate')).rejects.toThrow();
  });

  it('cancels Nav2 and sends zero velocity on the manual topic', () => {
    const client = { isConnected: true, publish: vi.fn(), publishManualCmdVel: vi.fn() };
    cancelRosMotion(client);
    expect(client.publish).toHaveBeenCalledWith('/robot/nav_cancel', 'std_msgs/Empty', {});
    expect(client.publishManualCmdVel).toHaveBeenCalledWith(0, 0);
  });
});

describe('MQTT link status', () => {
  const rc = (text, values = []) => text.replace(/\{(\d+)\}/g, (_, i) => values[i]);
  const live = { broker_connected: true, robot_online: true, sensor_age_sec: 0.3,
    last_ack_age_sec: 1, last_ack_rtt_ms: 82.3 };
  afterEach(() => vi.unstubAllGlobals());

  it('only reads the selected robot status with an authenticated, cancellable GET', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply(live)).mockResolvedValueOnce(reply({}, false));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    expect(await fetchMotionLink('pi/1', signal)).toEqual(live);
    expect(fetch).toHaveBeenCalledWith('/api/v1/operations/robot/mqtt-status?robot_id=pi%2F1',
      { headers: { Authorization: 'Bearer test' }, signal, cache: 'no-store' });
    await expect(fetchMotionLink('pi/2', signal)).rejects.toThrow();
  });

  it('does not reuse old RTT or stale telemetry as evidence of a healthy link', () => {
    const describe = patch => describeMotionLink({ ...live, ...patch }, rc);
    expect(describe({})).toMatchObject({ label: 'ACK 82 ms', style: 'is-live' });
    expect(describe({ last_ack_age_sec: 16 }).label).toBe('No recent ACK');
    expect(describe({ last_ack_age_sec: null }).style).toBe('');
    expect(describe({ ack_timed_out: true })).toMatchObject({ label: 'ACK timeout', style: 'is-warning' });
    expect(describe({ sensor_age_sec: 4 }).label).toBe('No recent telemetry');
    expect(describe({ robot_online: false }).label).toBe('Disconnected');
    expect(describe({ broker_connected: false }).style).toBe('is-warning');
    const weak = describe({ ack_timeouts: 3, motion_link: {
      weak: true, age_ms: 210, pwm_limit: 35, dropped: 2, timeouts: 1, disconnects: 0,
    } });
    expect(weak.label).toBe('Weak signal · ACK 82 ms · PWM ≤ 35%');
    expect(weak.style).toBe('is-warning');
    expect(weak.title).toContain('Watchdog stops 1');
    expect(weak.title).toContain('ACK timeouts 3');
    expect(describe({ motion_link: { weak: false, pwm_limit: 35 } }).style).toBe('is-warning');
  });
});
