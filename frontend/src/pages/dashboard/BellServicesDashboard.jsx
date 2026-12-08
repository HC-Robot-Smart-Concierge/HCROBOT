import { isOpenStaffRequest, StaffRequestQueue } from '../../components/dashboard/StaffRequestQueue';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Luggage,
  SearchCheck,
  Plus,
  CheckCircle2,
  Clock,
  MapPin,
  User,
  Phone,
  Mail,
  ShieldAlert,
  X,
  ArrowRightLeft,
  Sparkles,
} from 'lucide-react';
import {
  fetchBellServicesDashboard,
  createBellRequest,
  updateBellRequestStatus,
} from '../../services/operationsApi';
import { useLanguage } from '../../context/LanguageContext';
import { useStaffText } from '../../context/StaffLanguage';
import { StaffPageHeader } from '../../components/dashboard/RoomServiceFrame';
import { localizeRequestText } from '../../utils/localizeRequestText';

// English labels, translated by useStaffText. Keys match backend BELL_SERVICES.
const BELL_SERVICE_LABELS = {
  luggage_delivery: 'Bring luggage to room',
  luggage_pickup: 'Take luggage down to lobby',
  luggage_storage: 'Store luggage',
  luggage_retrieval: 'Retrieve stored luggage',
  room_move: 'Room move assistance',
};

const inferFlowType = (request) => {
  const rawType = (request.request_type || request.type || '').toLowerCase();
  if (['lost_found', 'room_move'].includes(rawType)) {
    return rawType;
  }
  const text = `${request.title || ''} ${request.description || ''}`.toLowerCase();
  if (
    ['thất lạc', 'quên đồ', 'mất đồ', 'rơi đồ', 'lost', 'missing', 'forgot'].some((k) =>
      text.includes(k)
    )
  ) {
    return 'lost_found';
  }
  if (['đổi phòng', 'chuyển phòng', 'room move'].some((k) => text.includes(k))) {
    return 'room_move';
  }
  return 'luggage';
};

const normalizeRequest = (request) => {
  const flowType = inferFlowType(request);
  return {
    ...request,
    id: request.ticket_code || request.id,
    type: flowType,
    request_type: flowType,
    serviceKey: request.bell_service || null,
    guestName: request.guest_name || request.guestName || 'Hotel Guest',
    guestStatus: request.guest_status || null,
    contactPhone: request.contact_phone || null,
    contactEmail: request.contact_email || null,
    formerRoom: request.former_room || null,
    handoverVerificationRequired: Boolean(
      request.handover_verification_required || flowType === 'lost_found'
    ),
  };
};

const getStatusLabel = (status) => {
  const normalized = (status || '').toLowerCase();
  if (normalized === 'in progress' || normalized === 'on job') return 'In Progress';
  if (normalized === 'completed') return 'Completed';
  return 'Pending';
};

const createdTime = (request) => new Date(request.created_at || 0).getTime();

// Open requests first and oldest first (FIFO); completed history newest first.
const queueOrder = (a, b) => {
  const aDone = getStatusLabel(a.status) === 'Completed';
  const bDone = getStatusLabel(b.status) === 'Completed';
  if (aDone !== bDone) return aDone ? 1 : -1;
  return aDone ? createdTime(b) - createdTime(a) : createdTime(a) - createdTime(b);
};

const FLOW_TABS = [
  {
    id: 'all',
    label: 'All requests',
  },
  {
    id: 'luggage',
    label: 'Luggage assistance',
  },
  {
    id: 'lost_found',
    label: 'Lost property reports',
  },
];

export const BellServicesDashboard = ({ onNotify = () => {}, onNavigate }) => {
  const { t, language } = useLanguage();
  const st = useStaffText();
  const lt = (value) => localizeRequestText(value, language);
  const [data, setData] = useState({
    requests: [],
  });
  const [activeFlow, setActiveFlow] = useState('all');
  const [loadFailed, setLoadFailed] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [isLoading, setIsLoading] = useState(true);

  // Modal state for creating/receiving a request in either Bellman flow
  const [modalFlow, setModalFlow] = useState(null); // 'luggage' | 'lost_found' | null
  const [formState, setFormState] = useState({
    location: '',
    guestName: '',
    subCategory: 'Mang hành lý lên phòng',
    luggageCount: '2',
    itemName: '',
    description: '',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Poll every 15 s after each load completes; an empty queue stays empty (no mock data).
  useEffect(() => {
    let cancelled = false;
    let timer;
    const loadData = async () => {
      setIsLoading(true);
      try {
        const response = await fetchBellServicesDashboard();
        if (cancelled) return;
        setLoadFailed(!response?.requests);
        if (response?.requests) {
          setData((previous) => ({
            ...previous,
            requests: response.requests
              .map(normalizeRequest)
              .filter((r) => ['luggage', 'lost_found', 'room_move'].includes(r.type)),
            announcement: response.announcement || previous.announcement,
          }));
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
          timer = setTimeout(loadData, 15000);
        }
      }
    };

    loadData();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [refreshKey]);

  const flowCounts = useMemo(() => {
    const list = data.requests || [];
    return {
      all: list.length,
      luggage: list.filter((r) => r.type === 'luggage' || r.type === 'room_move').length,
      lost_found: list.filter((r) => r.type === 'lost_found').length,
    };
  }, [data.requests]);

  const filteredRequests = useMemo(() => {
    const list = [...(data.requests || [])].sort(queueOrder);
    return list.filter((r) => {
      if (activeFlow === 'luggage' && r.type !== 'luggage' && r.type !== 'room_move') {
        return false;
      }
      if (activeFlow === 'lost_found' && r.type !== 'lost_found') {
        return false;
      }
      return true;
    });
  }, [data.requests, activeFlow]);

  const updateRequestLocally = (requestId, status) => {
    setData((previous) => ({
      ...previous,
      requests: previous.requests.map((request) =>
        request.id === requestId
          ? { ...request, status }
          : request
      ),
    }));
  };

  const handleAccept = async (requestId) => {
    const targetReq = (data.requests || []).find((r) => r.id === requestId);
    updateRequestLocally(requestId, 'In Progress');
    await updateBellRequestStatus(requestId, {
      status: 'In Progress',
    });

    if (targetReq?.type === 'lost_found') {
      onNotify(st("Accepted lost property report {0}. The search has started.", requestId));
    } else {
      onNotify(st('Request {0} accepted.', requestId));
    }
    setRefreshKey((key) => key + 1);
  };

  const handleComplete = async (requestId) => {
    const targetReq = (data.requests || []).find((r) => r.id === requestId);
    updateRequestLocally(requestId, 'Completed');
    await updateBellRequestStatus(requestId, {
      status: 'Completed',
    });

    if (targetReq?.type === 'lost_found') {
      onNotify(st("Returned the lost item for report {0}.", requestId));
    } else {
      onNotify(st('Request {0} completed.', requestId));
    }
    setRefreshKey((key) => key + 1);
  };

  const openCreateModal = (flowType) => {
    setModalFlow(flowType);
    setFormState({
      location: language === 'EN' ? 'Room 302' : 'Phòng 302',
      guestName: '',
      subCategory:
        flowType === 'room_move'
          ? 'Hỗ trợ chuyển phòng'
          : 'Mang hành lý lên phòng',
      luggageCount: '2',
      itemName: '',
      description: '',
    });
  };

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    if (!modalFlow) return;
    setIsSubmitting(true);

    try {
      const loc = formState.location.trim() || 'Main Lobby';
      const guest = formState.guestName.trim() || 'Hotel Guest';
      let payload;

      if (modalFlow === 'lost_found') {
        const itemLabel = formState.itemName.trim() || 'Vật dụng cá nhân';
        payload = {
          title: `Báo cáo đồ thất lạc: ${itemLabel}`,
          location: loc,
          guest_name: guest,
          reporter: 'Bell Services',
          description:
            formState.description.trim() ||
            `Khách báo thất lạc "${itemLabel}" tại khu vực ${loc}. Cần kiểm tra camera/kho Lost & Found và liên hệ xác minh.`,
          request_type: 'lost_found',
        };
      } else {
        const isRoomMove = formState.subCategory.toLowerCase().includes('chuyển phòng');
        payload = {
          title: `${formState.subCategory} (${formState.luggageCount || 1} kiện)`,
          location: loc,
          guest_name: guest,
          reporter: 'Bell Services',
          description:
            formState.description.trim() ||
            `${formState.subCategory} cho khách ${guest} tại ${loc} (${formState.luggageCount || 1} kiện hành lý).`,
          request_type: isRoomMove ? 'room_move' : 'luggage',
        };
      }

      const created = await createBellRequest(payload);
      const normalizedCreated = normalizeRequest({
        ...payload,
        ...(created || {}),
        id: created?.ticket_code || created?.id || `BS-${Date.now().toString().slice(-4)}`,
        status: 'Pending',
      });

      setData((prev) => ({
        ...prev,
        requests: [normalizedCreated, ...(prev.requests || [])],
      }));
      setActiveFlow(modalFlow);
      setModalFlow(null);
      setRefreshKey((key) => key + 1);
      onNotify(st("Accepted request {0}.", normalizedCreated.id));
    } catch {
      onNotify(st('Could not load live requests. Showing the last update.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const getFlowBadge = (type) => {
    if (type === 'lost_found') {
      return {
        label: 'Lost property reports',
        className: 'bg-amber-50 text-amber-800 border border-amber-200',
        icon: SearchCheck,
      };
    }
    if (type === 'room_move') {
      return {
        label: 'Room move assistance',
        className: 'bg-stone-100 text-stone-700 border border-stone-300',
        icon: ArrowRightLeft,
      };
    }
    return {
      label: 'Luggage assistance',
      className: 'bg-stone-100 text-stone-700 border border-stone-300',
      icon: Luggage,
    };
  };

  const getAcceptButtonLabel = (type) => {
    if (type === 'lost_found') return st('Accept and search');
    return t('acceptTask') || 'Tiếp nhận hỗ trợ hành lý';
  };

  const getCompleteButtonLabel = (type) => {
    if (type === 'lost_found') return st('Mark item returned');
    return t('completeTask') || 'Hoàn tất bàn giao';
  };

  const onViewAll = onNavigate && (() => onNavigate('Requests'));
  const refreshRequests = () => setRefreshKey((key) => key + 1);
  const renderRequest = (request) => {
    const status = getStatusLabel(request.status);
    const isPending = status === 'Pending';
    const isInProgress = status === 'In Progress';
    const badge = getFlowBadge(request.type);
    const displayTitle =
      request.serviceKey && BELL_SERVICE_LABELS[request.serviceKey]
        ? st(BELL_SERVICE_LABELS[request.serviceKey])
        : lt(request.title);
    const rawLocation = String(request.location || '').trim();
    const displayLocation = /^\d+$/.test(rawLocation)
      ? `${st('Room')} ${rawLocation}`
      : lt(rawLocation || st('Lobby'));
    const displayGuestName = lt(request.guestName);
    const displayReporter = request.reporter ? lt(request.reporter) : '';
    const displayDescription = lt(request.description);
    const isLostFound = request.type === 'lost_found';
    const guestStatusBadge = (() => {
      if (!isLostFound) return null;
      if (request.guestStatus === 'checked_out') {
        return {
          label: request.formerRoom
            ? st('Checked-Out (Former Rm {0})', request.formerRoom)
            : st('Checked-Out'),
          className: 'bg-orange-50 text-orange-800 border border-orange-200',
        };
      }
      if (request.guestStatus === 'visitor') {
        return {
          label: st('Lobby Visitor'),
          className: 'bg-sky-50 text-sky-800 border border-sky-200',
        };
      }
      if (request.guestStatus === 'in_house') {
        return {
          label: st('In-House'),
          className: 'bg-emerald-50 text-emerald-800 border border-emerald-200',
        };
      }
      return null;
    })();

    return (
      <article
        key={request.id}
        className="rounded-xl bg-white px-5 py-4 border border-[#BFBFBD] transition-all"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <span className="font-mono text-[11px] font-bold text-[#1A1917] bg-[#F4F3F0] px-2 py-0.5 rounded border border-[#E2DFD9]">
                #{request.id}
              </span>
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold ${badge.className}`}
              >
                <span>{st(badge.label)}</span>
              </span>
              {guestStatusBadge && (
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold ${guestStatusBadge.className}`}
                >
                  <span>{guestStatusBadge.label}</span>
                </span>
              )}
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#555]">
                <MapPin className="w-3 h-3 text-[#888]" />
                <span>{displayLocation}</span>
              </span>
            </div>

            <h4 className="text-[14px] font-bold text-[#2B2927] break-words">
              {displayTitle}
            </h4>

            <p className="mt-1 text-[12px] text-[#666] flex flex-wrap items-center gap-x-3 gap-y-1 break-words">
              <span className="inline-flex items-center gap-1 font-medium text-[#3F3B38]">
                <User className="w-3.5 h-3.5 text-[#777]" />
                <span>{st('Guest:')} {displayGuestName}</span>
              </span>
              {request.contactPhone && (
                <a
                  href={`tel:${request.contactPhone.replace(/\s+/g, '')}`}
                  className="inline-flex items-center gap-1 font-semibold text-[#1A1917] hover:underline"
                >
                  <Phone className="w-3.5 h-3.5 text-[#666]" />
                  <span>{request.contactPhone}</span>
                </a>
              )}
              {request.contactEmail && (
                <a
                  href={`mailto:${request.contactEmail}`}
                  className="inline-flex items-center gap-1 font-semibold text-[#1A1917] hover:underline"
                >
                  <Mail className="w-3.5 h-3.5 text-[#666]" />
                  <span>{request.contactEmail}</span>
                </a>
              )}
              {displayReporter && (
                <span className="text-[#888]">{st("• Source:")} {displayReporter}</span>
              )}
            </p>

            {isLostFound && request.handoverVerificationRequired && (
              <div className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-semibold">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-amber-700" />
                <span>{st('Verify ID / Ownership before handover')}</span>
              </div>
            )}

            <p className="mt-2 text-[12px] leading-relaxed text-[#444] bg-[#FAF9F6] p-2.5 rounded-lg border border-[#EFECE6] break-words">
              {displayDescription}
            </p>
          </div>

          <span
            className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-bold ${
              status === 'Completed'
                ? 'bg-stone-100 text-stone-700'
                : isInProgress
                ? 'bg-stone-100 text-stone-700'
                : 'bg-amber-100 text-amber-800'
            }`}
          >
            {status === 'Completed'
              ? t('completed')
              : isInProgress
              ? t('inProgress')
              : t('pending')}
          </span>
        </div>

        <div className="mt-4 pt-3 border-t border-[#E9E5DC] flex flex-wrap items-center justify-between gap-3">
          <span className="text-[11px] text-[#777] flex items-center gap-1">
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span>
              {request.type === 'lost_found'
                ? isPending
                  ? st("Waiting for staff to review the report")
                  : isInProgress
                  ? st("Searching for the item and checking lost property records")
                  : st("Item returned to the guest")
                : isPending
                ? st("Waiting for a luggage attendant")
                : isInProgress
                ? st("Luggage is on the way")
                : st("Luggage delivered")}
            </span>
          </span>

          <div className="flex items-center gap-2">
            {isPending && (
              <button
                type="button"
                onClick={() => handleAccept(request.id)}
                className={`rounded-lg px-4 py-1.5 text-[11px] font-bold text-white cursor-pointer ${
                  request.type === 'lost_found'
                    ? 'bg-[#262626] hover:bg-stone-800'
                    : 'bg-[#262626] hover:bg-[#404040]'
                }`}
              >
                {getAcceptButtonLabel(request.type)}
              </button>
            )}

            {isInProgress && (
              <button
                type="button"
                onClick={() => handleComplete(request.id)}
                className="rounded-lg bg-stone-800 px-4 py-1.5 text-[11px] font-bold text-white hover:bg-stone-800 cursor-pointer"
              >
                {getCompleteButtonLabel(request.type)}
              </button>
            )}

            {status === 'Completed' && (
              <span className="text-[11px] font-bold text-stone-700 bg-stone-100 px-3 py-1 rounded border border-stone-300 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{t('taskCompleted')}</span>
              </span>
            )}
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="staff-page-body flex-1 overflow-y-auto custom-scrollbar font-sans">
      <div className="staff-page-container space-y-5">
        <StaffPageHeader className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h1>{t('bsTitle')}</h1>
            <p>{st('Coordinate luggage assistance, guest requests and the Bell Services team.')}</p>
          </div>
        </StaffPageHeader>

        {loadFailed && (
          <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12px] text-amber-900">
            {st('Could not load live requests. Showing the last update.')}
          </p>
        )}

        {/* Quick Action Buttons for the 2 Bellman Workflows */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => openCreateModal('luggage')}
              className="rounded-lg bg-[#1A1917] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#333] flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{st("New luggage request")}</span>
            </button>

            <button
              type="button"
              onClick={() => openCreateModal('lost_found')}
              className="rounded-lg bg-[#262626] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-stone-800 flex items-center gap-1.5 cursor-pointer"
            >
              <SearchCheck className="w-3.5 h-3.5" />
              <span>{st("New lost property report")}</span>
            </button>
          </div>
        </div>

        {/* 2 Specialized Bellman Flow Tabs */}
        <section className="staff-page-tabs" aria-label={st('Incoming requests')}>
          {FLOW_TABS.map((tab) => {
            const isSelected = activeFlow === tab.id;
            const count = flowCounts[tab.id] ?? 0;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveFlow(tab.id)}
                aria-pressed={isSelected}
              >
                <span>{st(tab.label)}</span>
                <span className="staff-tab-count">{count}</span>
              </button>
            );
          })}
        </section>
        <StaffRequestQueue key={activeFlow}
          activeRequest={data.requests.filter((request) => activeFlow === 'all' || (activeFlow === 'lost_found' ? request.type === 'lost_found' : request.type !== 'lost_found')).sort(queueOrder).find(isOpenStaffRequest)}
          requests={filteredRequests} renderRequest={renderRequest} loading={isLoading} failed={loadFailed} onRefresh={refreshRequests} onViewAll={onViewAll}
        />
      </div>

      {/* Modal Tiếp Nhận Yêu Cầu Cho 2 Luồng Nghiệp Vụ */}
      {modalFlow && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full border border-[#E5E1D8] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-[#FAF8F5] border-b border-[#E5E1D8] flex items-center justify-between">
              <div className="flex items-center gap-2">
                {modalFlow === 'lost_found' ? (
                  <SearchCheck className="w-5 h-5 text-amber-600" />
                ) : (
                  <Luggage className="w-5 h-5 text-[#1A1917]" />
                )}
                <h3 className="text-[14px] font-bold text-[#1A1917]">
                  {modalFlow === 'lost_found'
                    ? st("New lost property report")
                    : st("New luggage request")}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setModalFlow(null)}
                className="p-1 rounded-lg text-[#777] hover:text-[#1A1917] hover:bg-[#EFECE6] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="p-5 space-y-4 text-[12px]">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#403D39] mb-1">{st("Room or location *")}</label>
                  <input
                    type="text"
                    required
                    value={formState.location}
                    onChange={(e) => setFormState((s) => ({ ...s, location: e.target.value }))}
                    placeholder={st("For example, room 302 or main lobby")}
                    className="w-full rounded-xl border border-[#DEDAD2] px-3 py-2 text-[#1A1917] outline-none focus:border-[#1A1917]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#403D39] mb-1">{st("Guest name")}</label>
                  <input
                    type="text"
                    value={formState.guestName}
                    onChange={(e) => setFormState((s) => ({ ...s, guestName: e.target.value }))}
                    placeholder={st("For example, Alex Nguyen")}
                    className="w-full rounded-xl border border-[#DEDAD2] px-3 py-2 text-[#1A1917] outline-none focus:border-[#1A1917]"
                  />
                </div>
              </div>

              {modalFlow === 'luggage' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-[#403D39] mb-1">{st("Type of luggage assistance")}</label>
                    <select
                      value={formState.subCategory}
                      onChange={(e) => setFormState((s) => ({ ...s, subCategory: e.target.value }))}
                      className="w-full rounded-xl border border-[#DEDAD2] px-3 py-2 text-[#1A1917] outline-none focus:border-[#1A1917]"
                    >
                      <option value="Mang hành lý lên phòng">{st("Bring luggage to the room")}</option>
                      <option value="Thu nhận hành lý trả phòng">{st("Collect luggage for checkout")}</option>
                      <option value="Gửi giữ hành lý tại sảnh">{st("Store luggage")}</option>
                      <option value="Hỗ trợ chuyển phòng">{st("Help move luggage to another room")}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-[#403D39] mb-1">{st("Number of bags")}</label>
                    <input
                      type="number"
                      min="1"
                      max="20"
                      value={formState.luggageCount}
                      onChange={(e) => setFormState((s) => ({ ...s, luggageCount: e.target.value }))}
                      className="w-full rounded-xl border border-[#DEDAD2] px-3 py-2 text-[#1A1917] outline-none focus:border-[#1A1917]"
                    />
                  </div>
                </div>
              )}

              {modalFlow === 'lost_found' && (
                <div>
                  <label className="block font-semibold text-[#403D39] mb-1">{st("Item name and description *")}</label>
                  <input
                    type="text"
                    required
                    value={formState.itemName}
                    onChange={(e) => setFormState((s) => ({ ...s, itemName: e.target.value }))}
                    placeholder={st("For example, a black leather wallet")}
                    className="w-full rounded-xl border border-[#DEDAD2] px-3 py-2 text-[#1A1917] outline-none focus:border-[#1A1917]"
                  />
                </div>
              )}

              <div>
                <label className="block font-semibold text-[#403D39] mb-1">{st("Notes")}</label>
                <textarea
                  rows={3}
                  value={formState.description}
                  onChange={(e) => setFormState((s) => ({ ...s, description: e.target.value }))}
                  placeholder={
                    modalFlow === 'lost_found'
                      ? st("Add the last known location, time and a contact number.")
                      : st("Add fragile items, pickup time or other details.")
                  }
                  className="w-full rounded-xl border border-[#DEDAD2] px-3 py-2 text-[#1A1917] outline-none focus:border-[#1A1917]"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalFlow(null)}
                  className="px-4 py-2 rounded-xl border border-[#DEDAD2] text-[#494540] font-semibold hover:bg-[#F4F2EE] cursor-pointer"
                >{st("Cancel")}</button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className={`px-4 py-2 rounded-xl text-white font-bold cursor-pointer ${
                    modalFlow === 'lost_found'
                      ? 'bg-[#262626] hover:bg-stone-800'
                      : 'bg-[#1A1917] hover:bg-[#333]'
                  }`}
                >
                  {isSubmitting ? st("Saving...") : st("Accept request")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
