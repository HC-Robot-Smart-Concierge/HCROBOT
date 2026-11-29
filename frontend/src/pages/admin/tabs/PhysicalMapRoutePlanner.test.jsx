import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { PhysicalMapRoutePlanner } from './PhysicalMapRoutePlanner';
import { newMapRoute, routePoint, closeRoutePoints } from '../../../utils/physicalMapRoute';
import { routePointWallViolation } from './physicalMapNavigation';
import { routeKeepoutOverlap } from './physicalMapZones';

describe('Workflow route setup on a physical map', () => {
  it('rejects keepout points and crossings even when both endpoints are outside', () => {
    const zone = { type: 'KEEP_OUT', x: 1, y: 1, width: .6, height: .6, yaw: 45 };
    expect(routeKeepoutOverlap([{ x: 1, y: 1 }], zone)).toBe('điểm 1');
    expect(routeKeepoutOverlap([{ x: 0, y: 1 }, { x: 2, y: 1 }], zone)).toBe('chặng 1–2');
    expect(routeKeepoutOverlap([{ x: 0, y: 0 }, { x: 2, y: 0 }], zone)).toBeNull();
    expect(routeKeepoutOverlap([{ x: 1, y: 1 }], { ...zone, type: 'SPEED_ZONE' })).toBeNull();
  });

  it('blocks points within 25 cm of a wall even when Navigation is off', () => {
    const map = { originX: 0, originY: 0, resolution: .1 };
    const image = { width: 12, height: 12, data: new Uint8ClampedArray(12 * 12 * 4).fill(254) };
    image.data[4 * ((11 - 4) * 12 + 5)] = 0;
    expect(routePointWallViolation({ x: .7, y: .45 }, map, image)).toContain('25 cm');
    expect(routePointWallViolation({ x: .95, y: .45 }, map, image)).toBeNull();
  });

  it('shows endpoint roles and an explicit loop control for free map positions', () => {
    const draft = newMapRoute('map_a');
    draft.execution_config.route.points = [routePoint(0, 0), routePoint(1, 1), routePoint(2, 0)];
    const html = renderToStaticMarkup(<PhysicalMapRoutePlanner mapId="map_a" endpoints={[]} draft={draft} onDraftChange={() => {}} />);
    expect(html).toContain('Điểm đầu');
    expect(html).toContain('Điểm cuối');
    expect(html).toContain('Khép kín tuyến');
    expect(html).toContain('Bấm lại điểm đầu');
    draft.execution_config.route.points = closeRoutePoints(draft.execution_config.route.points);
    const loop = renderToStaticMarkup(<PhysicalMapRoutePlanner mapId="map_a" endpoints={[]} draft={draft} onDraftChange={() => {}} />);
    expect(loop).toContain('Điểm đầu / cuối');
    expect(loop).toContain('Quay về điểm đầu');
    expect(loop).toContain('Mở tuyến');
    expect(loop).not.toContain('aria-label="Xóa điểm 4"');
  });
  it('offers workflow and step parameter setup without requiring a preexisting route', () => {
    const html = renderToStaticMarkup(<PhysicalMapRoutePlanner mapId="map_a" endpoints={[]} draft={null}
      onDraftChange={() => {}} onBindingChange={() => {}} />);
    expect(html).toContain('Workflow cần cấu hình tuyến');
    expect(html).toContain('Có thể để trống tuyến khi lưu bản nháp');
    expect(html).toContain('map_a');
  });
  it('keeps the embedded builder map focused on its already-selected workflow step', () => {
    const html = renderToStaticMarkup(<PhysicalMapRoutePlanner mapId="map_a" endpoints={[]} draft={null}
      onDraftChange={() => {}} onRouteSaved={() => {}} />);
    expect(html).not.toContain('aria-label="Workflow cần cấu hình tuyến"');
  });
});
