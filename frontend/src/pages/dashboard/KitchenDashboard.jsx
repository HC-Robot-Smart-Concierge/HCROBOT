import { isOpenStaffRequest, StaffRequestQueue, StaffRequestTab } from '../../components/dashboard/StaffRequestQueue';
import React, { useEffect, useMemo, useState } from 'react';
import {

  Flame,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Timer,
  SlidersHorizontal,
  Phone,
  PhoneCall,
  User,
} from 'lucide-react';
import { RejectReasonModal } from '../../components/dashboard/RejectReasonModal';
import { StaffPageHeader } from '../../components/dashboard/RoomServiceFrame';
import { INITIAL_ROOM_SERVICE_DATA } from '../../data/mockHotelData';
import {
  fetchRoomServiceDashboard,
  updateRoomServiceOrderStatus,
} from '../../services/operationsApi';
import { useLanguage } from '../../context/LanguageContext';
import { staffStatusLabel, useStaffText } from '../../context/StaffLanguage';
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
    guestName: order.guest_name || order.guestName || initialOrder.guestName || 'Khách lưu trú',
    guestPhone: order.guest_phone || order.guestPhone || initialOrder.guestPhone || '',
    roomPhone: order.room_phone || order.roomPhone || initialOrder.roomPhone || '',
    imageUrl: order.image_url || order.imageUrl || initialOrder.imageUrl,
    isServiceRequest:
      order.is_service_request ?? order.isServiceRequest ?? initialOrder.isServiceRequest ?? false,
    estCompletion: order.est_completion || order.estCompletion || initialOrder.estCompletion || '15 mins',
    created_at: order.created_at || order.createdAt || initialOrder.created_at,
    orderedAt: formatTimeAgo(order.created_at || order.createdAt, order.orderedAt || initialOrder.orderedAt || 'Vừa đặt', 'vi'),
  };
};

const normalizeFleet = (unit) => ({
  ...unit,
  rawId: unit.id,
  id: unit.unit_code || unit.id,
  statusColor: unit.status_color || unit.statusColor,
  battery: unit.battery_level ?? unit.battery ?? 92,
});

const normalizeStock = (item) => ({
  ...item,
  count: item.count_label || item.count,
});

const matchesOrder = (order, orderId) => order.id === orderId || order.rawId === orderId;

export const KitchenDashboard = ({ onNotify = () => {}, onNavigate }) => {
  const { t, language } = useLanguage();
  const st = useStaffText();

  const [data, setData] = useState({
    ...INITIAL_ROOM_SERVICE_DATA,
    orders: [],
    deliveryFleet: INITIAL_ROOM_SERVICE_DATA.deliveryFleet.map(normalizeFleet),
    lowStockAlerts: [
      { id: 's1', name: 'Wagyu A5 beef', count: '2 portions left', level: 'danger' },
      { id: 's2', name: 'Norwegian salmon fillet', count: '3 portions left', level: 'danger' },
      { id: 's3', name: 'Black truffle oil', count: '1 bottle left', level: 'warning' },
      { id: 's4', name: 'Organic eggs', count: '12 eggs left', level: 'warning' },
      { id: 's5', name: 'Anchor Culinary cream', count: '2 cartons left', level: 'warning' },
    ],
  });

  const [rejectingOrder, setRejectingOrder] = useState(null);
  const [isLoading, setIsLoading] = useState(true);

  // Phân trang (Pagination) tương tự như bên RequestsPage (10 requests/vé mỗi trang)

  // Tự động trở về trang 1 khi thay đổi bộ lọc hoặc tìm kiếm

  // Tình trạng mở bán nhanh các món bếp
  const [quickDishes, setQuickDishes] = useState([
    { id: 'd1', name: 'Wagyu steak with pepper sauce', category: 'Món chính', available: true },
    { id: 'd2', name: 'Pan-seared salmon with lemon butter', category: 'Món chính', available: true },
    { id: 'd3', name: 'Spicy lobster pasta', category: 'Món chính', available: true },
    { id: 'd4', name: 'Truffle mushroom soup', category: 'Khai vị', available: false },
    { id: 'd5', name: 'Chicken Caesar salad', category: 'Khai vị', available: true },
  ]);

  const loadData = async () => {
    setIsLoading(true);
    try {
      const response = await fetchRoomServiceDashboard({ is_service_request: false });
      if (response) {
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
      }
    } catch {
      // Keep existing data gracefully
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    const interval = setInterval(loadData, 30000);
    return () => clearInterval(interval);
  }, []);

  // Real-time WebSocket listener for instant Kitchen KDS updates
  useEffect(() => {
    const handleLiveEvent = () => {
      loadData();
    };

    window.addEventListener('app:task_status_updated', handleLiveEvent);
    window.addEventListener('app:order_created', handleLiveEvent);
    window.addEventListener('app:orders_cleared', handleLiveEvent);

    return () => {
      window.removeEventListener('app:task_status_updated', handleLiveEvent);
      window.removeEventListener('app:order_created', handleLiveEvent);
      window.removeEventListener('app:orders_cleared', handleLiveEvent);
    };
  }, []);

  // Bo phan Bep tiep nhan va truc tiep quan ly toan bo vong doi don mon an am thuc
  const kitchenScopedOrders = useMemo(() => {
    return (data.orders || []).filter((order) => !order.isServiceRequest);
  }, [data.orders]);

  // Sap xep danh sach don che bien
  const filteredOrders = useMemo(() => {
    return [...kitchenScopedOrders].sort((a, b) => {
      const getCookingStatusRank = (order) => {
        const s = (order.status || '').toLowerCase().trim();
        if (s === 'cooking' || s === 'in preparation' || s === 'in progress') return 1;
        if (s === 'pending' || s === 'sent to kitchen' || s === 'sent_to_kitchen' || s === 'unassigned') return 2;
        if (s === 'ready' || s === 'món đã nấu xong' || s === 'sẵn sàng') return 3;
        if (s === 'delivering' || s === 'in transit' || s === 'đang giao') return 4;
        return 5;
      };

      return getCookingStatusRank(a) - getCookingStatusRank(b);
    });
  }, [kitchenScopedOrders]);

  // Dam bao currentPage luon hop le khi loc danh sach

  const updateOrderLocally = (orderId, nextValues) => {
    setData((previous) => {
      return {
        ...previous,
        orders: previous.orders.map((order) =>
          matchesOrder(order, orderId) ? { ...order, ...nextValues } : order
        ),
      };
    });
  };

  // 1. Nhan don & Bat dau nau (Start Cooking)
  const handleStartCooking = async (order) => {
    try {
      updateOrderLocally(order.id, {
        status: 'Cooking',
        progress: 50,
        estCompletion: '15 mins',
      });
      await updateRoomServiceOrderStatus(order.rawId || order.id, {
        status: 'Cooking',
        progress: 50,
        est_completion: '15 mins',
      });
      onNotify(st("The kitchen started preparing order #{0}.", order.id));
    } catch (err) {
      onNotify(st("Could not update order #{0}: {1}", order.id, err?.message || 'Lỗi mạng'));
    }
  };

  // 2. Nau xong - San sang lay mon (Mark Ready)
  const handleMarkReady = async (order) => {
    try {
      updateOrderLocally(order.id, {
        status: 'Ready',
        progress: 75,
        estCompletion: 'Đã nấu xong',
      });
      await updateRoomServiceOrderStatus(order.rawId || order.id, {
        status: 'Ready',
        progress: 75,
        est_completion: 'Đã nấu xong',
      });
      onNotify(st("Order #{0} is ready for delivery.", order.id));
    } catch (err) {
      onNotify(st("Could not update order #{0}: {1}", order.id, err?.message || 'Lỗi mạng'));
    }
  };

  // 3. Bat dau giao mon len phong (Start Delivery)
  const handleStartDelivery = async (order) => {
    try {
      updateOrderLocally(order.id, {
        status: 'Delivering',
        progress: 85,
        estCompletion: '5 mins',
      });
      await updateRoomServiceOrderStatus(order.rawId || order.id, {
        status: 'Delivering',
        progress: 85,
        est_completion: '5 mins',
      });
      onNotify(st("Order #{0} is on its way to room {1}.", order.id, order.room));
    } catch (err) {
      onNotify(st("Could not update order #{0}: {1}", order.id, err?.message || 'Lỗi mạng'));
    }
  };

  // 4. Xac nhan da giao thanh cong / Hoan tat (Complete Order)
  const handleCompleteOrder = async (order) => {
    try {
      updateOrderLocally(order.id, {
        status: 'Completed',
        progress: 100,
        estCompletion: 'Hoàn tất',
      });
      await updateRoomServiceOrderStatus(order.rawId || order.id, {
        status: 'Completed',
        progress: 100,
        est_completion: 'Hoàn tất',
      });
      onNotify(st("Order #{0} was delivered to room {1}.", order.id, order.room));
    } catch (err) {
      onNotify(st("Could not complete order #{0}: {1}", order.id, err?.message || 'Lỗi mạng'));
    }
  };

  // 5. Tu choi / Het nguyen lieu (Reject) voi ly do cu the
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
      onNotify(st("The kitchen declined order #{0}: {1}", targetOrder.id, reason));
    } catch (err) {
      onNotify(st("Could not decline order #{0}: {1}", targetOrder.id, err?.message || 'Lỗi mạng'));
    }
  };

  // Toggle nhanh tình trạng món ăn của bếp
  const toggleDishAvailability = (dishId) => {
    setQuickDishes((prev) =>
      prev.map((d) => (d.id === dishId ? { ...d, available: !d.available } : d))
    );
    const dish = quickDishes.find((d) => d.id === dishId);
    if (dish) {
      onNotify(st("Updated availability for {0}: {1}", st(dish.name), st(!dish.available ? 'Available' : 'Unavailable')));
    }
  };

  const onViewAll = onNavigate && (() => onNavigate('Requests'));
  const renderRequest = (order) => {
    const normalizedStatus = (order.status || '').toLowerCase().trim();
    const isPending =
      normalizedStatus === 'pending' ||
      normalizedStatus === 'unassigned' ||
      normalizedStatus === 'sent to kitchen' ||
      normalizedStatus === 'sent_to_kitchen' ||
      normalizedStatus === 'chờ tiếp nhận';
    const isCompleted =
      normalizedStatus === 'completed' ||
      normalizedStatus === 'delivered' ||
      normalizedStatus === 'hoàn tất' ||
      normalizedStatus === 'hoàn thành';
    const isInProgress = !isPending && isOpenStaffRequest(order);

    return (
      <article
        key={order.id}
        className="rounded-xl bg-white px-5 py-4 border border-[#BFBFBD] transition-all"
      >
        {/* Top Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] font-bold text-[#1A1917] bg-[#F4F3F0] px-2 py-0.5 rounded border border-[#E2DFD9]">
              #{order.id}
            </span>
            <span className="rounded bg-[#262626] text-white px-2 py-0.5 text-[11px] font-bold">{st("Room")}{' '}{order.room || st("Guest")}
            </span>
            <span className="text-[11px] text-[#777] font-medium">
              • {formatTimeAgo(order.created_at || order.orderedAt, st('Just now'), language)}
            </span>
            {((order.note || '').includes('Gộp thêm') || order.is_merged) && (
              <span className="rounded-full bg-stone-100 text-stone-700 border border-stone-300 px-2.5 py-0.5 text-[10px] font-bold">{st("Combined delivery")}</span>
            )}
          </div>

          <span
            className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-bold inline-flex items-center gap-1 ${
              isPending
                ? 'bg-amber-100 text-amber-800'
                : isInProgress
                ? 'bg-stone-100 text-stone-700'
                : 'bg-stone-100 text-stone-700'
            }`}
          >
            {isInProgress && <Flame className="w-3 h-3 text-stone-700" />}
            {isCompleted && <CheckCircle2 className="w-3 h-3 text-stone-700" />}
            {isPending
              ? st("Pending")
              : isInProgress
              ? st("In preparation")
              : st(isCompleted ? "Completed" : staffStatusLabel(order.status))}
          </span>
        </div>

        {/* Guest Info & Direct Contact */}
        <div className="flex flex-wrap items-center justify-between gap-2 mt-2.5 pt-2 border-t border-[#EFECE6] text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[#3F3B38] inline-flex items-center gap-1">
              <User className="w-3.5 h-3.5 text-[#777]" />
              <span>{order.guestName || order.guest_name || st("Hotel guest")}</span>
            </span>

            {(order.guestPhone || order.guest_phone) && (
              <a
                href={`tel:${order.guestPhone || order.guest_phone}`}
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1 bg-stone-100 hover:bg-stone-100 text-stone-700 border border-stone-300 px-2 py-0.5 rounded text-[11px] font-mono font-semibold transition-colors cursor-pointer"
                title={st("Call the guest")}
              >
                <Phone className="w-3 h-3 text-stone-700" />
                <span>{st("Phone:")} {order.guestPhone || order.guest_phone}</span>
              </a>
            )}

            <span
              className="inline-flex items-center gap-1 bg-[#FAF9F6] text-[#403D39] border border-[#E2DFD9] px-2 py-0.5 rounded text-[11px] font-mono font-medium"
              title={st("Room phone extension")}
            >
              <PhoneCall className="w-3 h-3 text-[#777]" />
              <span>{order.roomPhone || order.room_phone || (order.room ? `Ext ${order.room}` : st("Extension"))}</span>
            </span>
          </div>

          <span className="text-[10px] text-[#8C8C8C] font-medium">{st("Staff will contact the guest")}</span>
        </div>

        {/* Dish List */}
        <div className="mt-3 space-y-2">
          {(() => {
            const rawItems = Array.isArray(order.items) && order.items.length > 0 ? order.items : [];
            const groupedItems = [];
            const itemMap = new Map();
            for (const it of rawItems) {
              const itemName = it.name || it.item_name || 'Món ăn';
              const qty = Number(it.qty || it.quantity || 1);
              const note = it.notes || it.note || '';
              if (itemMap.has(itemName)) {
                const existing = itemMap.get(itemName);
                existing.qty += qty;
                if (note && !existing.note.includes(note)) {
                  existing.note = existing.note ? `${existing.note}; ${note}` : note;
                }
              } else {
                const entry = { name: itemName, qty, note };
                itemMap.set(itemName, entry);
                groupedItems.push(entry);
              }
            }

            if (groupedItems.length > 0) {
              return groupedItems.map((it, idx) => (
                <div
                  key={idx}
                  className="flex items-start justify-between gap-3 p-2.5 rounded-lg border border-[#EFECE6] bg-[#FAF9F6]"
                >
                  <div className="flex items-start gap-2.5 flex-1 min-w-0">
                    <span className="w-6 h-6 rounded font-mono text-[11px] font-bold flex items-center justify-center shrink-0 bg-[#EFECE6] text-[#262626]">
                      {it.qty}x
                    </span>

                    <div className="flex-1 min-w-0">
                      <h4 className="text-[12px] font-bold text-[#2B2927]">
                        {it.name}
                      </h4>
                      {it.note && (
                        <p className="mt-0.5 text-[11px] font-medium text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 inline-block">{st("Notes:")}{' '}{it.note}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              ));
            }

            return (
              <div className="p-2.5 rounded-lg bg-[#FAF9F6] border border-[#EFECE6] flex items-center justify-between">
                <span className="text-[12px] font-semibold text-[#2B2927]">
                  {order.name || st("Meal and drinks")}
                </span>
                <span className="text-[12px] font-bold text-[#555]">
                  x{order.qty || 1}
                </span>
              </div>
            );
          })()}

          {(order.note || order.notes) && (
            <div className="p-2.5 rounded-lg bg-amber-50/70 border border-amber-200 text-[12px] text-amber-900 flex items-start gap-2">
              <Sparkles className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold">{st("Guest request:")} </span>
                <span>{order.note || order.notes}</span>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="mt-4 pt-3 border-t border-[#E9E5DC] flex flex-wrap items-center justify-between gap-3">
          <span className="text-[11px] text-[#777] flex items-center gap-1">
            <Timer className="w-3.5 h-3.5 shrink-0" />
            <span>
              {isPending
                ? st("Waiting for the kitchen to accept")
                : isInProgress
                ? st("The kitchen is preparing the food")
                : st(isCompleted ? "Completed" : staffStatusLabel(order.status))}
            </span>
          </span>

          <div className="flex items-center gap-2">
            {isPending && (
              <>
                <button
                  type="button"
                  onClick={() => handleOpenRejectModal(order)}
                  className="rounded-lg border border-[#DDD] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#555] hover:bg-[#F7F5F2] cursor-pointer"
                >
                  {t('reject') || st("Decline")}
                </button>
                <button
                  type="button"
                  onClick={() => handleStartCooking(order)}
                  className="rounded-lg bg-[#262626] px-4 py-1.5 text-[11px] font-bold text-white hover:bg-[#404040] cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Flame className="w-3.5 h-3.5" />
                  <span>{st("Accept and prepare")}</span>
                </button>
              </>
            )}

            {isInProgress && (
              <button
                type="button"
                onClick={() => handleCompleteOrder(order)}
                className="rounded-lg bg-stone-800 px-4 py-1.5 text-[11px] font-bold text-white hover:bg-stone-800 cursor-pointer inline-flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{st("Complete")}</span>
              </button>
            )}

            {isCompleted && (
              <span className="text-[11px] font-bold text-stone-700 bg-stone-100 px-3 py-1 rounded border border-stone-300 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{st("Completed")}</span>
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
            <h1>{language === 'EN' ? 'Kitchen Operations' : 'Bộ Phận Bếp & Chế Biến Ẩm Thực'}</h1>
            <p>
              {language === 'EN'
                ? 'Receive real-time order tickets, manage prep queue and track kitchen stock.'
                : 'Tiếp nhận đơn món, quản lý hàng đợi chế biến và theo dõi tồn kho bếp.'}
            </p>
          </div>
        </StaffPageHeader>

        <StaffRequestTab count={kitchenScopedOrders.length} />
        <StaffRequestQueue
          activeRequest={kitchenScopedOrders.find(isOpenStaffRequest)}
          requests={filteredOrders}
          renderRequest={renderRequest}
          loading={isLoading}
          onRefresh={() => loadData()}
          onViewAll={onViewAll}
        />

        <aside className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <section className="rounded-xl bg-white p-4 border border-[#BFBFBD]">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#403D39] flex items-center gap-1.5">
                <span>{st("Kitchen stock alerts")}</span>
              </h3>
              <span className="text-[10px] text-[#777] font-semibold">{st("5 items to check")}</span>
            </div>

            <div className="mt-3 space-y-2">
              {data.lowStockAlerts.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between text-[11px] py-1.5 border-b border-[#EFECE6] last:border-0"
                >
                  <span className="font-medium text-[#333]">{st(item.name)}</span>
                  <span
                    className={`font-bold px-2 py-0.5 rounded-full text-[10px] ${
                      item.level === 'danger'
                        ? 'bg-red-50 text-red-700 border border-red-200'
                        : 'bg-amber-50 text-amber-800 border border-amber-200'
                    }`}
                  >
                    {item.count}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl bg-white p-4 border border-[#BFBFBD]">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#403D39] flex items-center gap-1.5">
                <span>{st("Dish availability")}</span>
              </h3>
              <span className="text-[10px] text-[#777] font-semibold">{st("Head chef")}</span>
            </div>

            <div className="space-y-2">
              {quickDishes.map((dish) => (
                <div
                  key={dish.id}
                  className="flex items-center justify-between p-2.5 rounded-lg bg-[#FAF9F6] border border-[#EFECE6] text-[11px]"
                >
                  <div className="min-w-0 pr-2">
                    <p className="font-bold text-[#2B2927] leading-tight truncate">{st(dish.name)}</p>
                    <p className="text-[10px] text-[#777] mt-0.5">{st(dish.category === 'Khai vị' ? 'Starter' : dish.category === 'Món chính' ? 'Main course' : dish.category)}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleDishAvailability(dish.id)}
                    className={`shrink-0 px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer transition-colors ${
                      dish.available
                        ? 'bg-stone-100 text-stone-700 hover:bg-stone-200'
                        : 'bg-[#E3E0DC] text-[#555] hover:bg-[#D5D1CC]'
                    }`}
                  >
                    {dish.available ? st("Available") : st("Unavailable")}
                  </button>
                </div>
              ))}
            </div>
          </section>
        </aside>
      </div>

      <RejectReasonModal
        isOpen={Boolean(rejectingOrder)}
        onClose={() => setRejectingOrder(null)}
        onConfirm={handleConfirmReject}
        order={rejectingOrder}
        department="kitchen"
      />
    </div>
  );
};
