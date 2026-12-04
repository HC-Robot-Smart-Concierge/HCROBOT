import React, { useState, useEffect, useRef } from 'react';
import { isNoFurtherHelpOrThankYou } from '../../utils/robotFeedbackFlow';
import {
  X,
  Car,
  CheckCircle2,
  AlertCircle,
  Phone,
  UserCheck,
  Mic,
  Send,
  Users,
  Building,
  RefreshCw,
} from 'lucide-react';
import { createTaxiRequest } from '../../services/taxiApi';
import { useTaxiPartners } from '../../hooks/useGuestServiceOptions';
import {
  extractTaxiRequirements,
  taxiAssistanceReplyKind,
  buildTaxiBookingPayload,
  taxiVehicleLabel,
  normalizeTaxiSpeech,
} from '../../utils/taxiAssistance';
export { buildTaxiBookingPayload } from '../../utils/taxiAssistance';

export function getTaxiOptionsPrompt(room, isEn = false) {
  const intro = room ? (isEn ? `Room ${room} is verified. ` : `Dạ phòng ${room} đã được xác thực. `) : '';
  return intro + (isEn
    ? 'You have two options: option one, call a taxi company yourself; option two, ask our staff to arrange a taxi. Which would you prefer?'
    : 'Quý khách có hai lựa chọn: lựa chọn một, tự gọi cho hãng taxi; lựa chọn hai, nhờ nhân viên đặt xe giúp. Quý khách muốn chọn cách nào ạ?');
}

export const AUTO_CLOSE_SECONDS = 45;
export const CONFIRMED_AUTO_CLOSE_SECONDS = 5;

export function startAutoCloseTimer({ durationSeconds, onTick, onExpire }) {
  const safeSeconds = Math.max(1, Number(durationSeconds) || 1);
  const closeAt = Date.now() + safeSeconds * 1000;
  let stopped = false;
  let intervalId = null;
  let timeoutId = null;

  const cleanup = () => {
    stopped = true;
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
  };

  const expireOnce = () => {
    if (stopped) return;
    cleanup();
    if (typeof onTick === 'function') onTick(0);
    if (typeof onExpire === 'function') onExpire();
  };

  if (typeof onTick === 'function') onTick(safeSeconds);
  timeoutId = setTimeout(expireOnce, safeSeconds * 1000);
  intervalId = setInterval(() => {
    const remainingMs = closeAt - Date.now();
    if (remainingMs <= 0) {
      expireOnce();
      return;
    }
    if (typeof onTick === 'function') {
      onTick(Math.ceil(remainingMs / 1000));
    }
  }, 500);

  return cleanup;
}

export function getTaxiSelfBookingAnnouncement(isEn = false) {
  return isEn
    ? 'Here is the directory of trusted taxi hotlines in Da Nang. This screen will turn off automatically after 45 seconds or when you say thank you.'
    : 'Dạ, đây là danh bạ số điện thoại các hãng taxi uy tín tại Đà Nẵng. Màn hình sẽ tự tắt sau 45 giây hoặc khi quý khách nói cảm ơn ạ.';
}

export function getTaxiSelfBookingNotice(isEn = false) {
  return isEn
    ? 'Auto-closes in 45 seconds or when you say "Thank you".'
    : 'Màn hình tự tắt sau 45 giây hoặc khi quý khách nói "Cảm ơn".';
}

export function getTaxiCloseFollowUpMessage({ justBooked = false, closeReason = 'manual', isEn = false } = {}) {
  if (justBooked && closeReason === 'voice_dismiss') {
    return null;
  }
  if (justBooked) {
    return isEn
      ? 'Your taxi request has been sent to our support desk! How may I assist you further?'
      : 'Dạ yêu cầu đặt xe taxi của quý khách đã được chuyển tới bộ phận hỗ trợ đặt xe rồi ạ! Em có thể hỗ trợ thêm gì cho quý khách nữa không ạ?';
  }
  if (closeReason === 'voice_dismiss') {
    return isEn
      ? 'You are welcome! Would you like any further assistance?'
      : 'Dạ vâng, quý khách có cần em hỗ trợ gì thêm không ạ?';
  }
  if (closeReason === 'auto') {
    return isEn
      ? 'Would you like any further assistance?'
      : 'Dạ vâng, quý khách có cần em hỗ trợ gì thêm không ạ?';
  }
  return null;
}

export function isDismissVoiceIntent(transcript) {
  return /cảm ơn|cám ơn|cam on|thank you|thanks|không cần(?: gì| nữa)?|khong can(?: gi| nua)?|không còn(?: gì)?(?: cần)? hỗ trợ|nothing else|no thanks|tắt|tat|đóng|dong|xong rồi|xong roi|được rồi|duoc roi|ok rồi|thôi|thoát|quay lại|close|dismiss/i.test(String(transcript || '').normalize('NFC'));
}

export function isExplicitEndConversationIntent(transcript) {
  return /(không còn(?: gì)?(?: cần)? hỗ trợ|khong con(?: gi)?(?: can)? ho tro|không còn gì(?: nữa)?|khong con gi(?: nua)?|không cần hỗ trợ|khong can ho tro|không cần gì(?: thêm| nữa)?|khong can gi(?: them| nua)?|không cần nữa|khong can nua|không có yêu cầu gì thêm|không có gì nữa|tạm biệt|tam biet|hẹn gặp lại|kết thúc phiên|no more help|no further assistance|nothing else|nothing more|do not need anything|don't need anything|\bbye\b|\bgoodbye\b)/i.test(String(transcript || '').normalize('NFC'));
}

export function isSelfBookingVoiceIntent(transcript) {
  const clean = normalizeTaxiSpeech(transcript).replace(/[.!?,]+$/g, '');
  if (!clean) return false;
  if (/\bkhong\s+(?:muon\s+|can\s+)?tu\s+(?:goi|dat|lien he|book)\b/.test(clean)) return false;

  const negatesStaff = /\bkhong\s+(?:muon\s+|can\s+)?(?:nho\s+)?(?:nhan vien|le tan|concierge|staff)\b/.test(clean);
  const mentionsStaff = /\b(nho\s+(?:nhan vien|le tan|dat|goi|book)|nhan vien|le tan|concierge|staff|(?:dat|goi|book)\s+(?:xe\s+|taxi\s+)?(?:gium|dum|giup|ho)|for me)\b/.test(clean);
  if (mentionsStaff && !negatesStaff) return false;

  return /\b(tu dat|tu goi|tu lien he|tu book|tu alo|goi truc tiep|(?:de|cho)\s+(?:toi|minh|anh|chi|em)\s+(?:tu\s+)?goi|cho\s+(?:toi\s+|minh\s+|anh\s+|chi\s+|em\s+)?(?:xin\s+|xem\s+)?(?:so|danh ba|bang so)|lay so|so dien thoai|so taxi|so hang|danh ba|hotline|first option|first one|first choice|call (?:it |a taxi |the taxi |them )?myself|book (?:it |a taxi )?myself|i(?:'ll| will) call|let me call|self[- ]?(?:book|booking|call)|taxi numbers?|phone numbers?|thu nhat|dau tien)\b/.test(clean)
    || /\b(?:option|choice|method|way|number|lua chon|phuong an|cach|chon|cai|so|muc)\s+(?:so\s+|thu\s+|cach\s+|cai\s+)?(?:1|one|mot|nhat|dau|dau tien)\b(?!\s*(?:nguoi|khach|cho|vali|kien|chiec|bag|seat|passenger|person|people|pax))/.test(clean)
    || /^(?:da|vang|u|uh|ok|okay|toi|minh|anh|chi|em|cho toi|cho minh)?\s*(?:chon|lay)?\s*(?:1|one|mot)(?:\s+(?:di|nhe|nha|a|thoi|please))?$/.test(clean);
}

export function isConciergeVoiceIntent(transcript) {
  const clean = normalizeTaxiSpeech(transcript).replace(/[.!?,]+$/g, '');
  if (!clean) return false;
  if (/\bkhong\s+(?:muon\s+|can\s+)?(?:nho\s+)?(?:nhan vien|le tan|concierge|staff)\b/.test(clean)) return false;
  if (/\btu\s+(?:goi|dat|lien he|book)\b/.test(clean) && !/\bkhong\s+(?:muon\s+|can\s+)?tu\s+(?:goi|dat|lien he|book)\b/.test(clean)) {
    return false;
  }

  return /\b(nho\s+(?:nhan vien|le tan|ben khach san|khach san|cac ban|nguoi|em|ban|dat|goi|book)|(?:de|cho)\s+(?:nhan vien|le tan)|nhan vien|le tan|concierge|ho tro\s+(?:dat|goi)|(?:dat|goi|book)\s+(?:xe\s+|taxi\s+)?(?:gium|dum|giup|ho)|second option|second one|second choice|(?:ask\s+|let\s+|have\s+)?staff(?:\s+(?:to\s+)?(?:book|arrange|call|help|please))?|reception|front desk|(?:book|arrange|call)\s+(?:it\s+|a taxi\s+|one\s+)?for me|help me\s+(?:book|arrange|call)|thu hai|thu 2)\b/.test(clean)
    || /\b(?:option|choice|method|way|number|lua chon|phuong an|cach|chon|cai|so|muc)\s+(?:so\s+|thu\s+|cach\s+|cai\s+)?(?:2|two|hai|sau|cuoi)\b(?!\s*(?:nguoi|khach|cho|vali|kien|chiec|bag|seat|passenger|person|people|pax))/.test(clean)
    || /^(?:da|vang|u|uh|ok|okay|toi|minh|anh|chi|em|cho toi|cho minh)?\s*(?:chon|lay)?\s*(?:2|two|hai)(?:\s+(?:di|nhe|nha|a|thoi|please))?$/.test(clean);
}

export function isConfirmVoiceIntent(transcript) {
  if (isEditVoiceIntent(transcript)) return false;
  return /đúng rồi|dung roi|chính xác|chinh xac|xác nhận|xac nhan|chuẩn rồi|chuan roi|gửi đi|gui di|gửi yêu cầu|gui yeu cau|đồng ý|dong y|được rồi|duoc roi|\b(?:ok|okay|yes|correct|confirm)\b/i.test(transcript || '');
}

export function isEditVoiceIntent(transcript) {
  return /chưa đúng|chua dung|không đúng|khong dung|sai rồi|sai roi|sửa lại|sua lai|chỉnh sửa|thay đổi|thay doi|chọn lại|chon lai|sửa|sua|đừng|chưa xác nhận|không xác nhận|\b(?:no|not|wrong|edit|change)\b|don['’]t|do not/i.test(transcript || '');
}

export const RobotTaxiModal = ({
  isOpen, onClose, activeRoomNumber = null, initialMode = 'self_booking',
  initialRequest = '', destination = null, language = 'Tiếng Việt', lastVoiceTranscript = '',
  onSuccess, onSelfBookingOpened, speak, onStartTalk, onStopListening, isListening = false, isRobotSpeaking = false, liveTranscript = '',
}) => {
  const taxiPartners = useTaxiPartners(isOpen);
  const isEn = language === 'English' || language === 'EN';
  const langCode = isEn ? 'en-US' : 'vi-VN';
  const t = (vi, en) => (isEn ? en : vi);
  const [mode, setMode] = useState(initialMode);
  const [stage, setStage] = useState('requirements'); // 'requirements' | 'confirm'
  const [requirements, setRequirements] = useState({ partySize: null, vehicleType: null });
  // Ghi chú CHỈ nhận từ bàn phím để tránh STT nghe nhầm câu hội thoại thành yêu cầu của khách
  const [typedNote, setTypedNote] = useState('');
  const [typedRequirements, setTypedRequirements] = useState('');
  const [voiceGuidance, setVoiceGuidance] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmedTicket, setConfirmedTicket] = useState(null);
  const [countdown, setCountdown] = useState(AUTO_CLOSE_SECONDS);
  const submitLockRef = useRef(false);
  const lastProcessedTranscriptRef = useRef('');
  const onCloseRef = useRef(onClose);
  const onSelfBookingOpenedRef = useRef(onSelfBookingOpened);
  const isOpenRef = useRef(isOpen);
  const requestVersionRef = useRef(0);
  onCloseRef.current = onClose;
  onSelfBookingOpenedRef.current = onSelfBookingOpened;
  isOpenRef.current = isOpen;

  const describeRequirements = (details = requirements) => {
    const pax = details.partySize
      ? (isEn ? `${details.partySize} ${details.partySize === 1 ? 'passenger' : 'passengers'}` : `${details.partySize} khách`)
      : null;
    const car = details.vehicleType ? taxiVehicleLabel(details.vehicleType, isEn).toLowerCase() : null;
    if (pax && car) return `${pax}, ${car}`;
    if (pax) return pax;
    if (car) return car;
    return t('nhờ nhân viên tư vấn loại xe', 'staff will advise a suitable car');
  };

  const askRequirements = () => t(
    'Quý khách cần đặt xe cho bao nhiêu người hoặc cần xe mấy chỗ ạ?',
    'How many passengers will be travelling, or how many seats would you like?'
  );
  const askConfirm = (details = requirements) => t(
    `Dạ em ghi nhận đặt xe${destination ? ` đến ${destination}` : ''} (${describeRequirements(details)}). Nếu có ghi chú thêm, quý khách vui lòng gõ trên màn hình, hoặc nói Gửi yêu cầu để hoàn tất ạ.`,
    `Got it${destination ? `, a taxi to ${destination}` : ''} (${describeRequirements(details)}). You can type an optional note on the screen, or say Send request to finish.`
  );
  const say = (message, listen = true) => {
    setVoiceGuidance(message);
    const version = requestVersionRef.current;
    if (typeof speak === 'function') {
      speak(message, langCode, () => {
        if (listen && isOpenRef.current && version === requestVersionRef.current && !submitLockRef.current) {
          onStartTalk?.({ silent: true });
        }
      });
    }
  };
  const beginAssistance = (request = initialRequest) => {
    const details = extractTaxiRequirements(request);
    setRequirements(details);
    setTypedNote('');
    setTypedRequirements('');
    setConfirmedTicket(null);
    setErrorMsg('');
    setMode('concierge_booking');
    const hasDetails = Boolean(details.partySize || details.vehicleType);
    setStage(hasDetails ? 'confirm' : 'requirements');
    say(hasDetails ? askConfirm(details) : askRequirements());
  };

  useEffect(() => {
    requestVersionRef.current += 1;
    lastProcessedTranscriptRef.current = '';
    if (!isOpen) return;
    submitLockRef.current = false;
    setIsSubmitting(false);
    setConfirmedTicket(null);
    setErrorMsg('');
    setTypedNote('');
    setTypedRequirements('');
    setMode(initialMode);
    if (initialMode === 'concierge_booking') beginAssistance();
  }, [isOpen, initialMode]);

  useEffect(() => {
    if (isOpen && mode === 'self_booking') {
      onSelfBookingOpenedRef.current?.();
    }
  }, [isOpen, mode]);

  useEffect(() => {
    if (!isOpen || !['self_booking', 'concierge_confirmed'].includes(mode)) return;
    return startAutoCloseTimer({
      durationSeconds: mode === 'concierge_confirmed' ? CONFIRMED_AUTO_CLOSE_SECONDS : AUTO_CLOSE_SECONDS,
      onTick: setCountdown,
      onExpire: () => onCloseRef.current?.('auto'),
    });
  }, [isOpen, mode]);

  const submitRequest = async (details = requirements, noteText = typedNote) => {
    if (submitLockRef.current || confirmedTicket) return;
    if (!activeRoomNumber) {
      setErrorMsg(t('Vui lòng xác thực phòng trước khi gửi yêu cầu.', 'Please verify your room before sending the request.'));
      return;
    }
    submitLockRef.current = true;
    setIsSubmitting(true);
    setErrorMsg('');
    const version = requestVersionRef.current;
    try {
      const result = await createTaxiRequest(buildTaxiBookingPayload({
        activeRoomNumber,
        ...details,
        destination,
        note: String(noteText || '').trim(),
      }));
      if (!result?.ticket_code && !result?.id) throw new Error('Missing request ID');
      if (!isOpenRef.current || version !== requestVersionRef.current) return;
      setConfirmedTicket(result);
      setMode('concierge_confirmed');
      onSuccess?.(result);
      say(t(
        'Em đã gửi yêu cầu cho nhân viên đặt xe giúp. Nhân viên sẽ liên hệ theo thông tin phòng của quý khách ạ.',
        'Your request has been sent to our staff to arrange a taxi. They can contact you using your room details.'
      ), false);
    } catch {
      if (isOpenRef.current && version === requestVersionRef.current) {
        setErrorMsg(t('Chưa gửi được yêu cầu. Quý khách vui lòng thử lại.', 'Could not send your request. Please try again.'));
      }
    } finally {
      if (version === requestVersionRef.current) {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const processReply = (rawReply) => {
    const reply = String(rawReply || '').trim();
    if (!reply || submitLockRef.current) return;
    if (mode === 'self_booking' || mode === 'concierge_confirmed') {
      const explicitEnd = isExplicitEndConversationIntent(reply);
      const isDismiss = isDismissVoiceIntent(reply) || isNoFurtherHelpOrThankYou(reply);
      if (explicitEnd || isDismiss) onClose?.('voice_dismiss', explicitEnd);
      return;
    }
    if (mode === 'options') {
      if (isSelfBookingVoiceIntent(reply)) {
        setMode('self_booking');
        say(getTaxiSelfBookingAnnouncement(isEn));
      } else if (isConciergeVoiceIntent(reply)) beginAssistance([initialRequest, reply].filter(Boolean).join('\n'));
      else if (taxiAssistanceReplyKind(reply) === 'cancel') onClose?.();
      else say(getTaxiOptionsPrompt(null, isEn));
      return;
    }
    const kind = taxiAssistanceReplyKind(reply);
    if (kind === 'cancel') { onClose?.(); return; }
    if (kind === 'hold') {
      say(t(
        'Em chưa gửi yêu cầu. Quý khách có thể nhập ghi chú trên màn hình rồi bấm Gửi yêu cầu khi sẵn sàng ạ.',
        'I have not sent the request. You can type a note on the screen and tap Send request when ready.'
      ), false);
      return;
    }
    const parsed = extractTaxiRequirements(reply, { allowBareCount: stage === 'requirements' });
    const hasDetails = Boolean(parsed.partySize || parsed.vehicleType);
    if (kind === 'edit' && !hasDetails) {
      setRequirements({ partySize: null, vehicleType: null });
      setStage('requirements');
      say(askRequirements());
      return;
    }
    const nextDetails = {
      partySize: parsed.partySize ?? requirements.partySize,
      vehicleType: parsed.vehicleType ?? requirements.vehicleType,
    };
    if (stage === 'requirements') {
      if (hasDetails || kind === 'unsure') {
        setRequirements(nextDetails);
        setStage('confirm');
        say(askConfirm(nextDetails));
      } else {
        say(askRequirements());
      }
      return;
    }
    // stage === 'confirm': chỉ nhận sửa số khách/xe hoặc xác nhận gửi; KHÔNG ghi âm thành ghi chú
    if (hasDetails) {
      setRequirements(nextDetails);
      if (kind === 'send' || isConfirmVoiceIntent(reply)) {
        void submitRequest(nextDetails, typedNote);
      } else {
        say(askConfirm(nextDetails));
      }
      return;
    }
    if (kind === 'send' || isConfirmVoiceIntent(reply)) {
      void submitRequest(requirements, typedNote);
      return;
    }
    say(t(
      'Để tránh ghi sai, phần ghi chú quý khách vui lòng gõ trên màn hình, hoặc nói Gửi yêu cầu để hoàn tất ạ.',
      'To avoid transcription errors, please type any note on the screen, or say Send request to finish.'
    ));
  };

  useEffect(() => {
    if (!isOpen || !lastVoiceTranscript) { lastProcessedTranscriptRef.current = ''; return; }
    if (lastProcessedTranscriptRef.current === lastVoiceTranscript) return;
    lastProcessedTranscriptRef.current = lastVoiceTranscript;
    processReply(lastVoiceTranscript);
  }, [isOpen, lastVoiceTranscript, mode, stage, requirements, typedNote, isSubmitting]);

  if (!isOpen) return null;

  const headerTitle = mode === 'self_booking'
    ? t('Danh Bạ Taxi Uy Tín', 'Trusted Taxi Directory')
    : mode === 'concierge_confirmed'
      ? t('Đã Tiếp Nhận Yêu Cầu', 'Taxi Request Dispatched')
      : mode === 'options'
        ? t('Đặt Xe & Gọi Taxi', 'Taxi & Ride Service')
        : t('Nhờ Nhân Viên Đặt Xe', 'Staff Taxi Arrangement');

  const headerSubtitle = mode === 'self_booking'
    ? t('Quý khách có thể gọi trực tiếp một trong các tổng đài bên dưới', 'Call any trusted partner hotline below directly')
    : mode === 'concierge_confirmed'
      ? t('Bộ phận điều phối xe sảnh đã nhận được yêu cầu', 'Lobby transportation team has been notified')
      : mode === 'options'
        ? t('Chọn phương thức đặt xe phù hợp với quý khách', 'Select how you would like to arrange your ride')
        : t('Cung cấp số khách hoặc loại xe để nhân viên đặt giúp', 'Tell us passenger count or car size so staff can arrange it');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150 select-none overscroll-contain font-sans">
      <section
        role="dialog"
        aria-modal="true"
        aria-label={headerTitle}
        className="w-full max-w-xl max-h-[calc(100dvh-1.5rem)] overflow-hidden rounded-3xl border border-[#E3DFD5] bg-[#FAF8F5] text-[#1A1917] shadow-2xl flex flex-col"
      >
        {/* Header đồng bộ chuẩn Kiosk Light Theme với các bảng yêu cầu dịch vụ khác */}
        <header className="px-4 sm:px-5 py-3.5 bg-white border-b border-[#E3DFD5] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#EFECE4] border border-[#E3DFD5] text-stone-800 flex items-center justify-center shrink-0">
              <Car className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold text-stone-900 truncate leading-tight">
                {headerTitle}
              </h2>
              <p className="text-[11px] text-stone-500 truncate mt-0.5">
                {headerSubtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeRoomNumber && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F5F2EB] border border-[#E3DFD5] text-[11px] font-bold text-stone-800 whitespace-nowrap">
                <Building className="w-3 h-3 text-stone-500 shrink-0" />
                <span>{t('Phòng', 'Room')} {activeRoomNumber}</span>
              </span>
            )}
            <button
              type="button"
              onClick={() => onClose?.()}
              disabled={isSubmitting}
              aria-label={t('Đóng', 'Close')}
              title={t('Đóng', 'Close')}
              className="w-8 h-8 rounded-full bg-stone-100 hover:bg-stone-200 text-stone-500 hover:text-stone-800 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-3.5 custom-scrollbar overscroll-contain touch-pan-y">
          {errorMsg && (
            <div role="alert" className="p-2.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* 0. LỰA CHỌN 2 PHƯƠNG ÁN ĐẶT XE */}
          {mode === 'options' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => {
                  setMode('self_booking');
                  say(getTaxiSelfBookingAnnouncement(isEn));
                }}
                className="p-4 rounded-2xl bg-white hover:bg-stone-50 border border-[#E3DFD5] hover:border-stone-400 shadow-2xs hover:shadow-md transition-all text-left cursor-pointer active:scale-[0.99] group flex flex-col justify-between gap-3"
              >
                <div className="w-10 h-10 rounded-xl bg-[#EFECE4] border border-[#E3DFD5] text-stone-800 group-hover:bg-[#1A1917] group-hover:text-white flex items-center justify-center transition-colors">
                  <Phone className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs sm:text-sm font-extrabold text-stone-900">
                    {t('1. Tự gọi hãng taxi', '1. Call a taxi directly')}
                  </p>
                  <p className="text-[11px] text-stone-500 mt-0.5 leading-snug">
                    {t('Xem bảng số tổng đài các hãng taxi uy tín tại Đà Nẵng', 'View trusted Da Nang taxi hotlines on screen')}
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => beginAssistance()}
                className="p-4 rounded-2xl bg-white hover:bg-stone-50 border border-[#E3DFD5] hover:border-stone-400 shadow-2xs hover:shadow-md transition-all text-left cursor-pointer active:scale-[0.99] group flex flex-col justify-between gap-3"
              >
                <div className="w-10 h-10 rounded-xl bg-[#EFECE4] border border-[#E3DFD5] text-stone-800 group-hover:bg-[#1A1917] group-hover:text-white flex items-center justify-center transition-colors">
                  <UserCheck className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs sm:text-sm font-extrabold text-stone-900">
                    {t('2. Nhờ nhân viên đặt xe', '2. Ask staff to arrange')}
                  </p>
                  <p className="text-[11px] text-stone-500 mt-0.5 leading-snug">
                    {t('Nhân viên điều phối gọi xe theo số người và loại xe yêu cầu', 'Our staff arranges a car based on your party size and preference')}
                  </p>
                </div>
              </button>
            </div>
          )}

          {/* 1. BẢNG DANH BẠ KHÁCH TỰ GỌI TAXI */}
          {mode === 'self_booking' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {taxiPartners.map((partner) => {
                  const displayName = isEn ? (partner.nameEn || partner.name) : partner.name;
                  const displayDesc = isEn ? (partner.descEn || '') : partner.desc;
                  return (
                    <a
                      key={partner.id}
                      href={`tel:${partner.hotline.replace(/\s+/g, '')}`}
                      className="rounded-2xl p-3.5 bg-white hover:bg-stone-50 border border-[#E3DFD5] hover:border-stone-400 shadow-2xs hover:shadow-md transition-all flex flex-col justify-between gap-2 group"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <div className="w-8 h-8 rounded-xl bg-[#EFECE4] border border-[#E3DFD5] text-stone-700 group-hover:bg-[#1A1917] group-hover:text-white flex items-center justify-center transition-colors shrink-0">
                            <Phone className="w-3.5 h-3.5" />
                          </div>
                          {partner.shortCode && (
                            <span className="px-2 py-0.5 rounded-md bg-[#F5F2EB] border border-[#E3DFD5] text-[10px] font-mono font-bold text-stone-700">
                              {t('Tổng đài', 'Short dial')} {partner.shortCode}
                            </span>
                          )}
                        </div>
                        <h3 className="text-xs sm:text-[13px] font-bold text-stone-900 mt-2 truncate">
                          {displayName}
                        </h3>
                        {displayDesc && (
                          <p className="text-[10px] sm:text-[11px] text-stone-500 mt-0.5 line-clamp-2 leading-relaxed">
                            {displayDesc}
                          </p>
                        )}
                      </div>

                      <div className="pt-2 border-t border-stone-100 flex items-center justify-between gap-2">
                        <span className="text-xs sm:text-sm font-mono font-black text-stone-900 tracking-tight">
                          {partner.hotline}
                        </span>
                        <span className="h-7 px-2.5 rounded-lg bg-[#1A1917] group-hover:bg-stone-800 text-white text-[10px] font-bold inline-flex items-center justify-center shrink-0">
                          {t('Gọi ngay', 'Call')}
                        </span>
                      </div>
                    </a>
                  );
                })}
              </div>
            </div>
          )}

          {/* 2. BẢNG NHỜ NHÂN VIÊN ĐẶT XE GIÚP */}
          {mode === 'concierge_booking' && (
            <div className="space-y-3.5">
              {destination && (
                <p className="text-xs text-stone-600">
                  {t('Điểm đến', 'Destination')} <strong className="text-stone-900">{destination}</strong>
                </p>
              )}
              {/* Lời nhắc hướng dẫn trực tiếp của Robot */}
              <div
                aria-live="polite"
                className="flex items-start gap-2.5 p-3 rounded-2xl bg-white border border-[#E3DFD5] shadow-2xs"
              >
                <div className="w-7 h-7 rounded-xl bg-[#EFECE4] border border-[#E3DFD5] text-stone-800 flex items-center justify-center shrink-0 mt-0.5">
                  <Mic className="w-3.5 h-3.5" />
                </div>
                <p className="text-xs sm:text-[13px] font-medium text-stone-800 leading-relaxed">
                  {isSubmitting ? t('Đang gửi yêu cầu...', 'Sending your request...') : voiceGuidance}
                </p>
              </div>

              {stage === 'requirements' && (
                <div className="space-y-3">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1.5">
                      {t('Chọn loại xe mong muốn', 'Select preferred vehicle')}
                    </p>
                    <div className="grid grid-cols-3 gap-2">
                      {['4-Seater Sedan', '7-Seater SUV', '16-Seater Van'].map((vType) => (
                        <button
                          key={vType}
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => {
                            const next = { ...requirements, vehicleType: vType };
                            setRequirements(next);
                            setStage('confirm');
                            say(askConfirm(next));
                          }}
                          className="rounded-xl border border-[#E3DFD5] bg-white hover:bg-stone-100 hover:border-stone-400 px-3 py-2.5 text-xs font-bold text-stone-900 shadow-2xs transition-all cursor-pointer active:scale-95"
                        >
                          {taxiVehicleLabel(vType, isEn)}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Nhập tay số khách hoặc loại xe (dự phòng khi ồn) */}
                  <div className="p-3 rounded-2xl bg-white border border-[#E3DFD5] shadow-2xs">
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1.5">
                      {t('Hoặc nhập số khách bằng bàn phím', 'Or type passenger count with keyboard')}
                    </label>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        processReply(typedRequirements);
                        setTypedRequirements('');
                      }}
                      className="flex gap-2"
                    >
                      <input
                        aria-label={t('Số khách hoặc loại xe', 'Passengers or car size')}
                        value={typedRequirements}
                        onChange={(e) => setTypedRequirements(e.target.value)}
                        onFocus={() => onStopListening?.()}
                        maxLength={200}
                        disabled={isSubmitting}
                        placeholder={t('Ví dụ: 5 người hoặc xe 7 chỗ', 'e.g. 5 passengers or 7-seater')}
                        className="min-w-0 flex-1 rounded-xl px-3 py-2 bg-[#FAF8F5] border border-[#E3DFD5] focus:border-stone-500 outline-none text-xs text-stone-900 placeholder:text-stone-400"
                      />
                      <button
                        type="submit"
                        disabled={!typedRequirements.trim() || isSubmitting}
                        className="px-3.5 py-2 rounded-xl bg-[#1A1917] hover:bg-stone-800 text-white text-xs font-bold disabled:bg-stone-300 disabled:text-stone-500 transition-colors cursor-pointer shrink-0"
                      >
                        {t('Tiếp tục', 'Continue')}
                      </button>
                    </form>
                  </div>
                </div>
              )}

              {stage === 'confirm' && (
                <div className="space-y-3">
                  {/* Tóm tắt nhu cầu đặt xe */}
                  <div className="p-3 rounded-2xl bg-white border border-[#E3DFD5] shadow-2xs flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {requirements.partySize && (
                        <span className="px-2.5 py-1 rounded-xl bg-[#F5F2EB] border border-[#E3DFD5] text-xs font-bold text-stone-900 inline-flex items-center gap-1.5">
                          <Users className="w-3.5 h-3.5 text-stone-600" />
                          <span>
                            {requirements.partySize}{' '}
                            {isEn ? (requirements.partySize === 1 ? 'passenger' : 'passengers') : 'khách'}
                          </span>
                        </span>
                      )}
                      {requirements.vehicleType && (
                        <span className="px-2.5 py-1 rounded-xl bg-[#F5F2EB] border border-[#E3DFD5] text-xs font-bold text-stone-900 inline-flex items-center gap-1.5">
                          <Car className="w-3.5 h-3.5 text-stone-600" />
                          <span>{taxiVehicleLabel(requirements.vehicleType, isEn)}</span>
                        </span>
                      )}
                      {!requirements.partySize && !requirements.vehicleType && (
                        <span className="px-2.5 py-1 rounded-xl bg-[#F5F2EB] border border-[#E3DFD5] text-xs font-semibold text-stone-700">
                          {t('Nhân viên tư vấn loại xe phù hợp', 'Staff will advise a suitable car')}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => {
                        setRequirements({ partySize: null, vehicleType: null });
                        setStage('requirements');
                        say(askRequirements());
                      }}
                      className="text-xs font-bold text-stone-800 px-2.5 py-1 rounded-xl bg-stone-100 hover:bg-stone-200 border border-stone-300 cursor-pointer active:scale-95 transition-colors shrink-0"
                    >
                      {t('Đổi số khách / xe', 'Change')}
                    </button>
                  </div>

                  {/* Ghi chú thêm (nhập bàn phím) */}
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1.5">
                      {t('Ghi chú thêm cho nhân viên (không bắt buộc)', 'Optional note for staff')}
                    </label>
                    <textarea
                      rows={2}
                      maxLength={1000}
                      value={typedNote}
                      disabled={isSubmitting}
                      onFocus={() => onStopListening?.()}
                      onChange={(e) => setTypedNote(e.target.value)}
                      placeholder={t('Ví dụ: Có 2 vali lớn, cần xe lúc 7 giờ sáng...', 'e.g. 2 large suitcases, needed at 7:00 AM...')}
                      className="w-full rounded-2xl p-3 bg-white border border-[#E3DFD5] focus:border-stone-500 outline-none text-xs sm:text-sm text-stone-900 placeholder:text-stone-400 shadow-2xs"
                    />
                  </div>
                </div>
              )}

              <p className="text-[11px] text-stone-500 leading-relaxed">
                {t(
                  'Nhân viên sẽ tiếp nhận yêu cầu và liên hệ theo thông tin phòng của quý khách.',
                  'Staff will receive your request and use your room contact details to follow up.'
                )}
              </p>
            </div>
          )}

          {/* 3. XÁC NHẬN GỬI THÀNH CÔNG */}
          {mode === 'concierge_confirmed' && confirmedTicket && (
            <div className="py-3 px-2 text-center space-y-3.5">
              <div className="w-12 h-12 rounded-2xl bg-[#EFECE4] border border-[#E3DFD5] text-stone-900 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-extrabold text-stone-900">
                  {t('Đã Gửi Yêu Cầu Đặt Xe', 'Taxi Request Sent')}
                </h3>
                <p className="text-xs text-stone-600 leading-relaxed max-w-sm mx-auto">
                  {t(
                    'Nhân viên đang hỗ trợ đặt xe theo yêu cầu của quý khách và sẽ liên hệ lại sớm nhất.',
                    'Our staff is arranging a taxi based on your request and will follow up shortly.'
                  )}
                </p>
              </div>
              <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-white border border-[#E3DFD5] text-xs font-mono font-bold text-stone-900 shadow-2xs">
                <span className="text-stone-500 font-sans font-semibold">{t('Mã phiếu:', 'Ticket:')}</span>
                <span>{confirmedTicket.ticket_code || confirmedTicket.id}</span>
              </div>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => onClose?.()}
                  className="px-6 py-2.5 rounded-full bg-[#1A1917] hover:bg-stone-800 text-white text-xs font-bold shadow-sm cursor-pointer active:scale-95 transition-all"
                >
                  {t('Hoàn tất', 'Done')} ({countdown}s)
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer cho Self-Booking */}
        {mode === 'self_booking' && (
          <footer className="px-4 sm:px-5 py-3 bg-white border-t border-[#E3DFD5] flex flex-wrap items-center justify-between gap-2 shrink-0">
            <span className="text-[11px] text-stone-500">
              {getTaxiSelfBookingNotice(isEn)}
            </span>
            <button
              type="button"
              onClick={() => onClose?.()}
              className="px-4 py-2 rounded-full bg-[#1A1917] hover:bg-stone-800 text-white text-xs font-bold cursor-pointer active:scale-95 transition-all shrink-0"
            >
              {t('Đóng', 'Close')} ({countdown}s)
            </button>
          </footer>
        )}

        {/* Footer cho Nhờ Nhân Viên Đặt Xe */}
        {mode === 'concierge_booking' && (
          <footer className="px-4 sm:px-5 py-3 bg-white border-t border-[#E3DFD5] flex flex-wrap items-center justify-between gap-2 shrink-0">
            {/* Bấm tay = lệnh chủ động: ngắt lời robot (nếu đang nói) và mở lại micro trong cử chỉ chạm (yêu cầu của iOS Safari). */}
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => onStartTalk?.()}
              aria-pressed={isListening}
              className={`flex items-center gap-2 rounded-2xl px-3.5 py-2 text-xs font-bold border transition-all cursor-pointer active:scale-95 disabled:opacity-40 ${
                isListening
                  ? 'bg-[#1A1917] text-white border-[#1A1917]'
                  : 'bg-stone-100 hover:bg-stone-200 text-stone-800 border-[#E3DFD5]'
              }`}
            >
              <Mic className={`w-3.5 h-3.5 shrink-0 ${isListening ? 'animate-pulse text-white' : 'text-stone-700'}`} />
              <span>
                {isListening
                  ? t('Đang nghe... (chạm để nghe lại)', 'Listening... (tap to restart)')
                  : isRobotSpeaking
                    ? t('Chạm để nói ngay', 'Tap to speak now')
                    : t('Nói với robot', 'Speak to robot')}
              </span>
            </button>

            {isListening && liveTranscript && (
              <span className="flex-1 min-w-0 truncate text-xs italic text-stone-600 px-1">
                “{liveTranscript}”
              </span>
            )}

            {stage === 'confirm' && (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => void submitRequest(requirements, typedNote)}
                className="flex items-center gap-1.5 rounded-2xl px-5 py-2.5 bg-[#1A1917] hover:bg-stone-800 text-white text-xs font-bold shadow-md disabled:bg-stone-300 cursor-pointer active:scale-95 transition-all shrink-0"
              >
                {isSubmitting ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Send className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{t('Gửi yêu cầu', 'Send request')}</span>
              </button>
            )}
          </footer>
        )}
      </section>
    </div>
  );
};
