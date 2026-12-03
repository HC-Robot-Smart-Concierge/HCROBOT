import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { publishSimulationScreen } from '../../../../services/workflowSimulationApi';
import { getChoiceTimeoutSec, OUTCOME, reachesWiredEnd, resolveNextStepIndex } from '../../../../utils/workflowFlow';
import { laneMembers, parallelOf } from '../../../../utils/workflowLanes';
import { chargingFarewellStep, isGuestConversationStep, workflowSpeechLanguage } from '../../../../utils/workflowSpeech';

const DISPLAY_TYPES = new Set(['SHOW', 'RECOMMEND', 'GREET', 'SPEAK', 'LISTEN', 'COMMUNICATE', 'CHOICE', 'CREATE_REQUEST', 'FEEDBACK']);

export function hasSimulatorScreenStep(step) {
  if (DISPLAY_TYPES.has(step?.type)) return true;
  if (step?.type !== 'MOVE') return false;
  const p = step.params || {};
  return Boolean(p.media_url || p.show_media_on_move || ['MAP_WAYFINDING', 'SHOW_QR_NAVIGATION'].includes(p.screen_mode));
}

function secondsFor(step) {
  const p = step.params || {};
  switch (step.type) {
    case 'CHOICE': return getChoiceTimeoutSec(step);
    case 'SHOW': return Number(p.slide_duration_sec) || 10;
    case 'WAIT': return Number(p.duration_sec) || 5;
    case 'COMMUNICATE':
    case 'LISTEN': return Number(p.silence_timeout_sec) || 8;
    case 'RECOMMEND': return 10;
    default: return Number(p.duration_sec) || 4;
  }
}

export function useSimulatorParallelScreen(workflow, enabled, runId, paused, guestPresent, language) {
  const lanes = useMemo(() => {
    const parallel = enabled && parallelOf(workflow);
    if (!parallel) return null;
    const members = laneMembers(workflow);
    return {
      steps: workflow.steps,
      screen: new Set(members.screen),
      guest: new Set(members.guest),
      screenStart: workflow.steps.findIndex((step) => step.step_id === parallel.screen_step_id),
      guestStart: workflow.steps.findIndex((step) => step.step_id === parallel.guest_step_id),
    };
  }, [workflow, enabled]);
  const [screenCursor, setScreenCursor] = useState({ index: -1, visit: 0 });
  const [guestCursor, setGuestCursor] = useState(null);
  const handledGuest = useRef(false);
  const screenStep = lanes?.steps[screenCursor.index];
  const farewellStep = useMemo(() => chargingFarewellStep(workflowSpeechLanguage(null, language)), [language]);
  const guestStep = guestCursor?.closing ? farewellStep : guestCursor && lanes?.steps[guestCursor.index];

  useEffect(() => {
    setScreenCursor({ index: lanes?.screenStart ?? -1, visit: 0 });
    setGuestCursor(null);
    handledGuest.current = false;
  }, [runId, lanes]);

  useEffect(() => {
    if (!guestPresent) {
      handledGuest.current = false;
      setGuestCursor(null);
    } else if (!paused && lanes?.guestStart >= 0 && !handledGuest.current) {
      handledGuest.current = true;
      setGuestCursor({ index: lanes.guestStart, visit: 0 });
    }
  }, [guestPresent, lanes, paused]);

  const advanceGuest = useCallback((outcome) => {
    setGuestCursor((cursor) => {
      if (!cursor || !lanes || cursor.closing) return null;
      const index = resolveNextStepIndex(lanes.steps, cursor.index, outcome);
      const hadConversation = cursor.hadConversation || isGuestConversationStep(lanes.steps[cursor.index]);
      if (lanes.guest.has(lanes.steps[index]?.step_id)) {
        return { index, visit: cursor.visit + 1, hadConversation };
      }
      return hadConversation && reachesWiredEnd(lanes.steps, cursor.index, outcome)
        ? { closing: true, visit: cursor.visit + 1 } : null;
    });
  }, [lanes]);

  useEffect(() => {
    if (!screenStep || paused || guestStep) return undefined;
    const timer = setTimeout(() => {
      const index = resolveNextStepIndex(lanes.steps, screenCursor.index);
      // A final SHOW stays visible until the vehicle run ends or a guest arrives.
      if (lanes.screen.has(lanes.steps[index]?.step_id)) setScreenCursor({ index, visit: screenCursor.visit + 1 });
    }, Math.max(1, secondsFor(screenStep)) * 1000);
    return () => clearTimeout(timer);
  }, [lanes, screenCursor, screenStep, paused, guestStep]);

  useEffect(() => {
    if (!guestStep || paused) return undefined;
    const timer = setTimeout(
      () => advanceGuest(guestStep.type === 'CHOICE' ? { type: OUTCOME.TIMEOUT } : undefined),
      Math.max(1, secondsFor(guestStep)) * 1000,
    );
    return () => clearTimeout(timer);
  }, [guestCursor, guestStep, paused, advanceGuest]);

  return {
    parallel: Boolean(lanes),
    step: guestStep || screenStep,
    cue: guestStep ? `guest:${guestCursor.visit}` : `screen:${screenCursor.visit}`,
    guestStep,
    advanceGuest,
  };
}

export function usePublishSimulatorScreen(sessionId, step, cue, paused) {
  const [delivery, setDelivery] = useState({ ready: false, viewers: null, error: '' });
  const revision = useRef(0);
  useEffect(() => {
    if (!sessionId) return undefined;
    setDelivery({ ready: false, viewers: null, error: '' });
    return () => {
      publishSimulationScreen(sessionId, { revision: ++revision.current }, { keepalive: true }).catch(() => {});
    };
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return undefined;
    const controller = new AbortController();
    const frame = {
      revision: ++revision.current,
      cue,
      paused,
      step: hasSimulatorScreenStep(step)
        ? { step_id: step.step_id, type: step.type, params: step.params }
        : null,
    };
    let timer;
    async function send() {
      try {
        const viewers = await publishSimulationScreen(sessionId, frame, { signal: controller.signal });
        if (!controller.signal.aborted) setDelivery({ ready: true, viewers, error: '' });
      } catch (err) {
        if (!controller.signal.aborted) setDelivery({ ready: false, viewers: null, error: err.message });
      }
      if (!controller.signal.aborted) timer = setTimeout(send, 2500);
    }
    send();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [sessionId, step, cue, paused]);
  return delivery;
}
