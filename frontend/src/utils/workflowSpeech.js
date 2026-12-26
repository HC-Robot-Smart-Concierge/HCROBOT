const englishLanguage = (language) => /^(english|en(?:-|$))/i.test(language || '');

// The workflow editor stores 1x on new steps. Use the robot's configured pace for that preset.
export function workflowSpeechRate(params) {
  const speed = Number(params?.voice_speed);
  return Number.isFinite(speed) && speed > 0 && speed !== 1 ? speed : null;
}

export const workflowSpeechLanguage = (step, language) =>
  step?.params?.language || (step?.type !== 'GREET' && englishLanguage(language) ? 'en-US' : 'vi-VN');

export const isGuestConversationStep = (step) => step?.type === 'GREET' || step?.type === 'COMMUNICATE';

export const ESCORT_SPEECH_DEFAULTS = {
  escort_departure_text: { vi: 'Mời quý khách đi theo em ạ.', en: 'Please follow me.' },
  escort_arrival_text: { vi: 'Dạ, mình đã đến {destination} rồi ạ.', en: 'We have arrived at {destination}.' },
  escort_goodbye_text: { vi: 'Em xin chào và chúc quý khách một ngày tốt lành ạ.', en: 'Goodbye, and have a great day.' },
};

export function escortSpeechDraft(params, key, language) {
  const saved = params?.[`${key}_${language}`];
  if (typeof saved === 'string') return saved;
  const originalLanguage = englishLanguage(params?.language) ? 'en' : 'vi';
  return originalLanguage === language && typeof params?.[key] === 'string' ? params[key] : '';
}

export function escortSpeech(params, key, language, destination) {
  const text = escortSpeechDraft(params, key, language).trim() || ESCORT_SPEECH_DEFAULTS[key][language];
  return text.replaceAll('{destination}', () => destination);
}

export const WORKFLOW_FACE_EXPRESSIONS = {
  HAPPY_SMILE: { mode: 'happy', label: 'Mỉm cười' },
  SAD: { mode: 'sad', label: 'Buồn' },
  WELCOME: { mode: 'welcome', label: 'Chào đón' },
  LISTENING: { mode: 'listening', label: 'Lắng nghe' },
  LOOK_UP: { mode: 'look_up', label: 'Nhìn lên' },
  LOOK_LEFT: { mode: 'look_left', label: 'Nhìn sang trái' },
  LOOK_RIGHT: { mode: 'look_right', label: 'Nhìn sang phải' },
  LOOK_AROUND: { mode: 'look_around', label: 'Nhìn quanh' },
};

export function workflowFaceMode(step) {
  if (!['GREET', 'SPEAK'].includes(step?.type)) return null;
  return WORKFLOW_FACE_EXPRESSIONS[step.params?.face_expression]?.mode || null;
}

export const CHARGING_FAREWELL_PREVIEW_SECONDS = 8;

export const chargingFarewell = (language) => englishLanguage(language)
  ? 'I need to return to my charging station to rest. See you again!'
  : 'Dạ, em phải về trạm sạc để nghỉ ngơi. Hẹn gặp lại quý khách ạ.';

export function chargingFarewellStep(language) {
  return {
    step_id: '__charging_farewell',
    type: 'SPEAK',
    title: englishLanguage(language) ? 'Farewell' : 'Lời chào kết thúc',
    params: { speech_text: chargingFarewell(language), language, duration_sec: CHARGING_FAREWELL_PREVIEW_SECONDS },
  };
}

export function recommendationSpeech(step, recommendations, language) {
  const p = step?.params || {};
  const english = englishLanguage(language);
  const names = Array.isArray(recommendations) ? recommendations : [];
  const items = [...new Set(names.filter((item) => typeof item === 'string').map((item) => item.trim()).filter(Boolean))].slice(0, 3);
  if (!items.length && typeof p.highlight_item === 'string' && p.highlight_item.trim()) items.push(p.highlight_item.trim());
  const opening = p.speech_text || p.text;
  if (items.length) {
    return `${opening || (english ? 'Here are some services I recommend' : 'Dạ, em gợi ý quý khách những dịch vụ sau')}: ${items.join('. ')}.`;
  }
  return opening || (english
    ? 'Please ask the front desk about our hotel services.'
    : 'Dạ, quý khách có thể hỏi lễ tân về các dịch vụ của khách sạn ạ.');
}

export function requestSpeech(phase, language, ticket) {
  const english = englishLanguage(language);
  switch (phase) {
    case 'confirm': return english ? 'Please review and confirm your request.' : 'Dạ, quý khách vui lòng kiểm tra và xác nhận yêu cầu ạ.';
    case 'sent': return english
      ? `Your request has been sent.${ticket?.code ? ` Your reference code is ${ticket.code}.` : ''}`
      : `Dạ, em đã gửi yêu cầu của quý khách.${ticket?.code ? ` Mã yêu cầu là ${ticket.code}.` : ''}`;
    case 'wait': return english ? 'Please wait for a member of staff to assist you.' : 'Dạ, quý khách vui lòng chờ nhân viên đến hỗ trợ ạ.';
    case 'accepted': return english ? 'A member of staff has accepted your request.' : 'Dạ, nhân viên đã tiếp nhận yêu cầu của quý khách ạ.';
    case 'closed': return english ? 'This request has been closed.' : 'Dạ, yêu cầu này đã được đóng.';
    case 'error': return english ? 'I could not send your request. Please try again.' : 'Dạ, em chưa gửi được yêu cầu. Quý khách vui lòng thử lại ạ.';
    default: return english ? 'Please enter the details of your request.' : 'Dạ, quý khách vui lòng nhập thông tin yêu cầu ạ.';
  }
}

export function feedbackSpeech(step, language, saved = false) {
  const english = englishLanguage(language);
  const p = step?.params || {};
  return saved
    ? p.thank_you_message || (english ? 'Thank you for your feedback.' : 'Dạ, em cảm ơn quý khách đã đánh giá ạ.')
    : p.question_text || p.speech_text || (english
      ? 'Please rate your experience.'
      : 'Dạ, quý khách vui lòng đánh giá trải nghiệm của mình ạ.');
}

export function workflowStepSpeech(step, language, { preview = false } = {}) {
  const p = step?.params || {};
  const english = englishLanguage(language);
  switch (step?.type) {
    case 'GREET': return p.greeting_text || p.speech_text || p.text || (english ? 'Welcome!' : 'Dạ, em xin chào quý khách!');
    case 'SPEAK': return p.speech_text || p.text || '';
    case 'COMMUNICATE': return p.initial_prompt || p.speech_text || p.text || (english ? 'How can I help you?' : 'Dạ, em có thể giúp gì cho quý khách ạ?');
    case 'CHOICE': return p.prompt || p.speech_text || (english ? 'Please choose an option.' : 'Dạ, quý khách vui lòng chọn một mục ạ.');
    case 'SHOW': {
      const mode = p.content_id || p.screen_mode || p.screen_type;
      if (mode === 'UI_RATING' || mode === 'FEEDBACK') return feedbackSpeech(step, language);
      if (p.speech_text || p.text) return p.speech_text || p.text;
      if (mode === 'LOW_BATTERY') return '';
      if (mode === 'UI_CONFIRMATION' || mode === 'CONFIRMATION') return requestSpeech('confirm', language);
      if (mode === 'UI_SERVICE_FORM' || mode === 'SERVICE_FORM' || mode === 'UI_WAKEUP_FORM') return requestSpeech('details', language);
      if (mode === 'UI_WAITING_STAFF' || mode === 'CALL_STAFF_WAIT') return requestSpeech('wait', language);
      if (p.display_banner) return p.display_banner;
      if (['UI_LANG', 'LANGUAGE_SELECTOR', 'LANGUAGE_SELECT'].includes(mode)) {
        return english ? 'Please choose your language.' : 'Dạ, quý khách vui lòng chọn ngôn ngữ ạ.';
      }
      if (['MAP_WAYFINDING', 'SHOW_QR_NAVIGATION', 'UI_QR_MAP'].includes(mode)) {
        return english ? 'Please see the directions on the screen.' : 'Dạ, quý khách có thể xem hướng dẫn trên màn hình ạ.';
      }
      if (['SERVICES_GRID', 'UI_MAIN_MENU', 'DINING_MENU', 'RESTAURANT_ORDER', 'UI_CATEGORIES', 'UI_RECOMMEND_LIST'].includes(mode)) {
        return english ? 'Please choose a service on the screen.' : 'Dạ, quý khách vui lòng chọn dịch vụ trên màn hình ạ.';
      }
      return '';
    }
    case 'MOVE': return p.broadcast_speech || p.speech_text || '';
    case 'FEEDBACK': return feedbackSpeech(step, language);
    case 'RECOMMEND': return recommendationSpeech(step, [], language);
    case 'CREATE_REQUEST': return preview && p.service_type !== 'ROBOT_CHARGING'
      ? (p.speech_text || requestSpeech('details', language)) : '';
    default: return '';
  }
}
