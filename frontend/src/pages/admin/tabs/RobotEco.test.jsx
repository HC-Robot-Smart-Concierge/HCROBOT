import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { robotConnection } from './useRobotConnection';
import { EcoButton, EcoPanel } from './RobotEco';
import { PhysicalMapToolbar } from './PhysicalMapToolbar';
import PhysicalMapPopup from './PhysicalMapPopup';

vi.mock('../../../services/authApi', () => ({ getAuthHeaders: headers => headers }));

const robotId = 'RC-001';
const eco = { profile: robotId, mode: 'auto', active: false, voltage_v: 4.87, ram_pct: 70, swap_mb: 0 };
const refresh = vi.fn();
const panel = data => <EcoPanel robotId={robotId} eco={data} vi refresh={refresh} />;
let tree;
const buttons = () => tree.root.findAllByType('button');
afterEach(() => {
  act(() => tree?.unmount());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('discards stale and cross-profile data and keeps unavailable modes disabled', () => {
  const hardware = { receivedAt: 1000, data: { eco } };
  expect(robotConnection({ robotId, hardware, now: 1500 }).eco).toBe(eco);
  expect(robotConnection({ robotId: 'other', hardware, now: 1500 }).eco).toBeNull();
  expect(robotConnection({ robotId, hardware, now: 20000 }).eco).toBeNull();
  act(() => { tree = create(panel(null)); });
  expect(buttons().slice(0, 3).every(b => b.props.disabled)).toBe(true);
  expect(renderToStaticMarkup(panel(null))).toContain('Kiểm tra MQTT');
});

it('shows current protection even for manual normal and labels unknown values', () => {
  const active = { ...eco, mode: 'normal', active: true, forced: true, reasons: ['undervoltage'] };
  const html = renderToStaticMarkup(panel(active));
  expect(html).toContain('Pi đang thiếu áp');
  expect(html).toContain('4.87 V');
  expect(html).toContain('0 MB');
  expect(html).toContain('—');
  const button = renderToStaticMarkup(<EcoButton vi eco={active} />);
  expect(button).toContain('Tiết kiệm · Bình thường · Đang bật');
  expect(button).toContain('data-forced="true"');
  const markup = renderToStaticMarkup(<PhysicalMapToolbar vi name="Map" robotId={robotId} status="located"
    connection={{ status: 'online', eco: active }} onEco={() => {}} navigating ecoOpen />);
  expect(markup).toContain('Tiết kiệm · Bình thường · Đang bật');
  expect(markup).toContain('pm-stop');
  const popup = renderToStaticMarkup(<PhysicalMapPopup title="Chế độ tiết kiệm" className="pm-eco-popup">
    {panel(active)}
  </PhysicalMapPopup>);
  expect(popup).toContain('aria-modal="false"');
  expect(popup).toContain('pm-eco-popup absolute');
});

it('waits for matching acknowledgement and telemetry before switching the selected mode', async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ confirmed: true, robot_id: robotId, mode: 'eco' }) });
  vi.stubGlobal('fetch', fetch);
  act(() => { tree = create(panel(eco)); });
  await act(async () => buttons()[1].props.onClick());
  expect(fetch.mock.calls[0][0]).toBe('/api/v1/operations/robot/eco-mode');
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ robot_id: robotId, mode: 'eco' });
  expect(refresh).toHaveBeenCalledOnce();
  expect(buttons()[0].props['aria-pressed']).toBe(true);
  expect(buttons()[2].props.disabled).toBe(true);
  act(() => { tree.update(panel({ ...eco, mode: 'eco', active: true })); });
  expect(buttons()[1].props['aria-pressed']).toBe(true);
  expect(buttons()[0].props.disabled).toBe(false);
});

it('never displays a successful switch on timeout or an ACK for a different robot', async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce({ ok: true, json: async () => ({ confirmed: true, robot_id: 'other', mode: 'normal' }) });
  vi.stubGlobal('fetch', fetch);
  act(() => { tree = create(panel(eco)); });
  for (let attempt = 0; attempt < 2; attempt++) {
    await act(async () => buttons()[2].props.onClick());
    expect(tree.root.findByProps({ role: 'alert' })).toBeTruthy();
    expect(buttons()[0].props['aria-pressed']).toBe(true);
    expect(buttons()[1].props.disabled).toBe(false);
  }
  expect(refresh).not.toHaveBeenCalled();
});
