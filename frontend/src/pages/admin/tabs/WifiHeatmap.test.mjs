import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawWifiHeatmap, heatColor, indexWifiCells, useWifiHeatmap, WifiCellReadout, WifiHeatmapLegend } from './WifiHeatmap';

const cell = { x: -.25, y: 1.25, dbm: -65, count: 3, seen: 1700000000 };
const survey = { map_id: 'lab', version: 'v1', ssid: 'FPTU_Students', networks: ['FPTU_Students', ''], cell_m: .5, cells: [cell] };

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('Wi-Fi heatmap', () => {
  it('shows a measured value at the cursor and leaves unmeasured locations blank', () => {
    const lookup = indexWifiCells(survey);
    const point = lookup({ worldX: -.01, worldY: 1 });
    expect(point).toBe(cell);
    expect(lookup({ worldX: 0, worldY: 1 })).toBeUndefined();
    expect(renderToStaticMarkup(createElement(WifiCellReadout, { vi: true, survey, cell: point }))).toContain('-65 dBm');
    expect(renderToStaticMarkup(createElement(WifiCellReadout, { vi: true, survey, cell: { ...cell } }))).toBe('');
  });
  it('paints only measured cells inside the map transform, with the same origin and zoom', () => {
    const ctx = { save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), fillRect: vi.fn() };
    const frame = { scale: 10, offsetX: 12, offsetY: 5, roomW: 100, roomH: 80 };
    const config = { mapId: 'lab', originX: -1, originY: -2, heightMeters: 8 };
    drawWifiHeatmap(ctx, { ...survey, cells: [cell, { ...cell, dbm: null }, { ...cell, count: 0 }] }, frame, config);
    expect(ctx.fillRect.mock.calls).toEqual([[17, 50, 5, 5]]);
    drawWifiHeatmap(ctx, survey, { ...frame, scale: 16 }, config);
    expect(ctx.fillRect.mock.calls[1]).toEqual([20, 77, 8, 8]);
    drawWifiHeatmap(ctx, survey, frame, { ...config, mapId: 'other' });
    expect(ctx.fillRect).toHaveBeenCalledTimes(2);
    expect(ctx.restore).toHaveBeenCalledTimes(2);
    expect(new Set([-60, -70, -75.9, -76, null].map(heatColor)).size).toBe(5);
    for (const bad of [0, '0', undefined, NaN, -121]) expect(heatColor(bad)).toBeNull();
  });

  it('distinguishes empty surveys, old Pi software and an explicit loss of association', () => {
    const html = layer => renderToStaticMarkup(createElement(WifiHeatmapLegend, { vi: true, layer: { enabled: true, ...layer } }));
    expect(html({ data: { cells: [], networks: [] } })).toContain('Chưa có mẫu');
    expect(html({ error: 'upgrade' })).toContain('cập nhật');
    expect(html({ data: survey })).toContain('3 mẫu');
    expect(html({ data: { ...survey, ssid: '', cells: [{ ...cell, dbm: null }] } })).not.toContain('dBm');
  });

  it('polls only when visible, preserves stale readings only for the same scope and stops when hidden', async () => {
    vi.useFakeTimers();
    let layer;
    let view;
    const request = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => survey }).mockRejectedValue(new Error('lost'));
    vi.stubGlobal('fetch', request);
    function Layer({ map }) {
      layer = useWifiHeatmap({ target: 'pi', robot: 'RC-001', map, version: 'v1', limited: true });
      return null;
    }
    act(() => { view = create(createElement(Layer, { map: 'lab' })); });
    expect(request).not.toHaveBeenCalled();
    await act(async () => { layer.setEnabled(true); });
    expect(request.mock.calls[0][0]).toContain('target_ip=pi&map_id=lab&version=v1');
    expect(layer.data).toEqual(survey);
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(layer.error).toBe('offline');
    expect(layer.data).toEqual(survey);
    await act(async () => { layer.select(''); });
    expect(request.mock.calls.at(-1)[0]).toContain('&ssid=');
    expect(layer.data).toBeFalsy();
    await act(async () => { view.update(createElement(Layer, { map: 'new' })); });
    expect(request.mock.calls.at(-1)[0]).not.toContain('ssid=');
    expect(layer.data).toBeFalsy();
    act(() => layer.setEnabled(false));
    expect(vi.getTimerCount()).toBe(0);
    act(() => view.unmount());
  });
});
