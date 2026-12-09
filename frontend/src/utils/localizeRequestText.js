// Display-only localization for auto-generated Vietnamese/English request text stored in the DB.
// Free-form guest messages are kept as-is; only system-generated patterns are translated.

const EXACT_EN = {
  'khách lưu trú': 'Hotel guest',
  'khách lưu trú tại khách sạn': 'Guest staying at the hotel',
  'quầy lễ tân': 'Lobby Desk',
  'tiền sảnh': 'Lobby',
  'sảnh chính': 'Main Lobby',
  'nhân viên lễ tân': 'Reception Staff',
  'bộ phận hành lý': 'Bell Services',
  'hỗ trợ hành lý': 'Luggage assistance',
  'báo đồ / hành lý thất lạc': 'Report lost luggage / item',
  'mang hành lý lên phòng': 'Bring luggage to room',
  'mang hành lý xuống sảnh': 'Take luggage down to lobby',
  'thu nhận hành lý trả phòng': 'Collect luggage for checkout',
  'gửi giữ hành lý tại sảnh': 'Store luggage at lobby',
  'gửi giữ hành lý': 'Store luggage',
  'lấy lại hành lý đã gửi': 'Retrieve stored luggage',
  'hỗ trợ chuyển phòng': 'Room move assistance',
  'màn hình hcrobot': 'HCRobot Screen',
  'lễ tân / robot': 'Front Desk / Robot',
};

const EXACT_VI = {
  'hotel guest': 'Khách lưu trú',
  'guest staying at the hotel': 'Khách lưu trú tại khách sạn',
  'lobby desk': 'Quầy lễ tân',
  'lobby': 'Tiền sảnh',
  'main lobby': 'Sảnh chính',
  'reception staff': 'Nhân viên lễ tân',
  'bell services': 'Bộ phận Hành lý',
  'front desk': 'Lễ tân',
  'front desk / robot': 'Lễ tân / Robot',
  'hcrobot screen': 'Màn hình HCRobot',
  'from hcrobot': 'Từ HCRobot',
  'luggage assistance': 'Hỗ trợ hành lý',
  'report lost luggage / item': 'Báo đồ / hành lý thất lạc',
  'bring luggage to room': 'Mang hành lý lên phòng',
  'bring luggage to the room': 'Mang hành lý lên phòng',
  'take luggage down to lobby': 'Mang hành lý xuống sảnh',
  'collect luggage for checkout': 'Thu nhận hành lý trả phòng',
  'store luggage at lobby': 'Gửi giữ hành lý tại sảnh',
  'store luggage': 'Gửi giữ hành lý',
  'retrieve stored luggage': 'Lấy lại hành lý đã gửi',
  'room move assistance': 'Hỗ trợ chuyển phòng',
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

const formatEnBags = (_, count) => (Number(count) === 1 ? '1 bag' : `${count} bags`);

export function localizeRequestText(value, language) {
  if (value === null || value === undefined) return value;
  const text = String(value);
  if (!text) return text;

  const isEn = language === 'EN' || language === 'English';
  const isVi = language === 'VI' || language === 'Tiếng Việt';

  if (isEn) {
    const exact = EXACT_EN[text.trim().toLowerCase()];
    if (exact) return exact;

    return text
      .replace(/Báo cáo Đồ thất lạc mới\s*(#[\w-]+)/gi, 'New Lost Property Report $1')
      .replace(/Yêu cầu (?:Bellman|Hành lý) mới\s*(#[\w-]+)/gi, 'New Bell Services Request $1')
      .replace(/Yêu cầu Hỗ trợ Hành lý mới\s*(#[\w-]+)/gi, 'New Luggage Assistance Request $1')
      .replace(/Báo cáo đồ thất lạc\s*\(Phòng cũ\s+([\w-]+)\)\s*(:?)/gi, 'Lost Property Report (Former Room $1)$2')
      .replace(/Báo cáo đồ thất lạc\s*\(Phòng\s+([\w-]+)\)\s*(:?)/gi, 'Lost Property Report (Room $1)$2')
      .replace(/Báo cáo đồ thất lạc\s*\(Sảnh chính\)\s*(:?)/gi, 'Lost Property Report (Main Lobby)$1')
      .replace(/Báo cáo đồ thất lạc\s+Phòng\s+([\w-]+)\s*(:?)/gi, 'Lost Property Report (Room $1)$2')
      .replace(/Báo cáo đồ thất lạc\s*(:?)/gi, 'Lost Property Report$1')
      .replace(/Đồ thất lạc\s*:/gi, 'Lost item:')
      .replace(/Khu vực nghi ngờ\s*:/gi, 'Last seen:')
      .replace(/Mô tả thêm\s*:/gi, 'Details:')
      .replace(/Vali\s*\/\s*Hành lý/gi, 'Suitcase / Luggage')
      .replace(/Ba lô\s*\/\s*Túi xách/gi, 'Backpack / Bag')
      .replace(/Ví\s*\/\s*Thẻ/gi, 'Wallet / Card')
      .replace(/Hộ chiếu\s*\/\s*Giấy tờ/gi, 'Passport / ID')
      .replace(/Đồ cá nhân khác/gi, 'Other item')
      .replace(/Ví da màu đen/gi, 'Black leather wallet')
      .replace(/Vật dụng cá nhân/gi, 'Personal item')
      .replace(/(Lost item:\s*)Điện thoại/gi, '$1Phone')
      .replace(/Trong phòng/gi, 'Guest Room')
      .replace(/Hồ bơi\s*\/\s*Spa\s*\/\s*Gym/gi, 'Pool / Spa / Gym')
      .replace(/Thang máy\s*\/\s*Hành lang/gi, 'Elevator / Corridor')
      .replace(/Xe\s*\/\s*Bãi đỗ xe/gi, 'Taxi / Parking')
      .replace(/Sảnh chính/gi, 'Main Lobby')
      .replace(
        /Khách báo thất lạc\s+"([^"]+)"\s+tại khu vực\s+([^.]+)\.\s*Cần kiểm tra camera\/kho Lost & Found và liên hệ xác minh\.?/gi,
        'Guest reported missing "$1" at $2. Check CCTV / Lost & Found storage and contact guest to verify.'
      )
      .replace(
        /Khách cần mang\s+(\d+)\s+vali lớn lên phòng\s+([\w-]+)/gi,
        (_, n, room) => `Guest needs ${n} large ${Number(n) === 1 ? 'suitcase' : 'suitcases'} brought to Room ${room}`
      )
      .replace(
        /Khách cần mang\s+(\d+)\s+(?:kiện\s+)?(?:hành lý|vali)\s+lên phòng\s+([\w-]+)/gi,
        (_, n, room) => `Guest needs ${formatEnBags(_, n)} brought to Room ${room}`
      )
      .replace(/Mang hành lý lên phòng/gi, 'Bring luggage to room')
      .replace(/Mang hành lý xuống sảnh/gi, 'Take luggage down to lobby')
      .replace(/Thu nhận hành lý trả phòng/gi, 'Collect luggage for checkout')
      .replace(/Gửi giữ hành lý tại sảnh/gi, 'Store luggage at lobby')
      .replace(/Gửi giữ hành lý/gi, 'Store luggage')
      .replace(/Lấy lại hành lý đã gửi/gi, 'Retrieve stored luggage')
      .replace(/Hỗ trợ chuyển phòng/gi, 'Room move assistance')
      .replace(/Hỗ trợ hành lý/gi, 'Luggage assistance')
      .replace(/cho khách\s+(.+?)\s+tại\s+/gi, 'for guest $1 at ')
      .replace(/\((\d+)\s*kiện(?:\s+hành lý)?\)/gi, (_, n) => `(${formatEnBags(_, n)})`)
      .replace(/(\d+)\s*kiện hành lý/gi, formatEnBags)
      .replace(/(\d+)\s*kiện\b/gi, formatEnBags)
      .replace(/Ngay bây giờ/gi, 'Right now')
      .replace(/Sau\s+(\d+)\s*phút/gi, 'In $1 min')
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
      .replace(/Phòng cũ\s+([\w-]+)/gi, 'Former Room $1')
      .replace(/Phòng\s+(\d+)/gi, 'Room $1');
  }

  if (isVi) {
    const exact = EXACT_VI[text.trim().toLowerCase()];
    if (exact) return exact;

    return text
      .replace(/Lost Property Report\s*\(Former Room\s+([\w-]+)\)\s*(:?)/gi, 'Báo cáo đồ thất lạc (Phòng cũ $1)$2')
      .replace(/Lost Property Report\s*\(Room\s+([\w-]+)\)\s*(:?)/gi, 'Báo cáo đồ thất lạc (Phòng $1)$2')
      .replace(/Lost Property Report\s*\(Main Lobby\)\s*(:?)/gi, 'Báo cáo đồ thất lạc (Sảnh chính)$1')
      .replace(/Lost Property Report\s*(:?)/gi, 'Báo cáo đồ thất lạc$1')
      .replace(/Lost item\s*:/gi, 'Đồ thất lạc:')
      .replace(/Last seen\s*:/gi, 'Khu vực nghi ngờ:')
      .replace(/Details\s*:/gi, 'Mô tả thêm:')
      .replace(/Suitcase\s*\/\s*Luggage/gi, 'Vali / Hành lý')
      .replace(/Backpack\s*\/\s*Bag/gi, 'Ba lô / Túi xách')
      .replace(/Wallet\s*\/\s*Card/gi, 'Ví / Thẻ')
      .replace(/Passport\s*\/\s*ID/gi, 'Hộ chiếu / Giấy tờ')
      .replace(/Other item/gi, 'Đồ cá nhân khác')
      .replace(/Black leather wallet/gi, 'Ví da màu đen')
      .replace(/Personal item/gi, 'Vật dụng cá nhân')
      .replace(/(Đồ thất lạc:\s*)Phone\b/gi, '$1Điện thoại')
      .replace(/Guest Room/gi, 'Trong phòng')
      .replace(/Pool\s*\/\s*Spa\s*\/\s*Gym/gi, 'Hồ bơi / Spa / Gym')
      .replace(/Elevator\s*\/\s*Corridor/gi, 'Thang máy / Hành lang')
      .replace(/Taxi\s*\/\s*Parking/gi, 'Xe / Bãi đỗ xe')
      .replace(/Guest\s*\(Former Room\s+([\w-]+)\)/gi, 'Khách (Phòng cũ $1)')
      .replace(/Guest\s*\(Room\s+([\w-]+)\)/gi, 'Khách (Phòng $1)')
      .replace(/Guest\s*\(Main Lobby\)/gi, 'Khách (Sảnh chính)')
      .replace(/Former Room\s+([\w-]+)/gi, 'Phòng cũ $1')
      .replace(/Main Lobby/gi, 'Sảnh chính')
      .replace(/Bring luggage to (?:the )?room/gi, 'Mang hành lý lên phòng')
      .replace(/Take luggage down to lobby/gi, 'Mang hành lý xuống sảnh')
      .replace(/Collect luggage for checkout/gi, 'Thu nhận hành lý trả phòng')
      .replace(/Store luggage at lobby/gi, 'Gửi giữ hành lý tại sảnh')
      .replace(/Store luggage/gi, 'Gửi giữ hành lý')
      .replace(/Retrieve stored luggage/gi, 'Lấy lại hành lý đã gửi')
      .replace(/Room move assistance/gi, 'Hỗ trợ chuyển phòng')
      .replace(/Luggage assistance/gi, 'Hỗ trợ hành lý')
      .replace(/\((\d+)\s*bags?\)/gi, '($1 kiện)')
      .replace(/(\d+)\s*bag\(s\)/gi, '$1 kiện')
      .replace(/(\d+)\s*bags?\b/gi, '$1 kiện')
      .replace(/Right now/gi, 'Ngay bây giờ')
      .replace(/\bIn\s+(\d+)\s*min\b/gi, 'Sau $1 phút')
      .replace(/\bHotel Guest\b/gi, 'Khách lưu trú')
      .replace(/\bRoom\s+(\d+)/gi, 'Phòng $1');
  }

  return text;
}
