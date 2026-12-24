/**
 * "What comes after this step" fields of the step panel. They read and write the same links as
 * the wires on the canvas, so the panel can never disagree with the drawing.
 */
import { FLOW_END, isGuestWaitingAd } from './workflowFlow';
import { isFeedbackWorkflowStep } from './workflowFeedback';
import { END_NODE, ESCORT_HANDLE, canConnectConversationOutput, canConnectEscort, connect, conversationReturnTargets, disconnect, explicitLinks, isOutputDisconnected, workflowToGraph } from './workflowGraph';
import { laneMap, parallelOf, batteryIds } from './workflowLanes';
import { displayStepTitle } from '../pages/admin/tabs/workflow/workflowConstants';

export const LINK_NONE = '';
export const LINK_OPEN = '__open';
export const LINK_UNWIRED = '__unwired';

const END_LABELS = {
  VI: {
    screen: 'Phát lặp lại',
    guest: 'Nói chuyện xong, quay lại quảng cáo',
    battery: 'Kết thúc lượt chạy',
  },
  EN: {
    screen: 'Repeat ads',
    guest: 'Return to ads after conversation',
    battery: 'End run',
  },
};

const guestEdge = (workflow, stepId) =>
  workflowToGraph(workflow).edges.find((edge) => edge.source === stepId && edge.data?.guestEntry);

/** Link fields of one step: [{ key, label, value, options: [{ value, label }] }]. */
export function linkFields(workflow, stepId, language = 'VI') {
  const vi = language !== 'EN';
  const endLabels = vi ? END_LABELS.VI : END_LABELS.EN;
  const wf = explicitLinks(workflow);
  const step = wf.steps.find((s) => s.step_id === stepId);
  if (!step || step.type === 'CHOICE') return [];
  const lanes = laneMap(wf);
  const lane = batteryIds(wf).includes(stepId) ? 'battery' : lanes[stepId];
  const targets = wf.steps.map((s, i) => ({
    value: s.step_id,
    lane: lanes[s.step_id],
    label: `${vi ? 'Bước' : 'Step'} ${i + 1}: ${displayStepTitle(s, vi ? 'VI' : 'EN')}`,
  })).filter((t) => t.value !== stepId);
  if (lane === 'screen' && parallelOf(wf)) {
    const entry = guestEdge(wf, stepId);
    const guests = targets.filter((t) => t.lane === 'guest' || !t.lane);
    return [
      { key: 'guest', label: vi ? 'Khi có khách' : 'When guest detected', value: entry?.target || LINK_NONE,
        options: [...guests, { value: LINK_NONE, label: vi ? 'Không nối từ bước này' : 'Not connected from this step' }] },
      { key: 'next', label: vi ? 'Khi phát xong' : 'After playback', value: step.params.next_step_id,
        options: [...targets.filter((t) => t.lane === 'screen' || !t.lane), { value: FLOW_END, label: endLabels.screen }] },
    ];
  }
  const drives = wf.execution_config?.execution_mode === 'ROBOT' && (!lane || lane === 'robot');
  const ended = step.params.next_step_id === FLOW_END;
  const open = drives && ended && (step.params.repeat_forever === true || step.params.open_end === true);
  const unwired = ended && isOutputDisconnected(step, 'ok') && lane !== 'guest';
  const allowUnwired = (!drives && lane !== 'guest') || (unwired && !open);
  const waitsForGuest = wf.execution_config.execution_mode !== 'ROBOT' && isGuestWaitingAd(step, wf.steps);
  const fields = [{
    key: 'next',
    label: waitsForGuest
      ? (vi ? 'Sau bước này · Khi có khách' : 'After this step · When guest detected')
      : (vi ? 'Sau bước này' : 'After this step'),
    value: open ? LINK_OPEN : unwired ? LINK_UNWIRED : step.params.next_step_id,
    options: [...targets, { value: FLOW_END, label: endLabels[lane] || (vi ? 'Kết thúc' : 'End') },
      ...(allowUnwired ? [{ value: LINK_UNWIRED, label: vi ? 'Chưa nối' : 'Not connected' }] : []),
      ...(drives ? [{ value: LINK_OPEN, label: vi ? 'Không nối Kết thúc (chạy hoài)' : 'Do not connect to End (loop forever)' }] : [])],
  }];
  if (step.type === 'COMMUNICATE') {
    const stepsById = new Map(wf.steps.map((item) => [item.step_id, item]));
    const next = stepsById.get(step.params.next_step_id);
    const feedbackOutput = !next || isFeedbackWorkflowStep(next);
    const notConnected = vi ? 'Chưa nối' : 'Not connected';
    const savedLink = vi ? 'đã lưu' : 'saved';
    const feedbackTargets = targets.filter((target) => canConnectConversationOutput(step, 'ok', stepsById.get(target.value)));
    const savedNext = targets.find((target) => target.value === step.params.next_step_id);
    // An existing End value also means there is no feedback step to run.
    const disconnectedFeedback = ended && !isOutputDisconnected(step, 'ok') ? FLOW_END : LINK_UNWIRED;
    fields[0].value = ended ? disconnectedFeedback : step.params.next_step_id;
    fields[0].options = [
      { value: disconnectedFeedback, label: notConnected },
      ...feedbackTargets,
      ...(!feedbackOutput && savedNext ? [{ ...savedNext, label: `${savedNext.label} (${savedLink})` }] : []),
    ];
    fields[0].label = feedbackOutput
      ? (vi ? 'Mời đánh giá' : 'Invite feedback')
      : (vi ? 'Tiếp tục' : 'Continue');
    fields[0].condition = feedbackOutput
      ? (vi
        ? 'Nối tới một bước đánh giá để dùng nhánh này khi khách yêu cầu đánh giá hoặc khi khách kết thúc hội thoại sau khi đã hoàn tất dịch vụ phòng.'
        : 'Connect a feedback step to use this branch when a guest asks to leave feedback or ends the conversation after completing a room service.')
      : (vi
        ? 'Bước đích hiện tại có thể chạy khi hội thoại kết thúc và đầu ra Quay lại chưa được nối.'
        : 'The current target can run when the conversation ends and the Return output is unwired.');
    if (feedbackTargets.length === 0) {
      fields[0].condition += vi
        ? ' Thêm bước Đánh giá hoặc màn hình chấm điểm để nối cổng này.'
        : ' Add a feedback step or a rating screen to connect this output.';
    }
    const returnValue = step.params.skip_feedback_next_step_id || LINK_NONE;
    const earlierSteps = conversationReturnTargets(wf, stepId);
    const returnTargets = targets.filter((target) =>
      canConnectConversationOutput(step, 'skip-feedback', stepsById.get(target.value), earlierSteps));
    const savedReturn = returnTargets.some(({ value }) => value === returnValue)
      ? undefined : targets.find(({ value }) => value === returnValue);
    fields.push({
      key: 'skip-feedback', label: vi ? 'Quay lại' : 'Return',
      condition: vi
        ? 'Khi hội thoại kết thúc mà không chuyển sang đánh giá. Chỉ nối về bước nằm trên đường dẫn tới bước Giao tiếp này.'
        : 'When the conversation ends without feedback. Only connects to a step on a path leading to this conversation.',
      value: returnValue,
      options: [...returnTargets,
        ...(savedReturn ? [{ ...savedReturn, label: `${savedReturn.label} (${savedLink})` }] : []),
        ...(returnValue === FLOW_END ? [{
          value: FLOW_END, label: vi ? 'Thiết lập cũ (đã lưu)' : 'Legacy setting (saved)', disabled: true,
        }] : []),
        { value: LINK_NONE, label: notConnected }],
    });
    if (wf.execution_config.execution_mode === 'ROBOT') {
      const routes = targets.filter((target) => canConnectEscort(wf, stepId, target.value));
      fields.push({
        key: ESCORT_HANDLE, label: vi ? 'Dẫn đường' : 'Escort guest',
        condition: vi
          ? 'Khách yêu cầu dẫn đường và robot có thể dẫn khách trong phiên hiện tại. Cổng này chỉ nối được tới bước Theo tuyến.'
          : 'The guest requests physical guidance and the robot can escort them in the current session. This output only connects to a Follow route step.',
        value: routes.some(({ value }) => value === step.params.escort_route_step_id) ? step.params.escort_route_step_id : LINK_NONE,
        options: [{ value: LINK_NONE, label: vi ? 'Chưa nối' : 'Not connected' }, ...routes],
      });
    }
  }
  return fields;
}

/** Apply a choice made in the panel exactly as if the wire were drawn or deleted. */
export function setLink(workflow, stepId, key, value) {
  if (key === 'guest') {
    const entry = guestEdge(workflow, stepId);
    if (value !== LINK_NONE) return connect(workflow, { source: stepId, sourceHandle: 'ok', target: value });
    return entry ? disconnect(workflow, entry) : workflow;
  }
  const edge = { source: stepId, sourceHandle: key === 'next' ? 'ok' : key };
  if ((key === 'skip-feedback' || key === ESCORT_HANDLE) && value === LINK_NONE) return disconnect(workflow, edge);
  if (value === LINK_UNWIRED) return disconnect(workflow, edge);
  // Not drawn as a wire: an ad that loops and a talk that ends simply have no wire to End.
  const lane = laneMap(explicitLinks(workflow))[stepId];
  const implicitEnd = lane === 'screen' || (lane === 'guest' && workflow.steps.find((step) => step.step_id === stepId)?.type !== 'COMMUNICATE');
  if (value === LINK_OPEN || (key === 'next' && value === FLOW_END && implicitEnd)) return disconnect(workflow, edge);
  return connect(workflow, { ...edge, target: value === FLOW_END ? END_NODE : value });
}
