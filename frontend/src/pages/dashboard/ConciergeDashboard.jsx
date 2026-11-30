import {
  FilterBar,
  FilterButton,
  FilterClearButton,
  FilterMultiChoices,
} from '../../components/common/FilterBar';
import { RefreshButton } from '../../components/common/RefreshButton';
import { useStaffText, staffStatusLabel } from "../../context/StaffLanguage";
import React, { useState, useEffect, useMemo } from 'react';
import {
  PhoneCall,
  Video,
  Clock,
  PhoneOff,
  Plus,
  RefreshCw,
  MessageSquare,
  Car,
  MapPin,
  Navigation,
  Check,
  Users,
  Disc,
  Play,
  Film,
  ExternalLink,
  Cloud,
  Star,
  MessageCircle,
  AlertTriangle,
  User,
  ShieldAlert,
  CheckCircle2,
  X,
} from 'lucide-react';
import {
  fetchConciergeDashboard,
  createConciergeRequest,
  updateConciergeRequest,
  fetchHumanSupportSessions,
  fetchConciergeEmotionAlerts,
  createConciergeEmotionAlert,
  updateConciergeEmotionAlertStatus,
} from '../../services/conciergeApi';
import { fetchFeedbacks, fetchSessionMessages } from '../../services/aiApi';
import { formatDateTimeVN } from '../../utils/timeAgo';
import { MessengerVideoCallModal } from '../../components/video/MessengerVideoCallModal';
import { useLanguage } from '../../context/LanguageContext';
import { taxiVehicleLabel } from '../../utils/taxiAssistance';
import { ConciergeTaxiBookingModal } from '../../components/dashboard/concierge/ConciergeTaxiBookingModal';
import { ConciergeTaxiArrangeModal } from '../../components/dashboard/concierge/ConciergeTaxiArrangeModal';
import { ConciergeTestCallModal } from '../../components/dashboard/concierge/ConciergeTestCallModal';
import { handleNumericKeyDown, handleNumberInputBlockExponent, sanitizeDigitsOnly } from '../../utils/numberInputHelper';
import { Pagination } from '../../components/common/Pagination';
import { StaffPageHeader } from '../../components/dashboard/RoomServiceFrame';
import {
  fetchTaxiDashboard,
  fetchTaxiRequests,
  createTaxiRequest,
  updateTaxiRequestStatus,
  arrangeTaxiRequest,
} from '../../services/taxiApi';

export const ConciergeDashboard = ({
  currentUser,
  onNotify = () => {},
  activeSubTab: propActiveSubTab,
}) => {
  const st = useStaffText();
  const { language } = useLanguage();
  const taxiIsEn = language === 'EN';
  const taxiText = (vi, en) => taxiIsEn ? en : vi;
  const [internalSubTab, setInternalSubTab] = useState('live_call');
  const activeSubTab = propActiveSubTab || internalSubTab;
  const isManagedFromSidebar = Boolean(propActiveSubTab);
  const [isLoading, setIsLoading] = useState(false);

  // Feedback & Service Recovery states
  const [feedbacks, setFeedbacks] = useState([]);
  const [selectedTranscriptFb, setSelectedTranscriptFb] = useState(null);
  const [transcriptMessages, setTranscriptMessages] = useState([]);
  const [isTranscriptLoading, setIsTranscriptLoading] = useState(false);

  // Live Call states
  const [activeSession, setActiveSession] = useState(null);
  const [activeCallSessionId, setActiveCallSessionId] = useState(null);
  const [activeCallSession, setActiveCallSession] = useState(null);
  const [activeCount, setActiveCount] = useState(0);
  const [isTestModalOpen, setIsTestModalOpen] = useState(false);
  const [isVideoModalOpen, setIsVideoModalOpen] = useState(false);
  const [recordedSessions, setRecordedSessions] = useState([]);
  const [playingVideo, setPlayingVideo] = useState(null);
  const [testForm, setTestForm] = useState({
    room_number: 'Lobby Kiosk Unit 01',
    guest_name: 'Mr. Tanaka Kenji',
    transcript: 'Khách muốn tìm hiểu thông tin về tour du lịch Bà Nà Hills trong ngày.',
  });

  // Taxi & Transportation states
  const [taxiKpis, setTaxiKpis] = useState({
    totalRequests: 0,
    pendingRequests: 0,
    activeTrips: 0,
    completedTrips: 0,
  });
  const [taxiRequests, setTaxiRequests] = useState([]);
  const [isTaxiModalOpen, setIsTaxiModalOpen] = useState(false);
  const emptyTaxiForm = { room_number: '', party_size: '', vehicle_type: '', description: '' };
  const [taxiForm, setTaxiForm] = useState(emptyTaxiForm);
  const [isTaxiSubmitting, setIsTaxiSubmitting] = useState(false);
  const [arrangeTrip, setArrangeTrip] = useState(null);
  const [isArrangeSubmitting, setIsArrangeSubmitting] = useState(false);

  // Emotion Alerts (Xử lý khách có biểu cảm khó chịu) states
  const [emotionAlerts, setEmotionAlerts] = useState([]);
  const [emotionFilters, setEmotionFilters] = useState([]);
  const [emotionAlertsPage, setEmotionAlertsPage] = useState(1);
  const [isEmotionModalOpen, setIsEmotionModalOpen] = useState(false);
  const [isSavingEmotion, setIsSavingEmotion] = useState(false);
  const [emotionForm, setEmotionForm] = useState({
    location: 'Main Lobby Kiosk',
    guestName: '',
    emotionType: 'Khó chịu (Unhappy)',
    description: '',
  });

  // Pagination states (10 items/page standard across dashboards)
  const pageSize = 10;
  const [recordingsPage, setRecordingsPage] = useState(1);
  const [taxiPage, setTaxiPage] = useState(1);
  const [feedbackPage, setFeedbackPage] = useState(1);

  // Guest Feedback filter states
  const [feedbackRatingFilter, setFeedbackRatingFilter] = useState('all');

  const totalRecordingsPages = Math.max(1, Math.ceil(recordedSessions.length / pageSize));
  const totalTaxiPages = Math.max(1, Math.ceil(taxiRequests.length / pageSize));

  const normalizeEmotionStatus = (statusStr) => {
    const lower = (statusStr || 'Pending').toLowerCase();
    if (lower === 'completed' || lower === 'closed' || lower === 'done') return 'Completed';
    if (lower === 'in progress' || lower === 'in_progress') return 'In Progress';
    return 'Pending';
  };

  const activeEmotionAlerts = useMemo(() => {
    return emotionAlerts.filter((a) => normalizeEmotionStatus(a.status) !== 'Completed');
  }, [emotionAlerts]);

  const toggleEmotionFilter = (statusVal) => {
    setEmotionFilters((prev) =>
      prev.includes(statusVal) ? prev.filter((s) => s !== statusVal) : [...prev, statusVal]
    );
  };

  const filteredEmotionAlerts = useMemo(() => {
    return emotionAlerts.filter((a) => {
      if (emotionFilters.length === 0) return true;
      return emotionFilters.includes(normalizeEmotionStatus(a.status));
    });
  }, [emotionAlerts, emotionFilters]);

  const totalEmotionAlertsPages = Math.max(1, Math.ceil(filteredEmotionAlerts.length / pageSize));

  useEffect(() => {
    setEmotionAlertsPage(1);
  }, [emotionFilters]);

  useEffect(() => {
    if (emotionAlertsPage > totalEmotionAlertsPages) setEmotionAlertsPage(totalEmotionAlertsPages);
  }, [emotionAlertsPage, totalEmotionAlertsPages]);

  const paginatedEmotionAlerts = useMemo(() => {
    const start = (emotionAlertsPage - 1) * pageSize;
    return filteredEmotionAlerts.slice(start, start + pageSize);
  }, [filteredEmotionAlerts, emotionAlertsPage, pageSize]);

  // Filter feedbacks by 3 rating tabs (Tất cả, Cần can thiệp <= 3 sao, Hài lòng >= 4 sao)
  const filteredFeedbacks = useMemo(() => {
    let list = feedbacks;

    // 1. Rating filter
    if (feedbackRatingFilter === 'recovery') {
      list = list.filter((f) => (f.rating || 5) <= 3);
    } else if (feedbackRatingFilter === 'satisfied') {
      list = list.filter((f) => (f.rating || 5) >= 4);
    }

    return [...list].sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
  }, [feedbacks, feedbackRatingFilter]);

  const totalFeedbackPages = Math.max(1, Math.ceil(filteredFeedbacks.length / pageSize));

  useEffect(() => {
    setFeedbackPage(1);
  }, [feedbackRatingFilter]);

  useEffect(() => {
    if (recordingsPage > totalRecordingsPages) setRecordingsPage(totalRecordingsPages);
  }, [recordingsPage, totalRecordingsPages]);

  useEffect(() => {
    if (taxiPage > totalTaxiPages) setTaxiPage(totalTaxiPages);
  }, [taxiPage, totalTaxiPages]);

  useEffect(() => {
    if (feedbackPage > totalFeedbackPages) setFeedbackPage(totalFeedbackPages);
  }, [feedbackPage, totalFeedbackPages]);

  const paginatedRecordings = useMemo(() => {
    const start = (recordingsPage - 1) * pageSize;
    return recordedSessions.slice(start, start + pageSize);
  }, [recordedSessions, recordingsPage, pageSize]);

  const paginatedTaxiRequests = useMemo(() => {
    const start = (taxiPage - 1) * pageSize;
    return taxiRequests.slice(start, start + pageSize);
  }, [taxiRequests, taxiPage, pageSize]);

  const paginatedFeedbacks = useMemo(() => {
    const start = (feedbackPage - 1) * pageSize;
    return filteredFeedbacks.slice(start, start + pageSize);
  }, [filteredFeedbacks, feedbackPage, pageSize]);

  const loadData = async () => {
    setIsLoading(true);
    try {
      const [conciergeData, taxiDashData, taxiReqsData, sessionsData, feedbacksData, emotionData] = await Promise.all([
        fetchConciergeDashboard(),
        fetchTaxiDashboard(),
        fetchTaxiRequests(),
        fetchHumanSupportSessions(),
        fetchFeedbacks(),
        fetchConciergeEmotionAlerts(),
      ]);

      if (conciergeData) {
        const curReq = conciergeData.current_request;
        if (curReq && ['Pending', 'Connected', 'In Progress'].includes(curReq.status)) {
          setActiveSession(curReq);
        } else {
          setActiveSession(null);
        }
        setActiveCount(conciergeData.active_sessions_count || 0);
      }
      if (Array.isArray(sessionsData)) {
        setRecordedSessions(sessionsData);
      }
      if (Array.isArray(feedbacksData)) {
        setFeedbacks(feedbacksData);
      }
      if (Array.isArray(emotionData)) {
        setEmotionAlerts(emotionData);
      }

      if (taxiDashData?.kpis) {
        setTaxiKpis(taxiDashData.kpis);
      }
      if (Array.isArray(taxiDashData?.requests) && taxiDashData.requests.length > 0) {
        setTaxiRequests(taxiDashData.requests);
      } else if (Array.isArray(taxiReqsData) && taxiReqsData.length > 0) {
        setTaxiRequests(taxiReqsData);
      } else {
        setTaxiRequests([]);
      }
    } catch (err) {
      console.error('[ConciergeDashboard] Error loading data:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleViewTranscript = async (fb) => {
    setSelectedTranscriptFb(fb);
    setIsTranscriptLoading(true);
    setTranscriptMessages([]);
    if (fb.chat_session_id) {
      try {
        const msgs = await fetchSessionMessages(fb.chat_session_id);
        setTranscriptMessages(Array.isArray(msgs) ? msgs : []);
      } catch (err) {
        console.warn('Error fetching transcript:', err);
      }
    }
    setIsTranscriptLoading(false);
  };

  useEffect(() => {
    loadData();
    const interval = setInterval(loadData, 5000);
    return () => clearInterval(interval);
  }, []);

  // --- LIVE CALL HANDLERS ---
  const handleCreateLiveCall = async (e) => {
    e.preventDefault();
    const result = await createConciergeRequest(testForm);
    if (result) {
      onNotify(st("Call session {0} started.", result.ticket_code || result.id));
      setIsTestModalOpen(false);
      loadData();
    }
  };

  const handleAcceptCall = (session = activeSession) => {
    if (!session) return;
    const targetId = session.ticket_code || session.id;
    setActiveCallSessionId(targetId);
    setActiveCallSession(session);
    setIsVideoModalOpen(true);

    const reqId = session.id || session.ticket_code;
    if (reqId) {
      updateConciergeRequest(reqId, {
        status: 'Connected',
        assigned_staff_name: currentUser?.full_name || 'Concierge Specialist',
      }).catch(() => {});
    }
  };

  const handleFinishCall = async () => {
    setIsVideoModalOpen(false);
    const targetId = activeCallSessionId || activeSession?.ticket_code || activeSession?.id;
    setActiveCallSessionId(null);
    setActiveCallSession(null);
    setActiveSession(null);
    if (targetId) {
      await updateConciergeRequest(targetId, {
        status: 'Closed',
        assigned_staff_name: currentUser?.full_name || 'Concierge Specialist',
      }).catch(() => {});
    }
    await loadData();
  };

  const handleUpdateStatus = async (status) => {
    if (!activeSession) return;
    const reqId = activeSession.id || activeSession.ticket_code;
    
    // Optimistic UI: nếu từ chối hoặc đóng cuộc gọi, lập tức tắt modal
    if (status === 'Closed' || status === 'Completed' || status === 'Cancelled') {
      setActiveSession(null);
      setIsVideoModalOpen(false);
    }

    const result = await updateConciergeRequest(reqId, {
      status,
      assigned_staff_name: currentUser?.full_name || 'Concierge Specialist',
    });
    if (result) {
      onNotify(st("Call status updated to {0}.", status));
      loadData();
    }
  };

  // --- TAXI HANDLERS ---
  const handleCreateTaxi = async (e) => {
    e.preventDefault();
    if (isTaxiSubmitting) return;
    if (!taxiForm.room_number.trim()) {
      onNotify(taxiText('Vui lòng nhập số phòng', 'Please enter the room number'));
      return;
    }
    setIsTaxiSubmitting(true);
    try {
      const result = await createTaxiRequest({
        booking_mode: 'assistance',
        room_number: taxiForm.room_number.trim(),
        party_size: taxiForm.party_size ? Number(taxiForm.party_size) : null,
        vehicle_type: taxiForm.vehicle_type || null,
        description: taxiForm.description.trim() || null,
      });
      onNotify(taxiText('Đã tạo yêu cầu nhờ đặt xe: ', 'Taxi assistance request created: ') + (result.ticket_code || result.id));
      setIsTaxiModalOpen(false);
      setTaxiForm(emptyTaxiForm);
      loadData();
    } catch {
      onNotify(taxiText('Chưa tạo được yêu cầu. Vui lòng kiểm tra phòng đã nhận khách và thử lại.', 'Could not create the request. Check that the room is occupied and try again.'));
    } finally {
      setIsTaxiSubmitting(false);
    }
  };

  const handleUpdateTaxiStatus = async (reqId, newStatus, note = null) => {
    const res = await updateTaxiRequestStatus(reqId, newStatus, note);
    if (res) {
      const statusMsg =
        newStatus === 'Calling'
          ? taxiText('Đã nhận yêu cầu và đang gọi xe taxi cho khách', 'Request accepted. Staff are arranging the taxi.')
          : newStatus === 'Completed'
          ? taxiText('Đã gọi xe taxi thành công', 'Taxi arranged successfully.')
          : taxiText(`Cập nhật trạng thái yêu cầu taxi: ${newStatus}`, `Taxi request status updated: ${newStatus}`);
      onNotify(statusMsg);
      setTaxiRequests((prev) =>
        prev.map((r) => (r.id === reqId ? { ...r, status: newStatus } : r))
      );
    }
  };

  // Concierge nhập thông tin xe đã đặt giúp khách -> lưu và chuyển yêu cầu sang Thành công
  const handleArrangeTaxi = async (details) => {
    if (!arrangeTrip || isArrangeSubmitting) return false;
    setIsArrangeSubmitting(true);
    try {
      const updated = await arrangeTaxiRequest(arrangeTrip.id, {
        ...details,
        arranged_by: currentUser?.full_name || currentUser?.name || null,
      });
      setTaxiRequests((prev) => prev.map((r) => (r.id === arrangeTrip.id ? { ...r, ...updated } : r)));
      onNotify(taxiText('Đã lưu thông tin xe và hoàn tất yêu cầu ', 'Taxi details saved and request completed ') + (arrangeTrip.ticket_code || arrangeTrip.id));
      setArrangeTrip(null);
      return true;
    } catch (err) {
      console.warn('[ConciergeDashboard] arrange taxi failed:', err);
      return false;
    } finally {
      setIsArrangeSubmitting(false);
    }
  };

  // --- EMOTION ALERT HANDLERS (XỬ LÝ KHÁCH HÀNG KHÓ CHỊU) ---
  const staffDisplayName = currentUser?.full_name || currentUser?.name || 'Concierge Specialist';

  const handleAcceptEmotionAlert = async (alertId) => {
    setEmotionAlerts((prev) =>
      prev.map((a) =>
        a.id === alertId || a.ticket_code === alertId
          ? { ...a, status: 'In Progress', assigned_to: staffDisplayName }
          : a
      )
    );
    const res = await updateConciergeEmotionAlertStatus(alertId, {
      status: 'In Progress',
      assigned_to: staffDisplayName,
    });
    if (res) {
      onNotify(st("Accepted assistance alert {0}.", alertId));
      loadData();
    }
  };

  const handleCompleteEmotionAlert = async (alertId) => {
    setEmotionAlerts((prev) =>
      prev.map((a) =>
        a.id === alertId || a.ticket_code === alertId
          ? { ...a, status: 'Completed', assigned_to: staffDisplayName }
          : a
      )
    );
    const res = await updateConciergeEmotionAlertStatus(alertId, {
      status: 'Completed',
      assigned_to: staffDisplayName,
    });
    if (res) {
      onNotify(st("Completed guest assistance for alert {0}.", alertId));
      loadData();
    }
  };

  const handleCreateEmotionAlert = async (e) => {
    e.preventDefault();
    setIsSavingEmotion(true);
    try {
      const loc = emotionForm.location.trim() || 'Main Lobby Kiosk';
      const guest = emotionForm.guestName.trim() || 'Khách tại Sảnh Kiosk';
      const created = await createConciergeEmotionAlert({
        title: `Cảnh báo khách có biểu cảm khó chịu (${emotionForm.emotionType})`,
        location: loc,
        guest_name: guest,
        reporter: `HCRobot Emotion AI / Concierge (${staffDisplayName})`,
        description:
          emotionForm.description.trim() ||
          `Phát hiện khách hàng có biểu cảm ${emotionForm.emotionType} tại ${loc}. Cần nhân viên Concierge tiếp cận hỏi thăm, xoa dịu và hỗ trợ trực tiếp ngay.`,
        emotion_type: emotionForm.emotionType,
      });
      if (created) {
        onNotify(st("Recorded assistance alert #{0}.", created.ticket_code || created.id));
        setIsEmotionModalOpen(false);
        setEmotionForm({
          location: 'Main Lobby Kiosk',
          guestName: '',
          emotionType: 'Khó chịu (Unhappy)',
          description: '',
        });
        loadData();
      }
    } finally {
      setIsSavingEmotion(false);
    }
  };

  return (
    <div className="staff-page-body flex-1 overflow-y-auto custom-scrollbar font-sans">
      <div className="staff-page-container space-y-5">
        <StaffPageHeader className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h1>
              {activeSubTab === 'emotion_alerts'
                ? st("Guest Assistance Alerts")
                : activeSubTab === 'recordings'
                ? st("Call History & Recordings")
                : activeSubTab === 'taxi'
                ? taxiText('Tiếp nhận yêu cầu nhờ đặt xe', 'Taxi Assistance Requests')
                : activeSubTab === 'feedback'
                ? st("Guest Feedback")
                : st("Live Call Center")}
            </h1>
            <p>
              {activeSubTab === 'emotion_alerts'
                ? st("Review alerts and help guests who need in-person assistance.")
                : activeSubTab === 'recordings'
                ? st("Review recorded video calls between guests and staff.")
                : activeSubTab === 'taxi'
                ? taxiText('Nhận nhu cầu của khách và hỗ trợ đặt xe theo thông tin phòng.', 'Receive guest requirements and arrange taxis using room contact details.')
                : activeSubTab === 'feedback'
                ? st("Review guest ratings and follow up when needed.")
                : st("Answer video calls from the robot kiosk.")}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <RefreshButton onClick={loadData} loading={isLoading} />
            {activeSubTab === 'live_call' && (
              <button
                type="button"
                onClick={() => setIsTestModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#262626] hover:bg-[#404040] px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{st("Simulate call")}</span>
              </button>
            )}
            {activeSubTab === 'emotion_alerts' && (
              <button
                type="button"
                onClick={() => setIsEmotionModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#262626] hover:bg-[#404040] px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{st("Record assistance alert")}</span>
              </button>
            )}
            {activeSubTab === 'taxi' && (
              <button
                type="button"
                onClick={() => setIsTaxiModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#262626] hover:bg-[#404040] px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{taxiText('Tạo yêu cầu', 'New request')}</span>
              </button>
            )}
          </div>
        </StaffPageHeader>

        {/* Tab Navigation (Fallback when rendered standalone outside StaffLayout) */}
        {!isManagedFromSidebar && (
          <div className="staff-page-tabs">
            <button
              type="button"
              aria-pressed={activeSubTab === 'live_call'}
              onClick={() => setInternalSubTab('live_call')}
            >

              <span>{st("Live Call Center")}</span>
              {activeCount > 0 && (
                <span className="staff-tab-count">
                  {activeCount}
                </span>
              )}
            </button>

            <button
              type="button"
              aria-pressed={activeSubTab === 'recordings'}
              onClick={() => setInternalSubTab('recordings')}
            >

              <span>{st("Call Recordings")}</span>
              {recordedSessions.filter((s) => s.recording_url).length > 0 && (
                <span className="staff-tab-count">
                  {recordedSessions.filter((s) => s.recording_url).length}
                </span>
              )}
            </button>

            <button
              type="button"
              aria-pressed={activeSubTab === 'taxi'}
              onClick={() => setInternalSubTab('taxi')}
            >

              <span>{st("Taxi Dispatch")}</span>
              {taxiKpis.pendingRequests > 0 && (
                <span className="staff-tab-count">
                  {taxiKpis.pendingRequests}
                </span>
              )}
            </button>

            <button
              type="button"
              aria-pressed={activeSubTab === 'feedback'}
              onClick={() => setInternalSubTab('feedback')}
            >

              <span>{st("Guest Feedback")}</span>
              {feedbacks.filter((f) => f.rating <= 3).length > 0 && (
                <span className="staff-tab-count">
                  {feedbacks.filter((f) => f.rating <= 3).length}
                </span>
              )}
            </button>

            <button
              type="button"
              aria-pressed={activeSubTab === 'emotion_alerts'}
              onClick={() => setInternalSubTab('emotion_alerts')}
            >

              <span>{st("Guests needing assistance")}</span>
              {activeEmotionAlerts.length > 0 && (
                <span className="staff-tab-count">
                  {activeEmotionAlerts.length}
                </span>
              )}
            </button>
          </div>
        )}

        {/* Urgent Banner when Robot AI detects an unhappy guest */}
        {activeEmotionAlerts.length > 0 && (
          <section className="rounded-xl bg-rose-50 border border-rose-300 px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-rose-100 text-rose-700 shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-[13px] font-bold text-rose-900">{st("Guest assistance alerts:")}{activeEmotionAlerts.length}{' '}{st("guests may need help in person.")}</h3>
                <p className="text-[12px] text-rose-800 mt-0.5">
                  {activeEmotionAlerts[0].location} ({activeEmotionAlerts[0].guest_name || st("Guest at the lobby kiosk")}): &ldquo;{activeEmotionAlerts[0].description}&rdquo;
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {normalizeEmotionStatus(activeEmotionAlerts[0].status) === 'Pending' ? (
                <button
                  type="button"
                  onClick={() => handleAcceptEmotionAlert(activeEmotionAlerts[0].id)}
                  className="rounded-lg bg-[#262626] hover:bg-stone-800 text-white px-3.5 py-2 text-[11px] font-bold cursor-pointer"
                >{st("Accept and assist")}</button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleCompleteEmotionAlert(activeEmotionAlerts[0].id)}
                  className="rounded-lg bg-stone-800 hover:bg-stone-800 text-white px-3.5 py-2 text-[11px] font-bold cursor-pointer"
                >{st("Mark resolved")}</button>
              )}
              {!isManagedFromSidebar && activeSubTab !== 'emotion_alerts' && (
                <button
                  type="button"
                  onClick={() => setInternalSubTab('emotion_alerts')}
                  className="rounded-lg bg-white border border-rose-300 text-rose-800 hover:bg-rose-100 px-3 py-2 text-[11px] font-semibold cursor-pointer"
                >{st("View alerts")}</button>
              )}
            </div>
          </section>
        )}

        {/* SUBTAB: EMOTION ALERTS (XỬ LÝ KHÁCH CÓ BIỂU CẢM KHÓ CHỊU) */}
        {activeSubTab === 'emotion_alerts' && (
          <div className="space-y-5">
            {/* KPI Summary Cards */}
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <article
                onClick={() => setEmotionFilters([])}
                className={`bg-white rounded-xl border px-5 py-4 cursor-pointer transition-all ${
                  emotionFilters.length === 0
                    ? 'border-[#1A1917] ring-1 ring-[#1A1917]/20'
                    : 'border-[#E8E5E0] hover:border-[#BDB7AE]'
                }`}
              >
                <p className="text-[11px] font-semibold uppercase text-[#8C8C8C]">{st("Total alerts")}</p>
                <p className="text-[22px] font-bold text-[#262626] mt-2">{emotionAlerts.length}</p>
              </article>

              <article
                onClick={() => toggleEmotionFilter('Pending')}
                className={`bg-white rounded-xl border px-5 py-4 cursor-pointer transition-all ${
                  emotionFilters.includes('Pending')
                    ? 'border-rose-600 ring-1 ring-rose-500/20'
                    : 'border-[#E8E5E0] hover:border-[#BDB7AE]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold uppercase text-rose-700">{st("Awaiting assistance")}</p>
                  {emotionAlerts.filter((a) => normalizeEmotionStatus(a.status) === 'Pending').length > 0 && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-800 font-bold">{st("Urgent")}</span>
                  )}
                </div>
                <p className="text-[22px] font-bold text-rose-600 mt-2">
                  {emotionAlerts.filter((a) => normalizeEmotionStatus(a.status) === 'Pending').length}
                </p>
              </article>

              <article
                onClick={() => toggleEmotionFilter('In Progress')}
                className={`bg-white rounded-xl border px-5 py-4 cursor-pointer transition-all ${
                  emotionFilters.includes('In Progress')
                    ? 'border-stone-500 ring-1 ring-stone-500/20'
                    : 'border-[#E8E5E0] hover:border-[#BDB7AE]'
                }`}
              >
                <p className="text-[11px] font-semibold uppercase text-stone-700">{st("Assistance in progress")}</p>
                <p className="text-[22px] font-bold text-stone-700 mt-2">
                  {emotionAlerts.filter((a) => normalizeEmotionStatus(a.status) === 'In Progress').length}
                </p>
              </article>

              <article
                onClick={() => toggleEmotionFilter('Completed')}
                className={`bg-white rounded-xl border px-5 py-4 cursor-pointer transition-all ${
                  emotionFilters.includes('Completed')
                    ? 'border-stone-500 ring-1 ring-stone-500/20'
                    : 'border-[#E8E5E0] hover:border-[#BDB7AE]'
                }`}
              >
                <p className="text-[11px] font-semibold uppercase text-stone-700">{st("Resolved")}</p>
                <p className="text-[22px] font-bold text-stone-700 mt-2">
                  {emotionAlerts.filter((a) => normalizeEmotionStatus(a.status) === 'Completed').length}
                </p>
              </article>
            </section>

            {/* Alert List */}
            <div className="bg-white rounded-xl border border-[#BFBFBD] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E9E5DC] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-[13px] font-semibold text-[#403D39]">{st("Guest assistance alerts")}</h3>
                  <p className="text-[11px] text-[#77736E] mt-0.5">{st("Most recent kiosk alerts first.")}</p>
                </div>

                <FilterBar label={st("Filter alerts")}>
                  <FilterMultiChoices
                    label={st("Filter alerts")}
                    allLabel={st('All')}
                    values={emotionFilters}
                    options={[
                      { value: 'Pending', label: st('Awaiting assistance') },
                      { value: 'In Progress', label: st('In Progress') },
                      { value: 'Completed', label: st('Completed') },
                    ]}
                    onChange={setEmotionFilters}
                  />
                  {emotionFilters.length > 0 && (
                    <FilterClearButton onClick={() => setEmotionFilters([])}>
                      {st("Clear filters")}
                    </FilterClearButton>
                  )}
                </FilterBar>
              </div>

              {filteredEmotionAlerts.length === 0 ? (
                <div className="p-10 text-center text-[12px] text-[#777] space-y-2">
                  <CheckCircle2 className="w-8 h-8 text-stone-700/50 mx-auto" />
                  <p className="font-semibold text-[#403D39]">{st("No alerts in this view.")}</p>
                  <p className="text-[11px]">{st("New alerts from the robot kiosk will appear here.")}</p>
                </div>
              ) : (
                <div className="divide-y divide-[#EFECE6]">
                  {paginatedEmotionAlerts.map((alert) => {
                    const stNorm = normalizeEmotionStatus(alert.status);
                    const isPending = stNorm === 'Pending';
                    const isInProgress = stNorm === 'In Progress';
                    const alertKey = alert.id || alert.ticket_code;
                    return (
                      <div
                        key={alertKey}
                        className="px-5 py-4 hover:bg-[#FAF9F6] transition-all"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                          <div className="space-y-1.5 flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-[11px] font-bold text-[#1A1917] bg-[#F4F3F0] px-2 py-0.5 rounded border border-[#E2DFD9]">
                                #{alert.ticket_code || alert.id}
                              </span>
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-800 border border-rose-200">
                                <AlertTriangle className="w-3 h-3" />
                                <span>{st("Guest may need assistance")}</span>
                              </span>
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#555]">
                                <MapPin className="w-3 h-3 text-[#888]" />
                                <span>{alert.location || st('Main lobby kiosk')}</span>
                              </span>
                            </div>

                            <h4 className="text-[14px] font-bold text-[#2B2927] break-words">
                              {alert.title}
                            </h4>

                            <div className="flex flex-wrap items-center gap-3 text-[12px] text-[#666]">
                              <span className="inline-flex items-center gap-1 font-medium text-[#3F3B38]">
                                <User className="w-3.5 h-3.5 text-[#777]" />
                                <span>{alert.guest_name || st("Guest at the lobby kiosk")}</span>
                              </span>
                              {alert.reporter && <span className="text-[#888]">{st("• Source:")} {alert.reporter}</span>}
                              {alert.assigned_to && (
                                <span className="text-stone-700 font-semibold">{st("• Assigned to:")}{alert.assigned_to}
                                </span>
                              )}
                            </div>

                            {alert.description && (
                              <p className="text-[12px] text-[#444] bg-[#FAF9F6] border border-[#EFECE6] rounded-lg p-2.5 mt-1">
                                {alert.description}
                              </p>
                            )}
                          </div>

                          <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                            <span
                              className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${
                                stNorm === 'Completed'
                                  ? 'bg-stone-100 text-stone-700'
                                  : isInProgress
                                  ? 'bg-stone-100 text-stone-700'
                                  : 'bg-rose-100 text-rose-800'
                              }`}
                            >
                              {stNorm === 'Completed'
                                ? st("Completed")
                                : isInProgress
                                ? st("In Progress")
                                : st("Awaiting assistance")}
                            </span>
                            <span className="text-[11px] font-mono text-[#777] flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              {alert.created_at
                                ? new Date(alert.created_at).toLocaleString('vi-VN')
                                : st("Just now")}
                            </span>
                          </div>
                        </div>

                        <div className="mt-3 pt-3 border-t border-[#E9E5DC] flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] text-[#777]">
                            {isPending
                              ? st("Staff should assist the guest in person.")
                              : isInProgress
                              ? st("Staff are assisting the guest at the kiosk.")
                              : st("Guest assistance is complete.")}
                          </span>

                          <div className="flex items-center gap-2">
                            {isPending && (
                              <button
                                type="button"
                                onClick={() => handleAcceptEmotionAlert(alertKey)}
                                className="rounded-lg bg-[#262626] hover:bg-stone-800 px-4 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                              >{st("Accept and assist")}</button>
                            )}
                            {isInProgress && (
                              <button
                                type="button"
                                onClick={() => handleCompleteEmotionAlert(alertKey)}
                                className="rounded-lg bg-stone-800 hover:bg-stone-800 px-4 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                              >{st("Mark resolved")}</button>
                            )}
                            {stNorm === 'Completed' && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-stone-700 bg-stone-100 px-3 py-1 rounded border border-stone-300">
                                <CheckCircle2 className="w-3.5 h-3.5" />{st("Completed")}</span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {filteredEmotionAlerts.length > 0 && (
                <Pagination
                  currentPage={emotionAlertsPage}
                  totalItems={filteredEmotionAlerts.length}
                  pageSize={pageSize}
                  onPageChange={setEmotionAlertsPage}
                  itemName={st("alerts")}
                />
              )}
            </div>
          </div>
        )}

        {/* SUBTAB 1: LIVE CALL */}
        {activeSubTab === 'live_call' && (
          <div className="space-y-4">
            {/* Live Call Metric Banner */}
            <div className="flex items-center gap-3 bg-white border border-[#BFBFBD] rounded-xl px-4 py-3">
              <span className="w-2.5 h-2.5 rounded-full bg-stone-800 animate-pulse shrink-0" />
              <div className="flex-1 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-0.5">
                <span className="text-[12px] font-semibold text-[#262626]">{st("Call center online")}</span>
                <span className="text-[11px] text-[#777]">{st("There are")}{' '}<strong className="text-[#262626]">{activeCount}</strong>{' '}{st("calls awaiting assistance")}</span>
              </div>
            </div>

            {activeSession ? (
              <div className="max-w-3xl mx-auto bg-white rounded-xl border border-[#BFBFBD] p-5">
                <div className="flex items-start justify-between border-b border-[#E9E5DC] pb-3.5">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] font-bold bg-[#F4F3F0] text-[#1A1917] border border-[#E2DFD9] px-2 py-0.5 rounded">
                        {activeSession.ticket_code || activeSession.id}
                      </span>
                      <span className="text-[13px] font-bold text-[#262626]">
                        {activeSession.guest_name || st("Kiosk guest")}
                      </span>
                      <span className="text-[12px] text-[#777]">
                        ({activeSession.room_number || st("Lobby S1")})
                      </span>
                    </div>
                    <div className="text-[11px] text-[#777] mt-1 flex items-center gap-1.5">
                      <Clock className="w-3 h-3" />
                      <span>{st("Started:")} {activeSession.created_at || st("Just now")}</span>
                    </div>
                  </div>

                  <span
                    className={`text-[10px] font-bold px-2.5 py-1 rounded-full ${
                      activeSession.status === 'Connected'
                        ? 'bg-stone-100 text-stone-700'
                        : activeSession.status === 'Closed'
                        ? 'bg-[#F0EFEC] text-[#777]'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {st(staffStatusLabel(activeSession.status || 'Pending'))}
                  </span>
                </div>

                {/* Conversation Transcript */}
                <div className="my-4">
                  <label className="text-[11px] font-bold text-[#403D39] uppercase tracking-wider flex items-center gap-1.5 mb-1.5">
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>{st("Robot conversation summary")}</span>
                  </label>
                  <div className="bg-[#FAF9F6] border border-[#EFECE6] rounded-lg p-3 text-[12px] text-[#262626] leading-relaxed max-h-40 sm:max-h-none overflow-y-auto">
                    {activeSession.description || st("No conversation summary.")}
                  </div>
                </div>

                {/* Action Bar */}
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 pt-3 border-t border-[#E9E5DC]">
                  <div className="hidden sm:flex items-center gap-2 text-[11px] text-[#777]">
                    <span className="w-2 h-2 rounded-full bg-stone-800 animate-pulse" />
                    <span>{st("Ready to connect")}</span>
                  </div>

                  <div className="flex items-center gap-2 w-full sm:w-auto">
                    {activeSession.status !== 'Connected' && activeSession.status !== 'Closed' && (
                      <button
                        type="button"
                        onClick={() => handleAcceptCall(activeSession)}
                        className="flex-1 sm:flex-initial w-full sm:w-auto px-5 py-3 sm:py-2 rounded-xl bg-stone-800 hover:bg-stone-800 active:bg-stone-800 text-white text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition-all active:scale-95 cursor-pointer"
                      >
                        <Video className="w-4 h-4" />
                        <span>{st("Accept video call")}</span>
                      </button>
                    )}

                    {activeSession.status === 'Connected' && (
                      <button
                        type="button"
                        onClick={() => handleAcceptCall(activeSession)}
                        className="flex-1 sm:flex-initial w-full sm:w-auto px-5 py-3 sm:py-2 rounded-xl bg-stone-800 hover:bg-stone-800 active:bg-stone-800 text-white text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition-all active:scale-95 cursor-pointer"
                      >
                        <Video className="w-4 h-4" />
                        <span>{st("Open call")}</span>
                      </button>
                    )}

                    {activeSession.status === 'Connected' && (
                      <button
                        type="button"
                        onClick={handleFinishCall}
                        className="px-4 py-3 sm:py-2 rounded-xl bg-neutral-700 hover:bg-neutral-800 active:bg-neutral-900 text-white text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition-all active:scale-95 cursor-pointer"
                      >
                        <PhoneOff className="w-4 h-4" />
                        <span>{st("End call")}</span>
                      </button>
                    )}

                    {activeSession.status === 'Closed' && (
                      <span className="text-[12px] text-[#777] font-semibold">{st("This call is complete.")}</span>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="max-w-md mx-auto my-8 bg-white rounded-xl border border-[#BFBFBD] p-8 text-center">
                <PhoneCall className="w-10 h-10 text-[#A8A29E] mx-auto mb-3" />
                <h2 className="text-[14px] font-bold text-[#262626]">{st("No live calls")}</h2>
                <p className="text-[12px] text-[#777] mt-1">{st("Incoming calls from the robot kiosk will appear here.")}</p>
                <button
                  type="button"
                  onClick={() => setIsTestModalOpen(true)}
                  className="mt-4 px-3.5 py-2 rounded-lg bg-[#262626] hover:bg-[#404040] text-white text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />{st("Simulate call")}</button>
              </div>
            )}
          </div>
        )}

        {/* SUBTAB: CALL RECORDINGS */}
        {activeSubTab === 'recordings' && (
          <div className="space-y-5">
            <div className="bg-white rounded-xl border border-[#BFBFBD] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E9E5DC] flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-[13px] font-semibold text-[#403D39]">
                    {taxiText('Lịch Sử Cuộc Gọi & Bản Ghi Video', 'Video Call History & Recordings')}
                  </h3>
                  <p className="text-[11px] text-[#77736E] mt-0.5">
                    {taxiText(
                      'Các cuộc gọi video hỗ trợ trực tiếp giữa Robot Kiosk và Nhân viên được ghi hình tự động.',
                      'Live support video calls between the Robot Kiosk and staff are archived automatically.'
                    )}
                  </p>
                </div>
                <RefreshButton onClick={loadData} loading={isLoading} />
              </div>

              {recordedSessions.length === 0 ? (
                <div className="p-10 text-center text-[12px] text-[#777]">
                  {taxiText(
                    'Chưa có bản ghi cuộc gọi nào. Khi khách gọi qua Robot Kiosk, video sẽ tự động xuất hiện ở đây.',
                    'No call recordings yet. Completed support calls from the Robot Kiosk will appear here.'
                  )}
                </div>
              ) : (
                <div className="divide-y divide-[#EFECE6]">
                  {paginatedRecordings.map((session) => (
                    <div
                      key={session.id}
                      className="px-5 py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3 hover:bg-[#FAF9F6] transition-all"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-mono font-bold bg-[#F4F3F0] text-[#1A1917] px-2 py-0.5 rounded border border-[#E2DFD9]">
                            {session.session_code || session.id}
                          </span>
                          <span className="text-[13px] font-bold text-[#262626]">{session.guest_name}</span>
                          <span className="text-[11px] text-[#777]">({session.room_number})</span>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded border border-[#BFBFBD] bg-[#E9E5DC] text-[#262626]">
                            {st(staffStatusLabel(session.status))}
                          </span>
                        </div>

                        <div className="text-[11px] text-[#666] flex flex-wrap items-center gap-4 pt-1">
                          <span className="flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5" />
                            {session.created_at ? new Date(session.created_at).toLocaleString(taxiIsEn ? 'en-US' : 'vi-VN') : taxiText('Vừa xong', 'Just now')}
                          </span>
                          <span className="flex items-center gap-1">
                            <Disc className="w-3.5 h-3.5 text-[#555]" />
                            {taxiText('Thời lượng:', 'Duration:')} <strong className="font-semibold text-[#262626]">{session.recording_duration || 0}s</strong>
                          </span>
                          {session.recording_url && (
                            <span className="font-semibold text-[#403D39]">
                              {taxiText('Đã lưu bản ghi', 'Archived')}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {session.recording_status === 'saving' ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium bg-[#E9E5DC] text-[#262626] border border-[#BFBFBD]">
                            {taxiText('Đang lưu bản ghi...', 'Processing recording...')}
                          </span>
                        ) : session.recording_status === 'failed' ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium bg-[#262626] text-[#F2EFE9] border border-[#262626]">
                            {taxiText('Lưu thất bại', 'Failed')}
                          </span>
                        ) : session.recording_url ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setPlayingVideo(session)}
                              className="px-3 py-1.5 rounded-lg bg-[#262626] hover:bg-[#404040] text-white text-[11px] font-bold flex items-center gap-1.5 cursor-pointer"
                            >
                              <Play className="w-3.5 h-3.5 fill-current" />
                              {taxiText('Xem Bản Ghi', 'Watch')}
                            </button>
                            <a
                              href={session.recording_url}
                              target="_blank"
                              rel="noreferrer"
                              className="p-1.5 rounded-lg border border-[#BFBFBD] hover:bg-[#F0EFEC] text-[#555] hover:text-[#262626] transition-all"
                              title={taxiText('Mở bản ghi trong tab mới', 'Open recording in new tab')}
                            >
                              <ExternalLink className="w-4 h-4" />
                            </a>
                          </>
                        ) : (
                          <span className="text-[11px] text-[#777] italic">{taxiText('Đang diễn ra hoặc chưa lưu video', 'In progress or not recorded')}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Pagination Footer */}
              {recordedSessions.length > 0 && (
                <Pagination
                  currentPage={recordingsPage}
                  totalItems={recordedSessions.length}
                  pageSize={pageSize}
                  onPageChange={setRecordingsPage}
                  itemName={st("recordings")}
                />
              )}
            </div>
          </div>
        )}

        {/* SUBTAB 2: TAXI & TRANSPORTATION */}
        {activeSubTab === 'taxi' && (
          <div className="space-y-5">
            {/* Metric KPI Cards */}
            <section className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <article className="bg-white rounded-xl border border-[#E8E5E0] px-5 py-4">
                <p className="text-[11px] font-semibold uppercase text-[#8C8C8C]">{taxiText('Tổng yêu cầu', 'Total requests')}</p>
                <p className="text-[22px] font-bold text-[#262626] mt-2">
                  {taxiRequests.length || taxiKpis.totalRequests}
                </p>
              </article>
              <article className="bg-white rounded-xl border border-[#E8E5E0] px-5 py-4">
                <p className="text-[11px] font-semibold uppercase text-amber-700">{taxiText('Chờ tiếp nhận', 'Pending')}</p>
                <p className="text-[22px] font-bold text-[#262626] mt-2">
                  {taxiRequests.filter((r) => {
                    const st = (r.status || '').toLowerCase();
                    return st === 'pending' || st === 'unassigned' || st === 'chờ tiếp nhận' || st === 'missed';
                  }).length || taxiKpis.pendingRequests}
                </p>
              </article>
              <article className="bg-white rounded-xl border border-[#E8E5E0] px-5 py-4">
                <p className="text-[11px] font-semibold uppercase text-stone-700">{taxiText('Đang gọi xe', 'Arranging taxi')}</p>
                <p className="text-[22px] font-bold text-stone-700 mt-2">
                  {taxiRequests.filter((r) => {
                    const st = (r.status || '').toLowerCase();
                    return (
                      st === 'calling' ||
                      st === 'in progress' ||
                      st === 'đang gọi' ||
                      st === 'driver assigned' ||
                      st === 'on the way'
                    );
                  }).length || taxiKpis.callingRequests || taxiKpis.activeTrips}
                </p>
              </article>
              <article className="bg-white rounded-xl border border-[#E8E5E0] px-5 py-4">
                <p className="text-[11px] font-semibold uppercase text-stone-700">{taxiText('Gọi thành công', 'Arranged')}</p>
                <p className="text-[22px] font-bold text-stone-700 mt-2">
                  {taxiRequests.filter((r) => {
                    const st = (r.status || '').toLowerCase();
                    return st === 'completed' || st === 'thành công' || st === 'success' || st === 'done' || st === 'closed';
                  }).length || taxiKpis.completedTrips}
                </p>
              </article>
            </section>

            {/* Taxi Request List */}
            <div className="bg-white rounded-xl border border-[#BFBFBD] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E9E5DC] flex items-center justify-between gap-3">
                <span className="text-[13px] font-semibold text-[#403D39]">{taxiText('Danh Sách Yêu Cầu Gọi Xe Taxi', 'Taxi assistance requests')}</span>
                <span className="text-[11px] text-[#77736E]">{taxiText('Hiển thị', 'Showing')} {taxiRequests.length} {taxiText('yêu cầu', 'requests')}</span>
              </div>

              {taxiRequests.length === 0 ? (
                <div className="p-10 text-center text-[12px] text-[#777]">
                  {taxiText('Hiện chưa có yêu cầu gọi taxi nào trong hệ thống.', 'No taxi assistance requests yet.')}
                </div>
              ) : (
                <div className="divide-y divide-[#EFECE6]">
                  {paginatedTaxiRequests.map((trip) => {
                    const stLower = (trip.status || '').toLowerCase();
                    const isPending =
                      stLower === 'pending' ||
                      stLower === 'unassigned' ||
                      stLower === 'chờ tiếp nhận' ||
                      stLower === 'missed';
                    const isCalling =
                      stLower === 'calling' ||
                      stLower === 'in progress' ||
                      stLower === 'đang gọi' ||
                      stLower === 'driver assigned' ||
                      stLower === 'on the way';
                    const isCompleted =
                      stLower === 'completed' ||
                      stLower === 'thành công' ||
                      stLower === 'success' ||
                      stLower === 'done' ||
                      stLower === 'closed';
                    const isCancelled =
                      stLower === 'cancelled' || stLower === 'đã hủy' || stLower === 'rejected';

                    return (
                      <div
                        key={trip.id}
                        className="px-5 py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3 hover:bg-[#FAF9F6] transition-all"
                      >
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[11px] font-mono font-bold text-[#1A1917] bg-[#F4F3F0] border border-[#E2DFD9] px-2 py-0.5 rounded">
                              {trip.ticket_code || trip.id}
                            </span>
                            <span className="text-[13px] font-bold text-[#262626]">{trip.guest_name}</span>
                            {trip.room_number && (
                              <span className="text-[11px] text-[#777]">({taxiText('Phòng', 'Room')} {trip.room_number})</span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-4 text-[12px] text-[#666] mt-2">
                            <span className="flex items-center gap-1"><Users className="w-3.5 h-3.5" />
                              {trip.party_size ? `${trip.party_size} ${taxiText('khách', 'passengers')}` : taxiText('Số khách chưa xác định', 'Passenger count not specified')}
                            </span>
                            <span className="flex items-center gap-1"><Car className="w-3.5 h-3.5" />{taxiVehicleLabel(trip.vehicle_type, taxiIsEn)}</span>
                            {trip.guest_phone && <a href={`tel:${trip.guest_phone}`} className="flex items-center gap-1 text-stone-700"><PhoneCall className="w-3.5 h-3.5" />{taxiText('Điện thoại khách:', 'Guest phone:')} {trip.guest_phone}</a>}
                            {trip.room_phone && <span className="flex items-center gap-1"><PhoneCall className="w-3.5 h-3.5" />{taxiText('Máy nhánh:', 'Room extension:')} {trip.room_phone}</span>}
                          </div>
                          <div className="mt-2 text-[12px] text-[#555] whitespace-pre-line break-words">
                            <strong>{taxiText('Nhu cầu / ghi chú: ', 'Guest requirements / notes: ')}</strong>
                            {trip.notes || taxiText('Không có ghi chú thêm.', 'No additional notes.')}
                          </div>
                          {(trip.taxi_company || trip.arranged_vehicle_type || trip.arrangement_note) && (
                            <div className="mt-2 rounded-lg border border-stone-300 bg-stone-100/60 px-3 py-2 text-[12px] text-stone-700 space-y-1">
                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                                {trip.taxi_company && <span className="flex items-center gap-1 font-semibold"><Car className="w-3.5 h-3.5" />{trip.taxi_company}</span>}
                                {trip.arranged_vehicle_type && <span>• {taxiVehicleLabel(trip.arranged_vehicle_type, taxiIsEn)}</span>}
                              </div>
                              {trip.arrangement_note && <p className="whitespace-pre-line break-words">{trip.arrangement_note}</p>}
                              {trip.arranged_by && <p className="text-[11px] text-stone-700">{taxiText('Nhân viên đặt:', 'Booked by:')} {trip.arranged_by}</p>}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-2 self-start md:self-center shrink-0">
                          {/* Status Badge */}
                          <span
                            className={`text-[11px] font-bold px-2.5 py-1 rounded-full border ${
                              isCompleted
                                ? 'bg-stone-100 text-stone-700 border-stone-300'
                                : isCalling
                                ? 'bg-stone-100 text-stone-700 border-stone-300'
                                : isCancelled
                                ? 'bg-neutral-100 text-neutral-700 border-neutral-200'
                                : stLower === 'missed'
                                ? 'bg-amber-50 text-amber-800 border-amber-300'
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            {isCompleted
                              ? (stLower === 'closed' ? taxiText('Đã đóng', 'Closed') : taxiText('Thành công', 'Arranged'))
                              : isCalling
                              ? taxiText('Đang gọi', 'Arranging')
                              : isCancelled
                              ? taxiText('Đã hủy', 'Cancelled')
                              : stLower === 'missed'
                              ? taxiText('Chờ tiếp nhận', 'Pending')
                              : taxiText('Chờ tiếp nhận', 'Pending')}
                          </span>

                          {/* Action Button 1: Khi còn Pending hoặc Missed -> Concierge nhận yêu cầu và chuyển sang Đang gọi */}
                          {isPending && (
                            <button
                              type="button"
                              onClick={() => handleUpdateTaxiStatus(trip.id, 'Calling')}
                              className="px-3.5 py-2 text-[11px] font-bold rounded-lg bg-stone-800 hover:bg-stone-800 text-white transition-all flex items-center gap-1.5 cursor-pointer"
                              title={taxiText('Concierge tiếp nhận và gọi xe cho khách', 'Accept the request and arrange a taxi')}
                            >
                              <PhoneCall className="w-3.5 h-3.5" />
                              {taxiText('Nhận yêu cầu', 'Accept request')}
                            </button>
                          )}

                          {/* Action Button 2: Khi đang Gọi -> mở bảng nhập thông tin xe đã đặt, lưu xong mới Thành công */}
                          {isCalling && (
                            <button
                              type="button"
                              onClick={() => setArrangeTrip(trip)}
                              className="px-3.5 py-2 text-[11px] font-bold rounded-lg bg-stone-800 hover:bg-stone-800 text-white transition-all flex items-center gap-1.5 cursor-pointer"
                              title={taxiText('Nhập thông tin xe đã đặt cho khách', 'Enter the booked taxi details')}
                            >
                              <Car className="w-3.5 h-3.5" />
                              {taxiText('Nhập thông tin xe', 'Arrange taxi')}
                            </button>
                          )}

                          {isCompleted && (
                            <span className="text-[11px] font-semibold text-stone-700 flex items-center gap-1">
                              <Check className="w-3.5 h-3.5" />
                              {taxiText('Đã gọi xong', 'Taxi arranged')}
                            </span>
                          )}
                          {isCompleted && stLower !== 'closed' && (
                            <button
                              type="button"
                              onClick={() => setArrangeTrip(trip)}
                              className="px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border border-[#E2DFD9] text-[#403D39] hover:bg-[#F4F3F0] cursor-pointer"
                              title={taxiText('Xem / sửa thông tin xe đã đặt', 'View or edit the booked taxi details')}
                            >
                              {trip.taxi_company ? taxiText('Sửa thông tin xe', 'Edit details') : taxiText('Nhập thông tin xe', 'Add details')}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Pagination Footer */}
              {taxiRequests.length > 0 && (
                <Pagination
                  currentPage={taxiPage}
                  totalItems={taxiRequests.length}
                  pageSize={pageSize}
                  onPageChange={setTaxiPage}
                  itemName={taxiText('yêu cầu', 'requests')}
                />
              )}
            </div>
          </div>
        )}

        {/* SUBTAB 4: FEEDBACK & SERVICE RECOVERY */}
        {activeSubTab === 'feedback' && (
          <div className="space-y-5">
            {/* KPI Cards (Clickable Quick Filters) */}
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <article
                onClick={() => setFeedbackRatingFilter('all')}
                className={`bg-white rounded-xl border px-5 py-4 cursor-pointer transition-all ${
                  feedbackRatingFilter === 'all'
                    ? 'border-[#1A1917] ring-1 ring-[#1A1917]/20'
                    : 'border-[#E8E5E0] hover:border-[#BDB7AE]'
                }`}
                title={st("Show all reviews")}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold uppercase text-[#8C8C8C]">{st("Total reviews")}</p>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${
                      feedbackRatingFilter === 'all'
                        ? 'bg-[#262626] text-white'
                        : 'bg-[#F4F3F0] text-[#777]'
                    }`}
                  >{st("All")}</span>
                </div>
                <p className="text-[22px] font-bold text-[#262626] mt-2">{feedbacks.length}</p>
              </article>

              <article className="bg-white rounded-xl border border-[#E8E5E0] px-5 py-4">
                <p className="text-[11px] font-semibold uppercase text-[#8C8C8C]">{st("Average rating")}</p>
                <div className="text-[22px] font-bold text-[#262626] mt-2 flex items-center gap-1.5">
                  <Star className="w-4 h-4 text-amber-500 fill-amber-500" />
                  <span>
                    {feedbacks.length > 0
                      ? (feedbacks.reduce((acc, cur) => acc + (cur.rating || 5), 0) / feedbacks.length).toFixed(1)
                      : '--'}
                  </span>
                  {feedbacks.length > 0 && (
                    <span className="text-[12px] text-[#777] font-normal">/ 5.0</span>
                  )}
                </div>
              </article>

              <article
                onClick={() => setFeedbackRatingFilter('satisfied')}
                className={`bg-white rounded-xl border px-5 py-4 cursor-pointer transition-all ${
                  feedbackRatingFilter === 'satisfied'
                    ? 'border-stone-500 ring-1 ring-stone-500/20'
                    : 'border-[#E8E5E0] hover:border-[#BDB7AE]'
                }`}
                title={st("Show ratings of 4–5 stars")}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold uppercase text-stone-700">{st("Satisfied guests (4–5 stars)")}</p>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${
                      feedbackRatingFilter === 'satisfied'
                        ? 'bg-stone-800 text-white'
                        : 'bg-stone-100 text-stone-700'
                    }`}
                  >{st("4–5 stars")}</span>
                </div>
                <p className="text-[22px] font-bold text-stone-700 mt-2">
                  {feedbacks.filter((f) => f.rating >= 4).length}
                </p>
              </article>

              <article
                onClick={() => setFeedbackRatingFilter('recovery')}
                className={`bg-white rounded-xl border px-5 py-4 cursor-pointer transition-all ${
                  feedbackRatingFilter === 'recovery'
                    ? 'border-rose-600 ring-1 ring-rose-500/20'
                    : 'border-[#E8E5E0] hover:border-[#BDB7AE]'
                }`}
                title={st("Show ratings of 3 stars or less")}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold uppercase text-rose-700">{st("Needs follow-up (≤ 3 stars)")}</p>
                  {feedbacks.filter((f) => f.rating <= 3).length > 0 && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-800 font-bold">{st("Needs attention")}</span>
                  )}
                </div>
                <p className="text-[22px] font-bold text-rose-600 mt-2">
                  {feedbacks.filter((f) => f.rating <= 3).length}
                </p>
              </article>
            </section>

            {/* Feedback List Card */}
            <div className="bg-white rounded-xl border border-[#BFBFBD] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E9E5DC] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <h3 className="text-[13px] font-semibold text-[#403D39] flex items-center gap-2">
                    {st("Guest reviews from the robot kiosk")}</h3>
                  <div className="flex items-center gap-2 text-[11px] text-[#77736E] mt-0.5">
                    <span>{st("Showing")} <strong className="text-[#262626]">{filteredFeedbacks.length}</strong> / {feedbacks.length} {st("responses")}</span>
                    {feedbackRatingFilter !== 'all' && (
                      <button
                        type="button"
                        onClick={() => setFeedbackRatingFilter('all')}
                        className="text-stone-700 hover:underline font-semibold cursor-pointer"
                      >{st("(Clear filter)")}</button>
                    )}
                  </div>
                </div>

                {/* Rating Filter Pills */}
                <FilterBar label={st("Filter reviews")}>
                  {[
                    { id: 'all', label: st('All'), count: feedbacks.length },
                    { id: 'recovery', label: st('Needs follow-up'), count: feedbacks.filter((f) => (f.rating || 5) <= 3).length },
                    { id: 'satisfied', label: st('Satisfied guests (4–5 stars)'), count: feedbacks.filter((f) => (f.rating || 5) >= 4).length },
                  ].map((tab) => (
                    <FilterButton
                      key={tab.id}
                      active={feedbackRatingFilter === tab.id}
                      onClick={() => setFeedbackRatingFilter(tab.id)}
                    >
                      {tab.label} ({tab.count})
                    </FilterButton>
                  ))}
                </FilterBar>
              </div>

              {filteredFeedbacks.length === 0 ? (
                <div className="p-10 text-center text-[12px] text-[#777] space-y-2">
                  <p>
                    {feedbacks.length === 0
                      ? st("No guest reviews yet.")
                      : st("No reviews match the current filter.")}
                  </p>
                  {feedbacks.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setFeedbackRatingFilter('all')}
                      className="px-3.5 py-1.5 rounded-lg bg-[#262626] hover:bg-[#404040] text-white text-[11px] font-semibold transition-all cursor-pointer"
                    >{st("Reset filters")}</button>
                  )}
                </div>
              ) : (
                <div className="divide-y divide-[#EFECE6]">
                  {paginatedFeedbacks.map((fb) => {
                    const isBad = (fb.rating || 5) <= 3;
                    return (
                      <div
                        key={fb.id || fb.chat_session_id}
                        onClick={() => fb.chat_session_id && handleViewTranscript(fb)}
                        className={`px-5 py-4 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer ${
                          isBad
                            ? 'bg-rose-50/40 hover:bg-rose-50/70'
                            : 'hover:bg-[#FAF9F6]'
                        }`}
                        title={fb.chat_session_id ? st("View conversation details") : undefined}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center gap-3 min-w-0">
                          {/* Star Badge */}
                          <div
                            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg border shrink-0 self-start sm:self-center ${
                              isBad
                                ? 'bg-rose-50 border-rose-200'
                                : 'bg-[#F4F3F0] border-[#E2DFD9]'
                            }`}
                          >
                            <Star className={`w-3.5 h-3.5 ${isBad ? 'text-rose-500 fill-rose-500' : 'text-amber-500 fill-amber-500'}`} />
                            <span className={`text-[11px] font-bold ${isBad ? 'text-rose-800' : 'text-[#262626]'}`}>
                              {fb.rating} {st("/ 5 stars")}</span>
                          </div>

                          {/* Info bar: Session ID, Room, Guest Name, Category */}
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2 text-[12px]">
                              <span className="font-mono text-[11px] font-bold bg-[#F4F3F0] text-[#1A1917] px-2 py-0.5 rounded border border-[#E2DFD9]">
                                {fb.chat_session_id || fb.id || 'N/A'}
                              </span>
                              {fb.room_number && (
                                <span className="font-semibold bg-amber-50 text-amber-900 border border-amber-200 px-2 py-0.5 rounded text-[11px]">{st("Room")}{' '}{fb.room_number}
                                </span>
                              )}
                              {fb.guest_name && (
                                <span className="font-bold text-[#262626]">
                                  {fb.guest_name}
                                </span>
                              )}
                              {fb.category && (
                                <span className="text-[11px] px-2 py-0.5 rounded bg-[#F4F3F0] text-[#555] border border-[#E2DFD9]">
                                  {st(fb.category)}
                                </span>
                              )}
                              {isBad && (
                                <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-bold">{st("Needs follow-up")}</span>
                              )}
                            </div>

                            {/* Comment */}
                            {fb.comment && (
                              <p className="text-[12px] text-[#403D39] italic bg-[#FAF9F6] border border-[#E9E5DC] rounded-lg px-3 py-1.5 mt-1">
                                &quot;{fb.comment}&quot;
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Right: Time & Action */}
                        <div className="flex items-center gap-3 shrink-0 self-start sm:self-center">
                          <div className="text-[11px] font-mono text-[#777] flex items-center gap-1">
                            <Clock className="w-3 h-3 text-[#999]" />
                            <span>{formatDateTimeVN(fb.created_at, 'Vừa xong')}</span>
                          </div>
                          {fb.chat_session_id && (
                            <span className="text-[11px] font-semibold text-stone-700 hover:text-stone-700 flex items-center gap-1">
                              <MessageSquare className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">{st("Conversation")}</span>
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Pagination Footer */}
              {filteredFeedbacks.length > 0 && (
                <Pagination
                  currentPage={feedbackPage}
                  totalItems={filteredFeedbacks.length}
                  pageSize={pageSize}
                  onPageChange={setFeedbackPage}
                  itemName={st("reviews")}
                />
              )}
            </div>
          </div>
        )}
      </div>

      {/* MODAL: MÔ PHỎNG LIVE CALL */}
      <ConciergeTestCallModal
        isOpen={isTestModalOpen}
        onClose={() => setIsTestModalOpen(false)}
        onSubmit={handleCreateLiveCall}
        testForm={testForm}
        setTestForm={setTestForm}
      />

      {/* MODAL: ĐẶT XE MỚI */}
      <ConciergeTaxiBookingModal
        isOpen={isTaxiModalOpen}
        onClose={() => setIsTaxiModalOpen(false)}
        onSubmit={handleCreateTaxi}
        taxiForm={taxiForm}
        setTaxiForm={setTaxiForm}
        isEn={taxiIsEn}
        isSubmitting={isTaxiSubmitting}
      />

      <ConciergeTaxiArrangeModal
        trip={arrangeTrip}
        onClose={() => { if (!isArrangeSubmitting) setArrangeTrip(null); }}
        onSubmit={handleArrangeTaxi}
        isSubmitting={isArrangeSubmitting}
        isEn={taxiIsEn}
      />

      {/* MODAL XEM LẠI VIDEO GHI HÌNH CUỘC GỌI */}
      {playingVideo && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-neutral-900 border border-neutral-800 rounded-2xl max-w-3xl w-full overflow-hidden shadow-2xl">
            <div className="p-4 bg-neutral-900 flex items-center justify-between border-b border-neutral-800">
              <div className="flex items-center gap-2 text-white text-xs font-bold">
                <Film className="w-4 h-4 text-neutral-300" />
                <span>{taxiText('Bản ghi cuộc gọi:', 'Call Recording:')} {playingVideo.session_code || playingVideo.id}</span>
                <span className="text-neutral-400 font-normal">({playingVideo.guest_name} - {playingVideo.room_number})</span>
              </div>
              <button
                type="button"
                onClick={() => setPlayingVideo(null)}
                className="text-neutral-400 hover:text-white text-xs font-bold px-2 py-1 rounded-lg hover:bg-neutral-800 transition-all cursor-pointer"
              >
                {taxiText('Đóng', 'Close')}
              </button>
            </div>
            <div className="bg-black aspect-video flex items-center justify-center">
              <video
                src={playingVideo.recording_url}
                controls
                autoPlay
                className="w-full h-full object-contain"
              />
            </div>
            <div className="p-3 bg-neutral-900/90 text-[11px] text-neutral-400 flex items-center justify-between border-t border-neutral-800">
              <span className="truncate font-mono">{playingVideo.session_code || playingVideo.id}</span>
              <a
                href={playingVideo.recording_url}
                target="_blank"
                rel="noreferrer"
                className="text-neutral-200 hover:text-white hover:underline shrink-0 ml-3 flex items-center gap-1 font-semibold"
              >
                <ExternalLink className="w-3.5 h-3.5" /> {taxiText('Mở trong tab mới', 'Open in new tab')}
              </a>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: GHI NHẬN KHÁCH HÀNG CÓ BIỂU CẢM KHÓ CHỊU (CONCIERGE) */}
      {isEmotionModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full border border-[#BFBFBD] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-[#FAF9F6] border-b border-[#E9E5DC] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-rose-600" />
                <h3 className="text-[14px] font-bold text-[#262626]">{st("Record a guest assistance alert")}</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsEmotionModalOpen(false)}
                className="p-1 rounded-lg text-[#777] hover:text-[#262626] hover:bg-[#EFECE6] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateEmotionAlert} className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#262626] mb-1">{st("Location, kiosk or room")}</label>
                  <input
                    type="text"
                    required
                    value={emotionForm.location}
                    onChange={(e) => setEmotionForm((s) => ({ ...s, location: e.target.value }))}
                    placeholder={st("For example, lobby kiosk or room 305")}
                    className="w-full rounded-xl border border-[#BFBFBD] px-3 py-2 text-[#262626] outline-none focus:border-[#262626]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#262626] mb-1">{st("Guest name or ID")}</label>
                  <input
                    type="text"
                    value={emotionForm.guestName}
                    onChange={(e) => setEmotionForm((s) => ({ ...s, guestName: e.target.value }))}
                    placeholder={st("For example, guest at the lobby kiosk")}
                    className="w-full rounded-xl border border-[#BFBFBD] px-3 py-2 text-[#262626] outline-none focus:border-[#262626]"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-[#262626] mb-1">{st("Observed behavior")}</label>
                <select
                  value={emotionForm.emotionType}
                  onChange={(e) => setEmotionForm((s) => ({ ...s, emotionType: e.target.value }))}
                  className="w-full rounded-xl border border-[#BFBFBD] px-3 py-2 text-[#262626] outline-none focus:border-[#262626]"
                >
                  <option value="Khó chịu (Unhappy)">{st("Unhappy guest detected by kiosk")}</option>
                  <option value="Bực bội / Thất vọng (Frustrated)">{st("Frustrated guest needs urgent assistance")}</option>
                  <option value="Đang lúng túng tại Kiosk">{st("Guest appears confused or dissatisfied")}</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-[#262626] mb-1">{st("Notes")}</label>
                <textarea
                  rows={3}
                  value={emotionForm.description}
                  onChange={(e) => setEmotionForm((s) => ({ ...s, description: e.target.value }))}
                  placeholder={st("Describe what the guest needs help with.")}
                  className="w-full rounded-xl border border-[#BFBFBD] px-3 py-2 text-[#262626] outline-none focus:border-[#262626]"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsEmotionModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-[#BFBFBD] text-[#403D39] font-semibold hover:bg-[#F0EFEC] cursor-pointer"
                >{st("Cancel")}</button>
                <button
                  type="submit"
                  disabled={isSavingEmotion}
                  className="px-4 py-2 rounded-xl bg-[#262626] hover:bg-stone-800 text-white font-bold cursor-pointer"
                >
                  {isSavingEmotion ? st("Saving...") : st("Save alert")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: XEM TRANSCRIPT CHI TIẾT HỘI THOẠI (SERVICE RECOVERY) */}
      {selectedTranscriptFb && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl border border-[#BFBFBD] overflow-hidden">
            {/* Modal Header */}
            <div className="px-5 py-4 bg-[#FAF9F6] border-b border-[#E9E5DC] flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold font-mono px-2 py-0.5 rounded bg-[#262626] text-white">
                    {selectedTranscriptFb.chat_session_id}
                  </span>
                  <span className="text-[14px] font-bold text-[#262626]">
                    {selectedTranscriptFb.guest_name || st("Kiosk guest")}
                  </span>
                  <span className="text-xs text-[#77736E]">
                    ({selectedTranscriptFb.room_number ? st("Room {0}", selectedTranscriptFb.room_number) : st("Lobby kiosk")})
                  </span>
                </div>
                <div className="text-xs text-[#77736E] mt-1 flex items-center gap-2">
                  <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-500" />
                  <span>{st("Service rating:")} <strong className="text-[#262626]">{selectedTranscriptFb.rating} {st("/ 5 stars")}</strong></span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTranscriptFb(null)}
                className="p-1.5 text-[#777] hover:text-[#262626] hover:bg-[#EFECE6] rounded-lg font-bold text-xs cursor-pointer"
              >{st("Close")}</button>
            </div>

            {/* Modal Content / Chat Stream */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#FAF9F6]">
              {isTranscriptLoading ? (
                <div className="py-12 text-center text-xs text-[#777] flex items-center justify-center gap-2">
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>{st("Loading conversation...")}</span>
                </div>
              ) : transcriptMessages.length === 0 ? (
                <div className="py-12 text-center text-xs text-[#777]">{st("No transcript was found for this session.")}</div>
              ) : (
                transcriptMessages.map((msg, idx) => {
                  const isUser = msg.sender === 'user';
                  return (
                    <div
                      key={msg.id || idx}
                      className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                    >
                      <span className="text-[10px] font-mono font-bold text-[#77736E] mb-1 px-1">
                        {isUser ? st("Guest") : st("Rora")}
                      </span>
                      <div
                        className={`max-w-[85%] rounded-2xl p-3 text-xs leading-relaxed ${
                          isUser
                            ? 'bg-[#262626] text-white rounded-br-xs'
                            : 'bg-white text-[#262626] border border-[#BFBFBD] rounded-bl-xs'
                        }`}
                      >
                        {msg.text}
                        {msg.intent_action && (
                          <div className={`mt-1 pt-1 border-t text-[9px] font-mono opacity-75 ${isUser ? 'border-white/20' : 'border-[#E9E5DC]'}`}>
                            {st("Intent:")} {msg.intent_action}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-5 py-3 bg-white border-t border-[#E9E5DC] flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedTranscriptFb(null)}
                className="px-4 py-1.5 rounded-lg bg-[#262626] hover:bg-[#404040] text-white font-bold text-xs transition-colors cursor-pointer"
              >{st("Close")}</button>
            </div>
          </div>
        </div>
      )}

      {/* INCOMING CALL RINGING MODAL FOR STAFF (GOOGLE USER / MEET STYLE) */}
      {activeSession && activeSession.status === 'Pending' && !isVideoModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#141413]/70 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white border border-[#E3DFD5] rounded-3xl p-6 sm:p-7 max-w-sm w-full text-center space-y-5 shadow-2xl text-[#1A1917] animate-in zoom-in-95 duration-200">
            {/* Animated Call Ring Icon */}
            <div className="relative mx-auto w-20 h-20 flex items-center justify-center">
              <span className="absolute inset-0 rounded-full bg-stone-800/20 animate-ping" />
              <div className="relative w-20 h-20 rounded-full bg-stone-100 border-2 border-stone-500 flex items-center justify-center text-stone-700 shadow-md">
                <PhoneCall className="w-9 h-9 animate-pulse" />
              </div>
            </div>

            {/* Caller Information */}
            <div className="space-y-1.5">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-stone-100 border border-stone-300 text-stone-700 text-[11px] font-semibold tracking-wide uppercase">
                <span className="w-1.5 h-1.5 rounded-full bg-stone-800 animate-pulse" />{st("Incoming call from the robot kiosk")}</span>
              <h3 className="text-xl font-bold text-[#1A1917] pt-1">
                {activeSession.guest_name || st("Lobby guest")}
              </h3>
              <p className="text-xs text-[#8C857B] font-medium">{st("Location:")}{' '}<span className="font-semibold text-[#1A1917]">{activeSession.room_number || st('Main lobby kiosk')}</span> {st("• Reference:")} <span className="font-mono font-semibold">{activeSession.ticket_code}</span>
              </p>
            </div>

            {/* Call Reason / Description */}
            <div className="text-xs text-[#8C857B] bg-[#F9F8F5] p-3.5 rounded-2xl border border-[#E3DFD5] italic leading-relaxed text-left">
              "{activeSession.description || st("The guest requested help from the robot kiosk.")}"
            </div>

            {/* Action Buttons (Google Phone Style) */}
            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => handleUpdateStatus('Closed')}
                className="flex-1 py-3 px-4 rounded-full bg-[#F5F2EB] hover:bg-red-50 text-[#1A1917] hover:text-red-700 font-semibold text-xs sm:text-sm border border-[#E3DFD5] hover:border-red-200 transition-all cursor-pointer flex items-center justify-center gap-2 active:scale-95"
              >
                <PhoneOff className="w-4 h-4 text-[#8C857B]" />
                <span>{st("Decline")}</span>
              </button>
              <button
                type="button"
                onClick={() => handleAcceptCall(activeSession)}
                className="flex-1 py-3 px-4 rounded-full bg-[#262626] hover:bg-stone-800 active:bg-stone-800 text-white font-bold text-xs sm:text-sm transition-all shadow-lg  flex items-center justify-center gap-2 cursor-pointer active:scale-95"
              >
                <PhoneCall className="w-4 h-4" />
                <span>{st("Answer call")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MESSENGER VIDEO CALL MODAL (STAFF CALLEE ROLE) */}
      <MessengerVideoCallModal
        isOpen={isVideoModalOpen}
        sessionId={activeCallSessionId || activeSession?.ticket_code || activeSession?.id || 'SUP-STAFF'}
        role="staff"
        callerName={activeCallSession?.guest_name || activeSession?.guest_name || st('Guest')}
        calleeName={currentUser?.full_name || st('Support staff')}
        roomNumber={activeCallSession?.room_number || activeSession?.room_number || ''}
        ticketCode={activeCallSession?.ticket_code || activeSession?.ticket_code}
        guestLanguage={activeCallSession?.language || activeSession?.language || 'Tiếng Việt'}
        onClose={handleFinishCall}
        onCallEnded={handleFinishCall}
      />
    </div>
  );
};
