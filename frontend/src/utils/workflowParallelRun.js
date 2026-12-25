/**
 * Robot-screen decisions for a parallel run. The vehicle lane runs in the ROS worker; the
 * backend streams its phase (ROBOT_RUN_STATUS) and this screen plays the other two lanes.
 */
import { foldText, OUTCOME, resolveNextStepIndex } from './workflowFlow';
import { isExplicitFeedbackRequest, isNoFurtherHelpOrThankYou, shouldInviteServiceFeedback } from './robotFeedbackFlow';
import { isFeedbackWorkflowStep } from './workflowFeedback';

export const RUN_STALE_MS = 25000;
export const GUEST_PING_MS = 3000;
export const MIN_NO_FACE_HOLD_SEC = 300;
const AD_MODES = new Set(['ACTIVE_ADS', 'PROMO_VIDEO', 'PROMO_IMAGE']);
const GOODBYE = /\b(tam biet|hen gap lai|bye|goodbye|ket thuc phien)\b/;
const EXPLICIT_DONE = /^(?:da |vang )?(?:(?:toi|minh|em|anh|chi) )?(?:khong (?:can|muon) (?:em |rora )?(?:ho tro(?: gi)?(?: them| nua)?|gi them|gi nua)|khong con yeu cau gi(?: them| nua)?|no (?:more|further) (?:help|assistance)|i (?:do not|don't) need (?:any )?(?:more|further) (?:help|assistance)|that(?:'s| is) all)(?: (?:a|nhe|cam on|thank you|thanks))*$/;
const DONE = new Set([
  'khong', 'ko', 'thoi', 'khong dau', 'xong roi', 'het roi', 'du roi', 'duoc roi', 'ket thuc',
  'khong can', 'khong can them', 'khong can nua', 'khong can dau', 'khong can gi them', 'khong can gi nua',
  'khong con gi', 'khong con gi nua', 'khong can ho tro', 'khong can ho tro them', 'khong can ho tro nua',
  'khong can ho tro gi them', 'khong can ho tro gi nua',
  'khong co gi nua', 'khong co yeu cau gi them', 'chua can gi them',
  'no', 'nope', 'no more', 'no more help', 'no further assistance', 'nothing', 'nothing else', 'nothing more',
  "that's all", 'thats all', 'that is all', 'all good', 'done', "i'm good", 'im good',
  "don't need anything", 'do not need anything', "i don't need anything else", 'i do not need anything else',
]);
const THANKS = new Set(['cam on', 'cam on em', 'cam on rora', 'cam on robot', 'cam on ban', 'cam on nhieu', 'thank you', 'thanks']);
const LEADING_THANKS = /^(?:cam on(?: em| rora| nhieu)?|thank you|thanks) /;
const TRAILING_THANKS = / (?:cam on(?: em| rora| nhieu)?|thank you|thanks)$/;

export const laneWorkflowId = (runId, lane) => `parallel-${lane}:${runId}`;

export function laneOfWorkflow(workflowId) {
  const match = /^parallel-(screen|guest):/.exec(workflowId || '');
  return match ? match[1] : null;
}

/** COMMUNICATE in the guest branch is handed to the robot's real AI conversation. */
export const isGuestTalkStep = (workflow, step) =>
  laneOfWorkflow(workflow?.id) === 'guest' && step?.type === 'COMMUNICATE';

/** The run this screen should follow, or null when it ended or its status went stale. */
export function activeParallelRun(run, now, lastEngagedAt = 0) {
  if (!run?.parallel) return null;
  // The status socket can drop while the HTTP lease is still being renewed.
  // Bound a full outage by the vehicle's own no-interaction window.
  const holding = run.phase === 'GUEST_HOLD' && !run.guest_done;
  const lastContact = holding ? Math.max(run.received_at, lastEngagedAt) : run.received_at;
  const ttl = holding ? Math.max(MIN_NO_FACE_HOLD_SEC, run.no_interaction_sec || 0) * 1000 : RUN_STALE_MS;
  if (now - lastContact > ttl) return null;
  return run.status === 'RUNNING' && ['MOVING', 'GUEST_HOLD'].includes(run.phase) ? run : null;
}

export function laneWorkflow(run, lane) {
  return {
    id: laneWorkflowId(run.run_id, lane),
    guest_hold_id: lane === 'guest' ? run.guest_hold_id : undefined,
    name: run.workflow_name,
    steps: (lane === 'screen' ? run.screen_steps : run.guest_steps) || [],
  };
}

/** Screen step to resume after a talk: the one the guest branch is wired back to, else the interrupted one. */
export function resumeScreenIndex(run, interrupted, target) {
  const index = (run.screen_steps || []).findIndex((s) => s.step_id === target);
  return index < 0 ? interrupted : index;
}

export function guestReturnStepId(steps, index, outcome) {
  const step = steps[index];
  if (step?.type === 'COMMUNICATE' && outcome?.type === OUTCOME.SKIP_FEEDBACK) {
    if (step.params?.skip_feedback_next_step_id) return step.params?.skip_feedback_return_step_id;
    const following = steps[resolveNextStepIndex(steps, index)];
    if (isFeedbackWorkflowStep(following)) return undefined;
  }
  return step?.params?.return_step_id;
}

export function isAdStep(step) {
  if (step?.type !== 'SHOW') return false;
  const p = step.params || {};
  return AD_MODES.has(p.screen_mode) || Boolean(p.media_url) || ['VIDEO', 'IMAGE'].includes(p.media_type);
}

/** Ads stay up through speech and waits; another SHOW screen (e.g. a menu) replaces them. */
export const showsAds = (phase, step) => phase === 'MOVING' && (step?.type !== 'SHOW' || isAdStep(step));

export function adPlaylist(step, activeAds) {
  const p = step?.type === 'SHOW' ? step.params || {} : {};
  if (!p.media_url) return activeAds;
  const video = p.media_type === 'VIDEO' || p.screen_mode === 'PROMO_VIDEO' || /\.(mp4|webm|ogg)$/i.test(p.media_url);
  return [{
    id: step.step_id, title: step.title, media_url: p.media_url, media_type: video ? 'VIDEO' : 'IMAGE',
    duration_seconds: Number(p.slide_duration_sec) || 10,
  }];
}

/** What the screen must do next. It never interrupts a workflow that is not one of its lanes. */
export function nextLaneAction({ phase, isRunning, lane, guestStarted, doneReported, canStart }) {
  if (!phase) return lane ? 'STOP' : 'NONE';
  if (phase === 'MOVING') {
    // Low battery blocks new lanes, but the talk must still close when the vehicle moves on.
    if (lane === 'guest' && !canStart) return 'STOP';
    if (lane === 'screen' || (isRunning && lane !== 'guest') || !canStart) return 'NONE';
    return 'START_SCREEN';
  }
  if (lane === 'guest' || (isRunning && lane !== 'screen')) return 'NONE';
  if (guestStarted) return !isRunning && !doneReported ? 'REPORT_DONE' : 'NONE';
  return canStart ? 'START_GUEST' : 'NONE';
}

export function guestTalkReply(text, awaitingFollowUp) {
  if (String(text).trim().endsWith('?')) return null;
  const heard = foldText(text).replace(/’/g, "'").replace(/[.,!?:;]+/g, ' ').replace(/\s+/g, ' ').trim();
  const content = heard.replace(/^(?:da|vang|ok) /, '').replace(/ (?:a|nhe)$/, '');
  const answer = content.replace(GOODBYE, '').trim()
    .replace(LEADING_THANKS, '').replace(TRAILING_THANKS, '').replace(/ (?:a|nhe)$/, '')
    .replace(/^(?:toi|minh|em|anh|chi) (?=khong\b)/, '');
  const declined = DONE.has(answer);
  if (declined && awaitingFollowUp) return 'done';
  if (GOODBYE.test(content) && isNoFurtherHelpOrThankYou(text)) return 'leave';
  return declined || THANKS.has(content) ? 'ask' : null;
}

export function guestTalkEndIntent(text) {
  if (isExplicitFeedbackRequest(text)) return 'feedback';
  if (!isNoFurtherHelpOrThankYou(text) || String(text).trim().endsWith('?')) return null;
  const heard = foldText(text).replace(/[.,!?:;]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/\bthe nao(?: (?:a|nhe|vay))?$/.test(heard)) return null;
  if (GOODBYE.test(heard)) return 'leave';
  return 'done';
}

export function resolveGuestTalkIntent(text, awaitingFollowUp) {
  const fallbackIntent = guestTalkEndIntent(text);
  if (fallbackIntent === 'feedback' || fallbackIntent === 'leave') return fallbackIntent;
  const heard = foldText(text).replace(/’/g, "'").replace(/[.,!?:;]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!String(text).trim().endsWith('?') && EXPLICIT_DONE.test(heard)) return 'done';
  return guestTalkReply(text, awaitingFollowUp)
    ?? (fallbackIntent === 'done' && !awaitingFollowUp ? 'ask' : fallbackIntent);
}

export function guestTalkExit(steps, index, intent, completedRoomService) {
  const feedbackIndex = resolveNextStepIndex(steps, index);
  const forward = steps[feedbackIndex];
  const feedback = isFeedbackWorkflowStep(forward) ? forward : null;
  const inviteFeedback = Boolean(
    feedback && (intent === 'feedback' || shouldInviteServiceFeedback(intent, completedRoomService)),
  );
  const outcome = { type: inviteFeedback ? OUTCOME.DONE : OUTCOME.SKIP_FEEDBACK };
  const closing = steps[inviteFeedback
    ? resolveNextStepIndex(steps, feedbackIndex)
    : resolveNextStepIndex(steps, index, outcome)];
  const hasClosingSpeech = closing?.type === 'SPEAK' && Boolean(
    (closing.params?.speech_text || closing.params?.text)?.trim(),
  );
  return {
    outcome,
    speech: inviteFeedback ? 'invite' : intent !== 'idle' && !hasClosingSpeech ? 'goodbye' : null,
    wrapUpSteps: [
      ...(inviteFeedback ? [feedback.step_id] : []),
      ...(hasClosingSpeech ? [closing.step_id] : []),
    ],
  };
}
