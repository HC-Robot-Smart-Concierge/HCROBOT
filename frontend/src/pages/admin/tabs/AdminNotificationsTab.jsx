import { RefreshButton } from '../../../components/common/RefreshButton';
import { ToastNotification } from '../../../components/dashboard/ToastNotification';
import { useTemporaryNotification } from '../../../hooks/useTemporaryNotification';
import React, { useState, useEffect, useMemo } from 'react';
import {
  Bell,
  CheckCheck,
  AlertTriangle,
  Bot,
  Briefcase,
  Wrench,
  Inbox,
  Search,
  Trash2,
  Utensils,
  PhoneCall,
} from 'lucide-react';
import { Pagination } from '../../../components/common/Pagination';
import { useLanguage } from '../../../context/LanguageContext';

const isAlertNotification = (n) => {
  const rawType = `${n?.type || ''} ${n?.request_type || ''} ${n?.title || ''}`.toLowerCase();
  return (
    rawType.includes('alert') ||
    rawType.includes('warning') ||
    rawType.includes('urgent') ||
    rawType.includes('liveassistance') ||
    rawType.includes('bad_feedback') ||
    rawType.includes('emotion') ||
    rawType.includes('cảnh báo') ||
    rawType.includes('khẩn')
  );
};

const isRobotNotification = (n) => {
  const raw = `${n?.type || ''} ${n?.request_type || ''} ${n?.department || ''} ${n?.title || ''}`.toLowerCase();
  return (
    raw.includes('robot') ||
    raw.includes('admin') ||
    raw.includes('rc-001') ||
    raw.includes('telemetry') ||
    raw.includes('pin') ||
    raw.includes('battery')
  );
};

const pickMonochromeIcon = (notif) => {
  const raw = `${notif?.type || ''} ${notif?.request_type || ''} ${notif?.department || ''}`.toLowerCase();
  if (isAlertNotification(notif)) {
    if (raw.includes('liveassistance') || raw.includes('concierge')) return PhoneCall;
    return AlertTriangle;
  }
  if (raw.includes('robot') || raw.includes('admin')) return Bot;
  if (raw.includes('room_service') || raw.includes('kitchen') || raw.includes('f&b')) return Utensils;
  if (raw.includes('bell')) return Briefcase;
  if (raw.includes('maint')) return Wrench;
  return Bell;
};

const DEPARTMENT_OPTIONS = [
  { value: 'ALL', en: 'All Departments', vi: 'Tất cả bộ phận' },
  { value: 'Admin', en: 'Admin / System', vi: 'Quản trị / Hệ thống' },
  { value: 'Reception', en: 'Reception', vi: 'Lễ tân' },
  { value: 'Concierge', en: 'Concierge', vi: 'Trợ lý Concierge' },
  { value: 'Room Service', en: 'Room Service', vi: 'Phục vụ phòng' },
  { value: 'Kitchen', en: 'Kitchen', vi: 'Bếp & Ẩm thực' },
  { value: 'Bell Services', en: 'Bell Services', vi: 'Hành lý' },
  { value: 'Maintenance', en: 'Maintenance', vi: 'Kỹ thuật & Bảo trì' },
  { value: 'Taxi', en: 'Taxi & Transport', vi: 'Đặt xe & Taxi' },
];

export const AdminNotificationsTab = ({
  notifications = [],
  onRefresh = async () => {},
  onToggleRead = async () => {},
  onMarkAllRead = async () => {},
  onDeleteNotification = async () => {},
}) => {
  const { language } = useLanguage();
  const isEN = language === 'EN';

  const [viewFilter, setViewFilter] = useState('All'); // 'All' | 'Unread' | 'Alerts' | 'Robot'
  const [deptFilter, setDeptFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [toastMessage, showToast, dismissToast] = useTemporaryNotification(3000);
  const pageSize = 10;

  useEffect(() => {
    onRefresh();
  }, []);

  useEffect(() => {
    setCurrentPage(1);
  }, [viewFilter, deptFilter, searchQuery]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await onRefresh();
      showToast(isEN ? 'Notifications refreshed.' : 'Đã làm mới danh sách thông báo.');
    } finally {
      setTimeout(() => setIsRefreshing(false), 350);
    }
  };

  const handleMarkAll = async () => {
    await onMarkAllRead();
    showToast(isEN ? 'All notifications marked as read.' : 'Đã đánh dấu tất cả thông báo là đã đọc.');
  };

  const getLocalizedDeptBadge = (dept) => {
    if (!dept || dept === 'All') return isEN ? 'System-wide' : 'Toàn hệ thống';
    const found = DEPARTMENT_OPTIONS.find(
      (opt) => opt.value.toLowerCase() === String(dept).trim().toLowerCase()
    );
    if (found) return isEN ? found.en : found.vi;
    return dept;
  };

  const metrics = useMemo(() => {
    const total = notifications.length;
    const unread = notifications.filter((n) => !n.is_read && n.isRead !== true).length;
    const alerts = notifications.filter((n) => isAlertNotification(n)).length;
    const robotEvents = notifications.filter((n) => isRobotNotification(n)).length;
    return { total, unread, alerts, robotEvents };
  }, [notifications]);

  const filtered = useMemo(() => {
    return notifications.filter((n) => {
      const isUnread = !n.is_read && n.isRead !== true;
      if (viewFilter === 'Unread' && !isUnread) return false;
      if (viewFilter === 'Alerts' && !isAlertNotification(n)) return false;
      if (viewFilter === 'Robot' && !isRobotNotification(n)) return false;

      if (deptFilter !== 'ALL') {
        const itemDept = String(n.department || '').trim().toLowerCase();
        const target = deptFilter.toLowerCase();
        if (target === 'admin') {
          if (itemDept !== 'admin' && itemDept !== 'all') return false;
        } else if (!itemDept.includes(target) && !target.includes(itemDept)) {
          return false;
        }
      }

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const haystack = `${n.title || ''} ${n.description || ''} ${n.department || ''} ${n.request_id || ''} ${n.id || ''}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });
  }, [notifications, viewFilter, deptFilter, searchQuery]);

  const paginated = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, currentPage]);

  const formatTime = (iso) => {
    if (!iso) return isEN ? 'Just now' : 'Vừa xong';
    try {
      const dt = new Date(iso);
      return dt.toLocaleString(isEN ? 'en-GB' : 'vi-VN', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return String(iso);
    }
  };

  return (
    <div className="w-full min-h-full flex flex-col pb-6 font-sans select-none" style={{ color: '#262626' }}>
      <ToastNotification message={toastMessage} onClose={dismissToast} />

      {/* Top Header Bar */}
      <div
        className="h-16 px-5 border-b flex items-center justify-between gap-4 shrink-0 sticky top-0 z-20"
        style={{ borderColor: '#BFBFBD', backgroundColor: '#F2EFE9' }}
      >
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-bold tracking-tight leading-tight truncate" style={{ color: '#262626' }}>
            {isEN ? 'Notifications & Alerts' : 'Thông Báo & Cảnh Báo Hệ Thống'}
          </h2>
          <p className="text-[10px] sm:text-[11px] font-normal truncate mt-0.5" style={{ color: '#8C8C8C' }}>
            {isEN
              ? 'Live coordination updates, guest escalations, and robot system alerts across all hotel departments'
              : 'Theo dõi thời gian thực thông báo điều phối, cảnh báo khách hàng và trạng thái Robot trên toàn khách sạn'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleMarkAll}
            disabled={metrics.unread === 0}
            className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors flex items-center gap-1.5 hover:bg-[#E9E5DC]/80 disabled:opacity-50 disabled:cursor-not-allowed"
            style={{
              backgroundColor: '#E9E5DC',
              color: '#262626',
              borderColor: '#BFBFBD',
            }}
          >
            <CheckCheck className="w-3.5 h-3.5" />
            <span>{isEN ? 'Mark all as read' : 'Đánh dấu tất cả đã đọc'}</span>
          </button>

          <RefreshButton onClick={handleRefresh} loading={isRefreshing} />
        </div>
      </div>

      {/* Main Content */}
      <div className="p-5 space-y-4">
        {/* 4 KPI Blocks (Monochrome, top-right icons, no bottom line) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div
            className="p-3.5 rounded-xl border flex flex-col justify-between"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase" style={{ color: '#8C8C8C' }}>
                {isEN ? 'TOTAL NOTIFICATIONS' : 'TỔNG THÔNG BÁO'}
              </span>
              <Bell className="w-3.5 h-3.5" style={{ color: '#8C8C8C' }} />
            </div>
            <div className="flex items-baseline gap-1.5 mt-1.5">
              <span className="text-2xl font-bold font-mono" style={{ color: '#262626' }}>
                {metrics.total}
              </span>
            </div>
          </div>

          <div
            className="p-3.5 rounded-xl border flex flex-col justify-between"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase" style={{ color: '#8C8C8C' }}>
                {isEN ? 'UNREAD' : 'CHƯA ĐỌC'}
              </span>
              <Inbox className="w-3.5 h-3.5" style={{ color: '#8C8C8C' }} />
            </div>
            <div className="flex items-baseline gap-1.5 mt-1.5">
              <span className="text-2xl font-bold font-mono" style={{ color: '#262626' }}>
                {metrics.unread}
              </span>
            </div>
          </div>

          <div
            className="p-3.5 rounded-xl border flex flex-col justify-between"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase" style={{ color: '#8C8C8C' }}>
                {isEN ? 'ALERTS & ESCALATIONS' : 'CẢNH BÁO & KHẨN CẤP'}
              </span>
              <AlertTriangle className="w-3.5 h-3.5" style={{ color: '#8C8C8C' }} />
            </div>
            <div className="flex items-baseline gap-1.5 mt-1.5">
              <span className="text-2xl font-bold font-mono" style={{ color: '#262626' }}>
                {metrics.alerts}
              </span>
            </div>
          </div>

          <div
            className="p-3.5 rounded-xl border flex flex-col justify-between"
            style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD' }}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase" style={{ color: '#8C8C8C' }}>
                {isEN ? 'ROBOT & SYSTEM' : 'ROBOT & HỆ THỐNG'}
              </span>
              <Bot className="w-3.5 h-3.5" style={{ color: '#8C8C8C' }} />
            </div>
            <div className="flex items-baseline gap-1.5 mt-1.5">
              <span className="text-2xl font-bold font-mono" style={{ color: '#262626' }}>
                {metrics.robotEvents}
              </span>
            </div>
          </div>
        </div>

        {/* Filter & Search Toolbar (Synchronized with Staff NotificationsPage) */}
        <div
          className="p-2.5 rounded-xl border flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-2.5"
          style={{ backgroundColor: '#E9E5DC', borderColor: '#BFBFBD' }}
        >
          <div className="flex items-center gap-1 overflow-x-auto">
            {[
              { id: 'All', label: isEN ? 'All' : 'Tất cả' },
              { id: 'Unread', label: isEN ? `Unread (${metrics.unread})` : `Chưa đọc (${metrics.unread})` },
              { id: 'Robot', label: isEN ? 'Robot & System' : 'Robot & Hệ thống' },
              { id: 'Alerts', label: isEN ? 'Alerts & Warnings' : 'Cảnh báo khẩn' },
            ].map((tab) => {
              const isSelected = viewFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setViewFilter(tab.id)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  style={{
                    backgroundColor: isSelected ? '#262626' : 'transparent',
                    color: isSelected ? '#FFFFFF' : '#8C8C8C',
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium border focus:outline-none cursor-pointer"
              style={{
                backgroundColor: '#FFFFFF',
                borderColor: '#BFBFBD',
                color: '#262626',
              }}
            >
              {DEPARTMENT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {isEN ? opt.en : opt.vi}
                </option>
              ))}
            </select>

            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#8C8C8C' }} />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isEN ? 'Search notifications...' : 'Tìm kiếm thông báo...'}
                className="w-full pl-8 pr-3 py-1.5 rounded-lg text-xs font-normal border focus:outline-none"
                style={{
                  backgroundColor: '#FFFFFF',
                  borderColor: '#BFBFBD',
                  color: '#262626',
                }}
              />
            </div>
          </div>
        </div>

        {/* Notifications List */}
        {filtered.length === 0 ? (
          <div
            className="bg-white rounded-2xl p-12 text-center border space-y-2"
            style={{ borderColor: '#BFBFBD' }}
          >
            <div
              className="w-11 h-11 rounded-xl border flex items-center justify-center mx-auto mb-2"
              style={{ backgroundColor: '#F2EFE9', borderColor: '#BFBFBD', color: '#8C8C8C' }}
            >
              <Inbox className="w-5 h-5" />
            </div>
            <p className="font-bold text-sm" style={{ color: '#262626' }}>
              {isEN ? 'No notifications in this view.' : 'Không có thông báo nào trong mục này.'}
            </p>
            <p className="text-xs max-w-sm mx-auto" style={{ color: '#8C8C8C' }}>
              {isEN
                ? 'New service dispatches, guest escalations, and robot alerts will appear here automatically in real time.'
                : 'Các thông báo điều phối dịch vụ, cảnh báo khách hàng và trạng thái Robot sẽ tự động hiển thị tại đây theo thời gian thực.'}
            </p>
          </div>
        ) : (
          <div
            className="rounded-xl border overflow-hidden bg-white"
            style={{ borderColor: '#BFBFBD' }}
          >
            <div className="divide-y" style={{ borderColor: '#E9E5DC' }}>
              {paginated.map((notif) => {
                const Icon = pickMonochromeIcon(notif);
                const isUnread = !notif.is_read && notif.isRead !== true;
                const isAlert = isAlertNotification(notif);

                return (
                  <div
                    key={notif.id}
                    onClick={() => onToggleRead(notif.id)}
                    className={`relative px-4 py-3.5 transition-colors cursor-pointer hover:bg-[#F2EFE9]/50 ${
                      isUnread ? 'bg-[#FAF9F6]' : 'bg-white opacity-85'
                    }`}
                  >
                    {isUnread && (
                      <span
                        className="absolute left-0 inset-y-0 w-1"
                        style={{ backgroundColor: '#262626' }}
                      />
                    )}

                    <div className="flex items-start justify-between gap-4">
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <div
                          className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5"
                          style={{
                            backgroundColor: isUnread ? '#E9E5DC' : '#F2EFE9',
                            borderColor: '#BFBFBD',
                            color: '#262626',
                          }}
                        >
                          <Icon className="w-4 h-4" />
                        </div>

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className="px-2 py-0.5 rounded text-[10px] font-semibold border"
                              style={{
                                backgroundColor: '#E9E5DC',
                                borderColor: '#BFBFBD',
                                color: '#262626',
                              }}
                            >
                              {getLocalizedDeptBadge(notif.department)}
                            </span>

                            {isAlert && (
                              <span
                                className="px-2 py-0.5 rounded text-[10px] font-semibold border"
                                style={{
                                  backgroundColor: '#262626',
                                  borderColor: '#262626',
                                  color: '#F2EFE9',
                                }}
                              >
                                {isEN ? 'Alert' : 'Cảnh báo'}
                              </span>
                            )}

                            <span
                              className="px-2 py-0.5 rounded text-[10px] font-medium border"
                              style={{
                                backgroundColor: isUnread ? '#F2EFE9' : '#FFFFFF',
                                borderColor: '#BFBFBD',
                                color: isUnread ? '#262626' : '#8C8C8C',
                              }}
                            >
                              {isUnread
                                ? (isEN ? 'Unread' : 'Chưa đọc')
                                : (isEN ? 'Read' : 'Đã đọc')}
                            </span>

                            <span className="text-[11px] font-mono ml-auto" style={{ color: '#8C8C8C' }}>
                              {formatTime(notif.created_at)}
                            </span>
                          </div>

                          <h3
                            className={`text-xs sm:text-sm leading-snug ${
                              isUnread ? 'font-bold' : 'font-semibold'
                            }`}
                            style={{ color: '#262626' }}
                          >
                            {notif.title}
                          </h3>

                          {notif.description && (
                            <p className="text-xs leading-relaxed" style={{ color: '#8C8C8C' }}>
                              {notif.description}
                            </p>
                          )}

                          {notif.request_id && (
                            <div className="pt-0.5 text-[10px] font-mono" style={{ color: '#8C8C8C' }}>
                              {isEN ? 'Linked Ticket:' : 'Mã liên kết:'} {notif.request_id}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Actions */}
                      <div
                        className="flex items-center gap-1.5 shrink-0 self-center"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onToggleRead(notif.id);
                            showToast(
                              isUnread
                                ? (isEN ? 'Marked as read.' : 'Đã đánh dấu đã đọc.')
                                : (isEN ? 'Marked as unread.' : 'Đã đánh dấu chưa đọc.')
                            );
                          }}
                          className="px-2.5 py-1 rounded text-[11px] font-medium border cursor-pointer hover:bg-[#F2EFE9] transition-all whitespace-nowrap"
                          style={{
                            backgroundColor: isUnread ? '#262626' : '#FFFFFF',
                            borderColor: isUnread ? '#262626' : '#BFBFBD',
                            color: isUnread ? '#F2EFE9' : '#262626',
                          }}
                        >
                          {isUnread ? (isEN ? 'Mark read' : 'Đã đọc') : (isEN ? 'Unread' : 'Chưa đọc')}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            onDeleteNotification(notif.id);
                            showToast(isEN ? 'Notification deleted.' : 'Đã xóa thông báo.');
                          }}
                          className="px-2 py-1 rounded text-[11px] font-medium border cursor-pointer hover:bg-[#F2EFE9] hover:text-[#262626] transition-all"
                          style={{
                            backgroundColor: '#FFFFFF',
                            borderColor: '#BFBFBD',
                            color: '#8C8C8C',
                          }}
                          title={isEN ? 'Delete notification' : 'Xóa thông báo'}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <Pagination
              currentPage={currentPage}
              totalItems={filtered.length}
              pageSize={pageSize}
              onPageChange={setCurrentPage}
              itemName={isEN ? 'notifications' : 'thông báo'}
            />
          </div>
        )}
      </div>
    </div>
  );
};
