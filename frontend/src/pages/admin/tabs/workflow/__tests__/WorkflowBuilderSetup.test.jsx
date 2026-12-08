import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../../../../context/LanguageContext';
import { WorkflowBuilderModal } from '../WorkflowBuilderModal';
import { WorkflowCurrentStatus } from '../WorkflowCurrentStatus';
import { WorkflowMetaPanel } from '../WorkflowMetaPanel';
import { WorkflowTriggerPanel } from '../WorkflowTriggerPanel';
import { ADDABLE_OTTO_STEP_TYPES, OTTO_STEP_TYPES } from '../workflowConstants';
import { ReactFlowProvider } from '@xyflow/react';
import { NODE_TYPES } from '../canvas/WorkflowCanvasNodes';
import { currentConversationActivity, liveStepsForWorkflow } from '../../../../../utils/workflowLiveStatus';
import { PhoneCameraWorkflowTest, supportsPhoneCameraWorkflow } from '../../../../../components/robot/PhoneCameraWorkflowTest';

function renderBuilder(workflow) {
  return renderToStaticMarkup(
    <LanguageProvider>
      <WorkflowBuilderModal isOpen workflow={workflow} />
    </LanguageProvider>
  );
}

describe('Workflow builder selected-step layout', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: (key) => key === 'aurora_language' ? 'VI' : null });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('removes Wayfinding from Show settings and prompts saved Wayfinding steps to pick another screen', () => {
    const renderShow = (params) => renderBuilder({
      id: 'screen', name: 'Màn hình', steps: [{ step_id: 'show', type: 'SHOW', title: 'Màn hình', params }],
    });
    const normal = renderShow({ screen_mode: 'ACTIVE_ADS' });
    const legacy = renderShow({ screen_type: 'MAP', destination_key: 'infinity_pool', media_url: '/old.mp4' });
    expect(normal).toContain('value="ACTIVE_ADS" selected');
    for (const html of [normal, legacy]) {
      expect(html).not.toContain('value="MAP_WAYFINDING"');
      expect(html).not.toContain('value="infinity_pool"');
    }
    expect(legacy).toContain('Chọn một màn hình khác');
    expect(legacy).not.toContain('URL Media:');
  });

  it('offers a diagram only for a running or stopping workflow', () => {
    const renderStatus = (robot) => renderToStaticMarkup(
      <LanguageProvider>
        <WorkflowCurrentStatus current={{ data: { robot } }} onViewWorkflow={() => {}} />
      </LanguageProvider>,
    );
    const idle = renderStatus(null);
    expect(idle).toContain('Chưa có workflow đang chạy');
    expect(idle).not.toContain('Xem workflow đang chạy');
    expect(renderStatus({ workflow_id: 'patrol', status: 'PENDING' })).not.toContain('Xem workflow đang chạy');

    const running = renderStatus({ workflow_id: 'patrol', workflow_name: 'Patrol', status: 'RUNNING', step_title: 'Đi tuyến' });
    expect(running).toContain('Xem workflow đang chạy');
    expect(running).toContain('Đi tuyến');
    expect(running).toContain('Dừng workflow');
  });

  it('renders the diagram and hides editor actions while the workflow is running', () => {
    const workflow = { id: 'patrol', name: 'Patrol', steps: [{ step_id: 'walk', type: 'MOVE', title: 'Walk', params: {} }] };
    const currentWorkflows = { data: { robot: { workflow_id: 'patrol', status: 'RUNNING', step_id: 'walk', step_title: 'Walk' } } };
    const html = renderToStaticMarkup(
      <LanguageProvider><WorkflowBuilderModal isOpen workflow={workflow} currentWorkflows={currentWorkflows} /></LanguageProvider>,
    );
    expect(html).toContain('aria-label="Sơ đồ workflow Patrol"');
    expect(html).toContain('class="react-flow');
    expect(html).toContain('Dừng workflow');
    expect(html).not.toContain('Lưu workflow');
    expect(html).not.toContain('aria-label="Cấu hình Trigger" type="button"');
  });

  it('annotates the live conversation on its saved node even when the lane has a different step index', () => {
    const live = liveStepsForWorkflow({
      kiosk: { workflow_id: 'patrol', step_id: 'talk', step_index: 0, status: 'RUNNING', conversation_activity: 'GUIDING' },
      robot: { workflow_id: 'patrol', step_id: 'route', status: 'RUNNING' },
      phone_test: { workflow_id: 'other', step_id: 'talk', status: 'RUNNING', conversation_activity: 'REQUEST_SENT' },
    }, 'patrol');
    const markup = (step) => renderToStaticMarkup(
      <LanguageProvider><ReactFlowProvider>
        <NODE_TYPES.step data={{ step, index: 3, outputs: [], live: live[step.step_id] }} selected={false} />
      </ReactFlowProvider></LanguageProvider>,
    );

    expect(NODE_TYPES.escort).toBeUndefined();
    expect(markup({ step_id: 'talk', type: 'COMMUNICATE', title: 'Nói chuyện' })).toContain('Đang dẫn đường');
    expect(markup({ step_id: 'talk', type: 'COMMUNICATE', title: 'Nói chuyện' })).not.toContain('Điện thoại thử');
    expect(markup({ step_id: 'route', type: 'FOLLOW_ROUTE', title: 'Đi tuyến' })).toContain('Đang chạy');
    expect(markup({ step_id: 'another-talk', type: 'COMMUNICATE', title: 'Nói chuyện' })).not.toContain('Đang mời khách đánh giá');
  });

  it('reports actual conversation state, including request progress and open feedback', () => {
    expect(currentConversationActivity({ thinking: true })).toBe('THINKING');
    expect(currentConversationActivity({ turn: 'RECOMMENDING', speaking: true })).toBe('RECOMMENDING');
    expect(currentConversationActivity({ thinking: true, turn: 'REQUESTING' })).toBe('REQUESTING');
    expect(currentConversationActivity({ speaking: true, turn: 'REQUEST_SENT' })).toBe('REQUEST_SENT');
    expect(currentConversationActivity({ feedback: true, closing: true, turn: 'REQUEST_SENT' })).toBe('FEEDBACK');
    expect(currentConversationActivity({ closing: true })).toBe('FAREWELL');
    expect(currentConversationActivity({ turn: 'RECOMMENDING' })).toBe('LISTENING');
  });

  it('offers conversation while retaining definitions for saved interaction steps', () => {
    const addable = ADDABLE_OTTO_STEP_TYPES.map(({ type }) => type);
    const known = OTTO_STEP_TYPES.map(({ type }) => type);

    expect(addable).toContain('COMMUNICATE');
    expect(addable).toContain('FEEDBACK');
    expect(addable).toContain('SPEAK');
    for (const type of ['CREATE_REQUEST', 'CHOICE', 'LISTEN']) {
      expect(addable).not.toContain(type);
      expect(known).toContain(type);
    }
  });

  it('mounts only the initially selected step editor', () => {
    const workflow = { id: 'wf', name: 'Patrol', steps: [
      { step_id: 'route', type: 'FOLLOW_ROUTE', title: 'Go around', params: {} },
      { step_id: 'speech', type: 'SPEAK', title: 'Announcement', params: { speech_text: 'SECOND_STEP_TEXT' } },
    ] };
    const html = renderBuilder(workflow);
    expect(html).toContain('Sơ đồ');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('Cấu hình bước 1');
    expect(html).toContain('Khu vực robot làm việc → Thư viện workflow');
    expect(html).not.toContain('aria-label="Tuyến đường của bước"');
    expect(html).not.toContain('aria-label="Số vòng của bước đi theo tuyến"');
    expect(html).not.toContain('value="SECOND_STEP_TEXT"');
    expect(html).toContain('Cần hoàn thiện');
    expect(html).toContain('Lưu workflow, rồi gán tuyến trong Khu vực robot làm việc trước khi chạy.');
  });
  it('renders the empty state without accessing a missing step', () => {
    const html = renderBuilder({ id: 'new', name: 'New', steps: [] });
    expect(html).toContain('Chọn một bước trên sơ đồ hoặc thêm bước mới.');
    expect(html).not.toContain('Cấu hình bước 1');
  });
  it('defaults recommendations to guest-profile suggestions and supports a manual highlight', () => {
    const render = (params) => renderBuilder({
      id: 'recommend', name: 'Dịch vụ', steps: [{ step_id: 'rec', title: 'Dịch vụ', type: 'RECOMMEND', params }],
    });
    const automatic = render({ highlight_item: 'Trà chiều' });
    expect(automatic).toContain('type="checkbox" checked=""');
    expect(automatic).toContain('Tự gợi ý theo nhóm tuổi và giới tính');
    expect(automatic).toContain('Gợi ý dự phòng');
    expect(render({ ai_suggestion: false, highlight_item: 'Trà chiều' })).toContain('Món/dịch vụ');
  });
  it('shows the nearest-charger note instead of the waypoint form', () => {
    const workflow = { id: 'wf', name: 'P', execution_config: { execution_mode: 'ROBOT' }, steps: [
      { step_id: 'go', type: 'MOVE', title: 'Về trạm sạc gần nhất', params: { target_type: 'CHARGER', target_value: 'NEAREST_CHARGER' } }] };
    const html = renderBuilder(workflow);
    expect(html).toContain('Trạm sạc gần nhất được chọn lúc chạy');
    expect(html).not.toContain('value="CURRENT"');
  });
  it('offers a guest wait on kiosk ads and treats the legacy detection trigger as manual', () => {
    const workflow = { id: 'promo', name: 'Quảng cáo', trigger_type: 'AUTO_DETECT', steps: [
      { step_id: 'ad', type: 'SHOW', title: 'Quảng cáo', params: { screen_mode: 'ACTIVE_ADS', wait_for_guest: true } },
      { step_id: 'talk', type: 'COMMUNICATE', title: 'Giao tiếp', params: {} },
    ] };
    const html = renderBuilder(workflow);
    expect(html).toContain('Phát hoài đến khi camera thấy khách');
    expect(html).not.toContain('<span>thời lượng</span>');
    const triggerSelect = renderToStaticMarkup(<LanguageProvider><WorkflowTriggerPanel workflow={workflow} /></LanguageProvider>);
    expect(triggerSelect).toContain('value="MANUAL" selected');
    expect(triggerSelect).toContain('value="SCHEDULE"');
    expect(triggerSelect).not.toContain('AUTO_DETECT');
    expect(triggerSelect).not.toContain('Thêm lịch');
  });

  it('puts existing schedules on the Trigger instead of workflow information', () => {
    const workflow = { name: 'Quảng cáo', is_active: true, trigger_type: 'SCHEDULE', execution_config: {
      schedules: [{ time: '14:30', days: [0], timezone: 'Asia/Ho_Chi_Minh', enabled: true }],
    } };
    const trigger = renderToStaticMarkup(<LanguageProvider><WorkflowTriggerPanel workflow={workflow} /></LanguageProvider>);
    const metadata = renderToStaticMarkup(<LanguageProvider><WorkflowMetaPanel workflow={workflow} /></LanguageProvider>);
    expect(trigger).toContain('value="SCHEDULE" selected');
    expect(trigger).toContain('value="14:30"');
    expect(trigger).toContain('Thêm lịch');
    expect(metadata).not.toContain('Cách khởi chạy');
    expect(metadata).not.toContain('Kích hoạt bởi');
  });

  it('renders workflow status, metadata, trigger, and builder copy in English when admin language is EN', () => {
    vi.stubGlobal('localStorage', { getItem: (key) => key === 'aurora_language' ? 'EN' : null });
    const workflow = { id: 'wf-en', name: 'Lobby Patrol', is_active: true, trigger_type: 'SCHEDULE', execution_config: {
      execution_mode: 'ROBOT',
      schedules: [{ time: '09:30', days: [0], timezone: 'Asia/Ho_Chi_Minh', enabled: true }],
    }, steps: [{ step_id: 'route', type: 'FOLLOW_ROUTE', title: 'Patrol', params: {} }] };

    const statusHtml = renderToStaticMarkup(
      <LanguageProvider>
        <WorkflowCurrentStatus current={{ data: { robot: { workflow_id: 'wf-en', workflow_name: 'Lobby Patrol', status: 'RUNNING', step_title: 'Patrol' } } }} onViewWorkflow={() => {}} />
      </LanguageProvider>,
    );
    expect(statusHtml).toContain('Current workflow');
    expect(statusHtml).toContain('View running workflow');
    expect(statusHtml).toContain('Stop workflow');

    const metaHtml = renderToStaticMarkup(<LanguageProvider><WorkflowMetaPanel workflow={workflow} onWorkflowMetaChange={() => {}} /></LanguageProvider>);
    expect(metaHtml).toContain('Workflow Name:');
    expect(metaHtml).toContain('Enable workflow (Active)');

    const triggerHtml = renderToStaticMarkup(<LanguageProvider><WorkflowTriggerPanel workflow={workflow} onWorkflowMetaChange={() => {}} /></LanguageProvider>);
    expect(triggerHtml).toContain('Start method');
    expect(triggerHtml).toContain('Add schedule');
    expect(triggerHtml).toContain('Run time');

    const builderHtml = renderBuilder(workflow);
    expect(builderHtml).toContain('Quick setup');
    expect(builderHtml).toContain('Play ads while moving');
    expect(builderHtml).toContain('Physical Map → Workflow Library');
  });
});

it('requires an enabled kiosk workflow with the saved ad-to-conversation link in the phone test', () => {
  const ad = { step_id: 'ad', type: 'SHOW', params: { screen_mode: 'ACTIVE_ADS', wait_for_guest: true, next_step_id: 'talk' } };
  const talk = { step_id: 'talk', type: 'COMMUNICATE', params: { next_step_id: 'ad' } };
  const workflow = { is_active: true, execution_config: { execution_mode: 'SCREEN' }, steps: [ad, talk] };
  expect(supportsPhoneCameraWorkflow(workflow)).toBe(true);
  expect(supportsPhoneCameraWorkflow({ ...workflow, is_active: false })).toBe(false);
  expect(supportsPhoneCameraWorkflow({ ...workflow, execution_config: { execution_mode: 'ROBOT' } })).toBe(false);
  ad.params.next_step_id = 'END';
  expect(supportsPhoneCameraWorkflow(workflow)).toBe(false);
});

it('offers an explicit start before opening the phone camera', () => {
  const html = renderToStaticMarkup(<PhoneCameraWorkflowTest workflowId="wf-quang-cao-tiep-khach" active={false} canStart />);
  expect(html).toContain('Thử bằng camera trước');
  expect(html).toContain('Đang tải workflow đã lưu');
  expect(html).not.toContain('Dừng thử');
  expect(html).toMatch(/<video[^>]*hidden/);
});
