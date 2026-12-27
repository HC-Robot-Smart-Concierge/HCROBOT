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
  let started = false;
  let playback;

  const stopCue = () => { if (playback) stop(); };
  const announce = () => {
    if (!isCurrent() || signal.aborted) return;
    announced = true;
    signal.addEventListener('abort', stopCue, { once: true });
    playback = speak(phrase, language, null, () => {
      if (isCurrent()) started = true;
    }).catch(error => {
      if (isCurrent()) console.warn('Could not play the wait cue', error);
    }).finally(() => {
      playback = null;
      signal.removeEventListener('abort', stopCue);
    });
  };

  return async function withWait(result, { chat = false } = {}) {
    if (!isCurrent()) return result;
    const timer = announced ? null : setTimeout(announce, Math.max(0, deadline - performance.now()));
    if (timer !== null) timerRef.current = timer;
    const clearTimer = () => {
      clearTimeout(timer);
      if (timerRef.current === timer) timerRef.current = null;
    };
    signal.addEventListener('abort', clearTimer, { once: true });
    let preparingSpeech = false;
    try {
      const value = await result;
      // Let plain text replies reach prepareSpeech while the cue is audible.
      // Menu, map and other UI handoffs still finish the cue before switching.
      preparingSpeech = chat && value?.response && !value.audio_base64 &&
        (!value.action || value.action === 'none' || value.action === 'conversation') &&
        !value.trigger_menu && !value.trigger_video_call && !value.require_room_pin && !value.destination_key;
      return value;
    } finally {
      clearTimer();
      signal.removeEventListener('abort', clearTimer);
      // Do not hold a ready answer for an announcement that hasn't started playing.
      if (!preparingSpeech && playback && isCurrent()) {
        if (started) await playback;
        else stop();
      }
    }
  };
}
