import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../../../../context/LanguageContext';
import { WorkflowScheduleSettings } from '../WorkflowExecutionSettings';
import { PhysicalMapRoutePlanner } from '../../PhysicalMapRoutePlanner';
import PhysicalMapPopup, { clampPopupOffset } from '../../PhysicalMapPopup';
import { showMapPanel } from '../../physicalMapPanel';
import { PhysicalWorkflowPicker } from '../../PhysicalWorkflowPicker';
import { PhysicalMapWorkflowRunControls } from '../../PhysicalMapWorkflowRunControls';
import { PhysicalMapBatterySimulator } from '../../PhysicalMapBatterySimulator';
import {
  PhysicalWorkflowActivity,
  PhysicalWorkflowActivityBadge,
  workflowPause,
} from '../../PhysicalWorkflowActivity';
import { currentWorkflowRunLog } from '../../../../../utils/workflowRunLog';
import { scheduleListError } from '../../../../../utils/workflowExecution';
import HardwareFaultAlertModal, { HardwareFaultBadge } from '../../../../../components/admin/HardwareFaultAlertModal';
import { buildFaultKeys, shouldOpenFaultPopup } from '../../hardwareFaultMonitor';
import { robotMapStatus, focusRobotView } from '../../physicalMapRobot';
import { mapFrame } from '../../physicalMapView';
import { localizationFromManager } from '../../physicalMapNavigation';
import { RosbridgeClient } from '../../../../../services/rosbridgeService';

describe('Physical route pause and run log', () => {
  const retry = { type: 'STEP_RETRY', step_index: 2, at: 100, message: 'Xe dừng vì tuyến bị chắn.' };
  const sample = { now: 130000, speedAt: 129960, stillSince: 100000, stepIndex: 2, events: [retry], vi: true };

  it('shows the last retry throughout a wait, including when opening the map mid-wait', () => {
    expect(workflowPause(sample)).toMatchObject({ label: 'Đứng yên 30 giây', reason: retry.message });
    expect(workflowPause({ ...sample, stillSince: 125000 }).reason).toBe(retry.message);
    const stuck = { ...retry, type: 'ROBOT_STUCK', at: 129, message: 'Robot bị kẹt' };
    expect(workflowPause({ ...sample, events: [retry, stuck] }).reason).toBe(stuck.message);
  });

  it('prioritizes a fresh Pi block and never counts stale odometry as time stopped', () => {
    const block = { code: 'PI_BLOCK_TURN', message: 'Pi chặn xoay: LiDAR 1.7 cm.', at: 129500 };
    expect(workflowPause({ ...sample, block, stillSince: 129900 }).reason).toContain('Không đủ chỗ để xoay');
    expect(workflowPause({ ...sample, block: { ...block, at: 110000 } }).reason).toBe(retry.message);
    expect(workflowPause({ ...sample, speedAt: 120000 }).label).toBe('Thiếu dữ liệu vận tốc');
  });

  it('clears the warning on motion or step change and ignores prior runs', () => {
    expect(workflowPause({ ...sample, stillSince: 0 })).toBeNull();
    expect(workflowPause({ ...sample, stillSince: 129500 })).toBeNull();
    expect(workflowPause({ ...sample, stepIndex: 3 }).reason).toBeUndefined();
    const previous = { workflow_id: 'guide', id: 'old', events: [retry] };
    expect(currentWorkflowRunLog([previous], 'guide', 'new')).toEqual([]);
  });

  it('exposes the log beside stop and keeps point numbering and escort status', () => {
    const run = { run_id: 'new', workflow_name: 'Dẫn đường', route: { point_index: 2, points: Array(100).fill({}) } };
    const html = renderToStaticMarkup(
      <PhysicalWorkflowActivity run={run} vi speedAt={Date.now()}>Đang dẫn khách</PhysicalWorkflowActivity>,
    );
    for (const label of ['Dừng workflow', 'Nhật ký', 'Điểm 3/100', 'Đang dẫn khách']) expect(html).toContain(label);
  });

  it('floats active workflow status as a left-anchored popup without shrinking map layout', () => {
    const run = {
      run_id: 'run-1',
      workflow_name: 'Dẫn đường',
      route: { name: 'Đổi tên thử', point_index: 0, points: Array(120).fill({}) },
    };
    const renderPopup = (open) => renderToStaticMarkup(
      <PhysicalMapPopup
        open={open}
        anchor="left"
        autoFocus={false}
        title="Trạng thái workflow"
        subtitle="MAP_MAIN · RC-001"
        className="pm-activity-popup"
        closeOnOutsideClick={false}
        onClose={() => {}}
      >
        <PhysicalWorkflowActivity run={run} vi speedAt={Date.now()} />
      </PhysicalMapPopup>,
    );
    const openHtml = renderPopup(true);
    expect(openHtml).toMatch(/<section[^>]*role="dialog"[^>]*class="[^"]*\babsolute\b[^"]*\bleft-3\b/);
    expect(openHtml).not.toContain('right-14');
    expect(openHtml).toContain('Trạng thái workflow');
    expect(openHtml).toContain('Tuyến Đổi tên thử · Điểm 1/120');
    expect(openHtml).toContain('Dừng workflow');
    const hiddenHtml = renderPopup(false);
    expect(hiddenHtml).toMatch(/^<section[^>]*hidden=""/);
  });

  it('renders a floating reopen badge when the workflow popup is dismissed and clamps left popup drag away from right rail', () => {
    const run = {
      run_id: 'run-1',
      workflow_name: 'Dẫn đường',
      route: { point_index: 0, points: Array(120).fill({}) },
    };
    const now = Date.now();
    const normalBadge = renderToStaticMarkup(
      <PhysicalWorkflowActivityBadge run={run} vi speedAt={now} onOpenPopup={() => {}} />,
    );
    expect(normalBadge).toContain('aria-label="Mở popup trạng thái workflow"');
    expect(normalBadge).toContain('absolute top-3 left-3');
    expect(normalBadge).toContain('Dẫn đường');
    expect(normalBadge).toContain('Đang chạy · Điểm 1/120');

    const warningBadge = renderToStaticMarkup(
      <PhysicalWorkflowActivityBadge
        run={run}
        vi
        speedAt={now}
        stillSince={now - 4000}
        block={{ code: 'WHEEL_STALL', message: 'Bánh xe quay không nổi', at: now - 500 }}
        onOpenPopup={() => {}}
      />,
    );
    expect(warningBadge).toContain('border-amber-300');
    expect(warningBadge).toContain('Đứng yên');

    const baseRect = { left: 12, top: 68, right: 380, bottom: 268 };
    const hostRect = { left: 0, top: 0, right: 1000, bottom: 700 };
    expect(clampPopupOffset(-50, 0, baseRect, hostRect, 56)).toEqual({ x: 0, y: 0 });
    expect(clampPopupOffset(900, 0, baseRect, hostRect, 56)).toEqual({ x: 564, y: 0 });
  });
});

describe('Physical navigation safety', () => {
  it('shows a hold while the manager verifies a suspected localization loss', () => {
    const state = localizationFromManager({ state: 'LOCALIZED', motion_allowed: false, score: .17 }, 100, 110);
    expect(state.localized).toBe(false);
    expect(state.label).toContain('Tạm dừng');
  });

  it('requests stationary relocalization by default', () => {
    const client = new RosbridgeClient('ws://127.0.0.1:9090', { autoReconnect: false });
    const publish = vi.spyOn(client, 'publish').mockReturnValue(true);
    expect(client.requestRelocalize()).toBe(true);
    expect(JSON.parse(publish.mock.calls[0][2].data)).toEqual({ allow_motion: false });
  });
});

describe('Physical workflow schedule configuration', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: (key) => key === 'aurora_language' ? 'VI' : null });
  });

  afterEach(() => vi.unstubAllGlobals());

  const renderSchedule = (workflow) => renderToStaticMarkup(
    <LanguageProvider>
      <WorkflowScheduleSettings workflow={workflow} onChange={() => {}} />
    </LanguageProvider>,
  );

  it('renders schedule controls without an execution mode selector', () => {
    const html = renderSchedule({
      trigger_type: 'MANUAL', execution_config: { execution_mode: 'ROBOT' }, steps: [],
    });
    expect(html).not.toContain('Chế độ thực thi workflow');
    expect(html).toContain('Thêm lịch');
    expect(html).toContain('hiển thị theo giờ Việt Nam');
    expect(html).toContain('Workflow đang tắt');
  });

  it('shows active schedule preview heading when workflow is enabled', () => {
    const html = renderSchedule({
      is_active: true, execution_config: { execution_mode: 'ROBOT', schedules: [] },
    });
    expect(html).not.toContain('Workflow đang tắt');
    expect(html).toContain('Không có lịch đang bật');
  });

  it('supports typing and picking 24-hour time without AM/PM native time input', () => {
    const html = renderSchedule({
      is_active: true,
      trigger_type: 'SCHEDULE',
      execution_config: {
        execution_mode: 'SCREEN',
        schedules: [{ time: '23:45', days: [6], timezone: 'Asia/Ho_Chi_Minh', enabled: true }],
      },
      steps: [],
    });
    expect(html).not.toContain('type="time"');
    expect(html).toContain('Giờ chạy');
    expect(html).not.toContain('(24h)');
    expect(html).toContain('aria-label="Giờ chạy lịch 1"');
    expect(html).toContain('aria-label="Chọn Giờ chạy lịch 1"');
    expect(html).toContain('value="23:45"');
  });

  it('renders English schedule controls when admin language is EN', () => {
    vi.stubGlobal('localStorage', { getItem: (key) => key === 'aurora_language' ? 'EN' : null });
    const html = renderSchedule({
      is_active: false,
      trigger_type: 'SCHEDULE',
      execution_config: {
        execution_mode: 'ROBOT',
        schedules: [{ time: '08:15', days: [0], timezone: 'Asia/Ho_Chi_Minh', enabled: true }],
      },
      steps: [],
    });
    expect(html).toContain('Weekly schedule');
    expect(html).toContain('Add schedule');
    expect(html).toContain('Start time');
    expect(html).toContain('End time (optional)');
    expect(html).toContain('Workflow is inactive');
  });
});

describe('Workflow library on a physical map', () => {
  const workflow = {
    name: 'Tuần tra', id: 'patrol', is_active: true, execution_config: { execution_mode: 'ROBOT' },
    steps: [
      { step_id: 'go', type: 'FOLLOW_ROUTE', title: 'Sảnh', params: { route_bindings: { hall: { route_id: 'a' } } } },
      { step_id: 'return', type: 'FOLLOW_ROUTE', title: 'Trở về', params: { route_bindings: { hall: { route_id: 'b' } } } },
    ],
  };
  const routes = ['a', 'b'].map((id) => ({ id, execution_config: { route: { map_id: id === 'a' ? 'hall' : 'garden' } } }));

  it('floats the workflow library over the map and keeps its content mounted while hidden', () => {
    const render = (open) => renderToStaticMarkup(
      <PhysicalMapPopup open={open} title="Thư viện workflow" subtitle="MAP_MAIN · RC-001"
        className="pm-workflow-popup" closeOnOutsideClick={false}>
        <PhysicalWorkflowPicker vi selected={workflow} routes={routes} mapId="hall" stepId="go" />
      </PhysicalMapPopup>,
    );
    const popup = render(true);
    expect(popup).toMatch(/<section[^>]*role="dialog"[^>]*class="[^"]*\babsolute\b/);
    expect(popup).toContain('MAP_MAIN · RC-001');
    expect(popup).toContain('aria-label="Phóng to popup"');
    expect(popup).toContain('aria-label="Đổi workflow"');
    expect(popup).not.toContain('pm-device-icon');
    expect(popup).not.toMatch(/<h[234][^>]*>[^<]*<svg/);
    const hidden = render(false);
    expect(hidden).toMatch(/^<section[^>]*hidden=""/);
    expect(hidden).toContain('Tuần tra');
  });

  it('keeps floating panels off the map while editing a workflow', () => {
    const open = showMapPanel(['SYSTEM', 'MAP_ITEMS'], 'ROUTES');
    expect(open).toEqual(['ROUTES']);
    expect(showMapPanel(open, 'SYSTEM')).toEqual(['SYSTEM']);
    expect(showMapPanel(['SYSTEM'], 'MAP_ITEMS')).toEqual(['SYSTEM', 'MAP_ITEMS']);
    expect(showMapPanel(['SYSTEM', 'MAP_ITEMS'], 'SYSTEM')).toEqual(['SYSTEM', 'MAP_ITEMS']);
  });

  it('shows search and device filters without exposing step details in the library', () => {
    const screen = { id: 'hello', name: 'Chào khách', steps: [], execution_config: { execution_mode: 'SCREEN' } };
    const html = renderToStaticMarkup(<PhysicalWorkflowPicker vi workflows={[workflow, screen]} />);
    expect(html).toContain('aria-label="Tìm workflow"');
    expect(html).toContain('aria-label="Loại workflow"');
    for (const label of ['Tất cả', 'Xe thật', 'Màn hình', 'Tuần tra', 'Chào khách']) expect(html).toContain(label);
    expect(html).not.toContain('Trở về');
  });

  it('opens route assignment first, skips it for screen workflows and shows only monitoring during a run', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'VI' });
    try {
      const render = (wf, robot) => renderToStaticMarkup(<LanguageProvider>
        <PhysicalMapRoutePlanner mapId="hall" endpoints={[]} initialWorkflows={[wf]}
          binding={{ workflowId: wf.id, stepId: 'go' }} currentRunStatus={{ data: { robot } }} />
      </LanguageProvider>);
      const edit = render(workflow);
      expect(edit).toContain('Gán tuyến');
      expect(edit).toContain('Chạy &amp; lịch');
      expect(edit).toContain('Theo dõi');
      expect(edit).toContain('<section class="pm-route-editor">');
      expect(edit).toContain('<div hidden=""><section class="pm-run-controls');
      const screen = render({ id: 'hello', name: 'Chào khách', execution_config: { execution_mode: 'SCREEN' }, steps: [] });
      expect(screen).not.toContain('pm-route-editor');
      expect(screen).toContain('Chạy ngay');
      const running = render(workflow, { workflow_id: workflow.id, run_id: 'test' });
      expect(running).toContain('Chi tiết lượt chạy');
      expect(running).not.toContain('Đổi workflow');
      expect(running).not.toContain('pm-route-editor');
      expect(running).not.toContain('pm-run-controls');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('only marks routes on the displayed map as assigned', () => {
    const html = renderToStaticMarkup(<PhysicalWorkflowPicker vi selected={workflow} workflows={[workflow]}
      mapId="hall" routes={routes} stepId="go" />);
    expect(html).toContain('1/2 đã gán');
    expect(html).toContain('Chưa gán');
    expect(html).toContain('aria-pressed="true"');
  });

  it('keeps the workflow picker and shows standalone Pi controls only for the onboard profile', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'VI' });
    try {
      const route = { id: 'demo', name: 'Lobby', execution_config: { route: {
        map_id: 'hall', points: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 1, y: 1 }],
      } } };
      const render = (onPiRoute, piEndpointOnly = false) => renderToStaticMarkup(<LanguageProvider>
        <PhysicalMapRoutePlanner mapId="hall" endpoints={[]} initialWorkflows={[workflow, route]}
          draft={route} piEndpointOnly={piEndpointOnly} onPiRoute={onPiRoute} onPiStop={() => {}} />
      </LanguageProvider>);
      const onboard = render(() => {});
      expect(onboard).toContain('Tìm workflow');
      expect(onboard).toContain('Chạy tuyến trên Pi');
      expect(onboard).toContain('Dừng xe');
      expect(render(undefined)).not.toContain('Chạy tuyến trên Pi');
      const endpointOnly = render(undefined, true);
      expect(endpointOnly).toContain('Pi chỉ nhận điểm đến');
      expect(endpointOnly).not.toContain('Chạy tuyến trên Pi');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('prevents starting a physical workflow with a missing route', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'VI' });
    try {
      const html = renderToStaticMarkup(<LanguageProvider>
        <PhysicalMapWorkflowRunControls workflow={workflow} awaitingRoutes />
      </LanguageProvider>);
      expect(html).toContain('Bắt đầu workflow');
      expect(html).toContain('disabled=""');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('distinguishes a live estimate from a verified pose and hides stale or unrelated positions', () => {
    const state = { connected: true, runtime: { mode: 'NAVIGATION', activeMap: 'hall' },
      mapId: 'hall', localized: true, poseAt: 1000, now: 1100 };
    expect(robotMapStatus(state)).toBe('located');
    expect(robotMapStatus({ ...state, localized: false })).toBe('estimate');
    expect(robotMapStatus({ ...state, mapId: 'lobby' })).toBe('otherMap');
    expect(robotMapStatus({ ...state, poseAt: 0 })).toBe('waiting');
    expect(robotMapStatus({ ...state, now: 3001 })).toBe('waiting');
    expect(robotMapStatus({ ...state, connected: false })).toBe('offline');
  });

  it('focuses on the robot without zooming out or reusing old pan offsets', () => {
    const geometry = { widthMeters: 4, heightMeters: 4 };
    const project = (x, y, w, h, config) => {
      const { offsetX, offsetY, scale } = mapFrame(w, h, config);
      return { x: offsetX + x * scale, y: offsetY + y * scale };
    };
    const view = focusRobotView({ x: 1.5, y: 2 }, 448, 448, geometry, 3, project);
    expect(view.zoom).toBe(3);
    expect(project(1.5, 2, 448, 448, { ...geometry, view })).toEqual({ x: 224, y: 224 });
  });

  it('shows battery simulation only when the selected workflow has a low-battery branch', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'VI' });
    try {
      const renderSim = (wf) => renderToStaticMarkup(<LanguageProvider>
        <PhysicalMapBatterySimulator workflow={wf} />
      </LanguageProvider>);
      expect(renderSim(null)).toBe('');
      expect(renderSim(workflow)).toBe('');
      const withBattery = {
        ...workflow,
        execution_config: {
          ...workflow.execution_config,
          event_branches: [{ event: 'LOW_BATTERY', threshold_percent: 25, next_step_id: 'return' }],
        },
      };
      const html = renderSim(withBattery);
      expect(html).toContain('Giả lập pin');
      expect(html).toContain('25%');

      const plannerHtml = (selectedId, wf) => renderToStaticMarkup(<LanguageProvider>
        <PhysicalMapRoutePlanner mapId="hall" endpoints={[]} initialWorkflows={[wf]}
          binding={{ workflowId: selectedId, stepId: 'go' }} />
      </LanguageProvider>);
      expect(plannerHtml('', workflow)).not.toContain('Giả lập pin');
      expect(plannerHtml(workflow.id, workflow)).not.toContain('Giả lập pin');
      expect(plannerHtml(withBattery.id, withBattery)).toContain('Giả lập pin');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('groups save and draw actions before the waypoint list', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'VI' });
    try {
      const draft = {
        id: 'route-1',
        name: 'Tuyến kiểm tra',
        trigger_type: 'MANUAL',
        execution_config: {
          route: {
            map_id: 'hall',
            points: [
              { id: 'a', name: 'A', x: 0, y: 0 },
              { id: 'b', name: 'B', x: 1, y: 0 },
            ],
          },
        },
      };
      const html = renderToStaticMarkup(<LanguageProvider>
        <PhysicalMapRoutePlanner mapId="hall" endpoints={[]} initialWorkflows={[workflow]}
          binding={{ workflowId: workflow.id, stepId: 'go' }} draft={draft} />
      </LanguageProvider>);
      const drawIdx = html.indexOf('Vẽ và chỉnh tuyến trên map');
      const saveIdx = html.indexOf('Lưu tuyến &amp; gán vào bước');
      const listIdx = html.indexOf('pm-waypoints');
      expect(drawIdx).toBeGreaterThan(-1);
      expect(saveIdx).toBeGreaterThan(drawIdx);
      expect(listIdx).toBeGreaterThan(saveIdx);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('splits run workflow into immediate and schedule tabs, preserving existing schedules and clear action', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'VI' });
    try {
      const scheduled = {
        ...workflow,
        trigger_type: 'SCHEDULE',
        execution_config: {
          execution_mode: 'ROBOT',
          schedules: [{ time: '08:30', end_time: '09:00', days: [0, 2], timezone: 'Asia/Ho_Chi_Minh', enabled: true }],
        },
      };
      const immediateHtml = renderToStaticMarkup(<LanguageProvider>
        <PhysicalMapWorkflowRunControls workflow={scheduled} onSaveSchedule={() => {}} onClearSchedule={() => {}} />
      </LanguageProvider>);
      expect(immediateHtml).toContain('Chạy ngay lập tức');
      expect(immediateHtml).toContain('Lên lịch chạy');
      expect(immediateHtml).toContain('>1</span>');
      expect(immediateHtml).toContain('Bắt đầu workflow');

      const scheduleHtml = renderToStaticMarkup(<LanguageProvider>
        <PhysicalMapWorkflowRunControls workflow={scheduled} initialTab="schedule"
          onSaveSchedule={() => {}} onClearSchedule={() => {}} />
      </LanguageProvider>);
      expect(scheduleHtml).toContain('Đang đặt lịch chạy tự động (1 lịch bật)');
      expect(scheduleHtml).toContain('value="08:30"');
      expect(scheduleHtml).toContain('value="09:00"');
      expect(scheduleHtml).toContain('Lưu lịch chạy');
      expect(scheduleHtml).toContain('Không đặt lịch nữa');

      const manualHtml = renderToStaticMarkup(<LanguageProvider>
        <PhysicalMapWorkflowRunControls workflow={{ ...workflow, trigger_type: 'MANUAL', execution_config: { execution_mode: 'ROBOT', schedules: [] } }}
          initialTab="schedule" onSaveSchedule={() => {}} onClearSchedule={() => {}} />
      </LanguageProvider>);
      expect(manualHtml).toContain('Chưa đặt lịch chạy tự động');
      expect(manualHtml).toContain('Lưu lịch chạy');
      expect(manualHtml).not.toContain('Không đặt lịch nữa');

      expect(scheduleListError([])).toContain('Thêm ít nhất một lịch đang bật');
      expect(scheduleListError([
        { time: '08:30', days: [0], timezone: 'Asia/Ho_Chi_Minh', enabled: true },
        { time: '08:30', days: [0, 1], timezone: 'Asia/Ho_Chi_Minh', enabled: true },
      ])).toContain('không được trùng');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('renders HardwareFaultBadge inline below toolbar when hideBadge suppresses the floating top-3 pill', () => {
    const faults = [{ id: 'ros2', name: 'ROS 2', severity: 'critical', detail: 'Offline' }];
    expect(renderToStaticMarkup(<HardwareFaultAlertModal faults={faults} isOpen={false} hideBadge />)).toBe('');
    const badgeHtml = renderToStaticMarkup(<HardwareFaultBadge faults={faults} className="pointer-events-auto" />);
    expect(badgeHtml).toContain('Cảnh báo: 1 thiết bị đang lỗi');
    expect(badgeHtml).toContain('pointer-events-auto');
    expect(badgeHtml).not.toContain('top-3');
    const ackKeys = buildFaultKeys(faults);
    expect(shouldOpenFaultPopup(faults, ackKeys)).toBe(false);
    expect(shouldOpenFaultPopup([...faults, { id: 'lidar', name: 'LiDAR', severity: 'critical', detail: 'Offline' }], ackKeys)).toBe(true);
  });
});
