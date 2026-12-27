import { useState, useEffect, useRef, useCallback } from 'react';
import { foldText } from '../utils/workflowFlow';
import { transcribeCallAudio } from '../services/aiApi';

// ============================================================
// Helper: WAV PCM 16-Bit Mono Encoder & Downsampler
// ============================================================
function writeString(view, offset, string) {
  for (let i = 0; i < string.length; i++) {
    view.setUint8(offset + i, string.charCodeAt(i));
  }
}

function downsampleBuffer(buffer, inputSampleRate, outputSampleRate = 16000) {
  if (inputSampleRate === outputSampleRate) return buffer;
  const sampleRateRatio = inputSampleRate / outputSampleRate;
  const newLength = Math.round(buffer.length / sampleRateRatio);
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * sampleRateRatio);
    let accum = 0, count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
      accum += buffer[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function encodeWAV(samples, sampleRate = 16000) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  return new Blob([view], { type: 'audio/wav' });
}

// ============================================================
// Timing Configuration: Thoi gian cho im lang (Silence / Pause Duration)
// ============================================================
// Only shorten the pause for complete, finalized hotel requests.
export const HOTEL_REQUEST_SILENCE_MS = 500;
export const SPEECH_FINAL_SILENCE_MS = 1800;
export const INTERIM_FINALIZE_DEBOUNCE_MS = 2200; // Khi chi co interim transcript (iOS/Safari): cho 2.2s im lang
export const HARDWARE_VAD_SILENCE_MS = 2000; // Khi thu am truc tiep qua Micro (VAD/Whisper): cho 2.0s im lang
export const EXTENDED_INCOMPLETE_SILENCE_MS = 2800; // Khi cau con do dang / tu noi / ngap ngung: cho 2.8s de lay hoi suy nghi

/**
 * Chuan hoa transcript giong noi khach san (STT Acoustic Normalization)
 * Xu ly cac loi am vi pho bien cua Web Speech API, dac biet la "bar" bi nghe thanh "ba".
 */
export function normalizeHotelSpeechTranscript(rawText) {
  if (!rawText) return '';
  let clean = rawText;
  // Sửa lỗi âm học tiếng Việt nhận diện "bar" thành "ba"
  clean = clean.replace(/\b(?:quầy|quay|quán|quan|sky|rooftop)\s+ba\b/gi, 'quầy bar');
  clean = clean.replace(/\b(?:lên|ra|đi|vào|uống ở)\s+ba\b/gi, 'lên bar');
  clean = clean.replace(/\bba\s+(ở đâu|o dau|chỗ nào|cho nao|tầng mấy|tang may|hướng nào|huong nao|lối nào|loi nao)\b/gi, 'quầy bar $1');
  clean = clean.replace(/^(?:cho tôi hỏi\s+)?ba\s+(?:ở đâu|o dau)\b/gi, 'quầy bar ở đâu');
  return clean;
}

// These patterns affect turn timing only. The server still resolves the intent,
// catalog, room and permissions. Never match a prefix of a longer order.
const FINAL_HOTEL_REQUESTS = [
  /^(?:cho toi hoi )?dia chi khach san(?: la gi| o dau)?$/,
  /^(?:what(?:'s| is) (?:the )?)?hotel(?:'s)? address$/,
  /^(?:mo )?(?:menu bao tri|dich vu phong|dich vu hanh ly)$/,
  /^(?:room service|luggage services?|maintenance menu)$/,
  /^(?:xin chao(?: rora)?|hello(?: rora)?|hi rora)$/,
  /^(?:cho toi hoi )?(?:mat khau wi[ -]?fi(?: la gi)?|khach san o dau|(?:ho boi|nha hang|phong gym|spa) o dau)$/,
  /^(?:what(?:'s| is) (?:the )?wi[ -]?fi password|where is (?:the )?(?:hotel|pool|gym|restaurant|spa))$/,
  /^(?:(?:cho toi|toi muon|toi can|vui long) )?(?:(?:mo |xem )?(?:thuc don|menu(?: do an| mon an| dich vu phong| sua chua| hanh ly)?)|(?:dat|goi) (?:mon(?: an)?|do an|dich vu(?: phong)?)|don phong|dat bao thuc)$/,
  /^(?:(?:can i|i want to|i would like to|please) )?(?:order (?:food|a meal)|open (?:the )?(?:(?:food|room service|maintenance|luggage) )?menu|clean my room)$/,
];

function isFinalHotelRequest(text) {
  const phrase = foldText(text).replace(/[?!.]$/, '').replace(/’/g, "'");
  return FINAL_HOTEL_REQUESTS.some(pattern => pattern.test(phrase));
}

/**
 * Tinh toan thoi gian cho im lang thich ung theo ngu nghia (Semantic-Aware Silence Duration)
 * Nhan dien cau noi do dang / cum ngap ngung / mo dau de keo dai thoi gian cho (2800ms),
 * tranh cuop loi khi khach lay hoi hoac suy nghi giua cau.
 */
export function getSemanticSilenceDebounce(text, isCurrentFinal = true) {
  if (!text || !text.trim()) {
    return isCurrentFinal ? SPEECH_FINAL_SILENCE_MS : INTERIM_FINALIZE_DEBOUNCE_MS;
  }

  if (isCurrentFinal && isFinalHotelRequest(text)) return HOTEL_REQUEST_SILENCE_MS;

  const clean = text.trim().toLowerCase();
  const words = clean.split(/\s+/).filter(Boolean);

  // 1. Dau hieu cau con do dang / cum ngap ngung / tu noi:
  // - Cum mo dau xin phep: "cho toi hoi", "cho em hoi", "cho anh hoi", "cho minh hoi", "em oi", "cho hoi"
  // - Tu noi o cuoi cau: "va", "hoac", "thi", "la", "o", "tai", "trong", "ve", "voi", "nhung", "ma", "a", "oi", "nha", "nhe", "a", "um", "o", "ha"
  // - Dong tu chua tron ven: "muon", "can", "giup", "hoi", "xem", "de"
  const endsWithIncompleteWord = /(?:(?:^|\s)(?:cho\s+(?:tôi|toi|em|anh|chị|chi|mình|minh)?\s*(?:hỏi|hoi|xin hỏi|xin hoi)|em ơi|em oi|tôi muốn|toi muon|tôi cần|toi can|cho tôi|cho toi|làm sao|lam sao|và|va|hoặc|hoac|thì|thi|là|la|ở|o|tại|tai|trong|về|ve|với|voi|nhưng|nhung|mà|ma|ạ|a|ơi|oi|nha|nhé|nhe|à|ừm|ờ|hả|ha|muốn|muon|cần|can|giúp|giup|hỏi|hoi|xem|để|de|and|or|i want|i need|can i have|i would like)|[,.\-])$/i.test(clean);

  // Cau qua ngan (< 4 tu) va khong ket thuc bang cau hoi tron ven -> Rat de la khach moi bat dau noi
  const isShortIncompleteUtterance = words.length < 4 && !/(\b(?:ở đâu|o dau|mấy giờ|may gio|bao nhiêu|bao nhieu|không|khong|chưa|chua|thế nào|the nao)\b|\?$)/i.test(clean);

  if (endsWithIncompleteWord || isShortIncompleteUtterance) {
    return EXTENDED_INCOMPLETE_SILENCE_MS;
  }

  return isCurrentFinal ? SPEECH_FINAL_SILENCE_MS : INTERIM_FINALIZE_DEBOUNCE_MS;
}

/** Detect mobile browsers where holding an AEC mic forces audio into earpiece mode. */
export function isMobileLoudspeakerDevice(nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (!nav) return false;
  const ua = nav.userAgent || '';
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || ((nav.maxTouchPoints || 0) > 1 && /Macintosh/i.test(ua));
}

/** Android allows only one exclusive mic capture client; defer getUserMedia while Web Speech API is active. */
export function shouldDeferHardwareMicCapture(
  nav = typeof navigator !== 'undefined' ? navigator : null,
  hasWebSpeech = false
) {
  if (!hasWebSpeech || !nav) return false;
  return /Android/i.test(nav.userAgent || '');
}

/** Build microphone constraints that keep loudspeaker routing intact on mobile devices. */
export function getMicAudioConstraints(nav = typeof navigator !== 'undefined' ? navigator : null) {
  return {
    echoCancellation: !isMobileLoudspeakerDevice(nav),
    noiseSuppression: true,
    autoGainControl: true,
  };
}

// ============================================================
// Main Hook: useSpeechRecognition (Dual-Engine: Browser + Backend STT)
// ============================================================
export const useSpeechRecognition = (callbacks = {}) => {
  const [isListening, setIsListening] = useState(false);
  const [micLive, setMicLive] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState(null);
  const [volumeLevel, setVolumeLevel] = useState(0); // 0 đến 100: Mức âm lượng thực từ Micro
  const [hasMicPermission, setHasMicPermission] = useState(null); // null: chưa hỏi, true: đã cấp, false: bị chặn
  const [isTranscribing, setIsTranscribing] = useState(false); // Trạng thái đang gửi âm thanh cho AI STT

  const recognitionRef = useRef(null);
  const shouldListenRef = useRef(false);
  const liveRef = useRef(false);
  const restartTimerRef = useRef(null);
  const callbacksRef = useRef(callbacks);
  const inlineCallbacksRef = useRef({});
  const destroyedRef = useRef(false);
  const currentLanguageRef = useRef('vi-VN');
  const autoDetectLanguageRef = useRef(false);
  const networkErrorCountRef = useRef(0);

  // Audio Context & Hardware Stream References
  const audioContextRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const analyserRef = useRef(null);
  const scriptProcessorRef = useRef(null);
  const animFrameRef = useRef(null);

  // PCM Audio Buffers for Backend STT Fallback
  const audioChunksRef = useRef([]);
  const hasDetectedVoiceRef = useRef(false);
  const silenceTimerRef = useRef(null);
  const lastFinalTranscriptRef = useRef('');
  const speechFinalizeTimerRef = useRef(null);
  const listenEpochRef = useRef(0);
  const utteranceCommittedRef = useRef(false);
  const lastCommittedTextRef = useRef('');
  const analyserInitPromiseRef = useRef(null);
  const microphoneEpochRef = useRef(0);
  const isTranscribingRef = useRef(false);
  const transcribeControllerRef = useRef(null);
  const webSpeechBlockedRef = useRef(false);
  const noiseFloorRef = useRef(0.012);
  const resultOffsetRef = useRef(0);
  const latestResultsLengthRef = useRef(0);

  const clearSpeechFinalizeTimer = useCallback(() => {
    if (speechFinalizeTimerRef.current) {
      clearTimeout(speechFinalizeTimerRef.current);
      speechFinalizeTimerRef.current = null;
    }
  }, []);

  const commitFinalTranscript = useCallback((text, detectedLanguage) => {
    const clean = (text || '').trim();
    if (!clean) return;
    if (callbacksRef.current?.isSpeaking) return;
    if (utteranceCommittedRef.current && clean === lastCommittedTextRef.current) return;
    utteranceCommittedRef.current = true;
    lastCommittedTextRef.current = clean;
    clearSpeechFinalizeTimer();
    const cbFinal = inlineCallbacksRef.current?.onFinal || callbacksRef.current?.onFinal;
    if (cbFinal) {
      cbFinal(clean, detectedLanguage);
    }
  }, [clearSpeechFinalizeTimer]);

  useEffect(() => {
    callbacksRef.current = callbacks;
  }, [callbacks]);

  const stopAudioAnalyser = useCallback((releaseMicrophone = false) => {
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    clearSpeechFinalizeTimer();

    if (releaseMicrophone) {
      microphoneEpochRef.current += 1;
      analyserInitPromiseRef.current = null;
      if (scriptProcessorRef.current) {
        try {
          scriptProcessorRef.current.disconnect();
        } catch (e) {}
        scriptProcessorRef.current = null;
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
      }
      analyserRef.current = null;
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        audioContextRef.current.close().catch(() => {});
        audioContextRef.current = null;
      }
    }

    audioChunksRef.current = [];
    hasDetectedVoiceRef.current = false;
    setVolumeLevel(0);
  }, [clearSpeechFinalizeTimer]);

  // Hàm gửi Audio Buffer lên Backend STT khi browser không nhận diện được chữ
  const processBackendSTT = useCallback(async (force = false) => {
    if (isTranscribingRef.current || (!force && (utteranceCommittedRef.current || !shouldListenRef.current))) {
      audioChunksRef.current = [];
      hasDetectedVoiceRef.current = false;
      return;
    }

    // Chỉ gửi khi có âm thanh: tự động cần ~0.7s (8 chunks) và có voice, chốt thủ công (force) cần ít nhất 2 chunks
    if (!force && (audioChunksRef.current.length < 8 || !hasDetectedVoiceRef.current)) {
      audioChunksRef.current = [];
      hasDetectedVoiceRef.current = false;
      return;
    }
    if (force && audioChunksRef.current.length < 2) {
      audioChunksRef.current = [];
      hasDetectedVoiceRef.current = false;
      return;
    }

    // Nếu Web Speech API của Chrome đang hoạt động và đã có kết quả gần đây, không cần gửi lại Backend
    if (liveRef.current && lastFinalTranscriptRef.current && lastFinalTranscriptRef.current.trim().length > 1) {
      audioChunksRef.current = [];
      hasDetectedVoiceRef.current = false;
      return;
    }

    const epochAtStart = listenEpochRef.current;
    const controller = new AbortController();
    transcribeControllerRef.current = controller;
    const timeout = setTimeout(() => controller.abort(), 30000);

    try {
      isTranscribingRef.current = true;
      setIsTranscribing(true);
      const audioCtx = audioContextRef.current;
      const inputSampleRate = audioCtx ? audioCtx.sampleRate : 44100;

      // Gom toàn bộ Float32 chunks
      let totalLength = 0;
      for (const chunk of audioChunksRef.current) {
        totalLength += chunk.length;
      }
      const merged = new Float32Array(totalLength);
      let offset = 0;
      for (const chunk of audioChunksRef.current) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }

      // Xóa buffer sau khi đã lấy để sẵn sàng cho câu tiếp theo
      audioChunksRef.current = [];
      hasDetectedVoiceRef.current = false;

      // Downsample về 16kHz chuẩn và encode WAV
      const downsampled = downsampleBuffer(merged, inputSampleRate, 16000);
      const wavBlob = encodeWAV(downsampled, 16000);

      const preferredLang = /^(en|english)/i.test(currentLanguageRef.current) ? 'en' : 'vi';
      const result = await transcribeCallAudio(wavBlob, { language: 'auto', preferredLang, signal: controller.signal });
      const recognizedText = result.text;

      if (
        epochAtStart !== listenEpochRef.current ||
        !shouldListenRef.current ||
        utteranceCommittedRef.current
      ) {
        return;
      }

      if (recognizedText && recognizedText.trim()) {
        const clean = recognizedText.trim();
        console.log('[STT Engine] Backend Whisper nhận diện thành công:', clean);
        setTranscript(clean);
        lastFinalTranscriptRef.current = clean;

        const cbTranscript = inlineCallbacksRef.current?.onTranscriptChange || callbacksRef.current?.onTranscriptChange;

        if (cbTranscript) cbTranscript(clean, true);
        commitFinalTranscript(clean, result.detected_language);
      } else {
        setError(preferredLang === 'en' ? 'I could not hear that clearly. Please try again.' : 'Chưa nghe rõ câu nói. Quý khách vui lòng thử lại.');
      }
    } catch (err) {
      console.warn('[STT Engine] Lỗi khi xử lý Backend STT:', err);
    } finally {
      clearTimeout(timeout);
      if (transcribeControllerRef.current === controller) {
        transcribeControllerRef.current = null;
        isTranscribingRef.current = false;
        setIsTranscribing(false);
      }
    }
  }, [commitFinalTranscript]);

  // Khởi động đo âm lượng thực tế & Recording Buffer từ Hardware Microphone
  const startAudioAnalyser = useCallback(async () => {
    if (analyserInitPromiseRef.current) {
      return analyserInitPromiseRef.current;
    }
    const microphoneEpoch = microphoneEpochRef.current;
    const captureCancelled = () => destroyedRef.current || microphoneEpoch !== microphoneEpochRef.current;
    const initTask = (async () => {
      destroyedRef.current = false;
      try {
        if (typeof window !== 'undefined' && !window.isSecureContext && window.location.hostname !== 'localhost') {
          setError('Trình duyệt di động yêu cầu kết nối HTTPS để mở Micro. Vui lòng truy cập qua HTTPS hoặc Cloudflare Tunnel.');
          return false;
        }

        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          setError('Không tìm thấy API Microphone (trình duyệt di động yêu cầu HTTPS hoặc quyền truy cập trong Cài đặt).');
          return false;
        }

        // Kiem tra stream hien co neu con hoat dong thi tai su dung
        if (
          mediaStreamRef.current &&
          mediaStreamRef.current.active &&
          mediaStreamRef.current.getAudioTracks().some((t) => t.readyState === 'live')
        ) {
          setHasMicPermission(true);
          if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
            await audioContextRef.current.resume().catch(() => {});
          }
          return !captureCancelled();
        }

        // Xin quyền và lấy stream micro thực.
        // Trên mobile (Android/iOS), echoCancellation: true ép OS vào chế độ loa thoại (Voice Call) làm loa AI nhỏ;
        // vì Kiosk tắt mic trước khi AI phát loa nên tắt AEC trên mobile để giữ audio route ở loa ngoài.
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: getMicAudioConstraints(),
        });

        if (captureCancelled()) {
          stream.getTracks().forEach((t) => t.stop());
          return false;
        }

        mediaStreamRef.current = stream;
        setHasMicPermission(true);

        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (AudioContextClass) {
          let audioCtx = audioContextRef.current;
          if (!audioCtx || audioCtx.state === 'closed') {
            audioCtx = new AudioContextClass();
            audioContextRef.current = audioCtx;
          }
          if (audioCtx.state === 'suspended') {
            await audioCtx.resume().catch(() => {});
          }
          if (captureCancelled()) return false;

          // Analyser đo volume visualizer
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 256;
          analyser.smoothingTimeConstant = 0.5;
          analyserRef.current = analyser;

          const source = audioCtx.createMediaStreamSource(stream);
          source.connect(analyser);

          // ScriptProcessorNode thu âm PCM samples song song
          const bufferSize = 4096;
          const processor = audioCtx.createScriptProcessor(bufferSize, 1, 1);
          scriptProcessorRef.current = processor;

          let consecutiveVoiceFrames = 0;

          processor.onaudioprocess = (e) => {
            if (!shouldListenRef.current || isTranscribingRef.current || utteranceCommittedRef.current || callbacksRef.current?.isSpeaking) {
              audioChunksRef.current = [];
              return;
            }
            const inputData = e.inputBuffer.getChannelData(0);
            const copy = new Float32Array(inputData.length);
            copy.set(inputData);
            audioChunksRef.current.push(copy);

            // Keep the entire utterance; never drop its opening words at ten seconds.
            const maxChunks = Math.ceil((audioCtx.sampleRate * 30) / bufferSize);
            if (audioChunksRef.current.length >= maxChunks) {
              void processBackendSTT();
              return;
            }
            if (!hasDetectedVoiceRef.current && audioChunksRef.current.length > Math.ceil(audioCtx.sampleRate / bufferSize)) {
              audioChunksRef.current.shift(); // One second of pre-roll during silence only.
            }

            // Tinh RMS (Root Mean Square) chinh xac theo bien do song am thanh thuc te
            let sumSquares = 0;
            for (let i = 0; i < inputData.length; i++) {
              sumSquares += inputData[i] * inputData[i];
            }
            const rms = Math.sqrt(sumSquares / inputData.length);
            // Am luong tu 0 den 100
            const realVol = Math.min(100, Math.round(rms * 400));
            setVolumeLevel(realVol);

            // Chống Echo / Self-hearing: Nếu robot đang phát loa thì loại bỏ hoàn toàn tín hiệu micro thu được
            if (callbacksRef.current?.isSpeaking) {
              consecutiveVoiceFrames = 0;
              hasDetectedVoiceRef.current = false;
              if (silenceTimerRef.current) {
                clearTimeout(silenceTimerRef.current);
                silenceTimerRef.current = null;
              }
              clearSpeechFinalizeTimer();
              setVolumeLevel(0);
              return;
            }

            // Cap nhat muc on nen thich ung dong (Adaptive Noise Floor) trong moi truong sanh khach san
            if (rms < 0.035) {
              noiseFloorRef.current = Math.max(0.006, Math.min(0.040, noiseFloorRef.current * 0.96 + rms * 0.04));
            }

            // Nguong phat hien tieng nguoi thich ung (Adaptive Threshold) loai bo tap am phong, tieng nhac, vali keo
            const adaptiveThreshold = Math.max(0.018, noiseFloorRef.current * 2.2);
            const isHumanSpeaking = rms > adaptiveThreshold && realVol >= 6;

            if (isHumanSpeaking) {
              consecutiveVoiceFrames++;
              const minVoiceFrames = autoDetectLanguageRef.current ? 2 : 3;
              if (consecutiveVoiceFrames >= minVoiceFrames) {
                if (!hasDetectedVoiceRef.current) inlineCallbacksRef.current?.onVoiceStart?.();
                hasDetectedVoiceRef.current = true;
                if (silenceTimerRef.current) {
                  clearTimeout(silenceTimerRef.current);
                  silenceTimerRef.current = null;
                }
              }
            } else {
              consecutiveVoiceFrames = 0;
              if (hasDetectedVoiceRef.current) {
                // Khach da noi xong va im lang HARDWARE_VAD_SILENCE_MS (2000ms)
                if (!silenceTimerRef.current) {
                  silenceTimerRef.current = setTimeout(() => {
                    silenceTimerRef.current = null;
                    // Neu sau khi noi ma trinh duyet khong tra ve chu (do loi mang Google Speech API hoac khong ho tro)
                    // Tu dong chot file gui sang Backend Whisper
                    if (!lastFinalTranscriptRef.current || lastFinalTranscriptRef.current.trim().length === 0) {
                      processBackendSTT();
                    }
                  }, HARDWARE_VAD_SILENCE_MS);
                }
              }
            }
          };

          source.connect(processor);
          const muteGain = audioCtx.createGain();
          muteGain.gain.value = 0;
          processor.connect(muteGain);
          muteGain.connect(audioCtx.destination);
        }
        return true;
      } catch (err) {
        if (captureCancelled()) return false;
        console.warn('[Microphone] Không thể truy cập Micro phần cứng:', err);
        if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
          setHasMicPermission(false);
          setError('Trình duyệt chưa được cấp quyền Micro! Vui lòng bấm vào biểu tượng khóa trên thanh địa chỉ và chọn "Cho phép" (Allow).');
        } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
          setError('Không tìm thấy thiết bị Microphone trên máy tính! Vui lòng kiểm tra lại mic cắm ngoài hoặc driver âm thanh.');
        }
        return false;
      }
    })().finally(() => {
      if (microphoneEpoch === microphoneEpochRef.current) analyserInitPromiseRef.current = null;
    });
    analyserInitPromiseRef.current = initTask;
    return initTask;
  }, [processBackendSTT]);

  const clearRestartTimer = () => {
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  };

  const startRecognition = useCallback(() => {
    if (autoDetectLanguageRef.current) return;
    destroyedRef.current = false;
    if (!recognitionRef.current) return;
    if (liveRef.current) return;

    try {
      recognitionRef.current.start();
    } catch (err) {
      if (err.name === 'InvalidStateError') {
        liveRef.current = true;
        setIsListening(true);
      } else {
        console.warn('[SpeechRecognition] startRecognition error, fallback to hardware recorder:', err);
        setIsListening(true);
        setMicLive(true);
        clearRestartTimer();
        restartTimerRef.current = setTimeout(() => {
          if (shouldListenRef.current && !liveRef.current && !destroyedRef.current) {
            startRecognition();
          }
        }, 800);
      }
    }
  }, []);

  useEffect(() => {
    destroyedRef.current = false;
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SpeechRecognition) {
      const recognition = new SpeechRecognition();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        if (autoDetectLanguageRef.current) return;
        liveRef.current = true;
        resultOffsetRef.current = 0;
        latestResultsLengthRef.current = 0;
        setIsListening(true);
        setMicLive(true);
        setError(null);
      };

      recognition.onresult = (event) => {
        if (!shouldListenRef.current || autoDetectLanguageRef.current) return;
        latestResultsLengthRef.current = event.results.length;
        // Chống Echo / Self-hearing cho cả Web Speech API: bỏ qua âm thanh khi Robot đang nói/chuẩn bị nói
        if (callbacksRef.current?.isSpeaking) {
          resultOffsetRef.current = event.results.length;
          lastFinalTranscriptRef.current = '';
          clearSpeechFinalizeTimer();
          return;
        }
        const startIdx = Math.min(resultOffsetRef.current, event.results.length);
        let fullTranscript = '';
        for (let i = startIdx; i < event.results.length; i++) {
          const piece = event.results[i][0]?.transcript || '';
          if (piece.trim()) {
            fullTranscript += (fullTranscript ? ' ' : '') + piece.trim();
          }
        }
        const rawTrimmed = fullTranscript.trim();
        const trimmed = normalizeHotelSpeechTranscript(rawTrimmed);
        if (trimmed) {
          setTranscript(trimmed);
          lastFinalTranscriptRef.current = trimmed;

          const isCurrentFinal = event.results.length > 0
            ? event.results[event.results.length - 1].isFinal
            : false;

          const cbTranscript = inlineCallbacksRef.current?.onTranscriptChange || callbacksRef.current?.onTranscriptChange;
          const cbFinal = inlineCallbacksRef.current?.onFinal || callbacksRef.current?.onFinal;
          const cbInterim = inlineCallbacksRef.current?.onInterim || callbacksRef.current?.onInterim;

          if (cbTranscript) {
            cbTranscript(trimmed, isCurrentFinal);
          }

          if (trimmed !== lastCommittedTextRef.current) {
            utteranceCommittedRef.current = false;
          }

          if (!isCurrentFinal && cbInterim) {
            cbInterim(trimmed);
          }

          // A new transcript cancels the pending turn, even after a final result.
          clearSpeechFinalizeTimer();
          const effectiveDebounceMs = getSemanticSilenceDebounce(trimmed, isCurrentFinal);
          speechFinalizeTimerRef.current = setTimeout(() => {
            speechFinalizeTimerRef.current = null;
            if (shouldListenRef.current && lastFinalTranscriptRef.current?.trim()) {
              commitFinalTranscript(lastFinalTranscriptRef.current.trim());
            }
          }, effectiveDebounceMs);
        }
      };

      recognition.onerror = (event) => {
        if (autoDetectLanguageRef.current) return;
        if (event.error === 'no-speech' || event.error === 'aborted') {
          // 'no-speech': im lặng thông thường
          // 'aborted': ngắt chủ động khi mở modal, đổi màn hình hoặc dừng nhận diện
          return;
        }
        console.warn('[SpeechRecognition Error]:', event.error);
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          // Đặc trị cho iOS Safari / iPhone WebKit: Trình duyệt chặn SpeechRecognition nếu không có direct User Gesture.
          // Đánh dấu cờ chặn để recognition.onend KHÔNG loop restart gây đơ Microphone!
          console.log('[SpeechRecognition] WebSpeech blocked by browser gesture policy (iOS/Mobile). Seamlessly switching to Hardware Whisper STT.');
          webSpeechBlockedRef.current = true;
          liveRef.current = false;
          setIsListening(true);
          setMicLive(true);
          setError(null);

          if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
            audioContextRef.current.resume().catch(() => {});
          }

          startAudioAnalyser().catch(() => {});
          return;
        } else if (event.error === 'network') {
          networkErrorCountRef.current += 1;
          console.warn(`[SpeechRecognition] Lỗi mạng Google Speech (${networkErrorCountRef.current}). Hệ thống tự động kích hoạt Backend STT Fallback.`);
          if (shouldListenRef.current) {
            setIsListening(true);
            setMicLive(true);
            startAudioAnalyser().catch(() => {});
          }
        } else if (event.error === 'audio-capture') {
          setError('Không tìm thấy Microphone hoặc Micro đang bị ứng dụng khác chiếm dụng.');
        }
      };

      recognition.onend = () => {
        liveRef.current = false;
        // Nếu WebSpeech tạm thời bị chặn cử chỉ tay (iOS/Mobile), giữ nguyên Hardware Whisper STT
        // (không loop retry startRecognition() mỗi 1.2s; sẽ tự mở khóa lại khi khách chạm màn hình)
        if (autoDetectLanguageRef.current || webSpeechBlockedRef.current) {
          if (shouldListenRef.current && !destroyedRef.current) {
            setIsListening(true);
            setMicLive(true);
          }
          return;
        }
        // KHÔNG set isListening = false ở đây để tránh giao diện bị nhấp nháy bật/tắt liên tục!
        if (shouldListenRef.current && !destroyedRef.current) {
          // Nếu Google Speech liên tục lỗi mạng (>2 lần), chuyển sang Backend STT nhưng vẫn định kỳ thử kết nối lại
          if (networkErrorCountRef.current >= 2) {
            setMicLive(true);
            setIsListening(true);
            clearRestartTimer();
            restartTimerRef.current = setTimeout(() => {
              if (shouldListenRef.current && !liveRef.current && !destroyedRef.current) {
                networkErrorCountRef.current = 0;
                startRecognition();
              }
            }, 3500);
            return;
          }
          clearRestartTimer();
          restartTimerRef.current = setTimeout(() => {
            if (shouldListenRef.current && !liveRef.current && !destroyedRef.current) {
              startRecognition();
            }
          }, 350);
        } else {
          setIsListening(false);
          setMicLive(false);
        }
      };

      recognitionRef.current = recognition;
    }

    return () => {
      destroyedRef.current = true;
      shouldListenRef.current = false;
      transcribeControllerRef.current?.abort();
      clearRestartTimer();
      stopAudioAnalyser(true); // Giai phong hoan toan khi unmount
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch (e) {}
      }
    };
  }, [startRecognition, stopAudioAnalyser]);

  // Tự động mở khóa AudioContext khi có tương tác người dùng (click, touch, keydown)
  useEffect(() => {
    const unlockAudio = () => {
      webSpeechBlockedRef.current = false;
      if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
        audioContextRef.current.resume().catch(() => {});
      }
    };
    window.addEventListener('click', unlockAudio, { passive: true });
    window.addEventListener('touchstart', unlockAudio, { passive: true });
    window.addEventListener('pointerdown', unlockAudio, { passive: true });
    return () => {
      window.removeEventListener('click', unlockAudio);
      window.removeEventListener('touchstart', unlockAudio);
      window.removeEventListener('pointerdown', unlockAudio);
    };
  }, []);

  const requestMicrophonePermission = useCallback(async () => {
    destroyedRef.current = false;
    if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
      try {
        await audioContextRef.current.resume();
      } catch (e) {}
    }
    return await startAudioAnalyser();
  }, [startAudioAnalyser]);

  const startListening = async (language = 'vi-VN', inlineCallbacks = null, { autoDetectLanguage = false } = {}) => {
    transcribeControllerRef.current?.abort();
    transcribeControllerRef.current = null;
    isTranscribingRef.current = false;
    setIsTranscribing(false);
    destroyedRef.current = false;
    webSpeechBlockedRef.current = false;
    autoDetectLanguageRef.current = autoDetectLanguage;
    clearRestartTimer();
    clearSpeechFinalizeTimer();
    const listenEpoch = ++listenEpochRef.current;
    utteranceCommittedRef.current = false;
    lastCommittedTextRef.current = '';
    currentLanguageRef.current = language;
    networkErrorCountRef.current = 0;
    lastFinalTranscriptRef.current = '';
    audioChunksRef.current = [];
    hasDetectedVoiceRef.current = false;
    resultOffsetRef.current = latestResultsLengthRef.current;

    if (inlineCallbacks && typeof inlineCallbacks === 'object') {
      inlineCallbacksRef.current = inlineCallbacks;
      callbacksRef.current = { ...callbacksRef.current, ...inlineCallbacks };
    }
    shouldListenRef.current = true;
    const useWebSpeech = Boolean(recognitionRef.current && !autoDetectLanguage);

    // Web Speech uses one fixed locale. Use the bilingual backend for this turn.
    if (autoDetectLanguage && recognitionRef.current) {
      liveRef.current = false;
      try { recognitionRef.current.abort(); } catch (e) {}
    }

    setError(null);
    setTranscript('');
    // 1. Kích hoạt Web Speech API ngay lập tức và đồng bộ để giữ User Gesture Context (đặc biệt quan trọng trên iOS Safari/PWA)
    if (useWebSpeech) {
      const isEn = typeof language === 'string' && (language.toLowerCase().includes('en') || language.toLowerCase() === 'english');
      const targetLang = isEn ? 'en-US' : 'vi-VN';
      const langChanged = recognitionRef.current.lang !== targetLang;
      try {
        recognitionRef.current.lang = targetLang;
      } catch (e) {}

      if (liveRef.current && langChanged) {
        try {
          recognitionRef.current.abort();
        } catch (e) {}
        liveRef.current = false;
      }

      if (!liveRef.current) {
        startRecognition();
      }
      setIsListening(true);
      setMicLive(true);
    } else {
      // Chế độ song ngữ hoặc trình duyệt không có Web Speech API.
      setIsListening(true);
      setMicLive(true);
    }

    // 2. Kích hoạt audio analyser & recorder song song (trên Android trì hoãn getUserMedia khi Web Speech đang chạy để tránh cướp micro)
    const deferHardwareMic = shouldDeferHardwareMicCapture(
      typeof navigator !== 'undefined' ? navigator : null,
      useWebSpeech && !webSpeechBlockedRef.current
    );
    const isStreamActive =
      mediaStreamRef.current &&
      mediaStreamRef.current.active &&
      mediaStreamRef.current.getAudioTracks().some((t) => t.readyState === 'live');
    if (!deferHardwareMic && !isStreamActive) {
      startAudioAnalyser().then((ready) => {
        if (!ready && listenEpoch === listenEpochRef.current && (autoDetectLanguage || !recognitionRef.current)) {
          shouldListenRef.current = false;
          setIsListening(false);
          setMicLive(false);
        }
      }).catch(() => {});
    } else if (!deferHardwareMic) {
      if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
        try {
          audioContextRef.current.resume().catch(() => {});
        } catch (e) {}
      }
    }
  };

  const stopListening = useCallback(({ releaseMicrophone } = {}) => {
    const shouldRelease = releaseMicrophone ?? isMobileLoudspeakerDevice();
    shouldListenRef.current = false;
    transcribeControllerRef.current?.abort();
    transcribeControllerRef.current = null;
    isTranscribingRef.current = false;
    setIsTranscribing(false);
    listenEpochRef.current += 1;
    clearRestartTimer();
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    liveRef.current = false;
    inlineCallbacksRef.current = {};
    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch (err) {
        try {
          recognitionRef.current.stop();
        } catch (e) {}
      }
    }
    setIsListening(false);
    setMicLive(false);
    clearSpeechFinalizeTimer();
    stopAudioAnalyser(shouldRelease);
  }, [stopAudioAnalyser, clearSpeechFinalizeTimer]);

  const resetTranscript = useCallback(() => {
    clearSpeechFinalizeTimer();
    setTranscript('');
    lastFinalTranscriptRef.current = '';
    lastCommittedTextRef.current = '';
    audioChunksRef.current = [];
    hasDetectedVoiceRef.current = false;
    utteranceCommittedRef.current = false;
    resultOffsetRef.current = latestResultsLengthRef.current;
  }, [clearSpeechFinalizeTimer]);

  // Kích hoạt chốt giọng nói ngay lập tức (dùng khi bấm "Gửi ngay" hoặc "Nói xong")
  const finishVoiceCapture = useCallback(async () => {
    clearSpeechFinalizeTimer();
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (lastFinalTranscriptRef.current?.trim()) {
      commitFinalTranscript(lastFinalTranscriptRef.current.trim());
    } else {
      await processBackendSTT(true);
    }
  }, [clearSpeechFinalizeTimer, commitFinalTranscript, processBackendSTT]);

  return {
    isListening,
    micLive,
    transcript,
    error,
    volumeLevel,
    hasMicPermission,
    isTranscribing,
    requestMicrophonePermission,
    startListening,
    stopListening,
    resetTranscript,
    finishVoiceCapture,
    hasSupport: !!(window.SpeechRecognition || window.webkitSpeechRecognition || navigator.mediaDevices?.getUserMedia),
  };
};
