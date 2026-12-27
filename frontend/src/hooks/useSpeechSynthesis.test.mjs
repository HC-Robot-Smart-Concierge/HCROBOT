import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { useSpeechSynthesis } from './useSpeechSynthesis';
import { sendChatPrompt } from '../services/aiApi';
import { VOICE_POLICY } from '../utils/voiceCatalogHelpers';

function speechPlayer() {
  let player;
  function TestSpeaker() {
    player = useSpeechSynthesis();
    return null;
  }
  renderToStaticMarkup(React.createElement(TestSpeaker));
  return player;
}

function mockAudio() {
  const audio = {
    duration: 2.5,
    play: vi.fn().mockResolvedValue(undefined),
    pause() {}, load() {}, removeAttribute() {}, setAttribute() {},
  };
  vi.stubGlobal('Audio', function Audio() { return audio; });
  vi.stubGlobal('window', {});
  return audio;
}

const clip = {
  text: 'Please wait a moment.', language: 'en-US', rate: '-15%', voice: 'Trúc Ly',
  provider_used: 'vieneu_cached', voice_policy: VOICE_POLICY, audio_base64: 'SUQz',
};

afterEach(() => vi.unstubAllGlobals());

it('preloads a cue once, then waits for the HTML player to actually play before showing text', async () => {
  const audio = mockAudio();
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => clip });
  vi.stubGlobal('fetch', fetch);
  const player = speechPlayer();
  await player.prepareSpeech(clip.text, clip.language, new AbortController().signal);
  expect(audio.play).not.toHaveBeenCalled();
  const show = vi.fn();
  const playback = player.speak(clip.text, clip.language, null, show);
  await vi.waitFor(() => expect(audio.onplaying).toBeTypeOf('function'));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(show).not.toHaveBeenCalled();
  audio.onplaying();
  expect(show).toHaveBeenCalledOnce();
  audio.onended();
  await playback;
});

it('starts Web Audio before showing the reply and never shows a cancelled reply', async () => {
  mockAudio();
  const order = [];
  const node = { connect() {}, disconnect() {} };
  const source = { ...node, playbackRate: {}, start: () => order.push('start'), stop() {} };
  const context = {
    state: 'running', decodeAudioData: vi.fn().mockResolvedValue({ duration: 2.1 }),
    createBufferSource: () => source, createGain: () => ({ ...node, gain: {} }),
    createDynamicsCompressor: () => ({ ...node, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} }),
  };
  window.AudioContext = function AudioContext() { return context; };
  const player = speechPlayer();
  const show = () => order.push('caption');
  const playback = player.speak(clip.text, clip.language, null, show, clip);
  await vi.waitFor(() => expect(source.onended).toBeTypeOf('function'));
  expect(order).toEqual(['start', 'caption']);
  source.onended();
  await playback;
  const next = player.speak(clip.text, clip.language, null, show, clip);
  player.cancel();
  await next;
  expect(order).toEqual(['start', 'caption']);
});

it('reports playback failure without sending an early start signal', async () => {
  const audio = mockAudio();
  const player = speechPlayer();
  const show = vi.fn();
  const fallback = vi.fn();
  const playback = player.speak(clip.text, clip.language, null, show, clip, null, { onError: fallback });
  await vi.waitFor(() => expect(audio.onerror).toBeTypeOf('function'));
  expect(show).not.toHaveBeenCalled();
  audio.onerror();
  await playback;
  expect(fallback).toHaveBeenCalledOnce();
  expect(show).not.toHaveBeenCalled();
});


it('reuses the fast path MP3 from chat without making a second speech request', async () => {
  mockAudio();
  const ready = { ...clip, text: 'Room service is available.' };
  const fetch = vi.fn().mockResolvedValue({
    ok: true, json: async () => ({ response: ready.text, speech_audio: ready, audio_base64: null }),
  });
  vi.stubGlobal('fetch', fetch);
  const answer = await sendChatPrompt('Room service?', null, 'English');
  const signal = new AbortController().signal;
  const prepared = await speechPlayer().prepareSpeech(answer.response, 'en-US', signal, answer.speech_audio);
  expect(JSON.parse(fetch.mock.calls[0][1].body).audio_mode).toBe('cached');
  expect(answer.audio_base64).toBe(ready.audio_base64);
  expect(prepared).toBe(ready);
  expect(fetch).toHaveBeenCalledOnce();
});

it('returns the menu first on a cold cache and fetches only its missing speech', async () => {
  mockAudio();
  const ready = { ...clip, text: 'The dining menu is open.' };
  const fetch = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({
      action: 'open_food_menu', response: ready.text, speech_audio: { text: ready.text, audio_base64: null },
    }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ready });
  vi.stubGlobal('fetch', fetch);
  const answer = await sendChatPrompt('Can I order food?', null, 'English');
  expect(answer.action).toBe('open_food_menu');
  expect(fetch).toHaveBeenCalledOnce();
  const prepared = await speechPlayer().prepareSpeech(answer.response, 'en-US', new AbortController().signal);
  expect(prepared).toEqual({ ...ready, error_code: null, error_detail: null });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/v1/ai/chat', '/api/v1/ai/tts']);
});
