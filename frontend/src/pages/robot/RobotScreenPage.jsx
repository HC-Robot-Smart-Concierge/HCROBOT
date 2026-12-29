import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { RobotFace, RobotProcessing } from '../../components/robot/RobotFace';
import { AudioWave } from '../../components/robot/AudioWave';
import { FloorMap, HOTEL_FLOORS, HOTEL_DESTINATIONS, getLocalizedDestination, getMobileGuestMapUrl, detectDestinationPoi } from '../../components/robot/FloorMap';
import { buildDynamicMapData, localizeCustomDestination, matchCustomDestination, useGuestMapConfig } from '../../services/guestMapApi';
import { useAuth } from '../../context/AuthContext';
import { crossFloorMapKey, escortIntent, escortSignInMessage, groundFloorEscortLookup, interpretEscortTurn, lobbyDestinationKey, lobbyEscortLookup, useRobotEscort } from '../../hooks/useRobotEscort';
import { PhoneCall, RefreshCw, Smartphone, QrCode, Clock, Utensils, ConciergeBell, Building, Navigation, Film, Menu, Globe, Check, Volume2, X, Mic, Car, LogOut, UserCheck, Wrench, Luggage } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { MobileRobotScreen } from '../../components/robot/MobileRobotScreen';
import { EscortConfirmation } from '../../components/robot/EscortConfirmation';
import { escortCacheKey } from '../../hooks/escortRecovery';
import { useKioskBandwidth } from '../../hooks/useKioskBandwidth';
import { RobotFoodMenuScreen } from '../../components/robot/RobotFoodMenuScreen';
import { RobotRoomServiceScreen } from '../../components/robot/RobotRoomServiceScreen';
import { RobotMaintenanceMenuScreen } from '../../components/robot/RobotMaintenanceMenuScreen';
import { RobotBellmanMenuScreen, bellRequestMessage } from '../../components/robot/RobotBellmanMenuScreen';
import {
  RobotTaxiModal,
  getTaxiSelfBookingAnnouncement,
  getTaxiOptionsPrompt,
  getTaxiCloseFollowUpMessage,
  isSelfBookingVoiceIntent,
  isConciergeVoiceIntent,
  isDismissVoiceIntent,
} from '../../components/robot/RobotTaxiModal';
import {
  assistanceReplyIntent,
  blocksVoiceWayfinding,
  canDisplayWorkflowFeedback,
  canOpenVoiceVideoCall,
  hasActiveGuestInteractionOverlay,
  hasFoodMenuIntent,
  isTaxiAction,
  shouldBlockChatForWorkflow,
  shouldIgnoreGuestLeft,
  shouldRunLocalInputCheck,
} from '../../utils/robotConversationGuards';
import { guestRequestPhase, hasFollowUpConfirmationStep } from '../../utils/workflowGuestRequest';
import { workflowFaceMode, workflowSpeechLanguage, workflowSpeechRate, workflowStepSpeech } from '../../utils/workflowSpeech';
import { WorkflowGuestRequestPanel } from '../admin/tabs/workflow/WorkflowGuestRequestPanel';
import { useWorkflowRunner } from '../../hooks/useWorkflowRunner';
import { isFeedbackWorkflowStep } from '../../utils/workflowFeedback';
import { useParallelWorkflowRun } from '../../hooks/useParallelWorkflowRun';
import { useRobotWorkflowStatus } from '../../hooks/useRobotWorkflowStatus';
import { OUTCOME, foldText, isAdGuestGreetingStep, isAdGuestRecommendationStep, isAdGuestTalkStep, isGuestWaitingAd, reachesWiredEnd, usesAdPlaylist, usesAiRecommendations } from '../../utils/workflowFlow';
import { findDueScreenWorkflow } from '../../utils/workflowExecution';
import { usePiGuestFace } from '../../hooks/usePiGuestFace';
import { usePhoneGuestFace } from '../../hooks/usePhoneGuestFace';
import { RUN_STALE_MS, adPlaylist, guestTalkExit, isGuestTalkStep, laneOfWorkflow, laneWorkflowId, resolveGuestTalkIntent } from '../../utils/workflowParallelRun';
import { currentConversationActivity } from '../../utils/workflowLiveStatus';
import { KioskDisplayPreview } from '../admin/tabs/workflow/KioskDisplayPreview';
import { fetchWorkflows, reportBatterySpeechDone } from '../../services/workflowApi';
import { useNotificationWebSocket } from '../../hooks/useNotificationWebSocket';

import { useSpeechRecognition, getSemanticSilenceDebounce, isMobileLoudspeakerDevice } from '../../hooks/useSpeechRecognition';
import { useSpeechCaption } from '../../hooks/useSpeechCaption';
import { createReplyWait, isRobotProcessing, WAIT_CUES } from '../../utils/robotReplyWait';
import { useSpeechSynthesis } from '../../hooks/useSpeechSynthesis';
import { CHAT_REQUEST_TIMEOUT_MS, checkGuestInput, sendChatPrompt, sendChatStreamSSE, resetSession, flushSession, recordSessionTurns, synthesizeSpeech, fetchServiceRecommendations, quickTranslateText } from '../../services/aiApi';
import { getStoredToken } from '../../services/authApi';
import { playEarcon } from '../../utils/audioFeedback';

import { MessengerVideoCallModal } from '../../components/video/MessengerVideoCallModal';
import { RobotQuickFeedbackModal } from '../../components/robot/RobotQuickFeedbackModal';
import { RobotFacilitiesModal } from '../../components/robot/RobotFacilitiesModal';
import { EmotionAssistanceModal } from '../../components/robot/EmotionAssistanceModal';
import { createConciergeRequest, createConciergeEmotionAlert } from '../../services/conciergeApi';
import { createBellRequest, createMaintenanceRequest } from '../../services/operationsApi';
import { useRobotBattery } from '../../hooks/useRobotBattery';
import { useLowBatteryGuard } from '../../hooks/useLowBatteryGuard';
import {
  BATTERY_MODE,
  LOW_BATTERY_BRANCH_NOTICE,
  LOW_BATTERY_GUEST_NOTICE,
  describeBatteryStatus,
  findChargeRoutine,
} from '../../utils/batteryPolicy';
import { fetchActiveAdvertisements, fetchAdvertisementSettings } from '../../services/advertisementApi';
import { RobotAdPlayer } from '../../components/robot/RobotAdPlayer';
import { RoomPinModal, getRoomPinPrompt } from '../../components/robot/RoomPinModal';
import { RoomPickerModal } from '../../components/robot/RoomPickerModal';
import { extractSpokenRoomNumber, isValidHotelRoom } from '../../utils/roomHelper';
import { catalogChangedMessage } from '../../hooks/useGuestServiceOptions';
import { dispatchVerifiedServiceRequest } from '../../utils/robotVoiceServiceDispatch';
import {
  isNoFurtherHelpOrThankYou,
  appendFollowUpQuestion,
  isCompletedRequestResponse,
  isServiceCompletionAction,
  hasFollowUpPromptText,
  shouldInviteServiceFeedback,
} from '../../utils/robotFeedbackFlow';

/**
 * FloatingCinemaSubtitle
 * Phụ đề động tinh giản (Floating Subtitle / Cinema Captions) cho Robot Kiosk 5 sao
 * - Dải kính mờ thanh thoát: backdrop-blur-md bg-stone-900/60 border border-stone-700/50 rounded-2xl
 * - Cỡ chữ to rõ 16px - 18px, giới hạn tối đa 2 dòng chữ
 * - Tự động tách câu và chuyển câu mượt mà theo nhịp giọng nói
 */
const FloatingCinemaSubtitle = ({ fullText, isSpeaking, speechTiming, onClose, isEn = false }) => {
  const { sentences, currentIndex, activeSentence } = useSpeechCaption(fullText, isSpeaking, speechTiming);

  return (
    <div
      className="relative mt-4 sm:mt-5 w-[640px] max-w-[92vw] px-6 py-3.5 bg-stone-900/60 backdrop-blur-md border border-stone-700/50 rounded-2xl shadow-xl flex items-center justify-center text-center animate-in fade-in zoom-in-95 duration-300 z-20 group"
      role="region"
      aria-label={isEn ? 'Robot speech subtitle' : 'Phụ đề lời thoại của robot'}
    >
      {/* Chỉ báo phát âm thanh mini & số câu */}
      <div className="absolute left-3.5 flex items-center gap-1.5 opacity-60 group-hover:opacity-100 transition-opacity">
        <span
          className={`w-2 h-2 rounded-full transition-colors ${isSpeaking ? 'bg-stone-300 animate-pulse' : 'bg-stone-500'
            }`}
          title={isSpeaking ? (isEn ? 'Speaking' : 'Đang phát qua loa') : (isEn ? 'Finished speaking' : 'Đã phát xong')}
        />
        {sentences.length > 1 && (
          <span className="text-[10px] font-mono text-stone-500">
            {currentIndex + 1}/{sentences.length}
          </span>
        )}
      </div>

      {/* Dòng chữ phụ đề điện ảnh: Cỡ chữ 16px - 18px, giới hạn tối đa 2 dòng chữ */}
      <p
        key={currentIndex}
        className="text-base sm:text-[17px] font-medium text-stone-100 leading-snug sm:leading-relaxed tracking-wide px-7 select-text animate-in fade-in slide-in-from-bottom-1 duration-300 line-clamp-2"
        style={{
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
        }}
      >
        {activeSentence}
      </p>

      {/* Nút đóng phụ đề tinh giản */}
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          className="absolute right-3.5 w-5 h-5 rounded-full hover:bg-stone-800/80 text-stone-500 hover:text-stone-200 flex items-center justify-center transition-all opacity-0 group-hover:opacity-100 cursor-pointer"
          title={isEn ? 'Hide subtitle' : 'Ẩn phụ đề'}
          aria-label={isEn ? 'Hide subtitle' : 'Ẩn phụ đề'}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
};

export const RobotScreenPage = ({ onLogout = () => { } }) => {
  const activeRobotId = useMemo(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const fromUrl = (params.get('robot_id') || params.get('robot') || '').trim();
      if (fromUrl) {
        sessionStorage.setItem('hcrobot_selected_robot_id', fromUrl);
        return fromUrl;
      }
      const fromSession = (sessionStorage.getItem('hcrobot_selected_robot_id') || '').trim();
      if (fromSession) return fromSession;
      const fromLocal = (localStorage.getItem('hcrobot_selected_robot_id') || '').trim();
      if (fromLocal) return fromLocal;
    } catch {
      // Ignore storage access errors
    }
    return 'RC-001';
  }, []);
  const { config: guestMapConfig } = useGuestMapConfig();
  const guestMap = useMemo(
    () => buildDynamicMapData(guestMapConfig, HOTEL_FLOORS, HOTEL_DESTINATIONS),
    [guestMapConfig],
  );
  const routeDestination = (key, isEn) => guestMap.isCustom && guestMap.destinations[key]
    ? localizeCustomDestination(guestMap.destinations[key], isEn)
    : HOTEL_DESTINATIONS[key] && getLocalizedDestination(key, isEn);
  const { isRobot, currentUser } = useAuth();
  // States: 'RT-01' | 'RT-02' | 'RT-03' | 'RT-04' | 'RT-05'
  const [currentState, setCurrentState] = useState(() => {
    try {
      const isMobile = window.matchMedia('(max-width: 767px), (max-height: 600px) and (max-width: 1024px)').matches;
      return isMobile ? 'RT-02' : 'RT-01';
    } catch {
      return 'RT-01';
    }
  });
  const currentStateRef = useRef(currentState);
  useEffect(() => {
    currentStateRef.current = currentState;
  }, [currentState]);
  const [navigationDestinationKey, setNavigationDestinationKey] = useState('infinity_pool');
  const [preferredQrHostIp, setPreferredQrHostIp] = useState(() => {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem('aurora_qr_network_ip') : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    const onIpChanged = (e) => {
      if (e?.detail) setPreferredQrHostIp(e.detail);
    };
    window.addEventListener('aurora-qr-ip-changed', onIpChanged);
    return () => window.removeEventListener('aurora-qr-ip-changed', onIpChanged);
  }, []);

  // Giữ mã QR URL cố định để không bị giật ma trận khi đồng hồ 8s đếm ngược re-render
  const [language, setLanguage] = useState('Tiếng Việt');
  const languageRef = useRef('Tiếng Việt');
  const qrMapUrl = useMemo(() => {
    return getMobileGuestMapUrl(navigationDestinationKey, preferredQrHostIp, language === 'English' ? 'en' : 'vi');
  }, [navigationDestinationKey, preferredQrHostIp, language]);
  const workflowTalkRef = useRef(null);
  const followUpSessionRef = useRef(null);
  const workflowFarewellRef = useRef(false);
  useEffect(() => {
    languageRef.current = language;
  }, [language]);
  const [responseText, setAiResponseText] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [isFoodMenuOpen, setIsFoodMenuOpen] = useState(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('mode') === 'food_menu' || params.get('view') === 'food_menu';
    } catch {
      return false;
    }
  });
  const [isRoomServiceMenuOpen, setIsRoomServiceMenuOpen] = useState(false);
  const [isMaintenanceMenuOpen, setIsMaintenanceMenuOpen] = useState(false);
  const [isBellmanMenuOpen, setIsBellmanMenuOpen] = useState(false);
  const [bellmanMenuPrefill, setBellmanMenuPrefill] = useState(null);
  const [isTaxiModalOpen, setIsTaxiModalOpen] = useState(false);
  const isTaxiModalOpenRef = useRef(false);
  useEffect(() => {
    isTaxiModalOpenRef.current = isTaxiModalOpen;
  }, [isTaxiModalOpen]);

  const [taxiFlowStage, setTaxiFlowStageState] = useState(null); // null | 'asking_room' | 'choosing_option'
  const taxiFlowStageRef = useRef(null);
  const setTaxiFlowStage = useCallback((stage) => {
    taxiFlowStageRef.current = stage;
    setTaxiFlowStageState(stage);
  }, []);
  const handleStartTalkRef = useRef(null);
  const handleStopTalkAndProcessRef = useRef(null);
  const hasSpokenTaxiPromptRef = useRef(false);

  const [taxiModalInitialMode, setTaxiModalInitialMode] = useState('self_booking');
  const taxiRequestContextRef = useRef('');
  const taxiDestinationRef = useRef(null);
  const taxiOfferExpiresAtRef = useRef(0);
  const [taxiInitialRequest, setTaxiInitialRequest] = useState('');
  const activeMenuType = isFoodMenuOpen
    ? 'food'
    : isRoomServiceMenuOpen
      ? 'room_service'
      : isBellmanMenuOpen
        ? 'bellman'
        : isMaintenanceMenuOpen
          ? 'maintenance'
          : null;
  const activeMenuTypeRef = useRef(null);
  useEffect(() => {
    activeMenuTypeRef.current = activeMenuType;
  }, [activeMenuType]);

  // Auto-Listen Hands-Free State
  const [isAutoListen, setIsAutoListen] = useState(true);
  const silenceTimerRef = useRef(null);
  const wasSpeakingRef = useRef(false);
  const routeGuidanceTimerRef = useRef(null);
  const lobbyGuidanceRef = useRef(null);
  const isProcessingRef = useRef(false);
  const processingSafetyTimerRef = useRef(null);
  const activeChatRequestIdRef = useRef(0);
  const chatAbortControllerRef = useRef(null);
  const fillerTimerRef = useRef(null);

  // Auto QR Modal & Multi-stage Wayfinding (Mỗi chặng 10s -> Hiện QR 15s -> Giữ map 15s sau khi tắt QR)
  const QR_DISPLAY_DURATION_SEC = 15;
  const QR_DISPLAY_DURATION_MS = QR_DISPLAY_DURATION_SEC * 1000;
  const POST_QR_MAP_HOLD_SEC = 15;
  const POST_QR_MAP_HOLD_MS = POST_QR_MAP_HOLD_SEC * 1000;
  const [navigationStep, setNavigationStep] = useState(1);
  const wayfindingStepTimerRef = useRef(null);
  const [isAutoQrModalOpen, setIsAutoQrModalOpen] = useState(false);
  const isAutoQrModalOpenRef = useRef(false);
  const [qrCountdown, setQrCountdown] = useState(null);
  const qrStageTimerRef = useRef(null);
  const qrCountdownIntervalRef = useRef(null);
  const postQrMapCloseTimerRef = useRef(null);
  const isManualQrHoldRef = useRef(false);
  const handleCloseDirectionsRef = useRef(null);

  useEffect(() => {
    isAutoQrModalOpenRef.current = isAutoQrModalOpen;
  }, [isAutoQrModalOpen]);

  // Room PIN Verification Modal States
  const [isPinModalOpen, setIsPinModalOpen] = useState(false);
  const isPinModalOpenRef = useRef(false);
  const [pinModalRoomNumber, setPinModalRoomNumber] = useState('');
  const [pinModalAction, setPinModalAction] = useState('room_service');
  const [pinModalItems, setPinModalItems] = useState('');
  const [pinModalCatalog, setPinModalCatalog] = useState(null);
  const [pinModalSuppressInitialSpeech, setPinModalSuppressInitialSpeech] = useState(false);

  // Room Picker Modal States (Tra cứu trạng thái đơn hàng & dịch vụ cảm ứng không cần mã PIN)
  const [isRoomPickerOpen, setIsRoomPickerOpen] = useState(false);
  const [statusQueryType, setStatusQueryType] = useState('general'); // 'general' | 'service' | 'food'
  const statusQueryTypeRef = useRef('general');
  const isRoomPickerOpenRef = useRef(false);
  const isWaitingRoomForStatusQueryRef = useRef(false);

  const updateStatusQueryType = useCallback((type) => {
    statusQueryTypeRef.current = type || 'general';
    setStatusQueryType(type || 'general');
  }, []);

  useEffect(() => {
    isRoomPickerOpenRef.current = isRoomPickerOpen;
  }, [isRoomPickerOpen]);

  // Đồng bộ ref chống stale closure khi speech onEnd callback cố bật lại mic
  useEffect(() => {
    isPinModalOpenRef.current = isPinModalOpen;
  }, [isPinModalOpen]);

  // Helper dọn dẹp sạch sẽ tất cả timer của luồng chỉ đường & QR
  const clearRouteGuidanceTimers = useCallback(() => {
    if (wayfindingStepTimerRef.current) {
      clearTimeout(wayfindingStepTimerRef.current);
      wayfindingStepTimerRef.current = null;
    }
    if (routeGuidanceTimerRef.current) {
      clearTimeout(routeGuidanceTimerRef.current);
      routeGuidanceTimerRef.current = null;
    }
    if (qrStageTimerRef.current) {
      clearTimeout(qrStageTimerRef.current);
      qrStageTimerRef.current = null;
    }
    if (qrCountdownIntervalRef.current) {
      clearInterval(qrCountdownIntervalRef.current);
      qrCountdownIntervalRef.current = null;
    }
    if (postQrMapCloseTimerRef.current) {
      clearTimeout(postQrMapCloseTimerRef.current);
      postQrMapCloseTimerRef.current = null;
    }
    isManualQrHoldRef.current = false;
    isAutoQrModalOpenRef.current = false;
    setIsAutoQrModalOpen(false);
    setQrCountdown(null);
  }, []);

  useEffect(() => () => clearRouteGuidanceTimers(), [clearRouteGuidanceTimers]);

  // Standby Poster Mode (Tự động chiếu quảng cáo khi rảnh rỗi không tương tác theo cấu hình Admin)
  const [standbySource, setStandbySource] = useState(null);
  const [adIdleSettings, setAdIdleSettings] = useState(null);
  const isStandby = standbySource !== null;
  const applyAdIdleSettings = useCallback((settings) => {
    if (!settings) return;
    setAdIdleSettings((current) =>
      !current || (settings.revision ?? 0) > (current.revision ?? -1) ? settings : current
    );
  }, []);

  useEffect(() => {
    if (!adIdleSettings) return;
    if (adIdleSettings.auto_standby_enabled === false) {
      setStandbySource((source) => (source === 'auto' ? null : source));
    } else {
      lastInteractionTimeRef.current = Date.now();
    }
  }, [adIdleSettings]);
  const CONVERSATION_IDLE_TIMEOUT_MS = 30000; // 30 giây rảnh rỗi tự động kết thúc phiên và hủy session phòng
  const lastInteractionTimeRef = useRef(Date.now());

  // Active Advertisements state (Lưu trữ và đồng bộ với Cloudinary & Admin)
  const [activeAds, setActiveAds] = useState([]);
  const [pushedAd, setPushedAd] = useState(null);
  const reduceMedia = useKioskBandwidth();

  useEffect(() => {
    let isMounted = true;
    const loadActiveAds = () => {
      if (navigator.onLine === false) return;
      fetchAdvertisementSettings().then((settings) => {
        if (isMounted) applyAdIdleSettings(settings);
      });
      fetchActiveAdvertisements()
        .then((data) => {
          if (isMounted && Array.isArray(data)) {
            setActiveAds(data);
          }
        })
        .catch((e) => {
          console.warn('Failed to load active advertisements for robot:', e);
        });
    };
    loadActiveAds();
    const interval = setInterval(loadActiveAds, reduceMedia ? 120000 : 30000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [applyAdIdleSettings, reduceMedia]);

  const handleGuestEmotionDetectedRef = useRef(null);
  const handleGuestDemographicsDetectedRef = useRef(null);
  const handleGuestApproachedRef = useRef(null);
  const handleGuestLeftRef = useRef(null);
  const guestPresentRef = useRef(false);
  const lastNoSpeechStopAtRef = useRef(0);

  const [batteryBranchRun, setBatteryBranchRun] = useState(null);
  const [spokenBatteryRunId, setSpokenBatteryRunId] = useState(null);
  const [finishedBatteryMedia, setFinishedBatteryMedia] = useState(null);
  const batteryStatusTimerRef = useRef(null);
  const batteryNoticeRunId = batteryBranchRun?.triggered ? batteryBranchRun.id : null;
  const customBatteryScreen = Boolean(batteryBranchRun?.custom);
  const batteryPresentation = batteryBranchRun?.presentation;
  const batteryMediaKey = batteryNoticeRunId && batteryPresentation?.version != null
    ? `${batteryNoticeRunId}:${batteryPresentation.version}` : null;
  const batteryScreenActive = Boolean(batteryNoticeRunId
    && (batteryBranchRun.active || (customBatteryScreen
      ? batteryMediaKey && finishedBatteryMedia !== batteryMediaKey
      : spokenBatteryRunId !== batteryNoticeRunId)));
  const batteryScreenRef = useRef(false);
  batteryScreenRef.current = batteryScreenActive;

  useEffect(() => () => clearTimeout(batteryStatusTimerRef.current), []);

  // Lắng nghe lệnh đẩy quảng cáo & đồng bộ nhận diện khách (Biểu cảm, Giới tính, Độ tuổi) từ Admin/Pi 5 qua WebSocket
  useNotificationWebSocket({
    department: 'All',
    onNotificationReceived: (event) => {
      if (event?.type === 'ADVERTISEMENT_SETTINGS_UPDATED') {
        applyAdIdleSettings(event.settings);
        return;
      }
      if (batteryScreenRef.current) return;
      if (event && event.type === 'ADVERTISEMENT_PUSH' && event.advertisement && !isServingGuest && !guestPresent && !isVideoCallOpenRef.current && batteryGuard.canStartGuestSession) {
        setPushedAd(event.advertisement);
        setStandbySource('push');
      }
      if (event?.type === 'GUEST_PERCEPTION_UPDATE' && event.source === 'PI_CAMERA') {
        if (event.is_face_detected === true && !guestPresentRef.current) {
          handleGuestApproachedRef.current?.();
        } else if (event.is_face_detected === false && guestPresentRef.current) {
          handleGuestLeftRef.current?.();
        }
        if (event.emotion) {
          handleGuestEmotionDetectedRef.current?.(event.emotion);
        }
        if (event.is_face_detected === false) {
          handleGuestDemographicsDetectedRef.current?.({ gender: 'unknown', ageGroup: 'unknown' });
        } else if (event.gender || event.age_group) {
          handleGuestDemographicsDetectedRef.current?.({
            gender: event.gender,
            ageGroup: event.age_group,
          });
        }
      }
    },
    // Studio "Gửi tới robot" -> chạy kịch bản trên màn hình này bằng cùng bộ quyết định rẽ nhánh
    onWorkflowDispatch: (event) => {
      if (batteryScreenRef.current) return;
      // Pin yếu: chỉ nhận kịch bản về trạm sạc
      if (!batteryGuard.canStartGuestSession && event?.workflow?.id !== chargeRoutine.id) return;
      // Không cắt ngang cuộc gọi video trực tiếp đang diễn ra bằng workflow thường
      if (isVideoCallOpenRef.current && event?.workflow?.id !== chargeRoutine.id) return;
      if (Array.isArray(event?.workflow?.steps) && event.workflow.steps.length > 0) {
        if (event.workflow.id === 'wf-06-idle-promo') return;
        setStandbySource(null);
        startWorkflow(event.workflow);
      }
    },
    onRobotRunStatus: (payload) => {
      if (payload?.robot_id !== activeRobotId) return;
      parallelRun.handleRunStatus(payload);
      if (!payload.battery_branch) return;

      const id = payload.run_id;
      const triggered = payload.battery_branch_triggered === true;
      const active = payload.status === 'RUNNING' && payload.phase !== 'DONE';
      const custom = payload.battery_custom === true;
      const presentation = payload.battery_presentation;
      setBatteryBranchRun((current) => current?.id === id
        && current.active === active && current.triggered === triggered
        && current.custom === custom && current.presentation?.version === presentation?.version
        ? current : { id, active, triggered, custom, presentation });
      clearTimeout(batteryStatusTimerRef.current);
      if (active) {
        batteryStatusTimerRef.current = setTimeout(() => {
          setBatteryBranchRun((current) => current?.id === id ? { ...current, active: false } : current);
        }, RUN_STALE_MS);
      }
    },
  });

  // Session Memory & Room Number States
  const [sessionId, setSessionId] = useState(() => 'session_robot_' + Math.random().toString(36).substring(2, 9));
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const logLocalTurns = useCallback((turns, targetSessionId = null) => {
    const sid = targetSessionId || sessionIdRef.current;
    if (!sid || !Array.isArray(turns) || turns.length === 0) return;
    const defaultLang = languageRef.current === 'English' ? 'en-US' : 'vi-VN';
    const normalized = turns
      .map((item) => ({
        role: item?.role === 'user' ? 'user' : 'assistant',
        content: String(item?.content || '').trim(),
        language: item?.language || defaultLang,
        intent_action: item?.intent_action || null,
      }))
      .filter((item) => item.content.length > 0);
    if (normalized.length > 0) {
      recordSessionTurns(sid, normalized).catch(() => { });
    }
  }, []);
  const roomServiceSessionRef = useRef(null);
  const markRoomServiceCompleted = useCallback((room) => {
    if (isValidHotelRoom(room)) roomServiceSessionRef.current = sessionId;
  }, [sessionId]);
  const [activeRoomNumber, setActiveRoomNumber] = useState(null);
  const [authenticatedRoom, setAuthenticatedRoom] = useState(null);

  // Robot Kiosk Protected Logout States
  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [logoutPassword, setLogoutPassword] = useState('');
  const [logoutError, setLogoutError] = useState('');
  const [isPhoneLayout, setIsPhoneLayout] = useState(() => (
    window.matchMedia('(max-width: 767px), (max-height: 600px) and (max-width: 1024px)').matches
  ));

  // Video Call WebRTC & Cloudinary Recording States
  const [isVideoCallOpen, setIsVideoCallOpen] = useState(false);
  const isVideoCallOpenRef = useRef(false);
  const [videoCallSessionId, setVideoCallSessionId] = useState(null);
  const [videoCallTicketCode, setVideoCallTicketCode] = useState(null);

  useEffect(() => {
    isVideoCallOpenRef.current = isVideoCallOpen;
  }, [isVideoCallOpen]);

  // Quick Feedback Survey State
  const [isFeedbackModalOpen, setIsFeedbackModalOpen] = useState(false);
  const isFeedbackModalOpenRef = useRef(false);
  const isFeedbackPendingRef = useRef(false);
  const explicitFeedbackWorkflowRef = useRef(false);
  const explicitFeedbackTimerRef = useRef(null);
  const isWorkflowGuestTalkingRef = useRef(false);
  const finishWorkflowTalkRef = useRef(null);
  const taxiCompletedRef = useRef(false);

  useEffect(() => {
    isFeedbackModalOpenRef.current = isFeedbackModalOpen;
  }, [isFeedbackModalOpen]);

  // 5-Star Hotel Facilities Directory Modal State
  const [isFacilitiesModalOpen, setIsFacilitiesModalOpen] = useState(false);

  // Dynamic Robot Eye Expression State (look_up, look_left, look_right, look_around)
  const [activeEyeExpression, setActiveEyeExpression] = useState(null);
  const eyeExpressionTimeoutRef = useRef(null);

  const triggerEyeExpression = useCallback((expr, duration = 6000) => {
    if (!expr || expr === 'none') return;
    if (eyeExpressionTimeoutRef.current) {
      clearTimeout(eyeExpressionTimeoutRef.current);
    }
    setActiveEyeExpression(expr);
    eyeExpressionTimeoutRef.current = setTimeout(() => {
      setActiveEyeExpression(null);
    }, duration);
  }, []);

  const [guestPresent, setGuestPresent] = useState(false);
  guestPresentRef.current = guestPresent;
  const pausedPromo = useRef(null);

  // Available Workflows State (for AUTO_DETECT and manual triggers)
  const [availableWorkflows, setAvailableWorkflows] = useState([]);
  const [showWorkflowMenu, setShowWorkflowMenu] = useState(false);

  // Hooks
  const {
    speak: speakMessage,
    prepareSpeech,
    speechTiming,
    prime,
    cancel: cancelSpeech,
    isSpeaking,
    isSpeechPending = false,
    isSpeechActive = false,
    isSpeechBusyRef = null,
    speechRate,
    viVoice,
    enVoice,
    voiceReady,
  } = useSpeechSynthesis({ syncVoiceSettings: true });
  // Some workflow actions provide their text before the audio request is ready.
  const aiResponseText = isSpeechPending ? '' : responseText;
  const stopListeningRef = useRef(null);
  const isSpeakingRef = useRef(false);
  const isSpeechActiveRef = useRef(false);
  isSpeakingRef.current = isSpeaking;
  isSpeechActiveRef.current = Boolean(isSpeaking || isSpeechPending || isSpeechActive || isSpeechBusyRef?.current);
  const speak = (...args) => {
    if (batteryScreenRef.current) return Promise.resolve();
    if (isMobileLoudspeakerDevice()) {
      stopListeningRef.current?.({ releaseMicrophone: true });
    }
    const promise = speakMessage(...args);
    isSpeechActiveRef.current = Boolean(isSpeechBusyRef?.current);
    return promise;
  };
  const [workflowSound, setWorkflowSound] = useState(null);
  const speakWorkflow = (text, lang, onEnd, onStart, preloaded, rate) =>
    speak(text, lang, onEnd, onStart, preloaded, rate, { onPlaybackBlocked: setWorkflowSound });
  const stopSpeaking = useCallback(() => {
    if (!batteryScreenRef.current) {
      isSpeechActiveRef.current = false;
      cancelSpeech();
    }
  }, [cancelSpeech]);
  useEffect(() => {
    isSpeakingRef.current = isSpeaking;
    isSpeechActiveRef.current = Boolean(isSpeaking || isSpeechPending || isSpeechActive || isSpeechBusyRef?.current);
  }, [isSpeaking, isSpeechPending, isSpeechActive, isSpeechBusyRef]);

  const {
    isListening = false,
    transcript = '',
    isTranscribing = false,
    finishVoiceCapture,
    error: speechError = null,
    startListening: listenForGuest,
    stopListening,
    resetTranscript,
    hasSupport,
    volumeLevel = 0,
  } = useSpeechRecognition({
    isSpeaking: Boolean(isSpeaking || isSpeechPending || isSpeechActive),
  }) || {};
  stopListeningRef.current = stopListening;
  const useLiveGuestTranscript = isPhoneLayout || isMobileLoudspeakerDevice();
  const startListening = useCallback((preferredLanguage, callbacks) => {
    if (batteryScreenRef.current) return;
    const talk = workflowTalkRef.current;
    if (!talk || workflowFarewellRef.current) return listenForGuest?.(preferredLanguage, callbacks);
    return listenForGuest?.(preferredLanguage, {
      ...callbacks,
      onFinal: (text, detectedLanguage) => {
        if (workflowTalkRef.current !== talk || workflowFarewellRef.current) return;
        if (detectedLanguage === 'en' || detectedLanguage === 'vi') {
          const guestLanguage = detectedLanguage === 'en' ? 'English' : 'Tiếng Việt';
          languageRef.current = guestLanguage;
          setLanguage(guestLanguage);
        }
        callbacks?.onFinal?.(text);
      },
    }, { autoDetectLanguage: !useLiveGuestTranscript });
  }, [listenForGuest, useLiveGuestTranscript]);

  const isListeningRef = useRef(false);
  useEffect(() => {
    isListeningRef.current = Boolean(isListening);
  }, [isListening]);

  const toggleLanguage = useCallback((targetLang) => {
    if (typeof targetLang === 'string' && (targetLang === 'English' || targetLang === 'Tiếng Việt')) {
      languageRef.current = targetLang;
      setLanguage(targetLang);
      return;
    }
    const nextLang = languageRef.current === 'English' ? 'Tiếng Việt' : 'English';
    languageRef.current = nextLang;
    setLanguage(nextLang);
  }, []);

  // Tự động khởi động lại SpeechRecognition với ngôn ngữ mới khi language thay đổi
  useEffect(() => {
    if ((!workflowTalkRef.current || useLiveGuestTranscript) && isListening && currentState === 'RT-03') {
      startListening(language, {
        onFinal: (finalText) => {
          if (finalText && finalText.trim().length > 0) {
            setStandbySource(null);
            lastInteractionTimeRef.current = Date.now();
            handleStopTalkAndProcess(finalText.trim());
          }
        },
      });
    }
  }, [language]);

  const [guestEmotion, setGuestEmotion] = useState('neutral');
  const guestEmotionRef = useRef('neutral');
  const [guestAgeGroup, setGuestAgeGroup] = useState('young_adult');
  const [guestGender, setGuestGender] = useState('unknown');
  const [activeFacilityAd, setActiveFacilityAd] = useState(null);
  const lastUnhappyAlertTimeRef = useRef(0);
  const [isUnhappyAssistanceOpen, setIsUnhappyAssistanceOpen] = useState(false);
  const unhappyTimerRef = useRef(null);

  const hasActiveServiceInteraction = useCallback(() => Boolean(
    taxiFlowStageRef.current || isTaxiModalOpenRef.current || isPinModalOpenRef.current
    || isRoomPickerOpenRef.current || activeMenuTypeRef.current || isProcessingRef.current
  ), []);

  const clearEmotionAssistance = useCallback(() => {
    clearTimeout(unhappyTimerRef.current);
    unhappyTimerRef.current = null;
    setIsUnhappyAssistanceOpen(false);
  }, []);

  useEffect(() => {
    if (hasActiveServiceInteraction()) clearEmotionAssistance();
  }, [taxiFlowStage, isTaxiModalOpen, isPinModalOpen, isRoomPickerOpen, activeMenuType, isProcessing, hasActiveServiceInteraction, clearEmotionAssistance]);

  const handleConfirmCallConcierge = useCallback(async () => {
    if (hasActiveServiceInteraction()) {
      clearEmotionAssistance();
      return;
    }
    if (unhappyTimerRef.current) {
      clearTimeout(unhappyTimerRef.current);
      unhappyTimerRef.current = null;
    }
    setIsUnhappyAssistanceOpen(false);
    try {
      const promptText =
        language === 'English'
          ? 'Connecting to our support staff now. Please wait a moment.'
          : 'Dạ vâng, đang kết nối tới nhân viên hỗ trợ. Quý khách vui lòng đợi trong giây lát ạ.';
      speak(promptText);
    } catch { }

    // Gọi thẳng Concierge kết nối video trực tiếp, không gửi thông báo
    try {
      const roomLoc = activeRoomNumber ? `Phòng ${activeRoomNumber}` : 'Sảnh Robot';
      const req = await createConciergeRequest({
        title: 'Khách yêu cầu hỗ trợ trực tiếp từ Robot',
        room_number: activeRoomNumber || 'Main Lobby Robot',
        guest_name: activeRoomNumber ? `Guest (Room ${activeRoomNumber})` : 'Khách tại Sảnh',
        description: `Kết nối Live Call trực tiếp từ Robot tại ${roomLoc}.`,
        robot_id: activeRobotId,
        notify: false,
      });
      const canonicalCode = req.ticket_code || req.id || `SUP-${Date.now()}`;
      setVideoCallSessionId(canonicalCode);
      setVideoCallTicketCode(req.ticket_code || canonicalCode);
      setIsVideoCallOpen(true);
    } catch (err) {
      console.warn('Call concierge fallback:', err);
      const fallbackCode = `CCG-${Date.now()}`;
      setVideoCallSessionId(fallbackCode);
      setVideoCallTicketCode(fallbackCode);
      setIsVideoCallOpen(true);
    }
  }, [activeRoomNumber, language, speak, hasActiveServiceInteraction, clearEmotionAssistance]);

  const handleDismissUnhappyAssistance = useCallback(() => {
    if (unhappyTimerRef.current) {
      clearTimeout(unhappyTimerRef.current);
      unhappyTimerRef.current = null;
    }
    setIsUnhappyAssistanceOpen(false);
    try {
      const promptText =
        language === 'English'
          ? 'Thank you. Please feel free to touch the screen anytime if you need help.'
          : 'Dạ vâng, nếu cần thêm bất cứ trợ giúp nào, quý khách cứ chạm vào màn hình nhé.';
      speak(promptText);
    } catch { }
  }, [language, speak]);

  const handleGuestEmotionDetected = useCallback(
    (emotion) => {
      setGuestEmotion(emotion);
      guestEmotionRef.current = emotion;

      if (hasActiveServiceInteraction()) {
        clearEmotionAssistance();
        return;
      }

      if (emotion === 'unhappy') {
        // Dang co timer dem nguoc hoac video call dang mo hoac popup da mo -> Bo qua
        if (unhappyTimerRef.current || isVideoCallOpenRef.current || isUnhappyAssistanceOpen) {
          return;
        }

        const now = Date.now();
        // Cooldown 15s giua cac lan hoi de tranh lam phien khach
        if (now - lastUnhappyAlertTimeRef.current <= 15000) {
          return;
        }

        // Bat dau dem nhan mat duy tri 2 giay (2000ms)
        unhappyTimerRef.current = setTimeout(() => {
          unhappyTimerRef.current = null;

          // Bat buoc kiem tra lai: CHI KHI KHIEU NAI/NHAN MAT VAN DANG LA UNHAPPY
          if (guestEmotionRef.current !== 'unhappy' || hasActiveServiceInteraction()) {
            return;
          }

          // Kiểm tra lại trạng thái sau 2 giây: không gọi video, không đang nói hoặc chờ phát âm thanh
          if (!isVideoCallOpenRef.current && !isSpeakingRef.current && !isSpeechActiveRef.current) {
            lastUnhappyAlertTimeRef.current = Date.now();
            setIsUnhappyAssistanceOpen(true);
            const prompt =
              language === 'English'
                ? 'I noticed you might need assistance. Would you like me to call our support staff right away?'
                : 'Dạ, tôi thấy quý khách dường như đang gặp bất tiện. Quý khách có cần tôi gọi nhân viên hỗ trợ trực tiếp không ạ?';
            try {
              speak(prompt);
            } catch { }
          }
        }, 2000);
      } else {
        // Khi bieu cam chuyen ve neutral hoac happy -> HUY NGAY timer hoi tro giup
        if (unhappyTimerRef.current) {
          clearTimeout(unhappyTimerRef.current);
          unhappyTimerRef.current = null;
        }
      }
    },
    [language, speak, isUnhappyAssistanceOpen, hasActiveServiceInteraction, clearEmotionAssistance]
  );
  handleGuestEmotionDetectedRef.current = handleGuestEmotionDetected;

  const handleGuestDemographicsDetected = useCallback(({ gender, ageGroup }) => {
    if (gender) {
      setGuestGender((prev) => (prev !== gender ? gender : prev));
    }
    if (ageGroup) {
      setGuestAgeGroup((prev) => (prev !== ageGroup ? ageGroup : prev));
    }
  }, []);
  handleGuestDemographicsDetectedRef.current = handleGuestDemographicsDetected;

  // Load saved workflows for the kiosk launcher, charging routine, and scheduled screen workflows.
  // Refresh periodically so schedules updated in Admin Portal take effect without reloading the kiosk.
  useEffect(() => {
    let active = true;
    const loadWorkflows = () => {
      fetchWorkflows()
        .then((data) => {
          if (active && Array.isArray(data)) setAvailableWorkflows(data);
        })
        .catch((err) => console.warn('Could not load workflows:', err));
    };
    loadWorkflows();
    const timer = setInterval(loadWorkflows, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!voiceReady) return;
    // Keep these clips in the browser, ready even when the backend is busy synthesizing a reply.
    const controller = new AbortController();
    for (const [lang, phrase] of Object.entries(WAIT_CUES)) {
      prepareSpeech(phrase, lang, controller.signal).catch(error => {
        if (!controller.signal.aborted) console.warn('Could not preload the wait cue', error);
      });
    }
    return () => controller.abort();
  }, [voiceReady, prepareSpeech, speechRate, viVoice, enVoice]);

  const escort = useRobotEscort(isRobot, sessionId, async (message, en, activity) => {
    if (activity) recordConversationActivity(activity);
    setAiResponseText(message);
    let played = false;
    await speak(message, en ? 'en-US' : 'vi-VN', (error) => { played = !error; });
    return played;
  }, (en) => {
    setTimeout(() => handleStartTalkRef.current?.({ silent: true, language: en ? 'en-US' : 'vi-VN', keepReplyText: true }), 120);
  }, escortCacheKey(currentUser?.id, activeRobotId));
  const escortInProgress = Boolean(escort.active);
  const escortMoving = escortInProgress && !escort.atDestination;
  const escortMovingRef = useRef(false);
  escortMovingRef.current = escortMoving;

  // Workflow Native Runner Hook (tích hợp Micro & Loa máy tính)
  const {
    stepRun, guestRequest, setGuestRequest, systemRequestState,
    feedbackState, submitWorkflowStepFeedback, skipFeedback, narrateRecommendations,
    activeWorkflow,
    isWorkflowRunning,
    currentStepIndex,
    activeStep,
    totalSteps,
    silenceRemaining,
    choiceRemaining,
    startWorkflow,
    stopWorkflow,
    nextStep,
    chooseOption,
    cancelChoice,
  } = useWorkflowRunner({
    speak: speakWorkflow,
    preferredLanguage: language,
    stopSpeaking,
    startListening,
    stopListening,
    transcript,
    resetTranscript,
    isListening,
    sessionId,
    roomNumber: authenticatedRoom || activeRoomNumber || null,
    onWorkflowEnd: (workflowId, steps, index, outcome, meta) => {
      parallelRun.recordGuestReturn(workflowId, steps, index, outcome);
      if (!laneOfWorkflow(workflowId) && meta?.hadFeedback) {
        endGuestSession({ releaseMicrophone: true });
      }
    },
    canRunFeedback: (step, workflow) => canDisplayWorkflowFeedback(step, workflow, workflowTalkRef.current),
    isExternalTalkStep: (workflow, step) => isGuestTalkStep(workflow, step) ||
      (!laneOfWorkflow(workflow?.id) && (isAdGuestGreetingStep(workflow, step) || step?.type === 'COMMUNICATE')),
    isWaitingForGuest: (workflow, step) => !laneOfWorkflow(workflow?.id) && isGuestWaitingAd(step, workflow.steps),
    waitForSpeechEnd: (workflow, step) => {
      const talk = workflowTalkRef.current;
      return laneOfWorkflow(workflow?.id) === 'guest' ||
        (talk?.workflowId === workflow?.id && talk?.wrapUpSteps?.includes(step.step_id));
    },
    shouldAnnounceFeedbackPrompt: (step, workflow) => {
      const talk = workflowTalkRef.current;
      return !(talk?.workflowId === workflow?.id && talk.wrapUpSteps?.includes(step.step_id));
    },
    beforeFeedbackAdvance: (step, next, advance, workflowId) => {
      const talk = workflowTalkRef.current;
      const wrapUpSteps = talk?.workflowId === workflowId ? talk?.wrapUpSteps : null;
      if (!wrapUpSteps?.includes(step.step_id) || wrapUpSteps.includes(next?.step_id)) return false;
      speakWorkflowGoodbye(advance);
      return true;
    },
  });
  const showWorkflowFeedback = canDisplayWorkflowFeedback(activeStep, activeWorkflow, workflowTalkRef.current);
  const showWorkflowStep = !isFeedbackWorkflowStep(activeStep) || showWorkflowFeedback;
  const isKioskWorkflow = !laneOfWorkflow(activeWorkflow?.id);
  const waitingForAdGuest = isKioskWorkflow && isGuestWaitingAd(activeStep, activeWorkflow?.steps);
  const isAdGuestGreeting = isKioskWorkflow && isAdGuestGreetingStep(activeWorkflow, activeStep);
  const isAdGuestRecommendation = isKioskWorkflow && isAdGuestRecommendationStep(activeWorkflow, activeStep);
  const isAdGuestTalking = isKioskWorkflow && isAdGuestTalkStep(activeWorkflow, activeStep);
  const [greetingNeedsSound, setGreetingNeedsSound] = useState(false);
  const [greetingAttempt, setGreetingAttempt] = useState(0);

  // Pin yếu: cùng quy tắc với Studio (utils/batteryPolicy). Pin ước tính từ Pi 5 đại diện cho cả pin động cơ.
  const batteryPercent = useRobotBattery();
  const requestPhase = guestRequestPhase(activeWorkflow?.id, activeStep);
  const isKioskWorkflowTalking = isKioskWorkflow && activeStep?.type === 'COMMUNICATE' && !requestPhase;
  const [conversationTurn, setConversationTurn] = useState(null);
  const recordConversationActivity = useCallback((activity) => {
    if (activeStep?.type === 'COMMUNICATE') {
      setConversationTurn((current) => current?.stepRun > stepRun ? current : { stepRun, activity });
    }
  }, [activeStep?.type, stepRun]);
  const chargeRoutine = useMemo(() => findChargeRoutine(availableWorkflows), [availableWorkflows]);
  const isChargeRoutineRunning = isWorkflowRunning && activeWorkflow?.id === chargeRoutine.id;
  const isIdlePromo = false;
  // Quảng cáo của làn màn hình không phải là đang phục vụ khách
  const isScreenLaneRunning = isWorkflowRunning && laneOfWorkflow(activeWorkflow?.id) === 'screen';
  const isServingGuest = (isWorkflowRunning && !isChargeRoutineRunning && !isScreenLaneRunning && !waitingForAdGuest) || currentState !== 'RT-01' || isVideoCallOpen;
  const batteryGuard = useLowBatteryGuard({
    percent: batteryPercent,
    routine: chargeRoutine,
    isRoutineRunning: isChargeRoutineRunning,
    isServingGuest,
    startRoutine: (routine) => {
      if (batteryBranchRun?.active || batteryScreenRef.current) return;
      pausedPromo.current = null;
      setStandbySource(null);
      startWorkflow(routine);
    },
    interruptGuest: () => {
      if (batteryBranchRun?.active || batteryScreenRef.current) return;
      stopWorkflow();
      stopSpeaking();
      stopListening();
      setAiResponseText('');
      setCurrentState('RT-01');
    },
    onChargeNeeded: (percent) => {
      const shownPercent = Number.isFinite(Number(percent)) ? `${Math.round(Number(percent))}%` : 'không rõ';
      createMaintenanceRequest({
        title: 'Robot cần cắm sạc',
        category: 'robot_battery',
        location: 'Trạm Sạc Robot Sảnh',
        description: `Pin ước tính còn ${shownPercent}. Robot đang chờ ở trạm sạc. Nhờ nhân viên cắm sạc cả pin động cơ và pin Pi 5, sạc xong thì cập nhật lại % pin trong Robot Control.`,
        source: 'Robot Concierge',
      }).catch(() => { });
    },
  });
  const batteryStatusText = describeBatteryStatus({
    mode: batteryGuard.mode,
    percent: batteryPercent,
    isRoutineRunning: isChargeRoutineRunning,
    isWaitingForCharge: batteryGuard.isWaitingForCharge,
    english: language === 'English',
  });

  // Kết thúc phiên khách: đóng modal, lưu hội thoại, về trạng thái nghỉ RT-01
  const endGuestSession = ({ releaseMicrophone = false } = {}) => {
    lobbyGuidanceRef.current = null;
    escort.discardPending();
    stopSpeaking();
    stopListening({ releaseMicrophone });
    resetTranscript();
    setAiResponseText('');
    setActiveRoomNumber(null);
    setAuthenticatedRoom(null);
    clearRouteGuidanceTimers();
    setIsFoodMenuOpen(false);
    setIsRoomServiceMenuOpen(false);
    setIsTaxiModalOpen(false);
    setTaxiFlowStage(null);
    setIsFacilitiesModalOpen(false);
    if (explicitFeedbackTimerRef.current) {
      clearTimeout(explicitFeedbackTimerRef.current);
      explicitFeedbackTimerRef.current = null;
    }
    isFeedbackPendingRef.current = false;
    explicitFeedbackWorkflowRef.current = false;
    isFeedbackModalOpenRef.current = false;
    setIsFeedbackModalOpen(false);
    setIsAutoQrModalOpen(false);
    setIsPinModalOpen(false);
    isPinModalOpenRef.current = false;
    setShowQuickMenu(false);
    setShowLangMenu(false);
    flushSession(sessionId).catch(() => { });
    setSessionId('session_robot_' + Math.random().toString(36).substring(2, 9));
    setCurrentState('RT-01');
    lastInteractionTimeRef.current = Date.now();
  };

  const speakWorkflowGoodbye = (onEnd) => {
    const isEn = languageRef.current === 'English';
    speak(isEn ? 'Thank you. Have a great day!' : 'Dạ em cảm ơn quý khách. Chúc quý khách một ngày tốt lành!',
      isEn ? 'en-US' : 'vi-VN', onEnd);
  };
  const closeWorkflowTalk = ({ force = false, releaseMicrophone = false, keepSession = false } = {}) => {
    if (!force && !workflowTalkRef.current) return;
    lobbyGuidanceRef.current = null;
    escort.discardPending();
    workflowTalkRef.current = null;
    workflowFarewellRef.current = false;
    if (explicitFeedbackTimerRef.current) {
      clearTimeout(explicitFeedbackTimerRef.current);
      explicitFeedbackTimerRef.current = null;
    }
    isFeedbackPendingRef.current = false;
    explicitFeedbackWorkflowRef.current = false;
    activeChatRequestIdRef.current += 1;
    if (chatAbortControllerRef.current) {
      try { chatAbortControllerRef.current.abort(); } catch (e) { }
      chatAbortControllerRef.current = null;
    }
    if (fillerTimerRef.current) clearTimeout(fillerTimerRef.current);
    if (processingSafetyTimerRef.current) clearTimeout(processingSafetyTimerRef.current);
    isProcessingRef.current = false;
    setIsProcessing(false);
    setActiveFacilityAd(null);

    if (keepSession || isVideoCallOpenRef.current) {
      stopListening({ releaseMicrophone });
      resetTranscript();
      return;
    }
    setIsMaintenanceMenuOpen(false);
    setIsBellmanMenuOpen(false);
    endGuestSession({ releaseMicrophone });
  };
  const beginWorkflowTalk = async (step) => {
    const params = step.params || {};
    let voiceLanguage = workflowSpeechLanguage(null, languageRef.current);
    const sourceLanguage = workflowSpeechLanguage(null, params.language);
    const customPrompt = params.initial_prompt || params.speech_text || params.text;
    let prompt = workflowStepSpeech(step, voiceLanguage);
    const talk = { isAdGuestTalking, opening: true, awaitingFollowUp: false };
    workflowFarewellRef.current = false;
    workflowTalkRef.current = talk;
    const openMic = () => {
      if (workflowTalkRef.current !== talk || !talk.opening || workflowFarewellRef.current) return;
      talk.opening = false;
      lastInteractionTimeRef.current = Date.now();
      handleStartTalkRef.current?.({ silent: true, keepIdleTimer: true });
    };
    lastInteractionTimeRef.current = Date.now();
    setStandbySource(null);
    setCurrentState('RT-02');
    if (customPrompt?.trim() && voiceLanguage !== sourceLanguage) {
      const translated = await quickTranslateText({
        text: customPrompt,
        sourceLang: sourceLanguage,
        targetLang: voiceLanguage,
        withAudio: false,
        signal: AbortSignal.timeout(3000),
      });
      if (workflowTalkRef.current !== talk || workflowFarewellRef.current) return;
      const selectedLanguage = workflowSpeechLanguage(null, languageRef.current);
      prompt = selectedLanguage === voiceLanguage && translated.needs_translation
        ? translated.translated_text
        : workflowStepSpeech({ type: step.type }, selectedLanguage);
      voiceLanguage = selectedLanguage;
    }
    if (prompt && prompt.trim()) {
      if (workflowTalkRef.current !== talk || !talk.opening || workflowFarewellRef.current) return;
      setAiResponseText(prompt);
      try {
        await speakWorkflow(prompt, voiceLanguage, null, null, null, workflowSpeechRate(params));
      } catch (error) {
        console.warn('Could not play the workflow conversation prompt.', error);
      }
      // A cancelled speech request can settle without calling its completion callback.
      setTimeout(openMic, 120);
    } else {
      openMic();
    }
  };
  const finishWorkflowTalk = (intent) => {
    const talk = workflowTalkRef.current;
    if (!talk || workflowFarewellRef.current) return;
    escort.discardPending();
    const completedRoomService = roomServiceSessionRef.current === sessionId;
    roomServiceSessionRef.current = null;
    const { outcome, speech, wrapUpSteps } = guestTalkExit(activeWorkflow.steps, currentStepIndex, intent, completedRoomService);
    workflowFarewellRef.current = true;
    talk.wrapUpSteps = wrapUpSteps;
    talk.workflowId = activeWorkflow.id;
    talk.approvedFeedbackStepId = speech === 'invite' ? wrapUpSteps[0] : null;
    clearRouteGuidanceTimers();
    setIsAutoQrModalOpen(false);
    setQrCountdown(null);
    setNavigationDestinationKey(null);
    resetTranscript();
    stopListening();
    setActiveFacilityAd(null);
    setAiResponseText('');
    setCurrentState('RT-02');

    let advanced = false;
    let advanceTimer = null;
    const advance = () => {
      if (advanced) return;
      advanced = true;
      if (advanceTimer) clearTimeout(advanceTimer);
      if (workflowTalkRef.current === talk) nextStep(outcome);
    };
    if (speech === 'invite') {
      const isEn = languageRef.current === 'English';
      advanceTimer = setTimeout(advance, 10000);
      speak(isEn ? 'Please rate your experience if you have a moment.' : 'Quý khách có thể chấm điểm cho em nếu có thời gian ạ.',
        isEn ? 'en-US' : 'vi-VN', advance);
    } else if (speech === 'goodbye' && !reachesWiredEnd(activeWorkflow.steps, currentStepIndex, outcome)) {
      advanceTimer = setTimeout(advance, 10000);
      speakWorkflowGoodbye(advance);
    } else {
      advance();
    }
  };
  finishWorkflowTalkRef.current = finishWorkflowTalk;
  const parallelRun = useParallelWorkflowRun({
    activeWorkflow, activeStep, isWorkflowRunning, currentStepIndex, stepRun,
    startWorkflow, stopWorkflow,
    canStart: batteryGuard.canStartGuestSession && !batteryScreenActive,
    busy: Boolean(
      escortInProgress ||
      isSpeaking ||
      isSpeechPending ||
      workflowFarewellRef.current ||
      isSpeechActive ||
      isProcessing ||
      isTranscribing ||
      isVideoCallOpen ||
      isFeedbackModalOpen ||
      isFeedbackPendingRef.current ||
      hasActiveServiceInteraction() ||
      activeMenuType ||
      isPinModalOpen ||
      isTaxiModalOpen ||
      taxiFlowStage ||
      isFacilitiesModalOpen ||
      isRoomPickerOpen ||
      isUnhappyAssistanceOpen ||
      isAutoQrModalOpen ||
      currentState === 'RT-05' ||
      (transcript && transcript.trim())
    ),
    activeAds,
    lastInteractionRef: lastInteractionTimeRef,
    onEnterPatrol: () => {
      if (waitingForAdGuest || isAdGuestGreeting || isAdGuestRecommendation || isAdGuestTalking) stopWorkflow();
      setGuestPresent(false);
      setStandbySource(null);
      closeWorkflowTalk({ force: true, releaseMicrophone: isAdGuestTalking });
    },
    onBeginTalk: beginWorkflowTalk,
    onEndTalk: () => closeWorkflowTalk(),
    onIdleTalk: () => finishWorkflowTalk('idle'),
  });
  // Bộ lập lịch tự chạy workflow chế độ Màn hình (execution_mode === 'SCREEN', trigger_type === 'SCHEDULE')
  const firedScreenScheduleSlotsRef = useRef(new Set());
  const screenSchedulerStateRef = useRef(null);
  screenSchedulerStateRef.current = {
    availableWorkflows,
    startWorkflow,
    endAt: activeWorkflow?.scheduleEndAt,
    stopScheduledWorkflow: () => {
      stopWorkflow('END_SCHEDULE');
      closeWorkflowTalk({ force: true, releaseMicrophone: true });
    },
    canStart: batteryGuard.canStartGuestSession && !batteryScreenActive,
    busy: Boolean(
      isWorkflowRunning ||
      parallelRun.active ||
      requestPhase ||
      escortInProgress ||
      isSpeaking ||
      isSpeakingRef.current ||
      isSpeechPending ||
      isSpeechActive ||
      isSpeechActiveRef.current ||
      isProcessing ||
      isProcessingRef.current ||
      workflowFarewellRef.current ||
      isVideoCallOpen ||
      isVideoCallOpenRef.current ||
      isFeedbackModalOpen ||
      isFeedbackModalOpenRef.current ||
      isFeedbackPendingRef.current ||
      activeMenuType ||
      activeMenuTypeRef.current ||
      isPinModalOpen ||
      isPinModalOpenRef.current ||
      isTaxiModalOpen ||
      isTaxiModalOpenRef.current ||
      taxiFlowStage ||
      taxiFlowStageRef.current ||
      isFacilitiesModalOpen ||
      isRoomPickerOpen ||
      isRoomPickerOpenRef.current ||
      (transcript && transcript.trim())
    ),
  };

  useEffect(() => {
    const checkDueScreenWorkflow = () => {
      const state = screenSchedulerStateRef.current;
      if (state?.endAt != null && Date.now() >= state.endAt) {
        state.stopScheduledWorkflow();
        return;
      }
      if (!state || !state.canStart || state.busy) return;
      const due = findDueScreenWorkflow(state.availableWorkflows, new Date(), firedScreenScheduleSlotsRef.current);
      if (!due) return;
      firedScreenScheduleSlotsRef.current.add(due.slot);
      if (firedScreenScheduleSlotsRef.current.size > 200) {
        const oldest = firedScreenScheduleSlotsRef.current.values().next().value;
        if (oldest) firedScreenScheduleSlotsRef.current.delete(oldest);
      }
      setStandbySource(null);
      lastInteractionTimeRef.current = Date.now();
      state.startWorkflow({ ...due.workflow, scheduleEndAt: due.endAt, screenScheduleSlot: due.slot });
    };
    checkDueScreenWorkflow();
    const timer = setInterval(checkDueScreenWorkflow, 1000);
    return () => clearInterval(timer);
  }, []);

  const patrolRunId = parallelRun.isTalking ? parallelRun.runId : undefined;
  const communicateStepId = patrolRunId ? activeStep?.step_id : undefined;
  const escortContext = escort.context(patrolRunId, communicateStepId);
  const hasOtherGuestOverlay = hasActiveGuestInteractionOverlay({
    isVideoCallOpen: isVideoCallOpen || isVideoCallOpenRef.current,
    isPinModalOpen: isPinModalOpen || isPinModalOpenRef.current,
    isTaxiModalOpen: isTaxiModalOpen || isTaxiModalOpenRef.current,
    taxiFlowStage: taxiFlowStage || taxiFlowStageRef.current,
    activeMenuType: activeMenuType || activeMenuTypeRef.current,
    isFacilitiesModalOpen,
    isRoomPickerOpen: isRoomPickerOpen || isRoomPickerOpenRef.current,
    isFeedbackModalOpen: isFeedbackModalOpen || isFeedbackModalOpenRef.current,
    isFeedbackPending: isFeedbackPendingRef.current,
    isUnhappyAssistanceOpen,
  });
  const hasGuestOverlayOpen = hasOtherGuestOverlay || escortInProgress || escortContext.stage === 'confirm';
  const showParallelAds = parallelRun.showAds && !hasGuestOverlayOpen && currentState !== 'RT-05' && !isAutoQrModalOpen;
  const showGuestWaitAds = waitingForAdGuest && !parallelRun.active && !hasGuestOverlayOpen && currentState !== 'RT-05' && !isAutoQrModalOpen;
  const showGuestAdPlaylist = showGuestWaitAds && usesAdPlaylist(activeStep);

  useEffect(() => {
    if (!hasGuestOverlayOpen) return;
    lastInteractionTimeRef.current = Date.now();
    if (isStandby) setStandbySource(null);
  }, [hasGuestOverlayOpen, isStandby]);
  const parallelPiGuestId = parallelRun.hasGuestLane ? parallelRun.runId : null;
  const standalonePiGuestId = isWorkflowRunning && !parallelRun.active
    && activeWorkflow?.steps?.some((step, _, steps) => isGuestWaitingAd(step, steps)
      || usesAiRecommendations(step)) ? activeWorkflow.id : null;
  const piGuestWorkflowId = parallelPiGuestId || standalonePiGuestId;
  const cameraOptions = { analyzeProfile: !parallelPiGuestId || parallelRun.phase === 'GUEST_HOLD' };
  const piGuest = usePiGuestFace(piGuestWorkflowId, cameraOptions);
  const phoneCameraRef = useRef(null);
  const usePhoneBackup = Boolean(piGuestWorkflowId && piGuest.status === 'camera_unavailable'
    && (!parallelPiGuestId || isRobot));
  const phoneGuest = usePhoneGuestFace(usePhoneBackup ? piGuestWorkflowId : null, phoneCameraRef, cameraOptions);
  const cameraGuest = usePhoneBackup ? phoneGuest : piGuest;
  const { updateGuestCamera } = parallelRun;
  useEffect(() => {
    updateGuestCamera(parallelPiGuestId, cameraGuest, usePhoneBackup ? 'PHONE_CAMERA' : 'PI_CAMERA');
  }, [parallelPiGuestId, cameraGuest, usePhoneBackup, updateGuestCamera]);
  const isRecommendationStep = activeStep?.type === 'RECOMMEND';
  const needsRecommendations = usesAiRecommendations(activeStep);
  const guestProfile = piGuestWorkflowId ? cameraGuest.profile
    : guestPresent ? { ageGroup: guestAgeGroup, gender: guestGender } : null;
  const detectedAge = guestProfile?.ageGroup;
  const detectedGender = guestProfile?.gender;
  const recommendationAge = ['child', 'teen', 'young_adult', 'adult', 'middle_aged', 'senior'].includes(detectedAge) ? detectedAge : 'unknown';
  const recommendationGender = ['male', 'female'].includes(detectedGender) ? detectedGender : 'unknown';
  const recommendationLanguage = language === 'English' ? 'en-US' : 'vi-VN';
  const recommendationKey = `${recommendationLanguage}/${recommendationAge}/${recommendationGender}`;
  const [serviceRecommendations, setServiceRecommendations] = useState(null);
  const loadedRecommendations = serviceRecommendations?.key === recommendationKey ? serviceRecommendations.items : [];
  const adGuestPresent = cameraGuest.present;
  const nodeSuggestions = needsRecommendations && loadedRecommendations.length
    ? loadedRecommendations : [activeStep?.params?.highlight_item].filter(Boolean);

  useEffect(() => {
    if (!needsRecommendations) {
      setServiceRecommendations(null);
      return undefined;
    }
    const controller = new AbortController();
    const deadline = setTimeout(() => {
      setServiceRecommendations({ key: recommendationKey, items: [] });
      controller.abort();
    }, 6500);
    fetchServiceRecommendations({
      language: recommendationLanguage, ageGroup: recommendationAge, gender: recommendationGender, signal: controller.signal,
    }).then((items) => {
      if (!controller.signal.aborted) setServiceRecommendations({ key: recommendationKey, items });
    }).catch(() => {
      if (!controller.signal.aborted) setServiceRecommendations({ key: recommendationKey, items: [] });
    }).finally(() => clearTimeout(deadline));
    return () => {
      clearTimeout(deadline);
      controller.abort();
    };
  }, [needsRecommendations, recommendationKey, recommendationLanguage, recommendationAge, recommendationGender]);

  useEffect(() => {
    if (!isRecommendationStep) return undefined;
    if (!needsRecommendations || serviceRecommendations?.key === recommendationKey) {
      narrateRecommendations(serviceRecommendations?.key === recommendationKey && needsRecommendations
        ? serviceRecommendations.items : [], stepRun);
      return undefined;
    }
    return undefined;
  }, [isRecommendationStep, needsRecommendations, serviceRecommendations, recommendationKey, stepRun, narrateRecommendations]);
  const isWorkflowGuestTalking = parallelRun.isTalking || isKioskWorkflowTalking;
  isWorkflowGuestTalkingRef.current = isWorkflowGuestTalking;
  const isChatBlockedByWorkflow = shouldBlockChatForWorkflow({
    isWorkflowRunning,
    activeStep,
    isWorkflowGuestTalking,
    isWorkflowClosing: workflowFarewellRef.current,
    requestPhase,
  });
  const isChatBlockedByWorkflowRef = useRef(false);
  isChatBlockedByWorkflowRef.current = isChatBlockedByWorkflow;

  useEffect(() => {
    if (!isChatBlockedByWorkflow) return;
    escort.discardPending();
    activeChatRequestIdRef.current += 1;
    if (chatAbortControllerRef.current) {
      try { chatAbortControllerRef.current.abort(); } catch (e) { }
      chatAbortControllerRef.current = null;
    }
    if (fillerTimerRef.current) {
      clearTimeout(fillerTimerRef.current);
      fillerTimerRef.current = null;
    }
    if (processingSafetyTimerRef.current) {
      clearTimeout(processingSafetyTimerRef.current);
      processingSafetyTimerRef.current = null;
    }
    isProcessingRef.current = false;
    setIsProcessing(false);
    setCurrentState(prev => prev === 'RT-04' ? 'RT-02' : prev);
    setActiveFacilityAd(null);
    if (activeStep?.type !== 'CHOICE' && activeStep?.type !== 'LISTEN') {
      stopListening();
      resetTranscript();
    }
  }, [isChatBlockedByWorkflow, activeStep?.step_id, activeStep?.type, stopListening, resetTranscript]);
  const screenLane = laneOfWorkflow(activeWorkflow?.id);
  const activeParallelLane = screenLane && parallelRun.runId &&
    activeWorkflow.id === laneWorkflowId(parallelRun.runId, screenLane);
  const reportedStep = isWorkflowRunning && (!screenLane || activeParallelLane) ? activeStep : null;
  const currentTurn = conversationTurn?.stepRun === stepRun ? conversationTurn.activity : null;
  const activity = reportedStep?.type === 'COMMUNICATE' ? currentConversationActivity({
    escortStatus: escortInProgress ? escort.activeStatus : null,
    feedback: isFeedbackModalOpen,
    closing: workflowFarewellRef.current,
    videoCall: isVideoCallOpen,
    verifyingRoom: isPinModalOpen || isRoomPickerOpen,
    directions: isAutoQrModalOpen || (currentState === 'RT-05' && Boolean(navigationDestinationKey)),
    serviceMenu: activeMenuType || isTaxiModalOpen || taxiFlowStage || requestPhase,
    thinking: isProcessing || isTranscribing,
    speaking: isSpeaking || isSpeechPending || isSpeechActive,
    turn: currentTurn === 'GUIDANCE_CONFIRMATION' && escortContext.stage !== 'confirm' ? null : currentTurn,
  }) : null;
  useRobotWorkflowStatus(
    'kiosk',
    reportedStep && !screenLane ? activeWorkflow.id : parallelRun.workflowId,
    reportedStep && !screenLane ? activeWorkflow.name : parallelRun.workflowName,
    reportedStep?.title || reportedStep?.type,
    reportedStep ? currentStepIndex : undefined,
    reportedStep?.step_id,
    activity,
    reportedStep && !screenLane ? null : parallelRun.runId,
    stopWorkflow,
    activeRobotId,
    parallelRun.handleRunStatus,
  );
  const greetedAdGuestRef = useRef(false);
  const adGuestPresentRef = useRef(false);
  adGuestPresentRef.current = adGuestPresent;

  useEffect(() => {
    if (!adGuestPresent) {
      greetedAdGuestRef.current = false;
      return undefined;
    }
    if (!showGuestWaitAds || greetedAdGuestRef.current || !batteryGuard.canStartGuestSession || isPinModalOpen) return undefined;

    const timer = setTimeout(() => {
      if (!adGuestPresentRef.current || isVideoCallOpenRef.current || isPinModalOpenRef.current) return;
      greetedAdGuestRef.current = true;
      nextStep({ type: OUTCOME.GUEST_DETECTED });
    }, 250);
    return () => clearTimeout(timer);
  }, [showGuestWaitAds, adGuestPresent, stepRun, batteryGuard.canStartGuestSession, isPinModalOpen]);

  useEffect(() => {
    if (!isAdGuestGreeting) return undefined;
    const voiceLanguage = workflowSpeechLanguage(activeStep);
    const greeting = workflowStepSpeech(activeStep, voiceLanguage).trim();
    const voiceSpeed = workflowSpeechRate(activeStep.params);
    let cancelled = false;
    let timer;

    setStandbySource(null);
    setCurrentState('RT-02');
    setAiResponseText(greeting);
    setGreetingNeedsSound(false);
    speak(greeting, voiceLanguage, (error) => {
      if (cancelled) return;
      if (error?.name === 'NotAllowedError') {
        setGreetingNeedsSound(true);
        return;
      }
      if (error) timer = setTimeout(nextStep, 2000);
      else nextStep();
    }, null, null, voiceSpeed);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      stopSpeaking();
      setGreetingNeedsSound(false);
      setAiResponseText('');
    };
  }, [isAdGuestGreeting, stepRun, greetingAttempt]);

  useEffect(() => {
    if (waitingForAdGuest) stopListening({ releaseMicrophone: true });
  }, [waitingForAdGuest, stopListening]);

  useEffect(() => {
    if (!isKioskWorkflowTalking) return undefined;
    beginWorkflowTalk(activeStep);
    const talk = workflowTalkRef.current;
    return () => {
      if (workflowTalkRef.current === talk && !talk?.wrapUpSteps?.length) {
        closeWorkflowTalk({ releaseMicrophone: true, keepSession: !talk.isAdGuestTalking });
      }
    };
  }, [isKioskWorkflowTalking, stepRun]);

  useEffect(() => {
    const talk = workflowTalkRef.current;
    if (!talk?.wrapUpSteps?.length || isKioskWorkflowTalking || parallelRun.active) return;
    if (talk.workflowId === activeWorkflow?.id && talk.wrapUpSteps.includes(activeStep?.step_id)) return;
    closeWorkflowTalk({ releaseMicrophone: true, keepSession: !talk.isAdGuestTalking && !talk.approvedFeedbackStepId });
  }, [activeWorkflow?.id, activeStep?.step_id, isKioskWorkflowTalking, parallelRun.active]);

  const workflowTalkTimeoutSec = Number(activeStep?.params?.silence_timeout_sec ?? activeStep?.params?.timeout);
  useEffect(() => {
    const hasOpenGuestServiceUi = Boolean(
      activeMenuType || isTaxiModalOpen || taxiFlowStage || isFacilitiesModalOpen || isRoomPickerOpen || isPinModalOpen || isFeedbackModalOpen || isFeedbackPendingRef.current
    );
    if (hasOpenGuestServiceUi) {
      lastInteractionTimeRef.current = Date.now();
    }
    if (!isKioskWorkflowTalking || escortInProgress || isSpeaking || isSpeechPending || isSpeechActive || isProcessing || isTranscribing || isVideoCallOpen || hasOpenGuestServiceUi) return undefined;
    const timeoutMs = (workflowTalkTimeoutSec > 0 && Number.isFinite(workflowTalkTimeoutSec) ? workflowTalkTimeoutSec : 30) * 1000;
    const talk = workflowTalkRef.current;
    const readyAt = Date.now();
    let timer;
    const checkSilence = () => {
      if (workflowTalkRef.current !== talk || workflowFarewellRef.current) return;
      if (isVideoCallOpenRef.current || activeMenuTypeRef.current || isTaxiModalOpenRef.current || taxiFlowStageRef.current || isPinModalOpenRef.current || isRoomPickerOpenRef.current || isFeedbackModalOpenRef.current || isFeedbackPendingRef.current) {
        lastInteractionTimeRef.current = Date.now();
        timer = setTimeout(checkSilence, timeoutMs);
        return;
      }
      const remainingMs = timeoutMs - (Date.now() - Math.max(readyAt, lastInteractionTimeRef.current));
      if (remainingMs > 0) timer = setTimeout(checkSilence, remainingMs);
      else finishWorkflowTalk('idle');
    };
    timer = setTimeout(checkSilence, timeoutMs);
    return () => clearTimeout(timer);
  }, [isKioskWorkflowTalking, escortInProgress, stepRun, workflowTalkTimeoutSec, isSpeaking, isSpeechPending, isSpeechActive, isProcessing, isTranscribing, isVideoCallOpen, isPinModalOpen, isFeedbackModalOpen, activeMenuType, isTaxiModalOpen, taxiFlowStage, isFacilitiesModalOpen, isRoomPickerOpen]);

  // Giữ robot ở lại điểm đến trong lúc đang giao tiếp/phát thoại/mở dịch vụ;
  // chỉ bắt đầu đếm ngược thời gian chờ (mặc định 10s) khi khách ngừng tương tác hoàn toàn.
  const arrivalEngagedRef = useRef(null);
  const isArrivalInteracting = Boolean(
    isTranscribing ||
    isProcessing ||
    isSpeaking ||
    isSpeechPending ||
    isSpeechActive ||
    isVideoCallOpen ||
    isPinModalOpen ||
    isFeedbackModalOpen ||
    activeMenuType ||
    isTaxiModalOpen ||
    taxiFlowStage ||
    isFacilitiesModalOpen ||
    isRoomPickerOpen ||
    isAutoQrModalOpen
  );
  useEffect(() => {
    if (!escort.atDestination) {
      arrivalEngagedRef.current = null;
      return undefined;
    }
    if (isArrivalInteracting) {
      arrivalEngagedRef.current = escort.active;
      void escort.arrivalTurn(true);
      const renewId = setInterval(() => {
        void escort.arrivalTurn(true);
      }, 25000);
      return () => clearInterval(renewId);
    }
    if (arrivalEngagedRef.current === escort.active) {
      arrivalEngagedRef.current = null;
      void escort.arrivalTurn(false);
    }
    return undefined;
  }, [escort.atDestination, escort.active, isArrivalInteracting]);

  const pausePromoForGuest = () => {
    if (!isIdlePromo) return;
    pausedPromo.current = { workflow: activeWorkflow, index: currentStepIndex };
    stopWorkflow();
    setStandbySource(null);
    lastInteractionTimeRef.current = Date.now();
    setCurrentState('RT-02');
  };

  // Return to the interrupted promo step only after the guest session ends.
  useEffect(() => {
    if (guestPresent || currentState !== 'RT-01' || isWorkflowRunning || !batteryGuard.canStartGuestSession ||
      isProcessing || isSpeaking || isVideoCallOpen || isPinModalOpen || isTaxiModalOpen ||
      isFoodMenuOpen || isRoomServiceMenuOpen || isMaintenanceMenuOpen || isBellmanMenuOpen || isFeedbackModalOpen || activeRoomNumber) return;
    const checkpoint = pausedPromo.current;
    if (!checkpoint) return;
    pausedPromo.current = null;
    setStandbySource(null);
    startWorkflow(checkpoint.workflow, checkpoint.index ?? 0);
  }, [guestPresent, currentState, isStandby, isWorkflowRunning, batteryGuard.canStartGuestSession,
    isProcessing, isSpeaking, isVideoCallOpen, isPinModalOpen, isTaxiModalOpen, isFoodMenuOpen,
    isRoomServiceMenuOpen, isMaintenanceMenuOpen, isBellmanMenuOpen, isFeedbackModalOpen, activeRoomNumber]);

  const lowBatteryNoticeAtRef = useRef(0);
  const announceLowBattery = () => {
    if (Date.now() - lowBatteryNoticeAtRef.current < 30000) return;
    lowBatteryNoticeAtRef.current = Date.now();
    const isEn = languageRef.current === 'English';
    speak(isEn ? LOW_BATTERY_GUEST_NOTICE.en : LOW_BATTERY_GUEST_NOTICE.vi, isEn ? 'en-US' : 'vi-VN');
  };

  const [showQuickMenu, setShowQuickMenu] = useState(false);
  const [showLangMenu, setShowLangMenu] = useState(false);

  // Listen to BroadcastChannel (đã tắt tự động chạy kịch bản để ưu tiên giao tiếp trực tiếp)
  useEffect(() => {
    let bc;
    try {
      bc = new BroadcastChannel('hcrobot_workflow_channel');
      bc.onmessage = (_event) => {
        // Đã tắt tự động trigger kịch bản để tập trung giao tiếp bình thường
      };
    } catch {
      // BroadcastChannel fallback
    }
    return () => {
      if (bc) bc.close();
    };
  }, []);

  // Close menus on outside click
  useEffect(() => {
    if (!showQuickMenu && !showLangMenu) return;
    const handleOutsideClick = () => {
      setShowQuickMenu(false);
      setShowLangMenu(false);
    };
    window.addEventListener('click', handleOutsideClick);
    return () => window.removeEventListener('click', handleOutsideClick);
  }, [showQuickMenu, showLangMenu]);

  // Mở Khảo sát đánh giá dịch vụ nhanh (Feedback Survey)
  const handleOpenFeedback = useCallback(() => {
    if (explicitFeedbackTimerRef.current) {
      clearTimeout(explicitFeedbackTimerRef.current);
      explicitFeedbackTimerRef.current = null;
    }
    isFeedbackPendingRef.current = false;
    if (isFeedbackModalOpenRef.current) return;

    stopSpeaking();
    stopListening();

    clearRouteGuidanceTimers();
    setIsAutoQrModalOpen(false);
    setQrCountdown(null);
    setNavigationDestinationKey(null);
    setAiResponseText('');
    setCurrentState('RT-02');
    isFeedbackModalOpenRef.current = true;
    setIsFeedbackModalOpen(true);
  }, [stopSpeaking, stopListening, clearRouteGuidanceTimers]);

  const openExplicitFeedback = useCallback((isEn = false, customMessage = null, spokenQuery = null) => {
    clearRouteGuidanceTimers();
    setIsAutoQrModalOpen(false);
    setQrCountdown(null);
    setNavigationDestinationKey(null);
    setCurrentState('RT-02');
    if (chatAbortControllerRef.current) {
      try { chatAbortControllerRef.current.abort(); } catch (e) { }
      chatAbortControllerRef.current = null;
    }
    if (fillerTimerRef.current) clearTimeout(fillerTimerRef.current);
    if (processingSafetyTimerRef.current) clearTimeout(processingSafetyTimerRef.current);
    if (explicitFeedbackTimerRef.current) {
      clearTimeout(explicitFeedbackTimerRef.current);
      explicitFeedbackTimerRef.current = null;
    }
    stopSpeaking();
    stopListening();
    resetTranscript();
    isProcessingRef.current = false;
    setIsProcessing(false);
    isFeedbackPendingRef.current = true;
    explicitFeedbackWorkflowRef.current = Boolean(isWorkflowGuestTalkingRef.current && workflowTalkRef.current);
    const requestId = ++activeChatRequestIdRef.current;
    const message = customMessage || (isEn
      ? 'Thank you! Please take a moment to rate our service.'
      : 'Dạ cảm ơn quý khách. Quý khách chấm điểm dịch vụ giúp em nhé ạ.');
    if (!customMessage) {
      const langCode = isEn ? 'en-US' : 'vi-VN';
      const turns = [];
      if (spokenQuery) turns.push({ role: 'user', content: spokenQuery, language: langCode });
      turns.push({ role: 'assistant', content: message, language: langCode, intent_action: 'show_feedback' });
      logLocalTurns(turns);
    }
    setAiResponseText(message);
    const openOnce = () => {
      if (explicitFeedbackTimerRef.current) {
        clearTimeout(explicitFeedbackTimerRef.current);
        explicitFeedbackTimerRef.current = null;
      }
      if (!isFeedbackPendingRef.current) return;
      isFeedbackPendingRef.current = false;
      if (requestId === activeChatRequestIdRef.current && !isChatBlockedByWorkflowRef.current) {
        handleOpenFeedback();
      } else {
        explicitFeedbackWorkflowRef.current = false;
      }
    };
    explicitFeedbackTimerRef.current = setTimeout(openOnce, 8000);
    speak(message, isEn ? 'en-US' : 'vi-VN', openOnce);
  }, [clearRouteGuidanceTimers, stopSpeaking, stopListening, resetTranscript, speak, handleOpenFeedback, logLocalTurns]);

  const finishGuestConversation = (isEn, intent, spokenQuery = null) => {
    const langCode = isEn ? 'en-US' : 'vi-VN';
    if (isWorkflowGuestTalking && workflowTalkRef.current) {
      if (spokenQuery) {
        logLocalTurns([{ role: 'user', content: spokenQuery, language: langCode }]);
      }
      finishWorkflowTalk(intent);
      return;
    }
    const shouldAskFeedback = shouldInviteServiceFeedback(intent, roomServiceSessionRef.current === sessionId);
    roomServiceSessionRef.current = null;
    const requestId = activeChatRequestIdRef.current;
    if (!shouldAskFeedback) {
      const goodbyeMsg = isEn
        ? 'Thank you. Have a great day!'
        : 'Dạ em cảm ơn quý khách. Chúc quý khách một ngày tốt lành!';
      const turns = [];
      if (spokenQuery) turns.push({ role: 'user', content: spokenQuery, language: langCode });
      turns.push({ role: 'assistant', content: goodbyeMsg, language: langCode, intent_action: 'conversation' });
      logLocalTurns(turns);
      speakWorkflowGoodbye(() => {
        if (requestId === activeChatRequestIdRef.current) endGuestSession({ releaseMicrophone: true });
      });
      return;
    }
    const message = isEn ? 'Thank you! Please take a moment to rate our service.'
      : 'Dạ cảm ơn quý khách. Quý khách chấm điểm dịch vụ giúp em nhé ạ.';
    const turns = [];
    if (spokenQuery) turns.push({ role: 'user', content: spokenQuery, language: langCode });
    turns.push({ role: 'assistant', content: message, language: langCode, intent_action: 'show_feedback' });
    logLocalTurns(turns);
    setAiResponseText(message);
    speak(message, langCode, () => {
      if (requestId === activeChatRequestIdRef.current) handleOpenFeedback();
    });
  };

  const triggerFollowUpPrompt = useCallback((promptMsg, isEn = false, intentAction = 'conversation') => {
    const message = appendFollowUpQuestion(promptMsg, isEn);
    const requestId = activeChatRequestIdRef.current;
    const talk = workflowTalkRef.current;
    followUpSessionRef.current = null;
    if (talk) talk.awaitingFollowUp = false;
    logLocalTurns([{ role: 'assistant', content: message, language: isEn ? 'en-US' : 'vi-VN', intent_action: intentAction }]);
    setAiResponseText(message);
    setCurrentState('RT-02');

    speak(message, isEn ? 'en-US' : 'vi-VN', () => {
      // Khi Robot phát âm xong câu hỏi, tự động bật mic lắng nghe
      setTimeout(() => {
        if (requestId !== activeChatRequestIdRef.current) return;
        if (talk && workflowTalkRef.current === talk && !workflowFarewellRef.current) talk.awaitingFollowUp = true;
        if (!talk && !workflowTalkRef.current) followUpSessionRef.current = sessionIdRef.current;
        handleStartTalkRef.current?.({ silent: true });
      }, 300);

    });
  }, [speak, logLocalTurns]);

  const handleFeedbackCompleted = useCallback((selectedRating) => {
    if (explicitFeedbackTimerRef.current) {
      clearTimeout(explicitFeedbackTimerRef.current);
      explicitFeedbackTimerRef.current = null;
    }
    isFeedbackPendingRef.current = false;
    isFeedbackModalOpenRef.current = false;
    setIsFeedbackModalOpen(false);
    const wasWorkflowFeedback = explicitFeedbackWorkflowRef.current;
    explicitFeedbackWorkflowRef.current = false;
    const isEn = languageRef.current === 'English';
    const thankYouText = selectedRating && selectedRating >= 4
      ? (isEn
        ? 'Thank you very much! Wishing you a wonderful stay.'
        : 'Rora cảm ơn quý khách! Chúc quý khách kỳ nghỉ tuyệt vời.')
      : (isEn
        ? 'Thank you for your feedback. We truly appreciate it to improve our service.'
        : 'Rora xin ghi nhận ý kiến để hoàn thiện hơn. Cảm ơn quý khách.');

    logLocalTurns([{ role: 'assistant', content: thankYouText, language: isEn ? 'en-US' : 'vi-VN', intent_action: 'feedback' }], sessionId);
    flushSession(sessionId).catch(() => { });
    setActiveRoomNumber(null);
    setAuthenticatedRoom(null);
    setSessionId('session_robot_' + Math.random().toString(36).substring(2, 9));
    setCurrentState('RT-02');

    if (wasWorkflowFeedback && isWorkflowGuestTalkingRef.current && workflowTalkRef.current) {
      let finished = false;
      let fallbackTimer = null;
      const finishTalk = () => {
        if (finished) return;
        finished = true;
        if (fallbackTimer) clearTimeout(fallbackTimer);
        if (isWorkflowGuestTalkingRef.current && workflowTalkRef.current) {
          finishWorkflowTalkRef.current?.('idle');
        }
      };
      fallbackTimer = setTimeout(finishTalk, 8000);
      speak(thankYouText, isEn ? 'en-US' : 'vi-VN', finishTalk);
      return;
    }

    speak(thankYouText, isEn ? 'en-US' : 'vi-VN');
  }, [sessionId, speak, logLocalTurns]);

  const handleCloseFeedback = useCallback(() => {
    if (explicitFeedbackTimerRef.current) {
      clearTimeout(explicitFeedbackTimerRef.current);
      explicitFeedbackTimerRef.current = null;
    }
    isFeedbackPendingRef.current = false;
    isFeedbackModalOpenRef.current = false;
    setIsFeedbackModalOpen(false);
    const wasWorkflowFeedback = explicitFeedbackWorkflowRef.current;
    explicitFeedbackWorkflowRef.current = false;
    flushSession(sessionId).catch(() => { });
    setActiveRoomNumber(null);
    setAuthenticatedRoom(null);
    setSessionId('session_robot_' + Math.random().toString(36).substring(2, 9));
    setCurrentState('RT-02');
    if (wasWorkflowFeedback && isWorkflowGuestTalkingRef.current && workflowTalkRef.current) {
      finishWorkflowTalkRef.current?.('idle');
    }
  }, [sessionId]);

  // Xóa bộ nhớ phiên (Dùng cho nút Thoát phiên / Đổi Phòng)
  const handleManualResetSession = async () => {
    escort.discardPending();
    activeChatRequestIdRef.current += 1;
    if (chatAbortControllerRef.current) {
      try { chatAbortControllerRef.current.abort(); } catch (e) { }
      chatAbortControllerRef.current = null;
    }
    if (fillerTimerRef.current) clearTimeout(fillerTimerRef.current);
    if (processingSafetyTimerRef.current) clearTimeout(processingSafetyTimerRef.current);
    isProcessingRef.current = false;
    setIsProcessing(false);
    setActiveFacilityAd(null);
    clearRouteGuidanceTimers();
    setIsFoodMenuOpen(false);
    setIsRoomServiceMenuOpen(false);
    setIsTaxiModalOpen(false);
    setTaxiFlowStage(null);
    setIsFacilitiesModalOpen(false);
    if (explicitFeedbackTimerRef.current) {
      clearTimeout(explicitFeedbackTimerRef.current);
      explicitFeedbackTimerRef.current = null;
    }
    isFeedbackPendingRef.current = false;
    explicitFeedbackWorkflowRef.current = false;
    isFeedbackModalOpenRef.current = false;
    setIsFeedbackModalOpen(false);
    setIsAutoQrModalOpen(false);
    setIsPinModalOpen(false);
    isPinModalOpenRef.current = false;
    setShowQuickMenu(false);
    setShowLangMenu(false);
    stopSpeaking();
    stopListening();
    resetTranscript();
    setActiveRoomNumber(null);
    setAuthenticatedRoom(null);
    setAiResponseText('');
    await resetSession(sessionId);
    setSessionId('session_robot_' + Math.random().toString(36).substring(2, 9));

    setCurrentState('RT-02');
    lastInteractionTimeRef.current = Date.now();
  };

  const handleStopSpeaking = () => {
    if (isAdGuestGreeting) {
      nextStep();
      return;
    }
    activeChatRequestIdRef.current += 1;
    if (chatAbortControllerRef.current) {
      try { chatAbortControllerRef.current.abort(); } catch (e) { }
      chatAbortControllerRef.current = null;
    }
    if (fillerTimerRef.current) clearTimeout(fillerTimerRef.current);
    if (processingSafetyTimerRef.current) clearTimeout(processingSafetyTimerRef.current);
    clearRouteGuidanceTimers();
    stopSpeaking();
    playEarcon('barge_in');
    isProcessingRef.current = false;
    setIsProcessing(false);
    setAiResponseText('');
    setCurrentState('RT-03');
    setTimeout(() => {
      handleStartTalk();
    }, 60);
  };

  // Tự động chuyển sang Poster Standby khi rảnh rỗi không có người tương tác
  const resetStandbyTimer = useCallback(() => {
    lastInteractionTimeRef.current = Date.now();
    if (isStandby) {
      setStandbySource(null);
    }
  }, [isStandby]);

  // Bộ giám sát thời gian rảnh rỗi độc lập: kiểm tra mỗi 1 giây
  useEffect(() => {
    const checkIdleInterval = setInterval(() => {
      if (batteryScreenRef.current) return;
      // The ad workflow owns its silence clock while it is listening for a guest.
      if (isAdGuestTalking) return;
      // 1. Kiểm tra trạng thái đang bận giao tiếp hoặc tương tác thực sự:
      // - Đang phát giọng nói robot qua loa (isSpeaking hoặc isSpeakingRef)
      // - AI Backend đang xử lý suy luận (isProcessing hoặc isProcessingRef)
      // - Khách đang trực tiếp phát âm vào micro (transcript có nội dung)
      // - Đang có cuộc gọi video trực tiếp với nhân viên (isVideoCallOpen)
      // - Kịch bản tự động đang chạy (isWorkflowRunning)
      // LƯU Ý: isListening (micro bật chờ), aiResponseText (chữ hiển thị cũ), hay modal mở mà không chạm
      // KHÔNG ĐƯỢC tính là bận, để đảm bảo quá 30 giây không tương tác sẽ tự động thoát phiên!
      const isUserTalking = Boolean(transcript && transcript.trim().length > 0);
      const isViewingMap = currentState === 'RT-05' || isAutoQrModalOpen;
      const isBusy = Boolean(
        isSpeaking ||
        isSpeakingRef.current ||
        isSpeechActive ||
        isSpeechActiveRef.current ||
        isProcessing ||
        isProcessingRef.current ||
        isUserTalking ||
        hasActiveGuestInteractionOverlay({
          isVideoCallOpen: isVideoCallOpen || isVideoCallOpenRef.current,
          escortInProgress,
          isPinModalOpen: isPinModalOpen || isPinModalOpenRef.current,
          isTaxiModalOpen: isTaxiModalOpen || isTaxiModalOpenRef.current,
          taxiFlowStage: taxiFlowStage || taxiFlowStageRef.current,
          activeMenuType: activeMenuType || activeMenuTypeRef.current,
          isFacilitiesModalOpen,
          isRoomPickerOpen: isRoomPickerOpen || isRoomPickerOpenRef.current,
          isFeedbackModalOpen: isFeedbackModalOpen || isFeedbackModalOpenRef.current,
          isFeedbackPending: isFeedbackPendingRef.current,
          isUnhappyAssistanceOpen,
        }) ||
        (isWorkflowRunning && !parallelRun.isTalking) ||
        isViewingMap
      );

      if (isBusy) {
        lastInteractionTimeRef.current = Date.now();
        return;
      }

      // Đang nói chuyện trong workflow song song: useParallelWorkflowRun quyết định khi nào kết thúc
      if (parallelRun.isTalking) return;

      const idleDuration = Date.now() - lastInteractionTimeRef.current;

      // 2. Nếu đang trong phiên hội thoại hoặc có phòng active hoặc mở modal nhưng khách bỏ đi quá 30 giây:
      if (currentState !== 'RT-01' || activeRoomNumber !== null) {
        if (idleDuration >= CONVERSATION_IDLE_TIMEOUT_MS) {
          // Tự động kết thúc phiên hội thoại một cách lịch sự, đóng toàn bộ modal và về chế độ RT-01
          endGuestSession();
        }
        return; // Tuyệt đối KHÔNG tự ý bật quảng cáo khi chưa về trạng thái RT-01
      }

      // 3. Khi robot đã ở trạng thái ngủ nhẹ RT-01 và rảnh rỗi hoàn toàn
      if (guestPresentRef.current) {
        lastInteractionTimeRef.current = Date.now();
        return;
      }
      if (currentState === 'RT-01' && !isStandby && adIdleSettings?.auto_standby_enabled) {
        const standbyTimeoutMs = Math.max(5, Number(adIdleSettings.idle_timeout_seconds) || 60) * 1000;
        if (idleDuration >= standbyTimeoutMs) {
          setStandbySource('auto');
          setActiveRoomNumber(null);
          setAuthenticatedRoom(null);
          flushSession(sessionId).catch(() => { });
          setSessionId('session_robot_' + Math.random().toString(36).substring(2, 9));
        }
      }
    }, 1000);

    const handleUserActivity = () => {
      lastInteractionTimeRef.current = Date.now();
      if (isStandby) {
        setStandbySource(null);
      }
    };

    window.addEventListener('click', handleUserActivity, { capture: true, passive: true });
    window.addEventListener('touchstart', handleUserActivity, { capture: true, passive: true });
    window.addEventListener('touchmove', handleUserActivity, { capture: true, passive: true });
    window.addEventListener('pointerdown', handleUserActivity, { capture: true, passive: true });
    window.addEventListener('scroll', handleUserActivity, { capture: true, passive: true });
    window.addEventListener('keydown', handleUserActivity, { capture: true, passive: true });

    return () => {

      clearInterval(checkIdleInterval);
      window.removeEventListener('click', handleUserActivity, { capture: true });
      window.removeEventListener('touchstart', handleUserActivity, { capture: true });
      window.removeEventListener('touchmove', handleUserActivity, { capture: true });
      window.removeEventListener('pointerdown', handleUserActivity, { capture: true });
      window.removeEventListener('scroll', handleUserActivity, { capture: true });
      window.removeEventListener('keydown', handleUserActivity, { capture: true });
    };
  }, [
    isSpeaking,
    isSpeechActive,
    isProcessing,
    transcript,
    isVideoCallOpen,
    isTaxiModalOpen,
    isWorkflowRunning,
    isAdGuestTalking,
    parallelRun.isTalking,
    activeRoomNumber,
    isStandby,
    adIdleSettings,
    currentState,
    sessionId,
    stopSpeaking,
    stopListening,
    resetTranscript,
    clearRouteGuidanceTimers,
  ]);

  // Voice Wake-up: Tự động tắt quảng cáo ngay lập tức và giữ phiên khi khách cất lời gọi robot
  useEffect(() => {
    if (transcript && transcript.trim().length > 0) {
      lastInteractionTimeRef.current = Date.now();

      if (isIdlePromo) pausePromoForGuest();
      if (isStandby) {
        setStandbySource(null);
        if (currentState === 'RT-01') {
          setCurrentState('RT-03');
        }
      }
    }
  }, [isStandby, transcript, currentState, isIdlePromo]);

  // Dừng micro nền khi mở Video Call, Modal PIN hoặc Workflow; chỉ dừng giọng đọc khi vào Video Call / Workflow
  // (không được gọi stopSpeaking khi mở PIN vì sẽ cắt mất câu "Vui lòng nhập mã PIN..." robot vừa phát)
  useEffect(() => {
    if (isVideoCallOpen || requestPhase) {
      stopSpeaking();
      stopListening();
    } else if (isPinModalOpen) {
      stopListening();
    }
  }, [isVideoCallOpen, isPinModalOpen, requestPhase, stopSpeaking, stopListening]);

  // Tự động gửi AI khi người dùng ngừng nói đủ lâu (Semantic Silence Debounce)
  // Tránh ngắt lời khi khách đang dừng lấy hơi hoặc suy nghĩ giữa câu
  useEffect(() => {
    if (
      !isChatBlockedByWorkflow &&
      !isFeedbackModalOpen &&
      !isVideoCallOpen &&
      !isPinModalOpen &&
      isListening &&
      !isSpeaking &&
      !isSpeakingRef.current &&
      !isSpeechActive &&
      !isSpeechActiveRef.current &&
      !isProcessingRef.current &&
      !isProcessing &&
      (currentState === 'RT-03' || currentState === 'RT-05') &&
      transcript &&
      transcript.trim().length > 0
    ) {
      if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
      // Only the recognition hook knows whether the browser marked a result final.
      // This safety timer must never fast-submit a partial order.
      const dynamicDebounceMs = getSemanticSilenceDebounce(transcript, false);
      silenceTimerRef.current = setTimeout(() => {
        if (isChatBlockedByWorkflowRef.current || isFeedbackModalOpenRef.current) return;
        const textToProcess = transcript.trim();
        resetTranscript();
        handleStopTalkAndProcess(textToProcess);
      }, dynamicDebounceMs);
    }
    return () => {
      if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
    };
  }, [transcript, currentState, isListening, isSpeaking, isSpeechActive, isProcessing, isVideoCallOpen, isPinModalOpen, isChatBlockedByWorkflow, isFeedbackModalOpen]);

  // Bộ đếm thời gian im lặng khi không có tiếng nói (No-Speech Timeout: 8s)
  // Tránh tình trạng robot treo vĩnh viễn ở trạng thái "Đang lắng nghe..." khi khách không nói gì
  useEffect(() => {
    if (
      !isWorkflowGuestTalking &&
      currentState === 'RT-03' &&
      isListening &&
      !isTranscribing &&
      volumeLevel < 6 &&
      !isSpeaking &&
      !isSpeakingRef.current &&
      !isSpeechActive &&
      !isSpeechActiveRef.current &&
      !isProcessing &&
      !isProcessingRef.current &&
      !isVideoCallOpen &&
      !isPinModalOpen &&
      !isTaxiModalOpen &&
      (!transcript || transcript.trim().length === 0)
    ) {
      const noSpeechTimer = setTimeout(() => {
        if (!transcript || transcript.trim().length === 0) {
          lastNoSpeechStopAtRef.current = Date.now();
          stopListening();
          setCurrentState('RT-02');
        }
      }, 8000);
      return () => clearTimeout(noSpeechTimer);
    }
  }, [isWorkflowGuestTalking, currentState, isListening, isSpeaking, isSpeechActive, isProcessing, isVideoCallOpen, isPinModalOpen, isTaxiModalOpen, transcript, stopListening, isTranscribing, volumeLevel]);

  // Bật lại mic khi bước tiếp khách vẫn đang chạy và kiosk rảnh.
  useEffect(() => {
    if (
      !isWorkflowGuestTalking ||
      escortMoving ||
      isListening ||
      isSpeaking ||
      isSpeechPending ||
      isSpeechActive ||
      isProcessing ||
      isVideoCallOpen ||
      isPinModalOpen ||
      isFeedbackModalOpen ||
      isFeedbackPendingRef.current ||
      activeMenuType ||
      isTaxiModalOpen ||
      isFacilitiesModalOpen
    ) return undefined;
    const timer = setTimeout(() => {
      if (
        workflowTalkRef.current &&
        !workflowTalkRef.current.opening &&
        !workflowFarewellRef.current &&
        !escortMovingRef.current &&
        !isSpeakingRef.current &&
        !isSpeechActiveRef.current &&
        !isSpeechBusyRef?.current &&
        !isProcessingRef.current &&
        !isListeningRef.current &&
        !isFeedbackModalOpenRef.current &&
        !isFeedbackPendingRef.current &&
        !activeMenuTypeRef.current &&
        !isTaxiModalOpenRef.current
      ) {
        handleStartTalkRef.current?.({ silent: true, keepIdleTimer: true });
      }
    }, 1500);
    return () => clearTimeout(timer);
  }, [isWorkflowGuestTalking, escortMoving, stepRun, isListening, isSpeaking, isSpeechPending, isSpeechActive, isSpeechBusyRef, isProcessing, isVideoCallOpen, isPinModalOpen, isFeedbackModalOpen, activeMenuType, isTaxiModalOpen, isFacilitiesModalOpen]);

  // Khi người dùng lại gần Camera -> Tắt Standby, chuyển về trạng thái sẵn sàng giao tiếp trực tiếp
  const handleGuestApproached = (detection) => {
    if (batteryScreenRef.current) return;
    // Workflow song song: chỉ LiDAR hoặc chạm màn hình mới được dừng xe, camera không mở hội thoại
    if (parallelRun.active) return;
    setGuestPresent(true);
    // Pin yếu: không mở phiên mới, không dừng kịch bản về trạm sạc, chỉ báo khách
    if (!batteryGuard.canStartGuestSession) {
      announceLowBattery();
      return;
    }
    setStandbySource(null);
    resetStandbyTimer();

    if (isIdlePromo) pausePromoForGuest();
    else if (isWorkflowRunning) return;

    const isIdle = currentState === 'RT-01' || currentState === 'RT-02';
    const isBusy =
      isSpeaking ||
      isSpeakingRef.current ||
      isSpeechPending ||
      isSpeechActive ||
      isSpeechActiveRef.current ||
      isProcessing ||
      isProcessingRef.current ||
      isListening ||
      isListeningRef.current;
    const isRestrictedModal = isVideoCallOpenRef.current || isPinModalOpenRef.current;

    if (isIdle && !isBusy && !isRestrictedModal) {
      if (currentState === 'RT-01') {
        setCurrentState('RT-02');
      }
      if (isAutoListen && Date.now() - lastNoSpeechStopAtRef.current >= 15000) {
        setTimeout(() => {
          if (
            !isSpeakingRef.current &&
            !isSpeechActiveRef.current &&
            !isProcessingRef.current &&
            !isListeningRef.current &&
            !isVideoCallOpenRef.current &&
            !isPinModalOpenRef.current
          ) {
            handleStartTalk();
          }
        }, 200);
      }
    }
  };
  handleGuestApproachedRef.current = handleGuestApproached;

  // Khi người dùng đi xa khỏi Camera -> Đóng gói lưu DB, dọn dẹp âm thanh & chuyển sang ngủ nhẹ (RT-01)
  const handleGuestApproachedByTouch = () => {
    if (!batteryGuard.canStartGuestSession) { announceLowBattery(); return; }
    if (parallelRun.phase === 'MOVING') { prime(); parallelRun.requestGuest(); return; }
    pausePromoForGuest();
    handleStartTalk();
  };

  const handleGuestLeft = async () => {
    if (parallelRun.active) return;
    // Tuyệt đối KHÔNG ngắt hay hạ cờ guestPresent thành rảnh khi đang gọi nhân viên, dẫn đường, mở modal/menu, đang nói hoặc chạy workflow
    const ignoreLeft = shouldIgnoreGuestLeft({
      isSpeaking: isSpeaking || isSpeakingRef.current,
      isSpeechActive: isSpeechActive || isSpeechActiveRef.current,
      isProcessing: isProcessing || isProcessingRef.current,
      hasAiResponseText: Boolean(aiResponseText),
      isRouteGuidance: currentState === 'RT-05',
      isWorkflowRunning: isWorkflowRunning && !requestPhase,
      isVideoCallOpen: isVideoCallOpen || isVideoCallOpenRef.current,
      escortInProgress: escortInProgress || escortContext.stage === 'confirm',
      isPinModalOpen: isPinModalOpen || isPinModalOpenRef.current,
      isTaxiModalOpen: isTaxiModalOpen || isTaxiModalOpenRef.current,
      taxiFlowStage: taxiFlowStage || taxiFlowStageRef.current,
      activeMenuType: activeMenuType || activeMenuTypeRef.current,
      isFacilitiesModalOpen,
      isRoomPickerOpen: isRoomPickerOpen || isRoomPickerOpenRef.current,
      isFeedbackModalOpen: isFeedbackModalOpen || isFeedbackModalOpenRef.current,
      isFeedbackPending: isFeedbackPendingRef.current,
      isUnhappyAssistanceOpen,
    });
    if (ignoreLeft) {
      lastInteractionTimeRef.current = Date.now();
      return;
    }
    setGuestPresent(false);
    if (unhappyTimerRef.current) {
      clearTimeout(unhappyTimerRef.current);
      unhappyTimerRef.current = null;
    }
    if (requestPhase) {
      // Close the verified session when the visitor leaves the service form.
      stopWorkflow();
      stopListening();
      resetTranscript();
      setActiveRoomNumber(null);
      setAuthenticatedRoom(null);
      setAiResponseText('');
      flushSession(sessionId).catch(() => { });
      setSessionId('session_robot_' + Math.random().toString(36).substring(2, 9));
      setCurrentState('RT-01');
      return;
    }

    stopSpeaking();
    stopListening();
    resetTranscript();
    try {
      await flushSession(sessionId);
    } catch (err) {
      console.warn('Auto-flush session on guest left:', err);
    }
    setActiveRoomNumber(null);
    setAuthenticatedRoom(null);
    setAiResponseText('');
    resetSession(sessionId);
    setCurrentState('RT-01');
  };
  handleGuestLeftRef.current = handleGuestLeft;

  // 1. Khi kích hoạt lắng nghe (Bấm nút hoặc Tự động rảnh tay)
  const handleStartTalk = (options = {}) => {
    if (batteryScreenRef.current) return;
    if (isChatBlockedByWorkflowRef.current || waitingForAdGuest || isAdGuestGreeting || isAdGuestRecommendation) return;
    const isSilent = Boolean(options?.silent);
    const talk = workflowTalkRef.current;
    if (isSilent && (talk?.opening || isSpeakingRef.current || isSpeechActiveRef.current || isSpeechBusyRef?.current)) return;
    if (!isSpeechActiveRef.current) {
      try { if (prime) prime(); } catch (e) { }
    }
    if (requestPhase || isVideoCallOpenRef.current || isPinModalOpenRef.current || activeMenuTypeRef.current || isTaxiModalOpenRef.current || isFeedbackModalOpenRef.current || isFeedbackPendingRef.current) return;
    // Pin yếu: khách đang trò chuyện được nói tiếp; không mở phiên mới, và dưới 10% thì không nghe nữa
    if (batteryGuard.mode === BATTERY_MODE.CRITICAL || (!batteryGuard.canStartGuestSession && currentState === 'RT-01')) {
      if (!isSilent) announceLowBattery();
      return;
    }
    if (talk) talk.opening = false;
    // Khi RoomPickerModal mở, KHÔNG chặn mic: Cho phép khách nói số phòng bằng giọng nói song song với chạm cảm ứng
    if (!options?.keepIdleTimer) lastInteractionTimeRef.current = Date.now();
    if (isStandby) setStandbySource(null);
    activeChatRequestIdRef.current += 1;
    if (chatAbortControllerRef.current) {
      try { chatAbortControllerRef.current.abort(); } catch (e) { }
      chatAbortControllerRef.current = null;
    }
    if (fillerTimerRef.current) clearTimeout(fillerTimerRef.current);
    clearRouteGuidanceTimers();
    if (processingSafetyTimerRef.current) clearTimeout(processingSafetyTimerRef.current);
    isProcessingRef.current = false;
    setIsProcessing(false);
    stopSpeaking();
    resetTranscript();
    if (!options?.keepReplyText) setAiResponseText('');
    if (!isSilent) {
      playEarcon('start_listening');
    }
    setCurrentState('RT-03');
    startListening(options?.language || languageRef.current || language, {
      onVoiceStart: escort.atDestination ? () => { void escort.arrivalTurn(false); } : undefined,
      onFinal: (finalText) => {
        if (finalText && finalText.trim().length > 0) {
          setStandbySource(null);
          lastInteractionTimeRef.current = Date.now();
          if (handleStopTalkAndProcessRef.current) {
            handleStopTalkAndProcessRef.current(finalText.trim());
          }
        }
      },
    });
  };
  handleStartTalkRef.current = handleStartTalk;

  // Đảm bảo sau khi Robot giới thiệu 2 phương án đặt xe hoặc hỏi số phòng mà Robot không nói thì tự động bật lắng nghe
  useEffect(() => {
    if (taxiFlowStage === 'asking_room' || taxiFlowStage === 'choosing_option') {
      if (isSpeaking || isSpeechActive) {
        hasSpokenTaxiPromptRef.current = true;
      } else if (
        hasSpokenTaxiPromptRef.current &&
        !isListening &&
        !isProcessing &&
        !isPinModalOpen &&
        !isTaxiModalOpen
      ) {
        const timer = setTimeout(() => {
          if (
            (taxiFlowStageRef.current === 'asking_room' || taxiFlowStageRef.current === 'choosing_option') &&
            !isSpeakingRef.current &&
            !isSpeechActiveRef.current &&
            !isProcessingRef.current &&
            !isPinModalOpenRef.current &&
            !isTaxiModalOpenRef.current
          ) {
            hasSpokenTaxiPromptRef.current = false;
            handleStartTalkRef.current?.({ silent: true });
          }
        }, 250);
        return () => clearTimeout(timer);
      }
    } else {
      hasSpokenTaxiPromptRef.current = false;
    }
  }, [isSpeaking, isSpeechActive, taxiFlowStage, isListening, isProcessing, isPinModalOpen, isTaxiModalOpen]);

  // Tắt micro ngay khi mở bất kỳ menu dịch vụ, modal đặt taxi hoặc bảng đánh giá nào (chỉ chọn tay / tự tắt)
  useEffect(() => {
    if (activeMenuType || isTaxiModalOpen || isFeedbackModalOpen) {
      stopListening();
      resetTranscript();
    }
  }, [activeMenuType, isTaxiModalOpen, isFeedbackModalOpen, stopListening, resetTranscript]);

  const handleCloseTaxiModal = useCallback((closeReason = 'manual', conversationEnded = false) => {
    const justBooked = taxiCompletedRef.current;
    taxiCompletedRef.current = false;
    isTaxiModalOpenRef.current = false;
    setIsTaxiModalOpen(false);
    setTaxiFlowStage(null);
    stopSpeaking();
    resetTranscript();
    setAiResponseText('');
    setCurrentState('RT-02');
    lastInteractionTimeRef.current = Date.now();

    const isEn = languageRef.current === 'English';
    if (closeReason === 'voice_dismiss' && conversationEnded) {
      finishGuestConversation(isEn, 'leave');
      return;
    }

    const followMsg = getTaxiCloseFollowUpMessage({ justBooked, closeReason, isEn });
    if (followMsg) {
      triggerFollowUpPrompt(followMsg, isEn);
      return;
    }

    setTimeout(() => {
      if (!isPinModalOpenRef.current && !isVideoCallOpenRef.current && !isTaxiModalOpenRef.current) {
        handleStartTalkRef.current?.({ silent: true });
      }
    }, 150);
  }, [setTaxiFlowStage, stopSpeaking, resetTranscript, finishGuestConversation, triggerFollowUpPrompt]);

  // Tự động bật mic khi mở màn hình robot (khi vừa vào)
  useEffect(() => {
    const timer = setTimeout(() => {
      if (
        !workflowTalkRef.current?.opening &&
        !isChatBlockedByWorkflowRef.current &&
        !isVideoCallOpenRef.current &&
        !isPinModalOpenRef.current &&
        !isListeningRef.current &&
        !isSpeakingRef.current &&
        !isSpeechActiveRef.current &&
        !isSpeechBusyRef?.current &&
        !isProcessingRef.current &&
        currentStateRef.current !== 'RT-05' &&
        !isStandby
      ) {
        handleStartTalkRef.current?.();
      }
    }, 700);

    return () => clearTimeout(timer);
  }, [isVideoCallOpen]);

  // Xử lý các lựa chọn đặt xe (Lựa chọn 1: Hotline tự gọi, Lựa chọn 2: Nhờ Concierge đặt giùm)
  const handleSelectTaxiSelfBooking = useCallback((spokenQuery = '') => {
    taxiCompletedRef.current = false;
    markRoomServiceCompleted(authenticatedRoom);
    setTaxiFlowStage(null);
    hasSpokenTaxiPromptRef.current = false;
    stopListening();
    resetTranscript();
    setTaxiModalInitialMode('self_booking');
    setIsTaxiModalOpen(true);
    isTaxiModalOpenRef.current = true;
    setIsFoodMenuOpen(false);
    setIsRoomServiceMenuOpen(false);
    const isEn = languageRef.current === 'English';
    const langCode = isEn ? 'en-US' : 'vi-VN';
    const msg = getTaxiSelfBookingAnnouncement(isEn);
    const turns = [];
    if (typeof spokenQuery === 'string' && spokenQuery.trim()) {
      turns.push({ role: 'user', content: spokenQuery.trim(), language: langCode });
    }
    turns.push({ role: 'assistant', content: msg, language: langCode, intent_action: 'book_taxi' });
    logLocalTurns(turns);
    setAiResponseText('');
    speak(msg, langCode);
  }, [speak, setTaxiFlowStage, stopListening, resetTranscript, authenticatedRoom, markRoomServiceCompleted, logLocalTurns]);

  const handleSelectTaxiConciergeBooking = useCallback((reply = '') => {
    const cleanReply = typeof reply === 'string' ? reply.trim() : '';
    setTaxiInitialRequest([taxiRequestContextRef.current, cleanReply].filter(Boolean).join('\n'));
    taxiCompletedRef.current = false;
    setTaxiFlowStage(null);
    hasSpokenTaxiPromptRef.current = false;
    stopListening();
    resetTranscript();
    const isEn = languageRef.current === 'English';
    const langCode = isEn ? 'en-US' : 'vi-VN';
    const promptMsg = isEn
      ? 'Please select a vehicle type or enter your passenger count on the screen.'
      : 'Vui lòng chọn loại xe hoặc nhập số khách trên màn hình.';
    const turns = [];
    if (cleanReply) turns.push({ role: 'user', content: cleanReply, language: langCode });
    turns.push({ role: 'assistant', content: promptMsg, language: langCode, intent_action: 'book_taxi' });
    logLocalTurns(turns);
    setAiResponseText('');
    setCurrentState('RT-02');
    setTaxiModalInitialMode('concierge_booking');
    setIsTaxiModalOpen(true);
    isTaxiModalOpenRef.current = true;
    setIsFoodMenuOpen(false);
    setIsRoomServiceMenuOpen(false);
  }, [setTaxiFlowStage, stopListening, resetTranscript, logLocalTurns]);

  const handleCancelTaxiFlow = useCallback((spokenQuery = '') => {
    setTaxiFlowStage(null);
    stopListening();
    resetTranscript();
    const isEn = languageRef.current === 'English';
    const langCode = isEn ? 'en-US' : 'vi-VN';
    const cancelMsg = isEn ? 'Taxi booking cancelled. How else may I help you?' : 'Dạ em đã hủy yêu cầu đặt xe. Quý khách cần em hỗ trợ gì thêm không ạ?';
    const turns = [];
    if (typeof spokenQuery === 'string' && spokenQuery.trim()) {
      turns.push({ role: 'user', content: spokenQuery.trim(), language: langCode });
    }
    turns.push({ role: 'assistant', content: cancelMsg, language: langCode, intent_action: 'cancel_taxi' });
    logLocalTurns(turns);
    setAiResponseText(cancelMsg);
    speak(cancelMsg, langCode, () => {
      setTimeout(() => handleStartTalkRef.current?.({ silent: true }), 120);
    });
  }, [speak, setTaxiFlowStage, stopListening, resetTranscript, logLocalTurns]);

  // Xử lý khi nhận được số phòng hợp lệ cho luồng đặt xe taxi (chỉ lưu phiên phòng sau khi nhập đúng mã PIN)
  const handleTaxiRoomProvided = useCallback((rawRoom, spokenQuery = '') => {
    const cleanRoom = String(rawRoom || '').trim();
    const isEn = languageRef.current === 'English';
    const langCode = isEn ? 'en-US' : 'vi-VN';
    if (cleanRoom && isValidHotelRoom(cleanRoom)) {
      setTaxiFlowStage(null);
      setPinModalRoomNumber(cleanRoom);
      setPinModalAction('book_taxi');
      setPinModalItems(isEn ? 'Taxi booking request' : 'Yêu cầu đặt xe taxi');
      setPinModalSuppressInitialSpeech(true);
      setIsPinModalOpen(true);
      isPinModalOpenRef.current = true;
      const msg = getRoomPinPrompt(cleanRoom, isEn);
      const turns = [];
      if (typeof spokenQuery === 'string' && spokenQuery.trim()) {
        turns.push({ role: 'user', content: spokenQuery.trim(), language: langCode });
      }
      turns.push({ role: 'assistant', content: msg, language: langCode, intent_action: 'book_taxi' });
      logLocalTurns(turns);
      setAiResponseText('');
      setCurrentState('RT-02');
      speak(msg, langCode);
    } else if (cleanRoom) {
      const msg = isEn
        ? 'Hotel rooms are from 301 to 310, and 401 to 410. Which room are you staying in?'
        : 'Dạ khách sạn hiện chỉ có các phòng từ 301 đến 310 và 401 đến 410. Quý khách vui lòng nói lại số phòng của mình ạ.';
      const turns = [];
      if (typeof spokenQuery === 'string' && spokenQuery.trim()) {
        turns.push({ role: 'user', content: spokenQuery.trim(), language: langCode });
      }
      turns.push({ role: 'assistant', content: msg, language: langCode, intent_action: 'book_taxi' });
      logLocalTurns(turns);
      setAiResponseText(msg);
      speak(msg, langCode, () => {
        setTimeout(() => handleStartTalkRef.current?.({ silent: true }), 120);
      });
    }
  }, [speak, setTaxiFlowStage, logLocalTurns]);

  // Kích hoạt luồng đặt xe taxi: kiểm tra session phòng, nếu chưa có thì hỏi số phòng qua giọng nói (KHÔNG hiện popup chọn phòng), nếu có rồi thì nói 2 option
  const handleTriggerTaxiBooking = useCallback((specifiedRoom = null, requestText = '', destination = null, fromChat = false) => {
    taxiRequestContextRef.current = requestText;
    taxiDestinationRef.current = destination;
    clearEmotionAssistance();
    const requested = typeof specifiedRoom === 'string' ? specifiedRoom.trim() : '';
    const cleanAuthRoom = authenticatedRoom ? String(authenticatedRoom).trim() : '';
    const currentRoom = requested || cleanAuthRoom;
    if (cleanAuthRoom) {
      if (!requested || requested === cleanAuthRoom) {
        if (destination) {
          handleSelectTaxiConciergeBooking();
          return;
        }
        // Đã trong session: không hỏi lại mã PIN, Robot thông báo 2 option bằng giọng nói
        setIsFoodMenuOpen(false);
        setIsRoomServiceMenuOpen(false);
        setIsMaintenanceMenuOpen(false);
        setIsBellmanMenuOpen(false);
        setIsTaxiModalOpen(false);
        isTaxiModalOpenRef.current = false;
        hasSpokenTaxiPromptRef.current = false;
        setTaxiFlowStage('choosing_option');
        const isEn = languageRef.current === 'English';
        const msg = getTaxiOptionsPrompt(authenticatedRoom, isEn);
        if (!fromChat) {
          logLocalTurns([{ role: 'assistant', content: msg, language: isEn ? 'en-US' : 'vi-VN', intent_action: 'book_taxi' }]);
        }
        setAiResponseText(msg);
        setCurrentState('RT-02');
        speak(msg, isEn ? 'en-US' : 'vi-VN', () => {
          setTimeout(() => handleStartTalkRef.current?.({ silent: true }), 120);
        });
        return;
      }
    }

    // Nếu chưa biết số phòng: Robot hỏi số phòng bằng giọng nói, TUYỆT ĐỐI KHÔNG mở popup chọn phòng
    if (!currentRoom) {
      setIsRoomPickerOpen(false);
      isRoomPickerOpenRef.current = false;
      setIsPinModalOpen(false);
      isPinModalOpenRef.current = false;
      setIsTaxiModalOpen(false);
      isTaxiModalOpenRef.current = false;
      hasSpokenTaxiPromptRef.current = false;
      setTaxiFlowStage('asking_room');
      const isEn = languageRef.current === 'English';
      const msg = isEn
        ? 'To assist with taxi booking, which room are you staying in?'
        : 'Dạ để hỗ trợ đặt xe taxi, quý khách đang ở phòng bao nhiêu ạ?';
      if (!fromChat) {
        logLocalTurns([{ role: 'assistant', content: msg, language: isEn ? 'en-US' : 'vi-VN', intent_action: 'book_taxi' }]);
      }
      setAiResponseText(msg);
      setCurrentState('RT-02');
      speak(msg, isEn ? 'en-US' : 'vi-VN', () => {
        setTimeout(() => handleStartTalkRef.current?.({ silent: true }), 120);
      });
      return;
    }

    // Đã có số phòng nhưng chưa xác thực mã PIN -> Mở PIN pad trực tiếp cho phòng đó (roomNumber đã có sẵn nên không hiện popup chọn phòng)
    setPinModalRoomNumber(currentRoom);
    setPinModalAction('book_taxi');
    setPinModalItems(languageRef.current === 'English' ? 'Taxi booking request' : 'Yêu cầu đặt xe taxi');
    setPinModalSuppressInitialSpeech(true);
    setIsPinModalOpen(true);
    isPinModalOpenRef.current = true;
    const isEn = languageRef.current === 'English';
    const msg = getRoomPinPrompt(currentRoom, isEn);
    if (!fromChat) {
      logLocalTurns([{ role: 'assistant', content: msg, language: isEn ? 'en-US' : 'vi-VN', intent_action: 'book_taxi' }]);
    }
    setAiResponseText('');
    setCurrentState('RT-02');
    speak(msg, isEn ? 'en-US' : 'vi-VN');
  }, [authenticatedRoom, speak, setTaxiFlowStage, clearEmotionAssistance, handleSelectTaxiConciergeBooking, logLocalTurns]);

  const presentBlockedGuestInput = ({ response, lang_code: langCode }) => {
    clearTimeout(processingSafetyTimerRef.current);
    clearTimeout(fillerTimerRef.current);
    clearRouteGuidanceTimers();
    stopListening();
    resetTranscript();
    clearEmotionAssistance();
    escort.discardPending();
    taxiOfferExpiresAtRef.current = 0;
    taxiDestinationRef.current = null;
    setTaxiFlowStage(null);
    setIsTaxiModalOpen(false);
    isTaxiModalOpenRef.current = false;
    setIsPinModalOpen(false);
    isPinModalOpenRef.current = false;
    setIsFoodMenuOpen(false);
    setIsRoomServiceMenuOpen(false);
    setIsBellmanMenuOpen(false);
    setIsMaintenanceMenuOpen(false);
    setIsAutoQrModalOpen(false);
    setNavigationDestinationKey(null);
    setActiveFacilityAd(null);
    isProcessingRef.current = false;
    setIsProcessing(false);
    setCurrentState('RT-02');
    setAiResponseText(response);
    speak(response, langCode);
  };
  // 2. Gửi tới Ollama RAG Backend
  const handleStopTalkAndProcess = async (userText, options = {}) => {
    const force = Boolean(options?.force);

    lastInteractionTimeRef.current = Date.now();
    if (isStandby) setStandbySource(null);

    if (force) {
      activeChatRequestIdRef.current += 1;
      if (chatAbortControllerRef.current) {
        try { chatAbortControllerRef.current.abort(); } catch (e) { }
        chatAbortControllerRef.current = null;
      }
      stopSpeaking();
      isSpeakingRef.current = false;
      isProcessingRef.current = false;
      setIsProcessing(false);
    } else if (isProcessingRef.current || isSpeakingRef.current || isSpeechActiveRef.current || isSpeaking) {
      return;
    }
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }

    if (isChatBlockedByWorkflowRef.current) {
      if (activeStep?.type !== 'CHOICE' && activeStep?.type !== 'LISTEN') {
        stopListening();
        resetTranscript();
      }
      isProcessingRef.current = false;
      setIsProcessing(false);
      return;
    }

    let query = (userText || transcript || '').trim();

    // Nếu RoomPickerModal đang mở và khách trả lời số phòng bằng giọng nói
    if (isRoomPickerOpenRef.current || isWaitingRoomForStatusQueryRef.current) {
      isRoomPickerOpenRef.current = false;
      isWaitingRoomForStatusQueryRef.current = false;
      setIsRoomPickerOpen(false);
      // Giữ nguyên câu khách nói (ví dụ: "301" hoặc "phòng 301") để Backend Session Memory phân giải đúng ý định
    }

    if (!query || query.length === 0) {
      if (currentState !== 'RT-05') {
        setCurrentState('RT-02');
      }
      return;
    }
    recordConversationActivity(null);

    // Bỏ qua giọng nói nếu đang mở menu dịch vụ, bảng đặt xe taxi hoặc bảng đánh giá (chỉ chọn tay / tự tắt)
    if (activeMenuTypeRef.current || isTaxiModalOpenRef.current || isFeedbackModalOpenRef.current) {
      stopListening();
      resetTranscript();
      isProcessingRef.current = false;
      setIsProcessing(false);
      return;
    }

    // Only screen locally when a client handler will consume the utterance without hitting /chat.
    const workflowTalk = workflowTalkRef.current;
    const guidanceStepRun = isWorkflowRunning ? stepRun : null;
    const prior = lobbyGuidanceRef.current;
    lobbyGuidanceRef.current = null;
    const serviceBusy = hasActiveServiceInteraction() || isUnhappyAssistanceOpen;
    const pendingGuidance = prior && prior.sessionId === sessionId && prior.stepRun === guidanceStepRun && !serviceBusy
      && prior.previous === (escort.atDestination ? escort.active : null) ? prior : null;
    const guidanceContext = pendingGuidance ? { stage: 'choice', destination: pendingGuidance.lookup.destination }
      : escort.context(patrolRunId, communicateStepId);
    const canHandleConversationIntent = guidanceContext.stage === 'request' && !escortInProgress && !hasActiveServiceInteraction()
      && Date.now() >= taxiOfferExpiresAtRef.current;
    const workflowEndIntent = canHandleConversationIntent && isWorkflowGuestTalking && workflowTalk && !workflowFarewellRef.current
      ? resolveGuestTalkIntent(query, workflowTalk.awaitingFollowUp)
      : null;
    const standaloneIntent = canHandleConversationIntent && !isWorkflowGuestTalking
      ? resolveGuestTalkIntent(query, followUpSessionRef.current === sessionId)
      : null;
    const needsInputCheck = Boolean(standaloneIntent) || shouldRunLocalInputCheck({
      hasTaxiFlow: Boolean(taxiFlowStageRef.current),
      isTaxiVoiceDismiss: false,
      isUnhappyAssistanceOpen,
      isWorkflowGuestTalking,
      workflowEndIntent,
    });
    if (needsInputCheck) {
      const checkId = ++activeChatRequestIdRef.current;
      isProcessingRef.current = true;
      setIsProcessing(true);
      let decision;
      try {
        decision = await checkGuestInput(query, sessionId, languageRef.current);
      } catch {
        const english = languageRef.current === 'English';
        decision = english
          ? { response: 'I could not process your request. Please try again.', lang_code: 'en-US' }
          : { response: 'Dạ, em chưa xử lý được yêu cầu. Quý khách vui lòng thử lại.', lang_code: 'vi-VN' };
      }
      if (checkId !== activeChatRequestIdRef.current) return;
      isProcessingRef.current = false;
      setIsProcessing(false);
      if (decision) {
        presentBlockedGuestInput(decision);
        return;
      }
    }

    if (!isWorkflowGuestTalking) followUpSessionRef.current = null;

    // Only finalized guest speech may answer the optional assistance question.
    // Service flows own their replies (room numbers, PINs and booking choices).
    if (isUnhappyAssistanceOpen && !hasActiveServiceInteraction()) {
      const assistanceIntent = assistanceReplyIntent(query);
      if (assistanceIntent) {
        stopListening();
        resetTranscript();
        if (assistanceIntent === 'confirm') await handleConfirmCallConcierge();
        else handleDismissUnhappyAssistance();
        return;
      }
      clearEmotionAssistance();
    }

    if (isWorkflowGuestTalking && workflowTalk && workflowTalkRef.current === workflowTalk) {
      workflowTalk.awaitingFollowUp = false;
      if (workflowEndIntent === 'ask') {
        stopListening();
        resetTranscript();
        if (currentState === 'RT-05' || isAutoQrModalOpenRef.current) {
          handleCloseDirectionsRef.current?.();
        } else {
          const isEn = languageRef.current === 'English';
          triggerFollowUpPrompt(isEn ? 'Of course.' : 'Dạ vâng ạ.', isEn);
        }
        return;
      }
      if (workflowEndIntent === 'feedback') {
        const exitPlan = guestTalkExit(activeWorkflow.steps, currentStepIndex, 'feedback', false);
        if (exitPlan.speech === 'invite') {
          finishWorkflowTalk('feedback');
        } else {
          openExplicitFeedback(languageRef.current === 'English', null, query);
        }
        return;
      }
      if (workflowEndIntent) {
        finishWorkflowTalk(workflowEndIntent);
        return;
      }
    }

    if (isPinModalOpenRef.current && isTaxiAction(pinModalAction)) {
      stopListening();
      resetTranscript();
      return;
    }

    const currentTaxiStage = taxiFlowStageRef.current;

    // 2. Nếu đang ở bước Robot hỏi số phòng để đặt xe taxi (không có popup chọn phòng)
    if (currentTaxiStage === 'asking_room') {
      stopListening();
      resetTranscript();
      const lowerQuery = query.toLowerCase().trim();
      if (isDismissVoiceIntent(lowerQuery) || /^(hủy|thôi|dừng|quay lại|cancel|close)/i.test(lowerQuery)) {
        handleCancelTaxiFlow(query);
        isProcessingRef.current = false;
        setIsProcessing(false);
        return;
      }

      const detectedRoom = extractSpokenRoomNumber(query);
      if (detectedRoom) {
        handleTaxiRoomProvided(detectedRoom, query);
      } else {
        const isEn = languageRef.current === 'English';
        const langCode = isEn ? 'en-US' : 'vi-VN';
        const msg = isEn
          ? "I didn't catch your room number. Could you please say your room number again, for example room 301?"
          : 'Dạ em chưa nghe rõ số phòng. Quý khách vui lòng nói lại số phòng, ví dụ như phòng 301 ạ?';
        logLocalTurns([
          { role: 'user', content: query, language: langCode },
          { role: 'assistant', content: msg, language: langCode, intent_action: 'book_taxi' },
        ]);
        setAiResponseText(msg);
        speak(msg, langCode, () => {
          setTimeout(() => handleStartTalkRef.current?.({ silent: true }), 120);
        });
      }
      isProcessingRef.current = false;
      setIsProcessing(false);
      return;
    }

    // 3. Nếu đang ở bước Robot nói 2 option đặt xe và lắng nghe khách chọn
    if (currentTaxiStage === 'choosing_option') {
      stopListening();
      resetTranscript();
      const lowerQuery = query.toLowerCase().trim();
      if (isSelfBookingVoiceIntent(lowerQuery)) {
        handleSelectTaxiSelfBooking(query);
        isProcessingRef.current = false;
        setIsProcessing(false);
        return;
      }
      if (isConciergeVoiceIntent(lowerQuery)) {
        handleSelectTaxiConciergeBooking(query);
        isProcessingRef.current = false;
        setIsProcessing(false);
        return;
      }
      if (isDismissVoiceIntent(lowerQuery) || /^(hủy|thôi|dừng|quay lại|cancel|close)/i.test(lowerQuery)) {
        handleCancelTaxiFlow(query);
        isProcessingRef.current = false;
        setIsProcessing(false);
        return;
      }
      const isEn = languageRef.current === 'English';
      const langCode = isEn ? 'en-US' : 'vi-VN';
      const retryMsg = getTaxiOptionsPrompt(null, isEn);
      logLocalTurns([
        { role: 'user', content: query, language: langCode },
        { role: 'assistant', content: retryMsg, language: langCode, intent_action: 'book_taxi' },
      ]);
      setAiResponseText(retryMsg);
      speak(retryMsg, langCode, () => {
        setTimeout(() => handleStartTalkRef.current?.({ silent: true }), 120);
      });
      isProcessingRef.current = false;
      setIsProcessing(false);
      return;
    }

    playEarcon('chime');

    const currentChatId = ++activeChatRequestIdRef.current;
    if (chatAbortControllerRef.current) {
      try { chatAbortControllerRef.current.abort(); } catch (e) { }
      chatAbortControllerRef.current = null;
    }
    chatAbortControllerRef.current = new AbortController();
    const chatSignal = chatAbortControllerRef.current.signal;

    clearRouteGuidanceTimers();

    stopSpeaking();
    setAiResponseText('');

    isProcessingRef.current = true;
    setIsProcessing(true);

    // Allow the HTTP request to finish or report its own timeout first.
    if (processingSafetyTimerRef.current) clearTimeout(processingSafetyTimerRef.current);
    processingSafetyTimerRef.current = setTimeout(() => {
      if (isProcessingRef.current && currentChatId === activeChatRequestIdRef.current) {
        console.warn('[SafetyTimeout] Auto-unlocking stuck chat processing state');
        activeChatRequestIdRef.current += 1;
        if (chatAbortControllerRef.current) {
          try { chatAbortControllerRef.current.abort(); } catch (e) { }
          chatAbortControllerRef.current = null;
        }
        clearRouteGuidanceTimers();
        stopSpeaking();
        isProcessingRef.current = false;
        setIsProcessing(false);
        if (!isSpeaking) {
          setCurrentState((prev) => (prev === 'RT-04' ? 'RT-02' : prev));
        }
      }
    }, CHAT_REQUEST_TIMEOUT_MS + 10_000);

    stopListening();
    resetTranscript();

    const lowerQuery = query.toLowerCase();

    // Xử lý đóng bản đồ chỉ đường RT-05 / Modal QR bằng giọng nói khi khách nói "ok tôi đã nhớ" / "cảm ơn"
    const isConversationEnd = isNoFurtherHelpOrThankYou(query);
    const awaitingTaxiConfirmation = Date.now() < taxiOfferExpiresAtRef.current;
    taxiOfferExpiresAtRef.current = 0;
    if (!standaloneIntent && !isConversationEnd && (currentState === 'RT-05' || isAutoQrModalOpen || isAutoQrModalOpenRef.current)) {
      const isDismissDirectionsPhrase = [
        'đã nhớ', 'nhớ rồi', 'tôi nhớ', 'ok tôi', 'hiểu rồi', 'tôi hiểu',
        'cảm ơn', 'cảm ơn em', 'cảm ơn robot', 'cảm ơn nhiều', 'thank', 'thanks', 'thank you',
        'xong rồi', 'được rồi', 'biết rồi', 'ok rora', 'ok robot', 'ok em', 'dạ rồi', 'đóng',
        'ok tôi đã nhớ', 'tôi đã nhớ', 'ok đã nhớ', 'ok cảm ơn', 'dạ cảm ơn',
        'đã rõ', 'rõ rồi', 'mình nhớ rồi', 'mình hiểu rồi', 'mình đã nhớ', 'ok rùi',
        'got it', 'i got it', 'i understand', 'i remember'
      ].some((k) => lowerQuery.includes(k));

      if (isDismissDirectionsPhrase) {
        clearRouteGuidanceTimers();
        setNavigationStep(1);
        setNavigationDestinationKey(null);

        // Chuyển ngay về khuôn mặt Robot để đóng bản đồ tức thì
        setCurrentState('RT-02');

        const isEn = language === 'English' || /^(thank|thanks|i got it|ok|got it)/i.test(lowerQuery);
        const ackText = isEn
          ? 'You are welcome! How may I assist you further?'
          : 'Dạ vâng, em có thể hỗ trợ gì thêm cho quý khách ạ?';

        stopSpeaking();
        stopListening();
        resetTranscript();
        isProcessingRef.current = false;
        setIsProcessing(false);
        logLocalTurns([{ role: 'user', content: query, language: isEn ? 'en-US' : 'vi-VN' }]);
        triggerFollowUpPrompt(ackText, isEn);
        return;
      }
    }

    if (standaloneIntent === 'feedback') {
      const isEn = language === 'English' || /\b(feedback|rate|rating|review|survey)\b/i.test(lowerQuery);
      openExplicitFeedback(isEn, null, query);
      return;
    }

    if (standaloneIntent) {
      clearRouteGuidanceTimers();

      setIsAutoQrModalOpen(false);
      setQrCountdown(null);
      setNavigationDestinationKey(null);
      setCurrentState('RT-02');
      stopSpeaking();
      stopListening();
      resetTranscript();
      isProcessingRef.current = false;
      setIsProcessing(false);

      const isEn = language === 'English' || /^(no\b|nope|thanks|thank|bye|all good|that|nothing|i'm good|im good|do not|don't)/i.test(lowerQuery.trim());
      if (standaloneIntent === 'ask') {
        logLocalTurns([{ role: 'user', content: query, language: isEn ? 'en-US' : 'vi-VN' }]);
        triggerFollowUpPrompt(isEn ? 'Of course.' : 'Dạ vâng ạ.', isEn);
      } else {
        finishGuestConversation(isEn, standaloneIntent, query);
      }
      return;
    }

    // FAST-PATH: Phân biệt rõ ràng giữa ý định TRA CỨU TIẾN ĐỘ / TRẠNG THÁI (query_order_status) và ý định ĐẶT MÓN / ĐẶT DỊCH VỤ (order/service)
    const hasExplicitOrderVerb = /đặt|gọi|order|xin|muốn đặt|cần đặt|muốn gọi|cần gọi|đặt thêm|thêm dịch vụ|yêu cầu dịch vụ/i.test(lowerQuery);
    const hasRealStatusKeyword = /tiến độ|trạng thái|xong chưa|nấu xong|làm xong|dọn xong|dọn tới|dọn đến|nấu tới|làm tới|khi nào có|bao giờ có|tới đâu|đến đâu|kiểm tra đơn|kiểm tra món|tình trạng món|tình trạng dọn|tiến độ dọn|khăn tắm mang lên|mang lên chưa|giao chưa|tới phòng chưa|đến phòng chưa|lên phòng chưa|đã tới phòng|đã đến phòng|tới chưa|đến chưa|lên chưa|mang tới chưa|giao tới chưa|có chưa|đã có|tình trạng dịch vụ|tiến độ dịch vụ/i.test(lowerQuery);
    const isStatusQueryPrompt = hasRealStatusKeyword && (!hasExplicitOrderVerb || /chưa|tới đâu|đến đâu|tiến độ|trạng thái|xong chưa/i.test(lowerQuery));
    const isOrderIntent = !isStatusQueryPrompt && /đặt món|gọi món|order|chọn món|thực đơn|menu|muốn ăn|đặt đồ ăn|gọi đồ ăn|đặt dịch vụ|thêm dịch vụ/i.test(lowerQuery);

    // Trích xuất số phòng trực tiếp từ giọng nói (hỗ trợ cả chữ số và số nói tiếng Việt)
    const rawSpokenRoom = extractSpokenRoomNumber(query);
    const spokenRoomDetected = (rawSpokenRoom && isValidHotelRoom(rawSpokenRoom)) ? rawSpokenRoom : null;
    // Chỉ gửi số phòng khách vừa nói hoặc số phòng đã xác thực PIN — KHÔNG gửi số phòng chưa xác thực còn sót lại
    const effectiveRoomNumber = spokenRoomDetected || (isValidHotelRoom(authenticatedRoom) ? authenticatedRoom : null);

    // SINGLE SOURCE OF TRUTH: Không mở Modal UI trước khi Backend phản hồi để tránh tranh chấp Regex
    // Backend (concierge_graph / scenario_service) sẽ phân loại ý định chính xác và trả về trigger_menu hoặc action.
    const isAnsweringRoomForStatus = isWaitingRoomForStatusQueryRef.current || isRoomPickerOpenRef.current;
    const shouldBlockRouteGuidance = isStatusQueryPrompt || isAnsweringRoomForStatus;

    const hasEscortAccount = isRobot && Boolean(getStoredToken());
    const canInterpret = hasEscortAccount && !serviceBusy && !awaitingTaxiConfirmation && !shouldBlockRouteGuidance;
    const stillWaiting = !escort.atDestination || await escort.arrivalTurn(true, chatSignal);
    if (currentChatId !== activeChatRequestIdRef.current || chatSignal.aborted) return;
    const guidanceIntent = canInterpret && stillWaiting
      ? await interpretEscortTurn(query, { ...guidanceContext, signal: chatSignal }) : escortIntent(query);
    if (currentChatId !== activeChatRequestIdRef.current || chatSignal.aborted) return;
    const guidanceMode = pendingGuidance && guidanceIntent.mode;
    const destinationPrompt = guidanceIntent.lookup?.destination
      ? `dẫn đường ${query}` : query;
    const fastDestKey = shouldBlockRouteGuidance ? null : guidanceMode === 'map' ? pendingGuidance.key
      : matchCustomDestination(destinationPrompt, guestMapConfig)
      || lobbyDestinationKey(guidanceIntent, guestMap.destinations)
      || detectDestinationPoi(destinationPrompt, activeRoomNumber);
    const fastDestination = routeDestination(fastDestKey, false);
    // Chờ backend phản hồi để mở RT-05 đồng thời với câu nói hướng dẫn (không hiện map rỗng im lặng)
    setCurrentState('RT-04');

    // Nhận diện nhanh ngôn ngữ câu hỏi (Bilingual VI/EN)
    const isEnQuery = guidanceMode ? pendingGuidance.en : guidanceContext.stage === 'confirm' && guidanceIntent.reply
      ? guidanceContext.en : guidanceIntent.language
      ? guidanceIntent.language === 'en'
      : languageRef.current === 'English' || (!isWorkflowGuestTalking &&
        /\b(where|what|when|how|who|why|which|is|are|the|room|hotel|breakfast|pool|gym|wifi|can|could|please|help|check|out|in|service)\b/i.test(query));
    const fillerLang = isEnQuery ? 'en-US' : 'vi-VN';
    const isCurrentTurn = () => currentChatId === activeChatRequestIdRef.current &&
      !chatSignal.aborted && !isChatBlockedByWorkflowRef.current;
    if (fillerTimerRef.current) clearTimeout(fillerTimerRef.current);

    const canLeavePatrol = !patrolRunId || activeStep?.params?.escort_route_step_id !== null || escortInProgress;
    const canOfferEscort = hasEscortAccount && canLeavePatrol && !shouldBlockRouteGuidance && !serviceBusy;
    const escortUnavailableMessage = () => {
      if (!hasEscortAccount) return escortSignInMessage(isEnQuery);
      if (!canLeavePatrol) return isEnQuery ? 'Guidance is disabled for this patrol step.'
        : 'Dạ, bước trò chuyện này chưa nối cổng Dẫn đường về tuyến đang chạy ạ.';
      return isEnQuery ? 'I cannot guide you there right now.' : 'Dạ, hiện em chưa thể dẫn quý khách tới đó ạ.';
    };
    const restroomLookup = canOfferEscort && escort.lookupRestroom(guidanceIntent, fastDestKey);
    const presentEscortResponse = (guidance, voiceLanguage) => {
      recordConversationActivity(guidance.activity || null);
      logLocalTurns([
        { role: 'user', content: query, language: voiceLanguage },
        { role: 'assistant', content: guidance.message, language: voiceLanguage, intent_action: 'show_map' },
      ]);
      clearTimeout(fillerTimerRef.current);
      clearTimeout(processingSafetyTimerRef.current);
      isProcessingRef.current = false;
      setIsProcessing(false);
      setNavigationDestinationKey(null);
      setIsAutoQrModalOpen(false);
      setCurrentState('RT-02');
      const isConfirmation = guidance.activity === 'GUIDANCE_CONFIRMATION';
      setAiResponseText(isConfirmation ? '' : guidance.message);
      if (guidance.spoken) return;
      const turnIsCurrent = () => currentChatId === activeChatRequestIdRef.current && !chatSignal.aborted;
      const listenForReply = async () => {
        if (escort.atDestination && !await escort.arrivalTurn(false)) return;
        if (!guidance.listen || !turnIsCurrent()) return;
        setTimeout(() => {
          if (turnIsCurrent()) {
            handleStartTalkRef.current?.({ silent: true, language: voiceLanguage, keepReplyText: isConfirmation });
          }
        }, 120);
      };
      speak(guidance.message, voiceLanguage, (error) => {
        if (!turnIsCurrent()) return;
        if (error && isConfirmation) {
          console.warn('Escort confirmation audio failed:', error.code || error.name);
          if (error.name !== 'NotAllowedError') {
            const shortPrompt = voiceLanguage === 'en-US' ? 'Please say confirm or cancel.' : 'Vui lòng nói xác nhận hoặc hủy ạ.';
            speak(shortPrompt, { language: voiceLanguage, timeoutMs: 5000, onEnd: listenForReply });
            return;
          }
        }
        listenForReply();
      });
    };
    const offerLobbyGuidance = (key, lookup, en) => {
      escort.discardPending();
      lobbyGuidanceRef.current = {
        key, lookup, en, sessionId, stepRun: guidanceStepRun,
        previous: escort.atDestination ? escort.active : null
      };
      presentEscortResponse({
        message: en ? 'Would you like to see the map, or shall I walk with you?'
          : 'Quý khách muốn xem bản đồ hay muốn em đi cùng ạ?',
        listen: true,
      }, en ? 'en-US' : 'vi-VN');
    };

    try {
      if (!stillWaiting) {
        escort.discardPending();
        presentEscortResponse({
          message: isEnQuery ? 'I could not extend the stop. Please ask me again once I have stopped.'
            : 'Dạ, em chưa giữ được lượt chờ. Quý khách hỏi lại khi em dừng nhé.'
        }, fillerLang);
        return;
      }
      if (guidanceIntent.blocked) {
        presentBlockedGuestInput(await checkGuestInput(query, sessionId, languageRef.current, chatSignal)
          || { response: isEnQuery ? 'Please rephrase your request.' : 'Quý khách vui lòng nói lại yêu cầu ạ.', lang_code: fillerLang });
        return;
      }
      if (guidanceIntent.clarify === 'choice' && pendingGuidance) {
        offerLobbyGuidance(pendingGuidance.key, pendingGuidance.lookup, pendingGuidance.en);
        return;
      }
      if (guidanceIntent.askDestination || guidanceIntent.clarify === 'destination') {
        presentEscortResponse(escort.askDestination(isEnQuery, patrolRunId, communicateStepId), fillerLang);
        return;
      }
      if (guidanceMode === 'map' && !fastDestination) {
        presentEscortResponse({
          message: isEnQuery ? 'Directions to that destination are unavailable right now.'
            : 'Dạ, hiện em chưa mở được bản đồ tới điểm đó ạ.'
        }, fillerLang);
        return;
      }
      if (guidanceMode === 'cancel') {
        presentEscortResponse({ message: isEnQuery ? 'I have cancelled the guidance request.' : 'Dạ, em đã hủy yêu cầu chỉ đường ạ.' }, fillerLang);
        return;
      }
      if (guidanceMode === 'escort') {
        const guidance = canOfferEscort && await escort.resolveWaypoint(pendingGuidance.lookup, {
          en: isEnQuery, signal: chatSignal, patrolRunId, communicateStepId,
        });
        if (currentChatId !== activeChatRequestIdRef.current || chatSignal.aborted) return;
        presentEscortResponse(guidance || { message: escortUnavailableMessage() }, fillerLang);
        return;
      }

      const canChooseDestination = !escortInProgress || escort.atDestination;
      const mapKey = guidanceMode === 'map' ? pendingGuidance.key
        : canChooseDestination && !awaitingTaxiConfirmation && crossFloorMapKey(guidanceIntent, fastDestination);
      const lobbyLookup = canChooseDestination && !shouldBlockRouteGuidance && lobbyEscortLookup(guidanceIntent, fastDestination);
      const wantsWaypointEscort = !shouldBlockRouteGuidance && guidanceIntent.requestsEscort && Boolean(guidanceIntent.lookup?.destination);
      const localGuidanceRequest = mapKey || lobbyLookup || wantsWaypointEscort || (canOfferEscort && (restroomLookup
        || (guidanceIntent.lookup && (guidanceIntent.requestsEscort || !guidanceIntent.lookup.destination))));
      let allowLocalEscort = true;
      if (!guidanceMode && localGuidanceRequest && !needsInputCheck && !awaitingTaxiConfirmation) {
        try {
          const decision = await checkGuestInput(query, sessionId, languageRef.current, chatSignal);
          if (currentChatId !== activeChatRequestIdRef.current || chatSignal.aborted) return;
          if (decision) {
            presentBlockedGuestInput(decision);
            return;
          }
        } catch {
          if (currentChatId !== activeChatRequestIdRef.current || chatSignal.aborted) return;
          if (mapKey || lobbyLookup || wantsWaypointEscort) {
            presentEscortResponse({
              message: isEnQuery ? 'I could not check your guidance request. Please try again.'
                : 'Dạ, em chưa kiểm tra được yêu cầu chỉ đường. Quý khách vui lòng thử lại ạ.'
            }, fillerLang);
            return;
          }
          allowLocalEscort = false;
        }
      }
      if (!guidanceMode && !mapKey && !guidanceIntent.reply && !awaitingTaxiConfirmation
        && (lobbyLookup || (canChooseDestination && wantsWaypointEscort && canOfferEscort && !fastDestination))) {
        offerLobbyGuidance(fastDestKey, { ...lobbyLookup, ...guidanceIntent.lookup, ...restroomLookup }, isEnQuery);
        return;
      }
      if (!guidanceMode && !mapKey && wantsWaypointEscort && !canOfferEscort && !awaitingTaxiConfirmation) {
        presentEscortResponse({ message: escortUnavailableMessage() }, fillerLang);
        return;
      }
      if (!guidanceMode && !mapKey && allowLocalEscort && canOfferEscort && !awaitingTaxiConfirmation) {
        const guidance = await escort.consume(query, {
          en: isEnQuery, hotelDestination: fastDestination, restroomLookup, signal: chatSignal, patrolRunId, communicateStepId,
          escortSettings: activeStep?.params, intent: guidanceIntent,
        });
        if (currentChatId !== activeChatRequestIdRef.current || chatSignal.aborted) return;
        if (guidance) {
          presentEscortResponse(guidance, fillerLang);
          return;
        }
      }
      // Gửi toàn bộ truy vấn tới RAG Backend duy nhất (Single Source of Truth)
      const withWait = createReplyWait({
        language: fillerLang,
        timerRef: fillerTimerRef,
        isCurrent: isCurrentTurn,
        signal: chatSignal,
        speak,
        stop: stopSpeaking,
      });
      const chatRes = mapKey ? {
        action: 'show_map', destination_key: mapKey, lang_code: fillerLang,
        response: routeDestination(mapKey, isEnQuery)?.step1Text || '',
      } : await withWait(sendChatPrompt(
        query,
        null,
        "auto",
        guestEmotion,
        sessionId,
        effectiveRoomNumber,
        chatSignal,
        {
          ageGroup: needsRecommendations ? recommendationAge : isWorkflowRunning ? 'unknown' : guestAgeGroup,
          gender: needsRecommendations ? recommendationGender : isWorkflowRunning ? 'unknown' : guestGender,
          preferredLanguage: languageRef.current,
        }
      ), { chat: true });

      if (!isCurrentTurn() || chatRes?.aborted) return;

      if (chatRes.action === 'guest_input_blocked') {
        presentBlockedGuestInput(chatRes);
        return;
      }

      const catalogKey = [chatRes.destination_key, fastDestKey].find((key) => routeDestination(key, false));
      const catalogDestination = routeDestination(catalogKey, false);
      const canUseWayfindingReply = !mapKey && !guidanceMode && !shouldBlockRouteGuidance && !awaitingTaxiConfirmation && !blocksVoiceWayfinding(chatRes);
      const catalogLookup = canUseWayfindingReply && groundFloorEscortLookup(guidanceIntent, chatRes, catalogDestination);
      const restroomFromReply = canUseWayfindingReply && canOfferEscort
        && (restroomLookup || (chatRes.destination_key && escort.lookupRestroom(guidanceIntent, catalogKey)));
      if (canChooseDestination && catalogLookup) {
        const english = guidanceIntent.language ? isEnQuery
          : chatRes.lang_code ? chatRes.lang_code.startsWith('en') : isEnQuery;
        offerLobbyGuidance(catalogKey, { ...catalogLookup, ...guidanceIntent.lookup, ...restroomFromReply }, english);
        return;
      }
      if (restroomFromReply && !patrolRunId) {
        const english = chatRes.lang_code ? chatRes.lang_code.startsWith('en') : isEnQuery;
        const guidance = await escort.resolveWaypoint(restroomFromReply, { en: english, signal: chatSignal, patrolRunId });
        if (currentChatId !== activeChatRequestIdRef.current || chatSignal.aborted) return;
        presentEscortResponse(guidance || {
          message: english ? 'I cannot guide you to a restroom right now.'
            : 'Dạ, hiện em chưa thể dẫn quý khách tới nhà vệ sinh ạ.',
        }, english ? 'en-US' : 'vi-VN');
        return;
      }

      // The client may already have a verified room before the AI session does.
      // Execute verified service requests directly before speaking instead of popping PIN again or falling back to Concierge Live Call.
      const pendingAction = chatRes.pending_service_action || chatRes.action || 'room_service';
      const pendingRoom = chatRes.target_room_number || chatRes.room_number || chatRes.current_room_number || spokenRoomDetected || authenticatedRoom || activeRoomNumber || '';
      const hasAuthRoomPre = authenticatedRoom && String(authenticatedRoom).trim();
      const isSameAuthRoomPre = hasAuthRoomPre && (!pendingRoom || String(pendingRoom).trim() === String(authenticatedRoom).trim());
      let roomServiceSubmitted = false;
      if (
        chatRes.require_room_pin &&
        isSameAuthRoomPre &&
        !['taxi', 'book_taxi', 'taxi_booking', 'query_order_status', 'query_service_status', 'query_taxi_status', 'query_maintenance_status'].includes(pendingAction)
      ) {
        const english = chatRes.detected_language === 'English';
        recordConversationActivity('REQUESTING');
        try {
          const items = chatRes.pending_service_items || query;
          const dispatched = await dispatchVerifiedServiceRequest({
            action: pendingAction,
            catalogMatch: chatRes.catalog_match,
            roomNumber: String(authenticatedRoom).trim(),
            sessionId,
            itemsText: items,
            isEn: english,
            source: 'HCRobot Voice AI (Session Authenticated)',
          });
          if (currentChatId === activeChatRequestIdRef.current) {
            recordConversationActivity('REQUEST_SENT');
            markRoomServiceCompleted(authenticatedRoom);
          }
          chatRes.ticket_code = dispatched.ticketCode || chatRes.ticket_code;
          roomServiceSubmitted = true;
          chatRes.response = appendFollowUpQuestion(dispatched.spokenMessage, english);
        } catch (error) {
          if (currentChatId === activeChatRequestIdRef.current) recordConversationActivity('REQUEST_FAILED');
          chatRes.response = error?.code === 'catalog_changed' ? catalogChangedMessage(english) : english
            ? 'Could not submit your request right now. Please try again.'
            : 'Chưa gửi được yêu cầu vào hệ thống. Quý khách vui lòng thử lại ạ.';
        }
        chatRes.require_room_pin = false;
        chatRes.audio_base64 = null;
        if (currentChatId !== activeChatRequestIdRef.current) return;
      }

      const executeMainResponse = async () => {
        if (currentChatId !== activeChatRequestIdRef.current || isChatBlockedByWorkflowRef.current) return;
        if (isSameAuthRoomPre && chatRes.ticket_code && isServiceCompletionAction(chatRes)) {
          markRoomServiceCompleted(authenticatedRoom);
          roomServiceSubmitted = true;
        }

        // Keep the same loading view through chat, service dispatch, the wait cue
        // and audio preparation. Release it on playback or a different UI handoff.
        const finishProcessing = () => {
          isProcessingRef.current = false;
          setIsProcessing(false);
          setCurrentState(prev => prev === 'RT-04' ? 'RT-02' : prev);
          clearTimeout(processingSafetyTimerRef.current);
          processingSafetyTimerRef.current = null;
        };

        if (chatRes.action === 'show_feedback' || chatRes.trigger_menu === 'feedback') {
          finishProcessing();
          if (isWorkflowGuestTalking && workflowTalkRef.current) {
            const exitPlan = guestTalkExit(activeWorkflow.steps, currentStepIndex, 'feedback', true);
            if (exitPlan.speech === 'invite') {
              finishWorkflowTalk('feedback');
              return;
            }
          }
          const isEnFb = (chatRes.lang_code || '').startsWith('en') || chatRes.detected_language === 'English';
          openExplicitFeedback(isEnFb, chatRes.response || null);
          return;
        }

        setActiveFacilityAd(chatRes?.advertisement?.media_url ? chatRes.advertisement : null);
        if (chatRes?.advertisement?.media_url || (
          chatRes?.response?.trim() && /\b(goi y|de xuat|recommend(?:ation|ations)?|suggest)\b/.test(foldText(query)) &&
          !chatRes.require_room_pin && !chatRes.trigger_menu
        )) {
          recordConversationActivity('RECOMMENDING');
        }

        const detectedLang = chatRes.detected_language || languageRef.current || 'Tiếng Việt';
        const langCode = chatRes.lang_code || (detectedLang === 'English' ? 'en-US' : 'vi-VN');
        const isEnResp = langCode === 'en-US' || detectedLang === 'English';
        let replyText = chatRes.response || 'Dạ, tôi đã ghi nhận yêu cầu của quý khách.';
        if (chatRes.await_taxi_confirmation) taxiOfferExpiresAtRef.current = Date.now() + 90_000;
        if (chatRes.require_room_pin && !chatRes.missing_room_number) {
          const pinPrompt = getRoomPinPrompt(chatRes.target_room_number, isEnResp);
          if (replyText !== pinPrompt) {
            chatRes.audio_base64 = null;
            chatRes.speech_audio = null;
          }
          replyText = pinPrompt;
        }
        const isFoodModalAction =
          chatRes.action === 'room_service' &&
          !chatRes.catalog_match &&
          !chatRes.missing_room_number &&
          chatRes.pending_service_action !== 'amenity_order' &&
          !isStatusQueryPrompt &&
          hasFoodMenuIntent(query);
        const willOpenMenuModal =
          Boolean(chatRes.trigger_menu) ||
          ['housekeeping', 'laundry', 'show_facilities', 'book_taxi', 'taxi', 'taxi_booking'].includes(chatRes.action) ||
          ['book_taxi', 'taxi', 'taxi_booking'].includes(chatRes.pending_service_action) ||
          isFoodModalAction;
        const wasRequestCompleted = roomServiceSubmitted || isCompletedRequestResponse(chatRes, { willOpenModal: willOpenMenuModal });
        // The backend already finalized the wording used for its audio cache.
        // Append a local follow-up only when we supply the reply ourselves.
        const hasServerWording = chatRes.speech_audio?.text === replyText;
        if (wasRequestCompleted && !hasServerWording && !hasFollowUpPromptText(replyText)) {
          replyText = appendFollowUpQuestion(replyText, isEnResp);
          chatRes.audio_base64 = null; // Re-synthesize cleanly with the appended follow-up question
        }

        const isNotCheckedInReply =
          chatRes.destination_key === 'front_desk' &&
          !chatRes.require_room_pin &&
          !chatRes.room_number &&
          !chatRes.target_room_number;
        const updatedRoom = isNotCheckedInReply
          ? null
          : (isValidHotelRoom(chatRes.target_room_number) ? chatRes.target_room_number : null) ||
          (isValidHotelRoom(chatRes.room_number) ? chatRes.room_number : null) ||
          (isValidHotelRoom(chatRes.current_room_number) ? chatRes.current_room_number : null) ||
          spokenRoomDetected;
        if (isNotCheckedInReply) {
          setActiveRoomNumber(authenticatedRoom || null);
        } else if (updatedRoom) {
          setActiveRoomNumber(updatedRoom);
        } else if (!authenticatedRoom) {
          setActiveRoomNumber(null);
        }
        const isStatusAction = chatRes.action === 'query_order_status';
        const isAskRoomQuestion = chatRes.missing_room_number || /ở phòng bao nhiêu|xin số phòng|cho rora biết mình đang ở phòng|room number so i can check/i.test(replyText);

        if ((isStatusAction || (isAskRoomQuestion && isStatusQueryPrompt)) && !isOrderIntent) {
          setIsFoodMenuOpen(false);
          setIsRoomServiceMenuOpen(false);
          setIsFacilitiesModalOpen(false);
          if (updatedRoom) {
            setActiveRoomNumber(updatedRoom);
          }
          const isHousekeepingQuery = /dọn|don|buồng|buong|khăn|khan|gối|goi|chăn|chan|massage|mát xa|mat xa|spa|giặt|giat|dịch vụ|dich vu|room service|buồng phòng/i.test(lowerQuery);
          const isFoodQuery = /món|mon|món ăn|mon an|bếp|bep|nấu|nau|uống|uong|đồ ăn|do an|cơm|com|phở|pho|pizza/i.test(lowerQuery);
          const isTaxiQuery = /taxi|xe|đưa đón|dua don|chuyến xe|cuốc xe/i.test(lowerQuery);
          const isBellQuery = /hành lý|hành lí|hanh ly|hanh li|vali|luggage|suitcase|\bbags?\b|bellman/i.test(lowerQuery);
          let detectedQueryType = chatRes.status_query_type;
          if (!detectedQueryType) {
            if (isBellQuery) detectedQueryType = 'bellman';
            else if (isTaxiQuery) detectedQueryType = 'taxi';
            else if (isHousekeepingQuery && !isFoodQuery) detectedQueryType = 'service';
            else if (isFoodQuery && !isHousekeepingQuery) detectedQueryType = 'food';
            else detectedQueryType = 'general';
          }
          updateStatusQueryType(detectedQueryType);
          const isTaxiIntent = isTaxiQuery || ['book_taxi', 'taxi', 'taxi_booking'].includes(chatRes.action) || ['book_taxi', 'taxi', 'taxi_booking'].includes(chatRes.pending_service_action);
          const shouldAskRoom = !isTaxiIntent && (chatRes.missing_room_number || isAskRoomQuestion) && !activeRoomNumber && !updatedRoom;
          if (shouldAskRoom) {
            isWaitingRoomForStatusQueryRef.current = true;
            isRoomPickerOpenRef.current = true;
            setIsRoomPickerOpen(true);
          } else {
            isWaitingRoomForStatusQueryRef.current = false;
            isRoomPickerOpenRef.current = false;
            setIsRoomPickerOpen(false);
          }
        } else if (updatedRoom && !chatRes.require_room_pin && !['book_taxi', 'taxi', 'taxi_booking'].includes(chatRes.action) && !['book_taxi', 'taxi', 'taxi_booking'].includes(chatRes.pending_service_action)) {
          isWaitingRoomForStatusQueryRef.current = false;
          setActiveRoomNumber(updatedRoom);
        }

        setLanguage(detectedLang);
        languageRef.current = detectedLang;

        // Tự động mở video call nếu nhận diện ý định gọi nhân viên
        if (canOpenVoiceVideoCall(chatRes, Boolean(taxiFlowStageRef.current || isTaxiModalOpenRef.current || (isPinModalOpenRef.current && isTaxiAction(pinModalAction))))) {
          stopSpeaking();
          stopListening();
          resetTranscript();
          const backendTicket = chatRes.ticket_code || chatRes.support_session_id;
          if (backendTicket && String(backendTicket).trim()) {
            finishProcessing();
            const canonicalCode = String(backendTicket).trim();
            setVideoCallSessionId(canonicalCode);
            setVideoCallTicketCode(canonicalCode);
            isVideoCallOpenRef.current = true;
            setIsVideoCallOpen(true);
            return;
          }
          // Fallback: nếu backend chưa tạo được SupportRequest (vd lỗi DB/cache/stream), chủ động tạo qua API chuẩn giống nút bấm trực tiếp
          (async () => {
            try {
              const roomLoc = updatedRoom ? `Phòng ${updatedRoom}` : 'Sảnh Robot';
              const req = await createConciergeRequest({
                title: 'Khách yêu cầu gọi nhân viên qua Robot',
                room_number: updatedRoom || 'Main Lobby Robot',
                guest_name: updatedRoom ? `Guest (Room ${updatedRoom})` : 'Khách tại Sảnh',
                description: query || `Kết nối Live Call từ giọng nói tại ${roomLoc}.`,
                robot_id: activeRobotId,
                notify: true,
              });
              const canonicalCode = req?.ticket_code || req?.id || `CCG-${Date.now()}`;
              setVideoCallSessionId(canonicalCode);
              setVideoCallTicketCode(req?.ticket_code || canonicalCode);
            } catch {
              const fallbackCode = `CCG-${Date.now()}`;
              setVideoCallSessionId(fallbackCode);
              setVideoCallTicketCode(fallbackCode);
            } finally {
              if (isCurrentTurn()) finishProcessing();
              isVideoCallOpenRef.current = true;
              setIsVideoCallOpen(true);
            }
          })();
          return;
        }

        const dispatchTaxiVoiceFlow = (roomArg) => {
          finishProcessing();
          stopListening();
          resetTranscript();
          handleTriggerTaxiBooking(roomArg, query, chatRes.taxi_destination, true);
        };

        // Tự động mở modal xác thực mã PIN phòng nếu yêu cầu từ AI Backend
        if (chatRes.require_room_pin) {
          const targetRoom = chatRes.target_room_number || updatedRoom || authenticatedRoom || activeRoomNumber || '';
          const hasAuthRoom = authenticatedRoom && String(authenticatedRoom).trim();
          const isSameRoom = hasAuthRoom && (!targetRoom || String(targetRoom).trim() === String(authenticatedRoom).trim());
          const actionToExecute = chatRes.pending_service_action || chatRes.action || 'room_service';

          if (isSameRoom && ['taxi', 'book_taxi', 'taxi_booking'].includes(actionToExecute)) {
            dispatchTaxiVoiceFlow(String(authenticatedRoom).trim());
            return;
          } else if (!isSameRoom) {
            if (['taxi', 'book_taxi', 'taxi_booking'].includes(actionToExecute)) {
              dispatchTaxiVoiceFlow(targetRoom);
              return;
            }
            // Ensure full-screen menus do not swallow the shared PIN modal if triggered mid-menu
            setIsFoodMenuOpen(false);
            setIsRoomServiceMenuOpen(false);
            setIsBellmanMenuOpen(false);
            setIsMaintenanceMenuOpen(false);
            setPinModalRoomNumber(targetRoom);
            setPinModalAction(actionToExecute);
            setPinModalItems(chatRes.pending_service_items || query);
            setPinModalCatalog(chatRes.catalog_match || null);
            setPinModalSuppressInitialSpeech(true);
            isPinModalOpenRef.current = true;
            setIsPinModalOpen(true);
          }
        } else if (!isStatusAction && !roomServiceSubmitted) {
          if (chatRes.trigger_menu === 'food_menu' || chatRes.action === 'open_food_menu') {
            if (updatedRoom) {
              setActiveRoomNumber(updatedRoom);
            }
            setIsFoodMenuOpen(true);
            setIsRoomServiceMenuOpen(false);
            setIsMaintenanceMenuOpen(false);
            setIsBellmanMenuOpen(false);
            setIsTaxiModalOpen(false);
            setIsFacilitiesModalOpen(false);
          } else if (
            (chatRes.trigger_menu === 'room_service' ||
              chatRes.action === 'open_room_service_menu' ||
              (!chatRes.missing_room_number && ['housekeeping', 'laundry'].includes(chatRes.action))) &&
            chatRes.action !== 'show_map' &&
            !chatRes.destination_key
          ) {
            // Tự động mở menu dịch vụ phòng (Khăn tắm, chăn gối, massage)
            if (updatedRoom) {
              setActiveRoomNumber(updatedRoom);
            }
            setIsRoomServiceMenuOpen(true);
            setIsMaintenanceMenuOpen(false);
            setIsBellmanMenuOpen(false);
            setIsFoodMenuOpen(false);
            setIsTaxiModalOpen(false);
            setIsFacilitiesModalOpen(false);
          } else if (
            chatRes.trigger_menu === 'maintenance' ||
            chatRes.action === 'open_maintenance_menu'
          ) {
            // Tự động mở menu báo hỏng & sửa chữa kỹ thuật
            if (updatedRoom) {
              setActiveRoomNumber(updatedRoom);
            }
            setIsMaintenanceMenuOpen(true);
            setIsBellmanMenuOpen(false);
            setIsRoomServiceMenuOpen(false);
            setIsFoodMenuOpen(false);
            setIsTaxiModalOpen(false);
            setIsFacilitiesModalOpen(false);
          } else if (chatRes.trigger_menu === 'bellman' || chatRes.action === 'open_bellman_menu') {
            // Khách cần hỗ trợ hành lý chung chung hoặc báo đồ thất lạc -> mở menu Hành lý & Bellman
            if (updatedRoom) {
              setActiveRoomNumber(updatedRoom);
            }
            setBellmanMenuPrefill(chatRes.menu_prefill || null);
            setIsBellmanMenuOpen(true);
            setIsMaintenanceMenuOpen(false);
            setIsRoomServiceMenuOpen(false);
            setIsFoodMenuOpen(false);
            setIsTaxiModalOpen(false);
            setIsFacilitiesModalOpen(false);
          } else if (['book_taxi', 'taxi', 'taxi_booking'].includes(chatRes.action) || ['book_taxi', 'taxi', 'taxi_booking'].includes(chatRes.pending_service_action)) {
            dispatchTaxiVoiceFlow(updatedRoom);
            return;
          } else if (isFoodModalAction) {
            if (updatedRoom) setActiveRoomNumber(updatedRoom);
            setIsFoodMenuOpen(true);
            setIsRoomServiceMenuOpen(false);
            setIsMaintenanceMenuOpen(false);
            setIsBellmanMenuOpen(false);
            setIsTaxiModalOpen(false);
            setIsFacilitiesModalOpen(false);
          } else if (chatRes.action === 'show_facilities' || chatRes.trigger_menu === 'facilities') {
            setIsFacilitiesModalOpen(true);
            setIsFoodMenuOpen(false);
            setIsRoomServiceMenuOpen(false);
            setIsMaintenanceMenuOpen(false);
            setIsBellmanMenuOpen(false);
            setIsTaxiModalOpen(false);
          }
        }

        // ĐỒNG BỘ BẢN ĐỒ KHI RAG BACKEND PHÁT HIỆN YÊU CẦU CHỈ ĐƯỜNG (destination_key)
        const isStatusInquiry = isStatusAction || isStatusQueryPrompt || isWaitingRoomForStatusQueryRef.current;
        const isServiceAction = blocksVoiceWayfinding(chatRes) || chatRes.model_used === 'guest_information_fast_path';

        const isInvalidRoomReply = /không có phòng|does not have room|không tồn tại/i.test(replyText);
        const isRoomDirectionQuery = !isInvalidRoomReply && !isStatusInquiry && !isServiceAction && !isOrderIntent && ['phòng', 'room', 'lên phòng', 'về phòng', 'đến phòng', 'tìm phòng'].some(k => lowerQuery.includes(k));
        const roomFallbackKey = isRoomDirectionQuery
          ? ((effectiveRoomNumber && isValidHotelRoom(effectiveRoomNumber)) ? `room_${String(effectiveRoomNumber).trim()}` : null)
          : null;

        // Nếu Backend đã xử lý hành động dịch vụ / tra cứu trạng thái / quảng cáo cơ sở vật chất -> Bỏ qua fastDestKey để không tự mở bản đồ
        const effectiveFastDest = (isServiceAction || (Boolean(chatRes.advertisement) && chatRes.action !== 'show_map')) ? null : fastDestKey;
        const replyDestKey = routeDestination(chatRes.destination_key, false) ? chatRes.destination_key : null;
        const rawNavKey = replyDestKey || effectiveFastDest || roomFallbackKey;
        let navTargetKey = (isInvalidRoomReply || isStatusInquiry || isServiceAction) ? null : rawNavKey;
        if (navTargetKey && navTargetKey.startsWith('room_') && !(guestMap.isCustom && guestMap.destinations[navTargetKey])) {
          const rNum = navTargetKey.replace('room_', '');
          if (!isValidHotelRoom(rNum)) {
            navTargetKey = null;
          }
        }
        if (navTargetKey && !routeDestination(navTargetKey, false)) {
          navTargetKey = null;
        }
        const isRouteGuidance = Boolean(navTargetKey);

        if (isRouteGuidance) {
          replyText = replyText
            .replace(/\s*(?:Quý khách có muốn (?:Rora |em )?mở bản đồ[^?.!]*\?|Would you like me to show directions on the map[^?.!]*\?)/gi, '')
            .trim();
          setNavigationDestinationKey(navTargetKey);
          setCurrentState('RT-05');
        } else {
          setNavigationDestinationKey(null);
        }

        // Cử động mắt sinh động theo kịch bản Admin thiết lập hoặc nhận diện từ khóa tự nhiên
        if (chatRes.eye_expression && chatRes.eye_expression !== 'none') {
          triggerEyeExpression(chatRes.eye_expression);
        } else {
          if (['nhìn lên', 'ngước lên', 'đánh mắt lên', 'trên trần', 'đèn trần', 'tầng trên', 'thời tiết hôm nay', 'bầu trời', 'look up'].some(k => lowerQuery.includes(k))) {
            triggerEyeExpression('look_up');
          } else if (['bên trái', 'phía trái', 'liếc trái', 'rẽ trái', 'quầy bên trái', 'look left'].some(k => lowerQuery.includes(k))) {
            triggerEyeExpression('look_left');
          } else if (['bên phải', 'phía phải', 'liếc phải', 'rẽ phải', 'quầy bên phải', 'look right'].some(k => lowerQuery.includes(k))) {
            triggerEyeExpression('look_right');
          } else if (['nhìn quanh', 'đảo mắt', 'xung quanh', 'ngắm nhìn', 'tham quan', 'khách sạn có gì', 'look around'].some(k => lowerQuery.includes(k))) {
            triggerEyeExpression('look_around');
          } else if (['dễ thương', 'xinh quá', 'đáng yêu', 'người yêu', 'cute', 'adorable'].some(k => lowerQuery.includes(k))) {
            triggerEyeExpression('blush');
          } else if (['chuyện cười', 'chuyện vui', 'trò đùa', 'tell a joke', 'funny'].some(k => lowerQuery.includes(k))) {
            triggerEyeExpression('wink');
          } else if (['hát một bài', 'hát đi', 'sing a song'].some(k => lowerQuery.includes(k))) {
            triggerEyeExpression('musical');
          } else if (['tuyệt vời', 'xuất sắc', 'amazing', 'awesome'].some(k => lowerQuery.includes(k))) {
            triggerEyeExpression('sparkle');
          }
        }

        // 2. Thiết lập Safety Timer động theo độ dài câu nói thực tế
        // Tối thiểu 25 giây hoặc 800ms/từ để ngăn chặn câu dài bị timer cắt cụt giữa chừng
        const wordsCount = replyText.split(/\s+/).length;
        const speechSafetyMs = Math.max(wordsCount * 800 + 10000, 25000);
        clearTimeout(processingSafetyTimerRef.current);
        processingSafetyTimerRef.current = setTimeout(() => {
          if (isProcessingRef.current && currentChatId === activeChatRequestIdRef.current) {
            console.warn('[SafetyTimeout] Auto-unlocking stuck speech state after dynamic speech timeout');
            stopSpeaking();
            isProcessingRef.current = false;
            setIsProcessing(false);
            setAiResponseText('');
            setCurrentState((prev) => (prev === 'RT-04' ? 'RT-02' : prev));
          }
        }, speechSafetyMs);

        // 3. Phát giọng đọc và đồng bộ hiển thị phụ đề chính xác cùng thời điểm âm thanh phát ra (Zero Desync)
        stopListening();
        resetTranscript();

        // NẾU LÀ YÊU CẦU CHỈ ĐƯỜNG ĐỊA ĐIỂM HỢP LỆ (RT-05):
        // Điều phối tuần tự đa chặng (Mỗi chặng 10 giây, xong rồi hiện QR) theo đúng yêu cầu nghiệp vụ
        if (isRouteGuidance) {
          clearRouteGuidanceTimers();
          finishProcessing();

          const isEn = (langCode === 'en-US' || detectedLang === 'English');
          const destObj = routeDestination(navTargetKey, isEn);
          const cleanStep1 = (destObj.step1Text || '').replace(/^(?:Chặng 1|Step 1):\s*/i, '').replace(/[.]+$/, '').trim();
          const cleanStep2 = (destObj.step2Text || '').replace(/^(?:Chặng 2|Step 2):\s*/i, '').replace(/[.]+$/, '').trim();

          const step2Speech = isEn
            ? `Step 2, ${cleanStep2}.`
            : `Chặng 2, ${cleanStep2}.`;

          const qrVoicePrompt = isEn
            ? 'You can scan the QR code on the screen to save directions on your mobile phone.'
            : 'Quý khách có thể quét mã QR trên màn hình để lưu lại chỉ dẫn đường đi trên điện thoại nhé ạ.';

          let preloadedStep2Audio = null;
          let preloadedQrAudio = null;

          // Chuẩn bị lời chỉ đường ngay khi chặng 1 bắt đầu.
          // Lưu nguyên payload object từ synthesizeSpeech để khớp voice_policy cache trong useSpeechSynthesis
          if (destObj.isDifferentFloor && cleanStep2) {
            synthesizeSpeech(step2Speech, {
              language: isEn ? 'en-US' : 'vi-VN',
              voice: isEn ? enVoice : viVoice
            })
              .then((res) => {
                if (res?.audio_base64 && currentChatId === activeChatRequestIdRef.current) {
                  preloadedStep2Audio = res;
                }
              })
              .catch(() => { });
          }

          synthesizeSpeech(qrVoicePrompt, {
            language: isEn ? 'en-US' : 'vi-VN',
            voice: isEn ? enVoice : viVoice
          })
            .then((res) => {
              if (res?.audio_base64 && currentChatId === activeChatRequestIdRef.current) {
                preloadedQrAudio = res;
              }
            })
            .catch(() => { });

          const resumeMicAfterRouteSpeech = () => {
            if (isAutoListen && !isChatBlockedByWorkflowRef.current && !isPinModalOpenRef.current && !isVideoCallOpenRef.current && !activeMenuTypeRef.current && !isTaxiModalOpenRef.current) {
              setTimeout(() => {
                if (isChatBlockedByWorkflowRef.current || isPinModalOpenRef.current || isVideoCallOpenRef.current || activeMenuTypeRef.current || isTaxiModalOpenRef.current || isSpeakingRef.current || isSpeechActiveRef.current) return;
                resetTranscript();
                startListening(languageRef.current || language, {
                  onFinal: (finalText) => {
                    if (finalText && finalText.trim().length > 0) {
                      setStandbySource(null);
                      lastInteractionTimeRef.current = Date.now();
                      handleStopTalkAndProcess(finalText.trim());
                    }
                  },
                });
              }, 400);
            }
          };

          const triggerQrStage = () => {
            if (currentChatId !== activeChatRequestIdRef.current) return;
            if (qrStageTimerRef.current) {
              clearTimeout(qrStageTimerRef.current);
              qrStageTimerRef.current = null;
            }
            if (qrCountdownIntervalRef.current) {
              clearInterval(qrCountdownIntervalRef.current);
              qrCountdownIntervalRef.current = null;
            }
            isAutoQrModalOpenRef.current = true;
            setIsAutoQrModalOpen(true);
            setQrCountdown(QR_DISPLAY_DURATION_SEC);

            stopListening();
            resetTranscript();
            setAiResponseText('');

            speak(
              qrVoicePrompt,
              isEn ? 'en-US' : 'vi-VN',
              () => {
                resumeMicAfterRouteSpeech();
              },
              () => {
                stopListening();
                resetTranscript();
                setAiResponseText(qrVoicePrompt);
              },
              preloadedQrAudio || null,
              null,
              {
                onError: () => {
                  setAiResponseText(qrVoicePrompt);
                  resumeMicAfterRouteSpeech();
                },
              }
            );

            let timeLeft = QR_DISPLAY_DURATION_SEC;
            qrCountdownIntervalRef.current = setInterval(() => {
              timeLeft -= 1;
              setQrCountdown(timeLeft);
              if (timeLeft <= 0) {
                if (qrCountdownIntervalRef.current) {
                  clearInterval(qrCountdownIntervalRef.current);
                  qrCountdownIntervalRef.current = null;
                }
              }
            }, 1000);

            qrStageTimerRef.current = setTimeout(() => {
              handleCloseQrModalOnly();
            }, QR_DISPLAY_DURATION_MS);
          };

          // CHẶNG 1: Hiển thị tối thiểu 10 giây VÀ chờ nói hết câu mới chuyển chặng/mở QR (tránh tự ngắt giữa câu)
          setNavigationStep(1);
          const step1Speech = isEn
            ? `Here are directions to ${destObj.name}. Step 1, ${cleanStep1}.`
            : `Dạ em xin hướng dẫn đường đi tới ${destObj.name}: Chặng 1, ${cleanStep1}.`;

          setAiResponseText('');
          let step1DwellDone = false;
          let step1SpeechDone = false;
          let step1Advanced = false;
          const tryAdvanceFromStep1 = () => {
            if (step1Advanced || currentChatId !== activeChatRequestIdRef.current) return;
            if (!step1DwellDone || !step1SpeechDone) return;
            step1Advanced = true;
            if (wayfindingStepTimerRef.current) {
              clearTimeout(wayfindingStepTimerRef.current);
              wayfindingStepTimerRef.current = null;
            }
            if (destObj.isDifferentFloor) {
              setNavigationStep(2);
              setAiResponseText('');
              let step2DwellDone = false;
              let step2SpeechDone = false;
              let step2Advanced = false;
              const tryAdvanceToQr = () => {
                if (step2Advanced || currentChatId !== activeChatRequestIdRef.current) return;
                if (!step2DwellDone || !step2SpeechDone) return;
                step2Advanced = true;
                if (routeGuidanceTimerRef.current) {
                  clearTimeout(routeGuidanceTimerRef.current);
                  routeGuidanceTimerRef.current = null;
                }
                triggerQrStage();
              };
              speak(
                step2Speech,
                isEn ? 'en-US' : 'vi-VN',
                () => {
                  step2SpeechDone = true;
                  tryAdvanceToQr();
                },
                () => {
                  stopListening();
                  resetTranscript();
                  setAiResponseText(step2Speech);
                },
                preloadedStep2Audio || null,
                null,
                {
                  onError: () => {
                    setAiResponseText(step2Speech);
                    step2SpeechDone = true;
                    tryAdvanceToQr();
                  },
                }
              );
              routeGuidanceTimerRef.current = setTimeout(() => {
                step2DwellDone = true;
                tryAdvanceToQr();
              }, 10000);
            } else {
              triggerQrStage();
            }
          };

          const preloadedStep1 = chatRes.speech_audio?.text === step1Speech ? chatRes.speech_audio : null;
          speak(
            step1Speech,
            isEn ? 'en-US' : 'vi-VN',
            () => {
              step1SpeechDone = true;
              tryAdvanceFromStep1();
            },
            () => {
              stopListening();
              resetTranscript();
              setAiResponseText(step1Speech);
            },
            preloadedStep1,
            null,
            {
              onError: () => {
                setAiResponseText(step1Speech);
                step1SpeechDone = true;
                tryAdvanceFromStep1();
              },
            }
          );

          wayfindingStepTimerRef.current = setTimeout(() => {
            step1DwellDone = true;
            tryAdvanceFromStep1();
          }, 10000);

          return;
        }

        const revealSubtitle = () => {
          if (!isCurrentTurn()) return;
          finishProcessing();
          if (!activeMenuTypeRef.current) setAiResponseText(replyText);
        };

        const asksForMoreHelp = hasFollowUpPromptText(replyText);
        const shouldAwaitFollowUp = chatRes.await_taxi_confirmation || wasRequestCompleted || asksForMoreHelp;
        const talk = workflowTalkRef.current;
        const listenForFollowUp = () => {
          setTimeout(() => {
            if (currentChatId !== activeChatRequestIdRef.current) return;
            if (asksForMoreHelp && talk && workflowTalkRef.current === talk && !workflowFarewellRef.current) {
              talk.awaitingFollowUp = true;
            }
            if (asksForMoreHelp && !talk && !workflowTalkRef.current) followUpSessionRef.current = sessionId;
            resetTranscript();
            handleStartTalkRef.current?.({ silent: true, language: langCode });
          }, 450);
        };

        const showTextFallback = () => {
          if (!isCurrentTurn()) return;
          revealSubtitle();
          if (shouldAwaitFollowUp) listenForFollowUp();
        };
        let prepared;
        try {
          prepared = await withWait(prepareSpeech(
            replyText, langCode, chatSignal, chatRes.audio_base64 ? chatRes.speech_audio : null
          ));
        } catch (error) {
          if (isCurrentTurn()) {
            console.warn('Could not prepare the reply audio', error);
            showTextFallback();
          }
          return;
        }
        if (!isCurrentTurn()) return;
        speak(
          replyText,
          langCode,
          () => {
            const waitRemaining = 250;

            setTimeout(() => {
              if (currentChatId !== activeChatRequestIdRef.current) return;
              lastInteractionTimeRef.current = Date.now();
              if (processingSafetyTimerRef.current) {
                clearTimeout(processingSafetyTimerRef.current);
                processingSafetyTimerRef.current = null;
              }
              isProcessingRef.current = false;
              setIsProcessing(false);

              if (isRouteGuidance && navTargetKey) {
                // Request chỉ đường hợp lệ: Hiển thị sơ đồ lộ trình trước 5 giây để khách quan sát
                clearRouteGuidanceTimers();
                routeGuidanceTimerRef.current = setTimeout(() => {
                  // Chỉ hiển thị QR modal nếu Kiosk vẫn đang ở trạng thái chỉ đường RT-05
                  isAutoQrModalOpenRef.current = true;
                  setIsAutoQrModalOpen(true);
                  setQrCountdown(QR_DISPLAY_DURATION_SEC);

                  const qrVoicePrompt = (langCode === 'en-US' || detectedLang === 'English')
                    ? 'You can scan the QR code on the screen to save directions on your mobile phone.'
                    : 'Quý khách có thể quét mã QR trên màn hình để lưu lại chỉ dẫn đường đi trên điện thoại nhé ạ.';

                  // Dừng mic ngay lập tức trước khi phát âm thanh hướng dẫn quét QR để chống Echo / Self-hearing
                  stopListening();
                  resetTranscript();

                  speak(
                    qrVoicePrompt,
                    (langCode === 'en-US' || detectedLang === 'English') ? 'en-US' : 'vi-VN',
                    () => {
                      // Chỉ bật lại micro sau khi robot đã phát xong câu hướng dẫn QR và có độ trễ giảm âm vang (400ms)
                      if (isAutoListen && !isChatBlockedByWorkflowRef.current && !isPinModalOpenRef.current && !isVideoCallOpenRef.current && !activeMenuTypeRef.current && !isTaxiModalOpenRef.current) {
                        setTimeout(() => {
                          if (isChatBlockedByWorkflowRef.current || isPinModalOpenRef.current || isVideoCallOpenRef.current || activeMenuTypeRef.current || isTaxiModalOpenRef.current || isSpeakingRef.current || isSpeechActiveRef.current) return;
                          resetTranscript();
                          startListening(languageRef.current || language, {
                            onFinal: (finalText) => {
                              if (finalText && finalText.trim().length > 0) {
                                setStandbySource(null);
                                lastInteractionTimeRef.current = Date.now();
                                handleStopTalkAndProcess(finalText.trim());
                              }
                            },
                          });
                        }, 400);
                      }
                    },
                    () => {
                      stopListening();
                      resetTranscript();
                      setAiResponseText(qrVoicePrompt);
                    }
                  );

                  // Đếm ngược 15 giây
                  let timeLeft = QR_DISPLAY_DURATION_SEC;
                  qrCountdownIntervalRef.current = setInterval(() => {
                    timeLeft -= 1;
                    setQrCountdown(timeLeft);
                    if (timeLeft <= 0) {
                      if (qrCountdownIntervalRef.current) {
                        clearInterval(qrCountdownIntervalRef.current);
                        qrCountdownIntervalRef.current = null;
                      }
                    }
                  }, 1000);

                  // Hết đúng 15 giây -> Đóng QR và giữ bản đồ thêm 15s trước khi tự đóng
                  qrStageTimerRef.current = setTimeout(() => {
                    handleCloseQrModalOnly();
                  }, QR_DISPLAY_DURATION_MS);
                }, 5000);

                // Tự động bật micro lắng nghe ngay trong giao diện bản đồ RT-05 mà không làm mất sơ đồ
                if (isAutoListen && !isChatBlockedByWorkflowRef.current && !isPinModalOpenRef.current && !isVideoCallOpenRef.current && !activeMenuTypeRef.current && !isTaxiModalOpenRef.current) {
                  setTimeout(() => {
                    if (isChatBlockedByWorkflowRef.current || isPinModalOpenRef.current || isVideoCallOpenRef.current || activeMenuTypeRef.current || isTaxiModalOpenRef.current || isSpeakingRef.current || isSpeechActiveRef.current) return;
                    resetTranscript();
                    startListening(languageRef.current || language, {
                      onFinal: (finalText) => {
                        if (finalText && finalText.trim().length > 0) {
                          setStandbySource(null);
                          lastInteractionTimeRef.current = Date.now();
                          handleStopTalkAndProcess(finalText.trim());
                        }
                      },
                    });
                  }, 400);
                }
              } else {
                setAiResponseText('');
                if (!isPinModalOpenRef.current) {
                  setCurrentState('RT-03');
                }
                if (isAutoListen || shouldAwaitFollowUp) listenForFollowUp();
              }
            }, waitRemaining);
          },
          revealSubtitle,
          prepared,
          null,
          { onError: showTextFallback }
        );
      };

      await executeMainResponse();

    } catch (error) {
      if (currentChatId !== activeChatRequestIdRef.current) return;
      if (fillerTimerRef.current) {
        clearTimeout(fillerTimerRef.current);
        fillerTimerRef.current = null;
      }
      if (processingSafetyTimerRef.current) {
        clearTimeout(processingSafetyTimerRef.current);
        processingSafetyTimerRef.current = null;
      }
      isProcessingRef.current = false;
      setIsProcessing(false);
      const fallbackText =
        languageRef.current === 'English' || language === 'English'
          ? 'Sorry, I cannot connect to the AI server right now. Please try again.'
          : 'Xin lỗi quý khách, hiện không thể kết nối tới máy chủ xử lý. Quý khách vui lòng thử lại ạ.';
      setCurrentState('RT-02');
      speak(
        fallbackText,
        language,
        () => {
          if (processingSafetyTimerRef.current) clearTimeout(processingSafetyTimerRef.current);
          isProcessingRef.current = false;
          setIsProcessing(false);
          setAiResponseText('');
          setCurrentState('RT-03');
          if (isAutoListen) handleStartTalk();
        },
        () => {
          stopListening();
          resetTranscript();
          setAiResponseText(fallbackText);
        }
      );
    }
  };
  handleStopTalkAndProcessRef.current = handleStopTalkAndProcess;

  const handleEscortReply = reply => {
    // A tap may interrupt the spoken question, but never a reply already being processed.
    if (isChatBlockedByWorkflowRef.current || hasActiveServiceInteraction()
      || escort.context(patrolRunId, communicateStepId).stage !== 'confirm') return;
    void handleStopTalkAndProcess(reply, { force: true });
  };

  // Xử lý khi khách chọn số phòng từ bảng RoomPickerModal để kiểm tra đơn món hoặc dịch vụ
  const handleRoomPickerSelect = (roomNum) => {
    try {
      if (prime) prime();
    } catch { }
    isWaitingRoomForStatusQueryRef.current = false;
    isRoomPickerOpenRef.current = false;
    setIsRoomPickerOpen(false);
    stopSpeaking();
    if (roomNum) {
      setActiveRoomNumber(roomNum);
    }
    const currentQType = statusQueryTypeRef.current || statusQueryType;
    let promptText;
    if (currentQType === 'service') {
      promptText = `Kiểm tra tiến độ dọn phòng và dịch vụ phòng ${roomNum}`;
    } else if (currentQType === 'maintenance') {
      promptText = `Kiểm tra tiến độ sửa chữa kỹ thuật phòng ${roomNum}`;
    } else if (currentQType === 'taxi') {
      promptText = `Kiểm tra trạng thái đặt taxi phòng ${roomNum}`;
    } else if (currentQType === 'bellman') {
      promptText = `Kiểm tra tiến độ yêu cầu hành lý phòng ${roomNum}`;
    } else if (currentQType === 'food') {
      promptText = `Kiểm tra tình trạng món ăn phòng ${roomNum}`;
    } else {
      promptText = `Kiểm tra tiến độ đơn hàng và dịch vụ phòng ${roomNum}`;
    }
    handleStopTalkAndProcess(promptText, { force: true });
  };

  // Callback khi khách hàng xác thực mã PIN phòng thành công tại Kiosk
  const handlePinVerifiedSuccess = useCallback(async (result, selectedRoom) => {
    const verifiedRoom = result?.room_number || selectedRoom || pinModalRoomNumber;
    if (verifiedRoom) {
      setActiveRoomNumber(verifiedRoom);
      setAuthenticatedRoom(verifiedRoom);
    }
    setIsPinModalOpen(false);
    isPinModalOpenRef.current = false;

    // Nếu hành động trước đó là đặt taxi:
    if (['book_taxi', 'taxi', 'taxi_booking'].includes(pinModalAction)) {
      if (taxiDestinationRef.current) {
        handleSelectTaxiConciergeBooking();
        return;
      }
      setIsFoodMenuOpen(false);
      setIsRoomServiceMenuOpen(false);
      setIsTaxiModalOpen(false);
      isTaxiModalOpenRef.current = false;
      hasSpokenTaxiPromptRef.current = false;
      setTaxiFlowStage('choosing_option');
      const isEn = languageRef.current === 'English';
      const taxiPrompt = getTaxiOptionsPrompt(verifiedRoom, isEn);
      logLocalTurns([{ role: 'assistant', content: taxiPrompt, language: isEn ? 'en-US' : 'vi-VN', intent_action: 'book_taxi' }]);
      setAiResponseText(taxiPrompt);
      setCurrentState('RT-02');
      speak(taxiPrompt, isEn ? 'en-US' : 'vi-VN', () => {
        setTimeout(() => handleStartTalkRef.current?.({ silent: true }), 120);
      });
      return;
    }

    // Nếu hành động trước đó là tra cứu tiến độ đơn món / dịch vụ phòng / bảo trì / taxi:
    if (pinModalAction === 'query_order_status' || pinModalAction === 'query_service_status' || pinModalAction === 'query_taxi_status' || pinModalAction === 'query_maintenance_status') {
      const qType = pinModalAction === 'query_service_status'
        ? 'service'
        : (pinModalAction === 'query_taxi_status'
          ? 'taxi'
          : (pinModalAction === 'query_maintenance_status' ? 'maintenance' : 'food'));
      updateStatusQueryType(qType);
      handleRoomPickerSelect(verifiedRoom);
      return;
    }

    const isEn = language === 'English';
    const shouldSubmitService = Boolean(
      verifiedRoom &&
      pinModalAction &&
      !['verify_only', 'auth_only', 'none', 'conversation', 'faq', 'chitchat'].includes(pinModalAction)
    );

    if (shouldSubmitService) {
      recordConversationActivity('REQUESTING');
      try {
        const dispatched = await dispatchVerifiedServiceRequest({
          action: pinModalAction,
          roomNumber: verifiedRoom,
          sessionId,
          itemsText: pinModalItems,
          catalogMatch: pinModalCatalog,
          isEn,
          source: 'HCRobot Voice AI (PIN Verified)',
          precreatedResult: result,
        });
        recordConversationActivity('REQUEST_SENT');
        markRoomServiceCompleted(verifiedRoom);
        const finalMsg = isEn
          ? `${dispatched.spokenMessage} Do you need any further assistance?`
          : `${dispatched.spokenMessage} Quý khách có cần Rora hỗ trợ thêm gì nữa không ạ?`;
        triggerFollowUpPrompt(finalMsg, isEn);
      } catch (error) {
        recordConversationActivity('REQUEST_FAILED');
        const errMsg = error?.code === 'catalog_changed' ? catalogChangedMessage(isEn) : isEn
          ? `Room ${verifiedRoom} was verified, but I could not save your request right now. Please try again or use the menu.`
          : `Dạ phòng ${verifiedRoom} đã xác thực thành công, nhưng em chưa lưu được yêu cầu vào hệ thống. Quý khách vui lòng thử lại hoặc đặt trực tiếp trên menu giúp em ạ.`;
        triggerFollowUpPrompt(errMsg, isEn);
      }
      return;
    }

    const baseMsg = result?.message || (isEn ? 'Room verified successfully!' : 'Xác thực phòng thành công!');
    const finalMsg = isEn
      ? `${baseMsg} Do you need any further assistance?`
      : `${baseMsg} Quý khách có cần Rora hỗ trợ thêm gì nữa không ạ?`;
    triggerFollowUpPrompt(finalMsg, isEn);
  }, [language, sessionId, pinModalRoomNumber, pinModalAction, pinModalItems, pinModalCatalog, updateStatusQueryType, setTaxiFlowStage, triggerFollowUpPrompt, speak, recordConversationActivity, markRoomServiceCompleted, handleSelectTaxiConciergeBooking, logLocalTurns]);

  const handlePinNotCheckedIn = useCallback((info) => {
    const isEn = languageRef.current === 'English';
    const notCheckedInMsg = isEn
      ? `Room ${info?.roomNumber || ''} is not checked in. Please visit reception before requesting services.`
      : `Dạ phòng ${info?.roomNumber || ''} chưa làm thủ tục nhận phòng. Quý khách vui lòng liên hệ lễ tân trước khi yêu cầu dịch vụ ạ.`;
    isPinModalOpenRef.current = false;
    setIsPinModalOpen(false);
    setIsFoodMenuOpen(false);
    setIsRoomServiceMenuOpen(false);
    setIsMaintenanceMenuOpen(false);
    setIsBellmanMenuOpen(false);
    setTaxiFlowStage(null);
    // Không bao giờ giữ phiên phòng chưa check-in; chỉ giữ lại phòng đã xác thực PIN trước đó (nếu có)
    setActiveRoomNumber(authenticatedRoom || null);
    setAiResponseText(notCheckedInMsg);
    setNavigationDestinationKey(info?.destination_key || 'front_desk');
    setCurrentState('RT-05');
    speak(notCheckedInMsg, isEn ? 'en-US' : 'vi-VN');
  }, [authenticatedRoom, language, setTaxiFlowStage, speak]);

  const handleForgotPinFallback = useCallback((info) => {
    isPinModalOpenRef.current = false;
    setIsPinModalOpen(false);
    setIsFoodMenuOpen(false);
    setIsRoomServiceMenuOpen(false);
    const msg = language === 'English'
      ? 'For your room security, the robot cannot provide or reset room PINs. Please visit the Front Desk reception in the lobby for assistance.'
      : 'Dạ vì lý do an toàn và bảo mật thông tin phòng, Robot không thể cấp lại mã PIN phòng. Quý khách vui lòng đến quầy Lễ tân tại sảnh chính để được nhân viên hỗ trợ nhé ạ.';
    setAiResponseText(msg);
    setNavigationDestinationKey(info?.destination_key || 'front_desk');
    setCurrentState('RT-05');
    speak(msg, language === 'English' ? 'en-US' : 'vi-VN');
  }, [language, speak]);

  const handleProtectedLogoutSubmit = (e) => {
    if (e) e.preventDefault();
    const validPasswords = ['123456', 'robot123', 'password123', 'admin', 'aurora2026'];
    if (validPasswords.includes(logoutPassword.trim())) {
      setShowLogoutModal(false);
      setLogoutPassword('');
      setLogoutError('');
      onLogout();
    } else {
      setLogoutError('Mật khẩu không chính xác! Vui lòng thử lại.');
    }
  };

  // Kiosk Protected Exit: Secret Multi-Tap (5 chạm) & Long Press (3s) & Hotkey (Ctrl+Shift+L / Esc x3)
  const secretTapCountRef = useRef(0);
  const secretTapTimerRef = useRef(null);
  const secretLongPressTimerRef = useRef(null);

  const handleSecretTrigger = useCallback(() => {
    setLogoutError('');
    setLogoutPassword('');
    setShowLogoutModal(true);
  }, []);

  const handleSecretAreaClick = useCallback((e) => {
    e.stopPropagation();
    secretTapCountRef.current += 1;
    if (secretTapTimerRef.current) clearTimeout(secretTapTimerRef.current);

    if (secretTapCountRef.current >= 5) {
      secretTapCountRef.current = 0;
      handleSecretTrigger();
      return;
    }

    secretTapTimerRef.current = setTimeout(() => {
      secretTapCountRef.current = 0;
    }, 2000);
  }, [handleSecretTrigger]);

  const handleSecretAreaTouchStart = useCallback(() => {
    secretLongPressTimerRef.current = setTimeout(() => {
      handleSecretTrigger();
    }, 3000);
  }, [handleSecretTrigger]);

  const handleSecretAreaTouchEnd = useCallback(() => {
    if (secretLongPressTimerRef.current) {
      clearTimeout(secretLongPressTimerRef.current);
    }
  }, []);

  // Keyboard Secret Shortcut: Ctrl + Shift + L hoặc 3 lần Esc
  useEffect(() => {
    let escCount = 0;
    let escTimer = null;

    const handleKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'l' || e.key === 'L')) {
        e.preventDefault();
        handleSecretTrigger();
        return;
      }

      if (e.key === 'Escape') {
        escCount += 1;
        if (escTimer) clearTimeout(escTimer);
        if (escCount >= 3) {
          escCount = 0;
          handleSecretTrigger();
        } else {
          escTimer = setTimeout(() => {
            escCount = 0;
          }, 1500);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSecretTrigger]);

  const menuSpeechProps = {
    speak,
    onStopSpeaking: handleStopSpeaking,
  };

  const schedulePostQrMapClose = useCallback((delayMs = POST_QR_MAP_HOLD_MS) => {
    if (postQrMapCloseTimerRef.current) {
      clearTimeout(postQrMapCloseTimerRef.current);
      postQrMapCloseTimerRef.current = null;
    }
    if (currentStateRef.current !== 'RT-05' || isAutoQrModalOpenRef.current || isManualQrHoldRef.current) {
      return;
    }
    postQrMapCloseTimerRef.current = setTimeout(() => {
      postQrMapCloseTimerRef.current = null;
      if (currentStateRef.current === 'RT-05' && !isAutoQrModalOpenRef.current && !isManualQrHoldRef.current) {
        handleCloseDirectionsRef.current?.();
      }
    }, delayMs);
  }, [POST_QR_MAP_HOLD_MS]);

  const handleCloseDirections = useCallback(() => {
    clearRouteGuidanceTimers();
    stopSpeaking();
    setNavigationDestinationKey(null);
    setNavigationStep(1);
    lastInteractionTimeRef.current = Date.now();
    const isEn = language === 'English';
    triggerFollowUpPrompt(
      isEn ? 'How may I assist you further?' : 'Dạ em có thể hỗ trợ thêm gì cho quý khách nữa không ạ?',
      isEn
    );
  }, [clearRouteGuidanceTimers, stopSpeaking, language, triggerFollowUpPrompt]);
  handleCloseDirectionsRef.current = handleCloseDirections;

  const handleCloseQrModalOnly = useCallback(() => {
    if (qrStageTimerRef.current) {
      clearTimeout(qrStageTimerRef.current);
      qrStageTimerRef.current = null;
    }
    if (qrCountdownIntervalRef.current) {
      clearInterval(qrCountdownIntervalRef.current);
      qrCountdownIntervalRef.current = null;
    }
    isManualQrHoldRef.current = false;
    isAutoQrModalOpenRef.current = false;
    setIsAutoQrModalOpen(false);
    setQrCountdown(null);
    lastInteractionTimeRef.current = Date.now();
    if (currentStateRef.current === 'RT-05') {
      schedulePostQrMapClose();
    }
  }, [schedulePostQrMapClose]);

  const handleOpenQrModalManual = useCallback(() => {
    isManualQrHoldRef.current = true;
    if (postQrMapCloseTimerRef.current) {
      clearTimeout(postQrMapCloseTimerRef.current);
      postQrMapCloseTimerRef.current = null;
    }
    lastInteractionTimeRef.current = Date.now();
  }, []);

  const handleSelectMapDestination = useCallback((destKey) => {
    setNavigationDestinationKey(destKey);
    setNavigationStep(1);
    lastInteractionTimeRef.current = Date.now();
    if (currentStateRef.current === 'RT-05' && !isAutoQrModalOpenRef.current && !isManualQrHoldRef.current) {
      schedulePostQrMapClose();
    }
  }, [schedulePostQrMapClose]);

  const resetToIdle = () => {
    escort.discardPending();
    activeChatRequestIdRef.current += 1;
    if (chatAbortControllerRef.current) {
      try { chatAbortControllerRef.current.abort(); } catch (e) { }
      chatAbortControllerRef.current = null;
    }
    if (fillerTimerRef.current) clearTimeout(fillerTimerRef.current);
    if (processingSafetyTimerRef.current) clearTimeout(processingSafetyTimerRef.current);

    isProcessingRef.current = false;
    setIsProcessing(false);
    clearRouteGuidanceTimers();
    setNavigationDestinationKey(null);
    setIsFacilitiesModalOpen(false);
    stopSpeaking();
    stopListening();
    resetTranscript();
    setAiResponseText('');
    setCurrentState('RT-02');
    lastInteractionTimeRef.current = Date.now();
  };

  useEffect(() => {
    const phoneMedia = window.matchMedia('(max-width: 767px), (max-height: 600px) and (max-width: 1024px)');
    const updateLayout = (event) => setIsPhoneLayout(event.matches);
    phoneMedia.addEventListener?.('change', updateLayout);
    return () => phoneMedia.removeEventListener?.('change', updateLayout);
  }, []);

  // Auto Lock Screen Orientation to Landscape on Mobile/Kiosk Devices
  useEffect(() => {
    try {
      const lockPromise = window.screen?.orientation?.lock?.('landscape');
      if (lockPromise && typeof lockPromise.catch === 'function') {
        lockPromise.catch(() => { });
      }
    } catch {
      // Ignore orientation lock errors
    }
    return () => {
      try {
        const unlockResult = window.screen?.orientation?.unlock?.();
        if (unlockResult && typeof unlockResult.catch === 'function') {
          unlockResult.catch(() => { });
        }
      } catch {
        // Ignore orientation unlock errors
      }
    };
  }, []);

  useEffect(() => {
    if (!batteryNoticeRunId) return undefined;

    cancelSpeech();
    stopWorkflow();
    closeWorkflowTalk({ force: true, releaseMicrophone: true });
    clearEmotionAssistance();
    pausedPromo.current = null;
    setGuestPresent(false);
    setStandbySource(null);
    setPushedAd(null);
    setActiveFacilityAd(null);
    setNavigationDestinationKey(null);
    isRoomPickerOpenRef.current = false;
    setIsRoomPickerOpen(false);
    setShowWorkflowMenu(false);
    setIsVideoCallOpen(false);
    setVideoCallSessionId(null);
    setVideoCallTicketCode(null);

    if (customBatteryScreen) return undefined;

    const english = languageRef.current === 'English';
    const startedAt = Date.now();
    let speechDone = false;
    let finishTimer;
    speakMessage(
      english ? LOW_BATTERY_BRANCH_NOTICE.en : LOW_BATTERY_BRANCH_NOTICE.vi,
      english ? 'en-US' : 'vi-VN',
      () => {
        speechDone = true;
        finishTimer = setTimeout(() => setSpokenBatteryRunId(batteryNoticeRunId),
          Math.max(0, 4000 - (Date.now() - startedAt)));
      },
    );

    return () => {
      clearTimeout(finishTimer);
      if (!speechDone) cancelSpeech();
    };
    // The notice is tied to the run ID, including when the terminal status arrives first.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batteryNoticeRunId, customBatteryScreen]);

  useEffect(() => {
    if (!customBatteryScreen || !batteryMediaKey) return undefined;
    const step = batteryPresentation.step;
    const voiceLanguage = workflowSpeechLanguage(step, languageRef.current);
    const speech = workflowStepSpeech(step, voiceLanguage);
    const finish = () => {
      setFinishedBatteryMedia(batteryMediaKey);
      if (batteryPresentation.id) {
        reportBatterySpeechDone(batteryNoticeRunId, batteryPresentation.id).catch(() => { });
      }
    };
    if (typeof speech !== 'string' || !speech.trim()) {
      finish();
      return undefined;
    }
    let cancelled = false;
    let finished = false;
    const complete = () => {
      if (cancelled || finished) return;
      finished = true;
      clearTimeout(timer);
      finish();
    };
    const timer = setTimeout(() => {
      cancelSpeech();
      complete();
    }, 60000);
    speakMessage(speech, voiceLanguage, complete, null, null, workflowSpeechRate(step.params)).catch(complete);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (!finished) cancelSpeech();
    };
    // The backend gives each presentation step occurrence its own key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batteryMediaKey, customBatteryScreen]);

  if (batteryScreenActive) {
    const english = language === 'English';
    const show = customBatteryScreen ? batteryPresentation?.show : null;
    const expression = customBatteryScreen ? workflowFaceMode(batteryPresentation?.step) : 'sad';
    return (
      <main className="flex h-[100dvh] w-full flex-col items-center justify-center gap-2 overflow-auto bg-aurora-canvas px-6 py-3 text-center font-sans text-stone-800">
        <RobotFace mode={expression || 'welcome'} size={isPhoneLayout ? 'mobile' : null} isSpeakingActive={isSpeaking}
          className={show ? 'max-h-[34dvh]' : 'max-h-[70dvh]'} />
        {show && <KioskDisplayPreview activeStep={show} language={language} />}
        {!customBatteryScreen && <p role="status" className="max-w-2xl text-lg font-medium sm:text-2xl">
          {english ? LOW_BATTERY_BRANCH_NOTICE.en : LOW_BATTERY_BRANCH_NOTICE.vi}
        </p>}
      </main>
    );
  }

  if (isFoodMenuOpen) {
    return (
      <RobotFoodMenuScreen
        activeRoomNumber={activeRoomNumber || authenticatedRoom || ''}
        authenticatedRoom={authenticatedRoom}
        {...menuSpeechProps}
        language={language}
        onPinVerifiedSuccess={(room) => {
          setAuthenticatedRoom(room);
          if (room) setActiveRoomNumber(room);
        }}
        sessionId={sessionId}
        onClose={() => {
          setIsFoodMenuOpen(false);
          setIsRoomServiceMenuOpen(false);
          setActiveRoomNumber(authenticatedRoom || null);
        }}
        onRoomChange={(room) => {
          setActiveRoomNumber(room);
          if (authenticatedRoom && String(authenticatedRoom).trim() !== String(room).trim()) {
            setAuthenticatedRoom(null);
          }
        }}
        onOrderSuccess={(order) => {
          recordConversationActivity('REQUEST_SENT');
          markRoomServiceCompleted(order?.room_number || authenticatedRoom);
          setIsFoodMenuOpen(false);
          isWaitingRoomForStatusQueryRef.current = false;
          isRoomPickerOpenRef.current = false;
          setIsRoomPickerOpen(false);
          setIsRoomServiceMenuOpen(false);
          const roomToMention = order?.room_number || activeRoomNumber;
          if (roomToMention) {
            setActiveRoomNumber(roomToMention);
            setAuthenticatedRoom(roomToMention);
          }
          const isEn = language === 'English';
          const msg = isEn
            ? `Your food order for room ${roomToMention ? roomToMention : 'your room'} has been sent to the kitchen successfully! Do you need any further assistance?`
            : `Dạ đơn đặt món cho phòng ${roomToMention ? roomToMention : 'của quý khách'} đã được gửi tới nhà bếp thành công rồi ạ! Quý khách có cần Rora hỗ trợ thêm gì nữa không ạ?`;
          triggerFollowUpPrompt(msg, isEn);
        }}
        onNotCheckedIn={handlePinNotCheckedIn}
      />
    );
  }

  if (isMaintenanceMenuOpen) {
    return (
      <RobotMaintenanceMenuScreen
        language={language}
        activeRoomNumber={activeRoomNumber || ''}
        authenticatedRoom={authenticatedRoom}
        {...menuSpeechProps}
        sessionId={sessionId}
        onPinVerifiedSuccess={(room) => {
          setAuthenticatedRoom(room);
          setActiveRoomNumber(room);
        }}
        onRoomChange={(room) => {
          setActiveRoomNumber(room);
          if (authenticatedRoom && String(authenticatedRoom).trim() !== String(room).trim()) {
            setAuthenticatedRoom(null);
          }
        }}
        onClose={() => {
          setIsMaintenanceMenuOpen(false);
          setActiveRoomNumber(authenticatedRoom || null);
        }}
        onRequestSuccess={(req) => {
          recordConversationActivity('REQUEST_SENT');
          markRoomServiceCompleted(req?.room_number || req?.location || authenticatedRoom);
          setIsMaintenanceMenuOpen(false);
          setIsBellmanMenuOpen(false);
          isWaitingRoomForStatusQueryRef.current = false;
          isRoomPickerOpenRef.current = false;
          setIsRoomPickerOpen(false);
          const roomToMention = req?.room_number || req?.location || activeRoomNumber;
          if (roomToMention) {
            setActiveRoomNumber(roomToMention);
            setAuthenticatedRoom(roomToMention);
          }
          const isEn = language === 'English';
          const msg = isEn
            ? `Your maintenance request for Room ${roomToMention ? roomToMention : 'your room'} has been sent to our Technical Team. Do you need any further assistance?`
            : `Dạ yêu cầu bảo trì cho Phòng ${roomToMention ? roomToMention : 'của quý khách'} đã được chuyển đến bộ phận Kỹ thuật rồi ạ. Quý khách có cần Rora hỗ trợ thêm gì nữa không ạ?`;
          triggerFollowUpPrompt(msg, isEn);
        }}
        onNotCheckedIn={handlePinNotCheckedIn}
      />
    );
  }

  if (isBellmanMenuOpen) {
    return (
      <RobotBellmanMenuScreen
        language={language}
        activeRoomNumber={activeRoomNumber || ''}
        authenticatedRoom={authenticatedRoom}
        initialPrefill={bellmanMenuPrefill}
        {...menuSpeechProps}
        sessionId={sessionId}
        onPinVerifiedSuccess={(room) => {
          setAuthenticatedRoom(room);
          setActiveRoomNumber(room);
        }}
        onRoomChange={(room) => {
          setActiveRoomNumber(room);
          if (authenticatedRoom && String(authenticatedRoom).trim() !== String(room).trim()) {
            setAuthenticatedRoom(null);
          }
        }}
        onClose={() => {
          setIsBellmanMenuOpen(false);
          setBellmanMenuPrefill(null);
          setActiveRoomNumber(authenticatedRoom || null);
        }}
        onRequestSuccess={(req) => {
          recordConversationActivity('REQUEST_SENT');
          const isAuthRoomReq = req?.room_authenticated !== false;
          const roomToMention = isAuthRoomReq ? (req?.room_number || req?.location || activeRoomNumber) : null;
          if (isAuthRoomReq && roomToMention) {
            markRoomServiceCompleted(roomToMention);
          } else if (authenticatedRoom) {
            markRoomServiceCompleted(authenticatedRoom);
          }
          setIsBellmanMenuOpen(false);
          setBellmanMenuPrefill(null);
          isWaitingRoomForStatusQueryRef.current = false;
          isRoomPickerOpenRef.current = false;
          setIsRoomPickerOpen(false);
          if (isAuthRoomReq && roomToMention) {
            setActiveRoomNumber(roomToMention);
            setAuthenticatedRoom(roomToMention);
          }
          const isEn = language === 'English';
          const followUp = isEn ? ' Do you need any further assistance?' : ' Quý khách có cần Rora hỗ trợ thêm gì nữa không ạ?';
          triggerFollowUpPrompt(`${bellRequestMessage(req, isEn)}${followUp}`, isEn);
        }}
        onNotCheckedIn={handlePinNotCheckedIn}
      />
    );
  }

  if (isRoomServiceMenuOpen) {
    return (
      <RobotRoomServiceScreen
        language={language}
        activeRoomNumber={activeRoomNumber || authenticatedRoom || ''}
        authenticatedRoom={authenticatedRoom}
        {...menuSpeechProps}
        onPinVerifiedSuccess={(room) => {
          setAuthenticatedRoom(room);
          if (room) setActiveRoomNumber(room);
        }}
        sessionId={sessionId}
        onClose={() => {
          setIsRoomServiceMenuOpen(false);
          setIsFoodMenuOpen(false);
          setActiveRoomNumber(authenticatedRoom || null);
        }}
        onRoomChange={(room) => {
          setActiveRoomNumber(room);
          if (authenticatedRoom && String(authenticatedRoom).trim() !== String(room).trim()) {
            setAuthenticatedRoom(null);
          }
        }}
        onRequestSuccess={(req) => {
          recordConversationActivity('REQUEST_SENT');
          markRoomServiceCompleted(req?.room_number || authenticatedRoom);
          isWaitingRoomForStatusQueryRef.current = false;
          isRoomPickerOpenRef.current = false;
          setIsRoomPickerOpen(false);
          setIsRoomServiceMenuOpen(false);
          setIsFoodMenuOpen(false);
          const roomToMention = req?.room_number || activeRoomNumber;
          if (roomToMention) {
            setActiveRoomNumber(roomToMention);
            setAuthenticatedRoom(roomToMention);
          }
          const isEn = language === 'English';
          const msg = isEn
            ? `Your room service request for room ${roomToMention ? roomToMention : 'your room'} has been sent to Room Service successfully! Do you need any further assistance?`
            : `Dạ yêu cầu dịch vụ phòng cho phòng ${roomToMention ? roomToMention : 'của quý khách'} đã được gửi tới bộ phận Buồng phòng rồi ạ! Quý khách có cần Rora hỗ trợ thêm gì nữa không ạ?`;
          triggerFollowUpPrompt(msg, isEn);
        }}
        onNotCheckedIn={handlePinNotCheckedIn}
      />
    );
  }

  const showProcessing = isRobotProcessing({ currentState, isProcessing, isTranscribing, isSpeechPending });
  const showEscortConfirmation = escortContext.stage === 'confirm' && !isProcessing && !isChatBlockedByWorkflow
    && !hasOtherGuestOverlay && !showLogoutModal && (currentState === 'RT-02' || currentState === 'RT-03');
  // Determine Robot Face mode (supports happy/smile emotion during workflows)
  const configuredFaceMode = isWorkflowRunning ? workflowFaceMode(activeStep) : null;
  const robotFaceMode = configuredFaceMode || (isWorkflowRunning && (activeStep?.params?.emotion === 'happy' || activeStep?.params?.emotion === 'smile')
    ? 'happy'
    : isSpeaking
      ? 'speaking'
      : (isWorkflowRunning && (activeStep?.type === 'LISTEN' || activeStep?.type === 'COMMUNICATE'))
        ? 'listening'
        : (isWorkflowRunning && activeStep?.type === 'GREET')
          ? 'welcome'
          : currentState === 'RT-01'
            ? 'sleeping'
            : currentState === 'RT-03'
              ? 'listening'
              : 'welcome');

  return (
    <div className="w-full h-[100dvh] bg-aurora-canvas overflow-hidden font-sans select-none relative">
      {showEscortConfirmation && (
        <EscortConfirmation
          destination={escortContext.destination}
          en={escortContext.en}
          listening={isListening}
          onReply={handleEscortReply}
        />
      )}
      {escort.active && !showEscortConfirmation && (
        <div className="absolute right-3 top-3 z-[100] flex max-w-[94vw] items-center gap-3 rounded-xl bg-stone-900 px-4 py-2 text-sm text-white shadow">
          <span role="status" className="min-w-0 [overflow-wrap:anywhere]">{escort.activeStatus === 'RETURNING'
            ? (escort.active.en ? 'Returning to patrol route' : 'Đang quay lại tuyến')
            : escort.active.name}
            {escort.unverified && <span role="alert" className="block text-amber-200">{escort.unverified}</span>}
            <span className="block text-amber-200">{escort.stopState === 'unknown'
              ? (escort.active.en ? 'Stop unconfirmed. Tap again to retry.' : 'Chưa xác nhận dừng. Chạm lại để thử.')
              : escort.reconnecting ? (escort.unverified ? null : escort.active.en ? 'Checking trip status…' : 'Đang kiểm tra lại chuyến đi…')
              : escort.stopState || escort.activeStatus === 'CANCELLING'
                ? (escort.active.en ? 'Waiting for stop confirmation…' : 'Đang chờ xác nhận dừng…') : null}</span>
          </span>
          {(escort.reconnecting || escort.activeStatus !== 'RETURNING') && <button
            type="button"
            disabled={escort.stopState === 'sending' || (!escort.reconnecting && escort.activeStatus === 'CANCELLING')}
            className="shrink-0 rounded-lg bg-red-700 px-3 py-2 font-semibold disabled:opacity-60"
            onClick={() => escort.cancel().catch(() => setAiResponseText(
              escort.active.en ? 'Stop not confirmed. Please try again.' : 'Chưa xác nhận được lệnh dừng. Quý khách thử lại ạ.'
            ))}
          >
            {escort.atDestination
              ? (escort.active.en ? 'Return to route' : 'Quay lại tuyến')
              : (escort.active.en ? 'Stop guidance' : 'Dừng dẫn đường')}
          </button>}
        </div>
      )}
      {/* Màn hình Trình chiếu Quảng cáo Cloudinary (Khi rảnh rỗi hoặc nhận lệnh push từ Admin) */}
      <video ref={phoneCameraRef} muted playsInline autoPlay aria-hidden="true" className="sr-only" />
      <RobotAdPlayer
        isOpen={!hasGuestOverlayOpen && (showParallelAds || showGuestAdPlaylist || (isStandby && !isWorkflowRunning && !guestPresent))}
        onClose={showGuestAdPlaylist ? undefined : () => {
          // Xe đang đi tuyến: chạm quảng cáo là khách muốn nói chuyện, báo xe dừng
          if (showParallelAds) {
            prime();
            parallelRun.requestGuest();
            return;
          }
          setStandbySource(null);
          resetStandbyTimer();
        }}
        ads={showParallelAds ? parallelRun.ads : showGuestAdPlaylist ? adPlaylist(activeStep, activeAds)
          : reduceMedia ? activeAds.filter(ad => ad.media_type !== 'VIDEO') : activeAds}
        pushedAd={!showParallelAds && !showGuestWaitAds && standbySource === 'push' ? pushedAd : null}
        language={language}
        guestGender={guestGender}
        guestAgeGroup={guestAgeGroup}
        onUserInteract={() => {
          if (showParallelAds || showGuestWaitAds) return;
          setStandbySource(null);
          resetStandbyTimer();
        }}
      />
      {showGuestWaitAds && (
        <div role="status" className="pointer-events-none fixed bottom-4 right-4 z-[60] rounded-lg bg-stone-950/85 px-3 py-2 text-xs font-medium text-white">
          {usePhoneBackup && phoneGuest.status === 'ready' ? 'Đang chờ khách bằng camera dự phòng'
            : usePhoneBackup && phoneGuest.status === 'loading' ? 'Đang mở camera dự phòng'
              : piGuest.status === 'ready' ? 'Đang chờ khách'
                : piGuest.status === 'loading' ? 'Đang mở camera Pi'
                  : piGuest.status === 'model_unavailable' ? 'Đang thử tải bộ nhận diện khuôn mặt'
                    : 'Camera Pi chưa có hình ảnh'}
        </div>
      )}

      {workflowSound && isWorkflowRunning && (
        <button type="button" className="fixed bottom-4 left-1/2 z-[90] -translate-x-1/2 rounded-full bg-stone-950 px-5 py-3 text-sm font-semibold text-white shadow-lg"
          onClick={() => { prime(); workflowSound.resume(); }}>
          {language === 'English' ? 'Tap to hear the robot' : 'Chạm để nghe robot nói'}
        </button>
      )}
      {isAdGuestGreeting && greetingNeedsSound && (
        <button type="button" className="fixed bottom-4 left-1/2 z-[65] -translate-x-1/2 rounded-full bg-stone-950 px-4 py-2 text-sm font-semibold text-white"
          onClick={() => { prime?.(); setGreetingAttempt((attempt) => attempt + 1); }}>
          Bật âm thanh để nghe lời chào
        </button>
      )}

      {isRecommendationStep && (
        <section className="absolute inset-0 z-[55] grid place-items-center overflow-y-auto bg-amber-50 p-4" aria-label="Gợi ý dịch vụ">
          <div className="w-full max-w-md rounded-2xl border border-[#E0D0B4] bg-white p-4 text-stone-900 shadow-lg">
            <h2 className="text-lg font-bold">{language === 'English' ? 'Suggested services' : 'Gợi ý dịch vụ'}</h2>
            <ul className="my-3 space-y-2">
              {!nodeSuggestions.length && <li className="text-sm text-stone-600">{language === 'English' ? 'Explore hotel amenities at the front desk.' : 'Quý khách có thể hỏi lễ tân về các tiện ích khách sạn.'}</li>}
              {nodeSuggestions.map((item) => <li key={item} className="rounded-lg bg-stone-100 px-3 py-2 text-sm">{item}</li>)}
            </ul>
            <button type="button" onClick={nextStep} className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-semibold text-white">
              {language === 'English' ? 'Continue' : 'Tiếp tục'}
            </button>
          </div>
        </section>
      )}

      {isFeedbackWorkflowStep(activeStep) && showWorkflowFeedback && (
        <section className="fixed inset-0 z-[75] grid place-items-center bg-black/40 p-4"
          role="dialog" aria-modal="true" aria-label={language === 'English' ? 'Feedback' : 'Đánh giá'}>
          <div className="w-full max-w-xl overflow-y-auto rounded-2xl bg-white shadow-xl">
            <KioskDisplayPreview
              activeStep={activeStep}
              stepRun={stepRun}
              feedbackState={feedbackState}
              onSubmitFeedback={submitWorkflowStepFeedback}
              onSkipFeedback={skipFeedback}
              language={language}
            />
          </div>
        </section>
      )}

      {/* Popup hình ảnh cơ sở vật chất (chỉ hình + nút X, không chữ đè) */}
      {activeFacilityAd?.media_url && (
        <div
          onClick={() => setActiveFacilityAd(null)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-fadeIn cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-[92vw] max-h-[86vh] flex items-center justify-center"
          >
            <img
              src={activeFacilityAd.media_url}
              alt="Facility promotion"
              className="max-w-full max-h-[84vh] rounded-2xl object-contain shadow-2xl"
            />
            <button
              type="button"
              onClick={() => setActiveFacilityAd(null)}
              className="absolute -top-3 -right-3 rounded-full bg-[#9E8055] border border-stone-600 p-2 text-white shadow-xl hover:bg-[#86693F] cursor-pointer"
              aria-label="Close facility popup"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}

      <MobileRobotScreen
        activeRoomNumber={authenticatedRoom}
        guestEmotion={guestEmotion}
        faceMode={configuredFaceMode}
        eyeExpression={configuredFaceMode ? null : activeEyeExpression}
        aiResponseText={aiResponseText}
        speechTiming={speechTiming}
        currentState={currentState}
        hasSpeechSupport={hasSupport}
        isAutoListen={isAutoListen}
        isListening={isListening}
        isTranscribing={isTranscribing}
        isSpeechPending={isSpeechPending}
        isProcessing={isProcessing}
        isSpeaking={isSpeaking}
        isSpeechActive={isSpeechActive}
        isWorkflowGuestTalking={isWorkflowGuestTalking}
        language={language}
        onLogout={() => {
          setLogoutError('');
          setLogoutPassword('');
          setShowLogoutModal(true);
        }}
        onResetSession={handleManualResetSession}
        onResetToIdle={resetToIdle}
        onPrime={prime}
        onStartTalk={handleStartTalk}
        onSubmitTalk={finishVoiceCapture}
        onStopSpeaking={handleStopSpeaking}
        onToggleAutoListen={() => setIsAutoListen((value) => !value)}
        onToggleLanguage={toggleLanguage}
        speechError={speechError}
        transcript={transcript}
        volumeLevel={volumeLevel}
        workflowDisplay={showWorkflowStep && isWorkflowRunning && activeWorkflow?.id !== 'wf-06-idle-promo' && ((activeStep?.type === 'SHOW' && !showGuestAdPlaylist) || activeStep?.type === 'MOVE' || activeStep?.type === 'LISTEN' || (activeStep?.type === 'COMMUNICATE' && !isWorkflowGuestTalking) || activeStep?.type === 'CREATE_REQUEST' || activeStep?.type === 'CHOICE' || activeStep?.type === 'RECOMMEND') ? (
          <KioskDisplayPreview
            activeStep={activeStep}
            stepRun={stepRun}
            transcript={transcript}
            isListening={isListening}
            silenceRemaining={silenceRemaining}
            waitingForGuest={waitingForAdGuest}
            onNextStep={waitingForAdGuest ? undefined : nextStep}
            choiceRemaining={choiceRemaining}
            onChooseOption={chooseOption}
            onCancelChoice={cancelChoice}
            requestState={systemRequestState}
            feedbackState={feedbackState}
            onSubmitFeedback={submitWorkflowStepFeedback}
            onSkipFeedback={skipFeedback}
            language={language}
            onSelectLanguage={toggleLanguage}
          />
        ) : null}
        workflowTrigger={null}
        availableWorkflows={availableWorkflows}
        onStartWorkflow={startWorkflow}
        onOpenFacilities={() => {
          resetToIdle();
          setIsFacilitiesModalOpen(true);
          const isEn = languageRef.current === 'English' || language === 'English';
          speak(
            isEn
              ? 'Here are all the 5-star facilities and amenities of our hotel.'
              : 'Dạ đây là toàn bộ cơ sở vật chất và tiện ích 5 sao của khách sạn ạ.',
            isEn ? 'en-US' : 'vi-VN'
          );
        }}
        onOpenOrderStatus={() => {
          updateStatusQueryType('food');
          if (activeRoomNumber) {
            handleRoomPickerSelect(activeRoomNumber);
          } else {
            setPinModalRoomNumber('');
            setPinModalAction('query_order_status');
            setPinModalItems('Kiểm tra trạng thái món ăn');
            setPinModalSuppressInitialSpeech(false);
            isPinModalOpenRef.current = true;
            setIsPinModalOpen(true);
          }
        }}
        onOpenServiceStatus={() => {
          updateStatusQueryType('service');
          if (activeRoomNumber) {
            handleRoomPickerSelect(activeRoomNumber);
          } else {
            setPinModalRoomNumber('');
            setPinModalAction('query_service_status');
            setPinModalItems('Kiểm tra tiến độ dọn phòng và dịch vụ');
            setPinModalSuppressInitialSpeech(false);
            isPinModalOpenRef.current = true;
            setIsPinModalOpen(true);
          }
        }}
        onOpenMaintenanceStatus={() => {
          updateStatusQueryType('maintenance');
          if (activeRoomNumber) {
            handleRoomPickerSelect(activeRoomNumber);
          } else {
            setPinModalRoomNumber('');
            setPinModalAction('query_maintenance_status');
            setPinModalItems('Kiểm tra tiến độ sửa chữa kỹ thuật');
            setPinModalSuppressInitialSpeech(false);
            isPinModalOpenRef.current = true;
            setIsPinModalOpen(true);
          }
        }}
        onOpenFoodMenu={() => {
          resetToIdle();
          setActiveRoomNumber(authenticatedRoom || null);
          setIsFoodMenuOpen(true);
          setIsRoomServiceMenuOpen(false);
          setIsMaintenanceMenuOpen(false);
          setIsBellmanMenuOpen(false);
          setIsTaxiModalOpen(false);
          setIsFacilitiesModalOpen(false);
        }}
        onOpenRoomService={() => {
          resetToIdle();
          setActiveRoomNumber(authenticatedRoom || null);
          setIsRoomServiceMenuOpen(true);
          setIsFoodMenuOpen(false);
          setIsMaintenanceMenuOpen(false);
          setIsBellmanMenuOpen(false);
          setIsTaxiModalOpen(false);
          setIsFacilitiesModalOpen(false);
        }}
        onOpenBellman={() => {
          resetToIdle();
          setActiveRoomNumber(authenticatedRoom || null);
          setBellmanMenuPrefill(null);
          setIsBellmanMenuOpen(true);
          setIsMaintenanceMenuOpen(false);
          setIsFoodMenuOpen(false);
          setIsRoomServiceMenuOpen(false);
          setIsTaxiModalOpen(false);
          setIsFacilitiesModalOpen(false);
        }}
        onOpenMaintenance={() => {
          resetToIdle();
          setActiveRoomNumber(authenticatedRoom || null);
          setIsMaintenanceMenuOpen(true);
          setIsFoodMenuOpen(false);
          setIsRoomServiceMenuOpen(false);
          setIsTaxiModalOpen(false);
          setIsFacilitiesModalOpen(false);
        }}
        onOpenTaxiBooking={() => {
          resetToIdle();
          handleTriggerTaxiBooking();
        }}
        taxiFlowStage={taxiFlowStage}
        onSelectTaxiSelfBooking={handleSelectTaxiSelfBooking}
        onSelectTaxiConciergeBooking={handleSelectTaxiConciergeBooking}
        onCancelTaxiFlow={handleCancelTaxiFlow}
        onSubmitTaxiRoomNumber={handleTaxiRoomProvided}
        onCloseAiResponse={() => setAiResponseText('')}
        navigationDestinationKey={navigationDestinationKey}
        navigationStep={navigationStep}
        onSelectDestination={handleSelectMapDestination}
        showQrModalExternal={isAutoQrModalOpen}
        qrCountdown={qrCountdown}
        onCloseQrModal={handleCloseQrModalOnly}
        onOpenQrModal={handleOpenQrModalManual}
        onCloseDirections={handleCloseDirections}
        onCallStaff={async () => {
          try {
            const req = await createConciergeRequest({
              title: 'Yêu cầu gọi video trực tiếp từ Khách tại Robot',
              room_number: activeRoomNumber || 'Main Lobby Robot',
              guest_name: 'Khách tại Sảnh',
              description: 'Khách bấm gọi hỗ trợ trực tiếp từ màn hình Robot Concierge',
              robot_id: activeRobotId,
            });
            const canonicalCode = req.ticket_code || req.id || `SUP-${Date.now()}`;
            setVideoCallSessionId(canonicalCode);
            setVideoCallTicketCode(req.ticket_code || canonicalCode);
            setIsVideoCallOpen(true);
          } catch (err) {
            const fallbackCode = `CCG-${Date.now()}`;
            setVideoCallSessionId(fallbackCode);
            setVideoCallTicketCode(fallbackCode);
            setIsVideoCallOpen(true);
          }
        }}
      />

      <div
        onClick={() => {
          prime();
          if (isSpeaking || isSpeakingRef.current || isSpeechActive || isSpeechActiveRef.current) {
            // Không dập tắt giọng đọc robot khi chạm vào khoảng trống màn hình
            return;
          }
          if ((currentState === 'RT-02' || currentState === 'RT-01') && !showProcessing) {
            handleStartTalk();
          }
        }}
        className="robot-desktop-ui w-full h-full flex-col justify-start items-center relative cursor-pointer"
      >

        {/* Top-Left Branding & Secret Multi-Tap Zone (Nhân viên: Gõ 5 lần liên tiếp để mở Đăng xuất) */}
        <div
          onClick={handleSecretAreaClick}
          className="absolute top-5 left-6 z-40 flex items-center gap-2.5 cursor-default select-none"
          title=""
        >
          <strong className="text-xs font-black tracking-widest text-stone-500/90 uppercase">HCROBOT</strong>
          <span className="w-1.5 h-1.5 rounded-full bg-stone-600" />
          <span className="text-[10px] font-semibold text-stone-500 uppercase tracking-wider">Aurora Grand Hotel</span>
        </div>

        {/* Top-Right Controls: Phòng hiện tại, Thoát phiên, Ngôn ngữ & Menu Dịch Vụ */}
        <div className="absolute top-5 right-5 z-40 flex items-center gap-2.5">
          {/* Active Room Session & Nút Thoát phiên cho Desktop (chỉ hiển thị khi phòng đã xác thực PIN) */}
          {authenticatedRoom && (
            <div className="flex items-center gap-2 bg-stone-900/85 backdrop-blur-md px-3 py-1.5 rounded-full border border-stone-700/80 shadow-lg animate-fadeIn">
              <span className="flex items-center gap-1.5 text-xs font-mono font-bold text-stone-200">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                {language === 'English' ? `Room ${authenticatedRoom}` : `Phòng ${authenticatedRoom}`}
              </span>
              <button
                type="button"
                onClick={handleManualResetSession}
                title={language === 'English' ? `Exit session for room ${authenticatedRoom}` : `Thoát phiên phòng ${authenticatedRoom}`}
                className="h-6 px-2.5 rounded-full bg-rose-950/70 hover:bg-rose-900 text-rose-200 hover:text-white border border-rose-800/60 text-[11px] font-medium flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 touch-manipulation"
                aria-label={language === 'English' ? 'Exit session' : 'Thoát phiên'}
              >
                <LogOut className="w-3 h-3 text-rose-400" />
                <span>{language === 'English' ? 'Exit' : 'Thoát phiên'}</span>
              </button>
            </div>
          )}

          {/* 1. Nút Icon Địa Cầu Chuyển Ngôn Ngữ (Tiếng Việt & English) */}
          <div className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShowLangMenu((prev) => !prev);
                setShowQuickMenu(false);
              }}
              className="w-9 h-9 rounded-full bg-stone-900/85 hover:bg-[#9E8055] text-stone-300 hover:text-white border border-stone-700/80 flex items-center justify-center shadow-lg backdrop-blur-md cursor-pointer transition-all active:scale-95"
              title={language === 'English' ? 'Switch Language' : 'Chọn ngôn ngữ'}
              aria-label={language === 'English' ? 'Switch Language' : 'Chọn ngôn ngữ'}
            >
              <Globe className="w-4 h-4 text-stone-300" />
            </button>

            {showLangMenu && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute top-11 right-0 w-44 rounded-2xl bg-stone-900/95 border border-stone-700/80 shadow-2xl p-1.5 backdrop-blur-xl z-50 text-left animate-in fade-in zoom-in-95 space-y-1"
              >
                <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500 px-2.5 py-1 border-b border-stone-800 flex items-center justify-between">
                  <span>{language === 'English' ? 'Language' : 'Ngôn ngữ'}</span>
                </div>

                {/* Tiếng Việt */}
                <button
                  type="button"
                  onClick={() => {
                    const changed = languageRef.current !== 'Tiếng Việt';
                    languageRef.current = 'Tiếng Việt';
                    setLanguage('Tiếng Việt');
                    setShowLangMenu(false);
                    if (changed && currentStateRef.current === 'RT-05' && navigationDestinationKey) {
                      const destObj = routeDestination(navigationDestinationKey, false);
                      if (destObj) {
                        const spoken =
                          (navigationStep === 2 && destObj.isDifferentFloor && destObj.step2Text) ||
                          destObj.step1Text ||
                          `Dạ đây là lộ trình tới ${destObj.name}.`;
                        setAiResponseText(spoken);
                        stopSpeaking();
                        speak(spoken, 'vi-VN');
                      }
                    }
                  }}
                  className={`w-full px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between transition-all cursor-pointer ${language === 'Tiếng Việt'
                    ? 'bg-stone-800 text-stone-100 border border-stone-600'
                    : 'text-stone-300 hover:bg-stone-800/60 hover:text-stone-100'
                    }`}
                >
                  <span className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-stone-700 text-[10px] font-bold text-stone-300">VI</span>
                    <span>Tiếng Việt</span>
                  </span>
                  {language === 'Tiếng Việt' && <Check className="w-3.5 h-3.5 text-stone-200" />}
                </button>

                {/* English */}
                <button
                  type="button"
                  onClick={() => {
                    const changed = languageRef.current !== 'English';
                    languageRef.current = 'English';
                    setLanguage('English');
                    setShowLangMenu(false);
                    if (changed && currentStateRef.current === 'RT-05' && navigationDestinationKey) {
                      const destObj = routeDestination(navigationDestinationKey, true);
                      if (destObj) {
                        const spoken =
                          (navigationStep === 2 && destObj.isDifferentFloor && destObj.step2Text) ||
                          destObj.step1Text ||
                          `Here is the route to ${destObj.name}.`;
                        setAiResponseText(spoken);
                        stopSpeaking();
                        speak(spoken, 'en-US');
                      }
                    }
                  }}
                  className={`w-full px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between transition-all cursor-pointer ${language === 'English'
                    ? 'bg-stone-800 text-stone-100 border border-stone-600'
                    : 'text-stone-300 hover:bg-stone-800/60 hover:text-stone-100'
                    }`}
                >
                  <span className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-stone-700 text-[10px] font-bold text-stone-300">EN</span>
                    <span>English</span>
                  </span>
                  {language === 'English' && <Check className="w-3.5 h-3.5 text-stone-200" />}
                </button>
              </div>
            )}
          </div>

          {/* 2. Nút Icon Menu Dịch Vụ */}
          <div className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShowQuickMenu((prev) => !prev);
                setShowLangMenu(false);
              }}
              className="w-9 h-9 rounded-full bg-stone-900/85 hover:bg-[#9E8055] text-stone-300 hover:text-white border border-stone-700/80 flex items-center justify-center shadow-lg backdrop-blur-md cursor-pointer transition-all active:scale-95"
              title={language === 'English' ? 'Services & Utilities Menu' : 'Menu Dịch vụ và Tiện ích'}
              aria-label={language === 'English' ? 'Services menu' : 'Menu dịch vụ'}
            >
              <Menu className="w-4 h-4 text-stone-300" />
            </button>

            {showQuickMenu && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute top-11 right-0 w-80 rounded-2xl bg-stone-900/95 border border-stone-700/80 shadow-2xl p-2.5 space-y-1.5 backdrop-blur-xl z-50 text-left animate-in fade-in zoom-in-95"
              >
                <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500 px-3 py-1 border-b border-stone-800 flex items-center justify-between">
                  <span>{language === 'English' ? 'Services Menu' : 'Menu Dịch vụ'}</span>
                  <span className="w-1.5 h-1.5 rounded-full bg-stone-500" />
                </div>

                {/* 2. Cơ Sở Vật Chất & Tiện Ích 5 Sao */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowQuickMenu(false);
                    setIsFacilitiesModalOpen(true);
                    const isEn = languageRef.current === 'English' || language === 'English';
                    speak(
                      isEn
                        ? 'Here are all the 5-star facilities and amenities of our hotel.'
                        : 'Dạ đây là toàn bộ cơ sở vật chất và tiện ích 5 sao của khách sạn ạ.',
                      isEn ? 'en-US' : 'vi-VN'
                    );
                  }}
                  className="w-full p-2.5 rounded-xl text-left hover:bg-stone-800/90 transition-all cursor-pointer flex items-center gap-3 group active:scale-[0.99]"
                >
                  <div className="w-8 h-8 rounded-lg bg-[#9E8055] border border-stone-700/80 text-stone-300 flex items-center justify-center shrink-0 group-hover:bg-[#86693F] group-hover:text-stone-100 group-hover:scale-105 transition-all">
                    <Building className="w-4 h-4 text-stone-300 group-hover:text-stone-100" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-stone-200 group-hover:text-white transition-colors">
                      {language === 'English' ? 'Hotel Facilities & Amenities' : 'Cơ sở vật chất & Tiện ích'}
                    </p>
                    <p className="text-[10px] text-stone-500 group-hover:text-stone-300 transition-colors">
                      {language === 'English' ? 'Infinity Pool, Spa, Gym, Sky Bar, Parking' : 'Hồ bơi vô cực, Spa, phòng tập, quầy bar, bãi xe'}
                    </p>
                  </div>
                </button>

                {/* 3. Thực Đơn Món Ăn & Đặt Nhà Hàng */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowQuickMenu(false);
                    stopSpeaking();
                    stopListening();
                    resetTranscript();
                    setActiveRoomNumber(authenticatedRoom || null);
                    setIsFoodMenuOpen(true);
                    setIsRoomServiceMenuOpen(false);
                    setIsMaintenanceMenuOpen(false);
                    setIsBellmanMenuOpen(false);
                    setIsTaxiModalOpen(false);
                    setIsFacilitiesModalOpen(false);
                  }}
                  className="w-full p-2.5 rounded-xl text-left hover:bg-stone-800/90 transition-all cursor-pointer flex items-center gap-3 group active:scale-[0.99]"
                >
                  <div className="w-8 h-8 rounded-lg bg-[#9E8055] border border-stone-700/80 text-stone-300 flex items-center justify-center shrink-0 group-hover:bg-[#86693F] group-hover:text-stone-100 group-hover:scale-105 transition-all">
                    <Utensils className="w-4 h-4 text-stone-300 group-hover:text-stone-100" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-stone-200 group-hover:text-white transition-colors">
                      {language === 'English' ? 'In-Room Dining Menu' : 'Thực đơn món ăn'}
                    </p>
                    <p className="text-[10px] text-stone-500 group-hover:text-stone-300 transition-colors">
                      {language === 'English' ? 'Order dishes & drinks to your room' : 'Danh mục món ăn & đặt ẩm thực tại phòng'}
                    </p>
                  </div>
                </button>

                {/* 3b. Dịch Vụ Phòng (Room Service) */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowQuickMenu(false);
                    stopSpeaking();
                    stopListening();
                    resetTranscript();
                    setActiveRoomNumber(authenticatedRoom || null);
                    setIsRoomServiceMenuOpen(true);
                    setIsFoodMenuOpen(false);
                    setIsMaintenanceMenuOpen(false);
                    setIsBellmanMenuOpen(false);
                    setIsTaxiModalOpen(false);
                    setIsFacilitiesModalOpen(false);
                  }}
                  className="w-full p-2.5 rounded-xl text-left hover:bg-stone-800/90 transition-all cursor-pointer flex items-center gap-3 group active:scale-[0.99]"
                >
                  <div className="w-8 h-8 rounded-lg bg-[#9E8055] border border-stone-700/80 text-stone-300 flex items-center justify-center shrink-0 group-hover:bg-[#86693F] group-hover:text-stone-100 group-hover:scale-105 transition-all">
                    <ConciergeBell className="w-4 h-4 text-stone-300 group-hover:text-stone-100" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-stone-200 group-hover:text-white transition-colors">
                      {language === 'English' ? 'In-Room Services & Amenities' : 'Dịch vụ buồng phòng'}
                    </p>
                    <p className="text-[10px] text-stone-500 group-hover:text-stone-300 transition-colors">
                      {language === 'English' ? 'Towels, bedding, in-room massage & laundry' : 'Khăn tắm, gối chăn, massage tại phòng & giặt ủi'}
                    </p>
                  </div>
                </button>

                {/* 3b1. Hành lý & Bellman */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowQuickMenu(false);
                    stopSpeaking();
                    stopListening();
                    resetTranscript();
                    setActiveRoomNumber(authenticatedRoom || null);
                    setBellmanMenuPrefill(null);
                    setIsBellmanMenuOpen(true);
                    setIsMaintenanceMenuOpen(false);
                    setIsFoodMenuOpen(false);
                    setIsRoomServiceMenuOpen(false);
                    setIsTaxiModalOpen(false);
                  }}
                  className="w-full p-2.5 rounded-xl text-left hover:bg-stone-800/90 transition-all cursor-pointer flex items-center gap-3 group active:scale-[0.99]"
                >
                  <div className="w-8 h-8 rounded-lg bg-[#9E8055] border border-stone-700/80 text-stone-300 flex items-center justify-center shrink-0 group-hover:bg-[#86693F] group-hover:text-stone-100 group-hover:scale-105 transition-all">
                    <Luggage className="w-4 h-4 text-stone-300 group-hover:text-stone-100" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-stone-200 group-hover:text-white transition-colors">
                      {language === 'English' ? 'Luggage & Bell Services' : 'Hỗ trợ hành lý'}
                    </p>
                    <p className="text-[10px] text-stone-500 group-hover:text-stone-300 transition-colors">
                      {language === 'English' ? 'Bring, store & retrieve bags, room moves' : 'Mang, gửi giữ hành lý & chuyển đồ sang phòng mới'}
                    </p>
                  </div>
                </button>

                {/* 3b2. Báo hỏng & Sửa chữa kỹ thuật */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowQuickMenu(false);
                    stopSpeaking();
                    stopListening();
                    resetTranscript();
                    setActiveRoomNumber(authenticatedRoom || null);
                    setIsMaintenanceMenuOpen(true);
                    setIsFoodMenuOpen(false);
                    setIsRoomServiceMenuOpen(false);
                    setIsTaxiModalOpen(false);
                  }}
                  className="w-full p-2.5 rounded-xl text-left hover:bg-stone-800/90 transition-all cursor-pointer flex items-center gap-3 group active:scale-[0.99]"
                >
                  <div className="w-8 h-8 rounded-lg bg-[#9E8055] border border-stone-700/80 text-stone-300 flex items-center justify-center shrink-0 group-hover:bg-[#86693F] group-hover:text-stone-100 group-hover:scale-105 transition-all">
                    <Wrench className="w-4 h-4 text-stone-300 group-hover:text-stone-100" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-stone-200 group-hover:text-white transition-colors">
                      {language === 'English' ? 'Repairs & Maintenance' : 'Báo hỏng & Sửa chữa'}
                    </p>
                    <p className="text-[10px] text-stone-500 group-hover:text-stone-300 transition-colors">
                      {language === 'English' ? 'AC, plumbing, electrical, door locks & status' : 'Điều hòa, điện nước, khóa phòng & tra cứu tiến độ'}
                    </p>
                  </div>
                </button>

                {/* 3c. Kiểm tra tiến độ dịch vụ phòng & dọn phòng */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowQuickMenu(false);
                    updateStatusQueryType('service');
                    isRoomPickerOpenRef.current = true;
                    setIsRoomPickerOpen(true);
                  }}
                  className="w-full p-2.5 rounded-xl text-left hover:bg-stone-800/90 transition-all cursor-pointer flex items-center gap-3 group active:scale-[0.99]"
                >
                  <div className="w-8 h-8 rounded-lg bg-[#9E8055] border border-stone-700/80 text-stone-300 flex items-center justify-center shrink-0 group-hover:bg-[#86693F] group-hover:text-stone-100 group-hover:scale-105 transition-all">
                    <Clock className="w-4 h-4 text-stone-300 group-hover:text-stone-100" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-stone-200 group-hover:text-white transition-colors">
                      {language === 'English' ? 'Housekeeping & Service Status' : 'Tiến độ dọn phòng & dịch vụ'}
                    </p>
                    <p className="text-[10px] text-stone-500 group-hover:text-stone-300 transition-colors">
                      {language === 'English' ? 'Check room cleaning, towels & massage status' : 'Tra cứu tiến độ dọn phòng, thêm khăn & massage'}
                    </p>
                  </div>
                </button>

                {/* 3c2. Kiểm tra tiến độ sửa chữa kỹ thuật */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowQuickMenu(false);
                    updateStatusQueryType('maintenance');
                    isRoomPickerOpenRef.current = true;
                    setIsRoomPickerOpen(true);
                  }}
                  className="w-full p-2.5 rounded-xl text-left hover:bg-stone-800/90 transition-all cursor-pointer flex items-center gap-3 group active:scale-[0.99]"
                >
                  <div className="w-8 h-8 rounded-lg bg-[#9E8055] border border-stone-700/80 text-stone-300 flex items-center justify-center shrink-0 group-hover:bg-[#86693F] group-hover:text-stone-100 group-hover:scale-105 transition-all">
                    <Wrench className="w-4 h-4 text-stone-300 group-hover:text-stone-100" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-stone-200 group-hover:text-white transition-colors">
                      {language === 'English' ? 'Technical Repair Status' : 'Tiến độ sửa chữa kỹ thuật'}
                    </p>
                    <p className="text-[10px] text-stone-500 group-hover:text-stone-300 transition-colors">
                      {language === 'English' ? 'Check room equipment repair status' : 'Tra cứu trạng thái xử lý sự cố thiết bị phòng'}
                    </p>
                  </div>
                </button>

                {/* 3d. Đặt Xe & Gọi Taxi */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowQuickMenu(false);
                    handleTriggerTaxiBooking();
                  }}
                  className="w-full p-2.5 rounded-xl text-left hover:bg-stone-800/90 transition-all cursor-pointer flex items-center gap-3 group active:scale-[0.99]"
                >
                  <div className="w-8 h-8 rounded-lg bg-[#9E8055] border border-stone-700/80 text-stone-300 flex items-center justify-center shrink-0 group-hover:bg-[#86693F] group-hover:text-stone-100 group-hover:scale-105 transition-all">
                    <Car className="w-4 h-4 text-stone-300 group-hover:text-stone-100" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-stone-200 group-hover:text-white transition-colors">
                      {language === 'English' ? 'Book Taxi & Lobby Ride' : 'Đặt xe & Gọi taxi'}
                    </p>
                    <p className="text-[10px] text-stone-500 group-hover:text-stone-300 transition-colors">
                      {language === 'English' ? '4 - 7 seater cars or airport transfer in 3-5 min' : 'Gọi xe 4 - 7 chỗ hoặc đưa đón sân bay trong 3-5 phút'}
                    </p>
                  </div>
                </button>

                {/* 4. Video & Poster Quảng Cáo Ưu Đãi */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowQuickMenu(false);
                    setStandbySource('manual');
                  }}
                  className="w-full p-2.5 rounded-xl text-left hover:bg-stone-800/90 transition-all cursor-pointer flex items-center gap-3 group active:scale-[0.99]"
                >
                  <div className="w-8 h-8 rounded-lg bg-[#9E8055] border border-stone-700/80 text-stone-300 flex items-center justify-center shrink-0 group-hover:bg-[#86693F] group-hover:text-stone-100 group-hover:scale-105 transition-all">
                    <Film className="w-4 h-4 text-stone-300 group-hover:text-stone-100" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-stone-200 group-hover:text-white transition-colors">
                      {language === 'English' ? 'Promotions & Highlights' : 'Ưu đãi & Quảng bá'}
                    </p>
                    <p className="text-[10px] text-stone-500 group-hover:text-stone-300 transition-colors">
                      {language === 'English' ? 'View hotel offers & promotional clips' : 'Xem thông tin ưu đãi & dịch vụ nổi bật'}
                    </p>
                  </div>
                </button>

                {/* 5. Gọi Lễ Tân / Nhân Viên Trực Tiếp */}
                <button
                  type="button"
                  onClick={async (e) => {
                    e.stopPropagation();
                    setShowQuickMenu(false);
                    try {
                      const req = await createConciergeRequest({
                        title: 'Yêu cầu gọi video trực tiếp từ Khách tại Robot',
                        room_number: activeRoomNumber || 'Main Lobby Robot',
                        guest_name: 'Khách tại Sảnh',
                        description: 'Khách bấm gọi hỗ trợ trực tiếp từ màn hình Robot Concierge',
                        robot_id: activeRobotId,
                      });
                      const canonicalCode = req.ticket_code || req.id || `SUP-${Date.now()}`;
                      setVideoCallSessionId(canonicalCode);
                      setVideoCallTicketCode(req.ticket_code || canonicalCode);
                      setIsVideoCallOpen(true);
                    } catch (err) {
                      const fallbackCode = `CCG-${Date.now()}`;
                      setVideoCallSessionId(fallbackCode);
                      setVideoCallTicketCode(fallbackCode);
                      setIsVideoCallOpen(true);
                    }
                  }}
                  className="w-full p-2.5 rounded-xl text-left hover:bg-stone-800/90 transition-all cursor-pointer flex items-center gap-3 group active:scale-[0.99]"
                >
                  <div className="w-8 h-8 rounded-lg bg-[#9E8055] border border-stone-700/80 text-stone-300 flex items-center justify-center shrink-0 group-hover:bg-[#86693F] group-hover:text-stone-100 group-hover:scale-105 transition-all">
                    <PhoneCall className="w-4 h-4 text-stone-300 group-hover:text-stone-100" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-stone-200 group-hover:text-white transition-colors">
                      {language === 'English' ? 'Call Front Desk Directly' : 'Gọi lễ tân trực tiếp'}
                    </p>
                    <p className="text-[10px] text-stone-500 group-hover:text-stone-300 transition-colors">
                      {language === 'English' ? 'Instant live video call assistance' : 'Kết nối cuộc gọi trực tuyến hỗ trợ tức thì'}
                    </p>
                  </div>
                </button>

              </div>
            )}
          </div>
        </div>

        {/* Trạng thái pin yếu (về trạm sạc / chờ nhân viên cắm sạc) */}
        {batteryStatusText && (
          <div className={`absolute ${isWorkflowRunning ? 'top-16' : 'top-5'} left-1/2 -translate-x-1/2 z-[60] px-5 py-2 rounded-full bg-amber-50/95 border border-amber-300 shadow-xl text-amber-900 text-xs font-bold animate-fadeIn`}>
            {batteryStatusText}
          </div>
        )}

        {/* Aurora Workflow Floating Status Banner (ẩn khi Chạy quảng cáo  để khách không bấm dừng làn) */}
        {isWorkflowRunning && !parallelRun.active && (
          <div className="absolute top-5 left-1/2 -translate-x-1/2 z-40 px-5 py-2 rounded-full bg-stone-900/90 border border-stone-700 shadow-xl backdrop-blur-md flex items-center gap-3 animate-fadeIn text-stone-200">
            <span className="w-2.5 h-2.5 rounded-full bg-stone-300 animate-pulse" />
            <span className="text-xs font-bold text-stone-200 tracking-wide uppercase">
              {activeWorkflow?.name}
            </span>
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-stone-800 text-stone-300 border border-stone-700">
              {language === 'English' ? 'STEP' : 'BƯỚC'} {currentStepIndex + 1}/{totalSteps}
            </span>
            {!waitingForAdGuest && <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                nextStep();
              }}
              className="px-2.5 py-1 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-stone-200 text-[10px] font-bold cursor-pointer transition-colors"
            >
              {language === 'English' ? 'Next' : 'Tiếp'}
            </button>}
          </div>
        )}

        {/* 2. Main Body Container */}
        <main className="w-full flex-1 px-16 py-[54px] flex items-center justify-center gap-16 overflow-hidden">

          {/* Render Workflow Kiosk Interface trực tiếp tại trung tâm màn hình robot (loại trừ wf-06-idle-promo) */}
          {requestPhase ? null : showWorkflowStep && isWorkflowRunning && activeWorkflow?.id !== 'wf-06-idle-promo' && ((activeStep?.type === 'SHOW' && !showGuestAdPlaylist) || activeStep?.type === 'MOVE' || activeStep?.type === 'LISTEN' || (activeStep?.type === 'COMMUNICATE' && !isWorkflowGuestTalking) || activeStep?.type === 'CREATE_REQUEST' || activeStep?.type === 'CHOICE') ? (
            <div className="w-[700px] max-h-[610px] bg-white/98 backdrop-blur-2xl border-2 border-[#E0D0B4]/90 rounded-3xl shadow-2xl p-4 sm:p-5 flex flex-col overflow-hidden animate-fadeIn">
              <KioskDisplayPreview
                activeStep={activeStep}
                stepRun={stepRun}
                transcript={transcript}
                isListening={isListening}
                silenceRemaining={silenceRemaining}
                waitingForGuest={waitingForAdGuest}
                onNextStep={waitingForAdGuest ? undefined : nextStep}
                choiceRemaining={choiceRemaining}
                onChooseOption={chooseOption}
                onCancelChoice={cancelChoice}
                requestState={systemRequestState}
                feedbackState={feedbackState}
                onSubmitFeedback={submitWorkflowStepFeedback}
                onSkipFeedback={skipFeedback}
                language={language}
                onSelectLanguage={toggleLanguage}
              />
            </div>
          ) : currentState === 'RT-05' ? (
            (() => {
              const isEnMap = language === 'English';
              const localizedNavDest = routeDestination(navigationDestinationKey, isEnMap);
              return (
                <div className="w-full flex justify-between items-center gap-8 animate-fadeIn">
                  {/* Left: 2D Floor Map with Google Maps style indoor wayfinding */}
                  <FloorMap
                    destinationKey={navigationDestinationKey}
                    language={language}
                    onSelectDestination={handleSelectMapDestination}
                    onClose={handleCloseDirections}
                    showInlineQr={Boolean(localizedNavDest?.isDifferentFloor)}
                    showQrModalExternal={isAutoQrModalOpen}
                    qrCountdown={qrCountdown}
                    onCloseQrModal={handleCloseQrModalOnly}
                    onOpenQrModal={handleOpenQrModalManual}
                    currentStepExternal={navigationStep}
                    onStepChange={setNavigationStep}
                    defaultZoom={1.0}
                  />

                  {/* Right: AI Answer & Step Instructions */}
                  <div className="w-[430px] h-[558px] flex flex-col justify-between items-start gap-4 shrink-0">
                    <div className="w-full flex flex-col gap-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-stone-700 tracking-wider uppercase">
                          {isEnMap ? 'Wayfinding Route' : 'Lộ trình di chuyển'}
                        </span>
                        <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded bg-[#F7F3EA] text-stone-700 border border-[#E0D0B4] uppercase">
                          {localizedNavDest?.floorLevel || (isEnMap ? 'FLOOR 5' : 'TẦNG 5')}
                        </span>
                      </div>

                      {/* AI Text Response */}
                      <div className="p-4 bg-white/95 rounded-2xl border border-[#E0D0B4] shadow-sm text-sm font-medium text-stone-800 leading-relaxed max-h-[140px] overflow-y-auto custom-scrollbar">
                        {aiResponseText ||
                          (isEnMap
                            ? `Route to ${localizedNavDest?.name || 'your destination'}. Please follow the map on the left.`
                            : `Lộ trình dẫn tới ${localizedNavDest?.name || 'điểm đến'}. Quý khách vui lòng theo dõi sơ đồ bên trái.`)}
                      </div>
                    </div>

                    {/* Step checklist */}
                    <div className="w-full flex flex-col gap-2.5">
                      <div
                        onClick={() => setNavigationStep(1)}
                        className={`p-3.5 rounded-xl border flex items-center gap-3 transition-all duration-300 shadow-sm cursor-pointer ${navigationStep === 1
                          ? 'bg-[#FCFAF4] border-[#9E8055] ring-1 ring-[#252823]/15 text-stone-950 font-bold'
                          : 'bg-white border-[#E0D0B4] text-stone-700 hover:border-stone-400'
                          }`}
                      >
                        <div className={`w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs shrink-0 ${navigationStep === 1 ? 'bg-[#9E8055] text-white' : 'bg-stone-200 text-stone-700'
                          }`}>1</div>
                        <span className="text-xs font-semibold">
                          {localizedNavDest?.step1Text || (isEnMap ? 'Walk straight to Elevator A in the lobby' : 'Đi thẳng tới Thang máy A ở sảnh')}
                        </span>
                      </div>

                      {localizedNavDest?.isDifferentFloor ? (
                        <>
                          <div
                            onClick={() => setNavigationStep(2)}
                            className={`p-3.5 rounded-xl border flex items-center gap-3 transition-all duration-300 shadow-sm cursor-pointer ${navigationStep === 2
                              ? 'bg-[#FCFAF4] border-[#9E8055] ring-1 ring-[#252823]/15 text-stone-950 font-bold'
                              : 'bg-white border-[#E0D0B4] text-stone-700 hover:border-stone-400'
                              }`}
                          >
                            <div className={`w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs shrink-0 ${navigationStep === 2 ? 'bg-[#9E8055] text-white' : 'bg-stone-200 text-stone-700'
                              }`}>2</div>
                            <span className="text-xs font-semibold">
                              {localizedNavDest?.step2Text ||
                                (isEnMap
                                  ? `Exit the elevator and follow the signs to ${localizedNavDest?.name}`
                                  : `Ra khỏi thang máy, rẽ theo biển báo tới ${localizedNavDest?.name}`)}
                            </span>
                          </div>
                          <div className="p-3.5 bg-[#F7F3EA] rounded-xl border border-[#E0D0B4] flex items-center gap-3 shadow-sm">
                            <div className="w-7 h-7 rounded-full bg-stone-800 text-white flex items-center justify-center font-bold text-xs shrink-0">3</div>
                            <span className="text-xs font-bold text-stone-900">
                              {isEnMap ? 'Arrive at:' : 'Đến nơi:'} {localizedNavDest?.name} ({localizedNavDest?.floorLevel})
                            </span>
                          </div>
                        </>
                      ) : (
                        <div className="p-3.5 bg-[#F7F3EA] rounded-xl border border-[#E0D0B4] flex items-center gap-3 shadow-sm">
                          <div className="w-7 h-7 rounded-full bg-stone-800 text-white flex items-center justify-center font-bold text-xs shrink-0">2</div>
                          <span className="text-xs font-bold text-stone-900">
                            {isEnMap
                              ? `Arrive at: ${localizedNavDest?.name} (Ground Floor)`
                              : `Đến nơi: ${localizedNavDest?.name} (Tầng Trệt)`}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Mobile QR Handoff Card (Quét QR mang theo bản đồ trên điện thoại) */}
                    <div
                      onClick={() => setIsAutoQrModalOpen(true)}
                      className={`w-full p-3 bg-white hover:bg-stone-50 rounded-2xl border transition-all duration-300 flex items-center gap-3.5 shadow-sm cursor-pointer ${isAutoQrModalOpen
                        ? 'border-[#9E8055] ring-1 ring-[#252823]/15'
                        : 'border-[#E0D0B4] hover:border-stone-400'
                        }`}
                    >
                      <div className="p-1.5 bg-white rounded-xl shrink-0 shadow-xs flex items-center justify-center border border-[#E0D0B4]">
                        <QRCodeSVG
                          value={qrMapUrl}
                          size={82}
                          level="M"
                          includeMargin={false}
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-stone-900 font-bold text-xs uppercase tracking-wide">
                            {isEnMap ? 'Scan QR to save route' : 'Quét mã QR lưu chỉ dẫn'}
                          </span>
                          {qrCountdown !== null && qrCountdown >= 0 && (
                            <span className="text-[10px] font-mono font-semibold text-stone-700 bg-[#F7F3EA] px-2 py-0.5 rounded border border-[#E0D0B4]">
                              {qrCountdown}s
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-stone-600 font-normal leading-tight mt-1">
                          {isEnMap
                            ? 'Scan the QR code to carry step-by-step directions on your mobile phone.'
                            : 'Quý khách có thể quét mã QR trên màn hình để lưu chỉ dẫn đường đi trên điện thoại nhé ạ.'}
                        </p>
                      </div>
                    </div>

                    {/* Reset Action */}
                    <div className="w-full flex flex-col gap-2">
                      <button
                        onClick={() => {
                          clearRouteGuidanceTimers();
                          stopSpeaking();
                          setNavigationStep(1);
                          setNavigationDestinationKey(null);
                          handleStartTalk();
                        }}
                        className="w-full py-4 bg-[#9E8055] text-white rounded-2xl font-bold flex items-center justify-center gap-2 hover:bg-[#86693F] active:scale-[0.99] transition-all cursor-pointer shadow-lg"
                      >
                        <span>{isEnMap ? 'GOT IT · CLOSE MAP' : 'TÔI ĐÃ NHỚ ĐƯỜNG · ĐÓNG BẢN ĐỒ'}</span>
                      </button>
                      <p className="text-[11px] text-center text-stone-500 font-medium">
                        {isEnMap ? (
                          <>You can say <strong>"Got it"</strong> or <strong>"Thank you"</strong> to close the map.</>
                        ) : (
                          <>Bạn có thể nói <strong>"Ok tôi đã nhớ"</strong> hoặc <strong>"Cảm ơn"</strong> để tự động đóng bản đồ.</>
                        )}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })()
          ) : showProcessing ? (
            <RobotProcessing isEn={language === 'English'} />
          ) : (
            <div className="flex flex-col items-center justify-center relative scale-100 sm:scale-105 transition-transform duration-500">
              {/* Khuôn mặt Robot */}
              <div
                onClick={() => {
                  if (isSpeaking) {
                    handleStopSpeaking();
                  } else if (currentState === 'RT-01' || currentState === 'RT-02') {
                    handleStartTalk();
                  }
                }}
                className={`cursor-pointer transition-transform duration-300 ${isSpeaking ? 'active:scale-95' : ''}`}
                title={isSpeaking ? (language === 'English' ? 'Tap to interrupt' : 'Chạm để ngắt lời') : (language === 'English' ? 'Tap to speak' : 'Chạm để nói chuyện')}
              >
                <RobotFace
                  mode={robotFaceMode}
                  eyeExpression={configuredFaceMode ? null : activeEyeExpression}
                  isSpeakingActive={isSpeaking}
                />
              </div>

              {/* 1. Khi đang nói (Speaking) hoặc có câu trả lời: Phụ đề động tinh giản (Floating Cinema Captions) */}
              {(aiResponseText || (isSpeaking && isWorkflowRunning && (activeStep?.type === 'GREET' || activeStep?.type === 'SPEAK') && (activeStep.params?.speech_text || activeStep.params?.greeting_text || activeStep.params?.text))) && (
                <FloatingCinemaSubtitle
                  speechTiming={speechTiming}
                  fullText={aiResponseText || (activeStep?.params?.speech_text || activeStep?.params?.greeting_text || activeStep?.params?.text)}
                  isSpeaking={isSpeaking}
                  isEn={language === 'English'}
                  onClose={() => {

                    setAiResponseText('');
                    setActiveFacilityAd(null);
                  }}
                />
              )}

              {/* 2. Khi đang nghe (Listening): Hiển thị AudioWave và trạng thái thu âm thực tế */}
              {currentState === 'RT-03' && !aiResponseText && (
                <div className="mt-6 flex flex-col items-center gap-3 animate-fadeIn">
                  <div className="px-6 py-3.5 bg-stone-900/90 backdrop-blur-xl border border-stone-700/80 rounded-2xl shadow-2xl flex items-center gap-4 text-stone-100 max-w-[620px]">
                    <AudioWave isActive={isListening} volumeLevel={volumeLevel} />
                    <div className="flex items-center text-left min-w-[200px]">
                      <span className="text-sm font-semibold text-stone-100">
                        {transcript ? `"${transcript}"` : (language === 'English' ? 'Listening...' : 'Đang lắng nghe...')}
                      </span>
                    </div>
                    {(transcript?.trim() || isSpeechActive) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (transcript?.trim()) handleStopTalkAndProcess(transcript);
                          else finishVoiceCapture();
                        }}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md transition-all active:scale-95 shrink-0 cursor-pointer"
                        title={language === 'English' ? 'Send question' : 'Gửi câu hỏi'}
                      >
                        {language === 'English' ? 'Send' : 'Gửi'}
                      </button>
                    )}
                  </div>
                  {speechError && (
                    <div className="px-4 py-2 bg-red-950/80 border border-red-700/80 rounded-xl text-red-200 text-xs font-medium max-w-md text-center shadow-lg">
                      {speechError}
                    </div>
                  )}
                </div>
              )}

              {/* 3. Khi ở trạng thái chờ (RT-01 hoặc RT-02): Dùng Icon làm chỉ thị tương tác quốc tế */}
              {(currentState === 'RT-01' || currentState === 'RT-02') && !aiResponseText && !isSpeaking && (
                <div className="mt-6 flex flex-col items-center gap-2 animate-fadeIn">
                  <div
                    onClick={(e) => {
                      e.stopPropagation();
                      handleStartTalk();
                    }}
                    className="px-5 py-2.5 bg-stone-900/85 hover:bg-[#9E8055] backdrop-blur-xl border border-stone-700/80 hover:border-stone-500 rounded-full shadow-2xl flex items-center gap-3.5 cursor-pointer transition-all active:scale-95 group text-stone-300 hover:text-stone-100"
                    title={language === 'English' ? 'Touch or speak to begin' : 'Chạm hoặc nói chuyện để bắt đầu'}
                    aria-label={language === 'English' ? 'Start conversation' : 'Bắt đầu giao tiếp'}
                  >
                    {/* Chấm trạng thái xám sáng theo chuẩn theme hệ thống */}
                    <span className="w-2 h-2 rounded-full bg-stone-300 animate-pulse group-hover:scale-125 transition-transform" />

                    {/* Icon Micro & Chỉ thị tương tác */}
                    <div className="flex items-center gap-2 text-stone-200 group-hover:text-white transition-colors">
                      <Mic className="w-4 h-4 text-stone-300 group-hover:text-white" />
                      <span className="text-xs font-semibold tracking-wide">
                        {language === 'English' ? 'Touch or speak' : 'Chạm hoặc nói'}
                      </span>
                    </div>

                    {/* Biểu tượng ngôn ngữ hiện tại */}
                    <div className="flex items-center gap-1 text-[10px] text-stone-500 bg-stone-800/90 px-2 py-0.5 rounded-full border border-stone-700/60 font-mono">
                      <Globe className="w-3 h-3 text-stone-500" />
                      <span>{language === 'English' ? 'EN' : 'VI'}</span>
                    </div>
                  </div>
                </div>
              )}

            </div>
          )}
        </main>

        {/* 3. Bottom Dev State Switcher (Chỉ là các hình tròn nhỏ màu xám/trung tính đại diện cho State, không chữ) */}
        <footer className={`absolute bottom-4 left-1/2 -translate-x-1/2 bg-stone-900/80 px-3.5 py-2 rounded-full flex items-center gap-3 shadow-2xl backdrop-blur-md border border-stone-800/80 z-10 transition-all duration-300 ${showProcessing || aiResponseText || isSpeaking ? 'opacity-0 pointer-events-none' : 'opacity-20 hover:opacity-100'
          }`}>
          {[
            { id: 'RT-01', name: 'Sleeping', activeColor: 'bg-stone-300 ring-2 ring-stone-200 scale-125', idleColor: 'bg-stone-700 hover:bg-stone-600' },
            { id: 'RT-02', name: 'Welcome', activeColor: 'bg-stone-100 ring-2 ring-white scale-125', idleColor: 'bg-stone-700 hover:bg-stone-600' },
            { id: 'RT-03', name: 'Listening', activeColor: 'bg-stone-400 ring-2 ring-stone-300 scale-125 animate-pulse', idleColor: 'bg-stone-700 hover:bg-stone-600' },
            { id: 'RT-04', name: 'Processing', activeColor: 'bg-stone-300 ring-2 ring-stone-200 scale-125 animate-pulse', idleColor: 'bg-stone-700 hover:bg-stone-600' },
            { id: 'RT-05', name: 'Route Guidance', activeColor: 'bg-stone-200 ring-2 ring-stone-100 scale-125', idleColor: 'bg-stone-700 hover:bg-stone-600' },
          ].map((st) => {
            const isActive = currentState === st.id;
            return (
              <button
                key={st.id}
                onClick={(e) => {
                  e.stopPropagation();
                  setCurrentState(st.id);
                }}
                className={`w-3 h-3 rounded-full transition-all cursor-pointer ${isActive ? st.activeColor : st.idleColor}`}
                title={`${st.id}: ${st.name}`}
              />
            );
          })}

          <div className="w-[1px] h-3.5 bg-stone-700 mx-0.5" />

          {/* Nút Standby Poster Dev Quick Toggle */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setStandbySource((source) => (source ? null : 'manual'));
            }}
            className={`px-2 py-0.5 rounded-full text-[9px] font-bold tracking-wider transition-all cursor-pointer ${isStandby
              ? 'bg-stone-200 text-stone-900 shadow-sm'
              : 'bg-stone-800 text-stone-400 hover:text-stone-200'
              }`}
            title="Bật/Tắt Chế độ Standby Poster Quảng Cáo"
          >
            POSTER
          </button>
        </footer>

        {/* Vùng chạm bí mật góc dưới bên phải dành riêng cho nhân viên (Vô hình hoàn toàn với khách hàng)
          Nhân viên: Chạm 5 lần liên tiếp hoặc Giữ 3 giây để mở Mật khẩu Đăng xuất.
          Hoặc bấm tổ hợp phím Ctrl + Shift + L (hoặc phím Esc 3 lần). */}
        <div
          onClick={handleSecretAreaClick}
          onTouchStart={handleSecretAreaTouchStart}
          onTouchEnd={handleSecretAreaTouchEnd}
          className="absolute bottom-0 right-0 w-16 h-16 z-40 cursor-default select-none opacity-0"
          title=""
          aria-hidden="true"
        />
      </div>

      {/* Modal Bảo Mật Nhập Mật Khẩu Đăng Xuất Robot (Phong cách Trang Chủ - Màu xám / Kem, Không Icon / Emoji) */}
      {showLogoutModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-white border border-[#E0D0B4] text-[#252823] rounded-3xl p-7 max-w-md w-full shadow-2xl space-y-5 relative">
            <button
              onClick={() => setShowLogoutModal(false)}
              className="absolute top-4 right-4 text-xs font-bold text-stone-500 hover:text-stone-700 transition-colors cursor-pointer px-2 py-1"
            >
              Đóng
            </button>

            <div className="space-y-1 border-b border-[#E0D0B4] pb-4">
              <h3 className="text-base font-black text-[#252823] tracking-tight">Mật Khẩu Đăng Xuất Robot</h3>
              <p className="text-xs text-stone-500 font-medium">Ngăn người dùng tự ý thoát khỏi màn hình</p>
            </div>

            {logoutError && (
              <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-xs font-bold text-red-700">
                {logoutError}
              </div>
            )}

            <form onSubmit={handleProtectedLogoutSubmit} className="space-y-4">
              <div>
                <label className="block text-[11px] font-bold text-stone-600 uppercase tracking-wider mb-1.5">
                  Mật khẩu bảo vệ
                </label>
                <input
                  type="password"
                  placeholder="Nhập mật khẩu"
                  value={logoutPassword}
                  onChange={(e) => setLogoutPassword(e.target.value)}
                  autoFocus
                  required
                  className="w-full px-4 py-2.5 rounded-2xl bg-[#FCFAF4] border border-[#E0D0B4] text-xs font-bold text-stone-900 outline-none focus:border-stone-600 transition-colors"
                />
              </div>

              <div className="flex items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowLogoutModal(false)}
                  className="flex-1 py-3 rounded-2xl bg-[#FCFAF4] hover:bg-[#F2ECE1] text-stone-700 border border-[#E0D0B4] font-bold text-xs transition-colors cursor-pointer"
                >
                  Hủy bỏ
                </button>
                <button
                  type="submit"
                  className="flex-1 py-3 rounded-2xl bg-[#F2ECE1] hover:bg-[#E5DCCD] text-stone-900 border border-[#C4AB82] font-bold text-xs transition-all shadow-sm cursor-pointer"
                >
                  Xác Nhận Đăng Xuất
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {requestPhase && (
        <div className="fixed inset-0 z-[80] grid place-items-center bg-black/40 p-3" role="dialog" aria-modal="true" aria-label={language === 'English' ? 'Guest service' : 'Dịch vụ khách'}>
          <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-xl bg-white p-5 text-stone-900 shadow-xl">
            <WorkflowGuestRequestPanel key={activeWorkflow.id + ':' + stepRun} workflowId={activeWorkflow.id}
              step={activeStep} followUpConfirmation={hasFollowUpConfirmationStep(activeWorkflow?.steps, currentStepIndex)}
              phase={requestPhase} session={guestRequest} setSession={setGuestRequest}
              speak={speak}
              english={language === 'English'} verifiedRoom={authenticatedRoom} sessionId={sessionId}
              onRoomVerified={room => { setAuthenticatedRoom(room); setActiveRoomNumber(room); }}
              onRoomServiceCompleted={markRoomServiceCompleted}
              onNext={nextStep} onCancel={stopWorkflow} />
          </div>
        </div>
      )}

      {/* Đã gỡ bỏ KioskPromoSlide wf-06-idle-promo theo yêu cầu để giữ khuôn mặt tương tác RT-02/RT-01 và Standby Poster */}

      {/* MESSENGER VIDEO CALL MODAL & CLOUDINARY RECORDING */}
      <MessengerVideoCallModal
        isOpen={isVideoCallOpen}
        sessionId={videoCallTicketCode || videoCallSessionId || sessionId}
        role="guest"
        callerName={language === 'English' ? 'Hotel Guest' : 'Khách lưu trú'}
        calleeName={language === 'English' ? 'Support Staff' : 'Nhân viên hỗ trợ'}
        roomNumber={activeRoomNumber ? (language === 'English' ? `Room ${activeRoomNumber}` : `Phòng ${activeRoomNumber}`) : ''}
        ticketCode={videoCallTicketCode}
        guestLanguage={language}
        onClose={() => {
          isVideoCallOpenRef.current = false;
          setIsVideoCallOpen(false);
          setVideoCallSessionId(null);
          setVideoCallTicketCode(null);
          setStandbySource(null);
          lastInteractionTimeRef.current = Date.now();
          setCurrentState('RT-02');
        }}
        onCallEnded={(recordRes) => {
          console.log('[RobotScreen] Call ended:', recordRes);
          isVideoCallOpenRef.current = false;
          setIsVideoCallOpen(false);
          setVideoCallSessionId(null);
          setVideoCallTicketCode(null);
          setStandbySource(null);
          lastInteractionTimeRef.current = Date.now();
          const isEn = language === 'English';
          triggerFollowUpPrompt(
            isEn
              ? 'Your support call has ended. Is there anything else I can assist you with?'
              : 'Dạ cuộc hỗ trợ trực tiếp đã kết thúc ạ. Em có thể hỗ trợ thêm gì cho quý khách nữa không ạ?',
            isEn
          );
        }}
      />

      {/* QUICK FEEDBACK SURVEY MODAL */}
      <RobotQuickFeedbackModal
        isOpen={isFeedbackModalOpen}
        autoSubmitOnExpire={false}
        onClose={handleCloseFeedback}
        sessionId={sessionId}
        roomNumber={authenticatedRoom || null}
        guestName={language === 'English' ? 'Hotel Guest' : 'Khách lưu trú'}
        language={language}
        onCompleted={handleFeedbackCompleted}
      />

      {/* 5-STAR HOTEL FACILITIES MODAL */}
      <RobotFacilitiesModal
        isOpen={isFacilitiesModalOpen}
        language={language}
        onClose={() => setIsFacilitiesModalOpen(false)}
        onNavigateToDestination={(destKey) => {
          setIsFacilitiesModalOpen(false);
          setNavigationDestinationKey(destKey);
          setCurrentState('RT-05');
          setIsAutoQrModalOpen(false);
          setQrCountdown(null);
          const isEn = languageRef.current === 'English' || language === 'English';
          const destObj = routeDestination(destKey, isEn) || getLocalizedDestination(destKey, isEn);
          const destName = destObj?.name || (isEn ? 'your destination' : 'tiện ích');
          const msg = isEn
            ? `Here is the route to ${destName}. You can view the map or scan the QR code on the screen.`
            : `Dạ đây là lộ trình tới ${destName}. Quý khách có thể xem bản đồ hoặc quét mã QR trên màn hình nhé ạ.`;
          setAiResponseText(msg);
          speak(msg, isEn ? 'en-US' : 'vi-VN');
        }}
        onOpenFoodMenu={() => {
          setIsFacilitiesModalOpen(false);
          setIsFoodMenuOpen(true);
          setIsMaintenanceMenuOpen(false);
          setIsBellmanMenuOpen(false);
          setIsRoomServiceMenuOpen(false);
        }}
        onSpeak={(text) => speak(text, language === 'English' ? 'en-US' : 'vi-VN')}
        onAskFacilityWithAI={async (facility) => {
          const isEnLang = language === 'English';
          const prompt = isEnLang
            ? `Please briefly and accurately introduce "${facility.name}" based strictly on the hotel Knowledge Base.`
            : `Hãy giới thiệu ngắn gọn, chính xác về "${facility.name}" dựa trên tài liệu thông tin của khách sạn.`;
          const kbCtx = facility.kbContext || facility.knowledge?.summary || null;
          const chatRes = await sendChatPrompt(
            prompt,
            kbCtx,
            language,
            'neutral',
            sessionId,
            authenticatedRoom || null
          );
          const reply = chatRes?.response || facility.knowledge?.summary || '';
          if (reply) {
            const langCode = chatRes?.lang_code || (isEnLang ? 'en-US' : 'vi-VN');
            setAiResponseText(reply);
            speak(reply, langCode, undefined, undefined, chatRes?.speech_audio || null);
          }
          return reply;
        }}
      />

      {/* ROOM PICKER MODAL (KIỂM TRA TIẾN ĐỘ ĐƠN MÓN & DỊCH VỤ DỌN PHÒNG - 100% CẢM ỨNG ON-SCREEN) */}
      <RoomPickerModal
        isOpen={isRoomPickerOpen}
        language={language}
        onClose={() => {
          isRoomPickerOpenRef.current = false;
          setIsRoomPickerOpen(false);
        }}
        onSelectRoom={handleRoomPickerSelect}
        title={
          statusQueryType === 'service'
            ? (language === 'English' ? 'Check Housekeeping & Room Service Status' : 'Kiểm Tra Tiến Độ Dịch Vụ & Dọn Phòng')
            : (statusQueryType === 'maintenance'
              ? (language === 'English' ? 'Check Technical Repair Status' : 'Kiểm Tra Tiến Độ Sửa Chữa Kỹ Thuật')
              : (statusQueryType === 'food'
                ? (language === 'English' ? 'Check Food Order Status' : 'Kiểm Tra Trạng Thái Món Ăn')
                : (language === 'English' ? 'Check Order & Service Status' : 'Kiểm Tra Tiến Độ Đơn Hàng & Dịch Vụ')))
        }
        subtitle={
          statusQueryType === 'service'
            ? (language === 'English' ? 'Please choose your room number so Rora can check housekeeping progress' : 'Quý khách vui lòng chọn số phòng để Rora báo tiến độ dọn phòng và dịch vụ phòng ạ')
            : (statusQueryType === 'maintenance'
              ? (language === 'English' ? 'Please choose your room number so Rora can check technical repair progress' : 'Quý khách vui lòng chọn số phòng để Rora báo tiến độ sửa chữa thiết bị ạ')
              : (statusQueryType === 'food'
                ? (language === 'English' ? 'Please choose your room number so Rora can check cooking progress' : 'Quý khách vui lòng chọn số phòng để Rora báo tiến độ đơn món ngay ạ')
                : (language === 'English' ? 'Please choose your room number so Rora can check your order and request progress' : 'Quý khách vui lòng chọn số phòng để Rora kiểm tra tiến độ ngay ạ')))
        }
        iconType={statusQueryType === 'service' ? 'concierge' : (statusQueryType === 'maintenance' ? 'wrench' : (statusQueryType === 'food' ? 'utensils' : 'concierge'))}
      />

      {/* ROOM PIN VERIFICATION MODAL (KIOSK TOUCH NUMPAD) */}
      <RoomPinModal
        language={language}
        speak={speak}
        suppressInitialSpeech={pinModalSuppressInitialSpeech}
        isOpen={isPinModalOpen}
        onClose={(reason) => {
          if (reason === 'manual') {
            stopSpeaking();
            setActiveRoomNumber(authenticatedRoom || null);
          }
          isPinModalOpenRef.current = false;
          setIsPinModalOpen(false);
          setPinModalSuppressInitialSpeech(false);
        }}
        roomNumber={pinModalRoomNumber}
        onRoomSelect={(room) => setPinModalRoomNumber(room)}
        pendingAction={pinModalAction}
        sessionId={sessionId}
        pendingItems={pinModalItems}
        // Catalog requests are sent once, with their service code, by the post-PIN dispatcher.
        skipTicketCreation={pinModalAction !== 'bellman' || Boolean(pinModalCatalog)}
        onVerifiedSuccess={handlePinVerifiedSuccess}
        onNotCheckedIn={handlePinNotCheckedIn}
        onForgotPin={handleForgotPinFallback}
      />

      {/* MODAL ĐẶT XE & GỌI TAXI NHANH (FAST-PATH & TOUCH KIOSK) */}
      <RobotTaxiModal
        isOpen={isTaxiModalOpen}
        onClose={handleCloseTaxiModal}
        initialMode={taxiModalInitialMode}
        initialRequest={taxiInitialRequest}
        destination={taxiDestinationRef.current}
        language={language}
        activeRoomNumber={authenticatedRoom}
        speak={speak}
        onSuccess={() => {
          taxiCompletedRef.current = true;
          markRoomServiceCompleted(authenticatedRoom);
        }}
        onSelfBookingOpened={() => {
          markRoomServiceCompleted(authenticatedRoom);
        }}
      />

      {/* POP-UP HỎI VÀ GỌI CONCIERGE KHI PHÁT HIỆN KHÁCH KHÓ CHỊU */}
      <EmotionAssistanceModal
        isOpen={isUnhappyAssistanceOpen}
        onConfirm={handleConfirmCallConcierge}
        onDismiss={handleDismissUnhappyAssistance}
        language={language}
      />
    </div>
  );
};
