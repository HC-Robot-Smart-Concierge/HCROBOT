/**
 * "What comes after this step" fields of the step panel. They read and write the same links as
 * the wires on the canvas, so the panel can never disagree with the drawing.
 */
import { FLOW_END, isGuestWaitingAd } from './workflowFlow';
import { END_NODE, connect, disconnect, explicitLinks, isOutputDisconnected, workflowToGraph } from './workflowGraph';
import { laneMap, parallelOf, batteryIds } from './workflowLanes';

export const LINK_NONE = '';
export const LINK_OPEN = '__open';
export const LINK_UNWIRED = '__unwired';

const END_LABELS = {
  screen: 'Phát lặp lại', guest: 'Nói chuyện xong, quay lại quảng cáo', battery: 'Kết thúc lượt chạy',
};

const guestEdge = (workflow, stepId) =>
  workflowToGraph(workflow).edges.find((edge) => edge.source === stepId && edge.data?.guestEntry);

/** Link fields of one step: [{ key, label, value, options: [{ value, label }] }]. */
export function linkFields(workflow, stepId) {
  const wf = explicitLinks(workflow);
  const step = wf.steps.find((s) => s.step_id === stepId);
  if (!step || step.type === 'CHOICE') return [];
  const lanes = laneMap(wf);
  const lane = batteryIds(wf).includes(stepId) ? 'battery' : lanes[stepId];
  const targets = wf.steps.map((s, i) => ({
    value: s.step_id, lane: lanes[s.step_id], label: `Bước ${i + 1}: ${(s.title || s.type || '').replace(/^\d+\.\s*/, '')}`,
  })).filter((t) => t.value !== stepId);
  if (lane === 'screen' && parallelOf(wf)) {
    const entry = guestEdge(wf, stepId);
    const guests = targets.filter((t) => t.lane === 'guest' || !t.lane);
    return [
      { key: 'guest', label: 'Khi có khách', value: entry?.target || LINK_NONE,
        options: [...guests, { value: LINK_NONE, label: 'Không nối từ bước này' }] },
      { key: 'next', label: 'Khi phát xong', value: step.params.next_step_id,
        options: [...targets.filter((t) => t.lane === 'screen' || !t.lane), { value: FLOW_END, label: END_LABELS.screen }] },
    ];
  }
  const drives = wf.execution_config?.execution_mode === 'ROBOT' && (!lane || lane === 'robot');
  const ended = step.params.next_step_id === FLOW_END;
  const open = drives && ended && (step.params.repeat_forever === true || step.params.open_end === true);
  const unwired = ended && isOutputDisconnected(step, 'ok') && lane !== 'guest';
  const allowUnwired = (!drives && lane !== 'guest') || (unwired && !open);
  const waitsForGuest = wf.execution_config.execution_mode !== 'ROBOT' && isGuestWaitingAd(step, wf.steps);
  const fields = [{
    key: 'next', label: waitsForGuest ? 'Sau bước này · Khi có khách' : 'Sau bước này',
    value: open ? LINK_OPEN : unwired ? LINK_UNWIRED : step.params.next_step_id,
    options: [...targets, { value: FLOW_END, label: END_LABELS[lane] || 'Kết thúc' },
      ...(allowUnwired ? [{ value: LINK_UNWIRED, label: 'Chưa nối' }] : []),
      ...(drives ? [{ value: LINK_OPEN, label: 'Không nối Kết thúc (chạy hoài)' }] : [])],
  }];
  if (step.type === 'COMMUNICATE') {
    const next = wf.steps.find((target) => target.step_id === step.params.next_step_id);
    fields[0].label = !next || next.type === 'FEEDBACK' ? 'Dịch vụ liên quan tới phòng' : 'Sau lời chào';
    fields.push({
      key: 'skip-feedback', label: 'Quay lại sau lời chào',
      value: step.params.skip_feedback_next_step_id || LINK_NONE,
      options: [...targets.filter((target) => wf.steps.find((item) => item.step_id === target.value)?.type !== 'FEEDBACK'),
        { value: FLOW_END, label: END_LABELS[lane] || 'Kết thúc' },
        { value: LINK_NONE, label: 'Chưa nối' }],
    });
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
  if (key === 'skip-feedback' && value === LINK_NONE) return disconnect(workflow, edge);
  if (value === LINK_UNWIRED) return disconnect(workflow, edge);
  // Not drawn as a wire: an ad that loops and a talk that ends simply have no wire to End.
  const lane = laneMap(explicitLinks(workflow))[stepId];
  if (value === LINK_OPEN || (key === 'next' && value === FLOW_END && ['screen', 'guest'].includes(lane))) return disconnect(workflow, edge);
  return connect(workflow, { ...edge, target: value === FLOW_END ? END_NODE : value });
}
