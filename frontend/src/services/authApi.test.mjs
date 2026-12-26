import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchCurrentUser, getStoredToken, getStoredUser, installAuthFetchInterceptor, loginUser, logoutUser, notifyAuthExpired,
} from './authApi';

const profile = '/api/v1/auth/me';
const chat = '/api/v1/ai/chat';
const reply = (status, body = {}, headers = {}) => new Response(JSON.stringify(body), { status, headers });

describe('login state while the robot is talking', () => {
  let store, send, uninstall, dispatch;
  beforeEach(() => {
    store = new Map([['aurora_jwt_token', 'current'], ['aurora_user_profile', '{"id":"robot"}']]);
    send = vi.fn();
    dispatch = vi.fn();
    vi.stubGlobal('localStorage', {
      getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value),
      removeItem: key => store.delete(key),
    });
    vi.stubGlobal('window', { location: { origin: 'https://local.test' }, dispatchEvent: dispatch });
    vi.stubGlobal('CustomEvent', class { constructor(type, options) { this.type = type; this.detail = options.detail; } });
    vi.stubGlobal('fetch', send);
    uninstall = installAuthFetchInterceptor();
  });
  afterEach(() => {
    uninstall();
    vi.unstubAllGlobals();
  });

  it('returns the chat error and checks the signed-in account once for concurrent failures', async () => {
    let finish;
    send.mockImplementation(url => url === profile
      ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(reply(401)));
    const results = await Promise.all([fetch(chat), fetch('/api/v1/ai/tts')]);
    expect(results.map(r => r.status)).toEqual([401, 401]);
    expect(send.mock.calls.filter(([url]) => url === profile)).toHaveLength(1);
    expect(send.mock.calls.at(-1)[1].headers.Authorization).toBe('Bearer current');
    finish(reply(200, { id: 'robot' }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(getStoredToken()).toBe('current');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([401, 403])('ends the session when the profile rejects it with %s', async status => {
    send.mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(reply(status));
    await fetch(chat);
    await vi.waitFor(() => expect(getStoredToken()).toBeNull());
    expect(dispatch).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('handles a rejected profile without rechecking recursively', async () => {
    send.mockResolvedValueOnce(reply(401));
    expect(await fetchCurrentUser()).toBeNull();
    expect(send).toHaveBeenCalledOnce();
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it('never clears a later login on a delayed response, profile or socket message', async () => {
    let finish;
    send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const waiting = fetch(chat);
    store.set('aurora_jwt_token', 'next');
    finish(reply(401, {}, { 'X-Auth-Error': 'SESSION_REPLACED' }));
    await waiting;
    expect(notifyAuthExpired({ reason: 'SESSION_REPLACED' }, 'current')).toBe(false);
    send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const request = fetchCurrentUser();
    store.set('aurora_jwt_token', 'newest');
    finish(reply(200, { id: 'old-user' }));
    expect(await request).toBeNull();
    expect(getStoredToken()).toBe('newest');
    expect(getStoredUser().id).toBe('robot');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('leaves the session intact on failed verification and requests with their own credentials', async () => {
    send.mockResolvedValueOnce(reply(401)).mockRejectedValueOnce(new Error('network lost'))
      .mockResolvedValueOnce(reply(401));
    await fetch(chat);
    await fetch(chat, { headers: { Authorization: 'Bearer another' } });
    expect(send).toHaveBeenCalledTimes(3);
    expect(getStoredToken()).toBe('current');
  });

  it('honors an explicit session replacement for the current login', async () => {
    send.mockResolvedValueOnce(reply(401, {}, { 'X-Auth-Error': 'SESSION_REPLACED' }));
    await fetch(chat);
    expect(getStoredToken()).toBeNull();
    expect(dispatch.mock.calls[0][0].detail.reason).toBe('SESSION_REPLACED');
  });

  it('ignores a profile rejection for a login replaced during background verification', async () => {
    let finish;
    send.mockResolvedValueOnce(reply(401)).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await fetch(chat);
    store.set('aurora_jwt_token', 'next');
    finish(reply(401, {}, { 'X-Auth-Error': 'SESSION_REPLACED' }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(getStoredToken()).toBe('next');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('only requests a robot session switch on confirmation', async () => {
    send.mockResolvedValueOnce(reply(409, {}, { 'X-Auth-Error': 'ROBOT_SESSION_ACTIVE' }))
      .mockResolvedValueOnce(reply(200, { access_token: 'next', user: { id: 'robot' } }));
    const first = await loginUser('robot-test', 'test');
    expect(first).toEqual({ success: false, errorCode: 'ROBOT_SESSION_ACTIVE' });
    expect(getStoredToken()).toBe('current');
    expect(send).toHaveBeenCalledOnce();
    const confirmed = await loginUser('robot-test', 'test', { replaceRobotSession: true });
    expect(confirmed.success).toBe(true);
    expect(getStoredToken()).toBe('next');
    expect(send.mock.calls.map(([, init]) => JSON.parse(init.body).replace_robot_session)).toEqual([false, true]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('does not sign a different tab out when an earlier logout completes', async () => {
    let finish;
    send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = logoutUser();
    store.set('aurora_jwt_token', 'next');
    finish(reply(200));
    await pending;
    expect(getStoredToken()).toBe('next');
    send.mockResolvedValueOnce(reply(200));
    await logoutUser();
    expect(getStoredToken()).toBeNull();
  });
});
