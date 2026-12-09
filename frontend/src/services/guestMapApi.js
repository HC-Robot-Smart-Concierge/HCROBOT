import { useEffect, useState } from 'react';

const API_BASE = '/api/v1/guest-maps';

// Lưu / tải ảnh / khôi phục: backend chỉ cho Admin đã đăng nhập (JWT)
function authHeaders(extra = {}) {
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('aurora_jwt_token') : null;
  return { ...extra, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

async function readError(res, fallback) {
  if (res.status === 401) return 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.';
  if (res.status === 403) return 'Chỉ quản trị viên được sửa sơ đồ tầng.';
  const data = await res.json().catch(() => ({}));
  if (Array.isArray(data.detail)) {
    // Lỗi kiểm tra dữ liệu (422): lấy câu đầu tiên dễ đọc
    const first = data.detail[0];
    return first?.msg ? String(first.msg).replace(/^Value error, /, '') : fallback;
  }
  return data.detail || data.message || fallback;
}

// Cấu hình đã nạp gần nhất, dùng chung cho mọi màn hình (kiosk, map, trang khách):
// lần mở map sau hiện ngay (không lóe bản mặc định), vẫn nạp lại nền để nhận thay đổi Admin vừa lưu
let configCache = null;
let configCacheJson = '';
let configInflight = null;
const configListeners = new Set();
const CONFIG_REFRESH_MS = 60 * 1000;

function publishConfig(cfg) {
  const json = JSON.stringify(cfg ?? null);
  if (json === configCacheJson) return; // không đổi => không vẽ lại
  configCache = cfg;
  configCacheJson = json;
  configListeners.forEach((fn) => fn(cfg));
}

export function preloadGuestMapConfig() {
  if (configInflight) return configInflight;
  configInflight = fetchGuestMapConfig()
    .then((cfg) => {
      publishConfig(cfg);
      return cfg;
    })
    .finally(() => {
      configInflight = null;
    });
  return configInflight;
}

/**
 * Hook: { config, loading } - loading chỉ true khi chưa từng nạp được cấu hình.
 * Kiosk chạy liên tục => tự nạp lại mỗi 60s và khi màn hình hiện lại, để điểm đến Admin vừa thêm/sửa có hiệu lực ngay.
 */
export function useGuestMapConfig() {
  const [config, setConfig] = useState(() => configCache);
  const [loading, setLoading] = useState(() => !configCache);
  useEffect(() => {
    let alive = true;
    let retryTimer = null;
    let attempt = 0;
    const onConfig = (cfg) => {
      if (!alive) return;
      setConfig(cfg);
      setLoading(false);
    };
    configListeners.add(onConfig);
    if (configCache) onConfig(configCache);
    const load = () => {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      preloadGuestMapConfig()
        .then(() => {
          attempt = 0;
          if (alive) setLoading(false);
        })
        .catch(() => {
          if (!alive) return;
          setLoading(false); // lỗi => dùng bản đã có / mặc định, thử lại phía sau
          attempt += 1;
          retryTimer = setTimeout(load, Math.min(30000, 3000 * attempt));
        });
    };
    load();
    const interval = setInterval(load, CONFIG_REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      configListeners.delete(onConfig);
      clearInterval(interval);
      if (retryTimer) clearTimeout(retryTimer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return { config, loading };
}

/** Điểm đến Admin cấu hình có tên xuất hiện trong câu nói (giống _match_custom_guest_map_poi ở backend). */
// Câu có ý hỏi đường (so trên bản bỏ dấu để nhận cả chữ STT không dấu)
const NAV_INTENT_RE = /(o dau|cho nao|noi nao|tang may|chi duong|dan duong|duong di|duong den|duong toi|loi di|di den|di toi|di ra|di len|(?:dan|dua) (?:toi|minh|den|ra|vao)|dat toi|cach di|cach den|ban do|so do|where|direction|how (?:do i|to) get|\bmap\b|take me|guide me|lead me)/;

export function matchCustomDestination(prompt, config = configCache) {
  if (!config?.has_custom_config || !Array.isArray(config.destinations)) return null;
  const strip = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
  const p = String(prompt || '').toLowerCase();
  const pPlain = strip(p);
  // Chỉ nhận khi câu có ý hỏi đường, để câu như "spa mở cửa mấy giờ" không tự mở bản đồ
  if (!NAV_INTENT_RE.test(pPlain)) return null;
  const sorted = [...config.destinations].sort((a, b) => (b.name || '').length - (a.name || '').length);
  for (const d of sorted) {
    const name = String(d.name || '').trim().toLowerCase();
    const short = name.split('(')[0].trim();
    const idPhrase = String(d.id || '').trim().toLowerCase().replace(/_/g, ' ');
    const tokens = [name, strip(name), short, strip(short), idPhrase].filter((t) => t.length >= 3);
    if (tokens.some((t) => p.includes(t) || pPlain.includes(t))) return d.id;
  }
  return null;
}

/**
 * Fetch custom guest floor map & wayfinding configuration.
 */
export async function fetchGuestMapConfig() {
  try {
    const res = await fetch(API_BASE, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Không thể tải cấu hình bản đồ tầng (${res.status})`);
    }
    return await res.json();
  } catch (err) {
    console.error('fetchGuestMapConfig error:', err);
    throw err;
  }
}

/**
 * Save custom guest floor map & destinations configuration.
 */
export async function saveGuestMapConfig(payload) {
  try {
    const res = await fetch(API_BASE, {
      method: 'PUT',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(await readError(res, `Lưu cấu hình bản đồ thất bại (${res.status})`));
    }
    const saved = await res.json();
    publishConfig(saved);
    return saved;
  } catch (err) {
    console.error('saveGuestMapConfig error:', err);
    throw err;
  }
}

/**
 * Upload a floor plan image and receive its URL + detected dimensions.
 */
export async function uploadFloorMapImage(file) {
  try {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch(`${API_BASE}/upload-image`, {
      method: 'POST',
      headers: authHeaders(),
      body: formData,
    });
    if (!res.ok) {
      throw new Error(await readError(res, `Tải ảnh bản đồ thất bại (${res.status})`));
    }
    return await res.json();
  } catch (err) {
    console.error('uploadFloorMapImage error:', err);
    throw err;
  }
}

/**
 * Reset custom guest floor map config back to built-in defaults.
 */
export async function resetGuestMapConfig() {
  try {
    const res = await fetch(`${API_BASE}/reset`, { method: 'POST', headers: authHeaders() });
    if (!res.ok) {
      throw new Error(await readError(res, `Khôi phục bản đồ mặc định thất bại (${res.status})`));
    }
    const cfg = await res.json();
    publishConfig(cfg);
    return cfg;
  } catch (err) {
    console.error('resetGuestMapConfig error:', err);
    throw err;
  }
}

/**
 * Build an SVG polyline path through an ordered list of 2D points.
 */
export function buildPolylineSvgPath(points = []) {
  const valid = (points || []).filter(
    (p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))
  );
  if (valid.length === 0) return '';
  if (valid.length === 1) return `M ${Math.round(valid[0].x)} ${Math.round(valid[0].y)}`;
  return valid
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${Math.round(p.x)} ${Math.round(p.y)}`)
    .join(' ');
}

/**
 * Build a clean orthogonal SVG path between two 2D points.
 */
export function buildOrthogonalSvgPath(startPt, endPt, waypoints = []) {
  if (!startPt || !endPt) return '';
  if (Array.isArray(waypoints) && waypoints.length > 0) {
    return buildPolylineSvgPath([startPt, ...waypoints, endPt]);
  }
  const x1 = Math.round(startPt.x);
  const y1 = Math.round(startPt.y);
  const x2 = Math.round(endPt.x);
  const y2 = Math.round(endPt.y);
  if (x1 === x2 && y1 === y2) return `M ${x1} ${y1}`;
  if (x1 === x2 || y1 === y2) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const midX = Math.round((x1 + x2) / 2);
  return `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
}

/**
 * Ảnh dọc của tầng: điểm (x, y) theo ảnh ngang W x H -> điểm trên ảnh dọc pw x ph.
 * Đặt theo phần trăm nên ảnh dọc vẽ lại có khung rộng / hẹp hơn vẫn khớp.
 *   cw : ảnh ngang xoay 90° theo chiều kim đồng hồ (phía phải ảnh ngang -> phía dưới ảnh dọc)
 *   ccw: xoay ngược chiều kim đồng hồ (phía phải ảnh ngang -> phía trên ảnh dọc)
 */
export function toPortraitPoint(p, floor) {
  if (!p) return p;
  const W = floor.width || 1840;
  const H = floor.height || 1174;
  const pw = floor.portrait_width || H;
  const ph = floor.portrait_height || W;
  if (floor.portrait_rotation === 'ccw') {
    return { x: (p.y / H) * pw, y: ((W - p.x) / W) * ph };
  }
  return { x: ((H - p.y) / H) * pw, y: (p.x / W) * ph };
}

/** Ngược lại: điểm trên ảnh dọc -> toạ độ ảnh ngang (để Admin chấm trên ảnh dọc). */
export function fromPortraitPoint(p, floor) {
  const W = floor.width || 1840;
  const H = floor.height || 1174;
  const rx = p.x / (floor.portrait_width || H);
  const ry = p.y / (floor.portrait_height || W);
  if (floor.portrait_rotation === 'ccw') {
    return { x: W * (1 - ry), y: H * rx };
  }
  return { x: W * ry, y: H * (1 - rx) };
}

/** Đổi đường SVG dạng "M x y L x y ..." (buildOrthogonalSvgPath) sang khung ảnh dọc. */
export function toPortraitPath(d, floor) {
  if (!d) return d;
  return d.replace(/([ML])\s*(-?[\d.]+)\s+(-?[\d.]+)/g, (_, cmd, x, y) => {
    const q = toPortraitPoint({ x: Number(x), y: Number(y) }, floor);
    return `${cmd} ${Math.round(q.x * 10) / 10} ${Math.round(q.y * 10) / 10}`;
  });
}

const KNOWN_DEST_EN = {
  infinity_pool: 'Infinity Pool',
  gym: 'Fitness & Gym Center',
  locker_room: 'Locker & Changing Room',
  spa: 'Herbal Spa & Massage',
  restaurant: 'Central Kitchen & 24/7 Room Service Pickup',
  kitchen: 'Main Kitchen',
  preparation_area: 'Preparation Area',
  warehouse: 'Warehouse',
  restroom_f2: 'Floor 2 Restroom',
  rooftop_coffee: 'Rooftop Coffee & View',
  bar: 'Sky Lounge Bar',
  karaoke: 'VIP Karaoke Room',
  front_desk: 'Front Desk',
  restroom_ground: 'Lobby Restroom',
  elevator_ground: 'Lobby Elevator',
  parking_car: 'Car Parking (B2)',
  parking_bike: 'Motorbike Parking (B1)',
  gift_shop: 'Gift Shop',
};

const KNOWN_DEST_VI = {
  infinity_pool: 'Hồ Bơi Vô Cực',
  gym: 'Phòng Tập Gym & Fitness',
  locker_room: 'Phòng Thay Đồ & Tắm',
  spa: 'Thảo Mộc Spa & Massage',
  restaurant: 'Khu Vực Lấy Đồ & Room Service 24/7',
  kitchen: 'Khu Bếp Chính',
  preparation_area: 'Khu Vực Sơ Chế',
  warehouse: 'Nhà Kho Thực Phẩm',
  restroom_f2: 'Nhà Vệ Sinh Tầng 2',
  rooftop_coffee: 'Rooftop Coffee & View',
  bar: 'Quầy Bar Sky Lounge',
  karaoke: 'Phòng VIP Karaoke',
  front_desk: 'Quầy Lễ Tân',
  restroom_ground: 'Nhà Vệ Sinh Sảnh',
  elevator_ground: 'Thang máy ở sảnh',
  parking_car: 'Bãi Đỗ Xe Ô Tô (Hầm B2)',
  parking_bike: 'Bãi Giữ Xe Máy (Hầm B1)',
  gift_shop: 'Cửa Hàng Lưu Niệm',
};

const VI_CHAR_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

const DEFAULT_FLOOR_VI_IMAGES = {
  '/maps/floor_2.png': '/maps/floor_2_vi.png',
  '/maps/floor_5.png': '/maps/floor_5_vi.png',
  '/maps/floor_6.png': '/maps/floor_6_vi.png',
};

/** Select the floor map image matching the active language (English = image, Vietnamese = image_vi || image). */
export function getLocalizedFloorImage(floor, isEn = false) {
  if (!floor) return '';
  if (isEn) return floor.image || '';
  return floor.image_vi || DEFAULT_FLOOR_VI_IMAGES[floor.image] || floor.image || '';
}

/** Localize floor level badge/text (e.g. "Tầng 5" <-> "Floor 5", "Ground" <-> "Tầng Trệt"). */
export function localizeFloorLevel(level, isEn = false) {
  const raw = String(level || '').trim();
  if (!raw) return isEn ? 'Ground Floor' : 'Tầng Trệt';
  if (isEn) {
    if (/^(?:ground|tầng\s*trệt|sảnh\s*trệt)$/i.test(raw)) return 'Ground Floor';
    const floorMatch = raw.match(/^(?:tầng|lầu)\s*(\d+)$/i);
    if (floorMatch) return `Floor ${floorMatch[1]}`;
    const basementMatch = raw.match(/^hầm\s*(b\d+)$/i);
    if (basementMatch) return `Basement ${basementMatch[1].toUpperCase()}`;
    return raw;
  }
  if (/^ground(?:\s*floor)?$/i.test(raw)) return 'Tầng Trệt';
  const floorMatch = raw.match(/^floor\s*(\d+)$/i);
  if (floorMatch) return `Tầng ${floorMatch[1]}`;
  return raw;
}

/** Localize destination title for customer display & speech. */
export function localizeDestinationName(name, isEn = false, destId = '') {
  const raw = String(name || '').trim();
  const id = String(destId || '').trim();
  if (isEn) {
    if (id && KNOWN_DEST_EN[id]) return KNOWN_DEST_EN[id];
    const roomIdMatch = id.match(/^room_(\d+)$/i);
    if (roomIdMatch) return `Room ${roomIdMatch[1]}`;
    const roomTxtMatch = raw.match(/^phòng(?:\s+nghỉ)?\s+(\d+)$/i);
    if (roomTxtMatch) return `Room ${roomTxtMatch[1]}`;
    const paren = raw.match(/^(.+?)\s*\(([^()]+)\)\s*$/);
    if (paren && VI_CHAR_RE.test(paren[1]) && !VI_CHAR_RE.test(paren[2])) {
      return paren[2].trim();
    }
    return raw;
  }
  if (id && KNOWN_DEST_VI[id]) return KNOWN_DEST_VI[id];
  const paren = raw.match(/^(.+?)\s*\(([^()]+)\)\s*$/);
  if (paren && VI_CHAR_RE.test(paren[1]) && !VI_CHAR_RE.test(paren[2])) {
    return paren[1].trim();
  }
  return raw;
}

/** Localize duration labels such as "3 Phút" -> "3 min". */
export function localizeDurationLabel(time, isEn = false) {
  const raw = String(time || '').trim();
  if (!raw) return isEn ? '2 min' : '2 Phút';
  return isEn ? raw.replace(/phút/gi, 'min') : raw.replace(/\bmin(?:s|utes?)?\b/gi, 'Phút');
}

/** Điểm đến Admin cấu hình theo ngôn ngữ: dịch tiêu đề, tầng, thời gian và lời chỉ đường. */
export function localizeCustomDestination(dest, isEn) {
  if (!dest) return null;
  const localizedName = localizeDestinationName(dest.name, isEn, dest.id);
  const localizedFloor = localizeFloorLevel(dest.floorLevel, isEn);
  const localizedTime = localizeDurationLabel(dest.time, isEn);
  if (!isEn) {
    return {
      ...dest,
      name: localizedName,
      floorLevel: localizedFloor,
      time: localizedTime,
    };
  }
  return {
    ...dest,
    name: localizedName,
    floorLevel: localizedFloor,
    time: localizedTime,
    step1Text: dest.step1TextEn || dest.step1Text,
    step2Text: dest.step2TextEn || dest.step2Text,
  };
}

/**
 * Merge API custom config with built-in fallback floors & destinations.
 */
export function buildDynamicMapData(config, fallbackFloors, fallbackDestinations) {
  if (!config?.has_custom_config || !Array.isArray(config.floors) || config.floors.length === 0) {
    const fallbackGround =
      fallbackFloors.find((f) => f.id === '3' || f.level === 'Ground') || fallbackFloors[0];
    return {
      isCustom: false,
      floors: fallbackFloors,
      destinations: fallbackDestinations,
      groundFloor: fallbackGround,
      groundToElevatorPath: null,
    };
  }

  const sortedFloors = [...config.floors]
    .sort((a, b) => (a.floor_number ?? 0) - (b.floor_number ?? 0))
    .map((f) => ({
      id: f.id,
      floor_number: f.floor_number ?? 1,
      level: f.level,
      name: f.name,
      image: f.image,
      image_vi: f.image_vi || DEFAULT_FLOOR_VI_IMAGES[f.image] || null,
      width: f.width || 1840,
      height: f.height || 1174,
      is_ground: Boolean(f.is_ground),
      elevator_coords: f.elevator_coords || null,
      robot_coords: f.robot_coords || null,
      ground_to_elevator_waypoints: Array.isArray(f.ground_to_elevator_waypoints)
        ? f.ground_to_elevator_waypoints
        : [],
    }));

  const groundFloor = sortedFloors.find((f) => f.is_ground) || sortedFloors[0];
  const floorById = Object.fromEntries(sortedFloors.map((f) => [f.id, f]));

  const groundToElevatorPath =
    groundFloor?.robot_coords && groundFloor?.elevator_coords
      ? buildOrthogonalSvgPath(
          groundFloor.robot_coords,
          groundFloor.elevator_coords,
          groundFloor.ground_to_elevator_waypoints
        )
      : '';

  const destMap = {};
  (config.destinations || []).forEach((dest) => {
    const targetFloor = floorById[dest.floor_id];
    if (!targetFloor) return;
    const isDifferentFloor = targetFloor.id !== groundFloor.id;
    const startPt = isDifferentFloor
      ? targetFloor.elevator_coords || { x: Math.round(targetFloor.width / 2), y: Math.round(targetFloor.height / 2) }
      : groundFloor.robot_coords || { x: Math.round(groundFloor.width / 2), y: Math.round(groundFloor.height / 2) };

    const routeTarget = buildOrthogonalSvgPath(startPt, dest.coords, dest.waypoints);

    destMap[dest.id] = {
      id: dest.id,
      name: dest.name,
      floorId: targetFloor.id,
      floorLevel: targetFloor.level,
      category: dest.category || 'Tiện ích',
      icon: '',
      time: dest.time || '2 Phút',
      distance: dest.distance || '80m',
      isDifferentFloor,
      // Admin tự nhập > tự sinh từ đường vẽ (backend auto_step*) > câu chung
      step1Text:
        dest.step1_text ||
        dest.auto_step1_text ||
        (isDifferentFloor
          ? `Chặng 1: Đi từ vị trí Robot đến Thang máy và lên ${targetFloor.level}.`
          : `Đi theo đường dẫn trên sơ đồ ${groundFloor.level} tới ${dest.name}.`),
      step2Text:
        dest.step2_text ||
        dest.auto_step2_text ||
        (isDifferentFloor
          ? `Chặng 2: Ra khỏi thang máy tại ${targetFloor.level}, đi theo chỉ dẫn tới ${dest.name}.`
          : ''),
      // Tiếng Anh: Admin tự nhập > tự sinh từ đường vẽ
      step1TextEn: dest.step1_text_en || dest.auto_step1_text_en || '',
      step2TextEn: dest.step2_text_en || dest.auto_step2_text_en || '',
      coords: dest.coords,
      routeTarget,
    };
  });

  const destinations = Object.keys(destMap).length > 0 ? destMap : { ...fallbackDestinations };
  const fallbackElevator = fallbackDestinations.elevator_ground;
  if (!destMap.elevator_ground && fallbackElevator) {
    if (groundToElevatorPath) {
      destinations.elevator_ground = {
        ...fallbackElevator,
        floorId: groundFloor.id,
        floorLevel: groundFloor.level,
        coords: groundFloor.elevator_coords,
        routeTarget: groundToElevatorPath,
      };
    } else {
      delete destinations.elevator_ground;
    }
  }

  return {
    isCustom: true,
    floors: sortedFloors,
    destinations,
    groundFloor,
    groundToElevatorPath,
  };
}
