import React, { useState, useEffect, useMemo } from 'react';
import { RefreshButton } from '../../components/common/RefreshButton';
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
import { Pagination } from '../../components/common/Pagination';
import { StaffPageHeader } from '../../components/dashboard/RoomServiceFrame';
import { useNotifications } from '../../context/NotificationContext';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useStaffText, staffDepartmentLabel } from '../../context/StaffLanguage';
import { localizeRequestText } from '../../utils/localizeRequestText';

const isAlertNotification = (n) => {
  const raw = `${n?.type || ''} ${n?.request_type || ''} ${n?.title || ''}`.toLowerCase();
  return (
    raw.includes('alert') ||
    raw.includes('warning') ||
    raw.includes('urgent') ||
    raw.includes('liveassistance') ||
    raw.includes('bad_feedback') ||
    raw.includes('emotion') ||
    raw.includes('cảnh báo') ||
    raw.includes('khẩn')
  );
};

const isRobotNotification = (n) => {
  const raw = `${n?.type || ''} ${n?.request_type || ''} ${n?.department || ''} ${n?.title || ''}`.toLowerCase();
  return (
    raw.includes('robot') ||
    raw.includes('admin') ||
    raw.includes('rc-001') ||
    raw.includes('telemetry') ||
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

const headerButtonStyle = { backgroundColor: '#E9E5DC', color: '#262626', borderColor: '#BFBFBD' };

export const NotificationsPage = ({
  currentUser: propUser = null,
  notifications: propNotifications = null,
  onNotify: propNotify = null,
  onToggleRead: propToggleRead = null,
  onMarkAllRead: propMarkAllRead = null,
  onRefresh: propRefresh = null,
  onDelete: propDelete = null,
}) => {
  const st = useStaffText();
  const { language } = useLanguage();
  const isEN = language === 'EN';
  const { currentUser: authUser } = useAuth();
  const notifCtx = useNotifications();

  const currentUser = propUser || authUser;
  const notifications = propNotifications || notifCtx?.notifications || [];
  const onNotify = propNotify || notifCtx?.showNotification || (() => {});
  const onToggleRead = propToggleRead || notifCtx?.handleToggleRead || (() => {});
  const onMarkAllRead = propMarkAllRead || notifCtx?.handleMarkAllRead || (() => {});
  const onRefresh = propRefresh || notifCtx?.loadNotifications || (() => {});
  const onDelete = propDelete || notifCtx?.handleDelete || (() => {});

  const [viewFilter, setViewFilter] = useState('All'); // 'All' | 'Unread' | 'Robot' | 'Alerts'
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const pageSize = 10;

  const userDept = currentUser?.department || 'Staff';

  useEffect(() => {
    onRefresh();
  }, []);

  useEffect(() => {
    setCurrentPage(1);
  }, [viewFilter, searchQuery]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await onRefresh();
      onNotify(isEN ? 'Notifications refreshed.' : 'Đã làm mới danh sách thông báo.');
    } finally {
      setTimeout(() => setIsRefreshing(false), 350);
    }
  };

  const handleMarkAll = async () => {
    await onMarkAllRead();
    onNotify(isEN ? 'All notifications marked as read.' : 'Đã đánh dấu tất cả thông báo là đã đọc.');
  };

  const deptBadge = (dept) => {
    if (!dept || dept === 'All') return isEN ? 'System-wide' : 'Toàn hệ thống';
    return st(staffDepartmentLabel(dept));
  };

  const isUnreadItem = (n) => n.is_read === false || n.isRead === false;

  const metrics = useMemo(() => ({
    total: notifications.length,
    unread: notifications.filter(isUnreadItem).length,
    alerts: notifications.filter(isAlertNotification).length,
    robotEvents: notifications.filter(isRobotNotification).length,
  }), [notifications]);

  const filtered = useMemo(() => notifications.filter((n) => {
    if (viewFilter === 'Unread' && !isUnreadItem(n)) return false;
    if (viewFilter === 'Alerts' && !isAlertNotification(n)) return false;
    if (viewFilter === 'Robot' && !isRobotNotification(n)) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const haystack = `${n.title || ''} ${n.description || ''} ${n.department || ''} ${n.request_id || ''} ${n.id || ''}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  }), [notifications, viewFilter, searchQuery]);

  const paginated = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, currentPage]);

  const formatTime = (notif) => {
    if (notif.created_at) {
      const dt = new Date(notif.created_at);
      if (!Number.isNaN(dt.getTime())) {
        return dt.toLocaleString(isEN ? 'en-GB' : 'vi-VN', {
          day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
        });
      }
    }
    return notif.time || (isEN ? 'Just now' : 'Vừa xong');
  };

  const kpis = [
    { key: 'total', label: isEN ? 'TOTAL NOTIFICATIONS' : 'TỔNG THÔNG BÁO', value: metrics.total, Icon: Bell },
    { key: 'unread', label: isEN ? 'UNREAD' : 'CHƯA ĐỌC', value: metrics.unread, Icon: Inbox },
    { key: 'alerts', label: isEN ? 'ALERTS & ESCALATIONS' : 'CẢNH BÁO & KHẨN CẤP', value: metrics.alerts, Icon: AlertTriangle },
    { key: 'robot', label: isEN ? 'ROBOT & SYSTEM' : 'ROBOT & HỆ THỐNG', value: metrics.robotEvents, Icon: Bot },
  ];

  const filterTabs = [
    { id: 'All', label: isEN ? 'All' : 'Tất cả' },
    { id: 'Unread', label: isEN ? `Unread (${metrics.unread})` : `Chưa đọc (${metrics.unread})` },
    { id: 'Robot', label: isEN ? 'Robot & System' : 'Robot & Hệ thống' },
    { id: 'Alerts', label: isEN ? 'Alerts & Warnings' : 'Cảnh báo khẩn' },
  ];

  return (
    <div className="staff-page-body flex-1 overflow-y-auto custom-scrollbar p-4 bg-[#F2EFE9] font-sans select-none" style={{ color: '#262626' }}>
      <StaffPageHeader className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h1>{isEN ? 'Notifications & Alerts' : 'Thông Báo & Cảnh Báo'}</h1>
          <p>
            {isEN
              ? `Live coordination updates and alerts for ${deptBadge(userDept)}`
              : `Thông báo điều phối và cảnh báo thời gian thực cho bộ phận ${deptBadge(userDept)}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleMarkAll}
            disabled={metrics.unread === 0}
            className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
            style={headerButtonStyle}
          >
            <CheckCheck className="w-3.5 h-3.5" />
            <span>{isEN ? 'Mark all as read' : 'Đánh dấu tất cả đã đọc'}</span>
          </button>
          <RefreshButton onClick={handleRefresh} loading={isRefreshing} />
        </div>
      </StaffPageHeader>

      <div className="staff-page-container space-y-4">
        {/* 4 KPI blocks: monochrome, icon top-right, no bottom line */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          {kpis.map(({ key, label, value, Icon }) => (
            <div key={key} className="p-3.5 rounded-xl border" style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD' }}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase truncate" style={{ color: '#8C8C8C' }}>{label}</span>
                <Icon className="w-3.5 h-3.5 shrink-0" style={{ color: '#8C8C8C' }} />
              </div>
              <div className="mt-1.5 text-2xl font-bold font-mono" style={{ color: '#262626' }}>{value}</div>
            </div>
          ))}
        </div>

        {/* Filter & search toolbar */}
        <div
          className="p-2.5 rounded-xl border flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-2.5"
          style={{ backgroundColor: '#E9E5DC', borderColor: '#BFBFBD' }}
        >
          <div className="flex items-center gap-1 overflow-x-auto">
            {filterTabs.map((tab) => {
              const isSelected = viewFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setViewFilter(tab.id)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  style={{ backgroundColor: isSelected ? '#262626' : 'transparent', color: isSelected ? '#FFFFFF' : '#8C8C8C' }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          <div className="relative w-full lg:w-64">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#8C8C8C' }} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={isEN ? 'Search notifications...' : 'Tìm kiếm thông báo...'}
              className="w-full pl-8 pr-3 py-1.5 rounded-lg text-xs border focus:outline-none"
              style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD', color: '#262626' }}
            />
          </div>
        </div>

        {/* Notification list */}
        {filtered.length === 0 ? (
          <div className="bg-white rounded-2xl p-12 text-center border space-y-2" style={{ borderColor: '#BFBFBD' }}>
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
                ? 'New requests and department updates will appear here automatically in real time.'
                : 'Yêu cầu mới và cập nhật của bộ phận sẽ tự động hiển thị tại đây theo thời gian thực.'}
            </p>
          </div>
        ) : (
          <div className="rounded-xl border overflow-hidden bg-white" style={{ borderColor: '#BFBFBD' }}>
            <div className="divide-y divide-[#E9E5DC]">
              {paginated.map((notif) => {
                const Icon = pickMonochromeIcon(notif);
                const isUnread = isUnreadItem(notif);
                const isAlert = isAlertNotification(notif);
                return (
                  <div
                    key={notif.id}
                    onClick={() => onToggleRead(notif.id)}
                    className={`relative px-4 py-3.5 transition-colors cursor-pointer hover:bg-[#F2EFE9]/50 ${
                      isUnread ? 'bg-[#FAF9F6]' : 'bg-white opacity-85'
                    }`}
                  >
                    {isUnread && <span className="absolute left-0 inset-y-0 w-1" style={{ backgroundColor: '#262626' }} />}

                    <div className="flex items-start justify-between gap-4">
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <div
                          className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5"
                          style={{ backgroundColor: isUnread ? '#E9E5DC' : '#F2EFE9', borderColor: '#BFBFBD', color: '#262626' }}
                        >
                          <Icon className="w-4 h-4" />
                        </div>

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className="px-2 py-0.5 rounded text-[10px] font-semibold border"
                              style={{ backgroundColor: '#E9E5DC', borderColor: '#BFBFBD', color: '#262626' }}
                            >
                              {deptBadge(notif.department || userDept)}
                            </span>
                            {isAlert && (
                              <span
                                className="px-2 py-0.5 rounded text-[10px] font-semibold border"
                                style={{ backgroundColor: '#262626', borderColor: '#262626', color: '#F2EFE9' }}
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
                              {isUnread ? (isEN ? 'Unread' : 'Chưa đọc') : (isEN ? 'Read' : 'Đã đọc')}
                            </span>
                            <span className="text-[11px] font-mono ml-auto" style={{ color: '#8C8C8C' }}>
                              {formatTime(notif)}
                            </span>
                          </div>

                          <h3
                            className={`text-xs sm:text-sm leading-snug ${isUnread ? 'font-bold' : 'font-semibold'}`}
                            style={{ color: '#262626' }}
                          >
                            {localizeRequestText(notif.title, language)}
                          </h3>

                          {notif.description && (
                            <p className="text-xs leading-relaxed" style={{ color: '#8C8C8C' }}>
                              {localizeRequestText(notif.description, language)}
                            </p>
                          )}

                          {notif.request_id && (
                            <div className="pt-0.5 text-[10px] font-mono" style={{ color: '#8C8C8C' }}>
                              {isEN ? 'Linked Ticket:' : 'Mã liên kết:'} {notif.request_id}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 self-center" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => {
                            onToggleRead(notif.id);
                            onNotify(
                              isUnread
                                ? (isEN ? 'Marked as read.' : 'Đã đánh dấu đã đọc.')
                                : (isEN ? 'Marked as unread.' : 'Đã đánh dấu chưa đọc.')
                            );
                          }}
                          className="px-2.5 py-1 rounded text-[11px] font-medium border cursor-pointer transition-all whitespace-nowrap"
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
                            onDelete(notif.id);
                            onNotify(isEN ? 'Notification deleted.' : 'Đã xóa thông báo.');
                          }}
                          className="px-2 py-1 rounded text-[11px] font-medium border cursor-pointer hover:bg-[#F2EFE9] hover:text-[#262626] transition-all"
                          style={{ backgroundColor: '#FFFFFF', borderColor: '#BFBFBD', color: '#8C8C8C' }}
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
