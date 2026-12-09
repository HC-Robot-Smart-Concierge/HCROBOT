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
  PhoneCall,
  RefreshCw,
  Search,
  Send,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { RoomPinModal } from './RoomPinModal';
import { useGuestServiceOptions } from '../../hooks/useGuestServiceOptions';
import { RoomPickerModal } from './RoomPickerModal';
import { createBellRequest, fetchRoomBellStatus } from '../../services/operationsApi';

const SERVICE_ICONS = {
  luggage_delivery: ArrowUpFromLine,
  luggage_pickup: ArrowDownToLine,
  luggage_storage: Luggage,
  luggage_retrieval: ArchiveRestore,
  room_move: DoorOpen,
  lost_found: Search,
};

const GROUPS = [
  { id: 'luggage', nameVi: 'Hành Lý', nameEn: 'Luggage', icon: Luggage },
  { id: 'room_move', nameVi: 'Chuyển Phòng', nameEn: 'Room Move', icon: DoorOpen },
  { id: 'lost_found', nameVi: 'Đồ Thất Lạc', nameEn: 'Lost & Found', icon: Search },
];

const DEFAULT_LOST_FOUND_OPTION = {
  key: 'lost_found',
  group: 'lost_found',
  icon: Search,
  nameVi: 'Báo đồ / hành lý thất lạc',
  nameEn: 'Report lost luggage / item',
  descVi: 'Báo mất hoặc để quên hành lý, đồ cá nhân để nhân viên Hành lý kiểm tra và tìm giúp.',
  descEn: 'Report missing luggage or personal items so our Bell team can search and return them.',
};

const LOST_ITEM_OPTIONS = [
  { id: 'suitcase', vi: 'Vali / Hành lý', en: 'Suitcase / Luggage' },
  { id: 'backpack', vi: 'Ba lô / Túi xách', en: 'Backpack / Bag' },
  { id: 'phone', vi: 'Điện thoại', en: 'Phone' },
  { id: 'wallet', vi: 'Ví / Thẻ', en: 'Wallet / Card' },
  { id: 'passport', vi: 'Hộ chiếu / Giấy tờ', en: 'Passport / ID' },
  { id: 'other', vi: 'Đồ cá nhân khác', en: 'Other item' },
];

const LOST_AREA_OPTIONS = [
  { id: 'lobby', vi: 'Sảnh chính', en: 'Main Lobby' },
  { id: 'room', vi: 'Trong phòng', en: 'Guest Room' },
  { id: 'pool_spa', vi: 'Hồ bơi / Spa / Gym', en: 'Pool / Spa / Gym' },
  { id: 'rooftop', vi: 'Rooftop / Bar', en: 'Rooftop / Bar' },
  { id: 'elevator', vi: 'Thang máy / Hành lang', en: 'Elevator / Corridor' },
  { id: 'taxi', vi: 'Xe / Bãi đỗ xe', en: 'Taxi / Parking' },
];

const BAG_OPTIONS = ['1', '2', '3', '4+'];
const TIME_OPTIONS = [
  { id: 'now', vi: 'Ngay bây giờ', en: 'Right now' },
  { id: '15', vi: 'Sau 15 phút', en: 'In 15 min' },
  { id: '30', vi: 'Sau 30 phút', en: 'In 30 min' },
];

const bellServiceLabel = (key, isEn, options = []) => {
  const option = options.find((o) => o.key === key);
  if (!option) return isEn ? 'Luggage assistance' : 'Hỗ trợ hành lý';
  return isEn ? option.nameEn : option.nameVi;
};

// Spoken/printed result of a Bellman request created through the API.
export const bellRequestMessage = (result, isEn) => {
  const label = result?.service_labels?.[isEn ? 'en' : 'vi'] || bellServiceLabel(result?.bell_service, isEn);
  const room = result?.location || result?.room_number || '';
  const code = result?.ticket_code;
  const isLostFound = result?.bell_service === 'lost_found' || result?.request_type === 'lost_found';
  const isNonInHouse = result?.guest_status === 'checked_out' || result?.guest_status === 'visitor';
  if (result?.duplicate) {
    if (isLostFound && isNonInHouse) {
      return isEn
        ? `An identical lost item report (#${code}) is already open. No new ticket was created.`
        : `Báo cáo đồ thất lạc tương tự (#${code}) đã được ghi nhận và đang xử lý. Không tạo thêm phiếu mới.`;
    }
    return isEn
      ? `Room ${room} already has an open request "${label}" (#${code}). No new ticket was created.`
      : `Phòng ${room} đã có yêu cầu "${label}" đang chờ xử lý (#${code}). Không tạo thêm phiếu mới.`;
  }
  if (isLostFound) {
    if (isNonInHouse) {
      return isEn
        ? `Your lost item report has been sent to our Bell Services & Front Desk teams (ticket #${code}). Our staff will search right away and reach out using your contact details.`
        : `Dạ báo cáo đồ thất lạc của quý khách đã được gửi tới bộ phận Hành lý và Lễ tân, mã phiếu #${code}. Nhân viên sẽ kiểm tra tìm kiếm ngay và liên hệ qua thông tin quý khách đã cung cấp ạ.`;
    }
    return isEn
      ? `Your lost item report for Room ${room} has been sent to our Bell & Lost & Found team (ticket #${code}). Our staff will search right away and contact you shortly.`
      : `Dạ báo cáo đồ thất lạc của Phòng ${room} đã được gửi tới bộ phận Hành lý, mã phiếu #${code}. Nhân viên sẽ kiểm tra tìm kiếm và liên hệ quý khách ngay ạ.`;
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
    return { cls: 'bg-stone-100 text-stone-800 border-[#D3BF9C]', label: isEn ? 'On the way' : 'Đang xử lý' };
  }
  return { cls: 'bg-[#FAF6EB] text-stone-600 border-[#E0D0B4]', label: isEn ? 'Pending' : 'Chờ tiếp nhận' };
};

export const RobotBellmanMenuScreen = ({
  language = 'English',
  activeRoomNumber = '',
  authenticatedRoom = null,
  sessionId = null,
  initialPrefill = null,
  onPinVerifiedSuccess = () => { },
  onRoomChange = () => { },
  onClose = () => { },
  onRequestSuccess = () => { },
  onNotCheckedIn = () => { },
  onCallConcierge = null,
  speak = null,
  onStopSpeaking = null,
}) => {
  // Follow the guest conversation, independently of the staff portal language.
  const isEn = language === 'English' || language === 'EN';

  const catalog = useGuestServiceOptions('bell');
  const serviceOptions = useMemo(() => {
    const mapped = catalog.map((row) => ({
      key: row.code, group: row.category, icon: SERVICE_ICONS[row.code] ?? Luggage,
      nameVi: row.name_vi, nameEn: row.name_en, descVi: row.description_vi, descEn: row.description_en,
    }));
    if (!mapped.some((item) => item.key === 'lost_found' || item.group === 'lost_found')) {
      mapped.push(DEFAULT_LOST_FOUND_OPTION);
    }
    return mapped;
  }, [catalog]);
  const [activeGroup, setActiveGroup] = useState(
    initialPrefill?.group || (initialPrefill?.service_key === 'lost_found' ? 'lost_found' : GROUPS[0].id)
  );
  const [selected, setSelected] = useState(null);
  const [bagCount, setBagCount] = useState('1');
  const [timePref, setTimePref] = useState('now');
  const [lostGuestStatus, setLostGuestStatus] = useState(
    initialPrefill?.guest_status === 'checked_out' || initialPrefill?.guest_status === 'visitor'
      ? 'checked_out'
      : 'in_house'
  );
  const [lostGuestName, setLostGuestName] = useState('');
  const [lostContact, setLostContact] = useState('');
  const [lostFormerRoom, setLostFormerRoom] = useState(initialPrefill?.former_room || '');
  const [lostItemType, setLostItemType] = useState(LOST_ITEM_OPTIONS[0].id);
  const [lostArea, setLostArea] = useState(LOST_AREA_OPTIONS[0].id);
  const [lostNote, setLostNote] = useState(initialPrefill?.note || '');
  const [targetRoom, setTargetRoom] = useState(initialPrefill?.room_number || activeRoomNumber || '');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const prefillAppliedRef = useRef(false);
  const [successTicket, setSuccessTicket] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoNotice, setInfoNotice] = useState('');

  const [isStatusModalOpen, setIsStatusModalOpen] = useState(false);
  const [statusData, setStatusData] = useState(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState(false);

  const [isPinModalOpen, setIsPinModalOpen] = useState(false);
  const [pinActionTarget, setPinActionTarget] = useState('submit'); // 'submit' | 'status'
  const [isLocalPinVerified, setIsLocalPinVerified] = useState(false);
  const [isRoomPickerOpen, setIsRoomPickerOpen] = useState(false);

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
    if (!initialPrefill || prefillAppliedRef.current) return;
    if (initialPrefill.group === 'lost_found' || initialPrefill.service_key === 'lost_found') {
      const lfOption = serviceOptions.find((s) => s.key === 'lost_found' || s.group === 'lost_found') || DEFAULT_LOST_FOUND_OPTION;
      prefillAppliedRef.current = true;
      setActiveGroup('lost_found');
      setSelected(lfOption);
      if (initialPrefill.guest_status === 'checked_out' || initialPrefill.guest_status === 'visitor') {
        setLostGuestStatus('checked_out');
      } else if (initialPrefill.guest_status === 'in_house' || authenticatedRoom) {
        setLostGuestStatus('in_house');
      }
      if (initialPrefill.former_room) {
        setLostFormerRoom(String(initialPrefill.former_room).trim());
      }
      if (initialPrefill.room_number) {
        setTargetRoom(String(initialPrefill.room_number).trim());
      }
      if (initialPrefill.note) {
        setLostNote(String(initialPrefill.note).trim());
      }
    }
  }, [initialPrefill, serviceOptions, authenticatedRoom]);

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

  const services = useMemo(
    () => serviceOptions.filter((s) => s.group === activeGroup),
    [activeGroup, serviceOptions]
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
    setLostItemType(LOST_ITEM_OPTIONS[0].id);
    setLostArea(LOST_AREA_OPTIONS[0].id);
    setLostNote('');
    setLostGuestStatus(authenticatedRoom || targetRoom ? 'in_house' : 'checked_out');
    setErrorMsg('');
    setInfoNotice('');
  };

  const isSelectedLostFound = Boolean(
    selected && (selected.key === 'lost_found' || selected.group === 'lost_found')
  );

  const doSubmitRequest = async (room = targetRoom) => {
    if (submittingRef.current || !selected) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    setErrorMsg('');
    setInfoNotice('');
    const label = isEn ? selected.nameEn : selected.nameVi;
    let location = String(room || '').trim();
    let description = '';
    const extraPayload = {};

    if (isSelectedLostFound) {
      const itemOpt = LOST_ITEM_OPTIONS.find((opt) => opt.id === lostItemType) || LOST_ITEM_OPTIONS[0];
      const areaOpt = LOST_AREA_OPTIONS.find((opt) => opt.id === lostArea) || LOST_AREA_OPTIONS[0];
      const parts = [
        isEn ? `Lost item: ${itemOpt.en}` : `Đồ thất lạc: ${itemOpt.vi}`,
        isEn ? `Last seen: ${areaOpt.en}` : `Khu vực nghi ngờ: ${areaOpt.vi}`,
      ];
      if (lostNote.trim()) {
        parts.push(isEn ? `Details: ${lostNote.trim()}` : `Mô tả thêm: ${lostNote.trim()}`);
      }
      description = parts.join(' · ');
      extraPayload.request_type = 'lost_found';

      if (lostGuestStatus === 'checked_out') {
        const cleanFormer = lostFormerRoom.trim();
        const cleanContact = lostContact.trim();
        const isEmail = cleanContact.includes('@');
        extraPayload.guest_status = cleanFormer ? 'checked_out' : 'visitor';
        extraPayload.guest_name = lostGuestName.trim();
        if (isEmail) {
          extraPayload.contact_email = cleanContact;
        } else {
          extraPayload.contact_phone = cleanContact;
        }
        if (cleanFormer) {
          extraPayload.former_room = cleanFormer;
        }
        location = cleanFormer ? `Former Room ${cleanFormer}` : 'Main Lobby';
      } else {
        extraPayload.guest_status = 'in_house';
      }
    } else {
      const time = TIME_OPTIONS.find((t) => t.id === timePref);
      description = [
        label,
        isEn ? `${bagCount} bag(s)` : `${bagCount} kiện`,
        isEn ? time.en : time.vi,
      ].join(' · ');
    }
    try {
      const res = await createBellRequest({
        title: label,
        location,
        description,
        service_key: selected.key,
        ...extraPayload,
        source: 'HCRobot Screen',
      });
      setSuccessTicket(res);
      setSelected(null);
      if (!res.duplicate) {
        onRequestSuccess({
          ...res,
          room_number: isSelectedLostFound && lostGuestStatus === 'checked_out' ? null : location,
          room_authenticated: isSelectedLostFound ? isRoomAuth && lostGuestStatus === 'in_house' : true,
        });
      }
    } catch (err) {
      console.error('[RobotBellmanMenuScreen] Submit error:', err);
      if (isSelectedLostFound && err?.code === 'ROOM_NOT_OCCUPIED') {
        const vacantRoom = err.roomNumber || String(room || targetRoom || '').trim();
        setLostGuestStatus('checked_out');
        if (vacantRoom) {
          setLostFormerRoom(vacantRoom);
        }
        setInfoNotice(
          isEn
            ? `Room ${vacantRoom} is currently not checked in (or already checked out). We've switched to Checked-Out mode (Former Room ${vacantRoom}) — please enter your name and phone/email so Bell Services & Front Desk can reach you, or switch back and pick your current room.`
            : `Phòng ${vacantRoom} hiện chưa nhận phòng hoặc đã trả phòng. Em đã tự động chuyển sang mục Đã trả phòng (Phòng cũ ${vacantRoom}) — quý khách vui lòng nhập tên và SĐT/Email để bộ phận Hành lý và Lễ tân liên hệ khi tìm thấy đồ, hoặc chuyển lại Đang lưu trú để chọn đúng số phòng đang ở ạ.`
        );
      } else {
        setErrorMsg(
          isEn ? 'Could not send your request. Please try again.' : 'Không thể gửi yêu cầu. Quý khách vui lòng thử lại.'
        );
      }
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleConfirmSubmit = async () => {
    if (isSelectedLostFound) {
      if (lostGuestStatus === 'in_house') {
        if (!targetRoom || !String(targetRoom).trim()) {
          setIsRoomPickerOpen(true);
          return;
        }
        // Submitting a Lost & Found report does not require a Room PIN.
        await doSubmitRequest(targetRoom);
        return;
      }
      if (!lostGuestName.trim()) {
        setErrorMsg(
          isEn ? 'Please enter your name so our team can identify your report.' : 'Quý khách vui lòng nhập họ tên để nhân viên đối chiếu ạ.'
        );
        return;
      }
      if (!lostContact.trim()) {
        setErrorMsg(
          isEn ? 'Please enter a phone number or email so we can contact you.' : 'Quý khách vui lòng nhập số điện thoại hoặc email để chúng em liên hệ ạ.'
        );
        return;
      }
      await doSubmitRequest('');
      return;
    }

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

  const roomText = targetRoom ? `${isEn ? 'Room' : 'Phòng'} ${targetRoom}` : isEn ? 'Select Room' : 'Chọn số phòng';

  return (
    <div className="fixed inset-0 w-full h-[100dvh] max-h-[100dvh] bg-[#FAF6EB] text-[#252823] select-none flex overflow-hidden font-sans z-50 overscroll-none touch-none">
      {/* 1. LEFT SIDEBAR: NHÓM DỊCH VỤ & THOÁT VỀ ROBOT */}
      <aside className="w-[calc(10rem+env(safe-area-inset-left,0px))] sm:w-[calc(11.5rem+env(safe-area-inset-left,0px))] shrink-0 bg-[#F7F3EA] border-r border-[#E0D0B4] flex flex-col h-full pl-[max(0.75rem,env(safe-area-inset-left,0px))]">
        <div className="h-12 sm:h-14 px-3 border-b border-[#E0D0B4] flex items-center shrink-0">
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
                className={`w-full p-2.5 rounded-xl text-left flex items-center gap-2.5 transition-all cursor-pointer ${isActive ? 'bg-[#9E8055] text-white shadow-xs font-bold' : 'hover:bg-[#F2ECE1] text-stone-700 font-medium'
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
      <main className="flex-1 flex flex-col h-full min-w-0 bg-[#FAF6EB]">
        <header className="h-12 sm:h-14 px-3 sm:px-5 pr-[max(0.75rem,env(safe-area-inset-right,0px))] border-b border-[#E0D0B4] flex items-center justify-between shrink-0 gap-2">
          <h1 className="text-xs sm:text-sm font-black text-stone-900 truncate min-w-0">
            {isEn ? 'Luggage, Room Move & Lost Items' : 'Hành Lý, Chuyển Phòng & Đồ Thất Lạc'}
          </h1>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsRoomPickerOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white hover:bg-stone-50 border border-[#E0D0B4] hover:border-stone-400 text-[11px] font-bold text-stone-800 shadow-sm transition-all cursor-pointer active:scale-95 shrink-0 whitespace-nowrap"
              title={isEn ? 'Tap to select or change your room' : 'Chạm để chọn hoặc đổi số phòng'}
            >
              <span className={`w-2 h-2 rounded-full shrink-0 ${targetRoom ? 'bg-emerald-500' : 'bg-stone-400'}`} />
              <span>{roomText}</span>
              <Edit3 className="w-3 h-3 text-stone-500 shrink-0" />
            </button>

            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3.5 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white text-[11px] font-bold flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 shadow-sm shrink-0 whitespace-nowrap"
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
            {!services.length && <p className="col-span-full p-6 text-center text-xs text-stone-600">
              {isEn ? 'No services are available in this group right now.' : 'Nhóm này hiện chưa có dịch vụ để chọn.'}
            </p>}
            {services.map((service) => {
              const ServiceIcon = service.icon;
              return (
                <div
                  key={service.key}
                  onClick={() => handleSelect(service)}
                  className="bg-white rounded-2xl border border-[#E0D0B4] hover:border-stone-400 shadow-2xs hover:shadow-md p-3 sm:p-3.5 flex flex-col justify-between transition-all group cursor-pointer active:scale-[0.99] min-h-[140px]"
                >
                  <div>
                    <div className="w-8 h-8 rounded-xl bg-[#F7F3EA] border border-[#E0D0B4] text-stone-700 flex items-center justify-center group-hover:bg-[#9E8055] group-hover:text-white transition-colors">
                      <ServiceIcon className="w-4 h-4" />
                    </div>
                    <h3 className="text-xs sm:text-[13px] font-bold text-stone-900 mt-2 line-clamp-1">
                      {isEn ? service.nameEn : service.nameVi}
                    </h3>
                    <p className="text-[10px] sm:text-[11px] text-stone-500 mt-1 line-clamp-2 leading-relaxed">
                      {isEn ? service.descEn : service.descVi}
                    </p>
                  </div>
                  <div className="mt-3 pt-2 border-t border-[#E8DCC6] flex justify-end">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelect(service);
                      }}
                      className="h-7 px-3 rounded-lg bg-[#9E8055] hover:bg-[#86693F] text-white text-[11px] font-bold cursor-pointer transition-all active:scale-95"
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
            className="w-full max-w-[380px] sm:max-w-md h-full max-h-[100dvh] bg-[#FCFAF4] border-l border-[#E0D0B4] text-[#252823] shadow-2xl flex flex-col justify-between animate-in slide-in-from-right duration-200 overscroll-contain touch-none"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header Drawer */}
            <div className="h-12 sm:h-14 shrink-0 px-4 sm:px-5 pr-[max(1rem,env(safe-area-inset-right,0px))] border-b border-[#E0D0B4] bg-white flex items-center justify-between gap-2 touch-none">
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

              {isSelectedLostFound ? (
                <>
                  {/* Guest status toggle: In-House vs Checked-Out / Lobby Visitor */}
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1.5">
                      {isEn ? 'Your stay status' : 'Trạng thái lưu trú'}
                    </p>
                    <div className="grid grid-cols-2 gap-2" role="group">
                      <button
                        type="button"
                        onClick={() => {
                          setLostGuestStatus('in_house');
                          setErrorMsg('');
                          setInfoNotice('');
                        }}
                        aria-pressed={lostGuestStatus === 'in_house'}
                        className={`py-2 px-2.5 rounded-xl border text-xs font-bold cursor-pointer transition-all flex items-center justify-center gap-1.5 ${lostGuestStatus === 'in_house'
                          ? 'bg-[#9E8055] text-white border-[#9E8055]'
                          : 'bg-white text-stone-700 border-[#E0D0B4] hover:bg-stone-100'
                          }`}
                      >
                        <UserCheck className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{isEn ? 'In-House Guest' : 'Đang lưu trú'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setLostGuestStatus('checked_out');
                          setErrorMsg('');
                          setInfoNotice('');
                        }}
                        aria-pressed={lostGuestStatus === 'checked_out'}
                        className={`py-2 px-2.5 rounded-xl border text-xs font-bold cursor-pointer transition-all flex items-center justify-center gap-1.5 ${lostGuestStatus === 'checked_out'
                          ? 'bg-[#9E8055] text-white border-[#9E8055]'
                          : 'bg-white text-stone-700 border-[#E0D0B4] hover:bg-stone-100'
                          }`}
                      >
                        <UserX className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{isEn ? 'Checked-Out / Visitor' : 'Đã trả phòng / Vãng lai'}</span>
                      </button>
                    </div>
                  </div>

                  {lostGuestStatus === 'in_house' ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 p-2.5 sm:p-3 rounded-2xl bg-white border border-[#E0D0B4] shadow-2xs">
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
                          className="text-xs font-bold text-stone-800 px-2.5 py-1 rounded-xl bg-stone-100 hover:bg-stone-200 border border-[#D3BF9C] cursor-pointer active:scale-95 flex items-center gap-1 shrink-0 whitespace-nowrap"
                        >
                          <span>{targetRoom ? (isEn ? 'Change' : 'Đổi phòng') : isEn ? 'Select' : 'Chọn phòng'}</span>
                          <Edit3 className="w-3 h-3 text-stone-500 shrink-0" />
                        </button>
                      </div>
                      <p className="text-[10px] text-stone-500 px-1">
                        {isEn
                          ? 'No room PIN is required to file a lost item report. Staff will verify ownership upon handover.'
                          : 'Không cần mã PIN phòng khi gửi báo cáo đồ thất lạc. Nhân viên sẽ xác minh khi bàn giao đồ.'}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2.5 p-3 rounded-2xl bg-white border border-[#E0D0B4]">
                      <div>
                        <label className="block text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1">
                          {isEn ? 'Guest name *' : 'Họ tên quý khách *'}
                        </label>
                        <input
                          type="text"
                          maxLength={100}
                          value={lostGuestName}
                          onChange={(e) => setLostGuestName(e.target.value)}
                          placeholder={isEn ? 'e.g. Nguyen Van A' : 'VD: Nguyễn Văn A'}
                          className="w-full px-3 py-2 rounded-xl border border-[#E0D0B4] bg-[#FCFAF4] text-xs text-stone-900 focus:outline-none focus:border-stone-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1">
                          {isEn ? 'Phone or email *' : 'Số điện thoại hoặc email *'}
                        </label>
                        <input
                          type="text"
                          maxLength={120}
                          value={lostContact}
                          onChange={(e) => setLostContact(e.target.value)}
                          placeholder={isEn ? 'e.g. +84 901 234 567 or email@example.com' : 'VD: 0901 234 567 hoặc email@example.com'}
                          className="w-full px-3 py-2 rounded-xl border border-[#E0D0B4] bg-[#FCFAF4] text-xs text-stone-900 focus:outline-none focus:border-stone-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1">
                          {isEn ? 'Previous room number (optional)' : 'Phòng đã ở (không bắt buộc)'}
                        </label>
                        <input
                          type="text"
                          maxLength={20}
                          value={lostFormerRoom}
                          onChange={(e) => setLostFormerRoom(e.target.value)}
                          placeholder={isEn ? 'e.g. 305 (leave blank if lobby visitor)' : 'VD: 305 (để trống nếu là khách vãng lai)'}
                          className="w-full px-3 py-2 rounded-xl border border-[#E0D0B4] bg-[#FCFAF4] text-xs text-stone-900 focus:outline-none focus:border-stone-500"
                        />
                      </div>
                      <p className="text-[10px] text-stone-500">
                        {isEn
                          ? 'Both Bell Services and Front Desk will be notified. ID / ownership verification is required at handover.'
                          : 'Cả bộ phận Hành lý và Lễ tân sẽ nhận thông báo. Cần xác minh giấy tờ / sở hữu khi nhận lại đồ.'}
                      </p>
                    </div>
                  )}

                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1.5">
                      {isEn ? 'Missing item / luggage' : 'Loại hành lý / đồ thất lạc'}
                    </p>
                    <div className="grid grid-cols-2 gap-2" role="group">
                      {LOST_ITEM_OPTIONS.map((option) => (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => setLostItemType(option.id)}
                          aria-pressed={lostItemType === option.id}
                          className={`py-2 px-2.5 rounded-xl border text-xs font-semibold cursor-pointer transition-all text-left truncate ${lostItemType === option.id
                            ? 'bg-[#9E8055] text-white border-[#9E8055]'
                            : 'bg-white text-stone-700 border-[#E0D0B4] hover:bg-stone-100'
                            }`}
                        >
                          {isEn ? option.en : option.vi}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1.5">
                      {isEn ? 'Last seen area' : 'Khu vực nghi ngờ để quên / mất'}
                    </p>
                    <div className="grid grid-cols-2 gap-2" role="group">
                      {LOST_AREA_OPTIONS.map((option) => (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => setLostArea(option.id)}
                          aria-pressed={lostArea === option.id}
                          className={`py-2 px-2.5 rounded-xl border text-xs font-semibold cursor-pointer transition-all text-left truncate ${lostArea === option.id
                            ? 'bg-[#9E8055] text-white border-[#9E8055]'
                            : 'bg-white text-stone-700 border-[#E0D0B4] hover:bg-stone-100'
                            }`}
                        >
                          {isEn ? option.en : option.vi}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1.5">
                      {isEn ? 'Color, brand, or details (optional)' : 'Màu sắc, đặc điểm nhận dạng (không bắt buộc)'}
                    </p>
                    <textarea
                      rows={2}
                      maxLength={250}
                      value={lostNote}
                      onChange={(e) => setLostNote(e.target.value)}
                      placeholder={
                        isEn
                          ? 'e.g. Black hard-shell suitcase with red tag...'
                          : 'VD: Vali màu đen có thẻ tên màu đỏ...'
                      }
                      className="w-full px-3 py-2 rounded-xl border border-[#E0D0B4] bg-white text-xs text-stone-900 focus:outline-none focus:border-stone-500"
                    />
                  </div>

                  {typeof onCallConcierge === 'function' && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelected(null);
                        onCallConcierge();
                      }}
                      className="w-full py-2.5 px-3 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition-all active:scale-[0.99]"
                    >
                      <PhoneCall className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {isEn
                          ? 'Urgent? Video call Concierge now'
                          : 'Khẩn cấp? Gọi video trực tiếp Concierge'}
                      </span>
                    </button>
                  )}
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2 p-2.5 sm:p-3 rounded-2xl bg-white border border-[#E0D0B4] shadow-2xs">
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
                      className="text-xs font-bold text-stone-800 px-2.5 py-1 rounded-xl bg-stone-100 hover:bg-stone-200 border border-[#D3BF9C] cursor-pointer active:scale-95 flex items-center gap-1 shrink-0 whitespace-nowrap"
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
                            ? 'bg-[#9E8055] text-white border-[#9E8055]'
                            : 'bg-white text-stone-700 border-[#E0D0B4] hover:bg-stone-100'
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
                            ? 'bg-[#9E8055] text-white border-[#9E8055]'
                            : 'bg-white text-stone-700 border-[#E0D0B4] hover:bg-stone-100'
                            }`}
                        >
                          {isEn ? option.en : option.vi}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {infoNotice && (
                <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs flex items-start gap-2 leading-relaxed">
                  <AlertCircle className="w-4 h-4 shrink-0 text-amber-700 mt-0.5" />
                  <span>{infoNotice}</span>
                </div>
              )}

              {errorMsg && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </div>

            {/* Footer Drawer */}
            <div className="shrink-0 p-3 sm:p-4 pr-[max(0.75rem,env(safe-area-inset-right,0px))] pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] border-t border-[#E0D0B4] bg-white flex items-center gap-2 touch-none">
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
                className="flex-1 py-2.5 px-3 rounded-2xl bg-[#9E8055] hover:bg-[#86693F] text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-md disabled:bg-stone-300 transition-all active:scale-95 whitespace-nowrap"
              >
                {isSubmitting ? <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Send className="w-3.5 h-3.5 shrink-0" />}
                <span>{isEn ? 'Send Request' : 'Gửi yêu cầu'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. MODAL TRA CỨU TIẾN ĐỘ (ROBOT LIGHT THEME) */}
      {isStatusModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
          onClick={() => setIsStatusModalOpen(false)}
        >
          <div
            className="w-full max-w-sm sm:max-w-md max-h-[calc(100dvh-1.5rem)] bg-white border border-[#E0D0B4] text-stone-900 rounded-3xl p-4 sm:p-5 shadow-2xl flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#E0D0B4] pb-2.5">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-[#F7F3EA] border border-[#E0D0B4] text-stone-700 flex items-center justify-center shrink-0">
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
                  <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2 text-stone-500" />
                  <p>{isEn ? 'Checking with the Bell team...' : 'Đang kiểm tra với bộ phận Hành lý...'}</p>
                </div>
              ) : !statusData?.requests?.length ? (
                <div className="p-8 text-center text-xs text-stone-500 bg-[#FCFAF4] rounded-2xl border border-[#E0D0B4]">
                  <Luggage className="w-6 h-6 text-stone-500 mx-auto mb-2" />
                  <p className="font-semibold text-stone-700">
                    {isEn ? `No luggage requests for Room ${targetRoom}` : `Phòng ${targetRoom} chưa có yêu cầu hỗ trợ hành lý nào`}
                  </p>
                </div>
              ) : (
                statusData.requests.map((req) => {
                  const badge = statusBadge(req.status, isEn);
                  return (
                    <article key={req.id || req.ticket_code} className="p-3 rounded-2xl border border-[#E0D0B4] bg-[#FCFAF4] space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="text-[10px] font-mono font-bold text-stone-500">#{req.ticket_code}</span>
                          <h4 className="text-xs sm:text-sm font-bold text-stone-900 break-words">
                            {req.service_labels?.[isEn ? 'en' : 'vi'] || bellServiceLabel(req.bell_service, isEn, serviceOptions)}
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
              className="w-full py-2.5 rounded-xl bg-[#9E8055] hover:bg-[#86693F] text-white text-xs font-bold cursor-pointer"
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
          <div className="bg-white rounded-3xl max-w-xs w-full p-5 text-center border border-[#E0D0B4] shadow-2xl space-y-3">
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
              {!(successTicket.guest_status === 'checked_out' || successTicket.guest_status === 'visitor') && (
                <button
                  type="button"
                  onClick={() => {
                    setSuccessTicket(null);
                    handleOpenStatusModal();
                  }}
                  className="flex-1 py-2 rounded-xl bg-[#9E8055] hover:bg-[#86693F] text-white font-bold text-xs cursor-pointer"
                >
                  {isEn ? 'View status' : 'Xem tiến độ'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 7. XÁC THỰC PHÒNG BẰNG PIN (KHÔNG TẠO PHIẾU: MENU TỰ GỬI SAU KHI XÁC THỰC) */}
      {isPinModalOpen && (
        <RoomPinModal
          isOpen={isPinModalOpen}
          language={language}
          speak={speak}
          onClose={(reason) => {
            if (reason === 'manual' && typeof onStopSpeaking === 'function') {
              onStopSpeaking();
            }
            setIsPinModalOpen(false);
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
              : (selected ? (isEn ? selected.nameEn : selected.nameVi) : isEn ? 'Luggage assistance' : 'Hỗ trợ hành lý')
          }
          onVerifiedSuccess={handlePinSuccess}
          onSuccess={handlePinSuccess}
          onNotCheckedIn={onNotCheckedIn}
        />
      )}
    </div>
  );
};
