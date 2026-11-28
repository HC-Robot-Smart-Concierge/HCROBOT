import React, { useState, useEffect } from 'react';
import { RefreshButton } from '../../../components/common/RefreshButton';
import {
  Bot,
  Clock,
  CheckCircle2,
  AlertCircle,
  Languages,
  Sparkles,
  Paperclip,
  Send,
  RefreshCw,
  HelpCircle,
} from 'lucide-react';
import { fetchAdminConversations } from '../../../services/operationsApi';
import { useLanguage } from '../../../context/LanguageContext';

export const AdminHumanSupportView = () => {
  const { language } = useLanguage();
  const isEn = language === 'EN';
  const tr = (vi, en) => (isEn ? en : vi);

  const [sessions, setSessions] = useState([]);
  const [selectedSessionId, setSelectedSessionId] = useState('SES-302');
  const [isLoading, setIsLoading] = useState(false);
  const [showTranslations, setShowTranslations] = useState(true);

  const loadSessions = async () => {
    setIsLoading(true);
    try {
      const data = await fetchAdminConversations();
      if (Array.isArray(data) && data.length > 0) {
        setSessions(data);
        if (!selectedSessionId || !data.some((s) => s.session_code === selectedSessionId)) {
          setSelectedSessionId(data[0].session_code);
        }
      }
    } catch (e) {
      console.warn('Error loading support sessions:', e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadSessions();
  }, []);

  const formatLocation = (raw) => {
    const val = String(raw || '').trim();
    if (!val) return tr('Kiosk Sảnh Chính', 'Main Lobby Kiosk');
    const cleaned = val
      .replace(/\s*\(Lưu trữ\s+(?:Cloud|Local)\)/gi, '')
      .replace(/\s*\((?:Cloud|Local)\s+Storage\)/gi, '')
      .trim();
    const lower = cleaned.toLowerCase();
    if (
      lower === 'kiosk sảnh' ||
      lower === 'kiosk sanh' ||
      lower === 'main lobby kiosk' ||
      lower === 'lobby kiosk' ||
      lower === 'main lobby'
    ) {
      return tr('Kiosk Sảnh Chính', 'Main Lobby Kiosk');
    }
    const roomMatch = cleaned.match(/^(?:room|phòng|phong)\s*(\d+[a-z]?)$/i);
    if (roomMatch) {
      return tr(`Phòng ${roomMatch[1]}`, `Room ${roomMatch[1]}`);
    }
    if (/^\d{3,4}$/.test(cleaned)) {
      return tr(`Phòng ${cleaned}`, `Room ${cleaned}`);
    }
    return cleaned;
  };

  const formatGuestName = (raw) => {
    const val = String(raw || '').trim();
    const lower = val.toLowerCase();
    if (!val || lower === 'khách lưu trú' || lower === 'khach luu tru' || lower === 'hotel guest') {
      return tr('Khách lưu trú', 'Hotel Guest');
    }
    if (
      lower === 'khách tại sảnh' ||
      lower === 'khach tai sanh' ||
      lower === 'khách tại sảnh kiosk' ||
      lower === 'lobby guest'
    ) {
      return tr('Khách tại sảnh', 'Lobby Guest');
    }
    const roomGuest = val.match(/^(?:guest|khách|khach)\s*\(?(?:room|phòng|phong)?\s*(\d+[a-z]?)\)?$/i);
    if (roomGuest) {
      return tr(`Khách Phòng ${roomGuest[1]}`, `Guest (Room ${roomGuest[1]})`);
    }
    return val;
  };

  const formatCategory = (raw) => {
    const val = String(raw || '').trim();
    const lower = val.toLowerCase();
    if (lower === 'video call support' || lower === 'hỗ trợ gọi video') {
      return tr('Hỗ trợ gọi Video', 'Video Call Support');
    }
    if (lower === 'live call support' || lower === 'hỗ trợ gọi trực tiếp') {
      return tr('Hỗ trợ trực tiếp', 'Live Call Support');
    }
    if (!val) return tr('Hỗ trợ trực tiếp', 'Live Call Support');
    return val;
  };

  const formatSentiment = (raw) => {
    const val = String(raw || 'Neutral').trim();
    const lower = val.toLowerCase();
    if (lower === 'neutral' || lower === 'bình thường') return tr('Bình thường', 'Neutral');
    if (lower === 'positive' || lower === 'happy' || lower === 'hài lòng') return tr('Hài lòng', 'Positive');
    if (lower === 'negative' || lower === 'unhappy' || lower === 'khó chịu') return tr('Cần lưu ý', 'Needs Attention');
    return val;
  };

  const formatSpeakerName = (msg) => {
    const raw = String(msg?.speaker_name || '').trim();
    const lower = raw.toLowerCase();
    if (msg?.speaker === 'staff' || lower.includes('nhân viên') || lower === 'support staff') {
      return raw && !lower.includes('nhân viên') && isEn ? raw : tr('Nhân viên hỗ trợ', 'Support Staff');
    }
    if (msg?.speaker === 'robot') {
      return raw || 'HCRobot';
    }
    return formatGuestName(raw);
  };

  const formatTimelineLabel = (session) => {
    if (!session?.created_at) return tr('Phiên ghi nhận', 'Recorded Session');
    try {
      const d = new Date(session.created_at);
      return d.toLocaleString(isEn ? 'en-US' : 'vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      });
    } catch {
      return tr('Phiên ghi nhận', 'Recorded Session');
    }
  };

  const activeSession =
    sessions.find((s) => s.session_code === selectedSessionId || s.id === selectedSessionId) ||
    sessions[0] ||
    null;

  return (
    <div className="w-full h-full flex flex-col lg:flex-row overflow-hidden bg-[#F8F9FA]" style={{ color: '#262626' }}>
      {/* 1. LEFT COLUMN: Active Queue */}
      <div className="w-full lg:w-80 h-72 lg:h-full bg-white border-r flex flex-col shrink-0" style={{ borderColor: '#BFBFBD' }}>
        <div
          className="h-16 px-5 border-b flex items-center justify-between shrink-0"
          style={{ borderColor: '#BFBFBD', backgroundColor: '#F2EFE9' }}
        >
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold tracking-tight" style={{ color: '#262626' }}>
              {tr('Hàng chờ hỗ trợ', 'Active Queue')}
            </h3>
            <span
              className="px-2 py-0.5 rounded-full text-xs font-bold border"
              style={{ backgroundColor: '#E9E5DC', borderColor: '#BFBFBD', color: '#262626' }}
            >
              {sessions.length}
            </span>
          </div>
          <RefreshButton onClick={loadSessions} loading={isLoading} iconOnly />
        </div>

        <div className="flex-1 overflow-y-auto custom-scrollbar divide-y" style={{ borderColor: '#E9E5DC' }}>
          {sessions.length === 0 ? (
            <div className="p-6 text-center text-xs" style={{ color: '#8C8C8C' }}>
              {tr('Chưa có phiên hỗ trợ nào.', 'No support sessions in queue.')}
            </div>
          ) : (
            sessions.map((item) => {
              const isSelected = item.session_code === selectedSessionId;
              return (
                <div
                  key={item.session_code}
                  onClick={() => setSelectedSessionId(item.session_code)}
                  className={`p-4 cursor-pointer transition-all ${
                    isSelected ? 'border-l-4 border-[#262626] bg-[#F2EFE9]/70' : 'hover:bg-stone-50'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1 gap-2">
                    <span className="text-xs font-bold truncate" style={{ color: '#262626' }}>
                      {formatLocation(item.room_number)}
                    </span>
                    {item.wait_time_label && (
                      <span className="text-[11px] font-medium flex items-center gap-1 shrink-0" style={{ color: '#8C8C8C' }}>
                        <Clock className="w-3 h-3" />
                        {item.wait_time_label}
                      </span>
                    )}
                  </div>

                  <div className="text-xs font-medium truncate mb-2" style={{ color: '#525252' }}>
                    {formatGuestName(item.guest_name)}
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-semibold border"
                      style={{ backgroundColor: '#E9E5DC', borderColor: '#BFBFBD', color: '#262626' }}
                    >
                      {formatCategory(item.category)}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* 2. MIDDLE COLUMN: Conversation Chat Transcript */}
      <div className="flex-1 h-full flex flex-col bg-white border-r overflow-hidden" style={{ borderColor: '#BFBFBD' }}>
        {activeSession ? (
          <>
            {/* Chat Top Header (Cleaned: removed Admin View-Only / Call / More buttons) */}
            <div
              className="h-16 px-5 border-b flex items-center justify-between shrink-0"
              style={{ borderColor: '#BFBFBD', backgroundColor: '#F2EFE9' }}
            >
              <div className="min-w-0">
                <h3 className="text-sm font-bold tracking-tight truncate" style={{ color: '#262626' }}>
                  {formatGuestName(activeSession.guest_name)}
                </h3>
                <div className="text-[11px] font-normal truncate" style={{ color: '#8C8C8C' }}>
                  {formatLocation(activeSession.room_number)} • {formatCategory(activeSession.category)}
                </div>
              </div>
            </div>

            {/* Chat Messages Body */}
            <div className="flex-1 p-6 overflow-y-auto custom-scrollbar space-y-4 bg-[#FAF9F6]">
              <div className="text-center">
                <span
                  className="px-3 py-1 rounded-full text-[11px] font-semibold border"
                  style={{ backgroundColor: '#E9E5DC', borderColor: '#BFBFBD', color: '#262626' }}
                >
                  {formatTimelineLabel(activeSession)}
                </span>
              </div>

              {(activeSession.messages || []).length === 0 ? (
                <div className="py-12 text-center text-xs" style={{ color: '#8C8C8C' }}>
                  {tr(
                    'Chưa có tin nhắn văn bản trong phiên hỗ trợ này.',
                    'No text messages recorded in this support session.'
                  )}
                </div>
              ) : (
                (activeSession.messages || []).map((msg) => {
                  if (msg.speaker === 'system') {
                    return (
                      <div
                        key={msg.id}
                        className="flex items-center justify-center gap-2 py-2 text-[11px] font-semibold"
                        style={{ color: '#8C8C8C' }}
                      >
                        <div className="h-px bg-stone-200 flex-1" />
                        <span>→ {msg.raw_transcript}</span>
                        <div className="h-px bg-stone-200 flex-1" />
                      </div>
                    );
                  }

                  const isGuest = msg.speaker === 'guest';
                  const isRobot = msg.speaker === 'robot';
                  const isStaff = msg.speaker === 'staff';
                  const secondaryTranslation = isEn
                    ? msg.translations?.en || msg.translations?.vi
                    : msg.translations?.vi || msg.translations?.en;

                  return (
                    <div
                      key={msg.id}
                      className={`flex items-start gap-3 ${isStaff ? 'justify-end' : 'justify-start'}`}
                    >
                      {!isStaff && (
                        <div
                          className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0 border"
                          style={{
                            backgroundColor: isGuest ? '#E9E5DC' : '#262626',
                            color: isGuest ? '#262626' : '#F2EFE9',
                            borderColor: '#BFBFBD',
                          }}
                        >
                          {isGuest ? 'G' : <Bot className="w-4 h-4" />}
                        </div>
                      )}

                      <div className={`max-w-md space-y-1 ${isStaff ? 'items-end' : 'items-start'}`}>
                        <div
                          className={`flex items-center gap-2 text-[11px] font-semibold ${
                            isStaff ? 'justify-end' : 'justify-start'
                          }`}
                          style={{ color: '#8C8C8C' }}
                        >
                          <span className="font-bold" style={{ color: '#262626' }}>
                            {formatSpeakerName(msg)}
                          </span>
                          <span>{msg.timestamp}</span>
                        </div>

                        <div
                          className={`p-3.5 rounded-2xl text-xs leading-relaxed border ${
                            isStaff
                              ? 'rounded-tr-none'
                              : isRobot
                                ? 'rounded-tl-none'
                                : 'rounded-tl-none'
                          }`}
                          style={{
                            backgroundColor: isStaff ? '#262626' : isRobot ? '#FFFFFF' : '#E9E5DC',
                            color: isStaff ? '#F2EFE9' : '#262626',
                            borderColor: isStaff ? '#262626' : '#BFBFBD',
                          }}
                        >
                          <div className="font-medium">{msg.raw_transcript}</div>

                          {showTranslations && secondaryTranslation && secondaryTranslation !== msg.raw_transcript && (
                            <div
                              className="mt-2 pt-2 border-t text-[11px] space-y-1"
                              style={{ borderColor: isStaff ? '#525252' : '#BFBFBD' }}
                            >
                              <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider">
                                <Languages className="w-3 h-3" />
                                <span>{tr('Bản dịch:', 'Translation:')}</span>
                                {msg.languages_detected && (
                                  <span className="font-normal normal-case opacity-75">
                                    ({msg.languages_detected.join(' • ').toUpperCase()})
                                  </span>
                                )}
                              </div>
                              <p className="italic">"{secondaryTranslation}"</p>
                            </div>
                          )}
                        </div>
                      </div>

                      {isStaff && (
                        <div
                          className="w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0"
                          style={{ backgroundColor: '#262626', color: '#F2EFE9' }}
                        >
                          {tr('NV', 'Staff')}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Bottom View-Only Control Bar */}
            <div className="p-4 border-t bg-white space-y-3 shrink-0" style={{ borderColor: '#BFBFBD' }}>
              <div className="relative">
                <input
                  type="text"
                  disabled
                  placeholder={tr(
                    'Chế độ chỉ xem nhật ký hội thoại. Nhân viên xử lý cuộc gọi trực tiếp tại cổng Concierge...',
                    'Read-only transcript mode. Staff handle live calls via the Concierge portal...'
                  )}
                  className="w-full pl-4 pr-10 py-3 bg-stone-100/70 border border-stone-200 rounded-xl text-xs text-stone-400 cursor-not-allowed"
                />
                <Paperclip className="w-4 h-4 text-stone-300 absolute right-4 top-1/2 -translate-y-1/2 cursor-not-allowed" />
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled
                    className="px-3 py-1.5 rounded-lg border border-stone-200 text-xs font-semibold text-stone-400 bg-stone-50 flex items-center gap-1 cursor-not-allowed"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{tr('Tạo yêu cầu', 'Create Request')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowTranslations(!showTranslations)}
                    className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer hover:bg-[#E9E5DC]/80"
                    style={{
                      backgroundColor: showTranslations ? '#E9E5DC' : '#FFFFFF',
                      borderColor: '#BFBFBD',
                      color: '#262626',
                    }}
                  >
                    <Languages className="w-3.5 h-3.5" />
                    <span>
                      {showTranslations
                        ? tr('Ẩn bản dịch', 'Hide Translation')
                        : tr('Hiện bản dịch', 'Show Translation')}
                    </span>
                  </button>
                </div>

                <button
                  type="button"
                  disabled
                  className="px-4 py-1.5 rounded-lg bg-stone-300 text-white text-xs font-semibold flex items-center gap-1.5 cursor-not-allowed"
                >
                  <span>{tr('Gửi tin nhắn', 'Send Message')}</span>
                  <Send className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center" style={{ color: '#8C8C8C' }}>
            <HelpCircle className="w-8 h-8 mb-2 opacity-50" />
            <p className="text-xs font-semibold">
              {tr('Chưa có phiên đàm thoại nào được chọn', 'No conversation session selected')}
            </p>
          </div>
        )}
      </div>

      {/* 3. RIGHT COLUMN: Context Details */}
      <div className="w-full lg:w-72 h-auto lg:h-full bg-white p-6 flex flex-col justify-between shrink-0 overflow-y-auto custom-scrollbar border-t lg:border-t-0" style={{ borderColor: '#BFBFBD' }}>
        {activeSession ? (
          <div className="space-y-6">
            <div className="text-center space-y-2 pb-4 border-b" style={{ borderColor: '#E9E5DC' }}>
              <div
                className="w-14 h-14 rounded-2xl text-base font-black mx-auto flex items-center justify-center border"
                style={{ backgroundColor: '#E9E5DC', borderColor: '#BFBFBD', color: '#262626' }}
              >
                G
              </div>
              <h4 className="text-sm font-bold" style={{ color: '#262626' }}>
                {formatGuestName(activeSession.guest_name)}
              </h4>
              <p className="text-xs font-medium" style={{ color: '#8C8C8C' }}>
                {formatLocation(activeSession.room_number)}
              </p>
            </div>

            <div className="space-y-4">
              <h5 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: '#8C8C8C' }}>
                {tr('CHI TIẾT NGỮ CẢNH', 'CONTEXT DETAILS')}
              </h5>

              <div className="space-y-1">
                <span className="text-[11px] font-semibold" style={{ color: '#8C8C8C' }}>
                  {tr('Thiết bị nguồn:', 'Origin:')}
                </span>
                <div className="flex items-center gap-1.5 text-xs font-bold" style={{ color: '#262626' }}>
                  <Bot className="w-3.5 h-3.5" />
                  <span>{activeSession.origin_robot_code || 'RC-001 (Main Lobby)'}</span>
                </div>
              </div>

              <div className="space-y-1">
                <span className="text-[11px] font-semibold" style={{ color: '#8C8C8C' }}>
                  {tr('Yêu cầu liên kết:', 'Linked Request:')}
                </span>
                <div
                  className="flex items-center justify-between p-2 rounded-lg border text-xs"
                  style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD' }}
                >
                  <span className="font-mono font-bold" style={{ color: '#262626' }}>
                    {activeSession.linked_request_id || tr('Không có', 'None')}
                  </span>
                  <span
                    className="px-2 py-0.5 rounded text-[10px] font-semibold border"
                    style={{ backgroundColor: '#E9E5DC', borderColor: '#BFBFBD', color: '#262626' }}
                  >
                    {activeSession.status
                      ? (String(activeSession.status).toLowerCase() === 'resolved'
                        ? tr('Đã xử lý', 'Resolved')
                        : tr('Đang xử lý', 'Processing'))
                      : tr('Đang xử lý', 'Processing')}
                  </span>
                </div>
              </div>

              <div className="space-y-1">
                <span className="text-[11px] font-semibold" style={{ color: '#8C8C8C' }}>
                  {tr('Đánh giá cảm xúc:', 'Sentiment Estimate:')}
                </span>
                <div className="flex items-center gap-1.5 text-xs font-bold" style={{ color: '#262626' }}>
                  <AlertCircle className="w-3.5 h-3.5" style={{ color: '#8C8C8C' }} />
                  <span>{formatSentiment(activeSession.sentiment)}</span>
                </div>
              </div>

              <div
                className="p-3 rounded-xl border space-y-1.5"
                style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD' }}
              >
                <div className="flex items-center gap-1.5 text-[11px] font-bold" style={{ color: '#262626' }}>
                  <Sparkles className="w-3 h-3" />
                  <span>{tr('Phân tích giọng nói song ngữ', 'Dual-Track Voice Analysis')}</span>
                </div>
                <p className="text-[10px] leading-relaxed" style={{ color: '#525252' }}>
                  {tr(
                    'Lưu trữ song song văn bản gốc nhận diện giọng nói đa ngữ và bản dịch chuẩn Tiếng Việt / Tiếng Anh.',
                    'Stores original multilingual speech-to-text alongside standardized English and Vietnamese translations.'
                  )}
                </p>
              </div>
            </div>

            <div className="pt-4 border-t" style={{ borderColor: '#E9E5DC' }}>
              <button
                type="button"
                disabled
                className="w-full py-2 rounded-lg border font-semibold text-xs flex items-center justify-center gap-2 cursor-not-allowed opacity-70"
                style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD', color: '#262626' }}
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{tr('Đóng phiên hội thoại', 'Resolve Conversation')}</span>
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
};
