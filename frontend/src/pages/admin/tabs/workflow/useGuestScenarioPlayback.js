import { useEffect, useRef, useState } from 'react';
import { getChoiceOptions, OUTCOME } from '../../../../utils/workflowFlow';

function readingTime(line, language) {
  const words = line.text?.trim().split(/\s+/).length || 0;
  const perWord = language === 'VI' ? 270 : 380;
  return Math.max(1600, 650 + words * perWord);
}

export function guestPlaybackPlan(step, language, override) {
  const { guest_scene: scene, guest_conversation: conversation = {}, timeout_sec: timeout } = step.params;
  const en = language !== 'VI';
  const choices = getChoiceOptions(step);
  const isChoice = step.type === 'CHOICE';
  const mainTime = readingTime(scene, language);
  const choiceTime = Math.max(5000, mainTime + 1600);
  const timeoutMs = Number(timeout) * 1000;
  const timesOut = timeoutMs > 0 && timeoutMs < choiceTime;
  const demoChoice = choices.find((option) => option.id === 'concierge') || choices[0];
  const outcome = override || (isChoice
    ? timesOut || !demoChoice ? { type: OUTCOME.TIMEOUT } : { type: OUTCOME.CHOSEN, optionId: demoChoice.id }
    : { type: OUTCOME.DONE });
  const branch = {
    [OUTCOME.CHOSEN]: `option:${outcome.optionId}`,
    [OUTCOME.TIMEOUT]: 'timeout',
    [OUTCOME.CANCEL]: 'cancel',
    [OUTCOME.DONE]: 'next',
  }[outcome.type];

  const main = { ...scene, room: undefined, pin: undefined, rating: undefined, main: true,
    duration: isChoice ? (timesOut ? timeoutMs : choiceTime) : mainTime };
  const response = isChoice ? {
    actor: outcome.type === OUTCOME.TIMEOUT ? 'system' : 'guest',
    text: outcome.type === OUTCOME.CHOSEN ? choices.find((option) => option.id === outcome.optionId)?.label
      : outcome.type === OUTCOME.TIMEOUT ? (en ? 'The selection timed out.' : 'Đã hết thời gian chờ chọn.')
        : (en ? 'I would like to cancel.' : 'Tôi muốn hủy.'),
  } : scene.pin ? {
    actor: 'guest', pin: scene.pin,
    text: en ? 'The guest enters the demo PIN.' : 'Khách nhập mã PIN mô phỏng.',
  } : scene.rating ? {
    actor: 'guest', rating: true,
    text: en ? 'The guest rates the experience.' : 'Khách đánh giá trải nghiệm.',
  } : scene.room ? {
    actor: 'guest', room: scene.room,
    text: en ? 'The guest enters their room number.' : 'Khách nhập số phòng.',
  } : null;
  const before = conversation.before || [];
  const after = conversation.next || [];
  const branchLines = isChoice ? conversation[branch] || [] : [];
  const moments = [...before, main, ...(response ? [response] : []), ...after, ...branchLines]
    .map((line) => ({ ...line, duration: line.duration ?? readingTime(line, language) }));
  return { moments, mainIndex: before.length, outcome, choices };
}

export function useGuestScenarioPlayback({ step, runKey, paused, language, speakRef, stopSpeakingRef, guestApproachingRef, onFinish, onProgress }) {
  const session = useRef(null);
  const [view, setView] = useState(null);

  useEffect(() => {
    if (!step) {
      session.current = null;
      return;
    }
    if (session.current?.key !== runKey || session.current.step !== step) {
      session.current = { key: runKey, step, plan: guestPlaybackPlan(step, language), index: 0, elapsed: 0, ended: false };
      onProgress(0);
    }
    const current = session.current;
    let speechDone = true;
    const showMoment = () => {
      setView({ key: runKey, step, ...current.plan, index: current.index });
      const line = current.plan.moments[current.index];
      speechDone = paused || line.actor !== 'robot' || !speakRef.current;
      if (!speechDone) {
        speakRef.current(line.text, language === 'VI' ? 'vi-VN' : 'en-US', () => { speechDone = true; });
      }
    };
    showMoment();
    if (paused) return;

    let previous = performance.now();
    let shownIndex = current.index;
    const timer = setInterval(() => {
      if (current.ended) return;
      const now = performance.now();
      current.elapsed += Math.min(200, now - previous);
      previous = now;
      const { moments, outcome } = current.plan;
      const duration = moments[current.index].duration;
      const extension = !speechDone && step.type !== 'CHOICE' ? 4500 : 0;
      const waitingForArrival = moments[current.index].activity === 'approaching' && guestApproachingRef.current;
      if (current.elapsed >= duration + extension && !waitingForArrival) {
        current.elapsed = 0;
        current.index++;
        if (current.index === moments.length) {
          current.ended = true;
          clearInterval(timer);
          onFinish(outcome);
          return;
        }
      }
      if (current.index !== shownIndex) {
        stopSpeakingRef.current?.();
        shownIndex = current.index;
        showMoment();
      }
      const before = moments.slice(0, current.index).reduce((sum, line) => sum + line.duration, 0);
      const total = moments.reduce((sum, line) => sum + line.duration, 0);
      onProgress(Math.min(99, Math.round((before + Math.min(current.elapsed, moments[current.index].duration)) * 100 / total)));
    }, 80);
    return () => {
      clearInterval(timer);
      stopSpeakingRef.current?.();
    };
  }, [step, runKey, paused, language, speakRef, stopSpeakingRef, guestApproachingRef, onFinish, onProgress]);

  const choose = (outcome) => {
    const current = session.current;
    if (paused || current?.key !== runKey || current.ended || step.type !== 'CHOICE' ||
        current.index !== current.plan.mainIndex) return;
    current.plan = guestPlaybackPlan(step, language, outcome);
    current.index++;
    current.elapsed = 0;
    setView({ key: runKey, step, ...current.plan, index: current.index });
    stopSpeakingRef.current?.();
  };
  const skip = () => {
    const current = session.current;
    if (current?.key !== runKey || current.ended) return;
    current.ended = true;
    onFinish(current.plan.outcome);
  };
  return { view: view?.key === runKey && view.step === step ? view : null, choose, skip };
}
