import React from 'react';
import { Volume1, Volume2, ChevronDown } from 'lucide-react';
import { useLanguage } from '../../../../context/LanguageContext';

export const GeneralSection = ({ settings, setSettings }) => {
  const { language, setLanguage, t } = useLanguage();
  const isEN = language === 'EN';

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
              placeholder={isEN ? '123 Main St, Cityville' : 'Số 123 Đường Chính, Quận Trung Tâm'}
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
                value={settings.systemTimezone}
                onChange={(e) => setSettings({ ...settings, systemTimezone: e.target.value })}
                className="w-full appearance-none px-3.5 py-2.5 border rounded-xl font-semibold focus:outline-none transition-all cursor-pointer pr-10"
                style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
              >
                <option value="UTC+07:00 Asia/Ho_Chi_Minh">
                  {isEN ? 'UTC+07:00 Asia/Ho_Chi_Minh (Vietnam Standard Time)' : 'UTC+07:00 Asia/Ho_Chi_Minh (Giờ chuẩn Việt Nam)'}
                </option>
                <option value="UTC+00:00 UTC">
                  {isEN ? 'UTC+00:00 UTC (Greenwich Mean Time)' : 'UTC+00:00 UTC (Giờ chuẩn quốc tế GMT)'}
                </option>
                <option value="UTC+08:00 Asia/Singapore">
                  {isEN ? 'UTC+08:00 Asia/Singapore / Hong Kong' : 'UTC+08:00 Asia/Singapore / Hồng Kông'}
                </option>
                <option value="UTC+09:00 Asia/Tokyo">
                  {isEN ? 'UTC+09:00 Asia/Tokyo (JST)' : 'UTC+09:00 Asia/Tokyo (Giờ Nhật Bản)'}
                </option>
                <option value="UTC-05:00 America/New_York">
                  {isEN ? 'UTC-05:00 America/New_York (EST)' : 'UTC-05:00 America/New_York (Giờ miền Đông Mỹ)'}
                </option>
              </select>
              <ChevronDown className="w-4 h-4 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#8C8C8C' }} />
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

      {/* Card 3: Robot Global Preferences */}
      <div className="bg-white rounded-2xl border overflow-hidden" style={{ borderColor: '#BFBFBD' }}>
        <div className="px-5 py-4 border-b" style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}>
          <h3 className="text-sm font-bold" style={{ color: '#262626' }}>
            {t('settingsRobotPrefs')}
          </h3>
          <p className="text-xs mt-0.5" style={{ color: '#8C8C8C' }}>
            {t('settingsRobotPrefsDesc')}
          </p>
        </div>

        <div className="p-5 space-y-5 text-xs">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider mb-1.5" style={{ color: '#8C8C8C' }}>
              {t('settingsDefaultLang')}
            </label>
            <div className="relative">
              <select
                value={settings.defaultLanguage}
                onChange={(e) => setSettings({ ...settings, defaultLanguage: e.target.value })}
                className="w-full appearance-none px-3.5 py-2.5 border rounded-xl font-semibold focus:outline-none transition-all cursor-pointer pr-10"
                style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
              >
                <option value="English (US)">{isEN ? 'English (US)' : 'Tiếng Anh — English (US)'}</option>
                <option value="Vietnamese (Tiếng Việt)">{isEN ? 'Vietnamese (Tiếng Việt)' : 'Tiếng Việt'}</option>
                <option value="French (Français)">{isEN ? 'French (Français)' : 'Tiếng Pháp (Français)'}</option>
                <option value="Japanese (日本語)">{isEN ? 'Japanese (日本語)' : 'Tiếng Nhật (日本語)'}</option>
                <option value="Chinese (中文)">{isEN ? 'Chinese (中文)' : 'Tiếng Trung (中文)'}</option>
              </select>
              <ChevronDown className="w-4 h-4 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: '#8C8C8C' }} />
            </div>
          </div>

          {/* Default Voice Volume */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-[11px] font-bold uppercase tracking-wider" style={{ color: '#8C8C8C' }}>
                {isEN
                  ? `DEFAULT VOICE VOLUME (${settings.voiceVolume}%)`
                  : `ÂM LƯỢNG GIỌNG NÓI MẶC ĐỊNH (${settings.voiceVolume}%)`}
              </label>
              <span
                className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded border"
                style={{ backgroundColor: '#F2EFE9', borderColor: '#BFBFBD', color: '#262626' }}
              >
                {settings.voiceVolume}%
              </span>
            </div>
            <div
              className="flex items-center gap-3 p-3 rounded-xl border"
              style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}
            >
              <Volume1 className="w-4 h-4 shrink-0" style={{ color: '#8C8C8C' }} />
              <input
                type="range"
                min="0"
                max="100"
                value={settings.voiceVolume}
                onChange={(e) => setSettings({ ...settings, voiceVolume: Number(e.target.value) })}
                className="w-full accent-[#262626] cursor-pointer h-2 bg-stone-200 rounded-lg appearance-none"
              />
              <Volume2 className="w-4 h-4 shrink-0" style={{ color: '#262626' }} />
            </div>
          </div>

          {/* Default Speech Rate */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-[11px] font-bold uppercase tracking-wider" style={{ color: '#8C8C8C' }}>
                {isEN
                  ? `DEFAULT SPEECH RATE (${settings.speechRate || 1.0}x)`
                  : `TỐC ĐỘ PHÁT ÂM MẶC ĐỊNH (${settings.speechRate || 1.0}x)`}
              </label>
              <span
                className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded border"
                style={{ backgroundColor: '#F2EFE9', borderColor: '#BFBFBD', color: '#262626' }}
              >
                {settings.speechRate || 1.0}x
              </span>
            </div>
            <div
              className="space-y-2.5 p-3 rounded-xl border"
              style={{ backgroundColor: '#FAF9F6', borderColor: '#E9E5DC' }}
            >
              <input
                type="range"
                min="0.5"
                max="1.5"
                step="0.05"
                value={settings.speechRate || 1.0}
                onChange={(e) => setSettings({ ...settings, speechRate: parseFloat(e.target.value) })}
                className="w-full accent-[#262626] cursor-pointer h-2 bg-stone-200 rounded-lg appearance-none"
              />
              <div className="grid grid-cols-4 gap-1.5 pt-0.5">
                {[0.85, 1.0, 1.15, 1.25].map((val) => {
                  const isSelected = Math.abs((settings.speechRate || 1.0) - val) < 0.01;
                  return (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setSettings({ ...settings, speechRate: val })}
                      className="py-1 text-[11px] font-semibold rounded-lg border transition-all cursor-pointer"
                      style={{
                        backgroundColor: isSelected ? '#262626' : '#FFFFFF',
                        color: isSelected ? '#F2EFE9' : '#262626',
                        borderColor: isSelected ? '#262626' : '#BFBFBD',
                      }}
                    >
                      {val}x
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Night Mode Operation */}
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider mb-1.5" style={{ color: '#8C8C8C' }}>
              {isEN ? 'NIGHT MODE OPERATION' : 'CHẾ ĐỘ VẬN HÀNH BAN ĐÊM'}
            </label>
            <div className="relative">
              <select
                value={settings.nightMode}
                onChange={(e) => setSettings({ ...settings, nightMode: e.target.value })}
                className="w-full appearance-none px-3.5 py-2.5 border rounded-xl font-semibold focus:outline-none transition-all cursor-pointer pr-10"
                style={{ backgroundColor: '#FAF9F6', borderColor: '#BFBFBD', color: '#262626' }}
              >
                <option value="Quiet Navigation Only">
                  {isEN
                    ? 'Quiet Navigation Only (Reduced volume, LEDs dimmed)'
                    : 'Di chuyển yên tĩnh (Giảm âm lượng, tắt đèn báo nhấp nháy)'}
                </option>
                <option value="Standard Operation">
                  {isEN
                    ? 'Standard Operation (Normal 24/7 service)'
                    : 'Hoạt động tiêu chuẩn (Phục vụ bình thường 24/7)'}
                </option>
                <option value="Dock Charging Sleep">
                  {isEN
                    ? 'Dock Charging Sleep (Auto-return to dock overnight)'
                    : 'Nghỉ đêm tại trạm sạc (Tự động về trạm sạc ban đêm)'}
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
