import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  ArrowLeft,
  X,
  CheckCircle2,
  Clock,
  BedDouble,
  Bath,
  Shirt,
  HeartHandshake,
  ConciergeBell,
  Check,
  Edit3,
} from 'lucide-react';
import { RoomPinModal } from './RoomPinModal';
import { createRoomServiceOrder } from '../../services/operationsApi';

import { useGuestCatalog, useCatalogCategories, catalogMessage, catalogChangedMessage } from '../../hooks/useGuestServiceOptions';

export const SERVICE_CATEGORIES = [
  { id: 'bath', name: 'Khăn & Tiện Ích', nameEn: 'Towels & Bath', icon: Bath },
  { id: 'spa', name: 'Massage Tại Phòng', nameEn: 'In-Room Massage', icon: HeartHandshake },
  { id: 'bedding', name: 'Gối & Chăn Ấm', nameEn: 'Pillows & Bedding', icon: BedDouble },
  { id: 'housekeeping', name: 'Dọn Phòng Nhanh', nameEn: 'Quick Housekeeping', icon: ConciergeBell },
  { id: 'laundry', name: 'Giặt Ủi', nameEn: 'Laundry & Ironing', icon: Shirt },
];

const getLocalizedRoomServiceItem = (item, isEn) => isEn ? {
  ...item, name: item.name_en || item.name, description: item.description_en || item.description,
  unit: item.unit_en || item.unit, badge: item.badge_en || (item.badge === 'Miễn phí' ? 'Complimentary' : item.badge),
} : item;

export const RobotRoomServiceScreen = ({
  language = 'Tiếng Việt',
  activeRoomNumber = '',
  authenticatedRoom = null,
  onClose,
  onRoomChange,
  onRequestSuccess,
  onNotCheckedIn,
  onPinVerifiedSuccess = () => {},
  onRoomSessionExpired = () => {},
  sessionId = null,
  speak = null,
  onStopSpeaking = null,
}) => {
  const isEn = language === 'English' || language === 'EN';
  const catalog = useGuestCatalog('room-service');
  const catalogItems = catalog.items;
  const categories = useCatalogCategories(catalogItems, SERVICE_CATEGORIES, ConciergeBell);
  const [activeCategory, setActiveCategory] = useState('');
  useEffect(() => {
    if (!categories.some(({ id }) => id === activeCategory)) setActiveCategory(categories[0]?.id || '');
  }, [categories, activeCategory]);
  const [cart, setCart] = useState({});
  const [requestNote, setRequestNote] = useState('');
  const [targetRoom, setTargetRoom] = useState(activeRoomNumber || '');

  useEffect(() => {
    if (activeRoomNumber && String(activeRoomNumber).trim()) {
      setTargetRoom(String(activeRoomNumber).trim());
    }
  }, [activeRoomNumber]);
  const [isLocalPinVerified, setIsLocalPinVerified] = useState(false);
  const isRoomAuth = Boolean(
    (authenticatedRoom && targetRoom && String(authenticatedRoom).trim() === String(targetRoom).trim()) ||
    (isLocalPinVerified && targetRoom)
  );
  const [isPinModalOpen, setIsPinModalOpen] = useState(false);
  const [isPinModalSelectingRoom, setIsPinModalSelectingRoom] = useState(false);
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [successData, setSuccessData] = useState(null);
  const [submitError, setSubmitError] = useState('');

  const mainScrollRef = useRef(null);
  const isManualScrollingRef = useRef(false);
  const scrollTimeoutRef = useRef(null);

  useEffect(() => {
    return () => {
      if (scrollTimeoutRef.current) {
        clearTimeout(scrollTimeoutRef.current);
      }
    };
  }, []);

  // Khi mở drawer xác nhận dịch vụ bên phải, khóa cuộn nền và chỉ cho cuộn danh sách bên trong drawer
  useEffect(() => {
    if (!isReviewModalOpen) return;

    const handleTouchMove = (e) => {
      const isInsideDrawerList = e.target?.closest?.('.room-service-drawer-scrollable');
      if (!isInsideDrawerList) {
        e.preventDefault();
      }
    };

    window.addEventListener('touchmove', handleTouchMove, { passive: false });
    return () => {
      window.removeEventListener('touchmove', handleTouchMove);
    };
  }, [isReviewModalOpen]);

  const servicesByCategory = useMemo(() => {
    return categories.map((cat) => ({
      category: cat,
      items: catalogItems.filter((item) => item.category === cat.id),
    }));
  }, [catalogItems, categories]);

  const handleCategoryClick = (catId) => {
    setActiveCategory(catId);
    isManualScrollingRef.current = true;

    const container = mainScrollRef.current;
    const targetEl = document.getElementById(`room-service-cat-section-${catId}`);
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

  const handleMainScroll = () => {
    if (isManualScrollingRef.current) return;
    const container = mainScrollRef.current;
    if (!container) return;

    const containerRect = container.getBoundingClientRect();
    const isAtBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - 30;

    if (isAtBottom) {
      const activeGroups = servicesByCategory.filter((g) => g.items.length > 0);
      const lastGroup = activeGroups[activeGroups.length - 1];
      if (lastGroup && lastGroup.category.id !== activeCategory) {
        setActiveCategory(lastGroup.category.id);
        const sidebarBtn = document.getElementById(`room-service-sidebar-cat-${lastGroup.category.id}`);
        if (sidebarBtn) {
          sidebarBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
      return;
    }

    let activeCatId = null;
    for (const group of servicesByCategory) {
      if (group.items.length === 0) continue;
      const el = document.getElementById(`room-service-cat-section-${group.category.id}`);
      if (el) {
        const rect = el.getBoundingClientRect();
        if (rect.top - containerRect.top <= 100) {
          activeCatId = group.category.id;
        }
      }
    }

    if (activeCatId && activeCatId !== activeCategory) {
      setActiveCategory(activeCatId);
      const sidebarBtn = document.getElementById(`room-service-sidebar-cat-${activeCatId}`);
      if (sidebarBtn) {
        sidebarBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  };

  const totalItemsCount = useMemo(() => {
    return Object.values(cart).reduce((sum, entry) => sum + entry.qty, 0);
  }, [cart]);

  const totalPrice = useMemo(() => {
    return Object.values(cart).reduce((sum, entry) => sum + entry.item.price * entry.qty, 0);
  }, [cart]);

  const handleAddToCart = (item) => {
    setCart((prev) => {
      const currentQty = prev[item.id]?.qty || 0;
      return {
        ...prev,
        [item.id]: { item, qty: currentQty + 1 },
      };
    });
  };

  const handleRemoveFromCart = (itemId) => {
    setCart((prev) => {
      const currentQty = prev[itemId]?.qty || 0;
      if (currentQty <= 1) {
        const next = { ...prev };
        delete next[itemId];
        return next;
      }
      return {
        ...prev,
        [itemId]: { ...prev[itemId], qty: currentQty - 1 },
      };
    });
  };

  const formatCurrency = (val) => {
    if (val === 0) return isEn ? 'Complimentary' : 'Miễn phí';
    return new Intl.NumberFormat('vi-VN').format(val) + ' đ';
  };

  const executeSubmitRequest = async (verifiedRoom, guestNameOverride) => {
    setIsSubmitting(true);
    setSubmitError('');
    const roomToUse = verifiedRoom || targetRoom;
    const itemsPayload = Object.values(cart).map((entry) => ({
      room_service_item_id: entry.item.id,
      name: entry.item.name,
      qty: entry.qty,
      price: entry.item.price,
      notes: entry.item.unit || '',
    }));

    const itemsSummary = Object.values(cart).map((c) => `${c.qty}x ${c.item.name}`).join(', ');

    try {
      const res = await createRoomServiceOrder({
        room_number: roomToUse,
        room_session_id: sessionId,
        guest_name: guestNameOverride || undefined,
        special_instructions: requestNote
          ? `[Dịch vụ phòng Room Service] ${requestNote}`
          : `[Dịch vụ phòng Room Service] Yêu cầu ${itemsSummary}`,
        items: itemsPayload,
        total_amount: totalPrice,
        note: requestNote || `Yêu cầu dịch vụ phòng: ${itemsSummary}`,
        is_service_request: true,
      });

      const isMerged = Boolean(res?.is_merged);
      const orderCode = res?.ticket_code || res?.order_number || res?.id || `RS-${Math.floor(1000 + Math.random() * 9000)}`;

      setSuccessData({
        orderCode,
        room: roomToUse,
        totalAmount: res?.total_amount || totalPrice,
        itemCount: totalItemsCount,
        itemsSummary,
        isMerged,
      });

      setCart({});
      setRequestNote('');
      setIsReviewModalOpen(false);
      setIsLocalPinVerified(true);
      if (typeof onPinVerifiedSuccess === 'function') {
        onPinVerifiedSuccess(roomToUse);
      }
      if (onRequestSuccess) {
        onRequestSuccess({
          ...res,
          orderCode,
          room_number: roomToUse,
          totalAmount: totalPrice,
          itemsSummary,
        });
      }
    } catch (err) {
      if (err?.code === 'catalog_changed') {
        setCart({});
        setIsReviewModalOpen(false);
        setSubmitError(catalogChangedMessage(isEn));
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
      setSubmitError(
        err?.message ||
          (isEn
            ? 'Could not submit your Room Service request right now. Please try again.'
            : 'Chưa thể gửi yêu cầu tới bộ phận Buồng phòng lúc này. Quý khách vui lòng thử lại ạ.')
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmSubmit = () => {
    if (totalItemsCount === 0 || isSubmitting) return;
    const roomToUse = targetRoom || activeRoomNumber;
    const isCurrentlyAuth = Boolean(
      roomToUse &&
      ((authenticatedRoom && String(authenticatedRoom).trim() === String(roomToUse).trim()) ||
       isLocalPinVerified)
    );
    if (isCurrentlyAuth && roomToUse && String(roomToUse).trim()) {
      setIsReviewModalOpen(false);
      executeSubmitRequest(roomToUse);
    } else {
      setIsReviewModalOpen(false);
      if (roomToUse && String(roomToUse).trim()) {
        setIsPinModalSelectingRoom(false);
      } else {
        setIsPinModalSelectingRoom(true);
      }
      setIsPinModalOpen(true);
    }
  };

  return (
    <div className="fixed inset-0 w-full h-[100dvh] max-h-[100dvh] bg-[#FAF6EB] text-[#252823] select-none flex overflow-hidden font-sans z-30 overscroll-none touch-none">
      {/* SIDEBAR DANH MỤC DỊCH VỤ */}
      <aside className="w-[calc(10rem+env(safe-area-inset-left,0px))] sm:w-[calc(11.5rem+env(safe-area-inset-left,0px))] shrink-0 bg-[#F7F3EA] border-r border-[#E0D0B4] flex flex-col h-full select-none overscroll-contain touch-none pl-[max(0.75rem,env(safe-area-inset-left,0px))]">
        <div className="h-11 sm:h-12 shrink-0 px-2 sm:px-3 border-b border-[#E0D0B4] flex items-center bg-white/40 touch-none">
          <span className="text-[10px] sm:text-[11px] font-black uppercase text-stone-700 tracking-wider truncate">
            {isEn ? 'Room Services' : 'Dịch Vụ Phòng'}
          </span>
        </div>

        <nav
          className={`flex-1 min-h-0 p-1.5 space-y-1 ${
            isReviewModalOpen ? 'overflow-hidden pointer-events-none' : 'overflow-y-auto'
          } overscroll-contain touch-pan-y no-scrollbar`}
        >
          {categories.map((cat) => {
            const Icon = cat.icon;
            const isActive = activeCategory === cat.id;
            return (
              <button
                key={cat.id}
                id={`room-service-sidebar-cat-${cat.id}`}
                type="button"
                onClick={() => handleCategoryClick(cat.id)}
                className={`w-full px-2 sm:px-2.5 py-1.5 sm:py-2 rounded-xl text-left text-[11px] font-bold flex items-center gap-2 transition-all cursor-pointer active:scale-95 ${
                  isActive
                    ? 'bg-[#9E8055] text-white shadow-sm'
                    : 'text-stone-700 hover:bg-white/70 hover:text-stone-900'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-white' : 'text-stone-500'}`} />
                <span className="block truncate">{isEn && cat.nameEn ? cat.nameEn : cat.name}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* KHU VỰC CHÍNH: HEADER + DANH SÁCH DỊCH VỤ NẰM NGANG THEO DANH MỤC + FOOTER */}
      <div className="flex-1 min-w-0 flex flex-col h-full bg-[#FAF6EB] overscroll-none touch-none">
        {/* Header trên */}
        <header className="h-11 sm:h-12 shrink-0 border-b border-[#E0D0B4] px-3 sm:px-4 pr-[max(0.75rem,env(safe-area-inset-right,0px))] flex items-center justify-between gap-2 bg-white/80 backdrop-blur-md touch-none">
          <div className="min-w-0 flex-1 flex items-center">
            <h1 className="text-xs sm:text-sm font-black text-stone-900 tracking-tight truncate">
              {isEn ? 'In-Room Amenities & Services' : 'Tiện Ích & Dịch Vụ Phục Vụ Tại Phòng'}
            </h1>
          </div>

          {/* Thanh điều khiển Header: Chọn phòng, Quay lại Robot */}
          <div className="flex items-center gap-2 shrink-0">
            {/* 1. Nút Chọn / Sửa Số Phòng */}
            <button
              type="button"
              onClick={() => {
                setIsPinModalSelectingRoom(true);
                setIsPinModalOpen(true);
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white hover:bg-stone-50 border border-[#E0D0B4] hover:border-stone-400 text-[11px] font-bold text-stone-800 shadow-sm transition-all cursor-pointer active:scale-95 group shrink-0 whitespace-nowrap"
              title={isEn ? 'Tap to select or change your room' : 'Bấm để chọn hoặc đổi số phòng'}
            >
              <span className={`w-2 h-2 rounded-full shrink-0 ${targetRoom ? 'bg-emerald-500' : 'bg-stone-400'}`} />
              <span>{targetRoom ? (isEn ? `Room ${targetRoom}` : `Phòng ${targetRoom}`) : (isEn ? 'Select Room' : 'Chọn số phòng')}</span>
              <Edit3 className="w-3 h-3 text-stone-500 group-hover:text-stone-700 transition-colors ml-0.5 shrink-0" />
            </button>

            {/* 2. Nút Quay lại màn hình Robot (giống màn hình chọn món ăn) */}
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

        {/* Danh sách dịch vụ nằm ngang gom nhóm theo danh mục */}
        <main
          ref={mainScrollRef}
          onScroll={handleMainScroll}
          className={`flex-1 min-h-0 p-3 sm:p-4 pr-[max(0.75rem,env(safe-area-inset-right,0px))] ${
            isReviewModalOpen ? 'overflow-hidden pointer-events-none' : 'overflow-y-auto'
          } overscroll-contain touch-pan-y custom-scrollbar`}
        >
          {submitError && !isReviewModalOpen && <p role="alert" className="mb-3 text-red-700">{submitError}</p>}
          <div className="space-y-6 pb-4">
            {!catalogItems.length && <p role="status">{catalogMessage(catalog, isEn)}</p>}
            {servicesByCategory.map((group) => {
              if (group.items.length === 0) return null;

              return (
                <section
                  key={group.category.id}
                  id={`room-service-cat-section-${group.category.id}`}
                  className="scroll-mt-2"
                >
                  {/* Note phân cách danh mục */}
                  <div className="flex items-center gap-2 mb-2.5 pt-1">
                    <span className="text-stone-900 text-sm font-black leading-none select-none">•</span>
                    <h2 className="text-xs sm:text-sm font-black text-stone-900 uppercase tracking-wider">
                      {isEn && group.category.nameEn ? group.category.nameEn : group.category.name}
                    </h2>
                  </div>

                  {/* Danh sách 1 cột thẻ ngang (giống chọn món ăn) */}
                  <div className="flex flex-col gap-3 sm:gap-3.5">
                    {group.items.map((item) => {
                      const inCartQty = cart[item.id]?.qty || 0;
                      const localizedItem = getLocalizedRoomServiceItem(item, isEn);

                      return (
                        <div
                          key={item.id}
                          className="bg-white rounded-2xl sm:rounded-3xl border border-[#E0D0B4] p-3 sm:p-3.5 shadow-xs hover:shadow-md transition-all flex items-center gap-3.5 sm:gap-4 group hover:border-stone-400 min-h-[116px] sm:min-h-[124px]"
                        >
                          {/* Ảnh dịch vụ bên trái */}
                          <div className="relative w-24 h-24 sm:w-28 sm:h-28 shrink-0 rounded-2xl overflow-hidden bg-stone-100 shadow-xs">
                            <ConciergeBell className="absolute inset-0 m-auto w-8 h-8 text-stone-400" />
                            {item.image_url && (
                              <img
                                src={item.image_url}
                                alt={localizedItem.name}
                                loading="lazy"
                                className="relative w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                onError={(event) => { event.currentTarget.hidden = true; }}
                              />
                            )}
                            {localizedItem.badge && (
                              <span className="absolute bottom-1.5 left-1.5 px-2 py-0.5 bg-black/70 backdrop-blur-xs text-white text-[9px] font-bold rounded-md">
                                {localizedItem.badge}
                              </span>
                            )}
                          </div>

                          {/* Thông tin dịch vụ ở giữa */}
                          <div className="flex-1 min-w-0 flex flex-col justify-center pr-2">
                            <h3 className="text-sm sm:text-base font-black text-stone-900 truncate group-hover:text-black leading-snug">
                              {localizedItem.name}
                            </h3>
                            <p className="text-xs sm:text-[13px] text-stone-600 line-clamp-2 mt-1 leading-relaxed">
                              {localizedItem.description}
                            </p>
                            <div className="mt-1.5 flex items-center gap-3 text-[10px] sm:text-[11px] text-stone-500 font-medium">
                              <span className="truncate">{isEn ? 'Unit:' : 'Quy cách:'} {localizedItem.unit}</span>
                              {item.prep_time ? (
                                <span className="flex items-center gap-1 shrink-0 text-stone-500">
                                  <Clock className="w-3 h-3 shrink-0" />
                                  <span>~{item.prep_time}{isEn ? ' min' : 'p'}</span>
                                </span>
                              ) : null}
                            </div>
                          </div>

                          {/* Cột giá tiền & Thao tác bên phải */}
                          <div className="flex flex-col items-end justify-between self-stretch py-1 shrink-0 pl-3 sm:pl-4 border-l border-[#E8DCC6] min-w-[105px] sm:min-w-[120px]">
                            <span
                              className={`text-sm sm:text-base font-black whitespace-nowrap ${
                                item.price === 0 ? 'text-emerald-700' : 'text-stone-900'
                              }`}
                            >
                              {formatCurrency(item.price)}
                            </span>

                            {inCartQty === 0 ? (
                              <button
                                type="button"
                                onClick={() => handleAddToCart(item)}
                                className="h-8 sm:h-8.5 px-3.5 sm:px-4 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white flex items-center justify-center font-bold text-xs sm:text-sm shadow-xs active:scale-95 transition-all cursor-pointer whitespace-nowrap"
                                title={isEn ? 'Add to request list' : 'Thêm vào danh sách yêu cầu'}
                              >
                                {isEn ? '+ Request' : '+ Yêu cầu'}
                              </button>
                            ) : (
                              <div className="flex items-center gap-1 bg-stone-100 rounded-full p-1 border border-[#E0D0B4]">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveFromCart(item.id)}
                                  className="w-7 h-7 sm:w-7.5 sm:h-7.5 rounded-full bg-white hover:bg-stone-200 text-stone-800 font-bold text-sm flex items-center justify-center shadow-xs cursor-pointer active:scale-95"
                                  title={isEn ? 'Decrease quantity' : 'Bớt 1 dịch vụ'}
                                >
                                  -
                                </button>
                                <span className="text-xs sm:text-sm font-black text-stone-900 min-w-5 text-center px-0.5">
                                  {inCartQty}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleAddToCart(item)}
                                  className="w-7 h-7 sm:w-7.5 sm:h-7.5 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white font-bold text-sm flex items-center justify-center shadow-xs cursor-pointer active:scale-95"
                                  title={isEn ? 'Increase quantity' : 'Thêm 1 dịch vụ'}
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
        </main>

        {/* HÀNG CUỐI: TỔNG CỘNG & NÚT XEM LẠI YÊU CẦU */}
        <footer className="h-11 sm:h-12 shrink-0 bg-white border-t border-[#E0D0B4] px-4 sm:px-6 pr-[max(1rem,env(safe-area-inset-right,0px))] flex items-center justify-between gap-2 shadow-lg z-10 touch-none pb-[env(safe-area-inset-bottom,0px)]">
          <div className="flex items-baseline gap-2 min-w-0">
            <span className="text-[10px] sm:text-xs font-bold text-stone-500 uppercase tracking-wider shrink-0">
              {isEn ? 'Total:' : 'Tổng cộng:'}
            </span>
            <span className="text-base sm:text-xl font-black text-stone-900 tracking-tight truncate">
              {totalItemsCount === 0 ? '0 đ' : formatCurrency(totalPrice)}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => { setSubmitError(''); setIsReviewModalOpen(true); }}
              disabled={totalItemsCount === 0}
              className={`h-8 sm:h-9 px-3.5 sm:px-4 rounded-full font-bold text-[11px] sm:text-xs flex items-center gap-2 shadow-md transition-all cursor-pointer active:scale-95 whitespace-nowrap ${
                totalItemsCount > 0
                  ? 'bg-[#9E8055] hover:bg-[#86693F] text-white shadow-stone-950/20'
                  : 'bg-stone-200 text-stone-500 cursor-not-allowed'
              }`}
            >
              <ConciergeBell className="w-3.5 h-3.5 shrink-0" />
              <span>{isEn ? 'Review Request' : 'Xem lại yêu cầu'}</span>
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

      {/* DRAWER BÊN PHẢI: XEM LẠI & XÁC NHẬN DỊCH VỤ PHÒNG TRƯỚC KHI NHẬP PIN */}
      {isReviewModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-stretch justify-end animate-fadeIn overscroll-none touch-none"
          onClick={() => setIsReviewModalOpen(false)}
        >
          <div
            className="w-full max-w-[380px] sm:max-w-md h-full max-h-[100dvh] bg-[#FCFAF4] border-l border-[#E0D0B4] text-[#252823] shadow-2xl flex flex-col justify-between animate-in slide-in-from-right duration-200 overscroll-contain touch-none"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header Drawer */}
            <div className="h-12 sm:h-14 shrink-0 px-4 sm:px-5 pr-[max(1rem,env(safe-area-inset-right,0px))] border-b border-[#E0D0B4] bg-white flex items-center justify-between gap-2 touch-none">
              <div className="flex items-center gap-2 min-w-0">
                <ConciergeBell className="w-4 h-4 text-stone-700 shrink-0" />
                <h3 className="text-sm sm:text-base font-extrabold text-stone-900 truncate">
                  {isEn ? 'Confirm Room Services' : 'Xác Nhận Dịch Vụ Phòng'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsReviewModalOpen(false)}
                className="w-8 h-8 rounded-full bg-stone-100 hover:bg-stone-200 text-stone-500 hover:text-stone-800 transition-colors flex items-center justify-center cursor-pointer shrink-0"
                title={isEn ? 'Close' : 'Đóng'}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Danh sách dịch vụ bên trong drawer (chỉ cuộn vùng này) */}
            <div className="room-service-drawer-scrollable flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 pr-[max(0.75rem,env(safe-area-inset-right,0px))] space-y-2.5 custom-scrollbar overscroll-contain touch-pan-y">
              {/* Vị trí phục vụ - Chọn số phòng nhận dịch vụ */}
              <div className="flex justify-between items-center gap-2 text-xs p-2.5 sm:p-3 bg-white rounded-2xl border border-[#E0D0B4] shadow-2xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${targetRoom ? 'bg-emerald-500' : 'bg-stone-400'}`} />
                  <span className="text-stone-600 font-medium truncate">{isEn ? 'Deliver to room:' : 'Phục vụ tới phòng:'}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIsReviewModalOpen(false);
                    setIsPinModalSelectingRoom(true);
                    setIsPinModalOpen(true);
                  }}
                  className="font-bold text-stone-900 hover:text-stone-700 flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-xl bg-stone-50 hover:bg-stone-100 border border-[#E0D0B4] shadow-2xs cursor-pointer transition-colors active:scale-95 shrink-0 whitespace-nowrap"
                  title={isEn ? 'Tap to select or change room' : 'Bấm để chọn hoặc đổi số phòng'}
                >
                  <span>{targetRoom ? (isEn ? `Room ${targetRoom}` : `Phòng ${targetRoom}`) : (isEn ? 'Not selected' : 'Chưa chọn phòng')}</span>
                  <Edit3 className="w-3.5 h-3.5 text-stone-500 shrink-0" />
                </button>
              </div>

              {Object.values(cart).length === 0 ? (
                <div className="h-32 flex items-center justify-center text-xs text-stone-500 bg-white rounded-2xl border border-[#E0D0B4]">
                  {isEn ? 'No services selected yet.' : 'Chưa có dịch vụ nào được chọn.'}
                </div>
              ) : (
                <div className="space-y-2">
                  {Object.values(cart).map(({ item, qty }) => {
                    const localizedCartItem = getLocalizedRoomServiceItem(item, isEn);
                    return (
                      <div
                        key={item.id}
                        className="p-3 rounded-2xl bg-white border border-[#E0D0B4] flex items-center justify-between gap-2.5 text-xs shadow-2xs"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-bold text-stone-900 truncate">{localizedCartItem.name}</p>
                          <p className="text-[10px] text-stone-500 truncate">{localizedCartItem.unit}</p>
                          <p className={`text-[11px] font-bold mt-0.5 ${item.price > 0 ? 'text-stone-900' : 'text-emerald-700'}`}>
                            {item.price > 0 ? formatCurrency(item.price * qty) : (isEn ? 'Complimentary' : 'Miễn phí')}
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5 bg-stone-100 rounded-full p-1 border border-[#E0D0B4] shrink-0">
                          <button
                            type="button"
                            onClick={() => handleRemoveFromCart(item.id)}
                            className="w-6 h-6 rounded-full bg-white hover:bg-stone-200 text-stone-800 font-bold text-xs flex items-center justify-center cursor-pointer shadow-xs"
                            title={isEn ? 'Decrease quantity' : 'Giảm số lượng'}
                          >
                            -
                          </button>
                          <span className="text-xs font-black text-stone-900 min-w-4 text-center">
                            {qty}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleAddToCart(item)}
                            className="w-6 h-6 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white font-bold text-xs flex items-center justify-center cursor-pointer shadow-xs"
                            title={isEn ? 'Increase quantity' : 'Tăng số lượng'}
                          >
                            +
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Footer Drawer: Thông báo thanh toán & Nút Xác Nhận */}
            <div className="shrink-0 p-3 sm:p-4 pr-[max(0.75rem,env(safe-area-inset-right,0px))] pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] border-t border-[#E0D0B4] bg-white space-y-2.5 touch-none">
              <div className="p-2.5 sm:p-3 rounded-2xl bg-[#F7F3EA]/60 border border-[#E0D0B4] text-[11px] text-stone-700 space-y-0.5">
                <div className="flex justify-between font-extrabold text-xs text-stone-900 gap-2">
                  <span>{isEn ? 'Estimated charge:' : 'Tổng chi phí phát sinh:'}</span>
                  <span className="shrink-0">{formatCurrency(totalPrice)}</span>
                </div>
                <p className="text-[10px] text-stone-500 leading-snug">
                  {isEn
                    ? 'Any applicable charges will be posted to your room folio for settlement at check-out.'
                    : 'Chi phí (nếu có) được ghi nhận vào hóa đơn phòng khi trả phòng tại Lễ tân.'}
                </p>
              </div>

              {submitError && (
                <div className="p-2.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium">
                  {submitError}
                </div>
              )}

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setIsReviewModalOpen(false)}
                  className="px-3.5 sm:px-4 py-2.5 rounded-2xl bg-stone-100 hover:bg-stone-200 text-stone-700 text-xs font-bold transition-all cursor-pointer shrink-0 whitespace-nowrap"
                >
                  {isEn ? 'Add more' : 'Chọn thêm'}
                </button>
                <button
                  type="button"
                  disabled={totalItemsCount === 0 || isSubmitting}
                  onClick={handleConfirmSubmit}
                  className="flex-1 py-2.5 px-3 rounded-2xl bg-[#9E8055] hover:bg-[#86693F] disabled:opacity-50 text-white text-xs font-bold shadow-md transition-all active:scale-95 cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  {isSubmitting ? (
                    <span>{isEn ? 'Sending...' : 'Đang gửi...'}</span>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-stone-300 shrink-0" />
                      <span>
                        {targetRoom || activeRoomNumber
                          ? (isEn
                              ? `Send Request (Room ${targetRoom || activeRoomNumber})`
                              : `Gửi Yêu Cầu (Phòng ${targetRoom || activeRoomNumber})`)
                          : (isEn ? 'Continue' : 'Tiếp Tục')}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL XÁC THỰC MÃ PIN PHÒNG */}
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
        roomNumber={targetRoom || activeRoomNumber}
        isSelectingRoomInitial={isPinModalSelectingRoom}
        sessionId={sessionId}
        onRoomSelect={(room) => {
          setTargetRoom(room);
          if (onRoomChange) onRoomChange(room);
        }}
        pendingAction="verify_only"
        skipTicketCreation={true}
        pendingItems={Object.values(cart).map((c) => `${c.qty}x ${c.item.name}`).join(', ')}
        initialTab="pin"
        onVerifiedSuccess={(res, verifiedRoom) => {
          const finalRoom = verifiedRoom || res?.room_number || targetRoom || activeRoomNumber;
          setTargetRoom(finalRoom);
          setIsLocalPinVerified(true);
          if (typeof onPinVerifiedSuccess === 'function') {
            onPinVerifiedSuccess(finalRoom);
          }
          if (onRoomChange) onRoomChange(finalRoom);
          setIsPinModalOpen(false);
          setIsPinModalSelectingRoom(false);
          if (totalItemsCount > 0) {
            // Xác thực PIN thành công -> Tiến hành tạo đơn Room Service
            executeSubmitRequest(finalRoom, res?.guest_name);
          }
        }}
        onNotCheckedIn={(info) => {
          setIsPinModalOpen(false);
          setIsReviewModalOpen(false);
          onClose();
          if (onNotCheckedIn) onNotCheckedIn(info);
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
              roomNumber: info?.roomNumber || targetRoom,
            });
          }
        }}
      />

      {/* POPUP THÔNG BÁO YÊU CẦU DỊCH VỤ THÀNH CÔNG (KIOSK LIGHT THEME) */}
      {successData && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="bg-white border border-[#E0D0B4] text-stone-900 rounded-3xl p-5 sm:p-6 max-w-sm w-full max-h-[calc(100dvh-1.5rem)] overflow-y-auto overscroll-contain touch-pan-y shadow-2xl text-center space-y-4 custom-scrollbar">
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-6 h-6" />
            </div>

            <div>
              {successData.isMerged ? (
                <>
                  <span className="inline-block px-3 py-0.5 rounded-full bg-[#F7F3EA] text-stone-700 border border-[#E0D0B4] text-[11px] font-bold mb-1.5">
                    {isEn ? 'Merged Into Open Request' : 'Đã Tự Động Gộp Vào Yêu Cầu Hiện Tại'}
                  </span>
                  <h3 className="text-base font-extrabold text-stone-900">
                    {isEn ? 'Request Updated!' : 'Gộp Yêu Cầu Thành Công!'}
                  </h3>
                  <p className="text-xs text-stone-500 mt-1">
                    {isEn ? 'Ticket code:' : 'Mã yêu cầu:'}{' '}
                    <span className="font-mono font-bold text-stone-900">{successData.orderCode}</span>
                  </p>
                  <p className="text-xs text-stone-600 mt-2 leading-relaxed">
                    {isEn ? (
                      <>
                        Room <strong className="text-stone-900">{successData.room}</strong> already has an active request. Your items have been combined into the same delivery trip.
                      </>
                    ) : (
                      <>
                        Phòng <strong className="text-stone-900">{successData.room}</strong> đang có yêu cầu chờ xử lý. Hệ thống đã tự động gộp các dịch vụ này vào chung đơn để phục vụ cùng một chuyến duy nhất.
                      </>
                    )}
                  </p>
                </>
              ) : (
                <>
                  <h3 className="text-base font-extrabold text-stone-900">
                    {isEn ? 'Service Request Sent!' : 'Yêu Cầu Dịch Vụ Thành Công!'}
                  </h3>
                  <p className="text-xs text-stone-500 mt-1">
                    {isEn ? 'Ticket code:' : 'Mã yêu cầu:'}{' '}
                    <span className="font-mono font-bold text-stone-900">{successData.orderCode}</span>
                  </p>
                  <p className="text-xs text-stone-600 mt-2 leading-relaxed">
                    {isEn ? (
                      <>
                        Your request has been dispatched to <strong className="text-stone-900">Room Service</strong> and will be delivered to <strong className="text-stone-900">Room {successData.room}</strong> shortly.
                      </>
                    ) : (
                      <>
                        Yêu cầu đã được chuyển tới bộ phận <strong className="text-stone-900">Buồng phòng</strong> để phục vụ đến{' '}
                        <strong className="text-stone-900">phòng {successData.room}</strong> trong ít phút tới.
                      </>
                    )}
                  </p>
                </>
              )}
            </div>

            <div className="p-3.5 bg-[#FCFAF4] rounded-2xl border border-[#E0D0B4] text-xs flex flex-col gap-1 text-left">
              <div className="flex justify-between font-bold">
                <span className="text-stone-500">{isEn ? 'Room folio charge:' : 'Ghi vào hóa đơn phòng:'}</span>
                <span className="text-stone-900">{formatCurrency(successData.totalAmount)}</span>
              </div>
              <p className="text-[11px] text-stone-500 font-normal leading-snug">
                {isEn
                  ? 'Charges are recorded at Reception for settlement upon check-out (no immediate payment needed).'
                  : 'Hóa đơn đã được gửi về quầy Lễ tân để thanh toán khi trả phòng (không thanh toán tại chỗ).'}
              </p>
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSuccessData(null)}
                className="flex-1 py-2.5 rounded-full bg-stone-100 hover:bg-stone-200 text-stone-800 text-xs font-bold transition-all cursor-pointer"
              >
                {isEn ? 'Browse Services' : 'Tiếp tục xem dịch vụ'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSuccessData(null);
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
