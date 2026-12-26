import React, { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { loginUser } from '../../services/authApi';
import { useLanguage } from '../../context/LanguageContext';

const LOGIN_COPY = {
  VI: {
    backHome: '← Trang Chủ',
    brandLabel: 'HC-ROBOT Staff',
    title: 'Đăng Nhập Hệ Thống',
    subtitle: 'Cổng làm việc dành cho Nhân viên & Trợ lý HC-Robot',
    usernameLabel: 'Tên đăng nhập',
    usernamePlaceholder: 'Ví dụ: reception, roomservice, admin',
    passwordLabel: 'Mật khẩu',
    passwordPlaceholder: 'Nhập mật khẩu',
    showPassword: 'Hiện mật khẩu',
    hidePassword: 'Ẩn mật khẩu',
    submit: 'Đăng Nhập Hệ Thống',
    loading: 'Đang đăng nhập...',
    missingFields: 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.',
    invalidCredentials: 'Tên đăng nhập hoặc mật khẩu không chính xác.',
    networkError: 'Không thể kết nối tới máy chủ xác thực. Vui lòng thử lại sau.',
    genericError: 'Đăng nhập không thành công. Vui lòng kiểm tra lại.',
    activeRobot: 'Tài khoản này đang được dùng trên một màn hình robot khác. Chuyển sang máy này sẽ đăng xuất màn hình đó và có thể ngắt cuộc trò chuyện với khách.',
    keepSession: 'Giữ phiên hiện tại',
    switchSession: 'Chuyển sang máy này',
    replaced: 'Phiên robot đã được chuyển sang thiết bị khác.',
    expired: 'Phiên đăng nhập không còn hợp lệ. Vui lòng đăng nhập lại.',
  },
  EN: {
    backHome: '← Home',
    brandLabel: 'HC-ROBOT Staff',
    title: 'Staff Sign In',
    subtitle: 'Workspace portal for HC-Robot Staff & Assistants',
    usernameLabel: 'Username',
    usernamePlaceholder: 'e.g. reception, roomservice, admin',
    passwordLabel: 'Password',
    passwordPlaceholder: 'Enter password',
    showPassword: 'Show password',
    hidePassword: 'Hide password',
    submit: 'Sign In',
    loading: 'Signing in...',
    missingFields: 'Please enter both username and password.',
    invalidCredentials: 'Invalid username or password.',
    networkError: 'Unable to reach the authentication server. Please try again.',
    genericError: 'Sign in failed. Please check your credentials and try again.',
    activeRobot: 'Another robot screen is using this account. Switching to this device will sign out that screen and may interrupt a guest conversation.',
    keepSession: 'Keep current session',
    switchSession: 'Switch to this device',
    replaced: 'The robot session was transferred to another device.',
    expired: 'Your session is no longer valid. Please sign in again.',
  },
};

export const LoginPage = ({ onLoginSuccess = () => {}, onBackToHome = () => {}, sessionReason }) => {
  const { language } = useLanguage();
  const copy = LOGIN_COPY[language] || LOGIN_COPY.EN;
  const isEn = language !== 'VI';

  const [username, setUsername] = useState('reception');
  const [password, setPassword] = useState('123456');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);
  const [confirmSwitch, setConfirmSwitch] = useState(false);

  const resolveLoginError = (result) => {
    if (result?.errorCode === 'INVALID_CREDENTIALS') return copy.invalidCredentials;
    if (result?.errorCode === 'NETWORK_ERROR') return copy.networkError;
    const raw = String(result?.error || '').trim();
    if (!raw) return copy.genericError;
    if (isEn) {
      const lower = raw.toLowerCase();
      if (lower.includes('không chính xác') || lower.includes('invalid') || lower.includes('incorrect')) {
        return copy.invalidCredentials;
      }
      if (lower.includes('kết nối') || lower.includes('network')) {
        return copy.networkError;
      }
      if (lower.includes('vô hiệu hóa') || lower.includes('inactive')) {
        return 'This account is inactive. Please contact an administrator.';
      }
    }
    return raw;
  };

  const signIn = async (replaceRobotSession = false) => {
    if (isLoading) return;
    if (!username || !password) {
      setErrorMessage(copy.missingFields);
      return;
    }

    setIsLoading(true);
    setErrorMessage(null);

    const result = await loginUser(username, password, { replaceRobotSession });
    setIsLoading(false);
    setConfirmSwitch(result.errorCode === 'ROBOT_SESSION_ACTIVE');
    if (result.errorCode === 'ROBOT_SESSION_ACTIVE') return;

    if (result.success) {
      onLoginSuccess(result.user, result.targetDashboard);
    } else {
      setErrorMessage(resolveLoginError(result));
    }
  };

  return (
    <div className="w-full h-full min-h-screen bg-[#F7F3EA] flex flex-col justify-between font-sans select-none overflow-y-auto custom-scrollbar px-4 md:px-6 mobile-safe-header pt-10 pb-6 text-[#252823]">
      {/* Top Header */}
      <div className="max-w-md w-full mx-auto flex items-center justify-between py-2">
        <button
          onClick={onBackToHome}
          className="px-3.5 py-1.5 rounded-full bg-[#FAF6EB] hover:bg-[#F2ECE1] border border-[#C4AB82] text-xs font-bold text-[#252823] transition-all cursor-pointer shadow-xs"
        >
          {copy.backHome}
        </button>

        <div className="text-xs text-stone-600 font-bold tracking-tight">
          {copy.brandLabel}
        </div>
      </div>

      {/* Main Login Card Container */}
      <div className="max-w-md w-full mx-auto my-auto py-4">
        <div className="bg-white rounded-3xl border border-[#C4AB82] shadow-xl p-5 md:p-8 space-y-5">
          {/* Brand Header */}
          <div className="text-center space-y-1.5">
            <h2 className="text-xl font-black text-[#252823] tracking-tight">
              {copy.title}
            </h2>
            <p className="text-xs text-stone-600 font-medium">
              {copy.subtitle}
            </p>
          </div>

          {/* Error Banner */}
          {sessionReason && !errorMessage && !confirmSwitch && sessionReason !== 'LOGGED_OUT' && (
            <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
              {sessionReason === 'SESSION_REPLACED' ? copy.replaced : copy.expired}
            </p>
          )}
          {errorMessage && (
            <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs font-bold text-red-700">
              {errorMessage}
            </div>
          )}

          {/* Login Form */}
          <form onSubmit={e => { e.preventDefault(); if (!confirmSwitch) signIn(); }} className="space-y-4">
            <div>
              <label className="block text-[11px] font-bold text-stone-600 uppercase tracking-wider mb-1.5">
                {copy.usernameLabel}
              </label>
              <input
                type="text"
                placeholder={copy.usernamePlaceholder}
                value={username}
                disabled={isLoading}
                onChange={(e) => { setUsername(e.target.value); setConfirmSwitch(false); }}
                required
                className="w-full px-4 py-2.5 rounded-2xl bg-[#FCFAF4] border border-[#E0D0B4] text-xs font-bold text-stone-900 outline-none focus:border-stone-600 transition-colors"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-stone-600 uppercase tracking-wider mb-1.5">
                {copy.passwordLabel}
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  placeholder={copy.passwordPlaceholder}
                  value={password}
                  disabled={isLoading}
                  onChange={(e) => { setPassword(e.target.value); setConfirmSwitch(false); }}
                  required
                  className="w-full pl-4 pr-11 py-2.5 rounded-2xl bg-[#FCFAF4] border border-[#E0D0B4] text-xs font-bold text-stone-900 outline-none focus:border-stone-600 transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-stone-500 hover:text-stone-700 p-1 cursor-pointer transition-colors"
                  title={showPassword ? copy.hidePassword : copy.showPassword}
                >
                  {showPassword ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            {confirmSwitch ? (
              <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
                <p role="alert" className="text-sm text-amber-950">{copy.activeRobot}</p>
                <button type="button" disabled={isLoading}
                  onClick={() => { setConfirmSwitch(false); setPassword(''); }}
                  className="w-full rounded-xl bg-stone-900 px-3 py-3 text-sm font-semibold text-white">
                  {copy.keepSession}
                </button>
                <button type="button" disabled={isLoading} onClick={() => signIn(true)}
                  className="w-full rounded-xl border border-amber-300 bg-white px-3 py-3 text-sm font-semibold text-stone-900">
                  {isLoading ? copy.loading : copy.switchSession}
                </button>
              </div>
            ) : <button
              type="submit"
              disabled={isLoading}
              className="w-full py-3 rounded-2xl bg-[#9E8055] hover:bg-[#86693F] text-white text-xs font-bold transition-all shadow-md cursor-pointer disabled:opacity-60 mt-2"
            >
              {isLoading ? copy.loading : copy.submit}
            </button>}
          </form>
        </div>
      </div>

      {/* Bottom Spacer */}
      <div className="py-2" />
    </div>
  );
};
