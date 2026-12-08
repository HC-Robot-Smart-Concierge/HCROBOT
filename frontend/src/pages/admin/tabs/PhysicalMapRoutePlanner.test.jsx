import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { LanguageProvider } from '../../../context/LanguageContext';
import { PhysicalMapRoutePlanner } from './PhysicalMapRoutePlanner';
import { newMapRoute, routePoint, closeRoutePoints, pickRoutePoints, removeRoutePoint, relocateRoutePoint, routeWorkflow } from '../../../utils/physicalMapRoute';
import { routePointWallViolation } from './physicalMapNavigation';
import { routeKeepoutOverlap } from './physicalMapZones';

describe('Workflow route setup on a physical map', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: (key) => key === 'aurora_language' ? 'VI' : null });
  });

  afterEach(() => vi.unstubAllGlobals());
  it('rejects keepout points and crossings even when both endpoints are outside', () => {
    const zone = { type: 'KEEP_OUT', x: 1, y: 1, width: .6, height: .6, yaw: 45 };
    expect(routeKeepoutOverlap([{ x: 1, y: 1 }], zone)).toBe('điểm 1');
    expect(routeKeepoutOverlap([{ x: 0, y: 1 }, { x: 2, y: 1 }], zone)).toBe('chặng 1–2');
    expect(routeKeepoutOverlap([{ x: 0, y: 0 }, { x: 2, y: 0 }], zone)).toBeNull();
    expect(routeKeepoutOverlap([{ x: 1, y: 1 }], { ...zone, type: 'SPEED_ZONE' })).toBeNull();
  });

  it('requires 15 cm for route points and preserves the requested clearance for guides', () => {
    const map = { originX: 0, originY: 0, resolution: .1 };
    const image = { width: 12, height: 12, data: new Uint8ClampedArray(12 * 12 * 4).fill(254) };
    image.data[4 * ((11 - 4) * 12 + 5)] = 0;
    expect(routePointWallViolation({ x: .74, y: .45 }, map, image)).toContain('15 cm');
    expect(routePointWallViolation({ x: .75, y: .45 }, map, image)).toBeNull();
    expect(routePointWallViolation({ x: .8, y: .45 }, map, image, .25)).toContain('25 cm');
  });

  it('shows editing controls instead of a persistent warning over an invalid draft', () => {
    const draft = newMapRoute('map_a');
    draft.execution_config.route.points = [routePoint(0, 0), routePoint(1, 1)];
    const issue = 'Điểm 2 · Điểm tuyến quá sát tường hoặc vật cản.';
    const html = renderToStaticMarkup(<LanguageProvider><PhysicalMapRoutePlanner mapId="map_a" endpoints={[]} draft={draft}
      onDraftChange={() => {}} routeIssue={issue} /></LanguageProvider>);
    expect(html).not.toContain(issue);
    expect(html).toContain('Vẽ và chỉnh tuyến trên map');
    expect(html).toContain('kéo điểm để dời');
    expect(html).toContain('aria-label="Chèn điểm giữa 1 và 2"');
    expect(html).toContain('aria-label="Chọn điểm 2"');
    expect(html).toContain('aria-label="Xóa điểm 2"');
    expect(html).toContain('Lưu tuyến</button>');
  });

  it('inserts inside open and closed routes and reconnects the loop after deleting its start', () => {
    const a = routePoint(0, 0), b = routePoint(1, 0), c = routePoint(1, 1), middle = routePoint(.5, -.1);
    expect(pickRoutePoints([a, b, c], middle, false, 1)).toEqual([a, middle, b, c]);
    const loop = closeRoutePoints([a, b, c]);
    const inserted = pickRoutePoints(loop, middle, false, 3);
    expect(inserted).toEqual([a, b, c, middle, loop[3]]);
    const updated = removeRoutePoint(inserted, a.id);
    expect(updated.slice(0, -1)).toEqual([b, c, middle]);
    expect(updated.at(-1)).toMatchObject({ x: b.x, y: b.y });
    expect(updated.at(-1).id).not.toBe(b.id);
  });

  it('shows endpoint roles and an explicit loop control for free map positions', () => {
    const draft = newMapRoute('map_a');
    draft.execution_config.route.points = [routePoint(0, 0), routePoint(1, 1), routePoint(2, 0)];
    const html = renderToStaticMarkup(<LanguageProvider><PhysicalMapRoutePlanner mapId="map_a" endpoints={[]} draft={draft} onDraftChange={() => {}} /></LanguageProvider>);
    expect(html).toContain('Điểm đầu');
    expect(html).toContain('Điểm cuối');
    expect(html).toContain('Khép kín tuyến');
    expect(html).toContain('bấm lại điểm đầu');
    draft.execution_config.route.points = closeRoutePoints(draft.execution_config.route.points);
    const loop = renderToStaticMarkup(<LanguageProvider><PhysicalMapRoutePlanner mapId="map_a" endpoints={[]} draft={draft} onDraftChange={() => {}} /></LanguageProvider>);
    expect(loop).toContain('Điểm đầu / cuối');
    expect(loop).toContain('Quay về điểm đầu');
    expect(loop).toContain('Mở tuyến');
    expect(loop).not.toContain('aria-label="Xóa điểm 4"');
  });

  it('keeps IDs and the return leg when dragging the start of a closed route', () => {
    const start = routePoint(0, 0, { id: 'wp', name: 'Cửa', yaw: 0.4 });
    const loop = closeRoutePoints([start, routePoint(1, 0), routePoint(1, 1)]);
    const moved = relocateRoutePoint(loop, 0, 0.25, 0.4);
    expect(moved.map(({ id }) => id)).toEqual(loop.map(({ id }) => id));
    expect(moved[0]).toMatchObject({ x: 0.25, y: 0.4, endpoint_id: null, yaw: 0.4 });
    expect(moved.at(-1)).toEqual({ ...moved[0], id: loop.at(-1).id });
    expect(loop[0]).toBe(start);
    expect(relocateRoutePoint(loop, 0, 0, 0)).toBe(loop);
  });

  it('saves sequential numbers after inserting, dragging and deleting points', () => {
    const draft = newMapRoute('map_a');
    const a = routePoint(0, 0), b = routePoint(1, 1), c = routePoint(2, 0);
    const mid = routePoint(0.5, 0.5);
    const points = pickRoutePoints([a, b, c], mid, false, 1);
    draft.execution_config.route.points = removeRoutePoint(relocateRoutePoint(points, 1, 0.5, 0.75), b.id);
    const steps = routeWorkflow(draft).steps;
    expect(steps.map((step) => step.step_id)).toEqual([a.id, mid.id, c.id]);
    expect(steps.map((step) => step.title.split('.')[0])).toEqual(['1', '2', '3']);
    expect(steps[1].params.target_y).toBe(0.75);
  });
  it('shows the workflow library and hides route setup until a route-based workflow is selected', () => {
    const nonRouteWorkflow = { id: 'wf-chat', name: 'Tư vấn tại chỗ', is_active: true, steps: [
      { step_id: 's1', type: 'COMMUNICATE', title: 'Trò chuyện', params: {} },
    ] };
    const routeWorkflowItem = { id: 'wf-patrol', name: 'Tuần tra sảnh', is_active: true, steps: [
      { step_id: 'r1', type: 'FOLLOW_ROUTE', title: 'Đi tuần', params: {} },
    ] };
    const initialWorkflows = [nonRouteWorkflow, routeWorkflowItem];

    const emptyHtml = renderToStaticMarkup(<LanguageProvider><PhysicalMapRoutePlanner mapId="map_a" endpoints={[]} draft={null}
      initialWorkflows={initialWorkflows} onDraftChange={() => {}} onBindingChange={() => {}} /></LanguageProvider>);
    expect(emptyHtml).toContain('Thư viện workflow');
    expect(emptyHtml).toContain('map_a');
    expect(emptyHtml).not.toContain('aria-label="Tuyến đã lưu"');
    expect(emptyHtml).not.toContain('Tạo tuyến');

    const nonRouteHtml = renderToStaticMarkup(<LanguageProvider><PhysicalMapRoutePlanner mapId="map_a" endpoints={[]} draft={null}
      initialWorkflows={initialWorkflows} binding={{ workflowId: 'wf-chat', stepId: '' }}
      onDraftChange={() => {}} onBindingChange={() => {}} /></LanguageProvider>);
    expect(nonRouteHtml).toContain('không có bước Đi theo tuyến');
    expect(nonRouteHtml).not.toContain('aria-label="Bước nhận tham số tuyến"');
    expect(nonRouteHtml).not.toContain('aria-label="Tuyến đã lưu"');
    expect(nonRouteHtml).not.toContain('Tạo tuyến');
    expect(nonRouteHtml).not.toContain('Workflow cần ít nhất một bước di chuyển');
    expect(nonRouteHtml).toContain('Bắt đầu workflow');
    expect(nonRouteHtml).toContain('role="tablist"');
    expect(nonRouteHtml).toContain('Run Detail');
    expect(nonRouteHtml).toMatch(/role="tab"[^>]*>Workflow<\/button>/);
    expect(nonRouteHtml).not.toContain('Điện thoại thử');

    const routeHtml = renderToStaticMarkup(<LanguageProvider><PhysicalMapRoutePlanner mapId="map_a" endpoints={[]} draft={null}
      initialWorkflows={initialWorkflows} binding={{ workflowId: 'wf-patrol', stepId: 'r1' }}
      onDraftChange={() => {}} onBindingChange={() => {}} /></LanguageProvider>);
    expect(routeHtml).toContain('aria-label="Bước nhận tham số tuyến"');
    expect(routeHtml).toContain('aria-label="Tuyến đã lưu"');
    expect(routeHtml).toContain('Tạo tuyến');

    vi.stubGlobal('localStorage', { getItem: (key) => key === 'aurora_language' ? 'EN' : null });
    const enHtml = renderToStaticMarkup(<LanguageProvider><PhysicalMapRoutePlanner mapId="map_a" endpoints={[]} draft={null}
      initialWorkflows={initialWorkflows} binding={{ workflowId: 'wf-chat', stepId: '' }}
      onDraftChange={() => {}} onBindingChange={() => {}} /></LanguageProvider>);
    expect(enHtml).toContain('Workflow library');
    expect(enHtml).toContain('Start workflow');
    expect(enHtml).toContain('Screen');
  });

  it('locks the library to the robot workflow while it is running and displays the workflow node', () => {
    const workflows = [
      { id: 'other', name: 'Workflow khác', steps: [{ step_id: 'talk', type: 'COMMUNICATE', params: {} }] },
      { id: 'patrol', name: 'Tuần tra sảnh', steps: [{ step_id: 'route', type: 'FOLLOW_ROUTE', title: 'Đi tuần', params: {} }] },
    ];
    const current = { data: {
      robot: { workflow_id: 'patrol', status: 'RUNNING', step_id: 'route', step_index: 8, events: [{ message: 'Raw robot event' }] },
      kiosk: { workflow_id: 'other', status: 'RUNNING', step_id: 'talk' },
    } };
    const html = renderToStaticMarkup(<LanguageProvider><PhysicalMapRoutePlanner mapId="map_a" endpoints={[]} draft={null}
      initialWorkflows={workflows} binding={{ workflowId: 'other' }} currentRunStatus={current} /></LanguageProvider>);

    expect(html).toMatch(/<select aria-label="Thư viện workflow"[^>]*disabled/);
    expect(html).toContain('<option value="patrol" selected="">Tuần tra sảnh</option>');
    expect(html).not.toContain('<option value="other"');
    expect(html).not.toContain('aria-label="Bước nhận tham số tuyến"');
    expect(html).toContain('Bước 1 · Đi tuần');
    expect(html).not.toContain('Bước 9');
    expect(html).not.toContain('Raw robot event');
  });

  it('shows the active screen workflow before the library data arrives', () => {
    const current = { data: {
      kiosk: { workflow_id: 'chat', workflow_name: 'Đón khách', status: 'RUNNING', step_title: 'Trò chuyện', conversation_activity: 'RESPONDING' },
      phone_test: { workflow_id: 'chat', status: 'RUNNING', step_title: 'Phone test node' },
    } };
    const html = renderToStaticMarkup(<LanguageProvider><PhysicalMapRoutePlanner mapId="map_a" endpoints={[]} draft={null}
      currentRunStatus={current} /></LanguageProvider>);

    expect(html).toMatch(/<select aria-label="Thư viện workflow"[^>]*disabled/);
    expect(html).toContain('<option value="chat" selected="">Đón khách</option>');
    expect(html).toContain('Node hiện tại · Trò chuyện');
    expect(html).toContain('Đang trả lời');
    expect(html).not.toContain('Chưa có workflow nào.');
    expect(html).not.toContain('Phone test node');
  });

  it('disables the library, assignment and editor while route editing is locked', () => {
    const html = renderToStaticMarkup(<LanguageProvider><PhysicalMapRoutePlanner mapId="map_a" endpoints={[]}
      draft={newMapRoute('map_a')} editingLocked onDraftChange={() => {}} /></LanguageProvider>);
    expect(html).toMatch(/<select aria-label="Thư viện workflow"[^>]*\bdisabled/);
    expect(html).toMatch(/<select aria-label="Tuyến đã lưu"[^>]*\bdisabled/);
    expect(html).toMatch(/<button[^>]*\bdisabled[^>]*>.*?Tạo tuyến<\/button>/);
    expect(html).toContain('<fieldset disabled=""');
    expect(html).toContain('Dừng workflow trước khi chỉnh tuyến.');
  });
});
