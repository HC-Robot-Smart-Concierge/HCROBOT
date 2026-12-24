/**
 * Workflow steps <-> canvas graph (nodes/edges) for the n8n-style editor.
 *
 * A workflow stays a flat list of steps linked by next_step_id (see workflowFlow.js).
 * The canvas makes every link explicit, so steps that belong only to an error or
 * low-battery branch never "fall through" from the step listed before them.
 *
 * Source handles: 'ok' (next step), 'err' (on_error ERROR_BRANCH), 'opt:<optionId>',
 * 'timeout', 'cancel' (CHOICE). Fixed nodes: START, END and BATTERY (low-battery event).
 *
 * Every parallel branch starts at START. On the real robot a vehicle branch that is not wired
 * to END runs until it is stopped: repeat_forever on a lone route, otherwise open_end.
 */
import { FLOW_END, OUTCOME, getChoiceOptions, hasAdGuestSequence, isGuestAdMode, isGuestWaitingAd, resolveNextStepIndex } from './workflowFlow';
import { isFeedbackWorkflowStep } from './workflowFeedback';
import { LANE_TYPES, batteryIds, laneMap, parallelOf, robotIds } from './workflowLanes';

export const START = '__start';
export const END_NODE = '__end';
export const BATTERY = '__battery';
export const SCREEN_LANE = '__screen';
export const GUEST_EVENT = '__guest';
export const DEFAULT_BATTERY_THRESHOLD = 20;
const LANE_ENTRY = { [SCREEN_LANE]: 'screen_step_id', [GUEST_EVENT]: 'guest_step_id' };
const GUEST_ONLY = new Set([...LANE_TYPES.guest].filter((type) => !LANE_TYPES.screen.has(type)));
const DRIVE_STEPS = new Set(['FOLLOW_ROUTE', 'MOVE']);
const COLUMN = 260;
const ROW = 140;

const clone = (value) => JSON.parse(JSON.stringify(value ?? null));
const toLink = (target) => (target === END_NODE ? FLOW_END : target);
const toNode = (link) => (!link || link === FLOW_END ? END_NODE : link);

export const ESCORT_HANDLE = 'escort';

export function canConnectEscort(workflow, source, target) {
  // Allow wiring a route before it is connected to the vehicle lane.
  return workflow.steps?.some((step) => step.step_id === source && step.type === 'COMMUNICATE')
    && workflow.steps.some((step) => step.step_id === target && step.type === 'FOLLOW_ROUTE');
}

export function canConnectConversationOutput(step, handle, target, returnTargets) {
  if (step?.type !== 'COMMUNICATE') return true;
  if (handle === 'ok') return isFeedbackWorkflowStep(target);
  if (handle === 'skip-feedback') {
    return Boolean(target && returnTargets.has(target.step_id) && !isFeedbackWorkflowStep(target));
  }
  return true;
}

export const isOutputDisconnected = (step, handle) =>
  Array.isArray(step.params?.ui_disconnected_outputs) && step.params.ui_disconnected_outputs.includes(handle);

function setOutputDisconnected(step, handle, disconnected) {
  const previous = step.params.ui_disconnected_outputs;
  const handles = Array.isArray(previous) ? previous.filter((value) => value !== handle) : [];
  if (disconnected) handles.push(handle);
  if (handles.length) step.params.ui_disconnected_outputs = handles;
  else delete step.params.ui_disconnected_outputs;
}

function normalized(workflow) {
  const wf = clone(workflow) || {};
  wf.steps = Array.isArray(wf.steps) ? wf.steps : [];
  wf.steps.forEach((s) => { s.params = s.params || {}; });
  wf.execution_config = wf.execution_config || {};
  return wf;
}

/** Same option ids as getChoiceOptions, keyed by the raw option object. */
function choiceOptions(step) {
  const raw = Array.isArray(step.params.options) ? step.params.options : [];
  const ids = getChoiceOptions(step);
  const kept = raw.filter((o) => o && (o.id || o.label));
  return kept.map((option, i) => ({ option, id: ids[i].id }));
}

const targetOf = (steps, index, outcome) => {
  const next = resolveNextStepIndex(steps, index, outcome);
  return next < 0 ? FLOW_END : steps[next].step_id;
};

/** Rewrite every implicit or broken link to the step it resolves to today. */
export function explicitLinks(workflow) {
  const wf = normalized(workflow);
  const source = clone(wf.steps);
  wf.steps.forEach((step, i) => {
    if (step.type !== 'CHOICE') {
      step.params.next_step_id = targetOf(source, i, { type: OUTCOME.DONE });
      if (step.type === 'COMMUNICATE' && step.params.skip_feedback_next_step_id) {
        step.params.skip_feedback_next_step_id = targetOf(source, i, { type: OUTCOME.SKIP_FEEDBACK });
      }
      return;
    }
    choiceOptions(step).forEach(({ option, id }) => {
      option.id = id;
      option.next_step_id = targetOf(source, i, { type: OUTCOME.CHOSEN, optionId: id });
    });
    step.params.timeout_next_step_id = targetOf(source, i, { type: OUTCOME.TIMEOUT });
    step.params.cancel_next_step_id = targetOf(source, i, { type: OUTCOME.CANCEL });
  });
  return wf;
}

/** The branch for one event (e.g. LOW_BATTERY), or null. */
export const eventBranch = (workflow, event) =>
  (workflow?.execution_config?.event_branches || []).find((b) => b.event === event) || null;
const branchOf = (wf) => eventBranch(wf, 'LOW_BATTERY');

function stepOutputs(step, steps, robotMode = false) {
  if (step.type === 'CHOICE') {
    return [
      ...choiceOptions(step).map(({ option, id }) => ({ handle: `opt:${id}`, link: option.next_step_id, label: option.label || id })),
      { handle: 'timeout', link: step.params.timeout_next_step_id, label: 'Hết giờ' },
      { handle: 'cancel', link: step.params.cancel_next_step_id, label: 'Hủy' },
    ];
  }
  const outputs = [{ handle: 'ok', link: step.params.next_step_id, label: isGuestWaitingAd(step, robotMode ? undefined : steps) ? 'Có khách' : undefined }];
  if (step.type === 'COMMUNICATE') {
    const next = steps?.find((target) => target.step_id === step.params.next_step_id);
    outputs[0].label = !next || isFeedbackWorkflowStep(next) ? 'Mời đánh giá' : undefined;
    outputs.push({ handle: 'skip-feedback', link: step.params.skip_feedback_next_step_id, label: 'Quay lại' });
    if (robotMode) outputs.push({ handle: ESCORT_HANDLE, link: step.params.escort_route_step_id, label: 'Dẫn đường' });
  }
  const onError = step.params.on_error;
  if (onError?.action === 'ERROR_BRANCH') outputs.push({ handle: 'err', link: onError.next_step_id, error: true });
  return outputs;
}

const isRobotMode = (wf) => wf.execution_config?.execution_mode === 'ROBOT';

/** Screen steps the "Có khách" wire is drawn from: the ones it was dragged from, else the first. */
function guestSources(wf) {
  const parallel = parallelOf(wf);
  if (!parallel?.guest_step_id) return [];
  const lanes = laneMap(wf);
  const marked = wf.steps.filter((s) => s.params.guest_link && lanes[s.step_id] === 'screen').map((s) => s.step_id);
  return marked.length ? marked : [parallel.screen_step_id || START];
}

function clearGuest(wf) {
  parallelOf(wf).guest_step_id = null;
  wf.steps.forEach((s) => { delete s.params.guest_link; });
}

/** "Có khách": a guest interrupts this screen step and the branch starts at target. */
function setGuestEntry(wf, step, target) {
  parallelOf(wf).guest_step_id = target;
  step.params.guest_link = true;
  delete step.params.wait_for_guest; // parallel runs use the guest wire with detection from the Pi
}

/** A screen step already wired to a talk step (before its branch existed) becomes "Có khách". */
function liftGuestLinks(wf) {
  const byId = new Map(wf.steps.map((s) => [s.step_id, s]));
  const seen = new Set();
  let step = byId.get(parallelOf(wf)?.screen_step_id);
  while (step && !seen.has(step)) {
    seen.add(step);
    const next = byId.get(step.params.next_step_id);
    if (next && GUEST_ONLY.has(next.type)) {
      setGuestEntry(wf, step, next.step_id);
      step.params.next_step_id = FLOW_END;
      return;
    }
    step = next;
  }
}

/** Explicit links, with a screen step wired straight to a talk step turned into "Có khách". */
export function repairLinks(workflow) {
  const wf = syncWorkflowExecutionMode(explicitLinks(workflow));
  liftGuestLinks(wf);
  return wf;
}

/** Dispatch based on movement reachable from Trigger. Preserve old guest wires when converting to a screen flow. */
export function syncWorkflowExecutionMode(workflow) {
  const wf = normalized(workflow);
  if (wf.execution_config.ui_start_disconnected) return wf;
  const connected = new Set(robotIds(wf));
  const drives = wf.steps.some((step) => connected.has(step.step_id) && DRIVE_STEPS.has(step.type));
  wf.execution_config.execution_mode = drives ? 'ROBOT' : 'SCREEN';
  const parallel = parallelOf(wf);
  if (!drives && parallel) {
    const sources = new Set(guestSources(wf));
    const reconnected = [];
    wf.steps.forEach((step, index) => {
      if (sources.has(step.step_id) && (!step.params.next_step_id || step.params.next_step_id === FLOW_END)) {
        step.params.next_step_id = parallel.guest_step_id;
        setOutputDisconnected(step, 'ok', false);
        reconnected.push(index);
      }
      delete step.params.guest_link;
    });
    reconnected.forEach((index) => {
      const step = wf.steps[index];
      if (step.type === 'SHOW' && isGuestAdMode(step.params.screen_mode || step.params.content_id)
          && hasAdGuestSequence(wf.steps, index)) step.params.wait_for_guest = true;
    });
    wf.execution_config.parallel = null;
  }
  return wf;
}

function hidesEndEdge(wf, step, lane) {
  if (lane === 'guest') return true; // returns to the route
  if (lane === 'screen') return step.params.end_linked !== true; // loops; END only shows where the run stops
  return isRobotMode(wf) && (step.params.open_end === true || step.params.repeat_forever === true);
}

function edgesOf(wf) {
  const edge = (source, sourceHandle, link, extra = {}) => ({
    id: `${source}:${sourceHandle}`, source, sourceHandle, target: toNode(link), ...extra,
  });
  const edges = [];
  if (wf.steps.length && !wf.execution_config.ui_start_disconnected) {
    edges.push(edge(START, 'ok', wf.steps[0].step_id));
  }
  const parallel = parallelOf(wf);
  const lanes = laneMap(wf);
  wf.steps.forEach((step) => stepOutputs(step, wf.steps, isRobotMode(wf)).forEach((out) => {
    if (!out.link) return;
    if (out.handle === ESCORT_HANDLE && !canConnectEscort(wf, step.step_id, out.link)) return;
    if (toNode(out.link) === END_NODE && (isOutputDisconnected(step, out.handle) || hidesEndEdge(wf, step, lanes[step.step_id]))) return;
    const back = lanes[step.step_id] === 'guest' && lanes[out.link] === 'screen';
    edges.push(edge(step.step_id, out.handle, out.link, {
      label: out.label || (back ? 'Quay lại' : undefined),
      data: { error: Boolean(out.error), ...(back ? { lane: 'guest', back } : {}),
        ...(out.handle === ESCORT_HANDLE ? { lane: 'guest', escort: true } : {}) },
    }));
  }));
  const branch = branchOf(wf);
  if (branch) edges.push(edge(START, 'ok', BATTERY, { id: `${START}:battery`, deletable: false, data: { lane: 'battery' } }));
  if (branch && !wf.execution_config.ui_battery_disconnected) {
    edges.push(edge(BATTERY, 'ok', branch.next_step_id, { data: { battery: true } }));
    if (branch.parallel_step_id) {
      edges.push(edge(BATTERY, 'ok', branch.parallel_step_id, {
        id: `${BATTERY}:parallel`, data: { battery: true },
      }));
    }
  }
  if (parallel?.screen_step_id) {
    edges.push(edge(START, 'ok', parallel.screen_step_id, { id: `${START}:screen`, data: { lane: 'screen' } }));
  }
  guestSources(wf).forEach((source) => edges.push(edge(source, 'ok', parallel.guest_step_id, {
    id: `${source}:guest`, label: 'Có khách', data: { lane: 'guest', guestEntry: true },
  })));
  return edges;
}

function reachableNodes(start, edges, from, to) {
  const neighbors = new Map();
  for (const edge of edges) {
    const id = edge[from];
    if (!neighbors.has(id)) neighbors.set(id, []);
    neighbors.get(id).push(edge[to]);
  }
  const visited = new Set([start]);
  for (const id of visited) {
    for (const neighbor of neighbors.get(id) || []) visited.add(neighbor);
  }
  return visited;
}

/** Return targets are earlier steps on a path from START to the conversation. */
export function conversationReturnTargets(workflow, stepId) {
  const wf = explicitLinks(workflow);
  const edges = edgesOf(wf).filter((edge) =>
    edge.source !== stepId && edge.sourceHandle !== 'skip-feedback' && edge.target !== BATTERY
      && !edge.data?.back && !edge.data?.escort && !edge.data?.error);
  const leadingToConversation = reachableNodes(stepId, edges, 'target', 'source');
  const pathEdges = edges.filter((edge) => leadingToConversation.has(edge.target));
  const targets = reachableNodes(START, pathEdges, 'source', 'target');
  targets.delete(START);
  targets.delete(stepId);
  return targets;
}

/** Columns by BFS depth from START (then from BATTERY for branch-only steps). */
export function autoLayout(workflow) {
  const wf = explicitLinks(workflow);
  const edges = edgesOf(wf);
  const depth = {};
  const walk = (root, base) => {
    const queue = [[root, base]];
    while (queue.length) {
      const [id, d] = queue.shift();
      edges.filter((e) => e.source === id && !(id === START && e.data?.lane) && !e.data?.guestEntry && !e.data?.escort && e.target !== END_NODE && depth[e.target] === undefined)
        .forEach((e) => { depth[e.target] = d + 1; queue.push([e.target, d + 1]); });
    }
  };
  walk(START, 0);
  const mainRows = {};
  const place = (ids, top) => {
    const rows = {};
    return Object.fromEntries(ids.map((id) => {
      const column = depth[id] ?? 1;
      rows[column] = (rows[column] ?? -1) + 1;
      mainRows[column] = Math.max(mainRows[column] ?? 0, rows[column]);
      return [id, { x: column * COLUMN, y: top + rows[column] * ROW }];
    }));
  };
  const reached = wf.steps.map((s) => s.step_id).filter((id) => depth[id] !== undefined);
  const positions = { [START]: { x: 0, y: 0 }, ...place(reached, 0) };
  const below = () => Math.max(...Object.values(positions).map((p) => p.y)) + ROW;
  if (parallelOf(wf)) {
    const lanes = laneMap(wf);
    // Screen steps start one column after START, guest steps one column after the ad.
    [['screen', parallelOf(wf).screen_step_id, 1], ['guest', parallelOf(wf).guest_step_id, 2]].forEach(([lane, root, column]) => {
      if (!root) return;
      const top = below();
      depth[root] = column;
      walk(root, column);
      Object.assign(positions, place(wf.steps.map((s) => s.step_id).filter((id) => lanes[id] === lane && !positions[id]), top));
    });
  }
  const lowerTop = parallelOf(wf) ? below() : (Math.max(0, ...Object.values(mainRows)) + 2) * ROW;
  walk(BATTERY, 1);
  const rest = wf.steps.map((s) => s.step_id).filter((id) => !positions[id]);
  Object.assign(positions, place(rest, lowerTop));
  positions[BATTERY] = { x: COLUMN, y: lowerTop };
  positions[END_NODE] = { x: (Math.max(1, ...Object.values(depth)) + 1) * COLUMN, y: 0 };
  if (wf.guestDemo) {
    const columnsPerRow = 5;
    const ids = [START, ...wf.steps.map((step) => step.step_id), END_NODE];
    const bandHeight = new Map();
    for (const id of ids) {
      const { x, y } = positions[id];
      const band = Math.floor(x / (COLUMN * columnsPerRow));
      bandHeight.set(band, Math.max(bandHeight.get(band) || 0, y + ROW));
    }
    const bandOffset = new Map();
    let top = 0;
    for (const band of [...bandHeight.keys()].sort((a, b) => a - b)) {
      bandOffset.set(band, top);
      top += bandHeight.get(band) + ROW / 2;
    }
    for (const id of ids) {
      const { x, y } = positions[id];
      const band = Math.floor(x / (COLUMN * columnsPerRow));
      positions[id] = { x: x % (COLUMN * columnsPerRow), y: y + bandOffset.get(band) };
    }
  }
  return positions;
}

export function workflowToGraph(workflow) {
  const wf = explicitLinks(workflow);
  const layout = autoLayout(wf);
  const branch = branchOf(wf);
  const lanes = laneMap(wf);
  const nodes = [
    { id: START, type: 'start', position: layout[START], deletable: false, data: {
      triggerType: wf.trigger_type,
      scheduleCount: (wf.execution_config?.schedules || []).filter((schedule) => schedule.enabled).length,
    } },
    { id: END_NODE, type: 'end', position: layout[END_NODE], data: {}, deletable: false },
    ...wf.steps.map((step, index) => ({
      id: step.step_id, type: 'step', position: step.params.ui_position || layout[step.step_id],
      data: { step, index, outputs: stepOutputs(step, wf.steps, isRobotMode(wf)), lane: lanes[step.step_id] || null },
    })),
  ];
  if (branch) {
    nodes.push({ id: BATTERY, type: 'battery', position: branch.ui_position || layout[BATTERY],
      data: { threshold: branch.threshold_percent ?? DEFAULT_BATTERY_THRESHOLD } });
  }
  return { nodes, edges: edgesOf(wf) };
}

function writeLink(step, handle, link) {
  if (handle === 'ok') step.params.next_step_id = link;
  else if (handle === 'skip-feedback') step.params.skip_feedback_next_step_id = link;
  else if (handle === 'timeout') step.params.timeout_next_step_id = link;
  else if (handle === 'cancel') step.params.cancel_next_step_id = link;
  else if (handle === 'err') step.params.on_error = { ...(step.params.on_error || {}), action: 'ERROR_BRANCH', next_step_id: link };
  else if (handle?.startsWith('opt:')) {
    const found = choiceOptions(step).find(({ id }) => `opt:${id}` === handle);
    if (found) found.option.next_step_id = link;
  }
}

export function connect(workflow, { source, sourceHandle, target }) {
  const wf = explicitLinks(workflow);
  if (sourceHandle === ESCORT_HANDLE) {
    if (canConnectEscort(wf, source, target)) {
      wf.steps.find((step) => step.step_id === source).params.escort_route_step_id = target;
    }
    return wf;
  }
  if (source === START) {
    const index = wf.steps.findIndex((s) => s.step_id === target);
    if (connectBranch(wf, wf.steps[index])) {
      liftGuestLinks(wf);
      return wf;
    }
    if (index >= 0) delete wf.execution_config.ui_start_disconnected;
    if (index > 0) wf.steps.unshift(...wf.steps.splice(index, 1));
    return wf;
  }
  if (source === BATTERY) {
    const branch = branchOf(wf);
    if (!branch) return wf;
    const to = toLink(target);
    if (to === branch.next_step_id || to === branch.parallel_step_id) {
      delete wf.execution_config.ui_battery_disconnected;
      return wf;
    }
    const typeOf = (id) => wf.steps.find((step) => step.step_id === id)?.type;
    const type = typeOf(to);
    const first = typeOf(branch.next_step_id);
    if (branch.parallel_step_id) {
      if (type === first) branch.next_step_id = to;
      else if (type === typeOf(branch.parallel_step_id)) branch.parallel_step_id = to;
      else return wf;
    } else if ((first === 'SPEAK' && type === 'SHOW') || (first === 'SHOW' && type === 'SPEAK')) {
      branch.parallel_step_id = to;
    } else {
      branch.next_step_id = to;
    }
    delete wf.execution_config.ui_battery_disconnected;
    return wf;
  }
  if (LANE_ENTRY[source]) {
    const parallel = parallelOf(wf);
    if (parallel) parallel[LANE_ENTRY[source]] = target === END_NODE ? null : target;
    return wf;
  }
  const step = wf.steps.find((s) => s.step_id === source);
  if (step) {
    const lanes = laneMap(wf);
    const screen = lanes[source] === 'screen';
    const targetStep = wf.steps.find((s) => s.step_id === target);
    const type = targetStep?.type;
    if (sourceHandle === 'skip-feedback' && target !== END_NODE
      && (!targetStep || !canConnectConversationOutput(step, sourceHandle, targetStep, conversationReturnTargets(wf, source)))) return wf;
    if (screen && sourceHandle === 'ok' && (lanes[target] === 'guest' || GUEST_ONLY.has(type))) {
      setGuestEntry(wf, step, target);
      return wf;
    }
    writeLink(step, sourceHandle, toLink(target));
    setOutputDisconnected(step, sourceHandle, false);
    if (sourceHandle === 'ok') {
      setRunsForever(step, false);
      delete step.params.end_linked;
      if (screen && target === END_NODE) step.params.end_linked = true;
      liftGuestLinks(wf);
    }
  }
  return wf;
}

/** Wire START to the first step of a screen or guest branch. False when the step drives. */
function connectBranch(wf, step) {
  if (!step || !isRobotMode(wf)) return false;
  const lane = ['SHOW', 'SPEAK'].includes(step.type) ? 'screen'
    : LANE_TYPES.robot.has(step.type) ? null : LANE_TYPES.guest.has(step.type) ? 'guest' : null;
  const driver = wf.steps.findIndex((s) => DRIVE_STEPS.has(s.type));
  if (!lane || driver < 0) return false;
  // The vehicle branch starts at the first step, and a step belongs to one branch only.
  if (wf.steps[0] === step) wf.steps.unshift(...wf.steps.splice(driver, 1));
  wf.steps.forEach((s) => { if (s.params.next_step_id === step.step_id && LANE_TYPES.robot.has(s.type)) s.params.next_step_id = FLOW_END; });
  const config = wf.execution_config;
  config.parallel = { ...NEW_PARALLEL, ...(parallelOf(wf) || {}), [`${lane}_step_id`]: step.step_id };
  return true;
}

function setRunsForever(step, forever, alone = false) {
  delete step.params.open_end;
  if (step.type === 'FOLLOW_ROUTE') step.params.repeat_forever = forever && alone;
  if (forever && !(step.type === 'FOLLOW_ROUTE' && alone)) step.params.open_end = true;
}

export function disconnect(workflow, { source, sourceHandle, target, data }) {
  if (sourceHandle === ESCORT_HANDLE) {
    const wf = explicitLinks(workflow);
    const step = wf.steps.find((item) => item.step_id === source);
    if (step?.type === 'COMMUNICATE') step.params.escort_route_step_id = null;
    return wf;
  }
  if (data?.guestEntry) {
    const wf = explicitLinks(workflow);
    const step = wf.steps.find((s) => s.step_id === source);
    const shared = guestSources(wf).length > 1;
    if (step) delete step.params.guest_link;
    if (!shared) clearGuest(wf);
    return wf;
  }
  if (source === START) {
    const wf = explicitLinks(workflow);
    if (data?.lane === 'screen' && parallelOf(wf)) parallelOf(wf).screen_step_id = null;
    if (!data?.lane) wf.execution_config.ui_start_disconnected = true;
    return wf;
  }
  if (source === BATTERY) {
    const wf = explicitLinks(workflow);
    const branch = branchOf(wf);
    if (!branch) return wf;
    if (branch.parallel_step_id && target === branch.parallel_step_id) {
      delete branch.parallel_step_id;
    } else {
      branch.next_step_id = branch.parallel_step_id || FLOW_END;
      delete branch.parallel_step_id;
      if (branch.next_step_id === FLOW_END) wf.execution_config.ui_battery_disconnected = true;
    }
    return wf;
  }
  if (sourceHandle !== 'err') {
    const lane = batteryIds(workflow).includes(source) ? 'battery' : laneMap(workflow || {})[source];
    const wf = connect(workflow, { source, sourceHandle, target: END_NODE });
    const step = wf.steps.find((s) => s.step_id === source);
    if (step) {
      if (sourceHandle === 'skip-feedback') delete step.params.skip_feedback_next_step_id;
      setOutputDisconnected(step, sourceHandle, true);
      if (sourceHandle === 'ok') delete step.params.end_linked;
    }
    if (step && sourceHandle === 'ok' && isRobotMode(wf) && !['screen', 'guest', 'battery'].includes(lane)) {
      setRunsForever(step, true, robotIds(wf).length === 1);
    }
    return wf;
  }
  const wf = explicitLinks(workflow);
  const step = wf.steps.find((s) => s.step_id === source);
  if (step) {
    const { next_step_id: _dropped, ...rest } = step.params.on_error || {};
    step.params.on_error = { ...rest, action: 'STOP' };
  }
  return wf;
}

export function removeStep(workflow, stepId) {
  if (stepId === BATTERY) return removeBatteryBranch(workflow);
  if (LANE_ENTRY[stepId]) return explicitLinks(workflow);
  const wf = explicitLinks(workflow);
  const first = wf.steps[0];
  const parallel = parallelOf(wf);
  if (parallel) {
    // A removed lane entry hands the lane to its next step, so the rest stays wired.
    const removed = wf.steps.find((s) => s.step_id === stepId);
    const follower = removed?.type === 'CHOICE' ? null : removed?.params.next_step_id;
    // A guest step that returns to the ads has no follower of its own.
    const lanes = laneMap(wf);
    const heir = lanes[follower] === lanes[stepId] ? follower : null;
    Object.values(LANE_ENTRY).forEach((key) => {
      if (parallel[key] === stepId) parallel[key] = heir && heir !== stepId ? heir : null;
    });
  }
  // Removing the START step: its successor starts the flow, never a branch-only step.
  const successor = first?.step_id === stepId
    ? (first.type === 'CHOICE' ? choiceOptions(first)[0]?.option.next_step_id : first.params.next_step_id)
    : null;
  wf.steps = wf.steps.filter((s) => s.step_id !== stepId);
  const promoted = wf.steps.findIndex((s) => s.step_id === successor);
  if (promoted > 0) wf.steps.unshift(...wf.steps.splice(promoted, 1));
  const clear = (link) => (link === stepId ? FLOW_END : link);
  wf.steps.forEach((step) => {
    const p = step.params;
    p.next_step_id = clear(p.next_step_id);
    if (p.skip_feedback_next_step_id) p.skip_feedback_next_step_id = clear(p.skip_feedback_next_step_id);
    if (p.escort_route_step_id === stepId) p.escort_route_step_id = null;
    if (step.type === 'CHOICE') {
      p.timeout_next_step_id = clear(p.timeout_next_step_id);
      p.cancel_next_step_id = clear(p.cancel_next_step_id);
      choiceOptions(step).forEach(({ option }) => { option.next_step_id = clear(option.next_step_id); });
    }
    if (p.on_error?.next_step_id) p.on_error.next_step_id = clear(p.on_error.next_step_id);
  });
  // The branch stays (the backend rejects an empty next_step_id): a removed target means END.
  (wf.execution_config.event_branches || []).forEach((branch) => {
    if (branch.next_step_id === stepId) {
      branch.next_step_id = branch.parallel_step_id || FLOW_END;
      delete branch.parallel_step_id;
    } else if (branch.parallel_step_id === stepId) {
      delete branch.parallel_step_id;
    }
  });
  if (parallel) {
    // The vehicle lane starts at the first step: never let a screen or guest step become it.
    const lanes = laneMap({ ...wf, steps: wf.steps.slice(1) });
    const entries = [parallel.screen_step_id, parallel.guest_step_id];
    if (entries.includes(wf.steps[0]?.step_id)) {
      const driver = wf.steps.findIndex((s) => !entries.includes(s.step_id) && !['screen', 'guest', 'battery'].includes(lanes[s.step_id]));
      if (driver > 0) wf.steps.unshift(...wf.steps.splice(driver, 1));
    }
  }
  return wf;
}

/** React Flow deletes selected nodes on Backspace/Delete: only an explicit selection counts. */
export function markSelected(nodes, selectedId) {
  return nodes.map((node) => ({ ...node, selected: Boolean(selectedId) && node.id === selectedId }));
}

/** Backend accepts a whole-number threshold from 5 to 90 %. */
export function clampThreshold(value) {
  const n = Math.round(Number(value));
  return value === '' || value === null || !Number.isFinite(n) ? DEFAULT_BATTERY_THRESHOLD : Math.min(90, Math.max(5, n));
}

export function setPosition(workflow, nodeId, position) {
  const wf = normalized(workflow);
  const pos = { x: Math.round(position.x), y: Math.round(position.y) };
  if (nodeId === BATTERY) {
    const branch = branchOf(wf);
    if (branch) branch.ui_position = pos;
    return wf;
  }
  const step = wf.steps.find((s) => s.step_id === nodeId);
  if (step) step.params.ui_position = pos;
  return wf;
}

/** Freeze existing links, then add a node with unconnected handles. */
export function appendStep(workflow, step, position) {
  const wf = explicitLinks(workflow);
  const added = clone(step);
  added.params = { ...(added.params || {}), next_step_id: FLOW_END };
  if (added.type === 'COMMUNICATE') added.params.escort_route_step_id = null;
  if (added.params.on_error?.action === 'ERROR_BRANCH') {
    const { next_step_id: _dropped, ...rest } = added.params.on_error;
    added.params.on_error = { ...rest, action: 'STOP' };
  }
  delete added.params.end_linked;
  delete added.params.guest_link;
  const outputs = stepOutputs(added);
  added.params.ui_disconnected_outputs = outputs.map(({ handle }) => handle);
  outputs.filter(({ handle }) => handle !== 'skip-feedback').forEach(({ handle }) => writeLink(added, handle, FLOW_END));
  if (!wf.steps.length) wf.execution_config.ui_start_disconnected = true;
  wf.steps.push(added);
  return position ? setPosition(wf, added.step_id, position) : wf;
}

export function addBatteryBranch(workflow, threshold = DEFAULT_BATTERY_THRESHOLD) {
  const wf = normalized(workflow);
  if (!branchOf(wf)) {
    wf.execution_config.event_branches = [
      { event: 'LOW_BATTERY', threshold_percent: threshold, next_step_id: FLOW_END },
      ...(wf.execution_config.event_branches || []),
    ];
  }
  return wf;
}

/** Add the low-battery branch with a drive to the nearest charger, or remove both. */
export function setBatteryBranch(workflow, enabled, chargerStep) {
  const wf = explicitLinks(workflow);
  if (Boolean(branchOf(wf)) === enabled) return wf;
  if (!enabled) {
    const own = new Set(batteryIds(wf).filter((id) => !robotIds(wf).includes(id)));
    return removeBatteryBranch({ ...wf, steps: wf.steps.filter((s) => !own.has(s.step_id)) });
  }
  const added = clone(chargerStep);
  added.params = { ...added.params, next_step_id: FLOW_END };
  wf.steps.push(added);
  const next = addBatteryBranch(wf);
  branchOf(next).next_step_id = added.step_id;
  return next;
}

export function setBatteryThreshold(workflow, threshold) {
  const wf = normalized(workflow);
  const branch = branchOf(wf);
  if (branch) branch.threshold_percent = clampThreshold(threshold);
  return wf;
}

const NEW_PARALLEL = {
  enabled: true, screen_step_id: null, guest_step_id: null, no_interaction_sec: 300, max_hold_sec: 600, cooldown_sec: 30,
};

const makeStep = (createStep, type, title, params) => {
  const step = createStep(type, { title });
  step.params = { ...step.params, ...params };
  return step;
};

function addGuestSteps(wf, createStep, adId) {
  const feedback = makeStep(createStep, 'FEEDBACK', 'Đánh giá dịch vụ phòng', { next_step_id: adId || FLOW_END });
  const talk = makeStep(createStep, 'COMMUNICATE', 'Nói chuyện với khách', {
    initial_prompt: 'Em có thể hỗ trợ gì cho quý khách ạ?', next_step_id: feedback.step_id,
    skip_feedback_next_step_id: adId || FLOW_END, escort_route_step_id: null,
  });
  const greet = makeStep(createStep, 'GREET', 'Chào khách', { greeting_text: 'Dạ em chào quý khách!', next_step_id: talk.step_id });
  wf.steps.push(greet, talk, feedback);
  return greet.step_id;
}

/** Turn on parallel mode with ads and, unless guest is false, a branch that talks to guests. */
export function enableParallel(workflow, createStep, { guest = true } = {}) {
  const wf = explicitLinks(workflow);
  if (parallelOf(wf)) return wf;
  const ad = makeStep(createStep, 'SHOW', 'Phát quảng cáo', {
    screen_mode: 'ACTIVE_ADS', content_id: 'ACTIVE_ADS', slide_duration_sec: 30, next_step_id: FLOW_END,
  });
  wf.steps.push(ad);
  const guestStepId = guest ? addGuestSteps(wf, createStep, ad.step_id) : null;
  wf.execution_config.parallel = { ...NEW_PARALLEL, screen_step_id: ad.step_id, guest_step_id: guestStepId };
  return wf;
}

/** Add the standard guest conversation, or remove the steps only the guest branch used. */
export function setGuestBranch(workflow, enabled, createStep) {
  const wf = explicitLinks(workflow);
  const parallel = parallelOf(wf);
  if (!parallel || Boolean(parallel.guest_step_id) === enabled) return wf;
  if (enabled) {
    parallel.guest_step_id = addGuestSteps(wf, createStep, parallel.screen_step_id);
  } else {
    const lanes = laneMap(wf);
    wf.steps = wf.steps.filter((s) => lanes[s.step_id] !== 'guest');
    clearGuest(wf);
  }
  return wf;
}

/** Turn parallel mode off and remove the steps that only the screen lane or guest branch used. */
export function disableParallel(workflow) {
  const wf = explicitLinks(workflow);
  const lanes = laneMap(wf);
  const kept = wf.steps.filter((s) => !['screen', 'guest'].includes(lanes[s.step_id]));
  return { ...wf, steps: kept, execution_config: { ...wf.execution_config, parallel: null } };
}

export function setParallelSetting(workflow, key, value, min, max) {
  const wf = normalized(workflow);
  const parallel = parallelOf(wf);
  const number = Math.round(Number(value));
  if (parallel && value !== '' && Number.isFinite(number)) parallel[key] = Math.min(max, Math.max(min, number));
  return wf;
}

export function removeBatteryBranch(workflow) {
  const wf = normalized(workflow);
  wf.execution_config.event_branches = (wf.execution_config.event_branches || []).filter((b) => b.event !== 'LOW_BATTERY');
  delete wf.execution_config.ui_battery_disconnected;
  return wf;
}
