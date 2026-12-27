import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReplyWait, WAIT_CUES, WAIT_CUE_DELAY_MS } from './robotReplyWait';
import { workflowSpeechRate } from './workflowSpeech';
import { sentenceOffsets } from '../hooks/useSpeechCaption';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { resolve, promise };
}

function turn(language = 'vi-VN') {
  const controller = new AbortController();
  const audio = deferred();
  const speak = vi.fn(() => audio.promise);
  const stop = vi.fn(() => audio.resolve());
  const setCaption = vi.fn();
  const timerRef = { current: null };
  const withWait = createReplyWait({
    language, timerRef, speak, stop, setCaption, signal: controller.signal,
    isCurrent: () => !controller.signal.aborted,
  });
  return { withWait, speak, stop, audio, controller, timerRef, setCaption };
}

describe('robot waiting speech', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
  afterEach(() => vi.useRealTimers());

  it('skips the cue for a fast reply and leaves no timer', async () => {
    const t = turn();
    expect(await t.withWait(Promise.resolve('answer'))).toBe('answer');
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.speak).not.toHaveBeenCalled();
    expect(t.timerRef.current).toBeNull();
  });

  it.each(['vi-VN', 'en-US'])('plays the %s wait cue without captions and finishes before answering', async language => {
    const t = turn(language);
    const response = deferred();
    const done = vi.fn();
    const answer = t.withWait(response.promise).then(done);
    await vi.advanceTimersByTimeAsync(WAIT_CUE_DELAY_MS);
    expect(t.speak).toHaveBeenCalledWith(WAIT_CUES[language], language, null, expect.any(Function));
    expect(t.setCaption).not.toHaveBeenCalled();
    t.speak.mock.calls[0][3]();
    expect(t.setCaption).not.toHaveBeenCalled();
    response.resolve('answer');
    await vi.advanceTimersByTimeAsync(5);
    expect(done).not.toHaveBeenCalled();
    expect(t.stop).not.toHaveBeenCalled();
    t.audio.resolve();
    await answer;
    expect(t.setCaption).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledWith('answer');
    await t.withWait(Promise.resolve('mp3'));
    expect(t.speak).toHaveBeenCalledTimes(1);
  });

  it('counts the time spent in chat toward waiting for an uncached MP3', async () => {
    const t = turn();
    const chat = deferred();
    const result = t.withWait(chat.promise);
    await vi.advanceTimersByTimeAsync(900);
    chat.resolve('text');
    await result;
    const mp3 = deferred();
    const reply = t.withWait(mp3.promise);
    await vi.advanceTimersByTimeAsync(WAIT_CUE_DELAY_MS - 901);
    expect(t.speak).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.speak).toHaveBeenCalledOnce();
    t.speak.mock.calls[0][3]();
    t.audio.resolve();
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.setCaption).not.toHaveBeenCalled();
    expect(t.speak).toHaveBeenCalledOnce();
    mp3.resolve('audio');
    expect(await reply).toBe('audio');
  });

  it('prepares a cold chat reply during the cue but never speaks both at once', async () => {
    const t = turn('en-US');
    const chat = deferred();
    const mp3 = deferred();
    const prepare = vi.fn(() => t.withWait(mp3.promise));
    const play = vi.fn();
    const reply = t.withWait(chat.promise, { chat: true }).then(prepare).then(play);
    await vi.advanceTimersByTimeAsync(WAIT_CUE_DELAY_MS);
    t.speak.mock.calls[0][3]();
    chat.resolve({ response: 'Our address is…', action: 'none', audio_base64: null });
    await vi.advanceTimersByTimeAsync(1);
    expect(prepare).toHaveBeenCalledOnce();
    mp3.resolve('answer');
    await vi.advanceTimersByTimeAsync(1);
    expect(play).not.toHaveBeenCalled();
    expect(t.stop).not.toHaveBeenCalled();
    t.audio.resolve();
    await reply;
    expect(play).toHaveBeenCalledWith('answer');
    expect(t.speak).toHaveBeenCalledOnce();
    expect(t.timerRef.current).toBeNull();
  });

  it.each([
    { response: 'Cached answer', audio_base64: 'SUQz' },
    { response: 'Open menu', action: 'open_food_menu', trigger_menu: 'food_menu' },
    { response: 'See map', destination_key: 'front_desk' },
  ])('finishes an audible cue before handing off $response', async value => {
    const t = turn();
    const chat = deferred();
    const handoff = vi.fn();
    const done = t.withWait(chat.promise, { chat: true }).then(handoff);
    await vi.advanceTimersByTimeAsync(WAIT_CUE_DELAY_MS);
    t.speak.mock.calls[0][3]();
    chat.resolve(value);
    await vi.advanceTimersByTimeAsync(1);
    expect(handoff).not.toHaveBeenCalled();
    t.audio.resolve();
    await done;
    expect(handoff).toHaveBeenCalledWith(value);
  });

  it('cancels the cue during overlapping preparation, without starting a second cue', async () => {
    const t = turn();
    const chat = deferred();
    const response = t.withWait(chat.promise, { chat: true });
    await vi.advanceTimersByTimeAsync(WAIT_CUE_DELAY_MS);
    t.speak.mock.calls[0][3]();
    chat.resolve({ response: 'Reply', action: 'conversation' });
    await response;
    const mp3 = deferred();
    const prepared = t.withWait(mp3.promise);
    t.controller.abort();
    mp3.resolve('cancelled');
    await prepared;
    expect(t.stop).toHaveBeenCalledOnce();
    expect(t.speak).toHaveBeenCalledOnce();
  });

  it('cancels a still-unheard cue when the reply becomes playable', async () => {
    const t = turn();
    const response = deferred();
    const result = t.withWait(response.promise);
    await vi.advanceTimersByTimeAsync(WAIT_CUE_DELAY_MS);
    response.resolve('ready');
    expect(await result).toBe('ready');
    expect(t.setCaption).not.toHaveBeenCalled();
    expect(t.stop).toHaveBeenCalledOnce();
  });

  it('cancels pending speech when the guest interrupts', async () => {
    const t = turn();
    const response = deferred();
    const result = t.withWait(response.promise);
    await vi.advanceTimersByTimeAsync(WAIT_CUE_DELAY_MS);
    t.controller.abort();
    expect(t.stop).toHaveBeenCalledOnce();
    t.speak.mock.calls[0][3]();
    expect(t.setCaption).not.toHaveBeenCalled();
    response.resolve('aborted');
    await result;
  });
});

it('scales sentence changes with the actual playback duration', () => {
  const sentences = ['One moment.', 'Your room is ready now.'];
  expect(sentenceOffsets(sentences, 4500)).toEqual([0, 1500]);
  expect(sentenceOffsets(sentences, 5400)).toEqual([0, 1800]);
});

it('keeps the configured robot rate for ordinary workflow steps and respects explicit overrides', () => {
  expect(workflowSpeechRate()).toBeNull();
  expect(workflowSpeechRate({ voice_speed: 1 })).toBeNull();
  expect(workflowSpeechRate({ voice_speed: '0.75' })).toBe(0.75);
});
