import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight, LogOut, Menu } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';

const isMobile = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;

// Both sidebar clicks and in-page shortcuts should return focus to the content on mobile.
export function usePortalSidebar(onNavigate) {
  const [collapsed, setCollapsed] = useState(isMobile);
  const mainRef = useRef(null);

  const select = (menu, view, { keepSidebarOpen = false } = {}) => {
    onNavigate(menu, view);
    if (!keepSidebarOpen && isMobile()) {
      setCollapsed(true);
      mainRef.current?.focus({ preventScroll: true });
    }
  };

  return { collapsed, setCollapsed, mainRef, select };
}

export function PortalSidebar({
  id, sidebar, brandSubtitle, navigationLabel, menuItems, activeMenu, activeView,
  viewerName, viewerRole, unreadCount, onLogout, children,
}) {
  const { t } = useLanguage();
  const { collapsed, setCollapsed, select } = sidebar;
  const sidebarToggleRef = useRef(null);
  const [groupCollapsed, setGroupCollapsed] = useState(false);

  // Reopen the current group after a route change, including browser back/forward.
  useEffect(() => setGroupCollapsed(false), [activeMenu, activeView]);

  const closeMobileSidebar = () => {
    setCollapsed(true);
    sidebarToggleRef.current?.focus();
  };

  const actions = [
    { id: 'Notifications', label: t('adminNotifications'), count: unreadCount },
    { id: 'Settings', label: t('adminSettings') },
  ];

  return (
    <>
      {!collapsed && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('adminCollapseSidebar')}
          onClick={closeMobileSidebar}
          className="fixed inset-0 z-20 bg-black/30 md:hidden"
        />
      )}
      <aside className={`h-full flex flex-col shrink-0 border-r z-30 transition-[width] duration-200 motion-reduce:transition-none ${!collapsed ? 'max-md:fixed max-md:inset-y-0 max-md:left-0' : ''}`}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !collapsed && isMobile()) closeMobileSidebar();
        }}
        style={{ width: collapsed ? '3.5rem' : '14rem', background: '#F2ECE1', borderColor: '#D3BF9C' }}>

        {/* Brand */}
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="px-3 border-b flex items-center gap-2 shrink-0" style={{ height: '4rem', borderColor: '#D3BF9C' }}>
            {!collapsed && <>
              <img
                src="/hc-robot-logo.png"
                alt="HC-Robot Logo"
                className="w-8 h-8 object-contain shrink-0 drop-shadow-xs"
              />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-black tracking-tight truncate" style={{ color: '#252823' }}>
                  HC-ROBOT
                </div>
                <div className={`text-[10px] font-semibold text-[#4E4A42] ${brandSubtitle.length > 17 ? 'tracking-wide' : 'tracking-widest'}`}>
                  {brandSubtitle}
                </div>
              </div>
            </>}
            <button
              ref={sidebarToggleRef}
              type="button"
              onClick={() => setCollapsed((value) => !value)}
              aria-expanded={!collapsed}
              aria-controls={`${id}-navigation ${id}-actions`}
              aria-label={t(collapsed ? 'adminExpandSidebar' : 'adminCollapseSidebar')}
              title={t(collapsed ? 'adminExpandSidebar' : 'adminCollapseSidebar')}
              className="ml-auto w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-stone-600 hover:bg-black/5 hover:text-stone-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-600 transition-colors cursor-pointer"
            >
              <Menu className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <nav
            id={`${id}-navigation`}
            aria-label={navigationLabel}
            hidden={collapsed}
            className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain p-3 custom-scrollbar"
          >
            {menuItems.map((item, index) => {
              const isActive = activeMenu === item.id;
              const isGroup = Boolean(item.subItems);
              const isOpen = isGroup && isActive && !groupCollapsed;
              const isCurrentPage = isActive && !isGroup;
              const subMenuId = `${id}-group-${index}`;
              const menuStyle = isCurrentPage ? 'bg-[#252823] font-semibold text-white'
                : isActive ? 'font-bold text-[#252823] hover:bg-[#E2D8C8]'
                : 'font-medium text-[#5A5143] hover:bg-[#E2D8C8]';
              return (
                <div key={item.id} className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (isGroup && isActive) {
                        setGroupCollapsed((value) => !value);
                      } else {
                        select(item.id, item.subItems?.[0]?.id, { keepSidebarOpen: isGroup });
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
                              onClick={() => select(item.id, subItem.id)}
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

        {children}

        <div id={`${id}-actions`} hidden={collapsed} className="p-3 shrink-0 border-t border-[#D3BF9C] space-y-1.5 relative">
          {actions.map((action) => {
            const current = activeMenu === action.id;
            return (
              <button
                key={action.id}
                type="button"
                onClick={() => select(action.id)}
                aria-current={current ? 'page' : undefined}
                className={`w-full text-left flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  current ? 'bg-[#252823] text-white' : 'text-[#8A8173] hover:bg-[#E2D8C8] hover:text-[#252823]'
                }`}
              >
                <span>{action.label}</span>
                {action.count > 0 && (
                  <span className={`px-1.5 rounded-full text-[10px] font-bold ${
                    current ? 'bg-white text-[#252823]' : 'bg-[#252823] text-[#FAF6EB]'
                  }`}>
                    {action.count > 99 ? '99+' : action.count}
                  </span>
                )}
              </button>
            );
          })}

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
    </>
  );
}
