import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createGuestReporter, reportGuest } from '../services/robotRunApi';
import {
  GUEST_PING_MS, MIN_NO_FACE_HOLD_SEC, activeParallelRun, adPlaylist, guestReturnStepId, isGuestTalkStep, laneOfWorkflow, laneWorkflow, laneWorkflowId, nextLaneAction, resumeScreenIndex, showsAds,
} from '../utils/workflowParallelRun';

const NEW_HOLD = Object.freeze({ started: false, done: false });
const CAMERA_SAMPLE_MAX_AGE_MS = 3000;
export { MIN_NO_FACE_HOLD_SEC };

export function buildGuestCameraSample(runId, { present, status }, source, at) {
  return status === 'ready' && runId ? { runId, present, at, source } : null;
}

/**
 * Plays the screen lane and guest branch of a parallel run through the normal workflow runner.
 * If this screen closes or loses the backend, the vehicle's own timeout lets it continue.
 */
export function useParallelWorkflowRun({
  activeWorkflow, activeStep, isWorkflowRunning, currentStepIndex, stepRun,
  startWorkflow, stopWorkflow, canStart, busy, activeAds, lastInteractionRef,
  onEnterPatrol, onBeginTalk, onEndTalk, onIdleTalk,
}) {
  const [run, setRun] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const holdRef = useRef({ ...NEW_HOLD });
  const reporterRef = useRef(null);
  const lastEngagedAtRef = useRef(0);
  const checkpointRef = useRef(0);
  const previousRef = useRef({ phase: null, runId: null });
  const cameraSampleRef = useRef(null);
  const cameraVisitRef = useRef(null);
  const lastFaceSeenAtRef = useRef(0);

  const current = activeParallelRun(run, now, lastEngagedAtRef.current);
  const phase = current?.phase || null;
  const runId = current?.run_id || null;
  const robotId = current?.robot_id;
  const holdId = current?.guest_hold_id;
  const serverDone = phase === 'GUEST_HOLD' && current.guest_done === true;
  const lane = isWorkflowRunning ? laneOfWorkflow(activeWorkflow?.id) : null;
  const guestSourceStepId = phase === 'MOVING' && lane === 'screen'
    && activeWorkflow.id === laneWorkflowId(current.run_id, 'screen')
    && current.guest_source_step_ids?.includes(activeStep?.step_id) ? activeStep.step_id : null;
  const talkStep = phase === 'GUEST_HOLD' && !serverDone && isWorkflowRunning
    && activeWorkflow?.id === laneWorkflowId(runId, 'guest') && activeWorkflow.guest_hold_id === holdId
    && isGuestTalkStep(activeWorkflow, activeStep) ? activeStep : null;
  const isTalking = Boolean(talkStep);

  // Timers and late callbacks always read the newest values without restarting.
  const latest = useRef({});
  latest.current = {
    run, current, phase, lane, isTalking, busy, canStart, onEnterPatrol, onBeginTalk, onEndTalk, onIdleTalk,
    guestSourceStepId,
  };

  const handleRunStatus = useCallback((payload) => {
    if (!payload?.parallel) return;
    const at = Date.now();
    setRun((previous) => {
      if (previous && previous.run_id === payload.run_id) {
        if (previous.status_seq >= payload.status_seq) return previous;
        // A socket update sent before our HTTP ACK cannot reopen a completed stop.
        if (previous.guest_done && previous.guest_hold_id && previous.guest_hold_id === payload.guest_hold_id
          && payload.phase === 'GUEST_HOLD' && !payload.guest_done) return previous;
      }
      return { ...payload, received_at: at };
    });
    setNow(at);
  }, []);

  const updateGuestCamera = useCallback((runId, { present, status }, source) => {
    const at = Date.now();
    cameraSampleRef.current = buildGuestCameraSample(runId, { present, status }, source, at);
    if (cameraSampleRef.current?.present) {
      lastFaceSeenAtRef.current = at;
    }
  }, []);

  useEffect(() => {
    lastEngagedAtRef.current = 0;
    if (phase !== 'GUEST_HOLD' || serverDone) return undefined;
    const reporter = createGuestReporter(
      { run_id: runId, robot_id: robotId, guest_hold_id: holdId },
      (state) => {
        const at = Date.now();
        if (state === 'ENGAGED') {
          lastEngagedAtRef.current = at;
          return;
        }
        setRun((prev) => prev?.run_id === runId && prev.phase === 'GUEST_HOLD' && prev.guest_hold_id === holdId
          ? { ...prev, guest_done: true, received_at: at } : prev);
      },
    );
    reporterRef.current = reporter;
    return () => {
      reporter.dispose();
      reporterRef.current = null;
    };
  }, [runId, robotId, phase, holdId, serverDone]);

  useEffect(() => {
    const previous = previousRef.current;
    const replaced = previous.runId !== runId || previous.holdId !== holdId;
    if (previous.phase === 'GUEST_HOLD' && (phase !== 'GUEST_HOLD' || replaced)) {
      if (!holdRef.current.done) latest.current.onEndTalk?.();
      holdRef.current = { ...NEW_HOLD };
      if (cameraVisitRef.current && current) {
        cameraVisitRef.current.cooldownUntil = Date.now() + (current.cooldown_sec ?? 30) * 1000;
      }
    }
    if (runId !== previous.runId) {
      checkpointRef.current = 0;
      holdRef.current = { ...NEW_HOLD };
      cameraVisitRef.current = runId ? { runId, sent: false, requesting: false, cooldownUntil: 0 } : null;
      if (runId) latest.current.onEnterPatrol?.();
    }
    if (phase === 'GUEST_HOLD' && (previous.phase !== phase || replaced) && cameraVisitRef.current) {
      cameraVisitRef.current.sent = true;
      lastFaceSeenAtRef.current = Date.now();
    }
    previousRef.current = { phase, runId, holdId };
    const hold = holdRef.current;
    // A reconnect can skip MOVING entirely or see a completed hold during the departure delay.
    if (serverDone) {
      if (hold.started && !hold.done) latest.current.onEndTalk?.();
      hold.done = true;
      if (lane === 'guest') stopWorkflow();
      return;
    }
    if (replaced && lane === 'guest' && phase === 'GUEST_HOLD') {
      stopWorkflow();
      return;
    }
    const action = nextLaneAction({
      phase, isRunning: isWorkflowRunning, lane, guestStarted: hold.started, doneReported: hold.done, canStart,
    });
    if (action === 'STOP') {
      stopWorkflow();
    } else if (action === 'START_SCREEN') {
      const index = checkpointRef.current;
      checkpointRef.current = 0;
      startWorkflow(laneWorkflow(current, 'screen'), index);
    } else if (action === 'START_GUEST') {
      if (lane === 'screen') checkpointRef.current = currentStepIndex;
      hold.started = true;
      startWorkflow(laneWorkflow(current, 'guest'));
    } else if (action === 'REPORT_DONE') {
      hold.done = true;
      latest.current.onEndTalk?.();
      reporterRef.current?.finish();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, phase, holdId, serverDone, isWorkflowRunning, activeWorkflow?.id, canStart]);

  useEffect(() => {
    if (talkStep) latest.current.onBeginTalk?.(talkStep);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [talkStep?.step_id, stepRun]);

  const hasRun = Boolean(run);
  useEffect(() => {
    if (!hasRun) return undefined;
    let lastPing = 0;
    const checkCameraGuest = (state, at) => {
      const visit = cameraVisitRef.current;
      const sample = cameraSampleRef.current;
      if (!visit || visit.runId !== state.current?.run_id || sample?.runId !== visit.runId
        || at - sample.at > CAMERA_SAMPLE_MAX_AGE_MS) return;
      if (!sample.present) {
        visit.sent = false;
        return;
      }
      if (!state.guestSourceStepId || !state.canStart || state.busy || visit.sent
        || visit.requesting || at < visit.cooldownUntil) return;
      visit.requesting = true;
      reportGuest('REQUEST', 0, state.current.robot_id, {
        run_id: visit.runId, source: sample.source, step_id: state.guestSourceStepId,
      })
        .then((response) => { visit.sent ||= response.accepted === true; })
        .catch(() => {})
        .finally(() => { visit.requesting = false; });
    };
    const timer = setInterval(() => {
      const state = latest.current;
      const at = Date.now();
      // Re-render only when the status goes stale, not on every tick of this large page.
      if (!activeParallelRun(state.run, at, lastEngagedAtRef.current)) {
        if (state.current) setNow(at);
        return;
      }
      checkCameraGuest(state, at);
      if (state.phase === 'GUEST_HOLD' && (state.lane === 'guest' || state.busy) && !holdRef.current.done && at - lastPing >= GUEST_PING_MS) {
        lastPing = at;
        // Keep the vehicle paused through closing speech, active calls/modals, and remaining guest steps.
        reporterRef.current?.engage();
      }
      // Keep the interaction clock fresh while any call, modal, speech, escort, or visible guest face is active.
      const faceVisible = Boolean(
        cameraSampleRef.current &&
        cameraSampleRef.current.runId === state.current?.run_id &&
        cameraSampleRef.current.present &&
        at - cameraSampleRef.current.at <= CAMERA_SAMPLE_MAX_AGE_MS
      );
      if (state.isTalking && (state.busy || faceVisible) && lastInteractionRef) {
        lastInteractionRef.current = at;
      }
      const lastSeenOrActiveAt = Math.max(lastInteractionRef?.current || 0, lastFaceSeenAtRef.current || 0) || at;
      const idleMs = state.isTalking && !state.busy && !faceVisible ? Math.max(0, at - lastSeenOrActiveAt) : 0;
      const limitMs = Math.max(MIN_NO_FACE_HOLD_SEC, state.current?.no_interaction_sec ?? MIN_NO_FACE_HOLD_SEC) * 1000;
      if (state.isTalking && !state.busy && !faceVisible && idleMs >= limitMs) state.onIdleTalk?.();
    }, 1000);
    return () => clearInterval(timer);
  }, [hasRun, lastInteractionRef]);

  const requestGuest = useCallback(() => {
    const state = latest.current;
    if (!state.canStart || !state.guestSourceStepId) return;
    reportGuest('REQUEST', 0, state.current.robot_id, {
      run_id: state.current.run_id, step_id: state.guestSourceStepId,
    }).catch(() => {});
  }, []);
  const recordGuestReturn = useCallback((workflowId, steps, index, outcome) => {
    const activeRun = latest.current.current;
    if (!activeRun || workflowId !== laneWorkflowId(activeRun.run_id, 'guest')) return;
    checkpointRef.current = resumeScreenIndex(activeRun, checkpointRef.current, guestReturnStepId(steps, index, outcome));
  }, []);

  const playlistStep = lane === 'screen' ? activeStep : null;
  const ads = useMemo(() => adPlaylist(playlistStep, activeAds),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [playlistStep?.step_id, activeAds]);

  return {
    active: Boolean(current), phase, lane, isTalking,
    runId: current?.run_id,
    hasGuestLane: Boolean(current?.guest_steps?.length),
    workflowId: current?.workflow_id, workflowName: current?.workflow_name,
    showAds: Boolean(current) && showsAds(phase, playlistStep),
    ads, handleRunStatus, requestGuest, updateGuestCamera, recordGuestReturn,
  };
}
