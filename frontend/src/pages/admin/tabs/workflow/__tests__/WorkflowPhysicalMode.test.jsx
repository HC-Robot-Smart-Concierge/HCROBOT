import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../../../../context/LanguageContext';
import { WorkflowScheduleSettings } from '../WorkflowExecutionSettings';
import { PhysicalWorkflowPicker } from '../../PhysicalWorkflowPicker';
import { PhysicalMapWorkflowRunControls } from '../../PhysicalMapWorkflowRunControls';
import { PhysicalWorkflowActivity, workflowPause } from '../../PhysicalWorkflowActivity';
import { currentWorkflowRunLog } from '../../../../../utils/workflowRunLog';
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

  it('only marks routes on the displayed map as assigned', () => {
    const html = renderToStaticMarkup(<PhysicalWorkflowPicker vi selected={workflow} workflows={[workflow]}
      mapId="hall" routes={routes} stepId="go" />);
    expect(html).toContain('1/2 đã gán');
    expect(html).toContain('Chưa gán');
    expect(html).toContain('aria-pressed="true"');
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
});
