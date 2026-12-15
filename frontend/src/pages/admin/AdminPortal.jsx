import React, { useState, useEffect, useRef } from 'react';
import { Settings, LogOut, Bell, Menu } from 'lucide-react';
import { AdminDashboardTab } from './tabs/AdminDashboardTab';
import { AdminOperationsTab } from './tabs/AdminOperationsTab';
import { AdminRobotControlTab } from './tabs/AdminRobotControlTab';
import { AdminRobotManagementTab } from './tabs/AdminRobotManagementTab';
import { AdminKnowledgePage } from './tabs/AdminKnowledgePage';
import { AdminDepartmentTab } from './tabs/AdminDepartmentTab';
import { AdminStaffTab } from './tabs/AdminStaffTab';
import { AdminSettingsTab } from './tabs/AdminSettingsTab';
import { AdminLogsTab } from './tabs/AdminLogsTab';
import {
  installGlobalAdminErrorListeners,
  subscribeAdminErrorLogs,
} from '../../services/adminErrorLogger';
import { AdminAdvertisementsTab } from './tabs/AdminAdvertisementsTab';
import { AdminVideoCallsTab } from './tabs/AdminVideoCallsTab';
import { AdminNotificationsTab } from './tabs/AdminNotificationsTab';
import { useLanguage } from '../../context/LanguageContext';
import {
  fetchNotifications,
  toggleNotificationRead,
  markAllNotificationsRead,
  deleteNotification,
} from '../../services/operationsApi';

const knowledgeViews = ['sources', 'service_catalog', 'scenarios', 'persona', 'floor_maps'];

const getKnowledgeView = (params) => {
  if (params.get('tab') === 'Department' && params.get('department_view') === 'catalog') return 'service_catalog';
  const view = params.get('knowledge_view');
  return knowledgeViews.includes(view) ? view : 'sources';
};

export const AdminPortal = ({ currentUser, onLogout = () => { }, onNotify = () => { } }) => {
  const { language, t } = useLanguage();
  const getInitialTab = () => {
    try {
      const params = new URLSearchParams(window.location.search);
      const tab = params.get('tab');
      if (tab === 'Department' && params.get('department_view') === 'catalog') return 'Knowledge';
      const validTabs = [
        'Dashboard',
        'Operations',
        'Robot Control',
        'Manage Robot',
        'Knowledge',
        'Hotel Content',
        'Advertisements',
        'Department',
        'Account',
        'Staff',
        'Video Calls',
        'Logs',
        'Settings',
        'Notifications',
      ];
      if (tab === 'Analytics') return 'Dashboard';
      if (tab === 'Service Requests') return 'Operations';
      if (tab === 'Staff') return 'Account';
      if (tab === 'Hotel Content') return 'Advertisements';
      return validTabs.includes(tab) ? tab : 'Dashboard';
    } catch {
      return 'Dashboard';
    }
  };

  const [activeMenu, setActiveMenu] = useState(getInitialTab);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [robotSubTab, setRobotSubTab] = useState('lidar');
  const [manageRobotSubTab, setManageRobotSubTab] = useState('robot_profile');
  const [knowledgeSubTab, setKnowledgeSubTab] = useState(() => getKnowledgeView(new URLSearchParams(window.location.search)));
  const [logsSubTab, setLogsSubTab] = useState('operational');
  const [runtimeErrorCount, setRuntimeErrorCount] = useState(0);

  useEffect(() => {
    installGlobalAdminErrorListeners();
    return subscribeAdminErrorLogs((items) => setRuntimeErrorCount(items.length));
  }, []);

  // Real-time Notifications Center State
  const [notifications, setNotifications] = useState([]);
  const wsRef = useRef(null);
  const viewerId = currentUser?.id || currentUser?.username || null;

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  const loadNotifications = async () => {
    try {
      const data = await fetchNotifications('All', 100, viewerId);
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

    // Fallback polling every 15s
    const pollInterval = setInterval(() => {
      loadNotifications();
    }, 15000);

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

const handleSelectTab = (tabId, knowledgeView = knowledgeSubTab) => {
  setActiveMenu(tabId);
  try {
    const params = new URLSearchParams(window.location.search);
    params.set('tab', tabId);
    params.delete('page');
    params.delete('department_view');
    if (tabId === 'Knowledge' && knowledgeView !== 'sources') params.set('knowledge_view', knowledgeView);
    else params.delete('knowledge_view');
    window.history.pushState(null, '', `${window.location.pathname}?${params.toString()}`);
  } catch { }
};

const handleSelectKnowledgeView = (view) => {
  if (view === knowledgeSubTab) return;
  setKnowledgeSubTab(view);
  handleSelectTab('Knowledge', view);
};

useEffect(() => {
  const onPopState = () => {
    try {
      const params = new URLSearchParams(window.location.search);
      const tab = params.get('tab');
      if (tab) setActiveMenu(tab === 'Department' && params.get('department_view') === 'catalog' ? 'Knowledge' : tab);
      setKnowledgeSubTab(getKnowledgeView(params));
    } catch { }
  };
  window.addEventListener('popstate', onPopState);
  return () => window.removeEventListener('popstate', onPopState);
}, []);

const menuItems = [
  { id: 'Dashboard', label: t('adminDashboard') },
  { id: 'Operations', label: t('adminOperations') },
  { id: 'Robot Control', label: t('adminRobotControl') },
  { id: 'Manage Robot', label: t('adminManageRobot') },
  { id: 'Knowledge', label: t('adminKnowledge') },
  { id: 'Advertisements', label: t('adminAdvertisements') },
  { id: 'Department', label: t('adminDepartment') },
  { id: 'Video Calls', label: language === 'EN' ? 'Video Calls' : 'Cuộc gọi Video' },
  { id: 'Account', label: t('adminAccount') },
  { id: 'Logs', label: t('adminLogs') },
];

return (
  <div className="w-full h-screen overflow-hidden text-[#252823] flex font-sans select-none" style={{ background: '#FAF6EB', '--admin-header-height': '4rem', '--admin-header-border': '#D3BF9C' }}>

    {/* SIDEBAR */}
    <aside className="h-full flex flex-col justify-between shrink-0 border-r z-30 transition-[width] duration-200 motion-reduce:transition-none"
      style={{ width: isSidebarCollapsed ? '3.5rem' : '14rem', background: '#F2ECE1', borderColor: '#D3BF9C' }}>

      {/* Brand */}
      <div>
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

        {/* Nav Items */}
        <nav id="admin-sidebar-navigation" hidden={isSidebarCollapsed} className="p-3 space-y-0.5">
          {menuItems.map((item) => {
            const isActive = activeMenu === item.id;
            return (
              <div key={item.id} className="space-y-0.5">
                <button
                  onClick={() => handleSelectTab(item.id)}
                  className="w-full text-left px-3 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center justify-between gap-2"
                  style={{
                    background: isActive ? '#252823' : 'transparent',
                    color: isActive ? '#FFFFFF' : '#8A8173',
                  }}
                  onMouseEnter={e => { if (!isActive) { e.currentTarget.style.background = '#E2D8C8'; e.currentTarget.style.color = '#252823'; } }}
                  onMouseLeave={e => { if (!isActive) { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = '#8A8173'; } }}
                >
                  <span>{item.label}</span>
                  {item.id === 'Logs' && runtimeErrorCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-[#9C3B36] text-white">
                      {runtimeErrorCount}
                    </span>
                  )}
                </button>

                {/* Robot Control sub-items */}
                {item.id === 'Robot Control' && activeMenu === 'Robot Control' && (
                  <div className="ml-3 pl-3 border-l my-0.5 space-y-0.5" style={{ borderColor: '#252823' }}>
                    <button
                      onClick={() => setRobotSubTab('lidar')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: ['lidar', 'teleop_odom', 'camera'].includes(robotSubTab) ? '#252823' : 'transparent',
                        color: ['lidar', 'teleop_odom', 'camera'].includes(robotSubTab) ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('adminSubControlCamera')}
                    </button>
                    <button
                      onClick={() => setRobotSubTab('phone_camera')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: robotSubTab === 'phone_camera' ? '#252823' : 'transparent',
                        color: robotSubTab === 'phone_camera' ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('adminSubPhoneCamera')}
                    </button>
                    <button
                      onClick={() => setRobotSubTab('physical_map')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: robotSubTab === 'physical_map' ? '#252823' : 'transparent',
                        color: robotSubTab === 'physical_map' ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('adminSubPhysicalMap')}
                    </button>
                    <button
                      onClick={() => setRobotSubTab('workflows')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: robotSubTab === 'workflows' ? '#252823' : 'transparent',
                        color: robotSubTab === 'workflows' ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('adminSubWorkflow')}
                    </button>
                  </div>
                )}

                {/* Manage Robot sub-items */}
                {item.id === 'Manage Robot' && activeMenu === 'Manage Robot' && (
                  <div className="ml-3 pl-3 border-l my-0.5 space-y-0.5" style={{ borderColor: '#252823' }}>
                    <button
                      onClick={() => setManageRobotSubTab('robot_profile')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: ['robot_profile', 'profile'].includes(manageRobotSubTab) ? '#252823' : 'transparent',
                        color: ['robot_profile', 'profile'].includes(manageRobotSubTab) ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('adminSubRobotProfile')}
                    </button>
                    <button
                      onClick={() => setManageRobotSubTab('robot_maintenance')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: ['robot_maintenance', 'maintenance'].includes(manageRobotSubTab) ? '#252823' : 'transparent',
                        color: ['robot_maintenance', 'maintenance'].includes(manageRobotSubTab) ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('adminSubRobotMaintenance')}
                    </button>
                  </div>
                )}

                {/* Knowledge sub-items */}
                {item.id === 'Knowledge' && activeMenu === 'Knowledge' && (
                  <div className="ml-3 pl-3 border-l my-0.5 space-y-0.5" style={{ borderColor: '#252823' }}>
                    <button
                      onClick={() => handleSelectKnowledgeView('sources')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: knowledgeSubTab === 'sources' || knowledgeSubTab === 'vault' ? '#252823' : 'transparent',
                        color: knowledgeSubTab === 'sources' || knowledgeSubTab === 'vault' ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('adminSubKnowledgeVault')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSelectKnowledgeView('service_catalog')}
                      aria-current={knowledgeSubTab === 'service_catalog' || undefined}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: knowledgeSubTab === 'service_catalog' ? '#252823' : 'transparent',
                        color: knowledgeSubTab === 'service_catalog' ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('adminSubServiceCatalog')}
                    </button>
                    <button
                      onClick={() => handleSelectKnowledgeView('scenarios')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: knowledgeSubTab === 'scenarios' ? '#252823' : 'transparent',
                        color: knowledgeSubTab === 'scenarios' ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('adminSubFastPath')}
                    </button>
                    <button
                      onClick={() => handleSelectKnowledgeView('persona')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: knowledgeSubTab === 'persona' ? '#252823' : 'transparent',
                        color: knowledgeSubTab === 'persona' ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('adminSubPersona')}
                    </button>
                    <button
                      onClick={() => handleSelectKnowledgeView('floor_maps')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: knowledgeSubTab === 'floor_maps' ? '#252823' : 'transparent',
                        color: knowledgeSubTab === 'floor_maps' ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('adminSubFloorMaps')}
                    </button>
                  </div>
                )}

                {/* Logs sub-items */}
                {item.id === 'Logs' && activeMenu === 'Logs' && (
                  <div className="ml-3 pl-3 border-l my-0.5 space-y-0.5" style={{ borderColor: '#252823' }}>
                    <button
                      onClick={() => setLogsSubTab('operational')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: logsSubTab === 'operational' ? '#252823' : 'transparent',
                        color: logsSubTab === 'operational' ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('logsTabOperational')}
                    </button>
                    <button
                      onClick={() => setLogsSubTab('audit')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: logsSubTab === 'audit' ? '#252823' : 'transparent',
                        color: logsSubTab === 'audit' ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('logsTabAudit')}
                    </button>
                    <button
                      onClick={() => setLogsSubTab('conversations')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: logsSubTab === 'conversations' ? '#252823' : 'transparent',
                        color: logsSubTab === 'conversations' ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      {t('logsTabAiChat')}
                    </button>
                    <button
                      onClick={() => setLogsSubTab('errors')}
                      className="w-full text-left px-2 py-1.5 rounded text-[11px] font-semibold transition-all cursor-pointer flex items-center justify-between gap-2"
                      style={{
                        background: logsSubTab === 'errors' ? '#252823' : 'transparent',
                        color: logsSubTab === 'errors' ? '#FFFFFF' : '#8A8173',
                      }}
                    >
                      <span>{language === 'EN' ? 'System Errors' : 'Lỗi hệ thống'}</span>
                      {runtimeErrorCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-[#9C3B36] text-white">
                          {runtimeErrorCount}
                        </span>
                      )}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      </div>

      {/* Bottom Sidebar: Notifications, Settings & Admin Profile */}
      <div id="admin-sidebar-actions" hidden={isSidebarCollapsed} className="p-3 border-t space-y-1.5 relative" style={{ borderColor: '#D3BF9C' }}>
        {/* Notifications Nav Item (Full Tab synchronized with Department Roles) */}
        <button
          onClick={() => handleSelectTab('Notifications')}
          className="w-full text-left flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer"
          style={{
            background: activeMenu === 'Notifications' ? '#252823' : 'transparent',
            color: activeMenu === 'Notifications' ? '#FFFFFF' : '#8A8173',
          }}
          onMouseEnter={e => { if (activeMenu !== 'Notifications') { e.currentTarget.style.background = '#E2D8C8'; e.currentTarget.style.color = '#252823'; } }}
          onMouseLeave={e => { if (activeMenu !== 'Notifications') { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = '#8A8173'; } }}
        >
          <div className="flex items-center gap-2">
            <Bell className="w-3.5 h-3.5 shrink-0" />
            <span>{t('adminNotifications')}</span>
          </div>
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
          className="w-full text-left flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer"
          style={{
            background: activeMenu === 'Settings' ? '#252823' : 'transparent',
            color: activeMenu === 'Settings' ? '#FFFFFF' : '#8A8173',
          }}
          onMouseEnter={e => { if (activeMenu !== 'Settings') { e.currentTarget.style.background = '#E2D8C8'; e.currentTarget.style.color = '#252823'; } }}
          onMouseLeave={e => { if (activeMenu !== 'Settings') { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = '#8A8173'; } }}
        >
          <Settings className="w-3.5 h-3.5 shrink-0" />
          <span>{t('adminSettings')}</span>
        </button>

        {/* User Profile Card with Logout */}
        <div
          className="p-2 rounded-xl border flex items-center justify-between gap-1.5 shadow-sm mt-1"
          style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C' }}
        >
          {/* User Avatar & Info */}
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <div
              className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
              style={{ backgroundColor: '#252823', color: '#FAF6EB' }}
            >
              {currentUser?.full_name ? currentUser.full_name.charAt(0).toUpperCase() : 'A'}
            </div>
            <div className="min-w-0 leading-tight">
              <div className="text-xs font-bold truncate" style={{ color: '#252823' }}>
                {language === 'EN' && currentUser?.full_name === 'Bộ phận Quản trị'
                  ? 'Operations Admin'
                  : (currentUser?.full_name || t('adminRoleAdmin'))}
              </div>
              <div className="text-[10px] font-medium truncate" style={{ color: '#4E4A42' }}>
                {language === 'EN' && (currentUser?.role === 'Admin' || currentUser?.role === 'Operations Admin')
                  ? 'Operations Admin'
                  : (currentUser?.role === 'Admin' ? t('adminRoleAdmin') : currentUser?.role || t('adminRoleAdmin'))}
              </div>
            </div>
          </div>

          {/* Logout button */}
          <button
            onClick={onLogout}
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
    <div className="flex-1 flex flex-col h-full min-h-0 min-w-0 overflow-hidden">
      {/* Dynamic Tab Body */}
      <main className={`flex-1 min-h-0 ${activeMenu === 'Robot Control' || activeMenu === 'Manage Robot' ? 'overflow-hidden' : 'overflow-y-auto custom-scrollbar'} relative`}>

        {activeMenu === 'Dashboard' && (
          <AdminDashboardTab
            onNavigateToOperations={() => setActiveMenu('Operations')}
            onNavigateToRobots={() => { setActiveMenu('Robot Control'); setRobotSubTab('lidar'); }}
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
            subTabProp={robotSubTab}
            onSelectSubTab={setRobotSubTab}
          />
        )}

        {activeMenu === 'Manage Robot' && (
          <AdminRobotManagementTab
            initialView={manageRobotSubTab}
            onSwitchSubTab={setManageRobotSubTab}
          />
        )}

        {activeMenu === 'Knowledge' && (
          <AdminKnowledgePage
            activeSubView={knowledgeSubTab}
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
            subTabProp={logsSubTab}
            onSelectSubTab={setLogsSubTab}
          />
        )}


        {(activeMenu === 'Advertisements' || activeMenu === 'Hotel Content') && (
          <AdminAdvertisementsTab currentUser={currentUser} onNotify={onNotify} />
        )}
      </main>
    </div>
  </div>
);
};
