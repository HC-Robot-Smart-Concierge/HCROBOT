import React, { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { AlertTriangle, LogOut, Menu, ChevronRight, X, XCircle } from 'lucide-react';
import {
  installGlobalAdminErrorListeners,
  subscribeAdminErrorLogs,
} from '../../services/adminErrorLogger';
import { useAdminBackendErrorBridge } from '../../services/useAdminBackendErrorBridge';
import { useLanguage } from '../../context/LanguageContext';
import {
  fetchNotifications,
  toggleNotificationRead,
  markAllNotificationsRead,
  deleteNotification,
} from '../../services/operationsApi';

// Lazy-loaded Admin tabs so initial AdminPortal load only downloads the active view
const AdminDashboardTab = lazy(() => import('./tabs/AdminDashboardTab').then((m) => ({ default: m.AdminDashboardTab })));
const AdminOperationsTab = lazy(() => import('./tabs/AdminOperationsTab').then((m) => ({ default: m.AdminOperationsTab })));
const AdminRobotControlTab = lazy(() => import('./tabs/AdminRobotControlTab').then((m) => ({ default: m.AdminRobotControlTab })));
const AdminRobotManagementTab = lazy(() => import('./tabs/AdminRobotManagementTab').then((m) => ({ default: m.AdminRobotManagementTab })));
const AdminPhysicalMapTab = lazy(() => import('./tabs/AdminPhysicalMapTab').then((m) => ({ default: m.AdminPhysicalMapTab })));
const AdminPiSyncTab = lazy(() => import('./tabs/AdminPiSyncTab'));
const AdminWorkflowTab = lazy(() => import('./tabs/AdminWorkflowTab').then((m) => ({ default: m.AdminWorkflowTab })));
const AdminKnowledgePage = lazy(() => import('./tabs/AdminKnowledgePage').then((m) => ({ default: m.AdminKnowledgePage })));
const AdminDepartmentTab = lazy(() => import('./tabs/AdminDepartmentTab').then((m) => ({ default: m.AdminDepartmentTab })));
const AdminStaffTab = lazy(() => import('./tabs/AdminStaffTab').then((m) => ({ default: m.AdminStaffTab })));
const AdminSettingsTab = lazy(() => import('./tabs/AdminSettingsTab').then((m) => ({ default: m.AdminSettingsTab })));
const AdminLogsTab = lazy(() => import('./tabs/AdminLogsTab').then((m) => ({ default: m.AdminLogsTab })));
const AdminAdvertisementsTab = lazy(() => import('./tabs/AdminAdvertisementsTab').then((m) => ({ default: m.AdminAdvertisementsTab })));
const AdminVideoCallsTab = lazy(() => import('./tabs/AdminVideoCallsTab').then((m) => ({ default: m.AdminVideoCallsTab })));
const AdminNotificationsTab = lazy(() => import('./tabs/AdminNotificationsTab').then((m) => ({ default: m.AdminNotificationsTab })));

const AdminTabFallback = ({ label }) => (
  <div
    className="flex h-full min-h-[240px] w-full items-center justify-center p-6"
    style={{ backgroundColor: '#FAF6EB', color: '#4E4A42' }}
    role="status"
    aria-live="polite"
  >
    <div className="flex items-center gap-2.5 rounded-xl border border-[#D3BF9C] bg-[#F2ECE1] px-4 py-2.5 text-xs font-semibold shadow-2xs">
      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-[#D3BF9C] border-t-[#9E8055]" />
      <span>{label}</span>
    </div>
  </div>
);

const mobileSidebarQuery = '(max-width: 767px)';

function RuntimeNotice({ issue, collapsed, isEn, onOpen, onDismiss }) {
  const warning = issue.level === 'WARNING';
  const Icon = warning ? AlertTriangle : XCircle;
  const label = warning ? (isEn ? 'Warning' : 'Cảnh báo') : (isEn ? 'System error' : 'Lỗi hệ thống');
  const openLabel = isEn ? 'Open system logs' : 'Mở nhật ký hệ thống';
  const summary = [label, issue.message, issue.source].join(' · ');
  const tone = warning ? 'text-[#745932]' : 'text-[#8C4745]';

  return (
    <div className={`shrink-0 ${collapsed ? 'mx-2 mb-2' : 'mx-3 mb-3'}`}>
      <p role="status" aria-atomic="true" className="sr-only">{summary}</p>
      <div className="relative rounded-xl border border-[#DAD4C8] bg-[#FBFAF7]">
        <button type="button" title={summary} aria-label={`${openLabel} · ${summary}`}
          onClick={onOpen}
          className={`group flex w-full rounded-xl text-left transition-colors hover:bg-[#F4F3EF] focus-visible:outline-2 focus-visible:outline-[#42675F] ${collapsed ? 'h-10 items-center justify-center' : 'flex-col gap-1 px-3 py-2.5'}`}>
          <span className={`flex items-center gap-1.5 text-[11px] font-semibold ${tone}`}>
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            {!collapsed && label}
            {issue.totalActive > 1 && (
              <span className={`rounded-md bg-[#ECEAE4] px-1.5 text-[10px] tabular-nums text-[#545750] ${collapsed ? 'absolute -right-1 -top-1' : ''}`}>
                +{issue.totalActive - 1}
              </span>
            )}
          </span>
          {!collapsed && (
            <span className="flex w-full items-center gap-1 text-xs leading-4 text-[#3E4542]">
              <span className="line-clamp-2 [overflow-wrap:anywhere]">{issue.message}</span>
              <ChevronRight className="ml-auto h-3.5 w-3.5 shrink-0 text-[#707771] group-hover:text-[#285E55]" aria-hidden="true" />
            </span>
          )}
        </button>
        {!collapsed && (
          <button type="button" onClick={onDismiss}
            aria-label={isEn ? 'Hide current alerts' : 'Ẩn các cảnh báo hiện tại'}
            className="absolute right-1 top-1 grid h-7 w-7 place-items-center rounded-lg text-[#676B65] hover:bg-[#EDECE6]">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

const adminMenus = new Set([
  'Dashboard', 'Operations', 'Robot Control', 'Manage Robot', 'Pi Sync', 'Automation', 'Knowledge',
  'Advertisements', 'Department', 'Account', 'Video Calls', 'Logs', 'Settings', 'Notifications',
]);
const adminMenuAliases = { Analytics: 'Dashboard', 'Service Requests': 'Operations', Staff: 'Account', 'Hotel Content': 'Advertisements' };
const adminSubViews = {
  'Robot Control': { query: 'robot_view', views: ['lidar', 'phone_camera', 'camera'] },
  'Manage Robot': { query: 'robot_view', views: ['robot_profile', 'physical_map', 'robot_maintenance'] },
  Knowledge: { query: 'knowledge_view', views: ['sources', 'service_catalog', 'scenarios', 'persona', 'floor_maps'] },
  Logs: { query: 'logs_view', views: ['operational', 'audit', 'conversations', 'errors'] },
};

const readAdminNavigation = () => {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get('tab');
  const robotView = params.get('robot_view');
  if (tab === 'Department' && params.get('department_view') === 'catalog') {
    return { menu: 'Knowledge', view: 'service_catalog' };
  }
  if (tab === 'Robot Control' && robotView === 'physical_map') return { menu: 'Manage Robot', view: 'physical_map' };
  if (tab === 'Robot Control' && robotView === 'workflows') return { menu: 'Automation' };

  const menu = adminMenus.has(tab) ? tab : (Object.hasOwn(adminMenuAliases, tab) ? adminMenuAliases[tab] : 'Dashboard');
  const subViews = adminSubViews[menu];
  const view = subViews ? params.get(subViews.query) : undefined;
  return { menu, view: subViews?.views.includes(view) ? view : subViews?.views[0] };
};

export const AdminPortal = ({ currentUser, onLogout = () => { }, onNotify = () => { } }) => {
  const { language, t } = useLanguage();
  const [{ menu: activeMenu, view: activeView }, setNavigation] = useState(readAdminNavigation);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => window.matchMedia(mobileSidebarQuery).matches);
  const [isActiveGroupCollapsed, setIsActiveGroupCollapsed] = useState(false);
  const sidebarToggleRef = useRef(null);
  const mainRef = useRef(null);
  const [runtimeErrorCount, setRuntimeErrorCount] = useState(0);
  const { activeBanner, dismissBanner } = useAdminBackendErrorBridge({ enabled: true, language });

  useEffect(() => {
    installGlobalAdminErrorListeners();
    return subscribeAdminErrorLogs((items) => setRuntimeErrorCount(items.length));
  }, []);

  // Real-time Notifications Center State
  const [notifications, setNotifications] = useState([]);
  const wsRef = useRef(null);
  const viewerId = currentUser?.id || currentUser?.username || null;
  const viewerName = language === 'EN' && currentUser?.full_name === 'Bộ phận Quản trị'
    ? 'Operations Admin' : (currentUser?.full_name || t('adminRoleAdmin'));
  const viewerRole = ['Admin', 'Operations Admin'].includes(currentUser?.role)
    ? t('adminRoleAdmin') : currentUser?.role;

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  const loadNotifications = async () => {
    try {
      const data = await fetchNotifications('All', 50, viewerId);
      if (Array.isArray(data)) {
        setNotifications(data);
      }
    } catch (e) {
      console.warn('Failed to load notifications:', e);
    }
  };

  // WebSocket for Real-time Notifications across all hotel departments & robot telemetry
  useEffect(() => {
    setNotifications([]);
    loadNotifications();

    let ws = null;
    try {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const host = window.location.host;
      ws = new WebSocket(`${protocol}//${host}/api/v1/operations/ws/notifications?department=All`);
      wsRef.current = ws;

      ws.onmessage = (event) => {
        try {
          if (event.data === 'pong') return;
          const parsed = JSON.parse(event.data);
          if (parsed?.type === 'NEW_NOTIFICATION' && parsed.data?.id) {
            const newNotif = { ...parsed.data, is_read: false };
            setNotifications((prev) => [newNotif, ...prev.filter((n) => n.id !== newNotif.id)]);
            onNotify(`[${newNotif.department || 'System'}] ${newNotif.title}`);
          }
        } catch { }
      };
    } catch { }

    // Fallback polling every 60s (skip when tab is hidden or live WebSocket is already connected)
    const pollInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (ws && ws.readyState === WebSocket.OPEN) return;
      loadNotifications();
    }, 60000);

    return () => {
      if (ws) ws.close();
      clearInterval(pollInterval);
    };
}, [viewerId]);

const handleToggleRead = async (notifId) => {
  try {
    await toggleNotificationRead(notifId, 'All', viewerId);
    setNotifications((prev) =>
      prev.map((n) => (n.id === notifId ? { ...n, is_read: !n.is_read } : n))
    );
  } catch { }
};

const handleMarkAllRead = async () => {
  try {
    await markAllNotificationsRead('All', viewerId);
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    onNotify(t('adminMarkAllReadNotice'));
  } catch { }
};

const handleDeleteNotif = async (notifId) => {
  try {
    await deleteNotification(notifId, 'All', viewerId);
    setNotifications((prev) => prev.filter((n) => n.id !== notifId));
  } catch { }
};

const handleSelectTab = (menu, subView, { keepSidebarOpen = false } = {}) => {
  const config = adminSubViews[menu];
  const view = subView ?? config?.views[0];
  setNavigation({ menu, view });
  setIsActiveGroupCollapsed(false);
  if (!keepSidebarOpen && window.matchMedia(mobileSidebarQuery).matches) {
    setIsSidebarCollapsed(true);
    mainRef.current?.focus({ preventScroll: true });
  }

  const url = new URL(window.location.href);
  url.searchParams.set('tab', menu);
  ['page', 'department_view', 'robot_view', 'knowledge_view', 'logs_view'].forEach((key) => url.searchParams.delete(key));
  if (config && view !== config.views[0]) url.searchParams.set(config.query, view);
  if (url.href !== window.location.href) window.history.pushState(null, '', url);
};

const closeMobileSidebar = () => {
  setIsSidebarCollapsed(true);
  sidebarToggleRef.current?.focus();
};

useEffect(() => {
  const onPopState = () => {
    setNavigation(readAdminNavigation());
    setIsActiveGroupCollapsed(false);
  };
  window.addEventListener('popstate', onPopState);
  return () => window.removeEventListener('popstate', onPopState);
}, []);

const menuItems = [
  { id: 'Dashboard', label: t('adminDashboard') },
  { id: 'Operations', label: t('adminOperations') },
  { id: 'Robot Control', label: t('adminRobotControl'), subItems: [
    { id: 'lidar', label: t('adminSubControlCamera'), matches: ['lidar', 'camera'] },
    { id: 'phone_camera', label: t('adminSubPhoneCamera') },
  ] },
  { id: 'Manage Robot', label: t('adminManageRobot'), subItems: [
    { id: 'robot_profile', label: t('adminSubRobotProfile') },
    { id: 'physical_map', label: t('adminSubPhysicalMap') },
    { id: 'robot_maintenance', label: t('adminSubRobotMaintenance') },
  ] },
  { id: 'Pi Sync', label: t('adminPiSync') },
  { id: 'Automation', label: t('adminRobotAutomation') },
  { id: 'Knowledge', label: t('adminKnowledge'), subItems: [
    { id: 'sources', label: t('adminSubKnowledgeVault') },
    { id: 'service_catalog', label: t('adminSubServiceCatalog') },
    { id: 'scenarios', label: t('adminSubFastPath') },
    { id: 'persona', label: t('adminSubPersona') },
    { id: 'floor_maps', label: t('adminSubFloorMaps') },
  ] },
  { id: 'Advertisements', label: t('adminAdvertisements') },
  { id: 'Department', label: t('adminDepartment') },
  { id: 'Video Calls', label: language === 'EN' ? 'Video Calls' : 'Cuộc gọi Video' },
  { id: 'Account', label: t('adminAccount') },
  { id: 'Logs', label: t('adminLogs'), subItems: [
    { id: 'operational', label: t('logsTabOperational') },
    { id: 'audit', label: t('logsTabAudit') },
    { id: 'conversations', label: t('logsTabAiChat') },
    { id: 'errors', label: language === 'EN' ? 'System Errors' : 'Lỗi hệ thống', count: runtimeErrorCount },
  ], count: runtimeErrorCount },
];

return (
  <div className="w-full h-screen overflow-hidden text-[#252823] flex font-sans select-none" style={{ background: '#FAF6EB', '--admin-header-height': '4rem', '--admin-header-border': '#D3BF9C' }}>

    {!isSidebarCollapsed && (
      <button
        type="button"
        tabIndex={-1}
        aria-label={t('adminCollapseSidebar')}
        onClick={closeMobileSidebar}
        className="fixed inset-0 z-20 bg-black/30 md:hidden"
      />
    )}
    {/* SIDEBAR */}
    <aside className={`h-full flex flex-col shrink-0 border-r z-30 transition-[width] duration-200 motion-reduce:transition-none ${!isSidebarCollapsed ? 'max-md:fixed max-md:inset-y-0 max-md:left-0' : ''}`}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !isSidebarCollapsed && window.matchMedia(mobileSidebarQuery).matches) closeMobileSidebar();
      }}
      style={{ width: isSidebarCollapsed ? '3.5rem' : '14rem', background: '#F2ECE1', borderColor: '#D3BF9C' }}>

      {/* Brand */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="px-3 border-b flex items-center gap-2 shrink-0" style={{ height: 'var(--admin-header-height)', borderColor: 'var(--admin-header-border)' }}>
          {!isSidebarCollapsed && <>
            <img
              src="/hc-robot-logo.png"
              alt="HC-Robot Logo"
              className="w-8 h-8 object-contain shrink-0 drop-shadow-xs"
            />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-black tracking-tight truncate" style={{ color: '#252823' }}>
                HC-ROBOT
              </div>
              <div className="text-[10px] font-semibold tracking-widest truncate" style={{ color: '#4E4A42' }}>
                {t('adminBrandSubtitle')}
              </div>
            </div>
          </>}
          <button
            ref={sidebarToggleRef}
            type="button"
            onClick={() => setIsSidebarCollapsed((collapsed) => !collapsed)}
            aria-expanded={!isSidebarCollapsed}
            aria-controls="admin-sidebar-navigation admin-sidebar-actions"
            aria-label={t(isSidebarCollapsed ? 'adminExpandSidebar' : 'adminCollapseSidebar')}
            title={t(isSidebarCollapsed ? 'adminExpandSidebar' : 'adminCollapseSidebar')}
            className="ml-auto w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-stone-600 hover:bg-black/5 hover:text-stone-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-600 transition-colors cursor-pointer"
          >
            <Menu className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <nav
          id="admin-sidebar-navigation"
          aria-label={t('adminNavigation')}
          hidden={isSidebarCollapsed}
          className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain p-3 custom-scrollbar"
        >
          {menuItems.map((item, index) => {
            const isActive = activeMenu === item.id;
            const isGroup = Boolean(item.subItems);
            const isOpen = isGroup && isActive && !isActiveGroupCollapsed;
            const isCurrentPage = isActive && !isGroup;
            const subMenuId = 'admin-sidebar-group-' + index;
            const menuStyle = isCurrentPage ? 'bg-[#252823] font-semibold text-white'
              : isActive ? 'font-bold text-[#252823] hover:bg-[#E2D8C8]'
              : 'font-medium text-[#5A5143] hover:bg-[#E2D8C8]';
            return (
              <div key={item.id} className="space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    if (isGroup && isActive) {
                      setIsActiveGroupCollapsed((collapsed) => !collapsed);
                    } else {
                      handleSelectTab(item.id, undefined, { keepSidebarOpen: isGroup });
                    }
                  }}
                  aria-expanded={isGroup ? isOpen : undefined}
                  aria-controls={isGroup ? subMenuId : undefined}
                  aria-current={isCurrentPage ? 'page' : undefined}
                  className={'flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#86693F] ' + menuStyle}
                >
                  <span>{item.label}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {item.count > 0 && (
                      <span className="rounded-md bg-[#E3DFD6] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[#545750]">
                        {item.count}
                      </span>
                    )}
                    {isGroup && (
                      <ChevronRight
                        aria-hidden="true"
                        className={'h-3.5 w-3.5 transition-transform motion-reduce:transition-none ' + (isOpen ? 'rotate-90' : '')}
                      />
                    )}
                  </span>
                </button>

                {isGroup && (
                  <ul id={subMenuId} hidden={!isOpen} className="ml-4 space-y-0.5 border-l border-[#D3BF9C] pl-2">
                    {item.subItems.map((subItem) => {
                      const isCurrent = isActive && (activeView === subItem.id || subItem.matches?.includes(activeView));
                      const subStyle = isCurrent ? 'bg-[#252823] text-white' : 'text-[#5A5143] hover:bg-[#E2D8C8]';
                      return (
                        <li key={subItem.id}>
                          <button
                            type="button"
                            onClick={() => handleSelectTab(item.id, subItem.id)}
                            aria-current={isCurrent ? 'page' : undefined}
                            className={'flex min-h-8 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[11px] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#86693F] ' + subStyle}
                          >
                            <span>{subItem.label}</span>
                            {subItem.count > 0 && (
                              <span className="shrink-0 rounded-md bg-[#E3DFD6] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[#545750]">
                                {subItem.count}
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        </nav>
      </div>

      {activeBanner && (
        <RuntimeNotice issue={activeBanner} collapsed={isSidebarCollapsed} isEn={language === 'EN'}
          onOpen={() => handleSelectTab('Logs', 'errors')} onDismiss={dismissBanner} />
      )}

      {/* Bottom Sidebar: Notifications, Settings & Admin Profile */}
    <div id="admin-sidebar-actions" hidden={isSidebarCollapsed} className="p-3 shrink-0 border-t space-y-1.5 relative" style={{ borderColor: '#D3BF9C' }}>
        {/* Notifications Nav Item (Full Tab synchronized with Department Roles) */}
        <button
          onClick={() => handleSelectTab('Notifications')}
          aria-current={activeMenu === 'Notifications' ? 'page' : undefined}
          className="w-full text-left flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer"
          style={{
            background: activeMenu === 'Notifications' ? '#252823' : 'transparent',
            color: activeMenu === 'Notifications' ? '#FFFFFF' : '#8A8173',
          }}
          onMouseEnter={e => { if (activeMenu !== 'Notifications') { e.currentTarget.style.background = '#E2D8C8'; e.currentTarget.style.color = '#252823'; } }}
          onMouseLeave={e => { if (activeMenu !== 'Notifications') { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = '#8A8173'; } }}
        >
          <span>{t('adminNotifications')}</span>
          {unreadCount > 0 && (
            <span
              className="px-1.5 py-0.2 rounded-full text-[10px] font-bold"
              style={{
                backgroundColor: activeMenu === 'Notifications' ? '#FFFFFF' : '#252823',
                color: activeMenu === 'Notifications' ? '#252823' : '#FAF6EB',
              }}
            >
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>

        {/* Settings Nav */}
        <button
          onClick={() => handleSelectTab('Settings')}
          aria-current={activeMenu === 'Settings' ? 'page' : undefined}
          className="w-full text-left flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer"
          style={{
            background: activeMenu === 'Settings' ? '#252823' : 'transparent',
            color: activeMenu === 'Settings' ? '#FFFFFF' : '#8A8173',
          }}
          onMouseEnter={e => { if (activeMenu !== 'Settings') { e.currentTarget.style.background = '#E2D8C8'; e.currentTarget.style.color = '#252823'; } }}
          onMouseLeave={e => { if (activeMenu !== 'Settings') { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = '#8A8173'; } }}
        >
          <span>{t('adminSettings')}</span>
        </button>

        {/* User Profile Card with Logout */}
        <div
          className="p-2 rounded-xl border flex items-center justify-between gap-1.5 shadow-sm mt-1"
          style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}
        >
          <div className="min-w-0 flex-1 px-1 leading-tight">
            <div className="text-xs font-bold truncate" style={{ color: '#252823' }}>{viewerName}</div>
            {viewerRole && viewerRole !== viewerName && (
              <div className="text-[10px] font-medium truncate" style={{ color: '#4E4A42' }}>
                {viewerRole}
              </div>
            )}
          </div>

          {/* Logout button */}
          <button
            type="button"
            onClick={onLogout}
            aria-label={t('adminLogout')}
            title={t('adminLogout')}
            className="p-1.5 rounded-lg border hover:bg-[#F2ECE1] transition-all cursor-pointer shrink-0"
            style={{ borderColor: '#D3BF9C', color: '#4E4A42', backgroundColor: '#FAF6EB' }}
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </aside>

    {/* MAIN CONTENT AREA */}
    <div className={`flex-1 flex flex-col h-full min-h-0 min-w-0 overflow-hidden ${!isSidebarCollapsed ? 'max-md:pl-14' : ''}`}>
      {/* Dynamic Tab Body */}
      <main ref={mainRef} tabIndex={-1} className={`flex-1 min-h-0 ${activeMenu === 'Robot Control' || activeMenu === 'Manage Robot' ? 'overflow-hidden' : 'overflow-y-auto custom-scrollbar'} relative`}>
        <Suspense fallback={<AdminTabFallback label={language === 'EN' ? 'Loading module…' : 'Đang tải giao diện…'} />}>
        {activeMenu === 'Dashboard' && (
          <AdminDashboardTab
            onNavigateToOperations={() => handleSelectTab('Operations')}
            onNavigateToRobots={() => handleSelectTab('Robot Control', 'lidar')}
          />
        )}

        {activeMenu === 'Operations' && (
          <AdminOperationsTab
            currentUser={currentUser}
            onNotify={onNotify}
          />
        )}

        {activeMenu === 'Robot Control' && (
          <AdminRobotControlTab
            currentUser={currentUser}
            subTabProp={activeView}
          />
        )}

        {activeMenu === 'Manage Robot' && (activeView === 'physical_map'
          ? <AdminPhysicalMapTab currentUser={currentUser} />
          : <AdminRobotManagementTab initialView={activeView} onSwitchSubTab={(view) => handleSelectTab('Manage Robot', view)} />
        )}

        {activeMenu === 'Pi Sync' && <AdminPiSyncTab language={language} onOpenMaps={() => handleSelectTab('Manage Robot', 'physical_map')} />}
        {activeMenu === 'Automation' && <AdminWorkflowTab />}

        {activeMenu === 'Knowledge' && (
          <AdminKnowledgePage
            activeSubView={activeView}
          />
        )}

        {activeMenu === 'Department' && (
          <AdminDepartmentTab currentUser={currentUser} />
        )}

        {activeMenu === 'Video Calls' && (
          <AdminVideoCallsTab currentUser={currentUser} />
        )}

        {(activeMenu === 'Account' || activeMenu === 'Staff') && (
          <AdminStaffTab currentUser={currentUser} />
        )}

        {activeMenu === 'Notifications' && (
          <AdminNotificationsTab
            notifications={notifications}
            onRefresh={loadNotifications}
            onToggleRead={handleToggleRead}
            onMarkAllRead={handleMarkAllRead}
            onDeleteNotification={handleDeleteNotif}
          />
        )}

        {activeMenu === 'Settings' && (
          <AdminSettingsTab currentUser={currentUser} />
        )}

        {activeMenu === 'Logs' && (
          <AdminLogsTab
            currentUser={currentUser}
            subTabProp={activeView}
            onSelectSubTab={(view) => handleSelectTab('Logs', view)}
          />
        )}


        {(activeMenu === 'Advertisements' || activeMenu === 'Hotel Content') && (
          <AdminAdvertisementsTab currentUser={currentUser} onNotify={onNotify} />
        )}
        </Suspense>
      </main>
    </div>
  </div>
);
};
