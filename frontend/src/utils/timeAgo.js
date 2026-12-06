import {
  getSystemTimezone,
  parseUtcDate as parseUtcDateShared,
} from './systemTimezone';

/**
 * Parse a backend timestamp into a Date, treating timezone-naive ISO strings as UTC.
 */
export const parseUtcDate = parseUtcDateShared;

/**
 * Format an ISO timestamp into Vietnamese locale date/time using the active System Timezone.
 */
export const formatDateTimeVN = (dateInput, fallback = 'Vừa xong', timeZone = undefined) => {
  if (!dateInput) return fallback;
  try {
    const date = parseUtcDate(dateInput);
    if (!date) return fallback;
    const tz = timeZone || getSystemTimezone();
    return date.toLocaleString('vi-VN', { timeZone: tz });
  } catch {
    return fallback;
  }
};

/**
 * Utility to format ISO timestamp or date into relative time-ago string (Vietnamese / English).
 * Automatically normalizes UTC timestamps without trailing 'Z' to avoid UTC+7 skew.
 */
export const formatTimeAgo = (dateInput, fallback = 'Vừa đặt', lang = 'vi') => {
  if (!dateInput) return fallback;

  // If already a relative formatted string, preserve it
  if (typeof dateInput === 'string' && /^(vừa đặt|just now|\d+\s*(?:phút|giờ|ngày|mins?|hours?|days?)\s*(?:trước|ago))/i.test(dateInput.trim())) {
    return dateInput.trim();
  }

  try {
    const date = parseUtcDate(dateInput);
    if (!date) {
      return typeof dateInput === 'string' && dateInput.trim() ? dateInput : fallback;
    }

    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const isEn = String(lang).toLowerCase().startsWith('en');
    const tz = getSystemTimezone();

    // Sai lệch nhỏ giữa đồng hồ server và client (< 60s) coi như vừa đặt
    if (diffMs >= -60000 && diffMs < 60000) {
      return isEn ? 'Just now' : 'Vừa đặt';
    }

    // Nếu thời gian nằm ở tương lai quá 1 phút do lệch múi giờ, hiển thị giờ phút cụ thể thay vì báo vừa đặt
    if (diffMs < -60000) {
      return date.toLocaleTimeString(isEn ? 'en-US' : 'vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: tz,
      });
    }

    const diffMinutes = Math.floor(diffMs / 60000);
    if (diffMinutes < 60) {
      return isEn ? `${diffMinutes} min${diffMinutes > 1 ? 's' : ''} ago` : `${diffMinutes} phút trước`;
    }

    const diffHours = Math.floor(diffMinutes / 60);
    if (diffHours < 24) {
      return isEn ? `${diffHours} hour${diffHours > 1 ? 's' : ''} ago` : `${diffHours} giờ trước`;
    }

    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) {
      return isEn ? `${diffDays} day${diffDays > 1 ? 's' : ''} ago` : `${diffDays} ngày trước`;
    }

    return date.toLocaleDateString(isEn ? 'en-US' : 'vi-VN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: tz,
    });
  } catch {
    return fallback;
  }
};
