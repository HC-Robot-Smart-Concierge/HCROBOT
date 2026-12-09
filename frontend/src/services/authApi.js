// =======================================================================
// AURORA OS - AUTHENTICATION & JWT SERVICE
// =======================================================================

const AUTH_URL = '/api/v1/auth';
const TOKEN_KEY = 'aurora_jwt_token';
const USER_KEY = 'aurora_user_profile';
export const AUTH_EXPIRED_EVENT = 'aurora:auth-expired';

const LOGIN_API_PATH = `${AUTH_URL}/login`;
const LOGOUT_API_PATH = `${AUTH_URL}/logout`;

let installedFetchState = null;

export function clearLocalAuthSession() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem('aurora_user');
    localStorage.removeItem('aurora_active_view');
    localStorage.removeItem('aurora_active_menu');
  } catch {
    // Ignore storage access errors in restricted browser contexts.
  }
}

export function getAuthHeaders(extraHeaders = {}) {
  const token = getStoredToken();
  return token
    ? { ...extraHeaders, Authorization: `Bearer ${token}` }
    : { ...extraHeaders };
}

export function notifyAuthExpired(detail = {}) {
  const hadSession = Boolean(getStoredToken() || getStoredUser());
  clearLocalAuthSession();
  if (!hadSession && !detail?.force) {
    return false;
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(
      new CustomEvent(AUTH_EXPIRED_EVENT, {
        detail: {
          status: detail?.status ?? 401,
          url: detail?.url ?? null,
          reason: detail?.reason ?? 'unauthorized',
        },
      })
    );
  }
  return true;
}

function resolveSameOriginApiPath(input) {
  const rawUrl =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : typeof Request !== 'undefined' && input instanceof Request
          ? input.url
          : '';

  if (!rawUrl) return null;
  if (rawUrl.startsWith('/api/v1/') && !rawUrl.startsWith('//')) {
    return rawUrl.split('?')[0];
  }

  const baseOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : null;
  if (!baseOrigin) return null;

  try {
    const parsed = new URL(rawUrl, baseOrigin);
    if (parsed.origin === baseOrigin && parsed.pathname.startsWith('/api/v1/')) {
      return parsed.pathname;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Installs an idempotent same-origin `/api/v1/` fetch interceptor:
 * - Automatically attaches `Authorization: Bearer <token>` when a JWT is stored (except `/api/v1/auth/login`)
 *   without forcing `Content-Type` (preserving `FormData` multipart boundaries).
 * - Never leaks the JWT to cross-origin URLs (e.g., Pi 5 LAN IPs or external services).
 * - Automatically clears local auth state and emits `aurora:auth-expired` on HTTP 401.
 */
export function installAuthFetchInterceptor() {
  if (typeof globalThis === 'undefined' || typeof globalThis.fetch !== 'function') {
    return () => {};
  }

  if (installedFetchState && globalThis.fetch === installedFetchState.wrappedFetch) {
    return installedFetchState.uninstall;
  }

  const originalFetch = globalThis.fetch.bind(globalThis);

  const wrappedFetch = async (input, init) => {
    const apiPath = resolveSameOriginApiPath(input);
    if (!apiPath) {
      return originalFetch(input, init);
    }

    const isLoginPath = apiPath === LOGIN_API_PATH;
    const isLogoutPath = apiPath === LOGOUT_API_PATH;
    const storedToken = getStoredToken();

    let nextInput = input;
    let nextInit = init;
    let hadAuthHeader = false;

    if (typeof Request !== 'undefined' && input instanceof Request) {
      const headers = new Headers(init?.headers || input.headers);
      if (storedToken && !isLoginPath && !headers.has('authorization')) {
        headers.set('Authorization', `Bearer ${storedToken}`);
      }
      hadAuthHeader = headers.has('authorization');
      if (storedToken && !isLoginPath) {
        nextInput = new Request(input, { ...init, headers });
        nextInit = undefined;
      }
    } else {
      const headers = new Headers(init?.headers || undefined);
      if (storedToken && !isLoginPath && !headers.has('authorization')) {
        headers.set('Authorization', `Bearer ${storedToken}`);
        nextInit = { ...(init || {}), headers };
      }
      hadAuthHeader = headers.has('authorization');
    }

    const response = await originalFetch(nextInput, nextInit);

    if (
      response &&
      response.status === 401 &&
      !isLoginPath &&
      !isLogoutPath &&
      (hadAuthHeader || Boolean(getStoredToken()) || Boolean(getStoredUser()))
    ) {
      const authError = response.headers?.get?.('X-Auth-Error');
      notifyAuthExpired({
        status: 401,
        url: apiPath,
        reason: authError || 'unauthorized',
      });
    }

    return response;
  };

  const uninstall = () => {
    if (globalThis.fetch === wrappedFetch) {
      globalThis.fetch = originalFetch;
    }
    if (installedFetchState?.wrappedFetch === wrappedFetch) {
      installedFetchState = null;
    }
  };

  installedFetchState = { wrappedFetch, uninstall };
  globalThis.fetch = wrappedFetch;
  return uninstall;
}

/**
 * Perform login via the FastAPI backend.
 */
export async function loginUser(username, password) {
  const usernameClean = username.trim().toLowerCase();

  try {
    const response = await fetch(`${AUTH_URL}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: usernameClean, password }),
    });

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      return {
        success: false,
        errorCode: response.status === 401 ? 'INVALID_CREDENTIALS' : 'SERVER_ERROR',
        error: data?.detail || 'Tên đăng nhập hoặc mật khẩu không chính xác.',
      };
    }

    localStorage.setItem(TOKEN_KEY, data.access_token);
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    return {
      success: true,
      token: data.access_token,
      user: data.user,
      targetDashboard: data.target_dashboard,
    };
  } catch (error) {
    console.error('[AuthApi] Backend authentication is unavailable.', error);
    return {
      success: false,
      errorCode: 'NETWORK_ERROR',
      error: 'Không thể kết nối tới máy chủ xác thực. Vui lòng thử lại sau.',
    };
  }
}

export function getStoredUser() {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function getStoredToken() {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export async function logoutUser() {
  const token = getStoredToken();
  if (token) {
    try {
      await fetch(`${AUTH_URL}/logout`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });
    } catch (e) {
      console.warn('[AuthApi] Backend logout notification warning:', e);
    }
  }
  clearLocalAuthSession();
}

export function updateStoredUser(updatedUser) {
  try {
    localStorage.setItem(USER_KEY, JSON.stringify(updatedUser));
    localStorage.setItem('aurora_user', JSON.stringify(updatedUser));
  } catch (e) {
    console.error('Failed to save user to localStorage', e);
  }
}

/**
 * Fetch latest user profile from FastAPI backend using stored JWT token.
 */
export async function fetchCurrentUser() {
  const token = getStoredToken();
  if (!token) {
    if (getStoredUser()) {
      clearLocalAuthSession();
    }
    return null;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const response = await fetch(`${AUTH_URL}/me`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (response.status === 401 || response.status === 403) {
      const authError = response.headers?.get?.('X-Auth-Error');
      notifyAuthExpired({
        status: response.status,
        url: `${AUTH_URL}/me`,
        reason: authError || 'unauthorized',
      });
      return null;
    }

    if (!response.ok) return null;

    const user = await response.json();
    if (user) {
      updateStoredUser(user);
      return user;
    }
  } catch (err) {
    console.warn('[AuthApi] Failed to fetch current user from backend:', err);
  }
  return null;
}

/**
 * Đổi mật khẩu tài khoản nhân viên qua backend (/api/v1/auth/change-password)
 */
export async function changePassword(currentPassword, newPassword, username = null) {
  const token = getStoredToken();
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  try {
    const response = await fetch(`${AUTH_URL}/change-password`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        current_password: currentPassword,
        new_password: newPassword,
        username,
      }),
    });

    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        success: false,
        error: data?.detail || 'Không thể đổi mật khẩu.',
      };
    }

    return {
      success: true,
      message: data?.message || 'Mật khẩu đã được cập nhật thành công!',
    };
  } catch (error) {
    return {
      success: false,
      error: 'Lỗi mạng khi kết nối tới máy chủ.',
    };
  }
}

/**
 * Cập nhật thông tin profile cá nhân qua backend (/api/v1/auth/profile)
 */
export async function updateUserProfile(profileData) {
  const token = getStoredToken();
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  try {
    const response = await fetch(`${AUTH_URL}/profile`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(profileData),
    });

    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        success: false,
        error: data?.detail || 'Không thể cập nhật hồ sơ.',
      };
    }

    if (data) {
      updateStoredUser(data);
    }

    return {
      success: true,
      user: data,
    };
  } catch (error) {
    return {
      success: false,
      error: 'Lỗi mạng khi cập nhật hồ sơ.',
    };
  }
}

