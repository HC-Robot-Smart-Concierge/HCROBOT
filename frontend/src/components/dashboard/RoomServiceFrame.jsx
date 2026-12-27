import React, { createContext, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { PortalSidebar, usePortalSidebar } from './PortalSidebar';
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
  const sidebar = usePortalSidebar((menu, view) => onSelectMenu(view ?? menu));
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
  const operationItems = [
    { id: 'Requests', label: t('menuRequests') },
    { id: 'MyTasks', label: t('menuMyTasks') },
    { id: 'History', label: t('menuHistory') },
  ].filter(({ id }) => portal === 'overview' || id === 'Requests' || id === activeMenu);
  const operationsActive = operationItems.some(({ id }) => id === activeMenu);
  const menuItems = [
    ...(portal === 'concierge' ? [
      { id: 'LiveCalls', label: st('Live Call Center') },
      { id: 'Recordings', label: st('Call Recordings') },
      { id: 'Taxi', label: st('Taxi Dispatch') },
      { id: 'Feedback', label: st('Guest Feedback') },
      { id: 'EmotionAlerts', label: st('Guests needing assistance') },
    ] : [{ id: 'Dashboard', label: t('menuDashboard') }]),
    { id: 'Operations', label: t('adminOperations'), subItems: operationItems },
    { id: 'ServiceCatalog', label: t('adminSubServiceCatalog') },
  ];

  return (
    <div className="room-service-portal">
      <PortalSidebar
        id="staff-sidebar"
        sidebar={sidebar}
        brandSubtitle={st(portalLabels.brand)}
        navigationLabel={st(portalLabels.navigation)}
        menuItems={menuItems}
        activeMenu={operationsActive ? 'Operations' : activeMenu}
        activeView={operationsActive ? activeMenu : undefined}
        viewerName={name}
        viewerRole={st(portalLabels.department)}
        unreadCount={unreadNotifCount}
        onLogout={onLogout}
      />
      <main ref={sidebar.mainRef} tabIndex={-1} className={`room-service-main ${!sidebar.collapsed ? 'max-md:pl-14' : ''}`}>
        <header className="room-service-header-slot" ref={setHeaderTarget} />
        <PageHeaderTarget.Provider value={headerTarget}>
          <div className="room-service-content">{children}</div>
        </PageHeaderTarget.Provider>
      </main>
    </div>
  );
}
