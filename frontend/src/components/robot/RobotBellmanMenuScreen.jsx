import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArchiveRestore,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpFromLine,
  Building,
  CheckCircle2,
  Clock,
  DoorOpen,
  Edit3,
  Luggage,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import { RoomPinModal, getRoomPinPrompt } from './RoomPinModal';
import { MenuVoiceButton, MenuVoiceSubtitle } from './MenuVoiceBar';
import { useMenuVoiceInteraction } from '../../hooks/useMenuVoiceInteraction';
import { isMenuConfirmVoice, matchBellmanVoiceCommand } from '../../utils/menuVoiceAssistant';
import { RoomPickerModal } from './RoomPickerModal';
import { createBellRequest, fetchRoomBellStatus } from '../../services/operationsApi';

// Keys must match backend app/services/bell_request_service.py BELL_SERVICES.
export const BELL_SERVICE_OPTIONS = [
  {
    key: 'luggage_delivery',
    group: 'luggage',
    icon: ArrowUpFromLine,
    nameVi: 'Mang hành lý lên phòng',
    nameEn: 'Bring luggage to room',
    descVi: 'Nhân viên hành lý mang hành lý từ sảnh hoặc xe lên tận phòng.',
    descEn: 'A bellman brings your bags from the lobby or car to your room.',
  },
  {
    key: 'luggage_pickup',
    group: 'luggage',
    icon: ArrowDownToLine,
    nameVi: 'Lấy hành lý xuống sảnh',
    nameEn: 'Take luggage down to lobby',
    descVi: 'Khi trả phòng hoặc ra xe, nhân viên lên phòng lấy hành lý xuống.',
    descEn: 'At check-out or departure, a bellman collects your bags from the room.',
  },
  {
    key: 'luggage_storage',
    group: 'luggage',
    icon: Luggage,
    nameVi: 'Gửi giữ hành lý',
    nameEn: 'Store luggage',
    descVi: 'Giữ hành lý miễn phí tại quầy hành lý trước khi nhận hoặc sau khi trả phòng.',
    descEn: 'Free luggage storage at the Bell desk before check-in or after check-out.',
  },
  {
    key: 'luggage_retrieval',
    group: 'luggage',
    icon: ArchiveRestore,
    nameVi: 'Lấy lại hành lý đã gửi',
    nameEn: 'Retrieve stored luggage',
    descVi: 'Nhân viên lấy lại hành lý đã gửi và giao cho quý khách.',
    descEn: 'A bellman brings back the bags you stored with us.',
  },
  {
    key: 'room_move',
    group: 'room_move',
    icon: DoorOpen,
    nameVi: 'Chuyển đồ sang phòng mới',
    nameEn: 'Room move assistance',
    descVi: 'Chuyển hành lý và đồ đạc sang phòng mới. Lễ tân xác nhận phòng mới.',
    descEn: 'We move your belongings to the new room. Front Desk confirms the new room.',
  },
];

const GROUPS = [
  { id: 'luggage', nameVi: 'Hành Lý', nameEn: 'Luggage', icon: Luggage },
  { id: 'room_move', nameVi: 'Chuyển Phòng', nameEn: 'Room Move', icon: DoorOpen },
];

const BAG_OPTIONS = ['1', '2', '3', '4+'];
const TIME_OPTIONS = [
  { id: 'now', vi: 'Ngay bây giờ', en: 'Right now' },
  { id: '15', vi: 'Sau 15 phút', en: 'In 15 min' },
  { id: '30', vi: 'Sau 30 phút', en: 'In 30 min' },
];

export const bellServiceLabel = (key, isEn) => {
  const option = BELL_SERVICE_OPTIONS.find((o) => o.key === key);
  if (!option) return isEn ? 'Luggage assistance' : 'Hỗ trợ hành lý';
  return isEn ? option.nameEn : option.nameVi;
};

// Spoken/printed result of a Bellman request created through the API.
export const bellRequestMessage = (result, isEn) => {
  const label = bellServiceLabel(result?.bell_service, isEn);
  const room = result?.location || result?.room_number || '';
  const code = result?.ticket_code;
  if (result?.duplicate) {
    return isEn
      ? `Room ${room} already has an open request "${label}" (#${code}). No new ticket was created.`
      : `Phòng ${room} đã có yêu cầu "${label}" đang chờ xử lý (#${code}). Không tạo thêm phiếu mới.`;
  }
  const isRoomMove = result?.bell_service === 'room_move';
  return isEn
    ? `Your request "${label}" for Room ${room} has been sent to the Bell team (ticket #${code}).${isRoomMove ? ' Front Desk will confirm your new room.' : ''}`
    : `Dạ yêu cầu "${label}" của Phòng ${room} đã được gửi tới bộ phận Hành lý, mã phiếu #${code}.${isRoomMove ? ' Lễ tân sẽ xác nhận phòng mới với quý khách.' : ''}`;
};

const statusBadge = (status, isEn) => {
  const s = (status || '').toLowerCase();
  if (s === 'completed' || s === 'resolved' || s === 'done') {
    return { cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: isEn ? 'Completed' : 'Đã hoàn tất' };
  }
  if (s === 'in progress' || s === 'assigned') {
    return { cls: 'bg-stone-100 text-stone-800 border-stone-300', label: isEn ? 'On the way' : 'Đang xử lý' };
  }
  return { cls: 'bg-[#F5F2EB] text-stone-600 border-[#E3DFD5]', label: isEn ? 'Pending' : 'Chờ tiếp nhận' };
};

export const RobotBellmanMenuScreen = ({
  language = 'English',
  activeRoomNumber = '',
  authenticatedRoom = null,
  sessionId = null,
  onPinVerifiedSuccess = () => { },
  onRoomChange = () => { },
  onClose = () => { },
  onRequestSuccess = () => { },
  onNotCheckedIn = () => { },
  lastVoiceTranscript = null,
  voiceReplyText = '',
  isListening = false,
  isSpeaking = false,
  transcript = '',
  speak = null,
  onStartTalk = null,
  onStopSpeaking = null,
  onUnhandledVoice = null,
}) => {
  // Follow the guest conversation, independently of the staff portal language.
  const isEn = language === 'English' || language === 'EN';

  const [activeGroup, setActiveGroup] = useState(GROUPS[0].id);
  const [selected, setSelected] = useState(null);
  const [bagCount, setBagCount] = useState('1');
  const [timePref, setTimePref] = useState('now');
  const [targetRoom, setTargetRoom] = useState(activeRoomNumber || '');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [successTicket, setSuccessTicket] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  const [isStatusModalOpen, setIsStatusModalOpen] = useState(false);
  const [statusData, setStatusData] = useState(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState(false);

  const [isPinModalOpen, setIsPinModalOpen] = useState(false);
  const [pinActionTarget, setPinActionTarget] = useState('submit'); // 'submit' | 'status'
  const [isLocalPinVerified, setIsLocalPinVerified] = useState(false);
  const [isRoomPickerOpen, setIsRoomPickerOpen] = useState(false);
  const [pendingLostFoundText, setPendingLostFoundText] = useState(null);
  const [voiceSubmitTick, setVoiceSubmitTick] = useState(0);
  const usedVoiceRef = useRef(false);
  const voiceActionRef = useRef(null);

  const isRoomAuth = Boolean(
    targetRoom &&
    ((authenticatedRoom && String(authenticatedRoom).trim() === String(targetRoom).trim()) || isLocalPinVerified)
  );

  useEffect(() => {
    if (activeRoomNumber && String(activeRoomNumber).trim()) {
      setTargetRoom(String(activeRoomNumber).trim());
    }
  }, [activeRoomNumber]);

  useEffect(() => {
    if (!selected || isRoomPickerOpen || isPinModalOpen) return;

    const handleTouchMove = (e) => {
      const isInsideDrawer = e.target?.closest?.('.bellman-drawer-scrollable');
      if (!isInsideDrawer) {
        e.preventDefault();
      }
    };

    window.addEventListener('touchmove', handleTouchMove, { passive: false });
    return () => {
      window.removeEventListener('touchmove', handleTouchMove);
    };
  }, [selected, isRoomPickerOpen, isPinModalOpen]);

  const handleTargetRoomChange = (room) => {
    setTargetRoom(room);
    onRoomChange(room);
    if (authenticatedRoom && String(authenticatedRoom).trim() !== String(room).trim()) {
      setIsLocalPinVerified(false);
    }
  };

  const submitLostFoundVoice = useCallback(async (room, spokenText) => {
    const cleanRoom = String(room || '').trim();
    if (!cleanRoom || submittingRef.current) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    setErrorMsg('');
    try {
      const ticket = await createBellRequest({
        title: `Báo cáo đồ thất lạc Phòng ${cleanRoom}: ${spokenText}`,
        location: cleanRoom,
        guest_name: `Guest (Room ${cleanRoom})`,
        reporter: 'HCRobot Bellman Voice Menu',
        description: `Khách báo tại Menu Bellman: ${spokenText}`,
        request_type: 'lost_found',
      });
      setSuccessTicket(ticket);
      setSelected(null);
      onRequestSuccess(ticket);
    } catch (err) {
      setErrorMsg(err?.message || (isEn ? 'Could not submit lost & found report.' : 'Chưa gửi được báo cáo đồ thất lạc.'));
    } finally {
      setIsSubmitting(false);
      submittingRef.current = false;
    }
  }, [isEn, onRequestSuccess]);

  useEffect(() => {
    voiceActionRef.current = { submitLostFound: submitLostFoundVoice };
  }, [submitLostFoundVoice]);

  const {
    voiceReply,
    clearVoiceReply,
    announce,
    toggleVoice,
  } = useMenuVoiceInteraction({
    lastVoiceTranscript,
    voiceReplyText,
    speak,
    onStartTalk,
    onStopSpeaking,
    isSpeaking,
    isEn,
    onUnhandledVoice,
    onVoiceCommand: (text) => {
      usedVoiceRef.current = true;
      const cmd = matchBellmanVoiceCommand(text, BELL_SERVICE_OPTIONS);
      const isConfirm = isMenuConfirmVoice(text);
      if (cmd?.roomNumber) {
        handleTargetRoomChange(cmd.roomNumber);
      }
      const effectiveRoom = cmd?.roomNumber || targetRoom;
      const effectiveAuth = Boolean(
        effectiveRoom &&
        ((authenticatedRoom && String(authenticatedRoom).trim() === String(effectiveRoom).trim()) || isLocalPinVerified)
      );

      if (cmd?.isLostFound) {
        if (!effectiveRoom) {
          setPendingLostFoundText(cmd.rawText);
          setIsRoomPickerOpen(true);
          announce(isEn ? 'Please select your room number so I can submit your lost item report.' : 'Quý khách vui lòng chọn số phòng để em gửi báo cáo đồ thất lạc tới bộ phận Hành lý nhé ạ.');
          return true;
        }
        if (!effectiveAuth) {
          setPendingLostFoundText(cmd.rawText);
          setPinActionTarget('submit');
          setIsPinModalOpen(true);
          announce(getRoomPinPrompt(effectiveRoom, isEn), { relisten: false });
          return true;
        }
        submitLostFoundVoice(effectiveRoom, cmd.rawText);
        return true;
      }

      if (cmd?.service) {
        setActiveGroup(cmd.service.group);
        setSelected(cmd.service);
        setBagCount(cmd.bagCount || '1');
        setErrorMsg('');
        const label = isEn ? cmd.service.nameEn : cmd.service.nameVi;
        if (isConfirm) {
          setVoiceSubmitTick((n) => n + 1);
        } else {
          announce(
            isEn
              ? `Selected "${label}" (${cmd.bagCount || 1} bag). Say Confirm or tap Send Request.`
              : `Dạ em đã chọn dịch vụ "${label}" (${cmd.bagCount || 1} kiện). Quý khách nói Xác nhận hoặc chạm Gửi yêu cầu để chuyển bộ phận Hành lý ạ.`
          );
        }
        return true;
      }

      if (isConfirm) {
        if (selected) {
          setVoiceSubmitTick((n) => n + 1);
        } else {
          announce(isEn ? 'Please choose a luggage service first.' : 'Quý khách muốn chọn dịch vụ hành lý nào (mang hành lý lên phòng, gửi giữ hành lý hay chuyển phòng) ạ?');
        }
        return true;
      }

      return false;
    },
  });

  useEffect(() => {
    if (successTicket && usedVoiceRef.current) {
      usedVoiceRef.current = false;
      announce(bellRequestMessage(successTicket, isEn));
    }
  }, [successTicket, isEn, announce]);

  useEffect(() => {
    if (errorMsg && usedVoiceRef.current) {
      announce(errorMsg);
    }
  }, [errorMsg, announce]);

  const services = useMemo(
    () => BELL_SERVICE_OPTIONS.filter((s) => s.group === activeGroup),
    [activeGroup]
  );

  const loadRoomStatus = useCallback(async (room) => {
    const value = String(room || '').trim();
    if (!value) return;
    setIsLoadingStatus(true);
    try {
      setStatusData(await fetchRoomBellStatus(value));
    } finally {
      setIsLoadingStatus(false);
    }
  }, []);

  const handleOpenStatusModal = useCallback(() => {
    if (!targetRoom || !String(targetRoom).trim()) {
      setIsRoomPickerOpen(true);
      return;
    }
    if (!isRoomAuth) {
      setPinActionTarget('status');
      setIsPinModalOpen(true);
      return;
    }
    setIsStatusModalOpen(true);
    loadRoomStatus(targetRoom);
  }, [targetRoom, isRoomAuth, loadRoomStatus]);

  const handleSelect = (service) => {
    setSelected(service);
    setBagCount('1');
    setTimePref('now');
    setErrorMsg('');
  };

  const doSubmitRequest = async (room = targetRoom) => {
    if (submittingRef.current || !selected) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    setErrorMsg('');
    const location = String(room).trim();
    const label = isEn ? selected.nameEn : selected.nameVi;
    const time = TIME_OPTIONS.find((t) => t.id === timePref);
    const description = [
      label,
      isEn ? `${bagCount} bag(s)` : `${bagCount} kiện`,
      isEn ? time.en : time.vi,
    ].join(' · ');
    try {
      const res = await createBellRequest({
        title: label,
        location,
        description,
        service_key: selected.key,
        source: 'HCRobot Kiosk Screen',
      });
      setSuccessTicket(res);
      setSelected(null);
      if (!res.duplicate) {
        onRequestSuccess({ ...res, room_number: location });
      }
    } catch (err) {
      console.error('[RobotBellmanMenuScreen] Submit error:', err);
      setErrorMsg(
        isEn ? 'Could not send your request. Please try again.' : 'Không thể gửi yêu cầu. Quý khách vui lòng thử lại.'
      );
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleConfirmSubmit = async () => {
    if (!targetRoom || !String(targetRoom).trim()) {
      setIsRoomPickerOpen(true);
      return;
    }
    if (!isRoomAuth) {
      setPinActionTarget('submit');
      setIsPinModalOpen(true);
      return;
    }
    await doSubmitRequest();
  };

  const handlePinSuccess = (res, room) => {
    const verified = room || (typeof res === 'string' ? res : res?.room_number) || String(targetRoom).trim();
    setIsLocalPinVerified(true);
    setIsPinModalOpen(false);
    onPinVerifiedSuccess(verified);
    if (pinActionTarget === 'status') {
      setIsStatusModalOpen(true);
      loadRoomStatus(verified);
    } else {
      doSubmitRequest(verified);
    }
  };

  useEffect(() => {
    if (voiceSubmitTick > 0) {
      handleConfirmSubmit();
    }
  }, [voiceSubmitTick]);

  const roomText = targetRoom ? `${isEn ? 'Room' : 'Phòng'} ${targetRoom}` : isEn ? 'Select Room' : 'Chọn số phòng';

  return (
    <div className="fixed inset-0 w-full h-[100dvh] max-h-[100dvh] bg-[#F5F2EB] text-[#1A1917] select-none flex overflow-hidden font-sans z-50 overscroll-none touch-none">
      {/* 1. LEFT SIDEBAR: NHÓM DỊCH VỤ & THOÁT VỀ ROBOT */}
      <aside className="w-[calc(10rem+env(safe-area-inset-left,0px))] sm:w-[calc(11.5rem+env(safe-area-inset-left,0px))] shrink-0 bg-[#EFECE4] border-r border-[#E3DFD5] flex flex-col h-full pl-[max(0.75rem,env(safe-area-inset-left,0px))]">
        <div className="h-12 sm:h-14 px-3 border-b border-[#E3DFD5] flex items-center shrink-0">
          <h2 className="text-xs sm:text-sm font-black text-stone-900 truncate">{isEn ? 'Luggage' : 'Hành Lý'}</h2>
        </div>

        <nav className="flex-1 overflow-y-auto p-2 space-y-1.5 custom-scrollbar">
          {GROUPS.map((group) => {
            const GroupIcon = group.icon;
            const isActive = activeGroup === group.id;
            return (
              <button
                key={group.id}
                type="button"
                onClick={() => setActiveGroup(group.id)}
                aria-pressed={isActive}
                className={`w-full p-2.5 rounded-xl text-left flex items-center gap-2.5 transition-all cursor-pointer ${isActive ? 'bg-[#1A1917] text-white shadow-xs font-bold' : 'hover:bg-[#E5E1D8] text-stone-700 font-medium'
                  }`}
              >
                <GroupIcon className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-stone-500'}`} />
                <span className="text-xs truncate">{isEn ? group.nameEn : group.nameVi}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* 2. MAIN AREA: HEADER + LƯỚI DỊCH VỤ */}
      <main className="flex-1 flex flex-col h-full min-w-0 bg-[#F5F2EB]">
        <header className="h-12 sm:h-14 px-3 sm:px-5 pr-[max(0.75rem,env(safe-area-inset-right,0px))] border-b border-[#E3DFD5] flex items-center justify-between shrink-0 gap-2">
          <h1 className="text-xs sm:text-sm font-black text-stone-900 truncate min-w-0">
            {isEn ? 'Luggage & Bell Services' : 'Hỗ Trợ Hành Lý & Chuyển Phòng'}
          </h1>

          <div className="flex items-center gap-2 shrink-0">
            <MenuVoiceButton
              isListening={isListening}
              isSpeaking={isSpeaking}
              isEn={isEn}
              onToggle={() => {
                usedVoiceRef.current = true;
                toggleVoice();
              }}
            />
            <button
              type="button"
              onClick={() => setIsRoomPickerOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white hover:bg-stone-50 border border-[#E3DFD5] hover:border-stone-400 text-[11px] font-bold text-stone-800 shadow-sm transition-all cursor-pointer active:scale-95 shrink-0 whitespace-nowrap"
              title={isEn ? 'Tap to select or change your room' : 'Chạm để chọn hoặc đổi số phòng'}
            >
              <span className={`w-2 h-2 rounded-full shrink-0 ${targetRoom ? 'bg-emerald-500' : 'bg-stone-400'}`} />
              <span>{roomText}</span>
              <Edit3 className="w-3 h-3 text-stone-400 shrink-0" />
            </button>

            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3.5 rounded-full bg-[#1A1917] hover:bg-stone-800 text-white text-[11px] font-bold flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 shadow-sm shrink-0 whitespace-nowrap"
              title={isEn ? 'Back to Robot' : 'Quay lại giao diện Robot'}
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
              <span>{isEn ? 'Back to Robot' : 'Quay lại Robot'}</span>
            </button>
          </div>
        </header>

        <div
          className={`flex-1 min-h-0 ${selected ? 'overflow-hidden pointer-events-none' : 'overflow-y-auto'
            } overscroll-contain touch-pan-y p-3 sm:p-4 pr-[max(0.75rem,env(safe-area-inset-right,0px))] custom-scrollbar`}
        >
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2.5 sm:gap-3 pb-8">
            {services.map((service) => {
              const ServiceIcon = service.icon;
              return (
                <div
                  key={service.key}
                  onClick={() => handleSelect(service)}
                  className="bg-white rounded-2xl border border-[#E3DFD5] hover:border-stone-400 shadow-2xs hover:shadow-md p-3 sm:p-3.5 flex flex-col justify-between transition-all group cursor-pointer active:scale-[0.99] min-h-[140px]"
                >
                  <div>
                    <div className="w-8 h-8 rounded-xl bg-[#EFECE4] border border-[#E3DFD5] text-stone-700 flex items-center justify-center group-hover:bg-[#1A1917] group-hover:text-white transition-colors">
                      <ServiceIcon className="w-4 h-4" />
                    </div>
                    <h3 className="text-xs sm:text-[13px] font-bold text-stone-900 mt-2 line-clamp-1">
                      {isEn ? service.nameEn : service.nameVi}
                    </h3>
                    <p className="text-[10px] sm:text-[11px] text-stone-500 mt-1 line-clamp-2 leading-relaxed">
                      {isEn ? service.descEn : service.descVi}
                    </p>
                  </div>
                  <div className="mt-3 pt-2 border-t border-stone-100 flex justify-end">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelect(service);
                      }}
                      className="h-7 px-3 rounded-lg bg-[#1A1917] hover:bg-stone-800 text-white text-[11px] font-bold cursor-pointer transition-all active:scale-95"
                    >
                      {isEn ? 'Request' : 'Yêu cầu'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </main>

      {/* 3. DRAWER BÊN PHẢI: XÁC NHẬN YÊU CẦU */}
      {selected && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-stretch justify-end animate-fadeIn overscroll-none touch-none"
          onClick={() => setSelected(null)}
        >
          <div
            className="w-full max-w-[380px] sm:max-w-md h-full max-h-[100dvh] bg-[#FAF8F5] border-l border-[#E3DFD5] text-[#1A1917] shadow-2xl flex flex-col justify-between animate-in slide-in-from-right duration-200 overscroll-contain touch-none"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header Drawer */}
            <div className="h-12 sm:h-14 shrink-0 px-4 sm:px-5 pr-[max(1rem,env(safe-area-inset-right,0px))] border-b border-[#E3DFD5] bg-white flex items-center justify-between gap-2 touch-none">
              <h3 className="text-xs sm:text-sm font-bold text-stone-900 truncate">
                {isEn ? selected.nameEn : selected.nameVi}
              </h3>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="w-8 h-8 rounded-full bg-stone-100 hover:bg-stone-200 text-stone-500 hover:text-stone-800 transition-colors flex items-center justify-center cursor-pointer shrink-0"
                title={isEn ? 'Close' : 'Đóng'}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Thân Drawer cuộn bên trong */}
            <div className="bellman-drawer-scrollable flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 pr-[max(0.75rem,env(safe-area-inset-right,0px))] space-y-3 custom-scrollbar overscroll-contain touch-pan-y">

              <div className="flex items-center justify-between gap-2 p-2.5 sm:p-3 rounded-2xl bg-white border border-[#E3DFD5] shadow-2xs">
                <div className="flex items-center gap-2 min-w-0">
                  <Building className="w-4 h-4 text-stone-500 shrink-0" />
                  <span className="text-xs font-semibold text-stone-700 shrink-0">{isEn ? 'Room:' : 'Phòng:'}</span>
                  <span className="text-xs font-mono font-black text-stone-900 truncate">
                    {targetRoom || (isEn ? 'Not selected' : 'Chưa chọn')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setIsRoomPickerOpen(true)}
                  className="text-xs font-bold text-stone-800 px-2.5 py-1 rounded-xl bg-stone-100 hover:bg-stone-200 border border-stone-300 cursor-pointer active:scale-95 flex items-center gap-1 shrink-0 whitespace-nowrap"
                >
                  <span>{targetRoom ? (isEn ? 'Change' : 'Đổi phòng') : isEn ? 'Select' : 'Chọn phòng'}</span>
                  <Edit3 className="w-3 h-3 text-stone-500 shrink-0" />
                </button>
              </div>

              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1.5">
                  {isEn ? 'Number of bags' : 'Số kiện hành lý'}
                </p>
                <div className="grid grid-cols-4 gap-2" role="group">
                  {BAG_OPTIONS.map((count) => (
                    <button
                      key={count}
                      type="button"
                      onClick={() => setBagCount(count)}
                      aria-pressed={bagCount === count}
                      className={`py-2 rounded-xl border text-xs font-bold cursor-pointer transition-all ${bagCount === count
                        ? 'bg-[#1A1917] text-white border-[#1A1917]'
                        : 'bg-white text-stone-700 border-[#E3DFD5] hover:bg-stone-100'
                        }`}
                    >
                      {count}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1.5">
                  {isEn ? 'When' : 'Thời gian'}
                </p>
                <div className="grid grid-cols-3 gap-2" role="group">
                  {TIME_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => setTimePref(option.id)}
                      aria-pressed={timePref === option.id}
                      className={`py-2 rounded-xl border text-xs font-semibold cursor-pointer transition-all ${timePref === option.id
                        ? 'bg-[#1A1917] text-white border-[#1A1917]'
                        : 'bg-white text-stone-700 border-[#E3DFD5] hover:bg-stone-100'
                        }`}
                    >
                      {isEn ? option.en : option.vi}
                    </button>
                  ))}
                </div>
              </div>

              {errorMsg && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </div>

            {/* Footer Drawer */}
            <div className="shrink-0 p-3 sm:p-4 pr-[max(0.75rem,env(safe-area-inset-right,0px))] pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] border-t border-[#E3DFD5] bg-white flex items-center gap-2 touch-none">
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="px-4 py-2.5 rounded-2xl bg-stone-100 hover:bg-stone-200 text-stone-700 text-xs font-bold cursor-pointer shrink-0 whitespace-nowrap transition-colors"
              >
                {isEn ? 'Cancel' : 'Hủy'}
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleConfirmSubmit}
                className="flex-1 py-2.5 px-3 rounded-2xl bg-[#1A1917] hover:bg-stone-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-md disabled:bg-stone-300 transition-all active:scale-95 whitespace-nowrap"
              >
                {isSubmitting ? <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Send className="w-3.5 h-3.5 shrink-0" />}
                <span>{isEn ? 'Send Request' : 'Gửi yêu cầu'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. MODAL TRA CỨU TIẾN ĐỘ (KIOSK LIGHT THEME) */}
      {isStatusModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
          onClick={() => setIsStatusModalOpen(false)}
        >
          <div
            className="w-full max-w-sm sm:max-w-md max-h-[calc(100dvh-1.5rem)] bg-white border border-[#E3DFD5] text-stone-900 rounded-3xl p-4 sm:p-5 shadow-2xl flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#E3DFD5] pb-2.5">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-[#EFECE4] border border-[#E3DFD5] text-stone-700 flex items-center justify-center shrink-0">
                  <Clock className="w-3.5 h-3.5" />
                </div>
                <h3 className="text-xs sm:text-sm font-bold text-stone-900">
                  {isEn ? 'Luggage Request Status' : 'Tiến Độ Yêu Cầu Hành Lý'}
                </h3>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={isLoadingStatus}
                  onClick={() => loadRoomStatus(targetRoom)}
                  className="p-1.5 rounded-lg bg-stone-100 hover:bg-stone-200 text-stone-600 hover:text-stone-900 cursor-pointer"
                  title={isEn ? 'Refresh' : 'Làm mới'}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingStatus ? 'animate-spin text-stone-900' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setIsStatusModalOpen(false)}
                  className="p-1 rounded-lg bg-stone-100 hover:bg-stone-200 text-stone-600 hover:text-stone-900 cursor-pointer"
                  title={isEn ? 'Close' : 'Đóng'}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <p className="text-xs text-stone-500">
              {isEn ? 'Room' : 'Phòng'} <strong className="text-stone-900">{targetRoom}</strong>
            </p>

            <div className="min-h-0 overflow-y-auto space-y-2 custom-scrollbar pr-1">
              {isLoadingStatus ? (
                <div className="p-8 text-center text-xs text-stone-500">
                  <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2 text-stone-400" />
                  <p>{isEn ? 'Checking with the Bell team...' : 'Đang kiểm tra với bộ phận Hành lý...'}</p>
                </div>
              ) : !statusData?.requests?.length ? (
                <div className="p-8 text-center text-xs text-stone-500 bg-[#FAF8F5] rounded-2xl border border-[#E3DFD5]">
                  <Luggage className="w-6 h-6 text-stone-400 mx-auto mb-2" />
                  <p className="font-semibold text-stone-700">
                    {isEn ? `No luggage requests for Room ${targetRoom}` : `Phòng ${targetRoom} chưa có yêu cầu hỗ trợ hành lý nào`}
                  </p>
                </div>
              ) : (
                statusData.requests.map((req) => {
                  const badge = statusBadge(req.status, isEn);
                  return (
                    <article key={req.id || req.ticket_code} className="p-3 rounded-2xl border border-[#E3DFD5] bg-[#FAF8F5] space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="text-[10px] font-mono font-bold text-stone-500">#{req.ticket_code}</span>
                          <h4 className="text-xs sm:text-sm font-bold text-stone-900 break-words">
                            {bellServiceLabel(req.bell_service, isEn)}
                          </h4>
                        </div>
                        <span className={`shrink-0 px-2 py-0.5 rounded-md text-[10px] font-bold border ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </div>
                      {req.description && (
                        <p className="text-[10px] sm:text-[11px] text-stone-600 break-words">{req.description}</p>
                      )}
                      <p className="text-[10px] text-stone-500">
                        {isEn ? 'Assigned:' : 'Phụ trách:'}{' '}
                        <strong className="text-stone-800">{req.assigned_to || (isEn ? 'Bell team' : 'Bộ phận Hành lý')}</strong>
                      </p>
                    </article>
                  );
                })
              )}
            </div>

            <button
              type="button"
              onClick={() => setIsStatusModalOpen(false)}
              className="w-full py-2.5 rounded-xl bg-[#1A1917] hover:bg-stone-800 text-white text-xs font-bold cursor-pointer"
            >
              {isEn ? 'Back to Menu' : 'Quay lại danh mục'}
            </button>
          </div>
        </div>
      )}

      {/* 5. CHẠM CHỌN SỐ PHÒNG */}
      <RoomPickerModal
        isOpen={isRoomPickerOpen}
        onClose={() => setIsRoomPickerOpen(false)}
        onSelectRoom={(pickedRoom) => {
          handleTargetRoomChange(pickedRoom);
          setIsRoomPickerOpen(false);
        }}
        initialFloor={targetRoom && String(targetRoom).startsWith('4') ? '4' : '3'}
        selectedRoom={targetRoom}
        variant="light"
        title={isEn ? 'Select Guest Room' : 'Chọn Số Phòng Lưu Trú'}
        subtitle={isEn ? 'Tap your room number' : 'Chạm chọn số phòng của quý khách'}
        floorLabels={
          isEn
            ? { floor3: 'Floor 3 (R.301 - 310)', floor4: 'Floor 4 (R.401 - 410)' }
            : { floor3: 'Tầng 3 (P.301 - 310)', floor4: 'Tầng 4 (P.401 - 410)' }
        }
        iconType="concierge"
      />

      {/* 6. THÔNG BÁO GỬI THÀNH CÔNG / ĐÃ CÓ YÊU CẦU */}
      {successTicket && (
        <div className="fixed inset-0 z-60 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-xs w-full p-5 text-center border border-[#E3DFD5] shadow-2xl space-y-3">
            <div className="w-11 h-11 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-stone-900">
                {successTicket.duplicate
                  ? isEn ? 'Request already open' : 'Yêu cầu đã có sẵn'
                  : isEn ? 'Request sent' : 'Đã gửi yêu cầu'}
              </h3>
              <p className="text-[11px] text-stone-500 mt-0.5">{bellRequestMessage(successTicket, isEn)}</p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setSuccessTicket(null)}
                className="flex-1 py-2 rounded-xl bg-stone-200 hover:bg-stone-300 text-stone-800 font-bold text-xs cursor-pointer"
              >
                {isEn ? 'Close' : 'Đóng'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSuccessTicket(null);
                  handleOpenStatusModal();
                }}
                className="flex-1 py-2 rounded-xl bg-[#1A1917] hover:bg-stone-800 text-white font-bold text-xs cursor-pointer"
              >
                {isEn ? 'View status' : 'Xem tiến độ'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 7. XÁC THỰC PHÒNG BẰNG PIN / NFC (KHÔNG TẠO PHIẾU: MENU TỰ GỬI SAU KHI XÁC THỰC) */}
      {isPinModalOpen && (
        <RoomPinModal
          isOpen={isPinModalOpen}
          language={language}
          speak={speak}
          suppressInitialSpeech={Boolean(pendingLostFoundText)}
          onClose={(reason) => {
            if (reason === 'manual' && typeof onStopSpeaking === 'function') {
              onStopSpeaking();
            }
            setIsPinModalOpen(false);
            setPendingLostFoundText(null);
          }}
          roomNumber={targetRoom}
          isSelectingRoomInitial={!targetRoom}
          sessionId={sessionId}
          onRoomSelect={(room) => handleTargetRoomChange(room)}
          skipTicketCreation={true}
          pendingAction={pinActionTarget === 'status' ? 'query_service_status' : 'bellman'}
          pendingItems={
            pinActionTarget === 'status'
              ? isEn ? 'Check luggage request status' : 'Tra cứu tiến độ yêu cầu hành lý'
              : pendingLostFoundText || (selected ? (isEn ? selected.nameEn : selected.nameVi) : isEn ? 'Luggage assistance' : 'Hỗ trợ hành lý')
          }
          onVerifiedSuccess={(res, room) => {
            if (pendingLostFoundText) {
              const verified = room || (typeof res === 'string' ? res : res?.room_number) || String(targetRoom).trim();
              const textToSend = pendingLostFoundText;
              setPendingLostFoundText(null);
              setIsLocalPinVerified(true);
              setIsPinModalOpen(false);
              onPinVerifiedSuccess(verified);
              voiceActionRef.current?.submitLostFound(verified, textToSend);
              return;
            }
            handlePinSuccess(res, room);
          }}
          onSuccess={(res, room) => {
            if (pendingLostFoundText) return;
            handlePinSuccess(res, room);
          }}
          onNotCheckedIn={onNotCheckedIn}
        />
      )}
      <MenuVoiceSubtitle
        message={voiceReply}
        transcript={transcript}
        isListening={isListening}
        isEn={isEn}
        onClear={clearVoiceReply}
      />
    </div>
  );
};
