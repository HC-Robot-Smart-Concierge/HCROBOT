import { ToastNotification } from '../../../components/dashboard/ToastNotification';
import { useTemporaryNotification } from '../../../hooks/useTemporaryNotification';
import React, { useState, useEffect } from 'react';
import { Save } from 'lucide-react';
import {
  DEFAULT_SETTINGS,
  SUB_TABS,
} from './settings/settingsConstants';
import { GeneralSection } from './settings/GeneralSection';
import { SecuritySection } from './settings/SecuritySection';
import { useLanguage } from '../../../context/LanguageContext';
import { useSystemSettings } from '../../../context/SystemSettingsContext';
import { normalizeHotelAddress, normalizeSystemTimezone } from '../../../utils/systemTimezone';

function mergeWithContext(ctxSettings) {
  return {
    ...DEFAULT_SETTINGS,
    hotelName: ctxSettings?.hotelName || DEFAULT_SETTINGS.hotelName,
    address: normalizeHotelAddress(ctxSettings?.address),
    systemTimezone: normalizeSystemTimezone(ctxSettings?.systemTimezone),
    idleTimeout: ctxSettings?.sessionTimeout || DEFAULT_SETTINGS.idleTimeout,
    require2FA: ctxSettings?.force2FA !== undefined ? Boolean(ctxSettings.force2FA) : DEFAULT_SETTINGS.require2FA,
  };
}

export const AdminSettingsTab = ({ currentUser = {} }) => {
  const { language, t } = useLanguage();
  const { systemSettings, saveSystemSettings } = useSystemSettings();
  const isEN = language === 'EN';
  const [activeSubTab, setActiveSubTab] = useState('general');
  const [settings, setSettings] = useState(() => mergeWithContext(systemSettings));
  const [initialSettings, setInitialSettings] = useState(() => mergeWithContext(systemSettings));
  const [isSaving, setIsSaving] = useState(false);
  const [toastMessage, showToast, dismissToast] = useTemporaryNotification();

  useEffect(() => {
    const synced = mergeWithContext(systemSettings);
    setSettings(synced);
    setInitialSettings(synced);
  }, [systemSettings]);

  const handleSave = async (e) => {
    if (e) e.preventDefault();
    setIsSaving(true);
    try {
      const saved = await saveSystemSettings({
        hotelName: settings.hotelName,
        address: settings.address,
        systemTimezone: settings.systemTimezone,
        sessionTimeout: settings.idleTimeout,
        force2FA: settings.require2FA,
      });
      const synced = mergeWithContext(saved);
      setSettings(synced);
      setInitialSettings(synced);
      showToast(t('settingsSavedToast'));
    } catch (err) {
      showToast(
        isEN
          ? `Failed to save settings: ${err.message || 'Unknown error'}`
          : `Lưu cấu hình thất bại: ${err.message || 'Lỗi không xác định'}`
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleDiscard = () => {
    setSettings(initialSettings);
    showToast(isEN ? 'Unsaved changes discarded.' : 'Đã hoàn tác các thay đổi chưa lưu.');
  };

  return (
    <div className="w-full min-h-full flex flex-col pb-6 font-sans select-none" style={{ color: '#252823' }}>
      <ToastNotification message={toastMessage} onClose={dismissToast} />

      {/* 1. Header Section - seamlessly aligned with sidebar brand header */}
      <div
        className="h-16 px-5 border-b flex items-center justify-between gap-4 shrink-0 sticky top-0 z-20"
        style={{ borderColor: '#D3BF9C', backgroundColor: '#FAF6EB' }}
      >
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-bold tracking-tight leading-tight truncate" style={{ color: '#252823' }}>
            {t('settingsTitle')}
          </h2>
          <p className="text-[10px] sm:text-[11px] font-normal truncate mt-0.5" style={{ color: '#4E4A42' }}>
            {t('settingsSubtitle')}
          </p>
        </div>

        {/* Settings Sub-Tab Switcher */}
        <div
          className="flex items-center p-0.5 rounded-xl border shrink-0"
          style={{ backgroundColor: '#F2ECE1', borderColor: '#D3BF9C' }}
        >
          {SUB_TABS.map((tab) => {
            const isActive = activeSubTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveSubTab(tab.id)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap"
                style={{
                  backgroundColor: isActive ? '#252823' : 'transparent',
                  color: isActive ? '#FFFFFF' : '#8A8173',
                }}
              >
                {t(tab.labelKey)}
              </button>
            );
          })}
        </div>
      </div>

      <div className="p-5 space-y-4">
        {/* 2. Section Content based on Active Sub-Tab */}
        {activeSubTab === 'general' && (
          <GeneralSection settings={settings} setSettings={setSettings} />
        )}

        {activeSubTab === 'security' && (
          <SecuritySection
            showToast={showToast}
            currentUser={currentUser}
          />
        )}

        {/* 3. Bottom Action Bar (General section only) */}
        {activeSubTab === 'general' && (
          <div className="pt-4 border-t flex items-center justify-end gap-2.5" style={{ borderColor: '#D3BF9C' }}>
            <button
              type="button"
              onClick={handleDiscard}
              className="px-4 py-2 rounded-xl border font-semibold text-xs transition-all cursor-pointer hover:bg-[#F2ECE1]"
              style={{
                backgroundColor: '#FFFFFF',
                borderColor: '#D3BF9C',
                color: '#252823',
              }}
            >
              {t('settingsDiscard')}
            </button>

            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="px-5 py-2 rounded-xl font-semibold text-xs flex items-center gap-2 transition-all cursor-pointer disabled:opacity-60 hover:opacity-90"
              style={{
                backgroundColor: '#252823',
                color: '#FAF6EB',
              }}
            >
              <Save className="w-3.5 h-3.5" />
              <span>{isSaving ? (isEN ? 'Saving...' : 'Đang lưu...') : t('settingsSave')}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
