import React, { createContext, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, LogOut, Menu, Settings } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';
import { useStaffText } from '../../context/StaffLanguage';
import './room-service.css';

const PageHeaderTarget = createContext(undefined);

// Default department accounts are seeded with Vietnamese names; show English equivalents in EN mode.
const DEFAULT_STAFF_NAMES_EN = {
  'bộ phận lễ tân': 'Reception Staff',
  'nhân viên lễ tân': 'Reception Staff',
  'bộ phận phục vụ phòng': 'Room Service Staff',
  'bộ phận buồng phòng': 'Room Service Staff',
  'bộ phận kỹ thuật': 'Maintenance Staff',
  'bộ phận bảo trì': 'Maintenance Staff',
  'bộ phận hành lý': 'Bell Services Staff',
  'bộ phận bếp': 'Kitchen Staff',
  'bộ phận concierge': 'Concierge Staff',
  'bộ phận trợ lý': 'Concierge Staff',
};

// Keep each page's existing actions and state while placing its title in the shell.
export function StaffPageHeader({ children, className = '' }) {
  const target = useContext(PageHeaderTarget);
  const header = <div className={target === undefined ? className : 'room-service-page-header'}>{children}</div>;
  return target ? createPortal(header, target) : header;
}

export function RoomServiceFrame({ activeMenu, onSelectMenu, currentUser, onLogout, unreadNotifCount, children, portal = 'room_service' }) {
  const { t, language } = useLanguage();
  const st = useStaffText();
  const [collapsed, setCollapsed] = useState(() => typeof window !== 'undefined' && window.innerWidth < 768);
  const [headerTarget, setHeaderTarget] = useState(null);
  const portalLabels = {
    room_service: { brand: 'ROOM SERVICE PORTAL', staff: 'Room Service staff', navigation: 'Room Service navigation', department: 'Room Service' },
    reception: { brand: 'RECEPTION PORTAL', staff: 'Reception staff', navigation: 'Reception navigation', department: 'Reception' },
    maintenance: { brand: 'MAINTENANCE PORTAL', staff: 'Maintenance staff', navigation: 'Maintenance navigation', department: 'Maintenance' },
    bell_services: { brand: 'BELL SERVICES PORTAL', staff: 'Bell Services staff', navigation: 'Bell Services navigation', department: 'Bell Services' },
    kitchen: { brand: 'KITCHEN PORTAL', staff: 'Kitchen staff', navigation: 'Kitchen navigation', department: 'Kitchen' },
    concierge: { brand: 'CONCIERGE PORTAL', staff: 'Concierge staff', navigation: 'Concierge navigation', department: 'Concierge' },
    overview: { brand: 'STAFF PORTAL', staff: 'Hotel Staff', navigation: 'Staff navigation', department: 'Operations' },
  }[portal] || { brand: 'ROOM SERVICE PORTAL', staff: 'Room Service staff', navigation: 'Room Service navigation', department: 'Room Service' };
  const rawName = currentUser?.full_name || currentUser?.name || '';
  const name = rawName
    ? (language === 'EN' ? DEFAULT_STAFF_NAMES_EN[rawName.trim().toLowerCase()] || rawName : rawName)
    : st(portalLabels.staff);
  const operationsActive = ['Requests', 'MyTasks', 'History'].includes(activeMenu);
  const select = (id) => {
    onSelectMenu(id);
    if (window.innerWidth < 768) setCollapsed(true);
  };
  const navButton = (id, label) => (
    <button type="button" className="room-service-nav-item" data-active={activeMenu === id}
      aria-current={activeMenu === id ? 'page' : undefined} onClick={() => select(id)}>
      {label}
    </button>
  );

  return (
    <div className="room-service-portal">
      {!collapsed && <button type="button" className="room-service-backdrop" aria-label={t('adminCollapseSidebar')} onClick={() => setCollapsed(true)} />}
      <aside className={`room-service-sidebar ${collapsed ? 'is-collapsed' : ''}`}>
        <div className="room-service-brand">
          {!collapsed && <>
            <img src="/hc-robot-logo.png" alt="HC-ROBOT" width="32" height="32" />
            <div className="min-w-0 flex-1">
              <strong>HC-ROBOT</strong>
              <span>{st(portalLabels.brand)}</span>
            </div>
          </>}
          <button type="button" className="room-service-icon-button" onClick={() => setCollapsed(value => !value)}
            aria-expanded={!collapsed} aria-controls="room-service-navigation room-service-sidebar-actions"
            aria-label={t(collapsed ? 'adminExpandSidebar' : 'adminCollapseSidebar')}
            title={t(collapsed ? 'adminExpandSidebar' : 'adminCollapseSidebar')}>
            <Menu size={16} aria-hidden="true" />
          </button>
        </div>

        <nav id="room-service-navigation" className="room-service-navigation" hidden={collapsed} aria-label={st(portalLabels.navigation)}>
          {portal === 'concierge' ? (
            <>
              {navButton('LiveCalls', st('Live Call Center'))}
              {navButton('Recordings', st('Call Recordings'))}
              {navButton('Taxi', st('Taxi Dispatch'))}
              {navButton('Feedback', st('Guest Feedback'))}
              {navButton('EmotionAlerts', st('Guests needing assistance'))}
              <button type="button" className="room-service-nav-item" data-active={operationsActive}
                aria-expanded={operationsActive} onClick={() => select('Requests')}>{t('adminOperations')}</button>
              {operationsActive && <div className="room-service-subnav">
                {navButton('Requests', t('menuRequests'))}
                {activeMenu !== 'Requests' && navButton(activeMenu, t(activeMenu === 'MyTasks' ? 'menuMyTasks' : 'menuHistory'))}
              </div>}
            </>
          ) : (
            <>
              {navButton('Dashboard', t('menuDashboard'))}
              <button type="button" className="room-service-nav-item" data-active={operationsActive}
                aria-expanded={operationsActive} onClick={() => select('Requests')}>{t('adminOperations')}</button>
              {operationsActive && <div className="room-service-subnav">
                {navButton('Requests', t('menuRequests'))}
                {portal === 'overview' && navButton('MyTasks', t('menuMyTasks'))}
                {portal === 'overview' && navButton('History', t('menuHistory'))}
                {portal !== 'overview' && activeMenu !== 'Requests' && navButton(activeMenu, t(activeMenu === 'MyTasks' ? 'menuMyTasks' : 'menuHistory'))}
              </div>}
              {portal === 'room_service' && navButton('RoomServiceMenu', t('menuRoomServiceMenu'))}
              {portal === 'kitchen' && navButton('KitchenMenu', t('menuKitchenMenu'))}
              {portal === 'maintenance' && navButton('MaintenanceCatalog', t('menuMaintenanceCatalog'))}
            </>
          )}
        </nav>

        <div id="room-service-sidebar-actions" className="room-service-sidebar-actions" hidden={collapsed}>
          {navButton('Notifications', <><Bell size={14} /><span>{t('menuNotifications')}</span>
            {unreadNotifCount > 0 && <span className="room-service-count">{unreadNotifCount > 99 ? '99+' : unreadNotifCount}</span>}</>)}
          {navButton('Settings', <><Settings size={14} /><span>{t('adminSettings')}</span></>)}
          <div className="room-service-user-card">
            <button type="button" className="room-service-user" onClick={() => select('Profile')} title={t('menuProfile')} aria-current={activeMenu === 'Profile' ? 'page' : undefined}>
              {currentUser?.avatar_url || currentUser?.avatar
                ? <img src={currentUser.avatar_url || currentUser.avatar} alt="" />
                : <span className="room-service-avatar">{name.charAt(0).toUpperCase()}</span>}
              <span className="min-w-0"><strong>{name}</strong><small>{st(portalLabels.department)}</small></span>
            </button>
            <button type="button" className="room-service-icon-button" onClick={onLogout} aria-label={t('menuLogout')} title={t('menuLogout')}><LogOut size={14} /></button>
          </div>
        </div>
      </aside>
      <main className="room-service-main">
        <header className="room-service-header-slot" ref={setHeaderTarget} />
        <PageHeaderTarget.Provider value={headerTarget}>
          <div className="room-service-content">{children}</div>
        </PageHeaderTarget.Provider>
      </main>
    </div>
  );
}
