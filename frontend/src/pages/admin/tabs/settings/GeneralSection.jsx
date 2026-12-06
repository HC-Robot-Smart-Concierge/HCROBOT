import React, { useState, useEffect } from 'react';
import { ChevronDown, Clock } from 'lucide-react';
import { useLanguage } from '../../../../context/LanguageContext';
import {
  DEFAULT_HOTEL_ADDRESS,
  DEFAULT_HOTEL_ADDRESS_VI,
  formatSystemDateTime,
  normalizeSystemTimezone,
} from '../../../../utils/systemTimezone';

export const GeneralSection = ({ settings, setSettings }) => {
  const { language, setLanguage, t } = useLanguage();
  const isEN = language === 'EN';
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const selectedTz = normalizeSystemTimezone(settings.systemTimezone);
  const previewTime = formatSystemDateTime(
    nowTick,
    {
      timeZone: selectedTz,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    },
    isEN ? 'en-US' : 'vi-VN'
  );

  return (
    <div className="space-y-4 animate-in fade-in duration-200">
      {/* Card 1: Hotel Profile */}
      <div className="bg-white rounded-2xl border overflow-hidden" style={{ borderColor: '#BFBFBD' }}>
        <div className="px-5 py-4 border-b" style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}>
          <h3 className="text-sm font-bold" style={{ color: '#262626' }}>
            {t('settingsHotelProfile')}
          </h3>
          <p className="text-xs mt-0.5" style={{ color: '#8C8C8C' }}>
            {t('settingsHotelProfileDesc')}
          </p>
        </div>

        <div className="p-5 space-y-4 text-xs">
          {/* Hotel Name */}
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider mb-1.5" style={{ color: '#8C8C8C' }}>
              {t('settingsHotelName')}
            </label>
            <input
              type="text"
              value={settings.hotelName}
              onChange={(e) => setSettings({ ...settings, hotelName: e.target.value })}
              placeholder={isEN ? 'Aurora Grand Hotel' : 'Khách sạn Aurora Grand'}
              className="w-full px-3.5 py-2.5 border rounded-xl font-semibold focus:outline-none transition-all"
              style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
            />
          </div>

          {/* Address */}
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider mb-1.5" style={{ color: '#8C8C8C' }}>
              {t('settingsAddress')}
            </label>
            <input
              type="text"
              value={settings.address}
              onChange={(e) => setSettings({ ...settings, address: e.target.value })}
              placeholder={isEN ? DEFAULT_HOTEL_ADDRESS : DEFAULT_HOTEL_ADDRESS_VI}
              className="w-full px-3.5 py-2.5 border rounded-xl font-medium focus:outline-none transition-all"
              style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
            />
          </div>

          {/* Timezone */}
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider mb-1.5" style={{ color: '#8C8C8C' }}>
              {t('settingsTimezone')}
            </label>
            <div className="relative">
              <select
                value={selectedTz}
                onChange={(e) => setSettings({ ...settings, systemTimezone: e.target.value })}
                className="w-full appearance-none px-3.5 py-2.5 border rounded-xl font-semibold focus:outline-none transition-all cursor-pointer pr-10"
                style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
              >
                <option value="Asia/Ho_Chi_Minh">
                  {isEN ? 'UTC+07:00 Asia/Ho_Chi_Minh (Vietnam Standard Time)' : 'UTC+07:00 Asia/Ho_Chi_Minh (Giờ chuẩn Việt Nam)'}
                </option>
                <option value="UTC">
                  {isEN ? 'UTC+00:00 UTC (Coordinated Universal Time)' : 'UTC+00:00 UTC (Giờ chuẩn quốc tế GMT)'}
                </option>
                <option value="Asia/Singapore">
                  {isEN ? 'UTC+08:00 Asia/Singapore (Singapore Standard Time)' : 'UTC+08:00 Asia/Singapore / Hồng Kông'}
                </option>
                <option value="Asia/Tokyo">
                  {isEN ? 'UTC+09:00 Asia/Tokyo (Japan Standard Time)' : 'UTC+09:00 Asia/Tokyo (Giờ Nhật Bản)'}
                </option>
                <option value="America/New_York">
                  {isEN ? 'UTC-05:00 America/New_York (Eastern Time)' : 'UTC-05:00 America/New_York (Giờ miền Đông Mỹ)'}
                </option>
              </select>
              <ChevronDown className="w-4 h-4 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#8C8C8C' }} />
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px]" style={{ color: '#737373' }}>
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Clock className="w-3.5 h-3.5" style={{ color: '#525252' }} />
                {isEN ? 'Current system time:' : 'Giờ hiện tại theo múi giờ đã chọn:'}
                <strong className="font-mono font-bold" style={{ color: '#262626' }}>{previewTime}</strong>
              </span>
              <span style={{ color: '#8C8C8C' }}>
                {isEN
                  ? 'Applies to timestamps, reports, logs, and schedules across all portals.'
                  : 'Áp dụng cho thời gian hiển thị, báo cáo, nhật ký và lịch trình trên toàn hệ thống.'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Card 2: System Display Language */}
      <div className="bg-white rounded-2xl border overflow-hidden" style={{ borderColor: '#BFBFBD' }}>
        <div className="px-5 py-4 border-b" style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}>
          <h3 className="text-sm font-bold" style={{ color: '#262626' }}>
            {t('settingsSystemLang')}
          </h3>
          <p className="text-xs mt-0.5" style={{ color: '#8C8C8C' }}>
            {t('settingsSystemLangDesc')}
          </p>
        </div>
        <div className="p-5 text-xs">
          <label className="block text-[11px] font-bold uppercase tracking-wider mb-3" style={{ color: '#8C8C8C' }}>
            {t('settingsInterfaceLang')}
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => {
                setLanguage('EN');
                localStorage.setItem('aurora_language', 'EN');
              }}
              className="flex flex-col items-center gap-1.5 py-4 px-3 rounded-xl border transition-all cursor-pointer"
              style={{
                backgroundColor: language === 'EN' ? '#F2EFE9' : '#FAF9F6',
                borderColor: language === 'EN' ? '#262626' : '#BFBFBD',
                borderWidth: language === 'EN' ? '2px' : '1px',
              }}
            >
              <span className="text-sm font-mono font-bold" style={{ color: '#262626' }}>EN</span>
              <div className="text-center">
                <p className="text-xs font-bold" style={{ color: '#262626' }}>English</p>
                <p className="text-[10px]" style={{ color: '#8C8C8C' }}>
                  {isEN ? 'United States' : 'Tiếng Anh quốc tế'}
                </p>
              </div>
              {language === 'EN' && (
                <span
                  className="px-2 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide mt-0.5"
                  style={{ backgroundColor: '#262626', color: '#F2EFE9' }}
                >
                  {t('settingsLangActive')}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setLanguage('VI');
                localStorage.setItem('aurora_language', 'VI');
              }}
              className="flex flex-col items-center gap-1.5 py-4 px-3 rounded-xl border transition-all cursor-pointer"
              style={{
                backgroundColor: language === 'VI' ? '#F2EFE9' : '#FAF9F6',
                borderColor: language === 'VI' ? '#262626' : '#BFBFBD',
                borderWidth: language === 'VI' ? '2px' : '1px',
              }}
            >
              <span className="text-sm font-mono font-bold" style={{ color: '#262626' }}>VI</span>
              <div className="text-center">
                <p className="text-xs font-bold" style={{ color: '#262626' }}>Tiếng Việt</p>
                <p className="text-[10px]" style={{ color: '#8C8C8C' }}>
                  {isEN ? 'Vietnamese' : 'Việt Nam'}
                </p>
              </div>
              {language === 'VI' && (
                <span
                  className="px-2 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide mt-0.5"
                  style={{ backgroundColor: '#262626', color: '#F2EFE9' }}
                >
                  {t('settingsLangActive')}
                </span>
              )}
            </button>
          </div>
          <p className="text-[11px] mt-3 text-center" style={{ color: '#8C8C8C' }}>
            {t('settingsLangNotice')}
          </p>
        </div>
      </div>
    </div>
  );
};
