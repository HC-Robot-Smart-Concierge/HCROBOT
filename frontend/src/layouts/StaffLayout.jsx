import React from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useNotifications } from '../context/NotificationContext';
import { useStaffText } from '../context/StaffLanguage';

import { RoomServiceFrame } from '../components/dashboard/RoomServiceFrame';
import { ToastNotification } from '../components/dashboard/ToastNotification';

// Modals
import { FeedbackModal } from '../components/common/FeedbackModal';
import { NotificationCenterModal } from '../components/common/NotificationCenterModal';
import { QuickRequestModal } from '../components/common/QuickRequestModal';
import { UserProfileModal } from '../components/common/UserProfileModal';

export const StaffLayout = () => {
  const { currentUser, logout, setCurrentUser, resolveStaffDashboard } = useAuth();
  const st = useStaffText();
  const {
    notifications,
    unreadNotifCount,
    toastMessage,
    showNotification,
    dismissNotification,
    handleToggleRead,
    handleMarkAllRead,
    handleDelete,
    showNotifModal,
    setShowNotifModal,
    showQuickRequestModal,
    setShowQuickRequestModal,
    showProfileModal,
    setShowProfileModal,
    showFeedbackModal,
    setShowFeedbackModal,
    feedbackSessionId,
  } = useNotifications();

  const navigate = useNavigate();
  const location = useLocation();

  // Determine activeView & activeMenu from current path
  const path = location.pathname;
  const staffDefaultView = resolveStaffDashboard ? resolveStaffDashboard(currentUser) : 'room_service';
  let activeView = staffDefaultView;
  let activeMenu = 'Dashboard';

  if (path.includes('/staff/reception')) activeView = 'reception';
  else if (path.includes('/staff/room-service')) activeView = 'room_service';
  else if (path.includes('/staff/housekeeping')) activeView = 'room_service';
  else if (path.includes('/staff/bell-services')) activeView = 'bell_services';
  else if (path.includes('/staff/maintenance')) activeView = 'maintenance';
  else if (path.includes('/staff/kitchen')) activeView = 'kitchen';
  else if (path.includes('/staff/concierge')) activeView = 'concierge';
  else if (path.includes('/staff/overview')) activeView = 'overview';

  if (path === '/staff/requests') activeMenu = 'Requests';
  else if (path === '/staff/my-tasks') activeMenu = 'MyTasks';
  else if (path === '/staff/kitchen-menu') activeMenu = 'KitchenMenu';
  else if (path === '/staff/room-service-menu') activeMenu = 'RoomServiceMenu';
  else if (path === '/staff/maintenance-catalog') activeMenu = 'MaintenanceCatalog';
  else if (path === '/staff/history') activeMenu = 'History';
  else if (path === '/staff/notifications') activeMenu = 'Notifications';
  else if (path === '/staff/profile') activeMenu = 'Profile';
  else if (path === '/staff/settings') activeMenu = 'Settings';
  else if (activeView === 'concierge') {
    const searchParams = new URLSearchParams(location.search);
    const tab = searchParams.get('tab') || 'live_call';
    if (tab === 'emotion_alerts') activeMenu = 'EmotionAlerts';
    else if (tab === 'recordings') activeMenu = 'Recordings';
    else if (tab === 'taxi') activeMenu = 'Taxi';
    else if (tab === 'feedback') activeMenu = 'Feedback';
    else activeMenu = 'LiveCalls';
  } else {
    activeMenu = 'Dashboard';
  }

  // Handle sidebar navigation
  const handleSelectMenu = (menuId) => {
    switch (menuId) {
      case 'Dashboard':
        navigate(`/staff/${activeView.replace('_', '-')}`);
        break;
      case 'Requests':
        navigate('/staff/requests');
        break;
      case 'MyTasks':
        navigate('/staff/my-tasks');
        break;
      case 'KitchenMenu':
        navigate('/staff/kitchen-menu');
        break;
      case 'RoomServiceMenu':
        navigate('/staff/room-service-menu');
        break;
      case 'MaintenanceCatalog':
        navigate('/staff/maintenance-catalog');
        break;
      case 'History':
        navigate('/staff/history');
        break;
      case 'Notifications':
        navigate('/staff/notifications');
        break;
      case 'Profile':
        navigate('/staff/profile');
        break;
      case 'Settings':
        navigate('/staff/settings');
        break;
      case 'LiveCalls':
        navigate('/staff/concierge?tab=live_call');
        break;
      case 'EmotionAlerts':
        navigate('/staff/concierge?tab=emotion_alerts');
        break;
      case 'Recordings':
        navigate('/staff/concierge?tab=recordings');
        break;
      case 'Taxi':
        navigate('/staff/concierge?tab=taxi');
        break;
      case 'Feedback':
        navigate('/staff/concierge?tab=feedback');
        break;
      default:
        navigate(`/staff/${activeView.replace('_', '-')}`);
    }
  };

  const handleLogout = async () => {
    await logout();
    showNotification(st('Signed out successfully.'));
    navigate('/');
  };

  return (
    <div className="w-full h-screen overflow-hidden bg-[#FAF8F5] text-[#1A1917] flex flex-col font-sans select-none relative">
      {/* Toast Notification */}
      <ToastNotification message={toastMessage} onClose={dismissNotification} />

      {/* Main Staff Frame: Sidebar + Content */}
      <RoomServiceFrame portal={activeView} activeMenu={activeMenu} onSelectMenu={handleSelectMenu}
        currentUser={currentUser} onLogout={handleLogout} unreadNotifCount={unreadNotifCount}>
        <Outlet />
      </RoomServiceFrame>

      {/* Global Modals */}
      <FeedbackModal
        isOpen={showFeedbackModal}
        onClose={() => setShowFeedbackModal(false)}
        sessionId={feedbackSessionId}
        onFeedbackSubmitted={(rating) => {
          showNotification(st("Thank you for rating our service {0} stars.", rating));
        }}
      />

      <NotificationCenterModal
        isOpen={showNotifModal}
        onClose={() => setShowNotifModal(false)}
        notifications={notifications}
        onToggleRead={handleToggleRead}
        onMarkAllRead={handleMarkAllRead}
        onDeleteNotification={handleDelete}
        department={currentUser?.department || 'Staff'}
      />

      <QuickRequestModal
        isOpen={showQuickRequestModal}
        onClose={() => setShowQuickRequestModal(false)}
        onCreated={() => {
          showNotification(st('Request created and dispatched.'));
        }}
      />

      <UserProfileModal
        isOpen={showProfileModal}
        onClose={() => setShowProfileModal(false)}
        onUserUpdated={(updated) => {
          setCurrentUser(updated);
          showNotification(st('Staff profile updated successfully.'));
        }}
      />
    </div>
  );
};
