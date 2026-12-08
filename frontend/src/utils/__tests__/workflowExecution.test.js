import { describe, expect, it } from 'vitest';
import { appendStep, connect, enableParallel, END_NODE, repairLinks, START, workflowToGraph } from '../workflowGraph';
import { dueScreenScheduleSlot, executionConfig, executionError, executionSummary, findDueScreenWorkflow, isChargerMove } from '../workflowExecution';
import { canAdvanceWorkflowStep, isAdGuestGreetingStep, isAdGuestRecommendationStep, isAdGuestTalkStep, isGuestWaitingAd, OUTCOME, resolveNextStepIndex, usesAiRecommendations } from '../workflowFlow';
import { linkFields, setLink } from '../workflowLinks';
import { guestReturnStepId, guestTalkEndIntent, guestTalkExit, guestTalkReply, resolveGuestTalkIntent } from '../workflowParallelRun';
import { laneMembers } from '../workflowLanes';
import { appendFollowUpQuestion, isExplicitFeedbackRequest, shouldInviteServiceFeedback } from '../robotFeedbackFlow';
import { escortSpeech, workflowSpeechLanguage, workflowStepSpeech } from '../workflowSpeech';

describe('Workflow execution settings', () => {
  it('selects each language of the configured escort speech and defaults empty lines', () => {
    const params = {
      language: 'vi-VN',
      escort_arrival_text: 'Câu cũ.',
      escort_arrival_text_vi: 'Đã tới {destination}.',
      escort_arrival_text_en: 'This is {destination}.',
      escort_goodbye_text: 'Hẹn gặp lại.',
    };
    expect(escortSpeech(params, 'escort_arrival_text', 'vi', 'sảnh')).toBe('Đã tới sảnh.');
    expect(escortSpeech(params, 'escort_arrival_text', 'en', 'the lobby')).toBe('This is the lobby.');
    expect(escortSpeech(params, 'escort_goodbye_text', 'vi', 'sảnh')).toBe('Hẹn gặp lại.');
    expect(escortSpeech(params, 'escort_goodbye_text', 'en', 'the lobby')).toBe('Goodbye, and have a great day.');
    expect(escortSpeech({ ...params, escort_goodbye_text_vi: '' }, 'escort_goodbye_text', 'vi', 'sảnh'))
      .toBe('Em xin chào và chúc quý khách một ngày tốt lành ạ.');
  });

  it('defaults greetings to Vietnamese during an English session', () => {
    const greeting = { type: 'GREET' };
    const voice = workflowSpeechLanguage(greeting, 'English');
    expect(voice).toBe('vi-VN');
    expect(workflowStepSpeech(greeting, voice)).toBe('Dạ, em xin chào quý khách!');
    expect(workflowSpeechLanguage({ ...greeting, params: { language: 'en-US' } }, 'Tiếng Việt')).toBe('en-US');
    expect(workflowSpeechLanguage({ type: 'COMMUNICATE' }, 'English')).toBe('en-US');
  });

  it('asks if the guest needs anything else once after announcing a request', () => {
    const receipt = 'Dạ em đã gửi yêu cầu. Nếu cần hỗ trợ, quý khách có thể gọi lễ tân.';
    const message = appendFollowUpQuestion(receipt);
    expect(message).toBe(`${receipt} Quý khách có cần em hỗ trợ gì thêm không ạ?`);
    expect(appendFollowUpQuestion(message)).toBe(message);
    const english = 'Your request has been sent. Do you need any further assistance?';
    expect(appendFollowUpQuestion(english, true)).toBe(english);
  });

  it('updates the next-step field and waits for a guest when an ad is wired to a greeting', () => {
    const steps = [
      { step_id: 'ad', type: 'SHOW', params: { screen_mode: 'SERVICES_GRID', timeout: 10, next_step_id: 'END' } },
      { step_id: 'greet', type: 'GREET', params: { next_step_id: 'speak' } },
      { step_id: 'speak', type: 'SPEAK', params: { next_step_id: 'END' } },
    ];
    const draft = { steps, execution_config: { execution_mode: 'SCREEN' } };
    const wire = connect(draft, { source: 'ad', sourceHandle: 'ok', target: 'greet' });
    expect(wire).toEqual(setLink(draft, 'ad', 'next', 'greet'));
    const saved = JSON.parse(JSON.stringify(repairLinks(wire)));
    expect(linkFields(saved, 'ad')[0]).toMatchObject({ value: 'greet', label: 'Sau bước này · Khi có khách' });
    expect(workflowToGraph(saved).edges).toContainEqual(expect.objectContaining({ source: 'ad', target: 'greet', label: 'Có khách' }));
    expect(executionError(saved)).toBe('');
    const waits = isGuestWaitingAd(saved.steps[0], saved.steps);
    expect(waits).toBe(true);
    expect(canAdvanceWorkflowStep(waits, { type: OUTCOME.DONE })).toBe(false);
    expect(canAdvanceWorkflowStep(waits, { type: OUTCOME.TIMEOUT })).toBe(false);
    expect(canAdvanceWorkflowStep(waits, { type: OUTCOME.GUEST_DETECTED })).toBe(true);
    expect(resolveNextStepIndex(saved.steps, 0, { type: OUTCOME.GUEST_DETECTED })).toBe(1);
    expect(canAdvanceWorkflowStep(false, { type: OUTCOME.GUEST_DETECTED })).toBe(false);
    expect(resolveNextStepIndex(saved.steps, 1, { type: OUTCOME.DONE })).toBe(2);
    saved.steps[0].params.wait_for_guest = false;
    expect(isGuestWaitingAd(saved.steps[0], saved.steps)).toBe(false);
    expect(canAdvanceWorkflowStep(false, { type: OUTCOME.DONE })).toBe(true);
  });

  it('restores a display-to-greeting link from a legacy workflow with no connected vehicle', () => {
    const ad = { step_id: 'ad', type: 'SHOW', params: { screen_mode: 'ACTIVE_ADS', guest_link: true, next_step_id: 'END' } };
    const greet = { step_id: 'greet', type: 'GREET', params: { next_step_id: 'END' } };
    const draft = appendStep({
      execution_config: { execution_mode: 'ROBOT', parallel: { enabled: true, screen_step_id: 'ad', guest_step_id: 'greet' } },
      steps: [ad, greet],
    }, { step_id: 'route', type: 'FOLLOW_ROUTE' });
    const saved = repairLinks(draft);
    expect(saved.execution_config).toMatchObject({ execution_mode: 'SCREEN', parallel: null });
    expect(saved.steps[0].params).toMatchObject({ next_step_id: 'greet', wait_for_guest: true });
    expect(workflowToGraph(saved).edges).toContainEqual(expect.objectContaining({ source: 'ad', target: 'greet' }));
    expect(workflowToGraph(saved).edges).not.toContainEqual(expect.objectContaining({ source: 'ad', target: END_NODE }));
    expect(executionError(saved, { forSave: true })).toBe('');
    expect(repairLinks(connect(saved, { source: START, sourceHandle: 'ok', target: 'route' })).execution_config.execution_mode).toBe('ROBOT');
  });

  it('keeps legacy workflows manual with one round and independent schedules', () => {
    const first = executionConfig();
    first.schedules.push({ time: '08:00' });
    expect(executionConfig().schedules).toEqual([]);
    expect(executionSummary({ trigger_type: 'MANUAL' })).toBe('Màn hình · 1 vòng / lượt');
    expect(executionError({ trigger_type: 'MANUAL' })).toBe('');
  });

  it('requires physical map moves and keeps kiosk interactions separate', () => {
    const workflow = { execution_config: { execution_mode: 'ROBOT' }, steps: [
      { type: 'MOVE', params: { target_x: 1, target_y: 2 } },
    ] };
    expect(executionError(workflow)).toContain('gắn map');
    workflow.steps[0].params.map_id = 'room';
    expect(executionError(workflow)).toBe('');
    workflow.steps.push({ type: 'GREET', params: {} });
    expect(executionError(workflow)).toContain('giao tiếp');
  });

  it('requires an enabled schedule for scheduled workflows', () => {
    expect(executionError({ trigger_type: 'SCHEDULE' })).toContain('ít nhất');
    expect(executionError({ trigger_type: 'SCHEDULE', execution_config: { schedules: [
      { time: '08:00', days: [0], timezone: 'UTC', enabled: false },
    ] } })).toContain('ít nhất');
  });

  it('waits for a guest only on opted-in ads and uses their linked conversation', () => {
    const ad = { step_id: 'ad', type: 'SHOW', params: { screen_mode: 'ACTIVE_ADS', wait_for_guest: true, next_step_id: 'talk' } };
    const talk = { step_id: 'talk', type: 'COMMUNICATE', params: { next_step_id: 'ad' } };
    const alternate = { ...talk, step_id: 'alternate' };
    const workflow = { steps: [ad, alternate, talk] };
    expect(isGuestWaitingAd(ad)).toBe(true);
    expect(isAdGuestTalkStep(workflow, talk)).toBe(true);
    expect(usesAiRecommendations(talk)).toBe(false);
    expect(isAdGuestTalkStep(workflow, alternate)).toBe(false);
    expect(executionError(workflow)).toBe('');

    ad.params.next_step_id = 'END';
    expect(executionError(workflow)).toContain('Giao tiếp');
    ad.params.wait_for_guest = false;
    expect(isGuestWaitingAd(ad)).toBe(false);
    expect(executionError(workflow)).toBe('');
  });

  it('supports a greeting before the ad conversation and rejects a broken greeting link', () => {
    const ad = { step_id: 'ad', type: 'SHOW', params: { screen_mode: 'ACTIVE_ADS', wait_for_guest: true, next_step_id: 'greet' } };
    const greet = { step_id: 'greet', type: 'GREET', params: { next_step_id: 'talk' } };
    const talk = { step_id: 'talk', type: 'COMMUNICATE', params: { next_step_id: 'ad' } };
    const workflow = { steps: [ad, talk, greet] };

    expect(executionError(workflow)).toBe('');
    expect(isAdGuestGreetingStep(workflow, greet)).toBe(true);
    expect(isAdGuestTalkStep(workflow, talk)).toBe(true);

    greet.params.next_step_id = 'missing';
    expect(executionError(workflow)).toContain('Giao tiếp');
    expect(isAdGuestGreetingStep(workflow, greet)).toBe(false);
    expect(isAdGuestTalkStep(workflow, talk)).toBe(false);
  });

  it('holds the hotel facilities screen for a guest and supports returning to it after recommending', () => {
    const ad = { step_id: 'ad', type: 'SHOW', params: { screen_mode: 'SERVICES_GRID', timeout: 2, next_step_id: 'greet' } };
    const greet = { step_id: 'greet', type: 'GREET', params: { next_step_id: 'recommend' } };
    const recommend = { step_id: 'recommend', type: 'RECOMMEND', params: { next_step_id: 'ad' } };
    const workflow = { steps: [ad, greet, recommend] };
    expect(isGuestWaitingAd(ad)).toBe(false);
    ad.params.wait_for_guest = true;
    expect(isGuestWaitingAd(ad)).toBe(true);
    expect(executionError(workflow)).toBe('');
    expect(isAdGuestGreetingStep(workflow, greet)).toBe(true);
    expect(isAdGuestRecommendationStep(workflow, recommend)).toBe(true);
    expect(resolveNextStepIndex(workflow.steps, 2)).toBe(0);
  });

  it('saves an ad workflow with recommendations after the greeting and before conversation', () => {
    const ad = { step_id: 'ad', type: 'SHOW', params: { screen_mode: 'ACTIVE_ADS', wait_for_guest: true, next_step_id: 'greet' } };
    const greet = { step_id: 'greet', type: 'GREET', params: { next_step_id: 'recommend' } };
    const talk = { step_id: 'talk', type: 'COMMUNICATE', params: { next_step_id: 'ad' } };
    const recommend = { step_id: 'recommend', type: 'RECOMMEND', params: { next_step_id: 'talk' } };
    const workflow = { steps: [ad, greet, talk, recommend] };

    expect(executionError(workflow, { forSave: true })).toBe('');
    expect(isAdGuestGreetingStep(workflow, greet)).toBe(true);
    expect(isAdGuestRecommendationStep(workflow, recommend)).toBe(true);
    expect(isAdGuestTalkStep(workflow, talk)).toBe(true);
    expect(usesAiRecommendations(greet)).toBe(false);
    expect(usesAiRecommendations(recommend)).toBe(true);
    expect(usesAiRecommendations({ ...recommend, params: { ai_suggestion: false } })).toBe(false);
    expect(usesAiRecommendations(talk)).toBe(false);

    ad.params.next_step_id = 'recommend';
    expect(executionError(workflow)).toBe('');
    expect(isAdGuestGreetingStep(workflow, greet)).toBe(false);
    recommend.params.next_step_id = 'greet';
    expect(executionError(workflow, { forSave: true })).toContain('Giao tiếp');
    expect(isAdGuestRecommendationStep(workflow, recommend)).toBe(false);
  });

  it('allows saving a draft before configuring schedules without enabling execution', () => {
    const flow = { trigger_type: 'SCHEDULE', is_active: false, execution_config: { execution_mode: 'ROBOT' },
      steps: [{ type: 'FOLLOW_ROUTE', params: { route_id: '', repeat_count: 1 } }] };
    expect(executionError(flow, { allowDraft: true })).toBe('');
    expect(executionError(flow)).toContain('lịch');
  });

  it('rejects overlapping days at the same time but allows separate weekdays', () => {
    const item = { time: '08:00', days: [0, 1], timezone: 'Asia/Ho_Chi_Minh', enabled: true };
    const workflow = { trigger_type: 'SCHEDULE', execution_config: { schedules: [item, { ...item, days: [1, 2] }] } };
    expect(executionError(workflow)).toContain('trùng');
    workflow.execution_config.schedules[1].days = [2];
    expect(executionError(workflow)).toBe('');
  });

  it('rejects cleared and fractional numeric inputs instead of silently changing them', () => {
    for (const repeat_count of ['', 0, 1.5, 1001]) {
      expect(executionError({ execution_config: { repeat_count } })).toContain('Số vòng');
    }
    expect(executionError({ execution_config: { interval_seconds: -1 } })).toContain('Thời gian nghỉ');
  });
});

it('real-robot runs accept a low-battery branch that does not share steps with the route', () => {
  const charger = { step_id: 'go', type: 'MOVE', params: { target_type: 'CHARGER', target_value: 'NEAREST_CHARGER' } };
  const branch = [{ event: 'LOW_BATTERY', threshold_percent: 20, next_step_id: 'go' }];
  const wf = (next) => ({ execution_config: { execution_mode: 'ROBOT', event_branches: branch },
    steps: [{ step_id: 'w', type: 'WAIT', params: { duration_sec: 5, next_step_id: next } }, charger] });
  expect(executionError(wf('END'))).toBe('');
  expect(executionError(wf('go'))).toContain('không được dùng chung');
});

it('isChargerMove only matches charger moves without coordinates', () => {
  expect(isChargerMove({ type: 'MOVE', params: { target_type: 'CHARGER' } })).toBe(true);
  expect(isChargerMove({ type: 'MOVE', params: { target_type: 'CHARGER', target_x: 1 } })).toBe(false);
  expect(isChargerMove({ type: 'WAIT', params: { target_type: 'CHARGER' } })).toBe(false);
});

it('saving a real-robot workflow keeps the low-battery branch and charger step (only runs are blocked)', () => {
  const charger = { step_id: 'go', type: 'MOVE', params: { target_type: 'CHARGER', target_value: 'NEAREST_CHARGER' } };
  const wf = { execution_config: { execution_mode: 'ROBOT', event_branches: [{ event: 'LOW_BATTERY', threshold_percent: 20, next_step_id: 'go' }] },
    steps: [{ step_id: 'w', type: 'WAIT', params: { duration_sec: 5 } }, charger] };
  expect(executionError(wf, { forSave: true })).toBe('');
  expect(executionError({ ...wf, steps: [{ step_id: 'm', type: 'MOVE', params: { target_x: 1, target_y: 2 } }] }, { forSave: true })).toMatch('gắn map');
});

it('labels the service condition on the feedback wire and keeps the optional return wire', () => {
  const route = { step_id: 'route', type: 'FOLLOW_ROUTE', params: {} };
  const createStep = (type, { title }) => ({ type, title, step_id: type, params: {} });
  const workflow = enableParallel({ steps: [route] }, createStep);
  const getSteps = (lane) => laneMembers(workflow)[lane].map((id) => workflow.steps.find((step) => step.step_id === id));
  expect(getSteps('robot').map((step) => step.type)).toEqual(['FOLLOW_ROUTE']);
  expect(getSteps('screen').map((step) => step.type)).toEqual(['SHOW']);
  expect(getSteps('guest').map((step) => step.type)).toEqual(['GREET', 'COMMUNICATE', 'FEEDBACK']);
  expect(workflowToGraph(workflow).edges).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: 'COMMUNICATE', target: 'FEEDBACK', label: 'Dịch vụ liên quan tới phòng' }),
    expect.objectContaining({ source: 'COMMUNICATE', target: 'SHOW', label: 'Quay lại' }),
    expect.objectContaining({ source: 'FEEDBACK', target: 'SHOW' }),
  ]));
  const index = workflow.steps.findIndex((step) => step.type === 'COMMUNICATE');
  for (const utterance of ['Không', 'Dạ thôi ạ', 'Không cần', 'Không đâu, cảm ơn em', 'Tôi không cần hỗ trợ gì thêm', 'No further assistance, thank you']) {
    expect(guestTalkReply(utterance, false)).toBe('ask');
    const intent = guestTalkReply(utterance, true);
    expect(intent).toBe('done');
    const eligible = guestTalkExit(workflow.steps, index, intent, true);
    const infoOnly = guestTalkExit(workflow.steps, index, intent, false);
    expect(workflow.steps[resolveNextStepIndex(workflow.steps, index, eligible.outcome)].type).toBe('FEEDBACK');
    expect(workflow.steps[resolveNextStepIndex(workflow.steps, index, infoOnly.outcome)].type).toBe('SHOW');
    expect(infoOnly.speech).toBe('goodbye');
  }
  expect(guestTalkReply('Cảm ơn em nhé', true)).toBe('ask');
  expect(guestTalkReply('Yes, please', true)).toBeNull();
  expect(guestTalkReply('Tạm biệt', true)).toBe('leave');
  expect(guestTalkExit(workflow.steps, index, 'leave', true).outcome.type).toBe(OUTCOME.SKIP_FEEDBACK);
  expect(guestTalkExit(workflow.steps, index, 'idle', true).outcome.type).toBe(OUTCOME.SKIP_FEEDBACK);
  expect(guestTalkExit(workflow.steps, index, 'idle', false).outcome.type).toBe(OUTCOME.SKIP_FEEDBACK);
  expect(guestTalkReply('Cảm ơn, cho hỏi bể bơi ở đâu?', true)).toBeNull();

  const noReturn = setLink(workflow, 'COMMUNICATE', 'skip-feedback', '');
  const goodbye = guestTalkExit(noReturn.steps, index, 'leave', false);
  expect(goodbye.speech).toBe('goodbye');
  expect(resolveNextStepIndex(noReturn.steps, index, goodbye.outcome)).toBe(-1);
  expect(workflowToGraph(noReturn).edges).not.toContainEqual(expect.objectContaining({
    source: 'COMMUNICATE', sourceHandle: 'skip-feedback',
  }));
});

it('resumes the screen node selected by the actual guest branch', () => {
  const talk = { type: 'COMMUNICATE', params: {
    next_step_id: 'rate', skip_feedback_next_step_id: 'END', skip_feedback_return_step_id: 'ads',
  } };
  const feedback = { step_id: 'rate', type: 'FEEDBACK', params: { next_step_id: 'END', return_step_id: 'welcome' } };
  expect(guestReturnStepId([talk, feedback], 0, { type: OUTCOME.SKIP_FEEDBACK })).toBe('ads');
  expect(guestReturnStepId([talk, feedback], 1, { type: OUTCOME.DONE })).toBe('welcome');
});

it('keeps standalone step links when there is no feedback to bypass', () => {
  const talk = { step_id: 'talk', type: 'COMMUNICATE', params: { next_step_id: 'speech' } };
  const speech = { step_id: 'speech', type: 'SPEAK', params: { speech_text: 'Tạm biệt' } };
  const feedback = { step_id: 'feedback', type: 'FEEDBACK', params: { next_step_id: 'speech' } };
  const skip = { type: OUTCOME.SKIP_FEEDBACK };
  expect(resolveNextStepIndex([talk, speech], 0, skip)).toBe(1);
  expect(resolveNextStepIndex([feedback, speech], 0, skip)).toBe(1);
  expect(resolveNextStepIndex([speech], 0)).toBe(-1);
});

it('routes explicit feedback requests and extended declining phrases cleanly inside workflows', () => {
  expect(isExplicitFeedbackRequest('Cho tôi mở bảng đánh giá dịch vụ')).toBe(true);
  expect(isExplicitFeedbackRequest('I want to leave feedback')).toBe(true);
  expect(isExplicitFeedbackRequest('Chấm điểm robot')).toBe(true);
  expect(isExplicitFeedbackRequest('Chỉ đường tới hồ bơi')).toBe(false);

  expect(guestTalkEndIntent('Cảm ơn, cho tôi đánh giá dịch vụ')).toBe('feedback');
  expect(guestTalkEndIntent('Không cần hỗ trợ nữa ạ')).toBe('done');
  expect(guestTalkEndIntent('Hết rồi ạ')).toBe('done');
  expect(guestTalkEndIntent('Cảm ơn Rora nhiều lắm')).toBe('done');
  expect(guestTalkEndIntent('Cảm ơn, cho hỏi bể bơi ở đâu?')).toBeNull();

  expect(resolveGuestTalkIntent('Cảm ơn, cho tôi đánh giá dịch vụ', false)).toBe('feedback');
  expect(resolveGuestTalkIntent('Không cần', false)).toBe('ask');
  expect(resolveGuestTalkIntent('Không cần', true)).toBe('done');
  expect(resolveGuestTalkIntent('Hết rồi ạ', false)).toBe('ask');
  expect(resolveGuestTalkIntent('Hết rồi ạ', true)).toBe('done');
  expect(resolveGuestTalkIntent('Cảm ơn em nhé', true)).toBe('ask');
  expect(resolveGuestTalkIntent('Tạm biệt', true)).toBe('leave');
  expect(resolveGuestTalkIntent('Cảm ơn, cho hỏi bể bơi ở đâu?', true)).toBeNull();
  expect(resolveGuestTalkIntent('Cảm ơn bạn, hôm nay thời tiết thế nào', true)).toBeNull();
  expect(resolveGuestTalkIntent('Tôi không cần hỗ trợ thêm', false)).toBe('done');
  expect(resolveGuestTalkIntent("I don't need any further assistance", false)).toBe('done');
  expect(resolveGuestTalkIntent('Không cần hỗ trợ thêm, tạm biệt', true)).toBe('leave');
  expect(resolveGuestTalkIntent('Tôi không cần hỗ trợ thêm?', false)).toBeNull();

  expect(shouldInviteServiceFeedback('done', true)).toBe(true);
  expect(shouldInviteServiceFeedback('done', false)).toBe(false);
  expect(shouldInviteServiceFeedback('leave', true)).toBe(false);

  const talk = { step_id: 'talk', type: 'COMMUNICATE', params: { next_step_id: 'fb' } };
  const fbShow = { step_id: 'fb', type: 'SHOW', params: { content_id: 'UI_RATING', next_step_id: 'END' } };
  const exitExplicit = guestTalkExit([talk, fbShow], 0, 'feedback', false);
  expect(exitExplicit.outcome.type).toBe(OUTCOME.DONE);
  expect(exitExplicit.speech).toBe('invite');
  expect(exitExplicit.wrapUpSteps).toEqual(['fb']);

  // SKIP_FEEDBACK skips SHOW(UI_RATING) and consecutive FEEDBACK steps, preserving trailing farewell/move steps.
  const goodbye = { step_id: 'bye', type: 'GREET', params: { next_step_id: 'return' } };
  const returnMove = { step_id: 'return', type: 'MOVE', params: { next_step_id: 'END' } };
  const chainedShow = { step_id: 'fb-show', type: 'SHOW', params: { content_id: 'UI_RATING', next_step_id: 'fb-node' } };
  const chainedFb = { step_id: 'fb-node', type: 'FEEDBACK', params: { next_step_id: 'bye' } };
  const talkToShow = { step_id: 'talk', type: 'COMMUNICATE', params: { next_step_id: 'fb-show' } };
  const standaloneSteps = [talkToShow, chainedShow, chainedFb, goodbye, returnMove];
  expect(resolveNextStepIndex(standaloneSteps, 0, { type: OUTCOME.SKIP_FEEDBACK })).toBe(3);
  expect(resolveNextStepIndex([talk, fbShow], 0, { type: OUTCOME.SKIP_FEEDBACK })).toBe(-1);
  expect(guestReturnStepId([talk, fbShow], 0, { type: OUTCOME.SKIP_FEEDBACK })).toBeUndefined();
});

it('triggers due SCREEN scheduled workflows once per minute in the configured timezone', () => {
  // Sunday 2026-12-06 12:16:25 ICT (UTC+7) === 2026-12-06T05:16:25Z (weekday 6 = CN)
  const sundayNoonIct = new Date('2026-12-06T05:16:25.000Z');
  const screenWf = {
    id: 'wf-mx4a4i0q',
    name: 'Phát quảng cáo recommend',
    is_active: true,
    trigger_type: 'SCHEDULE',
    steps: [{ step_id: 's1', type: 'SHOW', params: { screen_mode: 'ACTIVE_ADS' } }],
    execution_config: {
      execution_mode: 'SCREEN',
      schedules: [{ time: '12:16', days: [6], timezone: 'Asia/Ho_Chi_Minh', enabled: true }],
    },
  };
  const robotWf = {
    ...screenWf,
    id: 'wf-robot',
    execution_config: { ...screenWf.execution_config, execution_mode: 'ROBOT' },
  };
  const inactiveWf = { ...screenWf, id: 'wf-off', is_active: false };
  const wrongDayWf = {
    ...screenWf,
    id: 'wf-mon',
    execution_config: {
      execution_mode: 'SCREEN',
      schedules: [{ time: '12:16', days: [0, 1, 2, 3, 4], timezone: 'Asia/Ho_Chi_Minh', enabled: true }],
    },
  };

  expect(dueScreenScheduleSlot(screenWf, sundayNoonIct)).toBe('wf-mx4a4i0q:20261206T0516');
  expect(dueScreenScheduleSlot(robotWf, sundayNoonIct)).toBeNull();
  expect(dueScreenScheduleSlot(inactiveWf, sundayNoonIct)).toBeNull();
  expect(dueScreenScheduleSlot(wrongDayWf, sundayNoonIct)).toBeNull();
  expect(dueScreenScheduleSlot(screenWf, new Date('2026-12-06T05:17:00.000Z'))).toBeNull();

  const consumed = new Set();
  const first = findDueScreenWorkflow([robotWf, inactiveWf, screenWf], sundayNoonIct, consumed);
  expect(first?.workflow.id).toBe('wf-mx4a4i0q');
  expect(first?.slot).toBe('wf-mx4a4i0q:20261206T0516');

  consumed.add(first.slot);
  expect(findDueScreenWorkflow([robotWf, inactiveWf, screenWf], sundayNoonIct, consumed)).toBeNull();
});

it('starts the parallel conversation branch with an optional, unwired escort output', () => {
  const route = { step_id: 'route', type: 'FOLLOW_ROUTE', params: {} };
  const createStep = (type, { title }) => ({ type, title, step_id: type, params: {} });
  const workflow = enableParallel({ steps: [route], execution_config: { execution_mode: 'ROBOT' } }, createStep);
  const graph = workflowToGraph(workflow);
  const talk = graph.nodes.find((node) => node.id === 'COMMUNICATE');
  expect(talk.data.outputs).toContainEqual(expect.objectContaining({ handle: 'escort', link: null }));
  expect(graph.edges.some((edge) => edge.data?.escort)).toBe(false);

  const linked = connect(workflow, { source: 'COMMUNICATE', sourceHandle: 'escort', target: 'route' });
  expect(workflowToGraph(linked).edges).toContainEqual(expect.objectContaining({
    source: 'COMMUNICATE',
    sourceHandle: 'escort',
    target: 'route',
    data: expect.objectContaining({ lane: 'guest', escort: true }),
  }));
});
