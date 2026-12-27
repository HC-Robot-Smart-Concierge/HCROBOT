import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import {
  AUTH_EXPIRED_EVENT,
  clearLocalAuthSession,
  getStoredToken,
  getStoredUser,
  fetchCurrentUser,
  logoutUser,
  notifyAuthExpired,
  updateStoredUser,
} from '../services/authApi';

const AuthContext = createContext(null);

export const STAFF_DASHBOARDS = [
  'reception',
  'room_service',
  'housekeeping',
  'bell_services',
  'maintenance',
  'kitchen',
  'concierge',
];

export const isRobotUser = (user) => {
  if (!user) return false;
  const username = String(user.username || '').toLowerCase();
  const role = String(user.role || '').toLowerCase();
  const defaultDash = String(user.default_dashboard || user.defaultDashboard || '').toLowerCase();
  return (
    username === 'robot_01' ||
    username.startsWith('robot') ||
    role.includes('robot') ||
    defaultDash === 'robot_display'
  );
};

export const isAdminUser = (user) => {
  if (!user) return false;
  if (isRobotUser(user)) return false;
  const username = String(user.username || '').toLowerCase();
  const role = String(user.role || '').toLowerCase();
  const dept = String(user.department || '').toLowerCase();
  return (
    username === 'admin' ||
    role.includes('admin') ||
    (dept === 'executive' && !role.includes('robot')) ||
    dept === 'operations'
  );
};

export const resolveStaffDashboard = (user) => {
  if (!user) return 'landing';
  if (isRobotUser(user)) return 'robot_display';
  if (isAdminUser(user)) return 'admin_portal';

  // 1. Check department strictly
  const dept = String(user.department || '').toLowerCase();
  // Legacy housekeeping accounts now use the unified Room Service interface.
  if (dept.includes('housekeeping') || dept.includes('buồng')) return 'room_service';
  if (dept.includes('reception') || dept.includes('lễ tân') || dept.includes('front')) return 'reception';
  if (dept.includes('bell') || dept.includes('hành lý')) return 'bell_services';
  if (dept.includes('maintenance') || dept.includes('kỹ thuật')) return 'maintenance';
  if (dept.includes('kitchen') || dept.includes('bếp')) return 'kitchen';
  if (dept.includes('concierge') || dept.includes('trợ lý') || dept.includes('taxi')) return 'concierge';
  if (dept.includes('room') || dept.includes('phục vụ') || dept.includes('f&b')) return 'room_service';

  // 2. Check username
  const username = String(user.username || '').toLowerCase();
  if (username.includes('housekeeping')) return 'room_service';
  if (username.includes('reception')) return 'reception';
  if (username.includes('bell')) return 'bell_services';
  if (username.includes('maintenance')) return 'maintenance';
  if (username.includes('kitchen')) return 'kitchen';
  if (username.includes('taxi') || username.includes('concierge')) return 'concierge';
  if (username.includes('roomservice') || username.includes('room_service')) return 'room_service';

  // 3. Check role
  const role = String(user.role || '').toLowerCase();
  if (role.includes('housekeeping') || role.includes('buồng')) return 'room_service';
  if (role.includes('reception') || role.includes('lễ tân')) return 'reception';
  if (role.includes('bell') || role.includes('hành lý')) return 'bell_services';
  if (role.includes('maintenance') || role.includes('kỹ thuật')) return 'maintenance';
  if (role.includes('kitchen') || role.includes('bếp') || role.includes('chef')) return 'kitchen';
  if (role.includes('concierge') || role.includes('taxi')) return 'concierge';
  if (role.includes('room') || role.includes('phục vụ')) return 'room_service';

  // 4. Check explicit default_dashboard
  const dash = user.default_dashboard || user.defaultDashboard;
  if (dash && dash !== 'room_service') {
    return normalizeLegacyView(dash, user);
  }

  return 'room_service';
};

export const normalizeLegacyView = (view, user) => {
  if (isRobotUser(user)) return 'robot_display';
  if (isAdminUser(user)) {
    if (!view || view === 'manager_hub' || view === 'landing' || STAFF_DASHBOARDS.includes(view)) {
      return 'admin_portal';
    }
    return view;
  }
  if (view === 'robot_display') return 'robot_display';
  if (!view || view === 'manager_hub' || view === 'admin_portal' || view === 'admin_map') {
    return user ? resolveStaffDashboard(user) : 'landing';
  }
  const clean = String(view).toLowerCase().trim().replace(/[\s-]+/g, '_');
  if (['f&b', 'fb', 'food_beverage', 'roomservice', 'f_and_b', 'room_service'].includes(clean)) {
    return 'room_service';
  }
  if (['bellman', 'bell', 'bell_service', 'bell_services'].includes(clean)) {
    return 'bell_services';
  }
  if (['housekeeping', 'clean'].includes(clean)) {
    return 'room_service';
  }
  if (['maintenance', 'tech', 'technician'].includes(clean)) {
    return 'maintenance';
  }
  if (['reception', 'front_desk', 'frontdesk'].includes(clean)) {
    return 'reception';
  }
  if (['kitchen', 'bep', 'nha_bep', 'nhabep', 'chef', 'restaurant', 'nhahang', 'nha_hang'].includes(clean)) {
    return 'kitchen';
  }
  if (['taxi', 'datxe', 'dat_xe', 'transport', 'transportation'].includes(clean)) {
    return 'concierge';
  }
  if (['concierge', 'livecall', 'live_call', 'troly'].includes(clean)) {
    return 'concierge';
  }
  return clean;
};

export function AuthProvider({ children }) {
  const [currentUser, setCurrentUser] = useState(() => (getStoredToken() ? getStoredUser() : null));
  const [isLoading, setIsLoading] = useState(true);

  const syncProfile = useCallback(async () => {
    const token = getStoredToken();
    if (!token) {
      clearLocalAuthSession();
      setCurrentUser(null);
      setIsLoading(false);
      return;
    }
    try {
      const freshUser = await fetchCurrentUser();
      if (freshUser && getStoredToken() === token) {
        setCurrentUser(freshUser);
      } else if (!getStoredToken()) {
        setCurrentUser(null);
      }
    } catch (e) {
      console.warn('[AuthContext] syncProfile failed:', e);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    syncProfile();
  }, [syncProfile]);

  useEffect(() => {
    const handleAuthExpired = () => {
      setCurrentUser(null);
      setIsLoading(false);
    };

    const handleStorageChange = (event) => {
      if (event.key === 'aurora_jwt_token') syncProfile();
    };

    window.addEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
    window.addEventListener('storage', handleStorageChange);
    return () => {
      window.removeEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [syncProfile]);

  // Single active session watcher for Robot accounts (kicks old device immediately when another logs in)
  const robotSessionActive = isRobotUser(currentUser);
  const currentUserId = currentUser?.id || null;
  const watchedToken = robotSessionActive ? getStoredToken() : null;
  useEffect(() => {
    if (!watchedToken || !currentUserId) return undefined;
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return undefined;

    let cancelled = false;
    let ws = null;
    let reconnectTimer = null;
    let pingTimer = null;

    const clearTimers = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const connect = () => {
      if (cancelled) return;
      const token = watchedToken;
      if (token !== getStoredToken()) return;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/api/v1/auth/ws/session?token=${encodeURIComponent(token)}`;
      let kicked = false;

      try {
        ws = new WebSocket(wsUrl);
      } catch {
        reconnectTimer = setTimeout(connect, 4000);
        return;
      }

      ws.onopen = () => {
        clearTimers();
        pingTimer = setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send('ping');
            } catch {
              // ignore transient send errors
            }
          }
        }, 25000);
      };

      ws.onmessage = (event) => {
        if (cancelled || token !== getStoredToken()) return;
        if (event.data === 'pong') return;
        try {
          const data = JSON.parse(event.data);
          if (
            data?.type === 'session_replaced' ||
            data?.type === 'session_invalid' ||
            data?.type === 'session_logged_out'
          ) {
            kicked = true;
            clearTimers();
            notifyAuthExpired({
              status: 401,
              url: '/api/v1/auth/ws/session',
              reason: data?.reason || 'SESSION_REPLACED',
            }, token);
          }
        } catch {
          // ignore non-JSON frames
        }
      };

      ws.onclose = (event) => {
        clearTimers();
        if (cancelled || kicked || token !== getStoredToken()) return;
        if (event.code === 4401) {
          notifyAuthExpired({
            status: 401,
            url: '/api/v1/auth/ws/session',
            reason: event.reason || 'SESSION_REPLACED',
          }, token);
          return;
        }
        reconnectTimer = setTimeout(() => {
          if (!cancelled) {
            syncProfile();
            connect();
          }
        }, 4000);
      };

      ws.onerror = () => {
        // onclose handles reconnect
      };
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncProfile();
      }
    };

    connect();
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      clearTimers();
      document.removeEventListener('visibilitychange', handleVisibility);
      if (ws) {
        try {
          ws.onclose = null;
          ws.onmessage = null;
          ws.close(1000);
        } catch {
          // ignore close errors
        }
        ws = null;
      }
    };
  }, [watchedToken, currentUserId, syncProfile]);

  const login = (user, targetDashboard = null) => {
    if (user?.username === 'manager') {
      logoutUser();
      setCurrentUser(null);
      return { success: false, message: 'Tài khoản Housekeeping Manager không còn được hỗ trợ.' };
    }
    setCurrentUser(user);
    updateStoredUser(user);

    let resolvedDashboard;
    if (isRobotUser(user)) {
      resolvedDashboard = 'robot_display';
    } else if (isAdminUser(user)) {
      resolvedDashboard = 'admin_portal';
    } else {
      resolvedDashboard = resolveStaffDashboard(user);
    }
    return { success: true, resolvedDashboard };
  };

  const logout = async () => {
    await logoutUser();
    if (getStoredToken()) return false;
    setCurrentUser(null);
    return true;
  };

  const updateUser = (updated) => {
    setCurrentUser(updated);
    updateStoredUser(updated);
  };

  const value = {
    currentUser,
    setCurrentUser: updateUser,
    isLoading,
    isLoggedIn: !!currentUser,
    isAdmin: isAdminUser(currentUser),
    isRobot: isRobotUser(currentUser),
    login,
    logout,
    syncProfile,
    resolveStaffDashboard: (u = currentUser) => resolveStaffDashboard(u),
    normalizeLegacyView: (v) => normalizeLegacyView(v, currentUser),
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
