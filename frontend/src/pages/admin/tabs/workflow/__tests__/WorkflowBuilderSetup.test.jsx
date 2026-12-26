import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../../../../context/LanguageContext';
import { WorkflowBuilderModal } from '../WorkflowBuilderModal';
import { WorkflowDiagramPanel } from '../WorkflowDiagramPanel';
import { WorkflowCurrentStatus } from '../WorkflowCurrentStatus';
import { WorkflowMetaPanel } from '../WorkflowMetaPanel';
import { WorkflowTriggerPanel } from '../WorkflowTriggerPanel';
import { playWithSoundUnlock } from '../../../../../hooks/useSpeechSynthesis';
import { ADDABLE_OTTO_STEP_TYPES, OTTO_STEP_TYPES } from '../workflowConstants';
import { ReactFlowProvider } from '@xyflow/react';
import { NODE_TYPES } from '../canvas/WorkflowCanvasNodes';
import { currentConversationActivity, liveStepsForWorkflow } from '../../../../../utils/workflowLiveStatus';
import { findDueScreenWorkflow, robotScheduleConflicts, robotScheduleCoverage } from '../../../../../utils/workflowExecution';
import { START, canConnectConversationOutput, conversationReturnTargets, workflowToGraph } from '../../../../../utils/workflowGraph';
import { LINK_UNWIRED, linkFields, setLink } from '../../../../../utils/workflowLinks';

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

  it('previews Vietnamese guest lines and the active playlist banner with the kiosk voice', () => {
    const workflow = { id: 'guest', execution_config: { execution_mode: 'ROBOT' }, steps: [
      { step_id: 'ad', type: 'SHOW', params: { screen_mode: 'ACTIVE_ADS', display_banner: 'Xin chào' } },
      { step_id: 'greet', type: 'GREET', params: { greeting_text: 'Chào quý khách' } },
      { step_id: 'talk', type: 'COMMUNICATE', params: { initial_prompt: 'Em có thể giúp gì ạ?' } },
    ] };
    for (const step of workflow.steps) {
      const html = renderToStaticMarkup(<LanguageProvider>
        <WorkflowDiagramPanel workflow={workflow} selectedId={step.step_id} onSelect={() => {}} />
      </LanguageProvider>);
      expect(html).toContain('Nghe thử');
      expect(html).toContain('VieNeuTTS · Trúc Ly');
      if (step.type === 'SHOW') expect(html).toContain('Lời thuyết minh');
    }
  });

  it('uses the selected English VieNeu voice for the workflow preview', () => {
    vi.stubGlobal('localStorage', { getItem: key => key === 'rora_en_voice' ? 'Hải Đăng' : null });
    const step = { step_id: 'greet', type: 'GREET', params: { language: 'en-US', greeting_text: 'Hello' } };
    const workflow = { id: 'guest', execution_config: { execution_mode: 'ROBOT' }, steps: [step] };
    const html = renderToStaticMarkup(<LanguageProvider>
      <WorkflowDiagramPanel workflow={workflow} selectedId={step.step_id} onSelect={() => {}} />
    </LanguageProvider>);
    expect(html).toContain('VieNeuTTS · Hải Đăng');
  });

  it('points to the matching robot when its guest screen is missing', () => {
    const robot = { robot_id: 'RC-001', workflow_id: 'guest', run_id: 'run', status: 'RUNNING', has_guest_lane: true };
    const render = kiosk => renderToStaticMarkup(<LanguageProvider>
      <WorkflowCurrentStatus compact current={{ data: { robot, kiosk } }} />
    </LanguageProvider>);
    expect(render(null)).toContain('/robot?robot_id=RC-001');
    expect(render({ ...robot, run_id: 'older' })).toContain('tài khoản robot');
    expect(render(robot)).not.toContain('tài khoản robot');
  });

  it.each([true, false])('keeps the blocked line until a tap or cancellation (cancel=%s)', async cancel => {
    const controller = new AbortController();
    const play = vi.fn().mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError')).mockResolvedValue(undefined);
    const blocked = vi.fn();
    const done = playWithSoundUnlock(play, controller.signal, blocked);
    await vi.waitFor(() => expect(blocked).toHaveBeenCalledOnce());
    const button = blocked.mock.calls[0][0];
    if (cancel) controller.abort();
    button.resume();
    button.resume();
    if (cancel) await expect(done).rejects.toMatchObject({ name: 'AbortError' });
    else await expect(done).resolves.toBeUndefined();
    expect(play).toHaveBeenCalledTimes(cancel ? 1 : 2);
    expect(blocked).toHaveBeenLastCalledWith(null);
  });

  it('explains the selected conversation node outputs and shows the configured rating step', () => {
    const workflow = {
      id: 'conversation',
      execution_config: {
        execution_mode: 'ROBOT',
        parallel: { enabled: true, screen_step_id: 'ad', guest_step_id: 'greet' },
      },
      steps: [
        { step_id: 'route', type: 'FOLLOW_ROUTE', params: { next_step_id: 'END' } },
        { step_id: 'ad', type: 'SHOW', params: { screen_mode: 'ACTIVE_ADS', next_step_id: 'END' } },
        { step_id: 'talk', type: 'COMMUNICATE', params: { next_step_id: 'rating' } },
        { step_id: 'rating', type: 'SHOW', params: { screen_mode: 'UI_RATING', next_step_id: 'farewell' } },
        { step_id: 'greet', type: 'GREET', params: { next_step_id: 'talk' } },
        { step_id: 'farewell', type: 'SPEAK', params: { next_step_id: 'ad' } },
      ],
    };
    const render = (diagram) => renderToStaticMarkup(
      <LanguageProvider><WorkflowDiagramPanel workflow={diagram} selectedId="talk" onSelect={() => {}} /></LanguageProvider>,
    );
    const html = render(workflow);
    expect(html).toContain('Hệ thống định sẵn điều kiện kích hoạt.');
    expect(html).toContain('Bước đích · Mời đánh giá');
    expect(html).toContain('value="rating" selected');
    expect(html).toContain('Bước đích · Quay lại');
    expect(html).toContain('Bước đích · Dẫn đường');
    const [route, ad, talk, rating, greet, farewell] = workflow.steps;
    const [feedback, returnOutput] = linkFields(workflow, 'talk');
    expect(feedback.options.map(({ value }) => value)).toEqual([LINK_UNWIRED, 'rating']);
    expect(returnOutput.options.map(({ value }) => value)).toEqual(['ad', 'greet', '']);
    expect(canConnectConversationOutput(talk, 'ok', rating)).toBe(true);
    expect(canConnectConversationOutput(talk, 'ok', ad)).toBe(false);
    expect(canConnectConversationOutput(talk, 'ok', undefined)).toBe(false);
    const returnTargets = conversationReturnTargets(workflow, 'talk');
    expect(canConnectConversationOutput(talk, 'skip-feedback', rating, returnTargets)).toBe(false);
    expect(canConnectConversationOutput(talk, 'skip-feedback', route, returnTargets)).toBe(false);
    expect(canConnectConversationOutput(talk, 'skip-feedback', farewell, returnTargets)).toBe(false);
    expect(canConnectConversationOutput(talk, 'skip-feedback', undefined, returnTargets)).toBe(false);
    expect(canConnectConversationOutput(talk, 'skip-feedback', greet, returnTargets)).toBe(true);
    expect(linkFields(setLink(workflow, 'talk', 'skip-feedback', 'farewell'), 'talk')[1].value).toBe('');
    expect(linkFields(setLink(workflow, 'talk', 'skip-feedback', 'greet'), 'talk')[1].value).toBe('greet');
    const withoutAds = { ...workflow, execution_config: { execution_mode: 'SCREEN' }, steps: [greet, talk, rating] };
    expect(linkFields(withoutAds, 'talk')[1].options.map(({ value }) => value)).toEqual(['greet', '']);
    const savedAutoReturn = setLink(workflow, 'talk', 'skip-feedback', 'END');
    expect(linkFields(savedAutoReturn, 'talk')[1].options).toContainEqual({
      value: 'END', label: 'Thiết lập cũ (đã lưu)', disabled: true,
    });
    expect(workflowToGraph(workflow).edges).toContainEqual(expect.objectContaining({
      source: 'talk', sourceHandle: 'ok', target: 'rating', label: 'Mời đánh giá',
    }));
    const unwired = setLink(workflow, 'talk', 'next', LINK_UNWIRED);
    expect(render(unwired)).toContain('value="__unwired" selected="">Chưa nối');
    expect(workflowToGraph(unwired).edges.some((edge) => edge.source === 'talk')).toBe(false);

    const legacy = setLink(workflow, 'talk', 'next', 'ad');
    expect(linkFields(legacy, 'talk')[0]).toMatchObject({
      label: 'Tiếp tục', value: 'ad',
      options: [expect.objectContaining({ value: LINK_UNWIRED }), expect.objectContaining({ value: 'rating' }),
        expect.objectContaining({ value: 'ad', label: expect.stringContaining('(đã lưu)') })],
    });
  });

  it('reserves other active robot schedules across time zones and the end of the week', () => {
    const monday = { time: '07:00', end_time: '08:00', days: [0], timezone: 'Asia/Ho_Chi_Minh', enabled: true };
    const overnight = { time: '23:30', end_time: '00:30', days: [6], timezone: 'UTC', enabled: true };
    const scheduled = (id, schedules, mode = 'ROBOT', active = true) => ({
      id, is_active: active, trigger_type: 'SCHEDULE', execution_config: { execution_mode: mode, schedules },
    });
    const workflows = [
      scheduled('morning', [monday]),
      scheduled('screen', [{ ...monday, time: '08:00', end_time: '10:00' }], 'SCREEN'),
      scheduled('paused', [{ ...monday, time: '08:00', end_time: '10:00' }], 'ROBOT', false),
      scheduled('current', [{ ...monday, time: '08:00', end_time: '10:00' }]),
    ];
    const coverage = robotScheduleCoverage(workflows, 'current', 'RC-001');
    expect(robotScheduleConflicts({ ...monday, time: '07:59', end_time: null }, coverage)).toBe(true);
    expect(robotScheduleConflicts({ ...monday, time: '08:00', end_time: '09:00' }, coverage)).toBe(false);
    expect(robotScheduleConflicts({ ...monday, time: '06:30', end_time: '07:00' }, coverage)).toBe(false);
    expect(robotScheduleConflicts({ ...monday, time: '06:30', end_time: '07:01' }, coverage)).toBe(true);
    expect(robotScheduleConflicts(overnight, coverage)).toBe(true);
    const overnightCoverage = robotScheduleCoverage([scheduled('night', [overnight])], 'current', 'RC-001');
    expect(robotScheduleConflicts({ ...monday, time: '07:29', end_time: null }, overnightCoverage)).toBe(true);
    expect(robotScheduleConflicts({ ...monday, time: '07:30', end_time: null }, overnightCoverage)).toBe(false);
  });

  it('disables the save button for an active robot schedule that overlaps another workflow', () => {
    const scheduled = (id, time, end_time, is_active = true) => ({
      id, name: id, is_active, trigger_type: 'SCHEDULE', steps: [],
      execution_config: {
        execution_mode: 'ROBOT',
        schedules: [{ time, end_time, days: [0], timezone: 'Asia/Ho_Chi_Minh', enabled: true }],
      },
    });
    const morning = scheduled('morning', '07:00', '08:00');
    const render = (workflow) => renderToStaticMarkup(
      <LanguageProvider><WorkflowBuilderModal isOpen workflow={workflow} workflows={[morning]} /></LanguageProvider>,
    );
    const conflict = render(scheduled('next', '07:30', '09:00'));
    expect(conflict).toContain('Khung giờ trùng với workflow khác của xe');
    expect(conflict).toMatch(/<button[^>]* disabled=""[^>]*>Lưu kịch bản<\/button>/);
    expect(render(scheduled('next', '08:00', '09:00'))).not.toContain('Khung giờ trùng');
    expect(render(scheduled('draft', '07:30', '09:00', false))).not.toContain('Khung giờ trùng');
  });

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

  it('offers read-only node settings while the workflow is running', () => {
    const workflow = { id: 'patrol', name: 'Patrol', steps: [{ step_id: 'walk', type: 'MOVE', title: 'Walk', params: {} }] };
    const currentWorkflows = { data: { robot: { workflow_id: 'patrol', status: 'RUNNING', step_id: 'walk', step_title: 'Walk' } } };
    const html = renderToStaticMarkup(
      <LanguageProvider><WorkflowBuilderModal isOpen workflow={workflow} currentWorkflows={currentWorkflows} /></LanguageProvider>,
    );
    expect(html).toContain('aria-label="Sơ đồ workflow Patrol"');
    expect(html).toContain('class="react-flow');
    expect(html).toContain('Dừng workflow');
    expect(html).not.toContain('Lưu kịch bản');
    expect(html).not.toContain('Thêm node');
    expect(html).toContain('aria-label="Xem cấu hình Trigger"');
    expect(html).toContain('Bấm một node trên sơ đồ để xem cấu hình.');
  });

  it('shows saved step, route and Trigger settings in the read-only diagram', () => {
    const workflow = {
      id: 'patrol',
      name: 'Patrol',
      trigger_type: 'SCHEDULE',
      execution_config: {
        execution_mode: 'ROBOT',
        schedules: [{ time: '23:30', end_time: '00:15', days: [0], timezone: 'Asia/Ho_Chi_Minh', enabled: true }],
      },
      steps: [
        { step_id: 'wait', type: 'WAIT', title: 'Chờ trước khi chạy', params: { duration_sec: 42 } },
        { step_id: 'route', type: 'FOLLOW_ROUTE', title: 'Đi theo tuyến', params: {
          route_bindings: { phong_lam_viec: { route_id: 'route-office', repeat_count: 3 } },
        } },
      ],
    };
    const routes = [{ id: 'route-office', name: 'Tuần tra phòng làm việc', is_active: true, execution_config: { route: { map_id: 'phong_lam_viec' } } }];
    const render = (selectedId, readOnly = true) => renderToStaticMarkup(
      <LanguageProvider><WorkflowDiagramPanel workflow={workflow} routes={routes}
        selectedId={selectedId} onSelect={() => {}} readOnly={readOnly} /></LanguageProvider>,
    );
    const wait = render('wait');
    expect(wait).toMatch(/<fieldset disabled=""[^>]*>[\s\S]*aria-label="Thời gian chờ"[^>]*value="42"/);
    expect(wait).not.toContain('Xóa bước');
    expect(render('wait', false)).not.toContain('<fieldset disabled=""');

    const route = render('route');
    expect(route).toContain('Tuần tra phòng làm việc');
    expect(route).toContain('phong_lam_viec · 3 vòng');

    const trigger = render(START);
    expect(trigger).toContain('23:30–00:15');
    expect(trigger).toContain('T2 · Asia/Ho_Chi_Minh');
    expect(trigger).not.toContain('Thêm lịch');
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
    expect(html).toContain('Khu vực của robot → Thư viện workflow');
    expect(html).not.toContain('aria-label="Tuyến đường của bước"');
    expect(html).not.toContain('aria-label="Số vòng của bước đi theo tuyến"');
    expect(html).not.toContain('value="SECOND_STEP_TEXT"');
    expect(html).toContain('Cần hoàn thiện');
    expect(html).toContain('Lưu workflow, rồi gán tuyến trong Khu vực của robot trước khi chạy.');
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
    expect(html).toContain('Phát hoài đến khi camera Pi phát hiện khách');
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
    expect(triggerHtml).toContain('Start time');
    expect(triggerHtml).toContain('End time (optional)');

    const builderHtml = renderBuilder(workflow);
    expect(builderHtml).toContain('Quick setup');
    expect(builderHtml).toContain('Play ads while moving');
    expect(builderHtml).toContain('Robot Area → Workflow Library');
  });
  it('does not display the retired phone test as a workflow device', () => {
    const current = { data: { phone_test: { workflow_id: 'test', workflow_name: 'Phone camera demo' } } };
    const html = renderToStaticMarkup(<LanguageProvider><WorkflowCurrentStatus current={current} /></LanguageProvider>);
    expect(html).not.toContain('Điện thoại thử');
    expect(html).not.toContain('Phone camera demo');
  });

  it('keeps the schedule deadline when a screen workflow starts partway through its start minute', () => {
    const screenWorkflow = {
      id: 'screen-promo', is_active: true, trigger_type: 'SCHEDULE', steps: [{ type: 'SHOW' }],
      execution_config: { schedules: [{ enabled: true, time: '23:30', end_time: '00:15', days: [0], timezone: 'Asia/Ho_Chi_Minh' }] },
    };
    const due = findDueScreenWorkflow([screenWorkflow], new Date('2026-11-16T16:30:42Z'));
    expect(due.slot).toBe('screen-promo:20261116T1630');
    expect(due.endAt).toBe(Date.parse('2026-11-16T17:15:00Z'));
  });
});
