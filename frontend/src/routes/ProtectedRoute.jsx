import React from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth, resolveStaffDashboard } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';

export const PageLoadingScreen = () => {
  const { language } = useLanguage();
  return (
    <div className="w-screen h-screen flex items-center justify-center bg-[#FAF6EB]">
      <div className="flex flex-col items-center gap-3">
        <div className="w-8 h-8 border-3 border-[#D3BF9C] border-t-[#252823] rounded-full animate-spin" />
        <span className="text-xs text-stone-600 font-semibold tracking-wider uppercase">
          {language === 'VI' ? 'Đang tải...' : 'Loading...'}
        </span>
      </div>
    </div>
  );
};

export const ProtectedRoute = ({ children, requireAdmin = false }) => {
  const { currentUser, isLoading, isAdmin, isRobot } = useAuth();

  if (isLoading) {
    return <PageLoadingScreen />;
  }

  if (!currentUser) {
    return <Navigate to="/login" replace />;
  }

  if (isRobot) {
    return <Navigate to="/robot" replace />;
  }

  if (requireAdmin && !isAdmin) {
    const dash = resolveStaffDashboard(currentUser).replace('_', '-');
    return <Navigate to={`/staff/${dash}`} replace />;
  }

  return children;
};

export const RobotProtectedRoute = ({ children }) => {
  const { currentUser, isLoading, isAdmin, isRobot } = useAuth();

  if (isLoading) {
    return <PageLoadingScreen />;
  }

  if (!currentUser) {
    return <Navigate to="/login" replace />;
  }

  if (!isRobot) {
    if (isAdmin) {
      return <Navigate to="/admin/portal" replace />;
    }
    const dash = resolveStaffDashboard(currentUser).replace('_', '-');
    return <Navigate to={`/staff/${dash}`} replace />;
  }

  return children;
};
