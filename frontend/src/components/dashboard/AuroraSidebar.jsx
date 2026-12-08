import React from 'react';
import {
  ConciergeBell,
  LayoutDashboard,
  Inbox,
  ClipboardCheck,
  History,
  Bell,
  User,
  LogOut,
  Home,
  PhoneCall,
  AlertTriangle,
  Film,
  Car,
  Star,
  UtensilsCrossed,
} from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';

export const AuroraSidebar = ({
  activeMenu = 'Dashboard',
  onSelectMenu = () => {},
  currentUser = { name: 'Elena Rossi', role: 'Online', avatar: null },
  onLogout = () => {},
  onBackToHome = () => {},
  referenceLayout = false,
  unreadNotifCount = 0,
  activeView = '',
}) => {
  const { t } = useLanguage();
  const user = currentUser || { name: 'Elena Rossi', role: 'Online', avatar: null };

  const deptLower = (user?.department || '').toLowerCase();
  const roleLower = (user?.role || '').toLowerCase();
  const usernameLower = (user?.username || '').toLowerCase();
  const defaultDashLower = (user?.default_dashboard || user?.defaultDashboard || '').toLowerCase();
  const isConcierge =
    activeView === 'concierge' ||
    deptLower.includes('concierge') ||
    roleLower.includes('concierge') ||
    defaultDashLower === 'concierge';

  const isKitchen =
    activeView === 'kitchen' ||
    deptLower.includes('kitchen') ||
    deptLower.includes('bếp') ||
    deptLower.includes('bep') ||
    roleLower.includes('kitchen') ||
    roleLower.includes('chef') ||
    roleLower.includes('bếp') ||
    usernameLower.includes('kitchen') ||
    defaultDashLower === 'kitchen' ||
    deptLower.includes('executive') ||
    roleLower.includes('admin') ||
    usernameLower === 'admin';

  const isRoomService =
    activeView === 'room_service' ||
    activeView === 'room-service' ||
    deptLower.includes('room service') ||
    deptLower.includes('roomservice') ||
    deptLower.includes('phục vụ phòng') ||
    deptLower.includes('phuc vu phong') ||
    roleLower.includes('room service') ||
    roleLower.includes('roomservice') ||
    usernameLower.includes('roomservice') ||
    usernameLower.includes('room_service') ||
    defaultDashLower === 'room_service' ||
    defaultDashLower === 'room-service' ||
    deptLower.includes('executive') ||
    roleLower.includes('admin') ||
    usernameLower === 'admin';

  const staffNavItems = isConcierge
    ? [
        { id: 'LiveCalls', label: 'Live Call Center', icon: PhoneCall },
        { id: 'Recordings', label: 'Call Recordings', icon: Film },
        { id: 'Taxi', label: 'Taxi Dispatch', icon: Car },
        { id: 'Feedback', label: 'Guest Feedback', icon: Star },
        { id: 'EmotionAlerts', label: 'Unhappy Guests', icon: AlertTriangle },
        { id: 'Requests', label: t('menuRequests'), icon: Inbox },
        ...(isKitchen ? [{ id: 'KitchenMenu', label: t('menuKitchenMenu'), icon: UtensilsCrossed }] : []),
        ...(isRoomService ? [{ id: 'RoomServiceMenu', label: t('menuRoomServiceMenu'), icon: ConciergeBell }] : []),
        { id: 'History', label: t('menuHistory'), icon: History },
        { id: 'Notifications', label: t('menuNotifications'), icon: Bell },
        { id: 'Profile', label: t('menuProfile'), icon: User },
      ]
    : [
        { id: 'Dashboard', label: t('menuDashboard'), icon: LayoutDashboard },
        { id: 'Requests', label: t('menuRequests'), icon: Inbox },
        ...(isKitchen ? [{ id: 'KitchenMenu', label: t('menuKitchenMenu'), icon: UtensilsCrossed }] : []),
        ...(isRoomService ? [{ id: 'RoomServiceMenu', label: t('menuRoomServiceMenu'), icon: ConciergeBell }] : []),
        { id: 'Notifications', label: t('menuNotifications'), icon: Bell },
        { id: 'Profile', label: t('menuProfile'), icon: User },
      ];

  return (
    <aside
      className={`h-full border-r hidden md:flex flex-col justify-between select-none shrink-0 font-sans ${
        referenceLayout
          ? 'w-[240px] bg-white border-[#E8DCC6] px-[19px] py-5'
          : 'w-64 bg-[#FAF6EB] border-[#E0D0B4] p-5'
      }`}
    >
      {/* Top Branding & Menu */}
      <div className={`flex flex-col ${referenceLayout ? 'space-y-[48px]' : 'space-y-6'}`}>
        {/* Brand Header */}
        <div className="px-2 pt-1 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <img
              src="/hc-robot-logo.png"
              alt="HC-Robot Logo"
              className="w-8 h-8 object-contain shrink-0 drop-shadow-xs"
            />
            <div>
              <h1 className="text-sm font-bold tracking-tight text-[#252823]">HC-ROBOT</h1>
              <p className="text-[10px] font-semibold tracking-wider text-[#4E4A42] uppercase mt-0.5">
                STAFF INTERFACE
              </p>
            </div>
          </div>

          <button
            onClick={onBackToHome}
            title="Back to Home"
            className={`p-1.5 rounded-xl bg-[#F2ECE1] hover:bg-[#ECE5D9] text-stone-600 hover:text-black transition-all cursor-pointer ${referenceLayout ? 'hidden' : ''}`}
          >
            <Home className="w-4 h-4" />
          </button>
        </div>

        <div className={`h-px bg-[#ECE5D9]/80 w-full ${referenceLayout ? 'hidden' : ''}`} />

        {/* Navigation Items */}
        <nav className="flex flex-col space-y-1.5">
          {staffNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeMenu === item.id;
            return (
              <React.Fragment key={item.id}>
                {referenceLayout && item.id === 'Notifications' && (
                  <div className="h-px bg-[#F2ECE1] mt-2 mb-2" />
                )}
                <button
                  onClick={() => onSelectMenu(item.id)}
                  className={`flex items-center justify-between transition-all text-left ${
                    referenceLayout
                      ? `h-10 px-3 rounded-[10px] text-[14px] font-normal ${
                          isActive ? 'bg-[#3F3F46] text-white' : 'text-[#555] hover:bg-[#F7F3EA]'
                        }`
                      : `px-3.5 py-2.5 rounded-full text-xs font-semibold ${
                          isActive
                            ? 'bg-[#3F3F46] text-white shadow-sm'
                            : 'text-[#3A3D36] hover:bg-[#F2ECE1] hover:text-[#252823]'
                        }`
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <Icon
                      className={`${referenceLayout ? 'w-[18px] h-[18px]' : 'w-4 h-4'} ${
                        isActive ? 'text-white' : 'text-[#4E4A42]'
                      }`}
                      strokeWidth={referenceLayout ? 1.8 : 2}
                    />
                    <span>{item.label}</span>
                  </div>

                  {item.id === 'Notifications' && unreadNotifCount > 0 && (
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      isActive ? 'bg-red-500 text-white' : 'bg-red-100 text-red-700'
                    }`}>
                      {unreadNotifCount}
                    </span>
                  )}
                </button>
              </React.Fragment>
            );
          })}
        </nav>
      </div>

      {/* Bottom User Card with Logout */}
      <div className={`${referenceLayout ? '' : 'pt-4 border-t border-[#E0D0B4]'} space-y-2`}>
        <div className={`group flex items-center gap-3 transition-all ${referenceLayout ? 'mx-2 p-3 rounded-[13px] bg-[#F7F3EA]' : 'p-2 rounded-2xl bg-[#F2ECE1]/70 border border-[#E0D0B4]/60 hover:bg-[#ECE5D9]'}`}>
          {user?.avatar_url || user?.avatar ? (
            <img
              src={user.avatar_url || user.avatar}
              alt={user.name || user.full_name || 'User'}
              className={`${referenceLayout ? 'w-7 h-7' : 'w-8 h-8'} rounded-full object-cover border border-white/50`}
            />
          ) : (
            <div className={`${referenceLayout ? 'w-7 h-7' : 'w-8 h-8'} rounded-full bg-[#252823] text-white flex items-center justify-center font-bold text-xs`}>
              <User className="w-4 h-4" />
            </div>
          )}
          <div className="flex-1 min-w-0">
            <p className="text-xs font-bold text-[#252823] truncate">
              {user?.name || user?.full_name || 'Staff Member'}
            </p>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
              <span className="text-[11px] font-medium text-[#4E4A42] truncate">
                {referenceLayout ? 'Online' : user?.role || 'Online'}
              </span>
            </div>
          </div>

          <button
            onClick={onLogout}
            title="Sign Out"
            className={`p-1.5 rounded-xl hover:bg-stone-300 text-stone-500 hover:text-red-600 transition-all cursor-pointer ${referenceLayout ? 'opacity-0 group-hover:opacity-100' : ''}`}
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </aside>
  );
};

