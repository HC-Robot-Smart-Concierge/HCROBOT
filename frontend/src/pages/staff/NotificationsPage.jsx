import {
  FilterBar,
  FilterClearButton,
  FilterMultiChoices,
  FilterSearch,
} from '../../components/common/FilterBar';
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
  Trash2,
  Utensils,
  PhoneCall,
} from 'lucide-react';
import { Pagination } from '../../components/common/Pagination';
import { StaffPageHeader } from '../../components/dashboard/RoomServiceFrame';
import { useNotifications } from '../../context/NotificationContext';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useSystemSettings } from '../../context/SystemSettingsContext';
import { formatSystemDateTime } from '../../utils/systemTimezone';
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

const headerButtonStyle = { backgroundColor: '#F2ECE1', color: '#252823', borderColor: '#D3BF9C' };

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
  const { timezone: systemTimezone } = useSystemSettings();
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

  const [viewFilters, setViewFilters] = useState([]);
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
  }, [viewFilters, searchQuery]);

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
    if (viewFilters.length > 0) {
      const wantUnread = viewFilters.includes('Unread');
      const catPicks = viewFilters.filter((v) => v !== 'Unread');
      if (wantUnread && !isUnreadItem(n)) return false;
      if (catPicks.length > 0) {
        const matchedCat =
          (catPicks.includes('Robot') && isRobotNotification(n)) ||
          (catPicks.includes('Alerts') && isAlertNotification(n));
        if (!matchedCat) return false;
      }
    }
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const haystack = `${n.title || ''} ${n.description || ''} ${n.department || ''} ${n.request_id || ''} ${n.id || ''}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  }), [notifications, viewFilters, searchQuery]);

  const paginated = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, currentPage]);

  const formatTime = (notif) => {
    if (notif.created_at) {
      const formatted = formatSystemDateTime(
        notif.created_at,
        {
          timeZone: systemTimezone,
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        },
        isEN ? 'en-GB' : 'vi-VN'
      );
      if (formatted) return formatted;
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
    <div className="staff-page-body flex-1 overflow-y-auto custom-scrollbar p-4 bg-[#FAF6EB] font-sans select-none" style={{ color: '#252823' }}>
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
            <div key={key} className="p-3.5 rounded-xl border" style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase truncate" style={{ color: '#4E4A42' }}>{label}</span>
                <Icon className="w-3.5 h-3.5 shrink-0" style={{ color: '#4E4A42' }} />
              </div>
              <div className="mt-1.5 text-2xl font-bold font-mono" style={{ color: '#252823' }}>{value}</div>
            </div>
          ))}
        </div>

        <FilterBar search={
          <FilterSearch
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onClear={() => setSearchQuery('')}
            clearLabel={isEN ? 'Clear search' : 'Xóa từ khóa'}
            placeholder={isEN ? 'Search notifications...' : 'Tìm kiếm thông báo...'}
          />
        }>
          <FilterMultiChoices
            label={isEN ? 'Notification filter' : 'Loại thông báo'}
            allLabel={isEN ? 'All' : 'Tất cả'}
            values={viewFilters}
            options={filterTabs
              .filter((f) => f.id !== 'All')
              .map(({ id, label }) => ({ value: id, label }))}
            onChange={setViewFilters}
          />
          {(searchQuery.trim() || viewFilters.length > 0) && (
            <FilterClearButton
              onClick={() => {
                setSearchQuery('');
                setViewFilters([]);
              }}
            >
              {isEN ? 'Clear filters' : 'Xóa bộ lọc'}
            </FilterClearButton>
          )}
        </FilterBar>

        {/* Notification list */}
        {filtered.length === 0 ? (
          <div className="bg-white rounded-2xl p-12 text-center border space-y-2" style={{ borderColor: '#D3BF9C' }}>
            <div
              className="w-11 h-11 rounded-xl border flex items-center justify-center mx-auto mb-2"
              style={{ backgroundColor: '#FAF6EB', borderColor: '#D3BF9C', color: '#4E4A42' }}
            >
              <Inbox className="w-5 h-5" />
            </div>
            <p className="font-bold text-sm" style={{ color: '#252823' }}>
              {isEN ? 'No notifications in this view.' : 'Không có thông báo nào trong mục này.'}
            </p>
            <p className="text-xs max-w-sm mx-auto" style={{ color: '#4E4A42' }}>
              {isEN
                ? 'New requests and department updates will appear here automatically in real time.'
                : 'Yêu cầu mới và cập nhật của bộ phận sẽ tự động hiển thị tại đây theo thời gian thực.'}
            </p>
          </div>
        ) : (
          <div className="rounded-xl border overflow-hidden bg-white" style={{ borderColor: '#D3BF9C' }}>
            <div className="divide-y divide-[#E2D3B9]">
              {paginated.map((notif) => {
                const Icon = pickMonochromeIcon(notif);
                const isUnread = isUnreadItem(notif);
                const isAlert = isAlertNotification(notif);
                return (
                  <div
                    key={notif.id}
                    onClick={() => onToggleRead(notif.id)}
                    className={`relative px-4 py-3.5 transition-colors cursor-pointer hover:bg-[#FAF6EB]/50 ${
                      isUnread ? 'bg-[#FCFAF4]' : 'bg-white opacity-85'
                    }`}
                  >
                    {isUnread && <span className="absolute left-0 inset-y-0 w-1" style={{ backgroundColor: '#252823' }} />}

                    <div className="flex items-start justify-between gap-4">
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <div
                          className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5"
                          style={{ backgroundColor: isUnread ? '#F2ECE1' : '#FAF6EB', borderColor: '#D3BF9C', color: '#252823' }}
                        >
                          <Icon className="w-4 h-4" />
                        </div>

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className="px-2 py-0.5 rounded text-[10px] font-semibold border"
                              style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C', color: '#252823' }}
                            >
                              {deptBadge(notif.department || userDept)}
                            </span>
                            {isAlert && (
                              <span
                                className="px-2 py-0.5 rounded text-[10px] font-semibold border"
                                style={{ backgroundColor: '#252823', borderColor: '#252823', color: '#FAF6EB' }}
                              >
                                {isEN ? 'Alert' : 'Cảnh báo'}
                              </span>
                            )}
                            <span
                              className="px-2 py-0.5 rounded text-[10px] font-medium border"
                              style={{
                                backgroundColor: isUnread ? '#FAF6EB' : '#FFFFFF',
                                borderColor: '#D3BF9C',
                                color: isUnread ? '#252823' : '#8A8173',
                              }}
                            >
                              {isUnread ? (isEN ? 'Unread' : 'Chưa đọc') : (isEN ? 'Read' : 'Đã đọc')}
                            </span>
                            <span className="text-[11px] font-mono ml-auto" style={{ color: '#4E4A42' }}>
                              {formatTime(notif)}
                            </span>
                          </div>

                          <h3
                            className={`text-xs sm:text-sm leading-snug ${isUnread ? 'font-bold' : 'font-semibold'}`}
                            style={{ color: '#252823' }}
                          >
                            {localizeRequestText(notif.title, language)}
                          </h3>

                          {notif.description && (
                            <p className="text-xs leading-relaxed" style={{ color: '#4E4A42' }}>
                              {localizeRequestText(notif.description, language)}
                            </p>
                          )}

                          {notif.request_id && (
                            <div className="pt-0.5 text-[10px] font-mono" style={{ color: '#4E4A42' }}>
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
                            backgroundColor: isUnread ? '#252823' : '#FFFFFF',
                            borderColor: isUnread ? '#252823' : '#E2D8C8',
                            color: isUnread ? '#FAF6EB' : '#252823',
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
                          className="px-2 py-1 rounded text-[11px] font-medium border cursor-pointer hover:bg-[#FAF6EB] hover:text-[#252823] transition-all"
                          style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#4E4A42' }}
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
