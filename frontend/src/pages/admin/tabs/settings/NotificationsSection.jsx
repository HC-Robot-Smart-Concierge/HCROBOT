import React from 'react';
import { ChevronDown } from 'lucide-react';
import { useLanguage } from '../../../../context/LanguageContext';

export const NotificationsSection = ({ settings, setSettings }) => {
  const { language } = useLanguage();
  const isEN = language === 'EN';

  return (
    <div className="space-y-4 animate-in fade-in duration-200">
      {/* Card 1: System & Hardware Alerts */}
      <div className="bg-white rounded-2xl border overflow-hidden" style={{ borderColor: '#BFBFBD' }}>
        <div className="px-5 py-4 border-b" style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}>
          <h3 className="text-sm font-bold" style={{ color: '#262626' }}>
            {isEN ? 'System & Hardware Alerts' : 'Cảnh Báo Hệ Thống & Phần Cứng'}
          </h3>
          <p className="text-xs mt-0.5" style={{ color: '#8C8C8C' }}>
            {isEN
              ? 'Configure notifications for robot fleet health and connectivity issues.'
              : 'Cấu hình thông báo khi robot gặp sự cố phần cứng hoặc mất kết nối.'}
          </p>
        </div>

        <div className="p-5 space-y-4 text-xs">
          {/* Primary Email */}
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider mb-1.5" style={{ color: '#8C8C8C' }}>
              {isEN ? 'PRIMARY ADMIN EMAIL FOR ALERTS' : 'EMAIL QUẢN TRỊ NHẬN CẢNH BÁO'}
            </label>
            <input
              type="email"
              value={settings.primaryAlertEmail}
              onChange={(e) => setSettings({ ...settings, primaryAlertEmail: e.target.value })}
              placeholder="admin@aurora.hotel"
              className="w-full px-3.5 py-2.5 border rounded-xl font-semibold focus:outline-none transition-all"
              style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
            />
          </div>

          {/* Critical Hardware Errors Toggle */}
          <div
            className="p-4 rounded-xl border flex items-center justify-between"
            style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}
          >
            <div className="space-y-0.5 pr-4">
              <p className="font-bold" style={{ color: '#262626' }}>
                {isEN ? 'Critical Hardware Errors' : 'Sự cố phần cứng nghiêm trọng'}
              </p>
              <p className="text-[11px]" style={{ color: '#8C8C8C' }}>
                {isEN
                  ? 'Notifies when a robot requires immediate physical maintenance.'
                  : 'Thông báo ngay lập tức khi robot cần kiểm tra kỹ thuật hoặc bảo trì phần cứng.'}
              </p>
            </div>

            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={settings.criticalHardwareErrors}
                onChange={(e) => setSettings({ ...settings, criticalHardwareErrors: e.target.checked })}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-stone-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-stone-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[#262626]"></div>
            </label>
          </div>

          {/* Low Battery Warning Toggle */}
          <div
            className="p-4 rounded-xl border flex items-center justify-between"
            style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}
          >
            <div className="space-y-0.5 pr-4">
              <p className="font-bold" style={{ color: '#262626' }}>
                {isEN ? 'Low Battery Warning (< 15%)' : 'Cảnh báo pin yếu (< 15%)'}
              </p>
              <p className="text-[11px]" style={{ color: '#8C8C8C' }}>
                {isEN
                  ? 'Sends an alert if a robot fails to return to the charging dock.'
                  : 'Gửi cảnh báo khi dung lượng pin thấp mà robot chưa thể tự về trạm sạc.'}
              </p>
            </div>

            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={settings.lowBatteryWarning}
                onChange={(e) => setSettings({ ...settings, lowBatteryWarning: e.target.checked })}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-stone-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-stone-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[#262626]"></div>
            </label>
          </div>

          {/* Connectivity Loss Toggle */}
          <div
            className="p-4 rounded-xl border flex items-center justify-between"
            style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}
          >
            <div className="space-y-0.5 pr-4">
              <p className="font-bold" style={{ color: '#262626' }}>
                {isEN ? 'Connectivity Loss' : 'Mất kết nối mạng'}
              </p>
              <p className="text-[11px]" style={{ color: '#8C8C8C' }}>
                {isEN
                  ? 'Alerts if a robot drops offline for more than 5 minutes.'
                  : 'Cảnh báo khi robot ngắt kết nối khỏi hệ thống quá 5 phút.'}
              </p>
            </div>

            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={settings.connectivityLoss}
                onChange={(e) => setSettings({ ...settings, connectivityLoss: e.target.checked })}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-stone-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-stone-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[#262626]"></div>
            </label>
          </div>
        </div>
      </div>

      {/* Card 2: Human Handoff Routing */}
      <div className="bg-white rounded-2xl border overflow-hidden" style={{ borderColor: '#BFBFBD' }}>
        <div className="px-5 py-4 border-b" style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}>
          <h3 className="text-sm font-bold" style={{ color: '#262626' }}>
            {isEN ? 'Human Handoff Routing' : 'Điều Phối Chuyển Tiếp Nhân Sự'}
          </h3>
          <p className="text-xs mt-0.5" style={{ color: '#8C8C8C' }}>
            {isEN
              ? 'Determine how staff members are notified when a robot escalates a guest request.'
              : 'Cấu hình kênh thông báo tới nhân viên trực ca khi robot chuyển tiếp yêu cầu hỗ trợ của khách.'}
          </p>
        </div>

        <div className="p-5 space-y-4 text-xs">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider mb-2" style={{ color: '#8C8C8C' }}>
              {isEN ? 'ACTIVE NOTIFICATION CHANNELS' : 'KÊNH THÔNG BÁO ĐANG KÍCH HOẠT'}
            </label>
            <div className="space-y-2">
              <label
                className="flex items-center gap-3 p-3 rounded-xl border cursor-pointer hover:bg-[#F2EFE9]/60 transition-colors"
                style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}
              >
                <input
                  type="checkbox"
                  checked={settings.activeChannels.inAppConsole}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      activeChannels: { ...settings.activeChannels, inAppConsole: e.target.checked },
                    })
                  }
                  className="w-4 h-4 rounded accent-[#262626] cursor-pointer"
                />
                <span className="font-semibold" style={{ color: '#262626' }}>
                  {isEN
                    ? 'In-App Console Alerts (Desktop / Tablet)'
                    : 'Thông báo trực tiếp trên ứng dụng vận hành (Máy tính / Máy tính bảng)'}
                </span>
              </label>

              <label
                className="flex items-center gap-3 p-3 rounded-xl border cursor-pointer hover:bg-[#F2EFE9]/60 transition-colors"
                style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}
              >
                <input
                  type="checkbox"
                  checked={settings.activeChannels.smsAlerts}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      activeChannels: { ...settings.activeChannels, smsAlerts: e.target.checked },
                    })
                  }
                  className="w-4 h-4 rounded accent-[#262626] cursor-pointer"
                />
                <span className="font-semibold" style={{ color: '#262626' }}>
                  {isEN
                    ? 'SMS Alerts (For Urgent Requests)'
                    : 'Tin nhắn SMS khẩn cấp (Cho yêu cầu ưu tiên cao)'}
                </span>
              </label>

              <label
                className="flex items-center gap-3 p-3 rounded-xl border cursor-pointer hover:bg-[#F2EFE9]/60 transition-colors"
                style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}
              >
                <input
                  type="checkbox"
                  checked={settings.activeChannels.emailDigest}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      activeChannels: { ...settings.activeChannels, emailDigest: e.target.checked },
                    })
                  }
                  className="w-4 h-4 rounded accent-[#262626] cursor-pointer"
                />
                <span className="font-semibold" style={{ color: '#262626' }}>
                  {isEN
                    ? 'Email Digest (Daily Operations Summary)'
                    : 'Báo cáo tổng hợp qua Email (Tóm tắt vận hành cuối ngày)'}
                </span>
              </label>
            </div>
          </div>

          {/* Escalation Timeout */}
          <div className="pt-1">
            <label className="block text-[11px] font-bold uppercase tracking-wider mb-1.5" style={{ color: '#8C8C8C' }}>
              {isEN ? 'ESCALATION TIMEOUT' : 'THỜI GIAN CHỜ CHUYỂN TIẾP'}
            </label>
            <div className="relative">
              <select
                value={settings.escalationTimeout}
                onChange={(e) => setSettings({ ...settings, escalationTimeout: e.target.value })}
                className="w-full appearance-none px-3.5 py-2.5 border rounded-xl font-semibold focus:outline-none transition-all cursor-pointer pr-10"
                style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
              >
                <option value="Alert Manager after 5 minutes of no response">
                  {isEN
                    ? 'Alert Manager after 5 minutes of no response'
                    : 'Báo cáo Quản lý sau 5 phút chưa có nhân viên phản hồi'}
                </option>
                <option value="Auto-reassign after 3 minutes">
                  {isEN
                    ? 'Auto-reassign to fallback staff after 3 minutes'
                    : 'Tự động chuyển sang nhân viên dự phòng sau 3 phút'}
                </option>
                <option value="Broadcast to all on-duty staff after 8 minutes">
                  {isEN
                    ? 'Broadcast to all on-duty staff after 8 minutes'
                    : 'Thông báo tới toàn bộ nhân sự trực ca sau 8 phút'}
                </option>
              </select>
              <ChevronDown className="w-4 h-4 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#8C8C8C' }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
