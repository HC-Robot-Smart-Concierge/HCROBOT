import { isOpenStaffRequest, StaffRequestQueue, StaffRequestTab } from '../../components/dashboard/StaffRequestQueue';
import { useStaffText } from '../../context/StaffLanguage';
import { StaffPageHeader } from '../../components/dashboard/RoomServiceFrame';
import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { CheckCircle2, Clock, Phone, User, ConciergeBell, MapPin, Bot } from 'lucide-react';
import { RejectReasonModal } from '../../components/dashboard/RejectReasonModal';
import { INITIAL_ROOM_SERVICE_DATA } from '../../data/mockHotelData';
import {
  fetchRoomServiceDashboard,
  updateRoomServiceOrderStatus,
} from '../../services/operationsApi';
import { useLanguage } from '../../context/LanguageContext';
import { formatTimeAgo } from '../../utils/timeAgo';

const initialOrdersByNumber = new Map(
  INITIAL_ROOM_SERVICE_DATA.orders.map((order) => [order.id, order])
);

const normalizeOrder = (order) => {
  const orderNumber = order.order_number || order.id;
  const initialOrder = initialOrdersByNumber.get(orderNumber) || {};

  return {
    ...initialOrder,
    ...order,
    id: orderNumber,
    rawId: order.id,
    room: order.room_number || order.room || initialOrder.room,
    imageUrl: order.image_url || order.imageUrl || initialOrder.imageUrl,
    isServiceRequest:
      order.is_service_request ?? order.isServiceRequest ?? initialOrder.isServiceRequest ?? false,
    estCompletion: order.est_completion || order.estCompletion || initialOrder.estCompletion,
    created_at: order.created_at || order.createdAt || initialOrder.created_at,
    orderedAt: formatTimeAgo(order.created_at || order.createdAt, order.orderedAt || initialOrder.orderedAt || 'Just now', 'vi'),
    guestName: order.guest_name || order.guestName || initialOrder.guestName,
    guest_name: order.guest_name || order.guestName || initialOrder.guestName,
    guestPhone: order.guest_phone || order.guestPhone || initialOrder.guestPhone,
    guest_phone: order.guest_phone || order.guestPhone || initialOrder.guestPhone,
    roomPhone: order.room_phone || order.roomPhone || initialOrder.roomPhone || `Ext ${order.room_number || order.room}`,
    room_phone: order.room_phone || order.roomPhone || initialOrder.roomPhone || `Ext ${order.room_number || order.room}`,
  };
};

const normalizeFleet = (unit) => ({
  ...unit,
  rawId: unit.id,
  id: unit.unit_code || unit.id,
  statusColor: unit.status_color || unit.statusColor,
  battery: unit.battery_level ?? unit.battery,
});

const matchesOrder = (order, orderId) => order.id === orderId || order.rawId === orderId;

export const RoomServiceDashboard = ({ onNotify = () => {}, onNavigate }) => {
  const st = useStaffText();
  const { t, language } = useLanguage();
  const [data, setData] = useState({
    ...INITIAL_ROOM_SERVICE_DATA,
    orders: [],
    deliveryFleet: INITIAL_ROOM_SERVICE_DATA.deliveryFleet.map(normalizeFleet),
  });
  const [rejectingOrder, setRejectingOrder] = useState(null);
  const [isRefreshing, setIsRefreshing] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const loadData = useCallback(async (isManual = false) => {
    if (isManual) setIsRefreshing(true);
    try {
      const response = await fetchRoomServiceDashboard({ is_service_request: true });
      setLoadFailed(!Array.isArray(response?.orders));
      if (!response) return;

      const hasLiveOrders = Array.isArray(response.orders);
      const hasLiveFleet =
        Array.isArray(response.delivery_fleet) && response.delivery_fleet.length > 0;

      setData((previous) => ({
        ...previous,
        orders: hasLiveOrders ? response.orders.map(normalizeOrder) : [],
        deliveryFleet: hasLiveFleet
          ? response.delivery_fleet.map(normalizeFleet)
          : previous.deliveryFleet,
      }));
    } catch (err) {
      setLoadFailed(true);
      console.error('Error fetching room service dashboard:', err);
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  // Tự động làm mới dữ liệu dự phòng mỗi 15 giây (Fallback Polling)
  useEffect(() => {
    loadData();
    const interval = setInterval(() => {
      loadData(false);
    }, 15000);
    return () => clearInterval(interval);
  }, [loadData]);

  // Real-time WebSocket Listeners for Instant Live Updates
  useEffect(() => {
    const handleLiveEvent = () => {
      loadData(false);
    };

    window.addEventListener('app:task_status_updated', handleLiveEvent);
    window.addEventListener('app:order_created', handleLiveEvent);
    window.addEventListener('app:orders_cleared', handleLiveEvent);

    return () => {
      window.removeEventListener('app:task_status_updated', handleLiveEvent);
      window.removeEventListener('app:order_created', handleLiveEvent);
      window.removeEventListener('app:orders_cleared', handleLiveEvent);
    };
  }, [loadData]);

  // Cô lập triệt để đơn hàng: Room Service CHỈ nhận và quản lý các yêu cầu Dịch Vụ Phòng, TUYỆT ĐỐI KHÔNG nhận món ăn của Bếp
  const roomServiceScopedOrders = useMemo(() => {
    return (data.orders || []).filter((order) => Boolean(order.isServiceRequest));
  }, [data.orders]);

  const filteredOrders = useMemo(() => {
    // Sắp xếp: Chờ tiếp nhận (Pending) và Đang xử lý (In Progress) đưa lên đầu
    return [...roomServiceScopedOrders].sort((a, b) => {
      const sA = (a.status || '').toLowerCase().trim();
      const sB = (b.status || '').toLowerCase().trim();

      const getPriority = (st) => {
        if (st === 'pending' || st === 'unassigned' || st === 'chờ tiếp nhận') return 1;
        if (['in progress', 'in_progress', 'cooking', 'in preparation', 'delivering', 'in transit', 'ready', 'đang xử lý'].includes(st)) return 2;
        return 3;
      };

      return getPriority(sA) - getPriority(sB);
    });
  }, [roomServiceScopedOrders]);

  const updateOrderLocally = (orderId, nextValues) => {
    setData((previous) => ({
      ...previous,
      orders: previous.orders.map((order) =>
        matchesOrder(order, orderId) ? { ...order, ...nextValues } : order
      ),
    }));
  };

  const handleAcceptServiceRequest = async (order) => {
    updateOrderLocally(order.id, {
      status: 'In Progress',
      progress: 50,
      estCompletion: 'Đang xử lý',
    });
    await updateRoomServiceOrderStatus(order.rawId || order.id, {
      status: 'In Progress',
      progress: 50,
      est_completion: 'Đang xử lý',
    });
    onNotify(st("Accepted the request for room {0}.", order.room));
  };

  const handleCompleteOrder = async (order) => {
    updateOrderLocally(order.id, { status: 'Completed', progress: 100, estCompletion: 'Hoàn tất' });
    await updateRoomServiceOrderStatus(order.rawId || order.id, {
      status: 'Completed',
      progress: 100,
      est_completion: 'Hoàn tất',
    });
    onNotify(st("Completed the request for room {0}.", order.room));
  };

  const handleOpenRejectModal = (order) => {
    setRejectingOrder(order);
  };
  const handleReject = handleOpenRejectModal;

  const handleConfirmReject = async (reason) => {
    if (!rejectingOrder) return;
    const targetOrder = rejectingOrder;
    setRejectingOrder(null);
    try {
      updateOrderLocally(targetOrder.id, { status: 'Rejected', note: reason, reject_reason: reason });
      await updateRoomServiceOrderStatus(targetOrder.rawId || targetOrder.id, {
        status: 'Rejected',
        note: reason,
        reject_reason: reason,
      });
      onNotify(st("Request #{0} was declined: {1}", targetOrder.id, reason));
    } catch (err) {
      onNotify(st("Could not decline request #{0}: {1}", targetOrder.id, err?.message || 'Lỗi mạng'));
    }
  };

  const onViewAll = onNavigate && (() => onNavigate('Requests'));
  const renderRequest = (order) => {
    const normalizedStatus = (order.status || '').toLowerCase().trim();
    const isPending =
      normalizedStatus === 'pending' ||
      normalizedStatus === 'unassigned' ||
      normalizedStatus === 'chờ tiếp nhận';
    const isCompleted =
      normalizedStatus === 'completed' ||
      normalizedStatus === 'delivered' ||
      normalizedStatus === 'hoàn tất' ||
      normalizedStatus === 'hoàn thành' ||
      normalizedStatus === 'đã giao';
    const isInProgress = !isPending && isOpenStaffRequest(order);

    const rawItems = Array.isArray(order.items) && order.items.length > 0 ? order.items : [];
    const groupedMap = new Map();
    for (const it of rawItems) {
      const itemName = it.name || it.item_name || (typeof it === 'string' ? it : null);
      if (!itemName) continue;
      const q = Number(it.qty || it.quantity || 1);
      groupedMap.set(itemName, (groupedMap.get(itemName) || 0) + q);
    }
    const displayItems = Array.from(groupedMap.entries());
    const totalQty = displayItems.reduce((acc, [, q]) => acc + q, 0) || order.qty || 1;

    return (
      <article
        key={order.id}
        className="rounded-xl bg-white px-5 py-4 border border-[#D3BF9C] transition-all"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <span className="font-mono text-[11px] font-bold text-[#252823] bg-[#FAF6EB] px-2 py-0.5 rounded border border-[#E2D3B9]">
                #{order.id}
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-stone-100 text-stone-700 border border-[#D3BF9C]">
                <ConciergeBell className="w-3 h-3" />
                <span>{language === 'EN' ? 'Room Service' : 'Phục vụ buồng phòng'}</span>
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#555]">
                <MapPin className="w-3 h-3 text-[#888]" />
                <span>{st("Room")} {order.room}</span>
              </span>
              {((order.note || '').includes('Gộp thêm') || order.is_merged) && (
                <span className="rounded bg-stone-100 text-stone-700 border border-[#D3BF9C] px-2 py-0.5 text-[10px] font-bold">{st("Combined order")}</span>
              )}
            </div>

            {displayItems.length > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5 items-center">
                  {displayItems.map(([name, q], idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1.5 bg-[#FCFAF4] text-[#252823] border border-[#E2D3B9] px-2.5 py-1 rounded-lg text-[12px] font-bold"
                    >
                      <span className="font-mono text-[11px] font-bold text-amber-800 bg-amber-100/80 px-1.5 py-0.2 rounded">
                        {q}x
                      </span>
                      <span>{name}</span>
                    </span>
                  ))}
                </div>
                <span className="text-[11px] font-mono font-bold text-[#555]">x{totalQty}</span>
              </div>
            ) : (
              <h4 className="text-[14px] font-bold text-[#252823] break-words">
                {order.name || st("Room Service request")}
              </h4>
            )}

            <div className="mt-2 text-[12px] text-[#666] flex flex-wrap items-center gap-2 break-words">
              <span className="inline-flex items-center gap-1 font-medium text-[#3A3D36]">
                <User className="w-3.5 h-3.5 text-[#777]" />
                <span>{order.guest_name || order.guestName || st("Hotel guest")}</span>
              </span>
              <span
                className="inline-flex items-center gap-1 bg-amber-50 text-amber-900 border border-amber-200 px-2 py-0.5 rounded text-[11px] font-mono font-medium"
                title={st("Room extension")}
              >
                <Phone className="w-3 h-3 text-amber-600" />
                <span>{order.room_phone || order.roomPhone || `Ext ${order.room}`}</span>
              </span>
              {(order.guest_phone || order.guestPhone) && (
                <a
                  href={`tel:${order.guest_phone || order.guestPhone}`}
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1 bg-stone-100 text-stone-700 hover:bg-stone-100 border border-[#D3BF9C] px-2 py-0.5 rounded text-[11px] font-mono font-bold transition-colors cursor-pointer"
                  title={st("Call the guest to confirm the order")}
                >
                  <Phone className="w-3 h-3 text-stone-700" />
                  <span>{order.guest_phone || order.guestPhone}</span>
                </a>
              )}
              <span className="text-[11px] text-[#888]">
                • {formatTimeAgo(order.created_at || order.orderedAt, st('Just now'), language)}
              </span>
            </div>

            <p className="mt-2 text-[12px] leading-relaxed text-[#444] bg-[#FCFAF4] p-2.5 rounded-lg border border-[#E8DCC6] break-words">
              {order.notes || st("No special notes")}
            </p>
          </div>

          <span
            className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-bold ${
              isCompleted
                ? 'bg-stone-100 text-stone-700'
                : isInProgress
                ? 'bg-stone-100 text-stone-700'
                : 'bg-amber-100 text-amber-800'
            }`}
          >
            {isPending
              ? (st("Pending"))
              : isInProgress
              ? (st("In Progress"))
              : (st("Completed") || "Hoàn tất")}
          </span>
        </div>

        <div className="mt-4 pt-3 border-t border-[#E2D3B9] flex flex-wrap items-center justify-between gap-3">
          <span className="text-[11px] text-[#777] flex items-center gap-1">
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span>
              {isPending
                ? (st("Awaiting acceptance") || "Chờ nhân viên tiếp nhận")
                : isInProgress
                ? (st("In Progress") || "Đang xử lý yêu cầu")
                : (st("Completed") || "Đã hoàn thành")}
            </span>
          </span>

          <div className="flex items-center gap-2">
            {isPending && (
              <>
                <button
                  type="button"
                  onClick={() => handleOpenRejectModal(order)}
                  className="rounded-lg border border-[#DDD] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#555] hover:bg-[#FAF6EB] cursor-pointer"
                >
                  {t('reject') || st("Decline") || "Từ chối"}
                </button>
                <button
                  type="button"
                  onClick={() => handleAcceptServiceRequest(order)}
                  className="rounded-lg bg-[#9E8055] hover:bg-[#86693F] px-4 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                >
                  {st("Accept request") || "Tiếp nhận"}
                </button>
              </>
            )}

            {isInProgress && (
              <button
                type="button"
                onClick={() => handleCompleteOrder(order)}
                className="rounded-lg bg-[#9E8055] hover:bg-[#86693F] px-4 py-1.5 text-[11px] font-bold text-white cursor-pointer inline-flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{st("Complete") || "Hoàn thành"}</span>
              </button>
            )}

            {isCompleted && (
              <span className="text-[11px] font-bold text-stone-700 bg-stone-100 px-3 py-1 rounded border border-[#D3BF9C] inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{st("Completed") || "Đã hoàn tất"}</span>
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
            <h1>{language === 'EN' ? 'Room Service Operations' : 'Dịch vụ phòng'}</h1>
            <p>
              {language === 'EN'
                ? 'Coordinate guest room amenity requests, preparation queues and room delivery.'
                : 'Tiếp nhận yêu cầu tiện nghi buồng phòng, chuẩn bị và giao phục vụ kịp thời cho khách.'}
            </p>
          </div>
        </StaffPageHeader>

        <StaffRequestTab count={roomServiceScopedOrders.length} />
        <StaffRequestQueue
          activeRequest={roomServiceScopedOrders.find(isOpenStaffRequest)}
          requests={filteredOrders}
          renderRequest={renderRequest}
          loading={isRefreshing}
          failed={loadFailed}
          onRefresh={() => loadData(true)}
          onViewAll={onViewAll}
        />

        <aside className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <section className="rounded-xl bg-white p-4 border border-[#D3BF9C]">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#3A3D36] flex items-center gap-1.5">
                <span>{language === 'EN' ? 'Delivery Robot Units' : 'Đội Robot Giao Phòng'}</span>
              </h3>
              <span className="text-[10px] text-[#777] font-semibold">
                {(data.deliveryFleet || []).length} {language === 'EN' ? 'units' : 'thiết bị'}
              </span>
            </div>

            <div className="mt-3 space-y-2">
              {(data.deliveryFleet || []).map((unit) => {
                const statusLower = String(unit.status || '').toLowerCase();
                const dotClass =
                  statusLower === 'available'
                    ? 'bg-stone-800'
                    : statusLower === 'delivering'
                    ? 'bg-stone-800'
                    : 'bg-amber-500';

                return (
                  <div
                    key={unit.id || unit.name}
                    className="flex items-center justify-between text-[11px] py-1.5 border-b border-[#E0D0B4] last:border-0"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-[#333] break-words">{unit.name}</p>
                      <p className="text-[10px] text-[#777]">
                        {unit.location} {unit.battery != null ? `• ${unit.battery}%` : ''}
                      </p>
                    </div>
                    <span className="ml-3 inline-flex shrink-0 items-center gap-1.5 text-[10px] font-semibold text-[#666]">
                      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />
                      {st(unit.status)}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="rounded-xl bg-white p-4 border border-[#D3BF9C] space-y-3">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#3A3D36]">
              {language === 'EN' ? 'Room Service Workflow' : 'Quy Chuẩn Phục Vụ Buồng Phòng'}
            </h3>
            <div className="space-y-2.5 text-[11px] text-[#555]">
              <div className="p-2.5 rounded-lg bg-stone-100/60 border border-[#D3BF9C]">
                <p className="font-bold text-stone-700">
                  {language === 'EN' ? '1. Accept Room Request' : '1. Tiếp nhận yêu cầu phòng'}
                </p>
                <p className="mt-0.5 text-stone-700/90">
                  {language === 'EN'
                    ? 'Receive room amenity or housekeeping requests from Robot -> Prepare items at pantry.'
                    : 'Nhận yêu cầu khăn, gối, dọn phòng từ Robot -> Chuẩn bị vật dụng đúng tiêu chuẩn.'}
                </p>
              </div>
              <div className="p-2.5 rounded-lg bg-stone-100/60 border border-[#D3BF9C]">
                <p className="font-bold text-stone-700">
                  {language === 'EN' ? '2. Deliver & Complete' : '2. Giao phòng & Hoàn tất'}
                </p>
                <p className="mt-0.5 text-stone-700/90">
                  {language === 'EN'
                    ? 'Coordinate delivery to the guest room (direct staff or HCRobot) -> Mark completed.'
                    : 'Giao vật dụng lên đúng số phòng khách (nhân viên hoặc Robot) -> Xác nhận hoàn thành.'}
                </p>
              </div>
            </div>
          </section>
        </aside>
      </div>

      <RejectReasonModal
        isOpen={Boolean(rejectingOrder)}
        onClose={() => setRejectingOrder(null)}
        onConfirm={handleConfirmReject}
        order={rejectingOrder}
        department="room_service"
      />
    </div>
  );
};

