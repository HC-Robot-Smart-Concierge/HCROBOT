/**
 * Parallel workflow lanes for the editor. Mirrors backend/app/services/workflow_lanes.py:
 * the vehicle lane starts at the first step, the screen lane and guest branch at their entries.
 */
import { OUTCOME, getChoiceOptions, resolveNextStepIndex } from './workflowFlow';

export const LANE_TYPES = {
  robot: new Set(['MOVE', 'FOLLOW_ROUTE', 'WAIT']),
  screen: new Set(['SHOW', 'SPEAK', 'WAIT']),
  guest: new Set(['GREET', 'SPEAK', 'COMMUNICATE', 'LISTEN', 'CHOICE', 'SHOW', 'RECOMMEND', 'CREATE_REQUEST', 'FEEDBACK', 'WAIT']),
};
LANE_TYPES.battery = new Set([...LANE_TYPES.robot, 'SPEAK', 'SHOW']);
export const LANE_NAMES = { battery: 'Nhánh pin yếu', robot: 'Làn Xe', screen: 'Làn Màn hình', guest: 'Nhánh gặp khách' };

export const parallelOf = (workflow) => {
  const parallel = workflow?.execution_config?.parallel;
  return parallel?.enabled ? parallel : null;
};

function nextIndexes(steps, index) {
  const step = steps[index];
  if (step.type !== 'CHOICE') {
    const outcomes = [OUTCOME.DONE];
    if (step.type === 'COMMUNICATE') outcomes.push(OUTCOME.SKIP_FEEDBACK);
    return outcomes.map((type) => resolveNextStepIndex(steps, index, { type }));
  }
  return [
    ...getChoiceOptions(step).map((o) => resolveNextStepIndex(steps, index, { type: OUTCOME.CHOSEN, optionId: o.id })),
    resolveNextStepIndex(steps, index, { type: OUTCOME.TIMEOUT }),
    resolveNextStepIndex(steps, index, { type: OUTCOME.CANCEL }),
  ];
}

function reach(steps, entryId, stop = []) {
  const start = steps.findIndex((s) => s.step_id === entryId);
  if (start < 0) return [];
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    nextIndexes(steps, queue.shift()).forEach((next) => {
      if (next >= 0 && !seen.has(next) && !stop.includes(steps[next].step_id)) { seen.add(next); queue.push(next); }
    });
  }
  return [...seen].map((i) => steps[i].step_id);
}

/** Steps the robot drives normally, and the ones it drives instead when the battery is low. */
export const robotIds = (workflow) => {
  const steps = workflow?.steps || [];
  return steps.length ? reach(steps, steps[0].step_id) : [];
};
export const batteryIds = (workflow) => {
  const branch = (workflow?.execution_config?.event_branches || []).find((b) => b.event === 'LOW_BATTERY');
  if (!branch) return [];
  const steps = workflow.steps || [];
  const main = reach(steps, branch.next_step_id);
  return branch.parallel_step_id ? [...new Set([...main, ...reach(steps, branch.parallel_step_id)])] : main;
};

export function batteryJoinError(workflow) {
  const branch = workflow?.execution_config?.event_branches?.find((item) => item.event === 'LOW_BATTERY');
  if (!branch?.parallel_step_id) return '';
  const steps = workflow.steps || [];
  const first = steps.find((step) => step.step_id === branch.next_step_id);
  const second = steps.find((step) => step.step_id === branch.parallel_step_id);
  if (![first?.type, second?.type].includes('SPEAK') || ![first?.type, second?.type].includes('SHOW')) {
    return 'Nhánh pin yếu song song cần một bước SPEAK và một bước SHOW.';
  }
  const join = first.params?.next_step_id;
  if (join !== second.params?.next_step_id || !steps.some((step) => step.step_id === join && LANE_TYPES.robot.has(step.type))) {
    return 'Nối SPEAK và SHOW tới cùng một bước của xe, ví dụ Về trạm sạc.';
  }
  return '';
}

/** Step ids of each lane; a step reached from two lanes is listed in both. */
export function laneMembers(workflow) {
  const parallel = parallelOf(workflow);
  const steps = workflow?.steps || [];
  if (!steps.length) return { robot: [], screen: [], guest: [] };
  const battery = batteryIds(workflow);
  if (!parallel) return battery.length ? { robot: robotIds(workflow), screen: [], guest: [], battery }
    : { robot: [], screen: [], guest: [] };
  const screen = parallel.screen_step_id ? reach(steps, parallel.screen_step_id) : [];
  return {
    robot: reach(steps, steps[0].step_id),
    screen,
    // A guest step wired back to the ads ends the talk and resumes the ads there.
    guest: parallel.guest_step_id ? reach(steps, parallel.guest_step_id, screen) : [],
    ...(battery.length ? { battery } : {}),
  };
}

/** stepId -> the lane that owns it (first lane wins, conflicts are reported by laneIssues). */
export function laneMap(workflow) {
  const owner = {};
  Object.entries(laneMembers(workflow)).forEach(([lane, ids]) => ids.forEach((id) => { owner[id] ??= lane; }));
  return owner;
}

/** stepId -> problems the editor shows on that node. */
export function laneIssues(workflow) {
  const issues = {};
  const add = (id, text) => { (issues[id] ||= []).push(text); };
  const byId = Object.fromEntries((workflow?.steps || []).map((s) => [s.step_id, s]));
  const owner = {};
  Object.entries(laneMembers(workflow)).forEach(([lane, ids]) => ids.forEach((id) => {
    if (owner[id]) add(id, `Bước đang nằm trong cả ${LANE_NAMES[owner[id]]} và ${LANE_NAMES[lane]}.`);
    else owner[id] = lane;
    if (byId[id] && !LANE_TYPES[lane].has(byId[id].type)) add(id, `${LANE_NAMES[lane]} không chạy được bước ${byId[id].type}.`);
  }));
  if (parallelOf(workflow)) {
    (workflow.steps || []).filter((s) => !owner[s.step_id]).forEach((s) => add(s.step_id, 'Bước chưa nối vào làn nào.'));
  }
  return issues;
}

/** A vehicle branch that never reaches the End node: the run goes on until it is stopped. */
export function runsForever(workflow) {
  if (workflow?.execution_config?.execution_mode !== 'ROBOT') return false;
  const steps = workflow.steps || [];
  const driven = new Set(robotIds(workflow));
  return steps.some((step, index) => driven.has(step.step_id)
    && (step.params?.repeat_forever === true || step.params?.open_end === true)
    && resolveNextStepIndex(steps, index, { type: OUTCOME.DONE }) < 0);
}

/** An endless route never finishes, so nothing may come after it. */
export function endlessRouteError(workflow) {
  const steps = workflow?.steps || [];
  const followed = steps.some((step, index) => step.type === 'FOLLOW_ROUTE' && step.params?.repeat_forever === true
    && resolveNextStepIndex(steps, index, { type: OUTCOME.DONE }) >= 0);
  return followed ? 'Tuyến lặp vô hạn phải là bước cuối của Làn Xe, vì các bước sau nó không bao giờ chạy tới.' : '';
}

/** Why a parallel workflow cannot be saved (forSave) or run; empty when it can. */
export function parallelError(workflow, { forSave = false } = {}) {
  const parallel = parallelOf(workflow);
  const steps = workflow?.steps || [];
  if (!parallel || !steps.length) return '';
  const issues = laneIssues(workflow);
  const blocking = Object.values(issues).flat().find((text) => !text.startsWith('Bước chưa nối'));
  if (blocking) return blocking;
  if (forSave) return '';
  if (!parallel.screen_step_id) return 'Nhánh màn hình chưa có bước nào. Kéo dây từ Trigger tới bước phát quảng cáo.';
  const endless = endlessRouteError(workflow);
  if (endless) return endless;
  const unwired = Object.values(issues).flat().find((text) => text.startsWith('Bước chưa nối'));
  if (unwired) return 'Còn bước chưa nối vào làn nào.';
  const robot = new Set(laneMembers(workflow).robot);
  if (!steps.some((s) => robot.has(s.step_id) && s.type === 'FOLLOW_ROUTE')) return 'Làn Xe cần ít nhất một bước Đi theo tuyến.';
  return '';
}
