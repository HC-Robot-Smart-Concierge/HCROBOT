/**
 * Global System Timezone & Hotel Profile utilities.
 *
 * Centralizes timezone normalization, UTC timestamp parsing, and Intl formatting
 * so every portal (Admin, Staff, Robot) formats dates/times according to the
 * System Timezone configured in Admin -> System Settings.
 */

export const SYSTEM_SETTINGS_STORAGE_KEY = 'aurora_admin_settings';

export const DEFAULT_HOTEL_NAME = 'Aurora Grand Hotel';
export const DEFAULT_HOTEL_ADDRESS = '5 Truong Sa Street, Ngu Hanh Son Ward, Da Nang, Vietnam';
export const DEFAULT_HOTEL_ADDRESS_VI = 'Số 5 đường Trường Sa, phường Ngũ Hành Sơn, thành phố Đà Nẵng, Việt Nam';
export const DEFAULT_SYSTEM_TIMEZONE = 'Asia/Ho_Chi_Minh';

const LEGACY_PLACEHOLDER_ADDRESSES = new Set([
  '123 main st, cityville',
  'số 123 đường chính, quận trung tâm',
]);

export const SUPPORTED_TIMEZONES = [
  {
    id: 'Asia/Ho_Chi_Minh',
    label: 'UTC+07:00 Asia/Ho_Chi_Minh (Vietnam Standard Time)',
    shortLabel: 'ICT (UTC+7)',
    offsetHours: 7,
  },
  {
    id: 'UTC',
    label: 'UTC+00:00 UTC (Coordinated Universal Time)',
    shortLabel: 'UTC',
    offsetHours: 0,
  },
  {
    id: 'Asia/Singapore',
    label: 'UTC+08:00 Asia/Singapore (Singapore Standard Time)',
    shortLabel: 'SGT (UTC+8)',
    offsetHours: 8,
  },
  {
    id: 'Asia/Tokyo',
    label: 'UTC+09:00 Asia/Tokyo (Japan Standard Time)',
    shortLabel: 'JST (UTC+9)',
    offsetHours: 9,
  },
  {
    id: 'America/New_York',
    label: 'UTC-05:00 America/New_York (Eastern Time)',
    shortLabel: 'ET (UTC-5)',
    offsetHours: -5,
  },
];

const EXTRA_KNOWN_TIMEZONES = ['Asia/Bangkok'];

const CANONICAL_TZ_BY_LOWER = Object.fromEntries(
  [...SUPPORTED_TIMEZONES.map((z) => z.id), ...EXTRA_KNOWN_TIMEZONES].map((id) => [
    id.toLowerCase(),
    id,
  ])
);

const LEGACY_UTC_PREFIX_RE = /^UTC[+-]\d{2}:\d{2}\s+/i;

let cachedSystemTimezone = null;
const timezoneListeners = new Set();

export function normalizeSystemTimezone(value, fallback = DEFAULT_SYSTEM_TIMEZONE) {
  const raw = String(value || '').trim();
  if (!raw) return fallback;
  let candidate = raw.replace(LEGACY_UTC_PREFIX_RE, '').trim();
  if (candidate.includes(' (')) {
    candidate = candidate.split(' (')[0].trim();
  }
  return CANONICAL_TZ_BY_LOWER[candidate.toLowerCase()] || fallback;
}

export function normalizeHotelAddress(value) {
  const cleaned = String(value || '').trim();
  if (!cleaned || LEGACY_PLACEHOLDER_ADDRESSES.has(cleaned.toLowerCase())) {
    return DEFAULT_HOTEL_ADDRESS;
  }
  return cleaned;
}

export function getTimezoneOption(tzId) {
  const canonical = normalizeSystemTimezone(tzId);
  return (
    SUPPORTED_TIMEZONES.find((item) => item.id === canonical) || {
      id: canonical,
      label: canonical,
      shortLabel: canonical,
      offsetHours: 7,
    }
  );
}

export function getSystemTimezone() {
  if (cachedSystemTimezone) return cachedSystemTimezone;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(SYSTEM_SETTINGS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        const tz = normalizeSystemTimezone(parsed?.systemTimezone || parsed?.system_timezone);
        cachedSystemTimezone = tz;
        return tz;
      }
    }
  } catch {
    // Ignore storage access/JSON errors
  }
  return DEFAULT_SYSTEM_TIMEZONE;
}

export function setSystemTimezoneCache(tz) {
  const next = normalizeSystemTimezone(tz);
  const changed = cachedSystemTimezone !== next;
  cachedSystemTimezone = next;
  if (changed) {
    timezoneListeners.forEach((listener) => {
      try {
        listener(next);
      } catch {
        // Ignore subscriber error
      }
    });
  }
  return next;
}

export function subscribeSystemTimezone(listener) {
  if (typeof listener !== 'function') return () => {};
  timezoneListeners.add(listener);
  return () => timezoneListeners.delete(listener);
}

/**
 * Safely parse a backend timestamp (often naive UTC ISO string without trailing 'Z')
 * into a valid JS Date object.
 */
export function parseUtcDate(dateInput) {
  if (dateInput === null || dateInput === undefined || dateInput === '') return null;
  if (dateInput instanceof Date) {
    return Number.isNaN(dateInput.getTime()) ? null : dateInput;
  }
  if (typeof dateInput === 'number') {
    const d = new Date(dateInput);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  let str = String(dateInput).trim();
  if (!str) return null;

  // Normalize SQLite space separator ('YYYY-MM-DD HH:MM:SS') to ISO 'T'
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(str)) {
    str = str.replace(' ', 'T');
  }

  const hasExplicitTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(str);
  const looksLikeIsoDateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(str);
  if (looksLikeIsoDateTime && !hasExplicitTz) {
    str += 'Z';
  }

  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatSystemDateTime(dateInput, options = {}, locale = 'vi-VN') {
  const date = parseUtcDate(dateInput);
  if (!date) return '';
  const timeZone = normalizeSystemTimezone(options.timeZone || getSystemTimezone());
  const formatOpts = {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...options,
    timeZone,
  };
  try {
    return new Intl.DateTimeFormat(locale, formatOpts).format(date);
  } catch {
    return date.toLocaleString(locale);
  }
}

export function formatSystemTime(dateInput, options = {}, locale = 'vi-VN') {
  const date = parseUtcDate(dateInput);
  if (!date) return '';
  const timeZone = normalizeSystemTimezone(options.timeZone || getSystemTimezone());
  const formatOpts = {
    hour: '2-digit',
    minute: '2-digit',
    ...options,
    timeZone,
  };
  try {
    return new Intl.DateTimeFormat(locale, formatOpts).format(date);
  } catch {
    return date.toLocaleTimeString(locale);
  }
}

export function formatSystemDate(dateInput, options = {}, locale = 'vi-VN') {
  const date = parseUtcDate(dateInput);
  if (!date) return '';
  const timeZone = normalizeSystemTimezone(options.timeZone || getSystemTimezone());
  const formatOpts = {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...options,
    timeZone,
  };
  try {
    return new Intl.DateTimeFormat(locale, formatOpts).format(date);
  } catch {
    return date.toLocaleDateString(locale);
  }
}

/**
 * Returns YYYY-MM-DD HH:mm (24-hour) in the active System Timezone.
 */
export function formatSystemIsoDateTime(dateInput, tzOverride = null) {
  const date = parseUtcDate(dateInput);
  if (!date) return '';
  const timeZone = normalizeSystemTimezone(tzOverride || getSystemTimezone());
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone,
    }).formatToParts(date);
    const get = (type) => parts.find((p) => p.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
  } catch {
    return date.toISOString().replace('T', ' ').slice(0, 16);
  }
}

/**
 * Returns YYYY-MM-DD in the active System Timezone (safe for date filters and day comparisons).
 */
export function formatSystemDayKey(dateInput = new Date(), tzOverride = null) {
  const date = parseUtcDate(dateInput);
  if (!date) return '';
  const timeZone = normalizeSystemTimezone(tzOverride || getSystemTimezone());
  try {
    return new Intl.DateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone,
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}
