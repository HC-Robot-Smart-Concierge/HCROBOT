/**
 * Service tầng giao tiếp API kết nối tới FastAPI Backend AI Core.
 * Hỗ trợ cả 2 chế độ: Legacy (HTTP REST) và Streaming (WebSocket).
 */

import { getAuthHeaders } from './authApi';

const API_BASE_URL = '/api/v1/ai';

const pendingSessionTurnQueues = new Map();

const waitForPendingSessionTurns = async (sessionId, maxWaitMs = 2000) => {
  const sid = sessionId || 'default_session';
  const pending = pendingSessionTurnQueues.get(sid);
  if (!pending) return;
  if (!maxWaitMs) {
    await pending.catch(() => { });
    return;
  }
  await Promise.race([
    pending.catch(() => { }),
    new Promise((resolve) => setTimeout(resolve, maxWaitMs)),
  ]);
};

export const recordSessionTurns = (sessionId = 'default_session', turns = []) => {
  const sid = sessionId || 'default_session';
  const normalized = (Array.isArray(turns) ? turns : [])
    .map((item) => ({
      role: item?.role === 'user' ? 'user' : 'assistant',
      content: String(item?.content || '').trim(),
      language: item?.language || 'vi-VN',
      intent_action: item?.intent_action || null,
    }))
    .filter((item) => item.content.length > 0);
  if (normalized.length === 0) {
    return Promise.resolve({ success: true, added: 0, session_id: sid });
  }

  const prev = pendingSessionTurnQueues.get(sid) || Promise.resolve();
  const task = prev
    .catch(() => { })
    .then(async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/session/turn`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            session_id: sid,
            turns: normalized,
          }),
        });
        if (!response.ok) return { success: false, status: response.status };
        return await response.json();
      } catch (error) {
        return { success: false, error: error?.message || String(error) };
      }
    });

  const tracked = task.finally(() => {
    if (pendingSessionTurnQueues.get(sid) === tracked) {
      pendingSessionTurnQueues.delete(sid);
    }
  });
  pendingSessionTurnQueues.set(sid, tracked);
  return tracked;
};

export async function checkGuestInput(prompt, sessionId, preferredLanguage, signal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, 5000);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  try {
    const response = await fetch(`${API_BASE_URL}/input-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, session_id: sessionId, preferred_language: preferredLanguage }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('Could not check the guest command');
    return await response.json();
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export async function fetchServiceRecommendations({ language, ageGroup, gender, signal }) {
  const response = await fetch(`${API_BASE_URL}/service-recommendations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language, age_group: ageGroup, gender }),
    signal,
  });
  if (!response.ok) throw new Error(`Could not load service recommendations (${response.status})`);
  return response.json();
}

/**
 * Gửi prompt qua WebSocket Streaming Pipeline (TTFA < 1s).
 * Sử dụng PipecatAudioClient để stream text + audio chunks real-time.
 */
export const sendChatStreamViaWebSocket = (pipecatClient, text, callbacks = {}, roomNumber = null, language = 'auto') => {
  const { onToken, onTextChunk, onStreamDone, onAudioEnded, onError } = callbacks;

  if (onToken) pipecatClient.onTokenCallback = onToken;
  if (onTextChunk) pipecatClient.onTextChunkCallback = onTextChunk;
  if (onStreamDone) pipecatClient.onStreamDoneCallback = onStreamDone;
  if (onAudioEnded) pipecatClient.onAudioEndedCallback = onAudioEnded;
  if (onError) pipecatClient.onErrorCallback = onError;

  pipecatClient.sendSpeechStream(text, roomNumber, language);
};

/**
 * Gửi prompt qua HTTP Server-Sent Events (SSE) Streaming Endpoint.
 * Nhận từng token text thời gian thực (TTFT < 200ms).
 */
export const sendChatStreamSSE = async (
  prompt,
  onToken,
  onDone,
  onError,
  options = {}
) => {
  const {
    sessionId = 'default_session',
    ragContext = null,
    language = 'auto',
    emotion = 'neutral',
    roomNumber = null,
    onAck = null,
    ageGroup = 'adult',
    gender = 'unknown',
  } = options;

  try {
    const response = await fetch(`${API_BASE_URL}/chat/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        session_id: sessionId,
        prompt: prompt,
        rag_context: ragContext,
        language: language,
        emotion: emotion,
        room_number: roomNumber,
        age_group: options.age_group || ageGroup,
        gender: options.gender || gender,
      }),
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop(); // Giữ lại phần chưa hoàn chỉnh

      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('data: ')) {
          try {
            const data = JSON.parse(trimmed.slice(6));
            if (data.event === 'ack' && onAck) {
              onAck();
            } else if (data.event === 'token' && onToken) {
              onToken(data.token, data.lang_code);
            } else if (data.event === 'done' && onDone) {
              onDone(data.full_text, data.lang_code, data);
            } else if (data.event === 'error' && onError) {
              onError(new Error(data.message));
            }
          } catch (e) {
            // Ignore parse errors on keep-alive
          }
        }
      }
    }

    if (buffer && buffer.trim().startsWith('data: ')) {
      try {
        const data = JSON.parse(buffer.trim().slice(6));
        if (data.event === 'token' && onToken) {
          onToken(data.token, data.lang_code);
        } else if (data.event === 'done' && onDone) {
          onDone(data.full_text, data.lang_code, data);
        }
      } catch (e) {}
    }
  } catch (err) {
    if (onError) onError(err);
  }
};

export const CHAT_REQUEST_TIMEOUT_MS = 90_000;

export const sendChatPrompt = async (
  prompt,
  ragContext = null,
  language = 'auto',
  emotion = 'neutral',
  sessionId = 'default_session',
  roomNumber = null,
  externalSignal = null,
  demographics = null,
  onWaiting = null
) => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    abort();
  }, CHAT_REQUEST_TIMEOUT_MS);
  const waitingTimer = onWaiting && setTimeout(() => {
    if (!controller.signal.aborted) onWaiting();
  }, 8000);

  if (externalSignal?.aborted) abort();
  else externalSignal?.addEventListener('abort', abort, { once: true });

  try {
    await waitForPendingSessionTurns(sessionId, 300);
    const response = await fetch(`${API_BASE_URL}/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
      body: JSON.stringify({
        session_id: sessionId,
        prompt: prompt,
        rag_context: ragContext,
        language: language,
        preferred_language: demographics?.preferredLanguage || null,
        emotion: emotion,
        room_number: roomNumber,
        age_group: demographics?.age_group || demographics?.ageGroup || 'adult',
        gender: demographics?.gender || 'unknown',
      }),
    });

    if (!response.ok) {
      throw new Error(`Server returned status ${response.status}`);
    }

    return await response.json();
  } catch (error) {
    if (timedOut && !externalSignal?.aborted) {
      const isEnglish = (demographics?.preferredLanguage || language).toLowerCase().startsWith('en');
      return {
        response: isEnglish ? "I couldn't finish answering your question. Please try again."
          : 'Dạ, em chưa trả lời được câu hỏi này. Quý khách vui lòng hỏi lại giúp em nhé ạ.',
        lang_code: isEnglish ? 'en-US' : 'vi-VN',
        error: 'Chat request timed out',
      };
    }
    const isAborted =
      Boolean(controller.signal.aborted) ||
      Boolean(externalSignal?.aborted) ||
      error?.name === 'AbortError' ||
      error?.code === 20 ||
      /abort|cancel/i.test(error?.message || '');

    if (isAborted) {
      return {
        aborted: true,
        response: '',
        error: 'Request aborted',
      };
    }

    console.error('[AIApi] sendChatPrompt error:', error?.message || error);
    return {
      response: 'Dạ, hiện tại có gián đoạn kết nối tới AI Server.',
      error: error?.message || 'Unknown network error',
    };
  } finally {
    clearTimeout(timeoutId);
    clearTimeout(waitingTimer);
    externalSignal?.removeEventListener('abort', abort);
  }
};

export const extractIntent = async (userSpeech, sessionId = 'default_session', roomNumber = null) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const response = await fetch(`${API_BASE_URL}/intent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
      body: JSON.stringify({
        session_id: sessionId,
        user_speech: userSpeech,
        room_number: roomNumber,
      }),
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`Server returned status ${response.status}`);
    }

    const data = await response.json();
    return data;
  } catch (error) {
    clearTimeout(timeoutId);
    return {
      action: 'unknown',
      error: error.message,
    };
  }
};

export const resetSession = async (sessionId = 'default_session') => {
  try {
    await waitForPendingSessionTurns(sessionId, 2000);
    const response = await fetch(`${API_BASE_URL}/session/reset`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        session_id: sessionId,
      }),
    });
    return await response.json();
  } catch (error) {
    return { success: false, error: error.message };
  }
};

export const flushSession = async (sessionId = 'default_session') => {
  try {
    await waitForPendingSessionTurns(sessionId, 2000);
    const response = await fetch(`${API_BASE_URL}/session/flush`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        session_id: sessionId,
      }),
    });
    return await response.json();
  } catch (error) {
    return { success: false, error: error.message };
  }
};

export const synthesizeSpeech = async (text, optionsOrProvider = 'edge', voice = null, language = 'vi-VN', optionalSignal = null) => {
  let provider = 'edge';
  let targetVoice = voice;
  let targetLang = language;
  let externalSignal = optionalSignal;
  let timeoutMs = 32000;
  let targetRate = null;

  if (typeof optionsOrProvider === 'object' && optionsOrProvider !== null) {
    targetRate = optionsOrProvider.rate ?? null;
    targetVoice = optionsOrProvider.voice || voice;
    targetLang = optionsOrProvider.language || language;
    const defaultProvider = String(targetLang || '').toLowerCase().startsWith('en') ? 'edge' : 'vieneu';
    provider = optionsOrProvider.provider || defaultProvider;
    externalSignal = optionsOrProvider.signal || optionalSignal || null;
    if (typeof optionsOrProvider.timeoutMs === 'number' && optionsOrProvider.timeoutMs > 0) {
      timeoutMs = optionsOrProvider.timeoutMs;
    }
  } else if (typeof optionsOrProvider === 'string') {
    provider = optionsOrProvider;
  }

  const cleanText = typeof text === 'string' ? text.trim() : '';
  if (!cleanText) {
    return {
      audio_base64: '',
      mime_type: 'audio/mp3',
      provider_used: 'none',
      error_code: 'TTS_INPUT_EMPTY',
      error_detail: 'Input text is empty before calling /tts',
      error: 'TTS_INPUT_EMPTY: Input text is empty before calling /tts',
    };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }

  try {
    const response = await fetch(`${API_BASE_URL}/tts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
      body: JSON.stringify({
        text: cleanText,
        provider,
        voice: targetVoice,
        language: targetLang,
        rate: targetRate,
      }),
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const statusDetail = `TTS Server returned HTTP ${response.status}`;
      return {
        audio_base64: '',
        mime_type: 'audio/mp3',
        provider_used: 'none',
        error_code: 'TTS_PROVIDER_ERROR',
        error_detail: statusDetail,
        error: `TTS_PROVIDER_ERROR: ${statusDetail}`,
      };
    }

    let data = null;
    try {
      data = await response.json();
    } catch (parseErr) {
      return {
        audio_base64: '',
        mime_type: 'audio/mp3',
        provider_used: 'none',
        error_code: 'TTS_RESPONSE_INVALID',
        error_detail: `Invalid JSON from /tts: ${parseErr.message}`,
        error: `TTS_RESPONSE_INVALID: ${parseErr.message}`,
      };
    }

    if (!data || typeof data !== 'object' || typeof data.audio_base64 !== 'string') {
      return {
        audio_base64: '',
        mime_type: 'audio/mp3',
        provider_used: 'none',
        error_code: 'TTS_RESPONSE_INVALID',
        error_detail: 'Missing audio_base64 field in /tts response',
        error: 'TTS_RESPONSE_INVALID: Missing audio_base64 field in /tts response',
      };
    }

    if (!data.audio_base64.trim()) {
      const errCode = data.error_code || 'TTS_AUDIO_EMPTY';
      const errDetail = data.error_detail || `Provider ${data.provider_used || provider} returned empty audio_base64`;
      return {
        ...data,
        audio_base64: '',
        error_code: errCode,
        error_detail: errDetail,
        error: `${errCode}: ${errDetail}`,
      };
    }

    return {
      ...data,
      error_code: null,
      error_detail: null,
    };
  } catch (error) {
    clearTimeout(timeoutId);
    if (error?.name === 'AbortError' || controller.signal.aborted) {
      const code = timedOut ? 'TTS_TIMEOUT' : 'TTS_ABORTED';
      const detail = timedOut ? `TTS request timed out after ${timeoutMs}ms` : 'TTS request aborted by caller';
      return {
        aborted: !timedOut,
        audio_base64: '',
        mime_type: 'audio/mp3',
        provider_used: 'none',
        error_code: code,
        error_detail: detail,
        error: `${code}: ${detail}`,
      };
    }
    return {
      audio_base64: '',
      mime_type: 'audio/mp3',
      provider_used: 'none',
      error_code: 'TTS_PROVIDER_ERROR',
      error_detail: error.message || 'Network error calling /tts',
      error: `TTS_PROVIDER_ERROR: ${error.message || 'Network error calling /tts'}`,
    };
  }
};

/**
 * Lay danh sach tat ca phien hoi thoai (Chat Sessions)
 */
export const fetchChatSessions = async () => {
  try {
    const response = await fetch(`${API_BASE_URL}/sessions`, { headers: getAuthHeaders() });
    if (!response.ok) throw new Error(`HTTP error ${response.status}`);
    return await response.json();
  } catch (error) {
    console.warn('[AIApi] fetchChatSessions fallback:', error.message);
    return [];
  }
};

/**
 * Lay chi tiet cac luot tin nhan trong mot phien
 */
export const fetchSessionMessages = async (sessionId) => {
  try {
    const response = await fetch(`${API_BASE_URL}/sessions/${encodeURIComponent(sessionId)}/messages`, {
      headers: getAuthHeaders(),
    });
    if (!response.ok) throw new Error(`HTTP error ${response.status}`);
    return await response.json();
  } catch (error) {
    console.warn(`[AIApi] fetchSessionMessages fallback for ${sessionId}:`, error.message);
    return [];
  }
};

/**
 * Gui danh gia va nhan xet cua khach hang (1 - 5 sao)
 * Pass `{ strict: true }` (or call `submitFeedbackStrict`) to propagate server/network failures instead of returning a synthetic fallback ID.
 */
export const submitFeedback = async (feedbackData, options = {}) => {
  const strict = Boolean(options?.strict);
  const timeoutMs = Number(options?.timeoutMs) > 0 ? Number(options.timeoutMs) : 3000;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${API_BASE_URL}/feedback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
      body: JSON.stringify(feedbackData),
    });
    clearTimeout(timeoutId);
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(data?.detail || `HTTP error ${response.status}`);
    }
    if (!data?.id) {
      throw new Error('Missing feedback ID from server');
    }
    return data;
  } catch (error) {
    clearTimeout(timeoutId);
    if (strict) {
      throw error;
    }
    console.warn('[AIApi] submitFeedback fallback:', error.message);
    return {
      id: `fb_${Date.now()}`,
      ...feedbackData,
    };
  }
};

export const submitFeedbackStrict = (feedbackData, options = {}) =>
  submitFeedback(feedbackData, { timeoutMs: 5000, ...options, strict: true });

/**
 * Xem danh sach tat ca danh gia phan hoi cua khach hang
 */
export const fetchFeedbacks = async (category = null, limit = 50) => {
  try {
    const params = new URLSearchParams();
    if (category) params.append('category', category);
    if (limit) params.append('limit', limit);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const response = await fetch(`${API_BASE_URL}/feedback${qs}`, { headers: getAuthHeaders() });
    if (!response.ok) throw new Error(`HTTP error ${response.status}`);
    return await response.json();
  } catch (error) {
    console.warn('[AIApi] fetchFeedbacks fallback:', error.message);
    return [];
  }
};

/**
 * Chuyển đổi file âm thanh WAV thành văn bản thông qua Backend STT Engine
 * (Hỗ trợ nhận diện đa ngữ EN/VI trực tiếp từ tín hiệu âm thanh).
 */
export const transcribeCallAudio = async (
  audioBlob,
  { language = 'auto', preferredLang = 'en', signal = null } = {}
) => {
  try {
    const formData = new FormData();
    formData.append('file', audioBlob, 'call_speech.wav');
    formData.append('language', language);
    formData.append('preferred_lang', preferredLang);

    const response = await fetch(`${API_BASE_URL}/stt/transcribe`, {
      method: 'POST',
      body: formData,
      signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP error ${response.status}`);
    }

    const data = await response.json();
    return {
      success: Boolean(data?.success),
      text: (data?.text || '').trim(),
      detected_language: data?.detected_language || preferredLang,
      confidence: typeof data?.confidence === 'number' ? data.confidence : 0,
      provider: data?.provider || 'backend_stt',
    };
  } catch (error) {
    return {
      success: false,
      text: '',
      detected_language: preferredLang,
      confidence: 0,
      provider: 'none',
      error: error.message,
    };
  }
};

/**
 * Chuyển đổi file âm thanh WAV thành văn bản thông qua Backend STT Engine (tương thích ngược)
 */
export const transcribeAudio = async (audioBlob, language = 'vi') => {
  const res = await transcribeCallAudio(audioBlob, {
    language,
    preferredLang: language === 'en' ? 'en' : 'vi',
  });
  return res.text || '';
};

/**
 * Lấy cấu hình tốc độ phát và giọng nói hiện tại từ Backend
 */
export const getVoiceSettings = async () => {
  try {
    const res = await fetch(`${API_BASE_URL}/voice-settings`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (typeof window !== 'undefined' && data) {
      if (data.speech_rate !== undefined) localStorage.setItem('rora_speech_rate', data.speech_rate.toString());
      if (data.vi_voice) localStorage.setItem('rora_vi_voice', data.vi_voice);
      if (data.en_voice) localStorage.setItem('rora_en_voice', data.en_voice);
    }
    return data;
  } catch (err) {
    console.warn('[AIApi] getVoiceSettings error:', err.message);
    const savedRate = typeof window !== 'undefined' ? localStorage.getItem('rora_speech_rate') : null;
    return {
      speech_rate: savedRate ? parseFloat(savedRate) : 1.0,
      rate_percentage: '+0%',
      vi_voice: 'Trúc Ly',
      en_voice: 'en-US-JennyNeural',
      available_vi_voices: [
        {
          id: 'Trúc Ly',
          name: 'Trúc Ly',
          description: 'Nữ · Bắc · Phong cách tự nhiên',
          gender: 'female',
          region: 'north',
          featured: 2,
          provider: 'vieneu',
        },
      ],
    };
  }
};

/**
 * Admin cập nhật cấu hình tốc độ phát và giọng nói toàn hệ thống
 */
export const updateVoiceSettings = async ({ speech_rate, vi_voice: requestedViVoice }) => {
  const cleanedVi = typeof requestedViVoice === 'string' ? requestedViVoice.trim() : '';
  const vi_voice = cleanedVi && !['vi-VN-HoaiMyNeural', 'vi-VN-NamMinhNeural'].includes(cleanedVi)
    ? cleanedVi
    : 'Trúc Ly';
  const en_voice = 'en-US-JennyNeural';
  try {
    const res = await fetch(`${API_BASE_URL}/voice-settings`, {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ speech_rate, vi_voice, en_voice }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (typeof window !== 'undefined') {
      if (data?.speech_rate !== undefined) localStorage.setItem('rora_speech_rate', data.speech_rate.toString());
      if (data?.vi_voice) localStorage.setItem('rora_vi_voice', data.vi_voice);
      if (data?.en_voice) localStorage.setItem('rora_en_voice', data.en_voice);
      try {
        const bc = new BroadcastChannel('hcrobot_voice_settings');
        bc.postMessage({ type: 'VOICE_SETTINGS_UPDATED', ...data });
        bc.close();
      } catch {}
    }
    return data;
  } catch (err) {
    console.warn('[AIApi] updateVoiceSettings error:', err.message);
    if (typeof window !== 'undefined') {
      if (speech_rate !== undefined) localStorage.setItem('rora_speech_rate', speech_rate.toString());
      if (vi_voice) localStorage.setItem('rora_vi_voice', vi_voice);
      if (en_voice) localStorage.setItem('rora_en_voice', en_voice);
    }
    return {
      speech_rate,
      rate_percentage: '+0%',
      vi_voice: vi_voice || 'Trúc Ly',
      en_voice: en_voice || 'en-US-JennyNeural',
    };
  }
};

/**
 * Lấy cấu hình Persona & Văn phong nói chuyện của Robot
 */
export const getPersonaSettings = async () => {
  try {
    const res = await fetch(`${API_BASE_URL}/persona-settings`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('[AIApi] getPersonaSettings error:', err.message);
    return {
      bot_name: 'Rora',
      hotel_name: 'Aurora Grand Hotel',
      star_rating: 5,
      tone_style: 'luxury',
      pronoun_bot_vi: 'em hoặc Rora',
      pronoun_guest_vi: 'quý khách hoặc anh/chị',
      qr_cta_vi: 'Ngoài ra, Quý khách có thể quét mã QR trên màn hình để ghi nhớ chỉ dẫn nhé ạ.',
      qr_cta_en: 'In addition, you can scan the QR code on the screen to save the directions!',
      unhappy_empathy_vi: 'Khách đang có biểu cảm khó chịu hoặc chưa hài lòng, hãy phản hồi với thái độ xin lỗi chân thành, xoa dịu ân cần và cho biết nhân viên Concierge tại sảnh sẽ hỗ trợ ngay.',
      unhappy_empathy_en: 'The guest appears annoyed or dissatisfied. Respond with a sincere, caring apology and assure them that Concierge staff will assist right away.',
      out_of_scope_vi: 'Dạ Rora là trợ lý robot phục vụ tại khách sạn Aurora Grand Hotel và chỉ có thể hỗ trợ các thông tin, dịch vụ liên quan đến kỳ nghỉ của quý khách thôi ạ.',
      out_of_scope_en: 'I am Rora, your AI Concierge at Aurora Grand Hotel. I can only assist you with hotel amenities, services, and inquiries regarding your stay.',
    };
  }
};

/**
 * Admin cập nhật cấu hình Persona & Văn phong
 */
export const updatePersonaSettings = async (data) => {
  try {
    const res = await fetch(`${API_BASE_URL}/persona-settings`, {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('[AIApi] updatePersonaSettings error:', err.message);
    return data;
  }
};

/**
 * Khôi phục Persona mặc định
 */
export const resetPersonaSettings = async () => {
  try {
    const res = await fetch(`${API_BASE_URL}/persona-settings/reset`, {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('[AIApi] resetPersonaSettings error:', err.message);
    return null;
  }
};

/**
 * Phiên dịch nhanh câu nói trực tiếp trong cuộc gọi Video Call (Anh ⇄ Việt)
 * Tự động nhận diện ngôn ngữ và bỏ qua dịch nếu cùng ngôn ngữ đích
 */
export const quickTranslateText = async ({
  text,
  sourceLang = 'auto',
  targetLang = 'vi',
  sessionId = null,
  senderRole = 'guest',
  withAudio = true,
  context = [],
  signal,
}) => {
  if (!text || !text.trim()) {
    return {
      original_text: '',
      translated_text: '',
      source_lang: 'vi',
      target_lang: targetLang,
      needs_translation: false,
      audio_base64: null,
    };
  }

  try {
    const res = await fetch(`${API_BASE_URL}/translate`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: text.trim(),
        source_lang: sourceLang,
        target_lang: targetLang,
        session_id: sessionId,
        sender_role: senderRole,
        with_audio: withAudio,
        ...(Array.isArray(context) && context.length > 0 ? { context } : {}),
      }),
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    if (!signal?.aborted) console.warn('[AIApi] quickTranslateText fallback:', err.message);
    return {
      original_text: text,
      translated_text: text,
      source_lang: sourceLang === 'auto' ? 'vi' : sourceLang,
      target_lang: targetLang,
      needs_translation: false,
      error: err.message,
    };
  }
};
