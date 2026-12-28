import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { robotConnection, connectionEvent } from './useRobotConnection';
import { ConnectionButton, ConnectionDetails, ConnectionNotice, WorkflowConnection } from './RobotConnection';

const robotId = 'RC-001';
const ssid = 'FPTU_Students';
const bssid = 'aa:01:02:03:04:05';
const now = 60000;
const sample = (data) => ({ data, target: 'robot-a', receivedAt: now });
const pi = { id: 'pi5', connected: true, latency_ms: 45 };
const wifi = { id: 'wifi', connected: true, ssid, status: 'online', metrics: ['wlan0', '5 GHz', '-64 dBm', '72%'] };
const mqtt = { enabled: true, broker_connected: true, robot_online: true, last_ack_age_sec: 2 };
const data = { devices: [pi, wifi], mqtt, transport: 'mqtt' };
const options = { robotId, hardware: sample(data), rosConnected: false, now };
const extra = sample({ ssid, bssid, packet_loss_percent: 0, gateway_samples: 12, gateway_rtt_ms: 4.4, internet: true });
const live = robotConnection({ ...options, extra });
const adapter = { mode: 'auto', profile: robotId, interface: 'wlx55', kind: 'usb', state: 'active',
  cards: [{ kind: 'usb' }, { kind: 'onboard' }], controllable: true };
const dual = { ...data, wifi_adapter: adapter, devices: [pi, { ...wifi, interface: 'wlx55', adapter_kind: 'usb', band: '5 GHz' }] };
const connected = robotConnection({ ...options, hardware: sample(dual) });

it('shows the active radio separately from preference and ignores a stale reading on another card', () => {
  const detail = sample({ ...extra.data, interface: 'wlan0', limited: true });
  const current = robotConnection({ ...options, hardware: sample(dual), extra: detail });
  expect(current.adapter).toBe(adapter);
  expect(current.limited).toBeNull();
  expect(current.packetLoss).toBeNull();
  const html = renderToStaticMarkup(<ConnectionDetails connection={current} vi />);
  expect(html).toContain('USB Wi-Fi · wlx55 · 5 GHz');
  expect(html).toContain('Tự động');
  expect(connectionEvent({ ...current, iface: 'wlan0' }, current)).toBe('adapter');
  expect(robotConnection({ ...options, hardware: sample(dual), robotId: 'other' }).adapter).toBeNull();
  expect(robotConnection({ ...options, hardware: sample(dual), now: now + 20000 }).adapter).toBeNull();
});

it('requires an explicit Apply, waits for matching hardware data and handles missing adapters', async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ confirmed: true, robot_id: robotId, mode: 'onboard' }) });
  vi.stubGlobal('fetch', fetch);
  let tree;
  const render = info => <ConnectionDetails connection={{ ...connected, adapter: info }} vi />;
  try {
    act(() => { tree = create(render(adapter)); });
    const button = () => tree.root.findByType('button');
    act(() => tree.root.findByType('select').props.onChange({ target: { value: 'onboard' } }));
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => button().props.onClick());
    expect(fetch.mock.calls[0][0]).toBe('/api/v1/operations/robot/wifi-adapter');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ robot_id: robotId, mode: 'onboard' });
    expect(tree.root.findByType('select').props.disabled).toBe(true);
    act(() => tree.update(render({ ...adapter, mode: 'onboard', state: 'deferred' })));
    expect(tree.root.findByType('select').props.disabled).toBe(false);
    expect(JSON.stringify(tree.toJSON())).toContain('Chờ xe dừng');
    act(() => tree.update(render({ ...adapter, cards: [{ kind: 'usb' }] })));
    expect(tree.root.findByProps({ value: 'onboard' }).props.disabled).toBe(true);
  } finally {
    act(() => tree?.unmount());
    vi.unstubAllGlobals();
  }
});

describe('Physical map network telemetry', () => {
  it('does not use measurements from a different BSSID on the same network', () => {
    const newAp = 'aa:01:02:03:04:06';
    const state = sample({ ...extra.data, backend: false, pi_mqtt: true, limited: true });
    const current = robotConnection({ ...options, extra: state });
    expect(current).toMatchObject({ internet: true, backend: false, piMqtt: true, mqttConnected: true });
    expect(renderToStaticMarkup(<ConnectionNotice vi connection={current} />)).toContain('backend');
    const hardware = sample({ ...data, devices: [pi, { ...wifi, bssid: newAp }] });
    expect(robotConnection({ ...options, hardware, extra: state })).toMatchObject({
      bssid: newAp, internet: null, backend: null, piMqtt: null, limited: null, packetLoss: null,
    });
  });
  it('distinguishes limited traffic, roaming deferral and stale readings', () => {
    const state = sample({ ...extra.data, limited: true, smart_roaming: true, roaming: 'deferred', last_roam: 'restored' });
    const current = robotConnection({ ...options, extra: state });
    const panel = renderToStaticMarkup(<WorkflowConnection connection={current} vi />);
    for (const text of ['Đang giảm tải', 'Chờ robot dừng', 'Đã về điểm cũ']) expect(panel).toContain(text);
    expect(robotConnection({ ...options, extra: { ...state, receivedAt: 0 } })).toMatchObject({ limited: null, smartRoaming: null });
  });
  it('separates ROS, MQTT, Internet and Wi-Fi and prefers the gateway latency', () => {
    expect(live).toMatchObject({ dbm: -64, percent: 72, status: 'online', rosConnected: false,
      mqttConnected: true, latencySource: 'gateway', latencyMs: 4.4, packetLoss: 0, internet: true, bssid });
    expect(robotConnection({ ...options, piNav: true })).toMatchObject({ mode: 'pi', rosConnected: null });
    const local = robotConnection({ ...options, extra: sample({ ...extra.data, internet: false }) });
    expect(local.status).toBe('online');
    expect(renderToStaticMarkup(<ConnectionNotice vi connection={local} />)).toContain('Internet');
  });

  it('works on old Pi images, suppresses stale ACKs and never infers Internet from SSID', () => {
    expect(robotConnection(options)).toMatchObject({ latencySource: 'mqtt', latencyMs: 45, internet: null, packetLoss: null });
    const stale = { ...mqtt, last_ack_age_sec: 60 };
    expect(robotConnection({ ...options, hardware: sample({ ...data, mqtt: stale }) }).latencyMs).toBeNull();
    expect(robotConnection({ ...options, hardware: sample({ ...data, transport: 'http' }) }).latencySource).toBe('http');
    const other = robotConnection({ ...options, robotId: 'RC-002', extra: { ...extra, target: 'other' } });
    expect(other).toMatchObject({ bssid: null, internet: null, mqttConnected: null });
    expect(robotConnection({ ...options, extra: sample({ ...extra.data, ssid: 'other' }) }).bssid).toBeNull();
  });

  it('keeps the last update time without treating an unreachable Pi as Wi-Fi loss', () => {
    const lost = { ...wifi, status: 'offline', connected: false };
    const offline = (connected) => robotConnection({ ...options, hardware: sample({ devices: [{ ...pi, connected }, lost] }) });
    expect(offline(true).status).toBe('offline');
    expect(offline(false).status).toBe('unreachable');
    expect(robotConnection({ ...options, extra, now: now + 16000 })).toMatchObject({
      status: 'unavailable', receivedAt: now, ssid: null, percent: null, bssid: null, mqttConnected: null,
    });
    expect(robotConnection({ ...options, hardware: { ...options.hardware, unavailable: true } }).status).toBe('unavailable');
    expect(connectionEvent(offline(false), live)).toBe('recovered');
  });

  it('only announces roaming for a verified change of access point on the same network', () => {
    const switched = { ...live, bssid: 'aa:01:02:03:04:06' };
    expect(connectionEvent(live, switched)).toBe('roamed');
    expect(connectionEvent(live, { ...switched, robotId: 'RC-002' })).toBeNull();
    expect(connectionEvent(live, { ...switched, ssid: 'Lab' })).toBe('network');
    expect(connectionEvent(live, { ...switched, bssid: null })).toBeNull();
    expect(robotConnection({ ...options, extra: sample({ switching: true }) }).status).toBe('switching');
    expect(renderToStaticMarkup(<ConnectionNotice vi connection={live} />)).toBe('');
    expect(renderToStaticMarkup(<ConnectionNotice vi connection={{ ...switched, event: 'roamed' }} />)).toContain('Đã chuyển điểm phát');
  });

  it('uses one reading for the toolbar, pop-up and collapsible workflow details', () => {
    const button = renderToStaticMarkup(<ConnectionButton vi connection={live} expanded={false} />);
    expect(button).toContain('72%');
    expect(button).toContain('4 ms');
    const panel = renderToStaticMarkup(<ConnectionDetails vi connection={live} />);
    const workflow = renderToStaticMarkup(<WorkflowConnection vi connection={live} />);
    expect(workflow).toContain('<details');
    expect(workflow).toContain(panel);
    for (const value of [ssid, bssid, '-64 dBm', '0% · 12 gói', 'MQTT', 'ROS 2']) expect(panel).toContain(value);
    const weak = robotConnection({ ...options, hardware: sample({ ...data, devices: [pi, { ...wifi, status: 'degraded' }] }) });
    expect(renderToStaticMarkup(<ConnectionButton connection={weak} vi />)).toContain('Sóng yếu');
    expect(renderToStaticMarkup(<ConnectionNotice connection={weak} vi={false} />)).toContain('Weak Wi-Fi');
  });
});
