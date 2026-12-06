import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import {
  DEFAULT_HOTEL_NAME,
  DEFAULT_HOTEL_ADDRESS,
  DEFAULT_SYSTEM_TIMEZONE,
  SUPPORTED_TIMEZONES,
  SYSTEM_SETTINGS_STORAGE_KEY,
  normalizeHotelAddress,
  normalizeSystemTimezone,
  setSystemTimezoneCache,
} from '../utils/systemTimezone';
import {
  fetchSystemSettings,
  updateSystemSettings as updateSystemSettingsApi,
} from '../services/operationsApi';

const BROADCAST_CHANNEL_NAME = 'aurora_system_settings';

const DEFAULT_SETTINGS = {
  hotelName: DEFAULT_HOTEL_NAME,
  address: DEFAULT_HOTEL_ADDRESS,
  systemTimezone: DEFAULT_SYSTEM_TIMEZONE,
  sessionTimeout: '30 Minutes',
  force2FA: true,
  updatedAt: null,
};

function mapBackendToFrontend(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS };
  return {
    hotelName: String(raw.hotel_name ?? raw.hotelName ?? '').trim() || DEFAULT_HOTEL_NAME,
    address: normalizeHotelAddress(raw.address),
    systemTimezone: normalizeSystemTimezone(raw.system_timezone ?? raw.systemTimezone),
    sessionTimeout: String(raw.session_timeout ?? raw.sessionTimeout ?? '').trim() || '30 Minutes',
    force2FA: raw.force_2fa !== undefined ? Boolean(raw.force_2fa) : raw.force2FA !== undefined ? Boolean(raw.force2FA) : true,
    updatedAt: raw.updated_at ?? raw.updatedAt ?? null,
  };
}

function readLocalSettings() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(SYSTEM_SETTINGS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        const mapped = mapBackendToFrontend(parsed);
        setSystemTimezoneCache(mapped.systemTimezone);
        return mapped;
      }
    }
  } catch {
    // Ignore invalid localStorage payload
  }
  setSystemTimezoneCache(DEFAULT_SETTINGS.systemTimezone);
  return { ...DEFAULT_SETTINGS };
}

function persistLocalSettings(settings) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const existingRaw = window.localStorage.getItem(SYSTEM_SETTINGS_STORAGE_KEY);
      const existing = existingRaw ? JSON.parse(existingRaw) : {};
      const merged = {
        ...existing,
        hotelName: settings.hotelName,
        address: settings.address,
        systemTimezone: settings.systemTimezone,
        sessionTimeout: settings.sessionTimeout,
        force2FA: settings.force2FA,
        updatedAt: settings.updatedAt,
      };
      window.localStorage.setItem(SYSTEM_SETTINGS_STORAGE_KEY, JSON.stringify(merged));
    }
  } catch {
    // Ignore storage quota/access errors
  }
}

const SystemSettingsContext = createContext(null);

export function SystemSettingsProvider({ children }) {
  const [systemSettings, setSystemSettings] = useState(() => readLocalSettings());
  const [supportedTimezones, setSupportedTimezones] = useState(SUPPORTED_TIMEZONES);
  const [isLoadingSettings, setIsLoadingSettings] = useState(true);

  const applySettings = useCallback((raw, { broadcast = false } = {}) => {
    const mapped = mapBackendToFrontend(raw);
    setSystemTimezoneCache(mapped.systemTimezone);
    persistLocalSettings(mapped);
    setSystemSettings(mapped);

    if (Array.isArray(raw?.supported_timezones) && raw.supported_timezones.length > 0) {
      setSupportedTimezones(
        raw.supported_timezones.map((item) => ({
          id: item.id,
          label: item.label,
          offsetHours: item.offset_hours ?? item.offsetHours ?? 0,
        }))
      );
    }

    if (broadcast && typeof BroadcastChannel !== 'undefined') {
      try {
        const channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
        channel.postMessage({ type: 'SYSTEM_SETTINGS_UPDATED', data: mapped });
        channel.close();
      } catch {
        // Ignore BroadcastChannel errors
      }
    }
    return mapped;
  }, []);

  const refreshSystemSettings = useCallback(async () => {
    setIsLoadingSettings(true);
    try {
      const data = await fetchSystemSettings();
      if (data && typeof data === 'object') {
        applySettings(data);
      }
    } catch (err) {
      console.warn('[SystemSettingsContext] Failed to fetch system settings:', err);
    } finally {
      setIsLoadingSettings(false);
    }
  }, [applySettings]);

  const saveSystemSettings = useCallback(
    async (nextSettings) => {
      const payload = {
        hotel_name: nextSettings.hotelName,
        address: nextSettings.address,
        system_timezone: normalizeSystemTimezone(nextSettings.systemTimezone),
        session_timeout: nextSettings.sessionTimeout,
        force_2fa: Boolean(nextSettings.force2FA),
      };
      const saved = await updateSystemSettingsApi(payload);
      return applySettings(saved, { broadcast: true });
    },
    [applySettings]
  );

  // Fetch active settings from backend on startup
  useEffect(() => {
    refreshSystemSettings();
  }, [refreshSystemSettings]);

  // Listen for real-time updates from WebSocket, BroadcastChannel, and storage events
  useEffect(() => {
    const handleWsEvent = (event) => {
      if (event?.detail) {
        applySettings(event.detail);
      }
    };

    const handleStorageEvent = (event) => {
      if (event.key === SYSTEM_SETTINGS_STORAGE_KEY && event.newValue) {
        try {
          applySettings(JSON.parse(event.newValue));
        } catch {
          // Ignore invalid JSON
        }
      }
    };

    window.addEventListener('app:system_settings_updated', handleWsEvent);
    window.addEventListener('storage', handleStorageEvent);

    let channel = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
        channel.onmessage = (event) => {
          if (event?.data?.type === 'SYSTEM_SETTINGS_UPDATED' && event.data.data) {
            applySettings(event.data.data);
          }
        };
      } catch {
        channel = null;
      }
    }

    return () => {
      window.removeEventListener('app:system_settings_updated', handleWsEvent);
      window.removeEventListener('storage', handleStorageEvent);
      if (channel) {
        try {
          channel.close();
        } catch {
          // Ignore close errors
        }
      }
    };
  }, [applySettings]);

  const value = {
    systemSettings,
    timezone: systemSettings.systemTimezone,
    supportedTimezones,
    isLoadingSettings,
    saveSystemSettings,
    refreshSystemSettings,
  };

  return (
    <SystemSettingsContext.Provider value={value}>
      {children}
    </SystemSettingsContext.Provider>
  );
}

export function useSystemSettings() {
  const ctx = useContext(SystemSettingsContext);
  if (!ctx) {
    return {
      systemSettings: DEFAULT_SETTINGS,
      timezone: DEFAULT_SETTINGS.systemTimezone,
      supportedTimezones: SUPPORTED_TIMEZONES,
      isLoadingSettings: false,
      saveSystemSettings: async () => DEFAULT_SETTINGS,
      refreshSystemSettings: async () => {},
    };
  }
  return ctx;
}
