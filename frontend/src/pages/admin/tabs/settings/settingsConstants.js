import { Sliders, ShieldCheck } from 'lucide-react';
import {
  DEFAULT_HOTEL_NAME,
  DEFAULT_HOTEL_ADDRESS,
  DEFAULT_SYSTEM_TIMEZONE,
  SYSTEM_SETTINGS_STORAGE_KEY,
} from '../../../../utils/systemTimezone';

export const SETTINGS_STORAGE_KEY = SYSTEM_SETTINGS_STORAGE_KEY;

export const DEFAULT_SETTINGS = {
  // 1. General
  hotelName: DEFAULT_HOTEL_NAME,
  address: DEFAULT_HOTEL_ADDRESS,
  systemTimezone: DEFAULT_SYSTEM_TIMEZONE,

  // 2. Security & Access
  require2FA: true,
  idleTimeout: '30 Minutes',
  guestAuthForDeliveries: 'Room Number + PIN',
  allowRestrictedZones: false,
  autoLockScreen: true,

  // 3. Notifications
  primaryAlertEmail: 'admin@grandplaza.com',
  criticalHardwareErrors: true,
  lowBatteryWarning: true,
  connectivityLoss: false,
  activeChannels: {
    inAppConsole: true,
    smsAlerts: true,
    emailDigest: false,
    walkieTalkie: true,
  },
  escalationTimeout: 'Alert Manager after 5 minutes of no response',
};

export const SUB_TABS = [
  { id: 'general', labelKey: 'settingsTabGeneral', icon: Sliders },
  { id: 'security', labelKey: 'settingsTabSecurity', icon: ShieldCheck },
];
