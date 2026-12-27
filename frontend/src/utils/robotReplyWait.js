// Keep these short lines identical to the backend warmup phrases.
export const WAIT_CUES = {
  'vi-VN': 'Dạ đợi em một tí nhé ạ.',
  'en-US': 'Please wait a moment.',
};
export const WAIT_CUE_DELAY_MS = 1300;

// A spoken wait cue is still part of the pending turn. Only the answer's
// playback callback releases processing and makes its subtitle visible.
export function isRobotProcessing({ currentState, isProcessing, isTranscribing, isSpeechPending }) {
  return Boolean(currentState === 'RT-04' || isProcessing || isTranscribing || isSpeechPending);
}

// One deadline covers both /chat and a separate /tts request for a text-only reply.
export function createReplyWait({ language, timerRef, isCurrent, signal, speak, stop }) {
  const phrase = WAIT_CUES[language];
  const deadline = performance.now() + WAIT_CUE_DELAY_MS;
  let announced = false;

  return async function withWait(result) {
    if (announced || !isCurrent()) return result;
    let started = false;
    let playback;
    const cancel = () => {
      clearTimeout(timer);
      if (timerRef.current === timer) timerRef.current = null;
      if (playback) stop();
    };
    const timer = setTimeout(() => {
      if (!isCurrent() || signal.aborted) return;
      announced = true;
      playback = speak(phrase, language, null, () => {
        if (!isCurrent()) return;
        started = true;
      }).catch(error => {
        if (isCurrent()) console.warn('Could not play the wait cue', error);
      }).finally(() => {
        playback = null;
      });
    }, Math.max(0, deadline - performance.now()));
    timerRef.current = timer;
    signal.addEventListener('abort', cancel, { once: true });
    try {
      return await result;
    } finally {
      clearTimeout(timer);
      if (timerRef.current === timer) timerRef.current = null;
      // Do not hold a ready answer for an announcement that hasn't started playing.
      if (playback && isCurrent()) {
        if (started) await playback;
        else stop();
      }
      signal.removeEventListener('abort', cancel);
    }
  };
}
