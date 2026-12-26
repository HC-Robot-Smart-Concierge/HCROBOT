import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Search,
  ShoppingBag,
  X,
  Plus,
  Minus,
  Trash2,
  ArrowLeft,
  CheckCircle2,
  Utensils,
  Clock,
  Sparkles,
  Info,
  ChefHat,
  Edit3,
  Home,
} from 'lucide-react';
import { createRoomServiceOrder } from '../../services/operationsApi';
import { createKioskSessionId } from '../../utils/kioskSessionId';
import { RoomPinModal } from './RoomPinModal';

import { useDiningCatalog, catalogMessage, catalogChangedMessage } from '../../hooks/useGuestServiceOptions';

export const formatCurrency = (amount) => {
  return new Intl.NumberFormat('vi-VN').format(amount || 0);
};

const getLocalizedFoodItem = (item, isEn) => isEn ? {
  ...item, name: item.name_en || item.name, description: item.description_en || item.description,
} : item;

export const RobotFoodMenuScreen = ({
  activeRoomNumber = '',
  authenticatedRoom = null,
  onClose = () => {},
  onOrderSuccess = () => {},
  onRoomChange = () => {},
  onNotCheckedIn = () => {},
  onPinVerifiedSuccess = () => {},
  onRoomSessionExpired = () => {},
  sessionId: parentSessionId = null,
  language = 'Tiếng Việt',
  speak = null,
  onStopSpeaking = null,
}) => {
  const isEn = language === 'English' || language === 'EN';
  const [standaloneSessionId] = useState(createKioskSessionId);
  const sessionId = parentSessionId || standaloneSessionId;
  const catalog = useDiningCatalog();
  const { items: catalogItems, categories } = catalog;
  const [selectedCategory, setSelectedCategory] = useState('');
  useEffect(() => {
    if (!categories.some(({ id }) => id === selectedCategory)) setSelectedCategory(categories[0]?.id || '');
  }, [categories, selectedCategory]);
  const [searchQuery, setSearchQuery] = useState('');
  const [cart, setCart] = useState({}); // { [itemId]: { item, qty } }
  const [orderError, setOrderError] = useState('');
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);
  const [orderNote, setOrderNote] = useState('');
  const [deliveryRoom, setDeliveryRoom] = useState(() => {
    if (activeRoomNumber && String(activeRoomNumber).trim()) {
      return String(activeRoomNumber).trim();
    }
    return '';
  });

  useEffect(() => {
    if (activeRoomNumber && String(activeRoomNumber).trim()) {
      setDeliveryRoom(String(activeRoomNumber).trim());
    }
  }, [activeRoomNumber]);
  const [isLocalPinVerified, setIsLocalPinVerified] = useState(false);
  const isRoomAuth = Boolean(
    (authenticatedRoom && deliveryRoom && String(authenticatedRoom).trim() === String(deliveryRoom).trim()) ||
    (isLocalPinVerified && deliveryRoom)
  );
  const [isPinModalOpen, setIsPinModalOpen] = useState(false);
  const [isPinModalSelectingRoom, setIsPinModalSelectingRoom] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [orderSuccessData, setOrderSuccessData] = useState(null);

  const handleOpenRoomModal = () => {
    setIsPinModalSelectingRoom(true);
    setIsPinModalOpen(true);
  };

  const mainScrollRef = useRef(null);
  const sidebarNavRef = useRef(null);
  const isManualScrollingRef = useRef(false);
  const scrollTimeoutRef = useRef(null);

  // Dọn dẹp timer khi component unmount
  useEffect(() => {
    return () => {
      if (scrollTimeoutRef.current) {
        clearTimeout(scrollTimeoutRef.current);
      }
    };
  }, []);

  // Khóa overscroll toàn màn hình để không bị kéo dãn lộ khoảng trắng trên PWA/mobile
  useEffect(() => {
    const originalOverscroll = document.body.style.overscrollBehavior;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overscrollBehavior = 'none';
    document.body.style.overflow = 'hidden';

    return () => {
      document.body.style.overscrollBehavior = originalOverscroll;
      document.body.style.overflow = originalOverflow;
    };
  }, []);

  // Khi mở drawer "Xem lại menu", khóa tuyệt đối không cho chạm/cuộn xuyên màn hình menu bên dưới
  useEffect(() => {
    if (!isReviewModalOpen) return;

    const handleTouchMove = (e) => {
      // Chỉ cho phép cuộn ngón tay nếu chạm bên trong danh sách món của giỏ hàng
      const isInsideCartList = e.target.closest('.cart-drawer-scrollable');
      if (!isInsideCartList) {
        e.preventDefault();
      }
    };

    window.addEventListener('touchmove', handleTouchMove, { passive: false });
    return () => {
      window.removeEventListener('touchmove', handleTouchMove);
    };
  }, [isReviewModalOpen]);

  // Gom nhóm tất cả món ăn theo danh mục & áp dụng lọc tìm kiếm
  const itemsByCategory = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return categories.map((category) => ({
      category,
      items: catalogItems.filter((item) => item.menu_id === category.id &&
        (!query || [item.name, item.description, item.name_en, item.description_en]
          .some((value) => value?.toLowerCase().includes(query)))),
    }));
  }, [searchQuery, categories, catalogItems]);

  const totalVisibleItems = useMemo(() => {
    return itemsByCategory.reduce((sum, group) => sum + group.items.length, 0);
  }, [itemsByCategory]);

  // Điều hướng cuộn mượt đến danh mục món ăn khi nhấn ở thanh bên trái
  const handleCategoryClick = (catId) => {
    setSelectedCategory(catId);
    isManualScrollingRef.current = true;

    const container = mainScrollRef.current;
    const targetEl = document.getElementById(`cat-section-${catId}`);
    if (container && targetEl) {
      const containerRect = container.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      const targetScrollTop = targetRect.top - containerRect.top + container.scrollTop;
      container.scrollTo({
        top: Math.max(0, targetScrollTop - 4),
        behavior: 'smooth',
      });
    }

    if (scrollTimeoutRef.current) {
      clearTimeout(scrollTimeoutRef.current);
    }
    scrollTimeoutRef.current = setTimeout(() => {
      isManualScrollingRef.current = false;
    }, 700);
  };

  // Tự động nhận diện danh mục đang xem khi lướt danh sách món (Scroll-Spy)
  const handleMainScroll = () => {
    if (isManualScrollingRef.current) return;
    const container = mainScrollRef.current;
    if (!container) return;

    const containerRect = container.getBoundingClientRect();
    const isAtBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - 30;

    if (isAtBottom) {
      const activeGroups = itemsByCategory.filter((g) => g.items.length > 0);
      const lastGroup = activeGroups[activeGroups.length - 1];
      if (lastGroup && lastGroup.category.id !== selectedCategory) {
        setSelectedCategory(lastGroup.category.id);
        const sidebarBtn = document.getElementById(`sidebar-cat-${lastGroup.category.id}`);
        if (sidebarBtn) {
          sidebarBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
      return;
    }

    let activeCatId = null;
    for (const group of itemsByCategory) {
      if (group.items.length === 0) continue;
      const el = document.getElementById(`cat-section-${group.category.id}`);
      if (el) {
        const rect = el.getBoundingClientRect();
        if (rect.top - containerRect.top <= 100) {
          activeCatId = group.category.id;
        }
      }
    }

    if (activeCatId && activeCatId !== selectedCategory) {
      setSelectedCategory(activeCatId);
      const sidebarBtn = document.getElementById(`sidebar-cat-${activeCatId}`);
      if (sidebarBtn) {
        sidebarBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  };

  // Cart totals
  const totalItemsCount = useMemo(() => {
    return Object.values(cart).reduce((sum, entry) => sum + entry.qty, 0);
  }, [cart]);

  const totalPrice = useMemo(() => {
    return Object.values(cart).reduce((sum, entry) => sum + entry.item.price * entry.qty, 0);
  }, [cart]);

  const addToCart = (item) => {
    setCart((prev) => {
      const currentQty = prev[item.id]?.qty || 0;
      return {
        ...prev,
        [item.id]: {
          item,
          qty: currentQty + 1,
        },
      };
    });
  };

  const removeFromCart = (itemId) => {
    setCart((prev) => {
      const currentQty = prev[itemId]?.qty || 0;
      if (currentQty <= 1) {
        const next = { ...prev };
        delete next[itemId];
        return next;
      }
      return {
        ...prev,
        [itemId]: {
          ...prev[itemId],
          qty: currentQty - 1,
        },
      };
    });
  };

  const deleteFromCart = (itemId) => {
    setCart((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
  };

  const executePlaceOrder = async (targetRoom, guestNameOverride) => {
    setIsSubmitting(true);
    setOrderError('');
    const roomToUse = targetRoom || deliveryRoom;
    const orderItemsPayload = Object.values(cart).map((entry) => ({
      menu_item_id: entry.item.id,
      food_item_id: entry.item.food_item_id,
      name: entry.item.name,
      qty: entry.qty,
      price: entry.item.price,
      notes: entry.item.portion || '',
    }));

    try {
      const res = await createRoomServiceOrder({
        room_number: roomToUse,
        room_session_id: sessionId,
        guest_name: guestNameOverride || undefined,
        special_instructions: orderNote || 'Đặt món qua màn hình Robot AI (Đã xác thực PIN)',
        items: orderItemsPayload,
        total_amount: totalPrice,
      });

      const isMerged = Boolean(res?.is_merged);
      setOrderSuccessData({
        orderCode: res?.ticket_code || res?.order_number || res?.id || `ORD-${Math.floor(100000 + Math.random() * 900000)}`,
        room: roomToUse,
        totalAmount: res?.total_amount || totalPrice,
        itemCount: totalItemsCount,
        isMerged,
      });

      setCart({});
      setOrderNote('');
      setDeliveryRoom(roomToUse);
      try { localStorage.removeItem('robot_delivery_room'); } catch {}
      setIsReviewModalOpen(false);
      onOrderSuccess(res);
    } catch (err) {
      if (err?.code === 'catalog_changed') {
        setCart({});
        setIsReviewModalOpen(false);
        setOrderError(catalogChangedMessage(isEn));
        catalog.refresh();
        return;
      }
      if (err?.code === 'room_session_required') {
        setIsLocalPinVerified(false);
        onRoomSessionExpired(roomToUse);
        setIsPinModalSelectingRoom(false);
        setIsPinModalOpen(true);
        return;
      }
      setOrderError(
        err?.message ||
          (isEn
            ? 'Could not send your order to the Kitchen right now. Please try again.'
            : 'Chưa thể gửi đơn món tới Bếp lúc này. Quý khách vui lòng thử lại ạ.')
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmOrder = () => {
    if (totalItemsCount === 0 || isSubmitting) return;
    const roomToUse = deliveryRoom || activeRoomNumber;
    const isCurrentlyAuth = Boolean(
      roomToUse &&
      ((authenticatedRoom && String(authenticatedRoom).trim() === String(roomToUse).trim()) ||
       isLocalPinVerified)
    );

    if (isCurrentlyAuth && roomToUse && String(roomToUse).trim()) {
      // Đã xác thực PIN trong session -> Đặt món ngay, không hỏi lại mã PIN
      setIsReviewModalOpen(false);
      executePlaceOrder(roomToUse);
    } else {
      // Chưa xác thực mã PIN phòng trong session -> Mở modal PIN
      setIsReviewModalOpen(false);
      if (roomToUse && String(roomToUse).trim()) {
        // Đã có số phòng (VD: 301) -> mở thẳng bàn phím nhập PIN cho phòng đó
        setIsPinModalSelectingRoom(false);
      } else {
        // Chưa có số phòng -> mở chọn số phòng trước
        setIsPinModalSelectingRoom(true);
      }
      setIsPinModalOpen(true);
    }
  };

  return (
    <div className="fixed inset-0 w-full h-[100dvh] max-h-[100dvh] bg-[#FAF6EB] text-[#252823] select-none flex overflow-hidden font-sans z-30 overscroll-none touch-none">
      {/* CẢNH BÁO XOAY NGANG MÀN HÌNH KHI Ở CHẾ ĐỘ DỌC (PORTRAIT GUARD - GIỐNG ẢNH 1) */}
      <div className="robot-portrait-guard fixed inset-0 z-50 bg-stone-950 text-white items-center justify-center text-center p-8">
        <div>
          <p className="text-xs font-bold tracking-[0.24em] uppercase text-stone-500">HCROBOT</p>
          <h2 className="mt-3 text-2xl font-black">{isEn ? 'Please rotate your phone' : 'Vui lòng xoay ngang điện thoại'}</h2>
          <p className="mt-2 text-sm text-stone-500">
            {isEn ? 'The robot display is optimized for landscape mode.' : 'Ứng dụng Robot được thiết kế để sử dụng ở chế độ ngang.'}
          </p>
        </div>
      </div>

      {/* CỘT BÊN TRÁI (LEFT SIDEBAR): Tối ưu safe-area tai thỏ & chiều rộng vừa vặn cho landscape */}
      <aside className="w-36 sm:w-40 shrink-0 bg-[#F7F3EA] border-r border-[#E0D0B4] flex flex-col h-full select-none overscroll-contain touch-none pl-[max(0.75rem,env(safe-area-inset-left,0px))]">
        {/* Tiêu đề Danh mục */}
        <div className="h-11 sm:h-12 shrink-0 px-2 sm:px-3 border-b border-[#E0D0B4] flex items-center bg-white/40 touch-none">
          <span className="text-[10px] sm:text-[11px] font-black uppercase text-stone-700 tracking-wider truncate">
            {isEn ? 'Food Categories' : 'Danh Mục Món Ăn'}
          </span>
        </div>

        {/* Danh mục thực đơn */}
        <nav
          ref={sidebarNavRef}
          className={`flex-1 min-h-0 p-1.5 space-y-1 ${
            isReviewModalOpen ? 'overflow-hidden pointer-events-none' : 'overflow-y-auto'
          } overscroll-contain touch-pan-y no-scrollbar`}
        >
          {categories.map((cat) => {
            const isActive = selectedCategory === cat.id;

            return (
              <button
                key={cat.id}
                id={`sidebar-cat-${cat.id}`}
                type="button"
                onClick={() => handleCategoryClick(cat.id)}
                className={`w-full px-2.5 py-1.5 sm:py-2 rounded-xl text-left text-[11px] font-bold transition-all cursor-pointer active:scale-95 ${
                  isActive
                    ? 'bg-[#9E8055] text-white shadow-sm'
                    : 'text-stone-700 hover:bg-white/70 hover:text-stone-900'
                }`}
              >
                <span className="block truncate">{isEn && cat.nameEn ? cat.nameEn : cat.name}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* CỘT CHÍNH (MAIN AREA): HÀNG TRÊN (TIÊU ĐỀ) + LƯỚI MÓN ĂN + HÀNG DƯỚI (TỔNG CỘNG) */}
      <div className="flex-1 min-w-0 flex flex-col h-full bg-[#FAF6EB] overscroll-none touch-none">
        {/* HÀNG TRÊN: TIÊU ĐỀ + NÚT QUAY LẠI ROBOT */}
        <header className="h-11 sm:h-12 shrink-0 border-b border-[#E0D0B4] px-3 sm:px-4 pr-[max(0.75rem,env(safe-area-inset-right,0px))] flex items-center justify-between bg-white/80 backdrop-blur-md touch-none">
          <div className="flex items-center">
            <h1 className="text-xs sm:text-sm font-black text-stone-900 tracking-tight">
              {isEn ? 'Please choose your dishes' : 'Xin mời quý khách chọn món ăn'}
            </h1>
          </div>

          <div className="flex items-center gap-2.5">
            {/* Search Box */}
            <div className="relative hidden lg:block w-48">
              <Search className="w-3.5 h-3.5 text-stone-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isEn ? 'Search delicious dishes...' : 'Tìm món ngon...'}
                className="w-full h-8 pl-8 pr-3 rounded-full bg-stone-100 border border-[#D3BF9C] text-xs text-stone-800 placeholder-stone-400 focus:outline-none focus:border-stone-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-500 hover:text-stone-700 text-xs"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Room / Table badge - Bấm vào để sửa số phòng */}
            <button
              type="button"
              onClick={handleOpenRoomModal}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white hover:bg-stone-50 border border-[#E0D0B4] hover:border-stone-400 text-[11px] font-bold text-stone-800 shadow-sm transition-all cursor-pointer active:scale-95 group"
              title={isEn ? 'Click to change delivery room number' : 'Bấm để thay đổi số phòng nhận món'}
            >
              <span className="w-2 h-2 rounded-full bg-stone-400" />
              <span>{deliveryRoom ? (isEn ? `Room ${deliveryRoom}` : `Phòng ${deliveryRoom}`) : (isEn ? 'No room' : 'Chưa có phòng')}</span>
              <Edit3 className="w-3 h-3 text-stone-500 group-hover:text-stone-700 transition-colors ml-0.5" />
            </button>

            {/* Nút Quay lại màn hình Robot */}
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3.5 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white text-[11px] font-bold flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 shadow-sm"
              title={isEn ? 'Back to Robot screen' : 'Quay lại giao diện Robot'}
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{isEn ? 'Back to Robot' : 'Quay lại Robot'}</span>
            </button>
          </div>
        </header>

        {/* LƯỚI DANH SÁCH MÓN ĂN (Hiển thị tất cả theo danh mục, cuộn và đồng bộ danh mục) */}
        <main
          ref={mainScrollRef}
          onScroll={handleMainScroll}
          className={`flex-1 min-h-0 p-4 ${
            isReviewModalOpen ? 'overflow-hidden pointer-events-none' : 'overflow-y-auto'
          } overscroll-contain touch-pan-y custom-scrollbar`}
        >
          {orderError && !isReviewModalOpen && <p role="alert" className="mb-3 text-red-700">{orderError}</p>}
          {totalVisibleItems === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-8">
              <ChefHat className="w-12 h-12 text-stone-300 mb-2" />
              <p className="text-sm font-bold text-stone-700">
                {!catalogItems.length ? catalogMessage(catalog, isEn) : isEn ? 'No matching dishes found' : 'Không tìm thấy món ăn phù hợp'}
              </p>
              <p className="text-xs text-stone-500 mt-1">
                {catalogItems.length > 0 && (isEn ? 'Please try searching with a different keyword' : 'Vui lòng thử tìm với từ khóa khác')}
              </p>
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="mt-4 px-4 py-2 rounded-full bg-stone-900 text-white text-xs font-bold active:scale-95 transition-all"
                >
                  {isEn ? 'Clear search' : 'Xóa tìm kiếm'}
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-6 pb-4">
              {itemsByCategory.map((group) => {
                if (group.items.length === 0) return null;

                return (
                  <section
                    key={group.category.id}
                    id={`cat-section-${group.category.id}`}
                    className="scroll-mt-2"
                  >
                    {/* Note phân cách danh mục (cuộn tự nhiên, không thanh ngang cố định che món ăn) */}
                    <div className="flex items-center gap-2 mb-2.5 pt-1">
                      <span className="text-stone-900 text-sm font-black leading-none select-none">•</span>
                      <h2 className="text-xs sm:text-sm font-black text-stone-900 uppercase tracking-wider">
                        {isEn && group.category.nameEn ? group.category.nameEn : group.category.name}
                      </h2>
                    </div>

                    {/* Danh sách món ăn 1 cột (1 món mỗi hàng, thẻ to rõ ràng, hình ảnh nổi bật chuẩn Kiosk) */}
                    <div className="flex flex-col gap-3 sm:gap-3.5">
                      {group.items.map((item) => {
                        const quantityInCart = cart[item.id]?.qty || 0;
                        const localizedDish = getLocalizedFoodItem(item, isEn);

                        return (
                          <div
                            key={item.id}
                            className="bg-white rounded-2xl sm:rounded-3xl border border-[#E0D0B4] p-3 sm:p-3.5 shadow-xs hover:shadow-md transition-all flex items-center gap-3.5 sm:gap-4 group hover:border-stone-400 min-h-[116px] sm:min-h-[124px]"
                          >
                            {/* Ảnh món ăn bên trái: To, rõ nét, bắt mắt */}
                            <div className="relative w-24 h-24 sm:w-28 sm:h-28 shrink-0 rounded-2xl overflow-hidden bg-stone-100 shadow-xs">
                              <ChefHat className="absolute inset-0 m-auto w-8 h-8 text-stone-400" />
                              {item.image_url && (
                                <img
                                  src={item.image_url}
                                  alt={localizedDish.name}
                                  loading="lazy"
                                  className="relative w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                  onError={(event) => { event.currentTarget.hidden = true; }}
                                />
                              )}
                              {localizedDish.badge && (
                                <span className="absolute bottom-1.5 left-1.5 px-2 py-0.5 bg-black/70 backdrop-blur-xs text-white text-[9px] font-bold rounded-md">
                                  {localizedDish.badge}
                                </span>
                              )}
                            </div>

                            {/* Thông tin món ăn ở giữa: Tên món to đậm, mô tả chi tiết thoáng đãng */}
                            <div className="flex-1 min-w-0 flex flex-col justify-center pr-2">
                              <h3 className="text-sm sm:text-base font-black text-stone-900 truncate group-hover:text-black leading-snug">
                                {localizedDish.name}
                              </h3>
                              <p className="text-xs sm:text-[13px] text-stone-600 line-clamp-2 mt-1 sm:mt-1.5 leading-relaxed">
                                {localizedDish.description}
                              </p>
                            </div>

                            {/* Cột giá tiền & Thao tác chọn món bên phải: Nút to dễ bấm trên màn hình cảm ứng */}
                            <div className="flex flex-col items-end justify-between self-stretch py-1 shrink-0 pl-3 sm:pl-4 border-l border-[#E8DCC6] min-w-[105px] sm:min-w-[120px]">
                              <span className="text-sm sm:text-base font-black text-stone-900 whitespace-nowrap">
                                {formatCurrency(item.price)} đ
                              </span>

                              {quantityInCart === 0 ? (
                                <button
                                  type="button"
                                  onClick={() => addToCart(item)}
                                  className="h-8 sm:h-8.5 px-3.5 sm:px-4 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white flex items-center justify-center font-bold text-xs sm:text-sm shadow-xs active:scale-95 transition-all cursor-pointer"
                                  title={isEn ? 'Add to order' : 'Thêm vào danh sách chọn'}
                                >
                                  {isEn ? '+ Add' : '+ Thêm'}
                                </button>
                              ) : (
                                <div className="flex items-center gap-1 bg-stone-100 rounded-full p-1 border border-[#E0D0B4]">
                                  <button
                                    type="button"
                                    onClick={() => removeFromCart(item.id)}
                                    className="w-7 h-7 sm:w-7.5 sm:h-7.5 rounded-full bg-white hover:bg-stone-200 text-stone-800 font-bold text-sm flex items-center justify-center shadow-xs cursor-pointer active:scale-95"
                                    title={isEn ? 'Remove one' : 'Bớt 1 món'}
                                  >
                                    -
                                  </button>
                                  <span className="text-xs sm:text-sm font-black text-stone-900 min-w-5 text-center px-0.5">
                                    {quantityInCart}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => addToCart(item)}
                                    className="w-7 h-7 sm:w-7.5 sm:h-7.5 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white font-bold text-sm flex items-center justify-center shadow-xs cursor-pointer active:scale-95"
                                    title={isEn ? 'Add one more' : 'Thêm 1 món'}
                                  >
                                    +
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </main>

        {/* HÀNG CUỐI: TỔNG CỘNG: ... Đ & NÚT XEM LẠI MENU */}
        <footer className="h-11 sm:h-12 shrink-0 bg-white border-t border-[#E0D0B4] px-4 sm:px-6 pr-[max(1rem,env(safe-area-inset-right,0px))] flex items-center justify-between shadow-lg z-10 touch-none pb-[env(safe-area-inset-bottom,0px)]">
          <div className="flex items-baseline gap-2">
            <span className="text-[10px] sm:text-xs font-bold text-stone-500 uppercase tracking-wider">
              {isEn ? 'Total:' : 'Tổng cộng:'}
            </span>
            <span className="text-lg sm:text-xl font-black text-stone-900 tracking-tight">
              {formatCurrency(totalPrice)} đ
            </span>
          </div>

          <div className="flex items-center gap-3">
            {/* Nút Xem lại menu có hiển thị số lượng món đã chọn */}
            <button
              type="button"
              onClick={() => { setOrderError(''); setIsReviewModalOpen(true); }}
              disabled={totalItemsCount === 0}
              className={`h-8 sm:h-9 px-3.5 sm:px-4 rounded-full font-bold text-[11px] sm:text-xs flex items-center gap-2 shadow-md transition-all cursor-pointer active:scale-95 ${
                totalItemsCount > 0
                  ? 'bg-[#9E8055] hover:bg-[#86693F] text-white shadow-stone-950/20'
                  : 'bg-stone-200 text-stone-500 cursor-not-allowed'
              }`}
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              <span>{isEn ? 'View Cart' : 'Xem lại menu'}</span>
              <span
                className={`px-1.5 py-0.2 rounded-full text-[9px] sm:text-[10px] font-black min-w-4 text-center ${
                  totalItemsCount > 0 ? 'bg-white text-stone-950' : 'bg-stone-300 text-stone-500'
                }`}
              >
                {totalItemsCount}
              </span>
            </button>
          </div>
        </footer>
      </div>

      {/* MODAL / DRAWER XEM LẠI MENU (CHI TIẾT MÓN ĐÃ CHỌN & XÁC NHẬN GỌI MÓN) */}
      {isReviewModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-end animate-fadeIn overscroll-none touch-none"
          onClick={() => setIsReviewModalOpen(false)}
        >
          <div
            className="w-full max-w-md h-full bg-[#FCFAF4] border-l border-[#E0D0B4] shadow-2xl flex flex-col justify-between animate-in slide-in-from-right duration-200 overscroll-contain touch-none"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header Modal */}
            <div className="h-14 shrink-0 px-5 border-b border-[#E0D0B4] bg-white flex items-center justify-between touch-none">
              <div className="flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-stone-800" />
                <h3 className="text-sm font-black text-stone-900 uppercase tracking-tight">
                  {isEn ? `Selected Items (${totalItemsCount})` : `Món Đã Chọn (${totalItemsCount})`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsReviewModalOpen(false)}
                className="w-8 h-8 rounded-full hover:bg-stone-100 flex items-center justify-center text-stone-500 hover:text-stone-800 transition-colors cursor-pointer"
                title={isEn ? 'Close' : 'Đóng'}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Danh sách các món trong giỏ (Chỉ lướt bên trong giỏ, không cuộn nền bên dưới) */}
            <div className="cart-drawer-scrollable flex-1 min-h-0 overflow-y-auto p-4 space-y-3 custom-scrollbar overscroll-contain touch-pan-y">
              {Object.values(cart).length === 0 ? (
                <div className="h-40 flex items-center justify-center text-xs text-stone-500">
                  {isEn ? 'No items selected yet.' : 'Chưa có món nào được chọn.'}
                </div>
              ) : (
                Object.values(cart).map(({ item, qty }) => {
                  const localizedCartDish = getLocalizedFoodItem(item, isEn);
                  return (
                    <div
                      key={item.id}
                      className="p-3 bg-white rounded-2xl border border-[#E0D0B4] flex items-center gap-3 shadow-xs"
                    >
                      {item.image_url && (
                        <img
                          src={item.image_url}
                          alt={localizedCartDish.name}
                          className="w-14 h-14 rounded-xl object-cover shrink-0 bg-stone-100"
                          onError={(event) => { event.currentTarget.hidden = true; }}
                        />
                      )}

                      <div className="flex-1 min-w-0">
                        <h4 className="text-xs font-bold text-stone-900 truncate">{localizedCartDish.name}</h4>
                        <p className="text-[10px] text-stone-500">{formatCurrency(item.price)} đ</p>
                        <p className="text-[11px] font-black text-stone-900 mt-0.5">
                          {formatCurrency(item.price * qty)} đ
                        </p>
                      </div>

                      {/* Bộ điều khiển số lượng */}
                      <div className="flex items-center gap-1.5 bg-stone-100 rounded-full p-1 border border-[#E0D0B4]">
                        <button
                          type="button"
                          onClick={() => removeFromCart(item.id)}
                          className="w-6 h-6 rounded-full bg-white hover:bg-stone-200 text-stone-800 font-bold text-xs flex items-center justify-center cursor-pointer shadow-xs"
                        >
                          -
                        </button>
                        <span className="text-xs font-black text-stone-900 min-w-4 text-center">
                          {qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => addToCart(item)}
                          className="w-6 h-6 rounded-full bg-stone-900 text-white font-bold text-xs flex items-center justify-center cursor-pointer shadow-xs"
                        >
                          +
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => deleteFromCart(item.id)}
                        className="text-stone-500 hover:text-red-600 p-1 transition-colors cursor-pointer"
                        title={isEn ? 'Remove item' : 'Xóa món'}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer Modal: Tổng cộng & Nút Đặt Món */}
            <div className="p-4 border-t border-[#E0D0B4] bg-white space-y-3 touch-none">
              {/* Phòng nhận món - Bấm vào để sửa */}
              <div className="flex items-center justify-between text-xs py-2 px-3 bg-stone-50 rounded-2xl border border-[#E0D0B4]">
                <span className="text-stone-500 font-semibold flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-stone-400" />
                  <span>{isEn ? 'Deliver to room:' : 'Giao đến phòng:'}</span>
                </span>
                <button
                  type="button"
                  onClick={handleOpenRoomModal}
                  className="font-black text-stone-900 hover:text-stone-700 flex items-center gap-1 cursor-pointer transition-colors px-2 py-0.5 rounded-lg hover:bg-stone-200/60"
                  title={isEn ? 'Click to change room number' : 'Bấm để thay đổi số phòng nhận món'}
                >
                  <span>{deliveryRoom ? (isEn ? `Room ${deliveryRoom}` : `Phòng ${deliveryRoom}`) : (isEn ? 'No room selected' : 'Chưa có phòng')}</span>
                  <Edit3 className="w-3 h-3 text-stone-500" />
                </button>
              </div>

              <div className="flex justify-between items-baseline text-xs">
                <span className="font-black text-stone-900 text-sm">{isEn ? 'Total:' : 'Tổng cộng:'}</span>
                <span className="font-black text-xl text-stone-900">
                  {formatCurrency(totalPrice)} đ
                </span>
              </div>

              {orderError && (
                <div className="p-2.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium">
                  {orderError}
                </div>
              )}

              <button
                type="button"
                onClick={handleConfirmOrder}
                disabled={totalItemsCount === 0 || isSubmitting}
                className="w-full py-3.5 rounded-full bg-[#9E8055] hover:bg-[#86693F] disabled:opacity-50 text-white font-black text-xs uppercase tracking-wider shadow-lg active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                {isSubmitting ? (
                  <span>{isEn ? 'Sending order...' : 'Đang gửi yêu cầu...'}</span>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-stone-300" />
                    <span>
                      {deliveryRoom || activeRoomNumber
                        ? (isEn ? `Place Order (Room ${deliveryRoom || activeRoomNumber})` : `Đặt Món (Phòng ${deliveryRoom || activeRoomNumber})`)
                        : (isEn ? `Confirm Order (${totalItemsCount})` : `Xác Nhận Đặt Món (${totalItemsCount})`)}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL XÁC THỰC MÃ PIN & CHỌN PHÒNG (TOUCH UI NUMPAD) */}
      <RoomPinModal
        isOpen={isPinModalOpen}
        language={language}
        speak={speak}
        onClose={(reason) => {
          if (reason === 'manual' && typeof onStopSpeaking === 'function') {
            onStopSpeaking();
          }
          setIsPinModalOpen(false);
          setIsPinModalSelectingRoom(false);
          if (totalItemsCount > 0) {
            setIsReviewModalOpen(true);
          }
        }}
        roomNumber={deliveryRoom || activeRoomNumber}
        isSelectingRoomInitial={isPinModalSelectingRoom}
        sessionId={sessionId}
        onRoomSelect={(room) => {
          setDeliveryRoom(room);
          onRoomChange(room);
        }}
        pendingAction="verify_only"
        skipTicketCreation={true}
        pendingItems={Object.values(cart).map((c) => `${c.qty}x ${c.item.name}`).join(', ')}
        initialTab="pin"
        onVerifiedSuccess={(res, verifiedRoom) => {
          const finalRoom = verifiedRoom || res?.room_number || deliveryRoom || activeRoomNumber;
          setDeliveryRoom(finalRoom);
          setIsLocalPinVerified(true);
          if (typeof onPinVerifiedSuccess === 'function') {
            onPinVerifiedSuccess(finalRoom);
          }
          onRoomChange(finalRoom);
          setIsPinModalOpen(false);
          setIsPinModalSelectingRoom(false);
          // ĐÃ XÁC THỰC MÃ PIN HỢP LỆ -> TIẾN HÀNH ĐẶT MÓN
          executePlaceOrder(finalRoom, res?.guest_name);
        }}
        onNotCheckedIn={(info) => {
          setIsPinModalOpen(false);
          setIsReviewModalOpen(false);
          onClose();
          onNotCheckedIn(info);
        }}
        onForgotPin={(info) => {
          setIsPinModalOpen(false);
          setIsReviewModalOpen(false);
          onClose();
          if (onNotCheckedIn) {
            onNotCheckedIn({
              destination_key: 'front_desk',
              message: isEn
                ? 'For your room security, the robot cannot provide or reset room PINs. Please visit the Front Desk in the main lobby for assistance.'
                : 'Dạ vì lý do an toàn và bảo mật thông tin phòng, Robot không thể cấp lại mã PIN phòng. Quý khách vui lòng đến quầy Lễ tân tại sảnh chính để được nhân viên hỗ trợ nhé ạ.',
              roomNumber: info?.roomNumber || deliveryRoom,
            });
          }
        }}
      />

      {/* POPUP THÔNG BÁO ĐẶT MÓN THÀNH CÔNG */}
      {orderSuccessData && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-fadeIn overscroll-none touch-none"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="bg-white border border-[#E0D0B4] rounded-3xl p-6 max-w-sm w-full shadow-2xl text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto border border-emerald-200">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              {orderSuccessData.isMerged ? (
                <>
                  <span className="inline-block px-3 py-0.5 rounded-full bg-[#F7F3EA] text-stone-700 border border-[#E0D0B4] text-[11px] font-bold mb-1.5">
                    {isEn ? 'Merged Into Open Order' : 'Đã Tự Động Gộp Vào Đơn Hiện Tại'}
                  </span>
                  <h3 className="text-base font-black text-stone-900">
                    {isEn ? 'Order Updated!' : 'Gộp Món Thành Công!'}
                  </h3>
                  <p className="text-xs text-stone-500 mt-1">
                    {isEn ? 'Order code:' : 'Mã đơn:'}{' '}
                    <span className="font-mono font-bold text-stone-800">{orderSuccessData.orderCode}</span>
                  </p>
                  <p className="text-xs text-stone-600 mt-2 leading-relaxed">
                    {isEn ? (
                      <>
                        Room <strong className="text-stone-900">{orderSuccessData.room}</strong> already has an active Kitchen order. Your newly added dishes have been combined into the same delivery trip.
                      </>
                    ) : (
                      <>
                        Phòng <strong className="text-stone-900">{orderSuccessData.room}</strong> đang có đơn món chờ Bếp nấu. Hệ thống đã tự động gộp các món mới đặt vào chung đơn này để Bếp chế biến và Robot giao cùng một chuyến duy nhất.
                      </>
                    )}
                  </p>
                </>
              ) : (
                <>
                  <h3 className="text-base font-black text-stone-900">
                    {isEn ? 'Order Sent Successfully!' : 'Đặt Món Thành Công!'}
                  </h3>
                  <p className="text-xs text-stone-500 mt-1">
                    {isEn ? 'Order code:' : 'Mã đơn:'}{' '}
                    <span className="font-mono font-bold text-stone-800">{orderSuccessData.orderCode}</span>
                  </p>
                  <p className="text-xs text-stone-600 mt-2 leading-relaxed">
                    {isEn ? (
                      <>
                        Your order has been sent directly to our Kitchen. Our culinary team will prepare and deliver your dishes to{' '}
                        <strong className="text-stone-900">{orderSuccessData.room ? `Room ${orderSuccessData.room}` : 'your room'}</strong> as soon as they are ready.
                      </>
                    ) : (
                      <>
                        Đơn hàng đã được chuyển trực tiếp đến Bếp chế biến. Nhân viên bếp sẽ liên hệ với quý khách qua SĐT hoặc máy nhánh nếu cần trao đổi thêm. Món ăn sẽ được giao đến{' '}
                        <strong className="text-stone-900">{orderSuccessData.room ? `phòng ${orderSuccessData.room}` : 'phòng của quý khách'}</strong> ngay sau khi hoàn tất.
                      </>
                    )}
                  </p>
                </>
              )}
            </div>

            <div className="p-3.5 bg-[#FCFAF4] rounded-2xl border border-[#E0D0B4] text-xs flex flex-col gap-1.5 text-left">
              <div className="flex justify-between font-bold items-center">
                <span className="text-stone-500">{isEn ? 'Room folio charge:' : 'Ghi vào hóa đơn phòng:'}</span>
                <span className="text-stone-900 text-sm">{formatCurrency(orderSuccessData.totalAmount)} đ</span>
              </div>
              <p className="text-[11px] text-stone-500 leading-normal font-normal">
                {isEn
                  ? 'Your invoice has been recorded at Reception for settlement at check-out (no immediate payment needed).'
                  : 'Hóa đơn đã được chuyển về quầy Lễ tân. Quý khách thanh toán khi làm thủ tục trả phòng (không thanh toán tại chỗ).'}
              </p>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setOrderSuccessData(null)}
                className="flex-1 py-2.5 rounded-full bg-stone-100 hover:bg-stone-200 text-stone-800 text-xs font-bold transition-all cursor-pointer"
              >
                {isEn ? 'Browse Menu' : 'Tiếp tục xem menu'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setOrderSuccessData(null);
                  onClose();
                }}
                className="flex-1 py-2.5 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white text-xs font-bold transition-all cursor-pointer"
              >
                {isEn ? 'Back to Robot' : 'Về Robot'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
