// Display-only localization for auto-generated Vietnamese request text stored in the DB.
// Free-form guest messages are kept as-is; only system-generated patterns are translated.

const EXACT_EN = {
  'khách lưu trú': 'Hotel guest',
  'khách lưu trú tại khách sạn': 'Guest staying at the hotel',
  'quầy lễ tân': 'Lobby Desk',
  'tiền sảnh': 'Lobby',
  'nhân viên lễ tân': 'Reception Staff',
};

const pad2 = (value) => String(value).padStart(2, '0');

const toEnglishClock = (hourText, minuteText, period) => {
  const hour = parseInt(hourText, 10);
  const minute = minuteText ? pad2(minuteText) : '00';
  if (Number.isNaN(hour)) return `${hourText}:${minute}`;
  if (!period || hour > 12) return `${hourText}:${minute}`;
  const p = period.toLowerCase();
  let suffix = 'AM';
  if (p === 'chiều' || p === 'tối') suffix = 'PM';
  else if (p === 'trưa') suffix = hour === 12 || hour < 6 ? 'PM' : 'AM';
  else if (p === 'đêm') suffix = hour >= 7 && hour !== 12 ? 'PM' : 'AM';
  return `${hourText}:${minute} ${suffix}`;
};

export function localizeRequestText(value, language) {
  if (value === null || value === undefined) return value;
  const text = String(value);
  if (language !== 'EN' || !text) return text;

  const exact = EXACT_EN[text.trim().toLowerCase()];
  if (exact) return exact;

  return text
    .replace(/Yêu cầu Báo thức\s*\(Phòng\s+([\w-]+)\)\s*(:?)/gi, 'Wake-up Call Request (Room $1)$2')
    .replace(/Yêu cầu Lễ tân từ Phòng\s+([\w-]+)\s*(:?)/gi, 'Front Desk Request (Room $1)$2')
    .replace(/Yêu cầu Phòng\s+([\w-]+)\s*(:?)/gi, 'Room $1 Request$2')
    .replace(/Báo thức lúc/gi, 'Wake-up at')
    .replace(/(\d{1,2})\s*(?:giờ|gio)(?:\s*(rưỡi|\d{1,2}))?/gi, (_, h, m) => {
      const minute = !m ? '00' : m.toLowerCase() === 'rưỡi' ? '30' : pad2(m);
      return `${h}:${minute}`;
    })
    .replace(/(\d{1,2})(?::(\d{2})|h(\d{2})?)\s*(sáng|trưa|chiều|tối|đêm)/gi, (_, h, m1, m2, period) =>
      toEnglishClock(h, m1 || m2, period)
    )
    .replace(/\bSĐT\s*:/g, 'Phone:')
    .replace(/Khách lưu trú/g, 'Hotel guest')
    .replace(/\bPhòng\s+(\d+)/g, 'Room $1');
}
