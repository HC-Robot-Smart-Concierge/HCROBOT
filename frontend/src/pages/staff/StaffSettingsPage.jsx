import React from 'react';
import { StaffPageHeader } from '../../components/dashboard/RoomServiceFrame';
import { useLanguage } from '../../context/LanguageContext';
import { useStaffText } from '../../context/StaffLanguage';

const LANGUAGE_OPTIONS = [
  { code: 'EN', name: 'English', subEN: 'United States', subVI: 'Tiếng Anh quốc tế' },
  { code: 'VI', name: 'Tiếng Việt', subEN: 'Vietnamese', subVI: 'Việt Nam' },
];

export function StaffSettingsPage({ portal = 'room_service' }) {
  const { language, setLanguage, t } = useLanguage();
  const st = useStaffText();
  const isEN = language === 'EN';
  const description = {
    room_service: 'Display preferences for the Room Service portal.',
    reception: 'Display preferences for the Reception portal.',
    maintenance: 'Display preferences for the Maintenance portal.',
    bell_services: 'Display preferences for the Bell Services portal.',
    kitchen: 'Display preferences for the Kitchen portal.',
    concierge: 'Display preferences for the Concierge portal.',
    overview: 'Display preferences for the staff portal.',
  }[portal] || 'Display preferences for the Room Service portal.';

  const selectLanguage = (code) => {
    setLanguage(code);
    localStorage.setItem('aurora_language', code);
  };

  return (
    <div className="staff-page-body flex-1 overflow-y-auto custom-scrollbar p-4 bg-[#F2EFE9] font-sans" style={{ color: '#262626' }}>
      <StaffPageHeader className="mb-4">
        <div>
          <h1>{t('adminSettings')}</h1>
          <p>{st(description)}</p>
        </div>
      </StaffPageHeader>

      <div className="staff-page-container space-y-4">
        {/* System Display Language — same card as Admin > Settings > General */}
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
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="group" aria-label={t('settingsInterfaceLang')}>
              {LANGUAGE_OPTIONS.map((opt) => {
                const isActive = language === opt.code;
                return (
                  <button
                    key={opt.code}
                    type="button"
                    lang={opt.code.toLowerCase()}
                    aria-pressed={isActive}
                    onClick={() => selectLanguage(opt.code)}
                    className="flex flex-col items-center gap-1.5 py-4 px-3 rounded-xl border transition-all cursor-pointer"
                    style={{
                      backgroundColor: isActive ? '#F2EFE9' : '#FAF9F6',
                      borderColor: isActive ? '#262626' : '#BFBFBD',
                      borderWidth: isActive ? '2px' : '1px',
                    }}
                  >
                    <span className="text-sm font-mono font-bold" style={{ color: '#262626' }}>{opt.code}</span>
                    <div className="text-center">
                      <p className="text-xs font-bold" style={{ color: '#262626' }}>{opt.name}</p>
                      <p className="text-[10px]" style={{ color: '#8C8C8C' }}>{isEN ? opt.subEN : opt.subVI}</p>
                    </div>
                    {isActive && (
                      <span
                        className="px-2 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide mt-0.5"
                        style={{ backgroundColor: '#262626', color: '#F2EFE9' }}
                      >
                        {t('settingsLangActive')}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] mt-3 text-center" style={{ color: '#8C8C8C' }}>
              {t('settingsLangNotice')}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
