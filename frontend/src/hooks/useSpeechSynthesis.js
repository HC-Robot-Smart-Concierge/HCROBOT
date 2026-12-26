import { useCallback, useEffect, useRef, useState } from 'react';
import { getVoiceSettings, synthesizeSpeech } from '../services/aiApi';
import { DEFAULT_EN_VOICE, DEFAULT_VI_VOICE, normalizeViVoiceName } from '../utils/voiceCatalogHelpers';

const VI_VOICE = DEFAULT_VI_VOICE;
const EN_VOICE = DEFAULT_EN_VOICE;
const POLICY = 'fixed-female-v1';
const FIXED_VOICE_PROVIDERS = new Set(['vieneu', 'vieneu_cached', 'edge', 'edge_cached', 'azure_speech']);
const audioCache = new Map();
const clampRate = value => Math.max(0.5, Math.min(2, Number(value) || 1));
export const DEFAULT_SPEECH_VOLUME = 2.8;
export const MIN_SPEECH_VOLUME = 0.5;
export const MAX_SPEECH_VOLUME = 4.0;

/** Clamp speech gain multiplier into a safe positive range, keeping legacy non-numeric values at default. */
export function clampSpeechVolume(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return DEFAULT_SPEECH_VOLUME;
  return Math.max(MIN_SPEECH_VOLUME, Math.min(MAX_SPEECH_VOLUME, numeric));
}

/**
 * Compute pre-gain, compressor, makeup-gain, and safety-limiter parameters.
 * EdgeTTS raw MP3 speech averages around -19 dBFS RMS; leveling peaks then applying
 * makeup gain before a -1 dBFS brickwall limiter maximizes loudness without clipping.
 */
export function getSpeechGainProfile(targetVolume) {
  const preGain = clampSpeechVolume(targetVolume);
  const makeupGain = preGain <= 1.0 ? preGain : Math.min(3.2, 1.4 + preGain * 0.55);
  return {
    preGain,
    makeupGain,
    leveler: { threshold: -16, knee: 12, ratio: 4, attack: 0.003, release: 0.14 },
    limiter: { threshold: -1.0, knee: 0, ratio: 20, attack: 0.001, release: 0.05 },
  };
}

/** Connect source -> preGain -> leveler -> makeupGain -> brickwall limiter -> destination. */
export function connectSpeechOutputChain(ctx, source, targetVolume) {
  const profile = getSpeechGainProfile(targetVolume);
  const preGainNode = ctx.createGain();
  preGainNode.gain.value = profile.preGain;

  const leveler = ctx.createDynamicsCompressor();
  leveler.threshold.value = profile.leveler.threshold;
  leveler.knee.value = profile.leveler.knee;
  leveler.ratio.value = profile.leveler.ratio;
  leveler.attack.value = profile.leveler.attack;
  leveler.release.value = profile.leveler.release;

  const makeupGainNode = ctx.createGain();
  makeupGainNode.gain.value = profile.makeupGain;

  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = profile.limiter.threshold;
  limiter.knee.value = profile.limiter.knee;
  limiter.ratio.value = profile.limiter.ratio;
  limiter.attack.value = profile.limiter.attack;
  limiter.release.value = profile.limiter.release;

  source.connect(preGainNode);
  preGainNode.connect(leveler);
  leveler.connect(makeupGainNode);
  makeupGainNode.connect(limiter);
  limiter.connect(ctx.destination);

  return () => {
    for (const node of [preGainNode, leveler, makeupGainNode, limiter]) {
      try { node.disconnect(); } catch {}
    }
  };
}

const canonicalLang = value => /^(en|english)/i.test(value || '') ? 'en-US' : 'vi-VN';
const ratePercent = rate => {
  const percent = Math.round((rate - 1) * 100);
  return `${percent >= 0 ? '+' : ''}${percent}%`;
};
const abortError = () => new DOMException('Speech cancelled', 'AbortError');

export async function resumeAudioContextBounded(ctx, timeoutMs = 250) {
  if (!ctx) return false;
  if (ctx.state === 'suspended') {
    await Promise.race([
      Promise.resolve(ctx.resume()).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }
  return ctx.state === 'running';
}

// A camera can start a greeting before the first tap on a kiosk. Keep the
// current audio and its completion callback together while waiting for a tap.
export async function playWithSoundUnlock(play, signal, onBlocked) {
  try {
    await play();
  } catch (error) {
    if (error?.name !== 'NotAllowedError' || !onBlocked || signal.aborted) throw error;
    await new Promise((resolve, reject) => {
      let pending = true;
      const clear = () => {
        if (!pending) return false;
        pending = false;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        onBlocked(null);
        return true;
      };
      const abort = () => { if (clear()) reject(abortError()); };
      const timer = setTimeout(() => { if (clear()) reject(error); }, 15000);
      signal.addEventListener('abort', abort, { once: true });
      onBlocked({ resume: () => {
        if (clear()) resolve(play());
      } });
    });
  }
}

/** One speaker per language. Playback failures never select a browser voice. */
export const useSpeechSynthesis = ({ syncVoiceSettings = false } = {}) => {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isSpeechPending, setIsSpeechPending] = useState(false);
  const [speechError, setSpeechError] = useState(null);
  const [speechRate, setRate] = useState(() => {
    try { return clampRate(localStorage.getItem('rora_speech_rate')); } catch { return 1; }
  });
  const [speechVolume, setVolume] = useState(() => {
    try { return clampSpeechVolume(localStorage.getItem('rora_speech_volume')); } catch { return DEFAULT_SPEECH_VOLUME; }
  });
  const [viVoice, setViVoice] = useState(() => {
    try { return normalizeViVoiceName(localStorage.getItem('rora_vi_voice'), VI_VOICE); } catch { return VI_VOICE; }
  });
  const rateRef = useRef(speechRate);
  const volumeRef = useRef(speechVolume);
  const viVoiceRef = useRef(viVoice);
  const activeSourceRef = useRef(null);
  const epochRef = useRef(0);
  const controllerRef = useRef(null);
  const playerRef = useRef(null);
  const contextRef = useRef(null);
  const streamRef = useRef(null);
  const activeRef = useRef(false);

  const getPlayer = () => {
    if (!playerRef.current) {
      playerRef.current = new Audio();
      playerRef.current.setAttribute('playsinline', 'true');
      playerRef.current.setAttribute('webkit-playsinline', 'true');
      playerRef.current.preload = 'auto';
    }
    return playerRef.current;
  };
  const getContext = () => {
    if (!contextRef.current || contextRef.current.state === 'closed') {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) return null;
      contextRef.current = window._sharedAudioCtx?.state !== 'closed' && window._sharedAudioCtx
        ? window._sharedAudioCtx : new Context();
      window._sharedAudioCtx = contextRef.current;
    }
    return contextRef.current;
  };

  // Called synchronously on a tap, before fetching audio (required on iPhone Safari).
  const prime = () => {
    const ctx = getContext();
    if (ctx?.state === 'suspended') ctx.resume().catch(() => {});
    if (activeRef.current) return;
    const player = getPlayer();
    player.src = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
    const epoch = epochRef.current;
    player.play()?.then(() => {
      if (epoch === epochRef.current && !activeRef.current) player.pause();
    }).catch(() => {});
  };

  const cancel = useCallback(() => {
    epochRef.current += 1;
    streamRef.current = null;
    controllerRef.current?.abort();
    controllerRef.current = null;
    if (activeSourceRef.current) {
      try { activeSourceRef.current.stop(); } catch {}
      try { activeSourceRef.current.disconnect(); } catch {}
      activeSourceRef.current = null;
    }
    const player = playerRef.current;
    if (player) {
      player.pause();
      player.removeAttribute('src');
      player.load();
    }
    activeRef.current = false;
    setIsSpeaking(false);
    setIsSpeechPending(false);
  }, []);

  const updateSpeechRate = useCallback(value => {
    const next = clampRate(value);
    rateRef.current = next;
    setRate(next);
    try { localStorage.setItem('rora_speech_rate', String(next)); } catch { /* storage optional */ }
  }, []);
  const updateSpeechVolume = useCallback(value => {
    const next = clampSpeechVolume(value);
    volumeRef.current = next;
    setVolume(next);
    try { localStorage.setItem('rora_speech_volume', String(next)); } catch { /* storage optional */ }
  }, []);
  const updateViVoice = useCallback(value => {
    const next = normalizeViVoiceName(value, VI_VOICE);
    viVoiceRef.current = next;
    setViVoice(next);
    try { localStorage.setItem('rora_vi_voice', next); } catch { /* storage optional */ }
  }, []);
  const updateVoiceSettings = useCallback(settings => {
    if (settings?.speech_rate != null) updateSpeechRate(settings.speech_rate);
    const rawVolume = settings?.speech_volume ?? settings?.volume;
    // Ignore backend EdgeTTS percentage strings like "+0%" so frontend boost is preserved.
    if (rawVolume != null && Number.isFinite(Number(rawVolume)) && Number(rawVolume) > 0) {
      updateSpeechVolume(rawVolume);
    }
    if (settings?.vi_voice) {
      updateViVoice(settings.vi_voice);
    }
    try {
      localStorage.setItem('rora_vi_voice', viVoiceRef.current || VI_VOICE);
      localStorage.setItem('rora_en_voice', EN_VOICE);
    } catch { /* storage optional */ }
  }, [updateSpeechRate, updateSpeechVolume, updateViVoice]);

  useEffect(() => {
    if (!syncVoiceSettings) return;
    let active = true;
    getVoiceSettings()
      .then(settings => { if (active && settings) updateVoiceSettings(settings); })
      .catch(error => console.warn('Could not fetch voice settings.', error));
    return () => { active = false; };
  }, [syncVoiceSettings, updateVoiceSettings]);

  useEffect(() => {
    updateVoiceSettings({});
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('hcrobot_voice_settings') : null;
    if (channel) channel.onmessage = event => updateVoiceSettings(event.data);
    const unlockContext = () => {
      const ctx = getContext();
      if (ctx?.state === 'suspended') ctx.resume().catch(() => {});
    };
    window.addEventListener('click', unlockContext, { passive: true });
    window.addEventListener('touchstart', unlockContext, { passive: true });
    window.addEventListener('pointerdown', unlockContext, { passive: true });
    window.addEventListener('keydown', unlockContext, { passive: true });
    return () => {
      window.removeEventListener('click', unlockContext);
      window.removeEventListener('touchstart', unlockContext);
      window.removeEventListener('pointerdown', unlockContext);
      window.removeEventListener('keydown', unlockContext);
      channel?.close();
      cancel();
    };
  }, [cancel, updateVoiceSettings]);

  const checkCurrent = (epoch, signal) => {
    if (signal.aborted || epoch !== epochRef.current) throw abortError();
  };

  const getAudio = async (text, language, rate, signal, preloaded, timeoutMs = 18000, voiceOverride = null) => {
    const requestedViVoice = voiceOverride ? normalizeViVoiceName(voiceOverride, viVoiceRef.current || VI_VOICE) : (viVoiceRef.current || VI_VOICE);
    const voice = language === 'en-US' ? EN_VOICE : requestedViVoice;
    const provider = language === 'en-US' ? 'edge' : 'vieneu';
    const percentage = ratePercent(rate);
    const matchesBase = data => data?.audio_base64 && data.voice_policy === POLICY &&
      data.language === language && data.rate === percentage && data.text === text &&
      FIXED_VOICE_PROVIDERS.has(data.provider_used);
    const matchesPolicy = data => matchesBase(data) && data.voice === voice;
    // Accept server-authoritative preloaded VI voice when Admin changed voice on another device.
    if (preloaded && matchesBase(preloaded) && (preloaded.voice === voice || (language !== 'en-US' && !voiceOverride && preloaded.voice))) {
      if (language !== 'en-US' && !voiceOverride && preloaded.voice && preloaded.voice !== viVoiceRef.current) {
        updateViVoice(preloaded.voice);
      }
      return preloaded;
    }
    const key = JSON.stringify([POLICY, voice, percentage, text]);
    if (audioCache.has(key)) return audioCache.get(key);
    const data = await synthesizeSpeech(text, { provider, language, voice, rate: percentage, signal, timeoutMs });
    if (signal.aborted) throw abortError();
    if (!matchesPolicy(data)) {
      throw Object.assign(new Error(data?.error_detail || 'Speech audio is unavailable.'), { code: data?.error_code || 'TTS_VOICE_MISMATCH' });
    }
    if (audioCache.size >= 64) audioCache.delete(audioCache.keys().next().value);
    audioCache.set(key, data);
    return data;
  };

  const playAudio = async (data, epoch, signal, onStart) => {
    checkCurrent(epoch, signal);
    const bytes = Uint8Array.from(atob(data.audio_base64), c => c.charCodeAt(0));
    let began = false;
    const started = () => {
      checkCurrent(epoch, signal);
      if (began) return;
      began = true;
      setIsSpeechPending(false);
      setIsSpeaking(true);
      onStart?.();
    };

    // 1. Ưu tiên Web Audio API với chuỗi Pre-Gain -> Leveler -> Makeup-Gain -> Brickwall Limiter để giọng nói to rõ, không vỡ tiếng
    const ctx = getContext();
    if (ctx && ctx.state !== 'closed') {
      try {
        const ready = await resumeAudioContextBounded(ctx, 250);
        if (ready) {
          const decoded = await ctx.decodeAudioData(bytes.buffer.slice(0));
          checkCurrent(epoch, signal);

          await new Promise((resolve, reject) => {
            let settled = false;
            const source = ctx.createBufferSource();
            source.buffer = decoded;
            source.playbackRate.value = 1;

            const disconnectChain = connectSpeechOutputChain(ctx, source, volumeRef.current);

            activeSourceRef.current = source;

            const cleanup = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              signal.removeEventListener('abort', aborted);
              source.onended = null;
              if (activeSourceRef.current === source) {
                activeSourceRef.current = null;
              }
              try { source.stop(); } catch {}
              try { source.disconnect(); } catch {}
              disconnectChain();
            };

            const aborted = () => { cleanup(); reject(abortError()); };
            const timer = setTimeout(() => { cleanup(); reject(new Error('Audio playback timed out.')); }, (decoded.duration + 5) * 1000);
            signal.addEventListener('abort', aborted, { once: true });

            source.onended = () => { cleanup(); resolve(); };
            source.start(0);
            started();
          });
          return;
        }
      } catch (webAudioErr) {
        checkCurrent(epoch, signal);
        if (began) throw webAudioErr;
        // Fallback sang HTML5 Audio nếu Web Audio Context gặp lỗi decode
      }
    }

    // 2. Dự phòng: HTML5 Audio Player
    const player = getPlayer();
    const url = URL.createObjectURL(new Blob([bytes], { type: data.mime_type || 'audio/mpeg' }));
    try {
      await new Promise((resolve, reject) => {
        let settled = false;
        const done = error => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal.removeEventListener('abort', aborted);
          player.onplaying = player.onended = player.onerror = null;
          player.pause();
          error ? reject(error) : resolve();
        };
        const aborted = () => done(abortError());
        const timer = setTimeout(() => done(new Error('Audio playback timed out.')), 180000);
        signal.addEventListener('abort', aborted, { once: true });
        player.onplaying = started;
        player.onended = () => done();
        player.onerror = () => done(new Error('Audio playback failed.'));
        player.playbackRate = 1;
        player.preservesPitch = true;
        player.volume = 1;
        player.src = url;
        window._activeAudioPlayer = player;
        try { Promise.resolve(player.play()).catch(done); } catch (error) { done(error); }
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const failureMessage = (language, error) => {
    if (error.name === 'NotAllowedError') return language === 'en-US'
      ? 'Tap the screen to enable sound, then try again.' : 'Chạm màn hình để bật âm thanh rồi thử lại.';
    return language === 'en-US'
      ? 'Voice audio is unavailable. Please read the response or try again.'
      : 'Hiện chưa phát được giọng nói. Quý khách có thể đọc câu trả lời hoặc thử lại.';
  };

  const speak = async (text, language = 'vi-VN', onEnd = null, onStart = null, preloaded = null, rate = null, options = {}) => {
    if (language && typeof language === 'object') {
      options = { ...options, ...language };
      language = options.lang || options.language || 'vi-VN';
      onEnd = options.onEnd || onEnd;
      onStart = options.onStart || onStart;
      rate = options.rate ?? rate;
    }
    cancel();
    prime();
    const epoch = epochRef.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    const lang = canonicalLang(language);
    const clean = String(text || '').trim();
    if (!clean) { onEnd?.(); return; }
    activeRef.current = true;
    setSpeechError(null);
    setIsSpeechPending(true);
    let failure = null;
    try {
      const data = await getAudio(clean, lang, clampRate(rate ?? rateRef.current), controller.signal, preloaded, options.timeoutMs, options.voice || null);
      checkCurrent(epoch, controller.signal);
      await playWithSoundUnlock(() => playAudio(data, epoch, controller.signal, onStart),
        controller.signal, options.onPlaybackBlocked);
    } catch (error) {
      if (controller.signal.aborted || epoch !== epochRef.current) return;
      failure = error;
      setSpeechError(failureMessage(lang, error));
    } finally {
      if (epoch === epochRef.current) {
        activeRef.current = false;
        setIsSpeaking(false);
        setIsSpeechPending(false);
      }
    }
    if (epoch !== epochRef.current) return;
    if (failure && options.onError) options.onError(failure);
    else onEnd?.(failure);
  };

  // Legacy name retained for callers; it never uses SpeechSynthesisUtterance.
  const speakWebSpeech = (text, lang, onEnd, onStart, _shouldCancel, rate, _id, _signal, options) =>
    speak(text, lang, onEnd, onStart, null, rate, options);

  const drainStream = async stream => {
    if (stream.playing || stream !== streamRef.current) return;
    stream.playing = true;
    try {
      while (stream.items.length && stream === streamRef.current) {
        const item = stream.items.shift();
        setIsSpeechPending(true);
        const data = await getAudio(item.text, stream.language, stream.rate, stream.controller.signal, null);
        checkCurrent(stream.epoch, stream.controller.signal);
        await playAudio(data, stream.epoch, stream.controller.signal, () => {
          if (!stream.started) { stream.started = true; stream.onStart?.(); }
        });
      }
      if (stream === streamRef.current && stream.ended) {
        activeRef.current = false;
        setIsSpeaking(false);
        setIsSpeechPending(false);
        streamRef.current = null;
        stream.onEnd?.();
      }
    } catch (error) {
      if (stream === streamRef.current) {
        cancel();
        setSpeechError(failureMessage(stream.language, error));
        stream.onEnd?.(error);
      }
    } finally { stream.playing = false; }
  };
  const initStreamSpeech = (language = 'vi-VN', onStart = null, onEnd = null) => {
    cancel();
    prime();
    const controller = new AbortController();
    controllerRef.current = controller;
    activeRef.current = true;
    setSpeechError(null);
    setIsSpeechPending(true);
    streamRef.current = { language: canonicalLang(language), rate: rateRef.current, epoch: epochRef.current, controller, onStart, onEnd, items: [], playing: false, ended: false, started: false };
  };
  const enqueueStreamChunk = text => {
    const stream = streamRef.current;
    if (!stream || stream.ended || !text?.trim()) return;
    stream.items.push({ text: text.trim() });
    void drainStream(stream);
  };
  const endStreamSpeech = () => {
    if (!streamRef.current) return;
    streamRef.current.ended = true;
    void drainStream(streamRef.current);
  };

  return {
    speak, speakWebSpeech, prime, cancel, stop: cancel, isSpeaking, isSpeechPending,
    isSpeechActive: isSpeaking || isSpeechPending, speechError,
    voices: [{ name: viVoice, lang: 'vi-VN' }, { name: EN_VOICE, lang: 'en-US' }],
    speechRate, setSpeechRate: updateSpeechRate, updateSpeechRate,
    speechVolume, setSpeechVolume: updateSpeechVolume, updateSpeechVolume,
    viVoice, enVoice: EN_VOICE, updateVoiceSettings,
    initStreamSpeech, enqueueStreamChunk, endStreamSpeech,
  };
};
