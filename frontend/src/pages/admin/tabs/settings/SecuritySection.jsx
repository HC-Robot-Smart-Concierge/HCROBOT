import React, { useState } from 'react';
import { changeStaffPassword, updateStaffProfile } from '../../../../services/operationsApi';
import { handleNumericKeyDown, sanitizePhoneNumber } from '../../../../utils/numberInputHelper';
import { useLanguage } from '../../../../context/LanguageContext';

export const SecuritySection = ({ showToast, currentUser = {} }) => {
  const { language } = useLanguage();
  const isEN = language === 'EN';

  // Password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  // Profile update state (Connected to PostgreSQL accounts table)
  const [fullName, setFullName] = useState(
    currentUser?.full_name || (isEN ? 'System Administrator' : 'Quản trị viên')
  );
  const [email, setEmail] = useState(currentUser?.email || 'admin@aurora.hotel');
  const [phone, setPhone] = useState(currentUser?.phone || '+84 90 123 4567');
  const [isUpdatingProfile, setIsUpdatingProfile] = useState(false);

  const handleChangePasswordSubmit = async (e) => {
    e.preventDefault();
    if (!newPassword || newPassword.length < 6) {
      showToast(
        isEN ? 'New password must be at least 6 characters!' : 'Mật khẩu mới phải có ít nhất 6 ký tự!'
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      showToast(isEN ? 'Password confirmation does not match!' : 'Mật khẩu xác nhận không khớp!');
      return;
    }

    setIsChangingPassword(true);
    try {
      const res = await changeStaffPassword(currentPassword, newPassword, currentUser?.username || 'admin');
      if (res && (res.message || res.success)) {
        showToast(
          isEN
            ? 'Admin account password updated successfully!'
            : 'Đã đổi mật khẩu tài khoản Admin thành công!'
        );
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
      } else {
        showToast(
          isEN
            ? 'Password change failed. Please verify your current password.'
            : 'Đổi mật khẩu không thành công. Vui lòng kiểm tra mật khẩu hiện tại.'
        );
      }
    } catch {
      showToast(
        isEN
          ? 'Error connecting to password update server.'
          : 'Lỗi khi kết nối tới máy chủ đổi mật khẩu.'
      );
    } finally {
      setIsChangingPassword(false);
    }
  };

  const handleUpdateProfileSubmit = async (e) => {
    e.preventDefault();
    setIsUpdatingProfile(true);
    try {
      const res = await updateStaffProfile({
        username: currentUser?.username || 'admin',
        full_name: fullName,
        email,
        phone,
      });
      if (res) {
        showToast(
          isEN
            ? 'Administrator profile updated successfully!'
            : 'Đã cập nhật hồ sơ cá nhân Quản trị viên thành công!'
        );
      }
    } catch {
      showToast(
        isEN ? 'Failed to update profile information.' : 'Lỗi khi cập nhật thông tin hồ sơ.'
      );
    } finally {
      setIsUpdatingProfile(false);
    }
  };

  return (
    <div className="space-y-4 animate-in fade-in duration-200">
      {/* Admin Account & Password Management (Connected directly to PostgreSQL Auth API) */}
      <div className="bg-white rounded-2xl border overflow-hidden" style={{ borderColor: '#BFBFBD' }}>
        <div
          className="px-5 py-4 border-b"
          style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}
        >
          <h3 className="text-sm font-bold" style={{ color: '#262626' }}>
            {isEN ? 'Admin Account & Password Management' : 'Tài Khoản Quản Trị & Đổi Mật Khẩu'}
          </h3>
          <p className="text-xs mt-0.5" style={{ color: '#8C8C8C' }}>
            {isEN
              ? 'Update administrator identity and login credentials directly in the system database.'
              : 'Cập nhật thông tin định danh và mật khẩu đăng nhập trực tiếp trên cơ sở dữ liệu hệ thống.'}
          </p>
        </div>

        <div className="p-5 grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
          {/* Left Form: Profile Details */}
          <form
            onSubmit={handleUpdateProfileSubmit}
            className="space-y-4 pr-0 lg:pr-5 border-b lg:border-b-0 lg:border-r pb-5 lg:pb-0"
            style={{ borderColor: '#E9E5DC' }}
          >
            <div className="font-bold text-xs uppercase tracking-wider" style={{ color: '#262626' }}>
              {isEN ? 'Administrator Profile' : 'Thông Tin Hồ Sơ Quản Trị'}
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase mb-1" style={{ color: '#8C8C8C' }}>
                {isEN ? 'FULL NAME' : 'HỌ VÀ TÊN'}
              </label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full px-3.5 py-2 border rounded-xl font-semibold focus:outline-none"
                style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold uppercase mb-1" style={{ color: '#8C8C8C' }}>
                  EMAIL
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3.5 py-2 border rounded-xl font-medium focus:outline-none"
                  style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase mb-1" style={{ color: '#8C8C8C' }}>
                  {isEN ? 'PHONE NUMBER' : 'SỐ ĐIỆN THOẠI'}
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  maxLength={15}
                  value={phone}
                  onKeyDown={(e) => handleNumericKeyDown(e, { allowPlus: true })}
                  onChange={(e) => setPhone(sanitizePhoneNumber(e.target.value, 15))}
                  className="w-full px-3.5 py-2 border rounded-xl font-medium focus:outline-none"
                  style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isUpdatingProfile}
              className="px-4 py-2 rounded-xl font-semibold text-xs cursor-pointer transition-all hover:opacity-90"
              style={{ backgroundColor: '#262626', color: '#F2EFE9' }}
            >
              {isUpdatingProfile
                ? (isEN ? 'Updating...' : 'Đang cập nhật...')
                : (isEN ? 'Save Profile Changes' : 'Lưu Thay Đổi Hồ Sơ')}
            </button>
          </form>

          {/* Right Form: Change Password */}
          <form onSubmit={handleChangePasswordSubmit} className="space-y-4">
            <div className="font-bold text-xs uppercase tracking-wider" style={{ color: '#262626' }}>
              {isEN ? 'Change Login Password' : 'Đổi Mật Khẩu Đăng Nhập'}
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase mb-1" style={{ color: '#8C8C8C' }}>
                {isEN ? 'CURRENT PASSWORD' : 'MẬT KHẨU HIỆN TẠI'}
              </label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder={isEN ? 'Enter current password...' : 'Nhập mật khẩu hiện tại...'}
                className="w-full px-3.5 py-2 border rounded-xl focus:outline-none"
                style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold uppercase mb-1" style={{ color: '#8C8C8C' }}>
                  {isEN ? 'NEW PASSWORD' : 'MẬT KHẨU MỚI'}
                </label>
                <input
                  type="password"
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={isEN ? 'At least 6 characters...' : 'Tối thiểu 6 ký tự...'}
                  className="w-full px-3.5 py-2 border rounded-xl focus:outline-none"
                  style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase mb-1" style={{ color: '#8C8C8C' }}>
                  {isEN ? 'CONFIRM PASSWORD' : 'XÁC NHẬN MẬT KHẨU'}
                </label>
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={isEN ? 'Re-enter new password...' : 'Nhập lại mật khẩu mới...'}
                  className="w-full px-3.5 py-2 border rounded-xl focus:outline-none"
                  style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isChangingPassword}
              className="px-4 py-2 rounded-xl border font-semibold text-xs cursor-pointer transition-all hover:bg-[#E9E5DC]"
              style={{ backgroundColor: '#F2EFE9', borderColor: '#BFBFBD', color: '#262626' }}
            >
              {isChangingPassword
                ? (isEN ? 'Updating...' : 'Đang cập nhật...')
                : (isEN ? 'Update Password' : 'Xác Nhận Đổi Mật Khẩu')}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
