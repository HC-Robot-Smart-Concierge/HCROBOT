import React, { useState, useEffect, useMemo } from 'react';
import {
  Compass,
  Navigation,
  Sparkles,
  Layers,
  ChevronRight,
  Maximize2,
  Volume2,
  Clock,
  Footprints,
  ArrowUpRight,
  RefreshCw,
  Eye,
  CheckCircle2,
  ArrowUp,
  MapPin,
  Check,
  ArrowRight,
  X,
  ChevronUp,
  ChevronDown,
  QrCode,
  Smartphone,
  Map as MapIcon,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { calculateFloorRoute } from '../../services/indoorNavigation/index.js';
import { useGuideMapWithStatus, useRobotMapPose, worldToCell, preloadGuideMap } from '../../services/robotFloorPose.js';
import { NavLayoutLayer, NAV_THEME, metersToCell, findLayoutRobotHome, findLayoutElevators } from './guestNavSymbols.jsx';
import {
  floorLayoutKey, floorMapFromLayout, rasterizeLayout, routeOnGrid, findLayoutDestination,
  routeToNearest, routeFromNearest,
} from '../../services/layoutRouting.js';
import { fetchGuestNavLayout } from '../../services/guestNavLayoutApi.js';
import { guestFrameFor, cellToFrame, encodeFramePoints } from '../../services/guestFrame.js';
import { fetchGuestMapConfig, buildDynamicMapData } from '../../services/guestMapApi';

// Layout tầng khách sạn (Admin vẽ) – nạp theo tầng, giữ trong bộ nhớ
const floorLayoutCache = new Map();
const floorLayoutInflight = new Map();

const loadFloorLayoutCached = (key) => {
  if (floorLayoutInflight.has(key)) return floorLayoutInflight.get(key);
  const p = fetchGuestNavLayout(key)
    .then((l) => {
      floorLayoutCache.set(key, l);
      return l;
    })
    .finally(() => {
      floorLayoutInflight.delete(key);
    });
  floorLayoutInflight.set(key, p);
  return p;
};

export const preloadFloorMapLayouts = (floorIds = ['1', '2', '3', '4', '5', '6', '7', '8']) => {
  preloadGuideMap().catch(() => {});
  floorIds.forEach((fid) => {
    const key = floorLayoutKey(fid);
    if (key && !floorLayoutCache.has(key)) {
      loadFloorLayoutCached(key).catch(() => {});
    }
  });
};

const useHotelFloorLayout = (floorId) => {
  const key = floorId ? floorLayoutKey(floorId) : null;
  const [layout, setLayout] = useState(() => (key ? floorLayoutCache.get(key) ?? null : null));
  const [loading, setLoading] = useState(() => Boolean(key && !floorLayoutCache.has(key)));
  // Đổi tầng: lần vẽ đầu tiên state vẫn là layout tầng trước (effect chạy sau khi vẽ) => ảnh map cũ lóe lên.
  // Ghi nhớ state thuộc tầng nào; lệch tầng thì đọc thẳng cache / coi như đang tải.
  const [stateKey, setStateKey] = useState(key);
  useEffect(() => {
    setStateKey(key);
    if (!key) {
      setLayout(null);
      setLoading(false);
      return undefined;
    }
    let alive = true;
    let retryTimer = null;
    let attempt = 0;
    const cached = floorLayoutCache.get(key) ?? null;
    setLayout(cached);
    setLoading(!floorLayoutCache.has(key));
    const load = () => loadFloorLayoutCached(key)
      .then((l) => {
        if (!alive) return;
        setLayout(l);
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        // Lỗi tạm => giữ bản đã nạp (nếu có) và thử lại, không kẹt ở map cũ
        if (!floorLayoutCache.has(key)) setLayout(null);
        setLoading(false);
        attempt += 1;
        retryTimer = setTimeout(load, Math.min(30000, 3000 * attempt));
      });
    load();
    return () => { alive = false; if (retryTimer) clearTimeout(retryTimer); };
  }, [key]);
  if (stateKey !== key) {
    return key
      ? { layout: floorLayoutCache.get(key) ?? null, loading: !floorLayoutCache.has(key) }
      : { layout: null, loading: false };
  }
  return { layout, loading };
};

// Danh sách cấu hình 8 Tầng trong khách sạn
export const HOTEL_FLOORS = [
  { id: '1', level: 'B2', name: 'Hầm B2 · Bãi Đỗ Xe Ô Tô', image: '/maps/floor_b2.png', width: 1840, height: 1174 },
  { id: '2', level: 'B1', name: 'Hầm B1 · Bãi Xe Máy', image: '/maps/floor_b1.png', width: 1840, height: 1174 },
  { id: '3', level: 'Ground', name: 'Tầng Trệt · Sảnh & Tiếp Tân', image: '/maps/floor_1.png', width: 1840, height: 1174 },
  { id: '4', level: 'Tầng 2', name: 'Tầng 2 · Bếp Trung Tâm & Room Service 24/7', image: '/maps/floor_2.png', width: 1840, height: 1174 },
  { id: '5', level: 'Tầng 3', name: 'Tầng 3 · Phòng Nghỉ (301-310)', image: '/maps/floor_3.png', width: 1840, height: 1174 },
  { id: '6', level: 'Tầng 4', name: 'Tầng 4 · Phòng Nghỉ (401-410)', image: '/maps/floor_4.png', width: 1840, height: 1174 },
  { id: '7', level: 'Tầng 5', name: 'Tầng 5 · Hồ Bơi, Spa & Gym', image: '/maps/floor_5.png', width: 1840, height: 1174 },
  { id: '8', level: 'Tầng 6', name: 'Tầng 6 · Rooftop Coffee & Bar', image: '/maps/floor_6.png', width: 1840, height: 1174 },
];

// Danh bạ các điểm đến (POI) nổi bật
export const HOTEL_DESTINATIONS = {
  // === TẦNG 5 ===
  infinity_pool: {
    id: 'infinity_pool',
    name: 'Hồ Bơi Vô Cực (Infinity Pool)',
    floorId: '7',
    floorLevel: 'TẦNG 5',
    category: 'Thư Giãn & Bơi Lội',
    icon: '',
    time: '3 Phút',
    distance: '115m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Đi từ sảnh Lobby đến Thang máy A và bấm lên Tầng 5.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, rẽ trái đi hết hành lang qua cửa kính là đến Hồ bơi vô cực.',
    coords: { x: 380, y: 230 },
    routeTarget: 'M 1715 560 L 1005 560 Q 940 560, 900 620 L 870 700 Q 855 745, 820 745 L 680 745 Q 600 745, 600 680 L 600 360 Q 600 270, 520 250 L 380 230',
  },
  gym: {
    id: 'gym',
    name: 'Fitness & Gym Center',
    floorId: '7',
    floorLevel: 'TẦNG 5',
    category: 'Thể Thao & Sức Khỏe',
    icon: '',
    time: '3 Phút',
    distance: '110m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 5.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng xuống cuối hành lang để vào Phòng tập thể hình.',
    coords: { x: 1450, y: 880 },
    routeTarget: 'M 1715 560 L 1490 560 Q 1450 560, 1450 600 L 1450 715 L 1450 880',
  },
  locker_room: {
    id: 'locker_room',
    name: 'Phòng Thay Đồ & Tắm (Locker Room)',
    floorId: '7',
    floorLevel: 'TẦNG 5',
    category: 'Tiện Ích Hồ Bơi & Gym',
    icon: '',
    time: '3 Phút',
    distance: '110m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 5.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, phòng thay đồ & tắm nằm cạnh khu hồ bơi, phía cánh trái tầng 5.',
    coords: { x: 190, y: 800 },
    routeTarget: 'M 1715 560 L 1005 560 Q 940 560, 900 620 L 820 745 L 560 745 L 380 690 L 190 800',
  },
  spa: {
    id: 'spa',
    name: 'Thảo Mộc Spa & Massage',
    floorId: '7',
    floorLevel: 'TẦNG 5',
    category: 'Chăm Sóc Sức Khỏe',
    icon: '',
    time: '3 Phút',
    distance: '105m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 5.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, rẽ trái 15m vào cửa phòng Spa.',
    coords: { x: 1080, y: 230 },
    routeTarget: 'M 1715 560 L 1120 560 Q 1080 560, 1080 520 L 1080 458 L 1080 230',
  },

  // === TẦNG 2: BẾP TRUNG TÂM & GỌI MÓN TẬN PHÒNG 24/7 ===
  restaurant: {
    id: 'restaurant',
    name: 'Bếp Trung Tâm & Room Service 24/7 (Quầy Nhận Món)',
    floorId: '4',
    floorLevel: 'TẦNG 2',
    category: 'Ẩm Thực Tận Phòng',
    icon: '',
    time: '2 Phút',
    distance: '80m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Đi từ sảnh tiếp tân ra Thang máy A và bấm lên Tầng 2.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng theo hành lang vào Quầy Nhận Món. Khách sạn không có nhà hàng tại chỗ, phục vụ ăn uống tận phòng 24/7.',
    coords: { x: 800, y: 260 },
    routeTarget: 'M 1715 560 L 1391 322 Q 1375 310, 1356 304 L 1239 266 Q 1220 260, 1200 260 L 800 260',
  },
  kitchen: {
    id: 'kitchen',
    name: 'Khu Bếp Chính (Kitchen)',
    floorId: '4',
    floorLevel: 'TẦNG 2',
    category: 'Khu Bếp & Chế Biến',
    icon: '',
    time: '2 Phút',
    distance: '90m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Đi từ sảnh tiếp tân ra Thang máy A và bấm lên Tầng 2.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi dọc hành lang bên phải rẽ vào cửa Khu Bếp Chính.',
    coords: { x: 680, y: 850 },
    routeTarget: 'M 1715 560 L 1393 711 Q 1375 720, 1355 722 L 1120 748 Q 1100 750, 1081 755 L 680 850',
  },
  preparation_area: {
    id: 'preparation_area',
    name: 'Khu Sơ Chế (Preparation Area)',
    floorId: '4',
    floorLevel: 'TẦNG 2',
    category: 'Khu Vực Bếp',
    icon: '',
    time: '2.5 Phút',
    distance: '95m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 2.',
    step2Text: 'Chặng 2: Đi qua sảnh nhận món sang phòng sơ chế thực phẩm góc bên trái.',
    coords: { x: 180, y: 260 },
    routeTarget: 'M 1715 560 L 1391 322 Q 1375 310, 1356 304 L 1239 266 Q 1220 260, 1200 260 L 375 260 Q 355 260, 335 260 L 180 260',
  },
  warehouse: {
    id: 'warehouse',
    name: 'Kho Nguyên Liệu & Thực Phẩm (Warehouse)',
    floorId: '4',
    floorLevel: 'TẦNG 2',
    category: 'Kho Vận & Thực Phẩm',
    icon: '',
    time: '2 Phút',
    distance: '85m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 2.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng theo hành lang vào Kho thực phẩm bên tay phải.',
    coords: { x: 1600, y: 160 },
    routeTarget: 'M 1715 560 L 1561 327 Q 1550 310, 1556 291 L 1600 160',
  },
  restroom_f2: {
    id: 'restroom_f2',
    name: 'Nhà Vệ Sinh Tầng 2 (Restroom)',
    floorId: '4',
    floorLevel: 'TẦNG 2',
    category: 'Tiện Ích Vệ Sinh',
    icon: '',
    time: '2 Phút',
    distance: '90m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 2.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng xuống cuối hành lang để vào Nhà Vệ Sinh Nam/Nữ.',
    coords: { x: 1650, y: 960 },
    routeTarget: 'M 1715 560 L 1654 850 Q 1650 870, 1650 890 L 1650 960',
  },

  // === TẦNG 3: PHÒNG NGHỈ 301 - 309 (MAP 5.PNG) ===
  room_301: {
    id: 'room_301',
    name: 'Phòng Nghỉ 301',
    floorId: '5',
    floorLevel: 'TẦNG 3',
    category: 'Phòng Khách',
    icon: '',
    time: '2 Phút',
    distance: '85m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 3.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, rẽ vào hành lang và bước vào Phòng 301 ngay cạnh thang máy.',
    coords: { x: 1656, y: 220 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 540 L 1656 220',
  },
  room_302: {
    id: 'room_302',
    name: 'Phòng Nghỉ 302',
    floorId: '5',
    floorLevel: 'TẦNG 3',
    category: 'Phòng Khách',
    icon: '',
    time: '2 Phút',
    distance: '90m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 3.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi dọc hành lang rẽ vào Phòng 302 dãy bên phải.',
    coords: { x: 1288, y: 220 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 540 L 1656 240 Q 1656 220, 1636 220 L 1288 220',
  },
  room_303: {
    id: 'room_303',
    name: 'Phòng Nghỉ 303',
    floorId: '5',
    floorLevel: 'TẦNG 3',
    category: 'Phòng Khách',
    icon: '',
    time: '2.5 Phút',
    distance: '95m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 3.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng theo hành lang tới Phòng 303 bên tay phải.',
    coords: { x: 920, y: 220 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 540 L 1656 240 Q 1656 220, 1636 220 L 920 220',
  },
  room_304: {
    id: 'room_304',
    name: 'Phòng Nghỉ 304',
    floorId: '5',
    floorLevel: 'TẦNG 3',
    category: 'Phòng Khách',
    icon: '',
    time: '2.5 Phút',
    distance: '100m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 3.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi hết hành lang tới Phòng 304 góc bên phải cuối dãy.',
    coords: { x: 552, y: 220 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 540 L 1656 240 Q 1656 220, 1636 220 L 552 220',
  },
  room_305: {
    id: 'room_305',
    name: 'Phòng Nghỉ 305',
    floorId: '5',
    floorLevel: 'TẦNG 3',
    category: 'Phòng Khách',
    icon: '',
    time: '2.5 Phút',
    distance: '105m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 3.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi hết hành lang sang góc trái dãy dưới là Phòng 305.',
    coords: { x: 184, y: 220 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 540 L 1656 240 Q 1656 220, 1636 220 L 184 220',
  },
  room_306: {
    id: 'room_306',
    name: 'Phòng Nghỉ 306',
    floorId: '5',
    floorLevel: 'TẦNG 3',
    category: 'Phòng Khách',
    icon: '',
    time: '2.5 Phút',
    distance: '100m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 3.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi dọc hành lang rẽ vào Phòng 306.',
    coords: { x: 184, y: 920 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 580 L 1656 900 Q 1656 920, 1636 920 L 184 920',
  },
  room_307: {
    id: 'room_307',
    name: 'Phòng Nghỉ 307',
    floorId: '5',
    floorLevel: 'TẦNG 3',
    category: 'Phòng Khách',
    icon: '',
    time: '2 Phút',
    distance: '95m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 3.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi dọc hành lang rẽ vào Phòng 307 dãy đối diện.',
    coords: { x: 552, y: 920 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 580 L 1656 900 Q 1656 920, 1636 920 L 552 920',
  },
  room_308: {
    id: 'room_308',
    name: 'Phòng Nghỉ 308',
    floorId: '5',
    floorLevel: 'TẦNG 3',
    category: 'Phòng Khách',
    icon: '',
    time: '2 Phút',
    distance: '90m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 3.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng xuống dãy phòng đối diện để vào Phòng 308.',
    coords: { x: 920, y: 920 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 580 L 1656 900 Q 1656 920, 1636 920 L 920 920',
  },
  room_309: {
    id: 'room_309',
    name: 'Phòng Nghỉ 309',
    floorId: '5',
    floorLevel: 'TẦNG 3',
    category: 'Phòng Khách',
    icon: '',
    time: '2 Phút',
    distance: '85m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 3.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng xuống góc phải dãy phòng đối diện là Phòng 309.',
    coords: { x: 1288, y: 920 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 580 L 1656 900 Q 1656 920, 1636 920 L 1288 920',
  },

  room_310: {
    id: 'room_310',
    name: 'Phòng Nghỉ 310',
    floorId: '5',
    floorLevel: 'TẦNG 3',
    category: 'Phòng Khách',
    icon: '',
    time: '2 Phút',
    distance: '85m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 3.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, rẽ vào Phòng 310 ngay cạnh thang máy dãy đối diện.',
    coords: { x: 1656, y: 920 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 580 L 1656 920',
  },

  // === TẦNG 4: PHÒNG NGHỈ 401 - 410 (MAP 6.PNG) ===
  room_401: {
    id: 'room_401',
    name: 'Phòng Nghỉ 401',
    floorId: '6',
    floorLevel: 'TẦNG 4',
    category: 'Phòng Khách',
    icon: '',
    time: '2.5 Phút',
    distance: '85m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 4.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, rẽ vào hành lang và bước vào Phòng 401 ngay cạnh thang máy.',
    coords: { x: 1656, y: 220 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 540 L 1656 220',
  },
  room_402: {
    id: 'room_402',
    name: 'Phòng Nghỉ 402',
    floorId: '6',
    floorLevel: 'TẦNG 4',
    category: 'Phòng Khách',
    icon: '',
    time: '2.5 Phút',
    distance: '90m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 4.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi dọc hành lang rẽ vào Phòng 402 dãy bên phải.',
    coords: { x: 1288, y: 220 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 540 L 1656 240 Q 1656 220, 1636 220 L 1288 220',
  },
  room_403: {
    id: 'room_403',
    name: 'Phòng Nghỉ 403',
    floorId: '6',
    floorLevel: 'TẦNG 4',
    category: 'Phòng Khách',
    icon: '',
    time: '3 Phút',
    distance: '95m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 4.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng theo hành lang tới Phòng 403 bên tay phải.',
    coords: { x: 920, y: 220 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 540 L 1656 240 Q 1656 220, 1636 220 L 920 220',
  },
  room_404: {
    id: 'room_404',
    name: 'Phòng Nghỉ 404',
    floorId: '6',
    floorLevel: 'TẦNG 4',
    category: 'Phòng Khách',
    icon: '',
    time: '3 Phút',
    distance: '100m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 4.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi hết hành lang tới Phòng 404 góc bên phải cuối dãy.',
    coords: { x: 552, y: 220 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 540 L 1656 240 Q 1656 220, 1636 220 L 552 220',
  },
  room_405: {
    id: 'room_405',
    name: 'Phòng Nghỉ 405',
    floorId: '6',
    floorLevel: 'TẦNG 4',
    category: 'Phòng Khách',
    icon: '',
    time: '3 Phút',
    distance: '105m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 4.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi hết hành lang sang góc trái dãy dưới là Phòng 405.',
    coords: { x: 184, y: 220 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 540 L 1656 240 Q 1656 220, 1636 220 L 184 220',
  },
  room_406: {
    id: 'room_406',
    name: 'Phòng Nghỉ 406',
    floorId: '6',
    floorLevel: 'TẦNG 4',
    category: 'Phòng Khách',
    icon: '',
    time: '3 Phút',
    distance: '100m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 4.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi dọc hành lang rẽ vào Phòng 406.',
    coords: { x: 184, y: 920 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 580 L 1656 900 Q 1656 920, 1636 920 L 184 920',
  },
  room_407: {
    id: 'room_407',
    name: 'Phòng Nghỉ 407',
    floorId: '6',
    floorLevel: 'TẦNG 4',
    category: 'Phòng Khách',
    icon: '',
    time: '2.5 Phút',
    distance: '95m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 4.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi dọc hành lang rẽ vào Phòng 407 dãy đối diện.',
    coords: { x: 552, y: 920 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 580 L 1656 900 Q 1656 920, 1636 920 L 552 920',
  },
  room_408: {
    id: 'room_408',
    name: 'Phòng Nghỉ 408',
    floorId: '6',
    floorLevel: 'TẦNG 4',
    category: 'Phòng Khách',
    icon: '',
    time: '2.5 Phút',
    distance: '90m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 4.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng xuống dãy phòng đối diện để vào Phòng 408.',
    coords: { x: 920, y: 920 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 580 L 1656 900 Q 1656 920, 1636 920 L 920 920',
  },
  room_409: {
    id: 'room_409',
    name: 'Phòng Nghỉ 409',
    floorId: '6',
    floorLevel: 'TẦNG 4',
    category: 'Phòng Khách',
    icon: '',
    time: '2.5 Phút',
    distance: '85m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 4.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng xuống góc phải dãy phòng đối diện là Phòng 409.',
    coords: { x: 1288, y: 920 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 580 L 1656 900 Q 1656 920, 1636 920 L 1288 920',
  },
  room_410: {
    id: 'room_410',
    name: 'Phòng Nghỉ 410',
    floorId: '6',
    floorLevel: 'TẦNG 4',
    category: 'Phòng Khách',
    icon: '',
    time: '2.5 Phút',
    distance: '85m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Ra Thang máy A tại sảnh và bấm lên Tầng 4.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, rẽ vào Phòng 410 ngay cạnh thang máy dãy đối diện.',
    coords: { x: 1656, y: 920 },
    routeTarget: 'M 1715 560 L 1676 560 Q 1656 560, 1656 580 L 1656 920',
  },

  // === TẦNG 6: ROOFTOP COFFEE, BAR, GIFT SHOP & KARAOKE (MAP 8.PNG) ===
  rooftop_coffee: {
    id: 'rooftop_coffee',
    name: 'Rooftop Coffee & View',
    floorId: '8',
    floorLevel: 'TẦNG 6',
    category: 'Cafe Sân Thượng',
    icon: '',
    time: '4 Phút',
    distance: '130m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Di chuyển tới Thang máy A và bấm lên Tầng 6 (Cao nhất).',
    step2Text: 'Chặng 2: Ra khỏi thang máy, rẽ trái là tới Rooftop Coffee với view toàn cảnh thành phố.',
    coords: { x: 380, y: 230 },
    routeTarget: 'M 1715 560 L 1005 560 Q 940 560, 900 620 L 870 700 Q 855 745, 820 745 L 680 745 Q 600 745, 600 680 L 600 360 Q 600 270, 520 250 L 380 230',
  },
  bar: {
    id: 'bar',
    name: 'Sky Lounge Bar',
    floorId: '8',
    floorLevel: 'TẦNG 6',
    category: 'Đồ Uống & Rượu Vang',
    icon: '',
    time: '4 Phút',
    distance: '120m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 6.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, rẽ trái đi khoảng 10m là tới Sky Lounge Bar.',
    coords: { x: 1080, y: 230 },
    routeTarget: 'M 1715 560 L 1120 560 Q 1080 560, 1080 520 L 1080 458 L 1080 230',
  },
  karaoke: {
    id: 'karaoke',
    name: 'Phòng VIP Karaoke',
    floorId: '8',
    floorLevel: 'TẦNG 6',
    category: 'Giải Trí Âm Nhạc',
    icon: '',
    time: '4 Phút',
    distance: '125m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 6.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng sang cánh phải tầng 6 là Phòng VIP Karaoke.',
    coords: { x: 1450, y: 880 },
    routeTarget: 'M 1715 560 L 1490 560 Q 1450 560, 1450 600 L 1450 715 L 1450 880',
  },

  // === TẦNG TRỆT & HẦM ===
  front_desk: {
    id: 'front_desk',
    name: 'Quầy Lễ Tân (Front Desk)',
    floorId: '3',
    floorLevel: 'GROUND',
    category: 'Dịch Vụ Khách Hàng',
    icon: '',
    time: '1 Phút',
    distance: '15m',
    isDifferentFloor: false,
    step1Text: 'Đi thẳng qua cửa kính sảnh chính, quầy lễ tân nằm ngay bên tay phải bạn.',
    step2Text: '',
    coords: { x: 880, y: 570 },
    routeTarget: 'M 350 580 L 350 860 Q 350 880, 370 880 L 780 880 Q 800 880, 805 861 L 880 570',
  },
  restroom_ground: {
    id: 'restroom_ground',
    name: 'Nhà Vệ Sinh Sảnh (Lobby Restroom)',
    floorId: '3',
    floorLevel: 'GROUND',
    category: 'Tiện Ích Vệ Sinh',
    icon: '',
    time: '1 Phút',
    distance: '25m',
    isDifferentFloor: false,
    step1Text: 'Từ sảnh chính, đi về phía tay phải sau quầy lễ tân để vào Nhà Vệ Sinh.',
    step2Text: '',
    coords: { x: 1600, y: 1000 },
    routeTarget: 'M 350 580 L 350 860 Q 350 880, 370 882 L 1600 1000',
  },
  parking_car: {
    id: 'parking_car',
    name: 'Bãi Đỗ Xe Ô Tô (Hầm B2)',
    floorId: '1',
    floorLevel: 'HẦM B2',
    category: 'Bãi Xe & Vận Chuyển',
    icon: '',
    time: '2 Phút',
    distance: '90m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Di chuyển tới Thang máy A và bấm xuống Hầm B2.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng theo hành lang tới khu vực đỗ xe ô tô Hầm B2.',
    coords: { x: 880, y: 850 },
    routeTarget: 'M 1715 560 L 880 850',
  },
  parking_bike: {
    id: 'parking_bike',
    name: 'Bãi Giữ Xe Máy (Hầm B1)',
    floorId: '2',
    floorLevel: 'HẦM B1',
    category: 'Bãi Xe & Vận Chuyển',
    icon: '',
    time: '2 Phút',
    distance: '85m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Di chuyển tới Thang máy A và bấm xuống Hầm B1.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng theo làn di chuyển vào Bãi đỗ xe máy Hầm B1.',
    coords: { x: 920, y: 500 },
    routeTarget: 'M 1715 560 L 920 500',
  },
  gift_shop: {
    id: 'gift_shop',
    name: 'Cửa Hàng Lưu Niệm (Gift Shop)',
    floorId: '8',
    floorLevel: 'TẦNG 6',
    category: 'Mua Sắm & Quà Tặng',
    icon: '',
    time: '4 Phút',
    distance: '120m',
    isDifferentFloor: true,
    step1Text: 'Chặng 1: Di chuyển tới Thang máy A và bấm lên Tầng 6.',
    step2Text: 'Chặng 2: Ra khỏi thang máy, đi qua cửa trung tâm và rẽ vào Cửa Hàng Lưu Niệm bên trái.',
    coords: { x: 200, y: 750 },
    routeTarget: 'M 1715 560 L 390 634 Q 370 635, 353 646 L 200 750',
  },
};

// Tuyến đường chuẩn chặng 1: Từ Lobby (Ground) -> Thang máy A (đi vòng tránh bồn cây và quầy lễ tân)
export const ROUTE_GROUND_TO_ELEVATOR = 'M 350 580 L 350 860 Q 350 880, 370 880 L 1330 880 Q 1350 880, 1362 864 L 1568 576 Q 1580 560, 1600 560 L 1715 560';

// Tạo vé chỉ đường dùng 1 lần (Ephemeral One-time Ticket có thời hạn 15 phút)
export const createEphemeralTicket = (destKey) => {
  const now = Date.now();
  const expiresAt = now + 15 * 60 * 1000; // Có hiệu lực trong 15 phút
  const payload = {
    d: destKey,
    e: expiresAt,
    n: Math.random().toString(36).substring(2, 8),
  };
  try {
    return btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  } catch {
    return `${destKey}_${expiresAt}`;
  }
};

// Lấy danh sách IP mạng khả dụng của máy chủ (Tailscale VPN & Wi-Fi LAN) để tránh lỗi localhost trên điện thoại
export const getDetectedNetworkHosts = () => {
  const tailscaleIp =
    typeof __DETECTED_TAILSCALE_IP__ !== 'undefined' && __DETECTED_TAILSCALE_IP__
      ? __DETECTED_TAILSCALE_IP__
      : '100.64.240.42';
  const lanIp =
    typeof __DETECTED_LAN_IP__ !== 'undefined' && __DETECTED_LAN_IP__
      ? __DETECTED_LAN_IP__
      : '192.168.1.149';
  return { tailscaleIp, lanIp };
};

// Cache URL vé QR theo destinationKey + host để mã QR ổn định, không bị render lại giật giật khi đếm ngược
const qrTicketCache = new Map();

// Hàm tạo URL chỉ đường di động siêu nhẹ (Standalone 15KB map.html) tối ưu cho quét QR
// Kèm theo tham số dự phòng &dest= để đảm bảo Alternative Flow luôn đọc được điểm đến
export const getMobileGuestMapUrl = (destKey, preferredHostIp = null, extra = null) => {
  const safeDestKey = destKey || 'infinity_pool';
  const { tailscaleIp, lanIp } = getDetectedNetworkHosts();

  // Mặc định ưu tiên Wi-Fi LAN (192.168.x.x) để điện thoại bắt Wi-Fi quét vào thẳng ngay lập tức
  let resolvedHostIp = lanIp || tailscaleIp;
  try {
    if (preferredHostIp) {
      resolvedHostIp = preferredHostIp;
    } else if (typeof localStorage !== 'undefined') {
      const savedIp = localStorage.getItem('aurora_qr_network_ip');
      if (savedIp) {
        resolvedHostIp = savedIp;
      } else if (typeof window !== 'undefined') {
        const h = window.location.hostname;
        if (h && h !== 'localhost' && h !== '127.0.0.1') {
          resolvedHostIp = h;
        }
      }
    }
  } catch {
    resolvedHostIp = lanIp || tailscaleIp;
  }

  // Đường chặng 1 theo vị trí robot (nếu có) cho trang QR vẽ trên layout mới
  const extraQuery = extra && extra.nm && extra.l1
    ? `&nm=${encodeURIComponent(extra.nm)}&l1=${encodeURIComponent(extra.l1)}${extra.el ? `&el=${encodeURIComponent(extra.el)}` : ''}${extra.l2 ? `&l2=${encodeURIComponent(extra.l2)}` : ''}`
    : '';
  const cacheKey = `${safeDestKey}__${resolvedHostIp}__${extraQuery}`;
  const now = Date.now();
  const cached = qrTicketCache.get(cacheKey);
  // Nếu đã tạo vé trong vòng 10 phút thì giữ nguyên mã QR để không bị giật/đổi hình
  if (cached && cached.expiresAt > now + 60 * 1000) {
    return cached.url;
  }

  const token = createEphemeralTicket(safeDestKey);
  const encodedDest = encodeURIComponent(safeDestKey);
  let url = '';
  try {
    const currentHost = typeof window !== 'undefined' ? window.location.hostname : 'localhost';
    const isPrivateOrLocalHost =
      !currentHost ||
      currentHost === 'localhost' ||
      currentHost === '127.0.0.1' ||
      /^\d+\.\d+\.\d+\.\d+$/.test(currentHost);

    if (isPrivateOrLocalHost) {
      // Sử dụng cổng HTTP 8000 (FastAPI Static Guest Map) khi quét qua Wi-Fi / Tailscale nội bộ:
      // 1. Tránh 100% lỗi cảnh báo chứng chỉ SSL tự ký (basicSsl) trên Safari / Chrome điện thoại
      // 2. Tránh 100% Service Worker cũ ở port 3000 chặn request và đẩy về Trang chủ (/)
      url = `http://${resolvedHostIp}:8000/map.html?t=${token}&dest=${encodedDest}${extraQuery}`;
    } else {
      // Nếu chạy qua domain công khai / Cloudflare Tunnel / Ngrok thì giữ nguyên origin
      url = `${window.location.origin}/map.html?t=${token}&dest=${encodedDest}${extraQuery}`;
    }
  } catch {
    url = `http://${resolvedHostIp}:8000/map.html?t=${token}&dest=${encodedDest}${extraQuery}`;
  }

  qrTicketCache.set(cacheKey, { url, expiresAt: now + 15 * 60 * 1000 });
  return url;
};

/**
 * Nhận diện nhanh điểm đến / POI từ câu nói người dùng ngay trên Client (0ms latency)
 * để màn hình robot LẬP TỨC chuyển sang chế độ bản đồ chỉ đường RT-05 mà không cần chờ LLM.
 */
export const detectDestinationPoi = (rawPrompt, activeRoomNumber = null) => {
  if (!rawPrompt || typeof rawPrompt !== 'string') return null;
  const p = rawPrompt.toLowerCase().trim();

  // Tuyệt đối không điều hướng bản đồ khi người dùng đang đặt dịch vụ phòng hoặc hỏi tiến độ
  const serviceOrderPhrases = ['đặt dịch vụ', 'dat dich vu', 'dịch vụ lên phòng', 'dich vu len phong', 'đặt thêm dịch vụ', 'dat them dich vu', 'muốn đặt dịch vụ', 'muon dat dich vu'];
  if (serviceOrderPhrases.some((k) => p.includes(k))) return null;

  // Tuyệt đối không điều hướng bản đồ khi người dùng đang hỏi về tiến độ / trạng thái đơn món & dịch vụ
  const orderStatusPhrases = [
    'tình trạng', 'tinh trang', 'tiến độ', 'tien do', 'làm món', 'lam mon',
    'món ăn', 'mon an', 'đồ ăn', 'do an', 'thức ăn', 'thuc an',
    'làm tới đâu', 'lam toi dau', 'đến đâu rồi', 'den dau roi', 'tới đâu rồi', 'toi dau roi',
    'xong chưa', 'xong chua', 'làm xong chưa', 'lam xong chua', 'nấu xong chưa', 'chế biến',
    'giao chưa', 'giao chua', 'kiểm tra đơn', 'kiem tra don', 'kiểm tra món', 'kiem tra mon',
    'tới phòng chưa', 'toi phong chua', 'đến phòng chưa', 'den phong chua', 'lên phòng chưa', 'len phong chua',
    'tới chưa', 'toi chua', 'đến chưa', 'den chua', 'mang tới chưa', 'mang toi chua', 'giao tới chưa', 'giao toi chua',
    'có chưa', 'co chua',
    'đơn hàng', 'don hang', 'order status', 'food status'
  ];
  if (orderStatusPhrases.some((k) => p.includes(k))) return null;

  // Bỏ qua các địa điểm ngoại vi khách sạn
  const externalPlaces = [
    'sân bay', 'airport', 'nội bài', 'tân sơn nhất', 'ga tàu', 'ga hà nội',
    'bến xe', 'bãi biển', 'ra biển', 'chợ', 'chợ đêm', 'bến thành',
    'phố cổ', 'hồ gươm', 'trung tâm thương mại', 'vincom', 'bệnh viện',
    'bảo tàng', 'ngoài khách sạn', 'địa điểm du lịch', 'tour', 'bắt taxi', 'bắt xe', 'grab'
  ];
  if (externalPlaces.some((k) => p.includes(k))) return null;

  // Ý định hỏi đường / điều hướng / tìm vị trí
  const navIntentKeywords = [
    'ở đâu', 'o dau', 'chỗ nào', 'cho nao', 'nơi nào', 'noi nao',
    'tầng mấy', 'tang may', 'ở tầng', 'o tang', 'tầng 1', 'tầng 2', 'tầng 3', 'tầng 4', 'tầng 5', 'tầng 6', 'lầu 1', 'lầu 2', 'tang 1', 'tang 2', 'floor 1', 'floor 2', 'floor 3', 'floor 4', 'floor 5', 'floor 6', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'hướng nào', 'huong nao',
    'đường đi', 'duong di', 'đường đến', 'duong den', 'đường ra', 'duong ra',
    'chỉ đường', 'chi duong', 'dẫn đường', 'dan duong', 'hướng dẫn đường',
    'lối đi', 'loi di', 'lối lên', 'loi len', 'lối xuống', 'loi xuong',
    'làm sao để đến', 'lam sao de den', 'cách đi', 'cach di', 'cách đến', 'cach den',
    'đi đến', 'di den', 'đi tới', 'di toi', 'đi ra', 'di ra', 'đi lên', 'di len', 'đi xuống', 'di xuong',
    'dẫn tôi', 'dan toi', 'dắt tôi', 'cho tôi đến', 'cho toi den',
    'tôi muốn đến', 'toi muon den', 'tôi muốn đi', 'toi muon di',
    'đưa tôi', 'dua toi', 'tìm đường', 'tim duong', 'vị trí', 'vi tri', 'chỉ tôi', 'chi toi',
    'where is', 'where are', "where's", 'which floor', 'how to get', 'how do i get',
    'way to', 'directions to', 'show me the way', 'take me to', 'lead me to', 'navigate to',
    'bản đồ', 'sơ đồ', 'map'
  ];

  const directLocPhrases = [
    'đi vệ sinh', 'di ve sinh', 'đi toilet', 'di toilet', 'đi tolet', 'đi toa lét', 'đi to lét', 'đi wc', 'di wc',
    'ra lễ tân', 'ra quầy', 'lên hồ bơi', 'ra hồ bơi', 'xuống bãi xe',
    'vào thang máy', 'lên phòng gym', 'đi massage', 'đi spa'
  ];

  // Cụm từ hỏi đường lên phòng nghỉ chung chung
  const generalRoomPhrases = [
    'phòng của tôi', 'phong cua toi', 'phòng tôi', 'phong toi',
    'đến phòng', 'den phong', 'lên phòng', 'len phong', 'về phòng', 've phong',
    'ra phòng', 'ra phong', 'tìm phòng', 'tim phong', 'hướng dẫn phòng',
    'hướng dẫn lên phòng', 'hướng dẫn về phòng', 'lối lên phòng', 'loi len phong',
    'đường lên phòng', 'duong len phong', 'đường về phòng', 'duong ve phong',
    'chỉ đường phòng', 'chi duong phong', 'chỉ đường đến phòng', 'chỉ đường về phòng',
    'cho tôi lên phòng', 'cho toi len phong', 'cho tôi về phòng', 'dẫn tôi lên phòng',
    'phòng ở đâu', 'phòng nghỉ', 'khu phòng', 'dãy phòng',
    'my room', 'to my room', 'to the room', 'guest room', 'hotel room'
  ];
  const isGeneralRoomQuery = generalRoomPhrases.some((k) => p.includes(k)) || (
    ['phòng', 'phong', 'room'].some((k) => p.includes(k)) && navIntentKeywords.some((k) => p.includes(k))
  );

  // Bỏ qua các câu hỏi tổng quan về dịch vụ / tiện ích của khách sạn (trừ phi đang hỏi đường lên phòng)
  const generalOverviewKeywords = [
    'dịch vụ về khách sạn', 'dịch vụ của khách sạn', 'dịch vụ khách sạn',
    'các dịch vụ', 'tiện ích khách sạn', 'các tiện ích', 'tiện ích của khách sạn',
    'cơ sở vật chất', 'khách sạn có gì', 'khách sạn có những gì', 'khách sạn có những dịch vụ gì',
    'khách sạn có những tiện ích gì', 'giới thiệu khách sạn', 'giới thiệu về khách sạn',
    'thông tin về khách sạn', 'thông tin khách sạn', 'hotel amenities', 'hotel facilities',
    'all services', 'ở đây có gì', 'có những dịch vụ gì', 'có những tiện ích gì'
  ];
  if (generalOverviewKeywords.some((k) => p.includes(k)) && !isGeneralRoomQuery) return null;

  const words = p.split(/\s+/);
  const isShortLocation = words.length <= 6 && [
    'toilet', 'tolet', 'toa lét', 'to lét', 'toilét', 'toalet', 'tô lét', 'toilette', 'vệ sinh', 'wc', 'restroom', 'washroom', 'hồ bơi', 'pool', 'gym', 'spa',
    'nhà hàng', 'buffet', 'lễ tân', 'reception', 'bãi xe', 'bar', 'quầy bar', 'sky bar', 'quán bar', 'quầy ba', 'sky ba', 'rooftop ba', 'quán ba', 'lên ba', 'đi ba', 'ba ở đâu', 'cà phê', 'cafe', 'phòng'
  ].some((k) => p.includes(k));

  const room4xxMatch = p.match(/\b(?:phòng|p\.?|phong)?\s*(?:số\s*)?(40[1-9]|410)\b/);
  const room3xxMatch = p.match(/\b(?:phòng|p\.?|phong)?\s*(?:số\s*)?(30[1-9]|310)\b/);

  // Phân biệt yêu cầu dịch vụ / buồng phòng / F&B (có kèm số phòng) với câu hỏi đường lên phòng
  const serviceOrderIndicators = [
    'đặt', 'dat', 'gọi', 'goi', 'order', 'mang', 'giao', 'lấy', 'lay',
    'đem', 'gửi', 'gui', 'chuyển', 'chuyen', 'thêm', 'them', 'mượn', 'muon',
    'dọn', 'don', 'sửa', 'sua', 'hỏng', 'hong', 'báo thức', 'cần', 'can',
    'làm phiền', 'phục vụ', 'phuc vu',
    // Danh từ vật phẩm, tiện ích phòng và F&B
    'nước', 'nuoc', 'chai nước', 'nước suối', 'nước khoáng', 'nước lọc',
    'khăn', 'khan', 'khăn tắm', 'khăn mặt', 'gối', 'goi', 'chăn', 'chan', 'mền', 'men',
    'nệm', 'nem', 'ga giường', 'dép', 'dep', 'bàn ủi', 'ban ui', 'bàn là', 'ban la',
    'máy sấy', 'may say', 'bàn chải', 'ban chai', 'kem đánh răng', 'dao cạo', 'dao cao',
    'dầu gội', 'dau goi', 'sữa tắm', 'sua tam', 'áo choàng', 'ao choang',
    'đồ ăn', 'do an', 'thức ăn', 'thuc an', 'món ăn', 'mon an', 'cơm', 'phở', 'pho', 'mì', 'mi',
    'pizza', 'bánh mì', 'cà phê', 'cafe', 'trà', 'tra', 'đá lạnh', 'da lanh',
    'ly', 'cốc', 'coc', 'chén', 'chen', 'bát', 'bat', 'dĩa', 'dia', 'đĩa', 'muỗng', 'muong', 'thìa', 'thia'
  ];

  const explicitNavPhrases = [
    'ở đâu', 'o dau', 'chỗ nào', 'cho nao', 'nơi nào', 'noi nao',
    'tầng mấy', 'tang may', 'ở tầng', 'o tang', 'vị trí', 'vi tri',
    'hướng nào', 'huong nao', 'lối nào', 'loi nao', 'đường nào', 'duong nao',
    'đi hướng nào', 'đi lối nào', 'đi đường nào',
    'chỉ đường', 'chi duong', 'dẫn đường', 'dan duong', 'hướng dẫn đường',
    'lối đi', 'loi di', 'lối lên', 'loi len', 'lối xuống', 'loi xuong',
    'đường đến', 'duong den', 'đường đi', 'duong di', 'đường lên', 'duong len', 'đường về', 'duong ve',
    'cách đi', 'cach di', 'cách đến', 'cach den', 'làm sao để đến', 'lam sao de den',
    'đi đến', 'di den', 'đi tới', 'di toi', 'đi lên', 'di len',
    'dẫn tôi', 'dan toi', 'đưa tôi', 'dua toi',
    'tìm phòng', 'tim phong', 'tìm đường', 'tim duong',
    'where is', 'where are', "where's", 'which way', 'which floor', 'how do i get', 'how to get', 'show me the way', 'directions to', 'lead me to', 'take me to', 'navigate'
  ];

  const hasItemOrderPattern = /(?:cho|gửi|mang|đem|giao)\s+(?:tôi|toi|em|anh|chị|chi|mình|minh)\s+(?:xin|mượn|muon|\d+|một|hai|ba|bốn|năm|vài|chai|ly|cốc|đĩa|bát|tô|phần|suất|khăn|gối|chăn|mền|bàn|máy|nước|đồ|cơm|phở)/i.test(p);
  const isServiceOrderContext = hasItemOrderPattern || serviceOrderIndicators.some((w) => p.includes(w));
  const hasExplicitNav = explicitNavPhrases.some((w) => p.includes(w));

  // Khi có yêu cầu dịch vụ hoặc mang đồ lên phòng mà không có cụm từ hỏi đường tường minh -> Tuyệt đối không coi là Navigation tới phòng
  if ((room4xxMatch || room3xxMatch || isGeneralRoomQuery) && isServiceOrderContext && !hasExplicitNav) {
    return null;
  }

  // Câu hỏi về thông tin chi tiết dịch vụ (chương trình, khuyến mãi, ưu đãi, giờ mở cửa, menu, giá, giới thiệu...) mà không hỏi đường tường minh -> Không bật bản đồ chỉ đường
  const detailInfoKeywords = [
    'chương trình', 'chuong trinh', 'sự kiện', 'su kien', 'hoạt động', 'hoat dong',
    'khuyến mãi', 'khuyen mai', 'ưu đãi', 'uu dai', 'giảm giá', 'giam gia',
    'giới thiệu', 'gioi thieu', 'thông tin', 'thong tin', 'chi tiết', 'chi tiet',
    'mở cửa', 'mo cua', 'đóng cửa', 'dong cua', 'giờ mở', 'gio mo', 'giờ đóng', 'gio dong', 'mấy giờ', 'may gio',
    'bán gì', 'ban gi', 'phục vụ gì', 'phuc vu gi', 'có bán', 'co ban', 'có phục vụ', 'co phuc vu',
    'miễn phí', 'mien phi', 'tốn phí', 'ton phi', 'mất phí', 'mat phi',
    'menu', 'bảng giá', 'bang gia', 'giá cả', 'gia ca', 'bao nhiêu tiền', 'bao nhieu tien',
    'có gì', 'co gi', 'gì không', 'gi khong', 'đặc biệt', 'dac biet', 'nổi bật', 'noi bat',
    'promotion', 'promo', 'event', 'events', 'offer', 'offers', 'discount', 'program', 'programs',
    'introduce', 'tell me about', 'info', 'information', 'detail', 'details',
    'service', 'services', 'price', 'pricing', 'opening hours', 'hours', 'free'
  ];
  const hasExplicitMapWord = /\b(?:bản đồ|ban do|sơ đồ|so do|map)\b/i.test(p);
  if (detailInfoKeywords.some((k) => p.includes(k)) && !hasExplicitNav && !hasExplicitMapWord) {
    return null;
  }

  const roomNavMatch = Boolean((room4xxMatch || room3xxMatch || isGeneralRoomQuery) && (!isServiceOrderContext || hasExplicitNav));

  const hasNavIntent = roomNavMatch ||
    navIntentKeywords.some((k) => p.includes(k)) ||
    directLocPhrases.some((k) => p.includes(k)) ||
    isShortLocation;

  if (!hasNavIntent) return null;

  // 1. Nhận diện phòng 4xx (401 -> 409) khi có ý định hỏi đường
  if (roomNavMatch && room4xxMatch) return `room_${room4xxMatch[1]}`;

  // 2. Nhận diện phòng 3xx (301 -> 309) khi có ý định hỏi đường
  if (roomNavMatch && room3xxMatch) return `room_${room3xxMatch[1]}`;

  // 3. Nhà vệ sinh (Chỉ kích hoạt khi hỏi nhà vệ sinh / đi vệ sinh, loại trừ đồ vệ sinh cá nhân, băng vệ sinh, dọn dẹp)
  const isToiletQuery = ['nhà vệ sinh', 'nha ve sinh', 'phòng vệ sinh', 'phong ve sinh', 'đi vệ sinh', 'di ve sinh', 'toilet', 'tolet', 'toa lét', 'to lét', 'toilét', 'toalet', 'tô lét', 'toilette', 'wc', 'restroom', 'rest room', 'washroom', 'đi toilet', 'đi tolet', 'đi toa lét', 'chỗ rửa tay', 'nơi rửa tay', 'chỗ đi vệ sinh', 'nơi đi vệ sinh'].some((k) => p.includes(k)) ||
    ((p.includes('vệ sinh') || p.includes('ve sinh')) && ['đi', 'di', 'lối', 'loi', 'hướng', 'huong', 'tầng', 'tang', 'lầu', 'lau', 'ở đâu', 'o dau', 'chỗ', 'cho', 'nơi', 'noi'].some((w) => p.includes(w)) && !['băng', 'bang', 'đồ', 'do', 'dọn', 'don', 'mua', 'bán', 'ban', 'cá nhân', 'ca nhan', 'tạp hóa', 'siêu thị', 'tampon', 'giấy'].some((neg) => p.includes(neg)));

  if (isToiletQuery) {
    if (['tầng 2', 'tang 2', 'lầu 2', 'lau 2', 'f2', 'floor 2', 'nhà hàng', 'bếp', 'kho'].some((k) => p.includes(k))) return 'restroom_f2';
    return 'restroom_ground';
  }

  // 4. Nhà hàng & F&B
  if (['nhà bếp', 'nha bep', 'khu bếp', 'bếp chính', 'kitchen'].some((k) => p.includes(k))) return 'kitchen';
  if (['sơ chế', 'so che', 'chuẩn bị món', 'preparation'].some((k) => p.includes(k))) return 'preparation_area';
  if (['kho hàng', 'kho hang', 'kho nguyên liệu', 'kho thực phẩm', 'warehouse'].some((k) => p.includes(k))) return 'warehouse';
  if (['nhà hàng', 'nha hang', 'buffet', 'ăn sáng', 'quầy nhận món', 'pickup', 'restaurant'].some((k) => p.includes(k))) return 'restaurant';

  // 5. Tầng 5 & 6 tiện ích
  if (['phòng thay đồ', 'phong thay do', 'thay đồ', 'thay do', 'locker', 'tủ đồ', 'tu do', 'tủ khoá', 'phòng tắm chung', 'tắm tráng', 'shower'].some((k) => p.includes(k))) return 'locker_room';
  if (['hồ bơi', 'ho boi', 'bể bơi', 'pool', 'bơi'].some((k) => p.includes(k))) return 'infinity_pool';
  if (['rooftop', 'cafe', 'cà phê', 'coffee'].some((k) => p.includes(k))) return 'rooftop_coffee';
  if (['quầy bar', 'quay bar', 'sky bar', 'sky lounge', 'uống rượu', 'bar', 'quầy ba', 'quay ba', 'quán ba', 'quan ba', 'sky ba', 'rooftop ba', 'ba ở đâu', 'ba o dau', 'lên ba', 'len ba', 'đi ba', 'di ba', 'uống ở ba'].some((k) => p.includes(k))) return 'bar';
  // Nhận giọng tiếng Việt hay ghi "ka ra ô kê", "ca-ra-ô-kê"... => bỏ dấu + khoảng trắng rồi so
  const compact = p.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]/g, '');
  if (['karaoke', 'hát karaoke', 'phòng hát', 'ka ra ô kê', 'ca-ra-ô-kê', 'ca ra ô kê', 'ka-ra-ô-kê'].some((k) => p.includes(k)) || /[kc]araok/.test(compact)) return 'karaoke';
  if (['gym', 'thể hình', 'the hinh', 'fitness', 'tập gym'].some((k) => p.includes(k))) return 'gym';
  if (['spa', 'massage', 'xông hơi', 'mát xa'].some((k) => p.includes(k))) return 'spa';
  if (['lưu niệm', 'gift shop', 'cửa hàng quà'].some((k) => p.includes(k))) return 'gift_shop';

  // 6. Tầng trệt & bãi xe
  if (['lễ tân', 'tiếp tân', 'quầy lễ tân', 'bàn lễ tân', 'front desk', 'check-in', 'check in', 'reception'].some((k) => p.includes(k))) return 'front_desk';
  if (['xe máy', 'gửi xe máy', 'bãi xe máy', 'xe đạp', 'hầm b1'].some((k) => p.includes(k))) return 'parking_bike';
  if (['đỗ ô tô', 'bãi ô tô', 'bãi xe ô tô', 'hầm b2', 'xe hơi', 'bãi xe', 'đỗ xe', 'gửi xe', 'parking'].some((k) => p.includes(k))) return 'parking_car';

  // 7. Nếu người dùng hỏi đường về phòng chung chung (không có số phòng cụ thể)
  if (isGeneralRoomQuery) {
    const explicitNavWords = [
      'chỉ đường', 'chi duong', 'đường lên', 'duong len', 'đường về', 'duong ve',
      'dẫn tôi', 'dan toi', 'lối lên', 'loi len', 'hướng dẫn lên', 'về phòng', 'lên phòng'
    ];
    if (explicitNavWords.some((w) => p.includes(w))) {
      if (activeRoomNumber && /^(?:40[1-9]|410|30[1-9]|310)$/.test(String(activeRoomNumber).trim())) {
        return `room_${String(activeRoomNumber).trim()}`;
      }
    }
    return null; // Không hardcode bất kỳ phòng nào, để robot hỏi lại số phòng
  }

  // Nếu người dùng hỏi đường/bản đồ chung chung ("cho tôi xem bản đồ", "chỉ đường cho tôi", "bản đồ khách sạn")
  if (['bản đồ', 'sơ đồ', 'map', 'chỉ đường', 'directions'].some((k) => p.includes(k))) return 'infinity_pool';

  return null;
};

// Bộ chọn nhanh điểm đến — theo bảng tra cứu RAG (hotel_facilities_floor_layout_rag.md, mục 10)
export const HOTEL_KEY_FACILITIES = [
  { key: 'front_desk', name: 'Sảnh Chính & Quầy Lễ Tân', nameEn: 'Front Desk & Main Lobby', floor: 'TẦNG TRỆT', floorEn: 'GROUND' },
  { key: 'room_301', name: 'Phòng Nghỉ Tiêu Chuẩn (301 - 310)', nameEn: 'Standard Guest Rooms (301 - 310)', floor: 'TẦNG 3', floorEn: 'FLOOR 3' },
  { key: 'room_401', name: 'Phòng Nghỉ Cao Cấp (401 - 410)', nameEn: 'Deluxe Guest Rooms (401 - 410)', floor: 'TẦNG 4', floorEn: 'FLOOR 4' },
  { key: 'infinity_pool', name: 'Hồ Bơi Vô Cực', nameEn: 'Infinity Swimming Pool', floor: 'TẦNG 5', floorEn: 'FLOOR 5' },
  { key: 'locker_room', name: 'Phòng Thay Đồ & Tắm', nameEn: 'Locker Room & Showers', floor: 'TẦNG 5', floorEn: 'FLOOR 5' },
  { key: 'spa', name: 'Thảo Mộc Spa & Massage', nameEn: 'Thao Moc Herbal Spa & Massage', floor: 'TẦNG 5', floorEn: 'FLOOR 5' },
  { key: 'gym', name: 'Trung Tâm Fitness & Gym', nameEn: 'Fitness & Gym Center', floor: 'TẦNG 5', floorEn: 'FLOOR 5' },
  { key: 'rooftop_coffee', name: 'Rooftop Coffee (City View)', nameEn: 'Rooftop Coffee with City View', floor: 'TẦNG 6', floorEn: 'FLOOR 6' },
  { key: 'bar', name: 'Sky Lounge Bar', nameEn: 'Sky Lounge Bar', floor: 'TẦNG 6', floorEn: 'FLOOR 6' },
  { key: 'gift_shop', name: 'Aurora Gift Shop', nameEn: 'Aurora Gift Shop', floor: 'TẦNG 6', floorEn: 'FLOOR 6' },
  { key: 'karaoke', name: 'Phòng VIP Karaoke', nameEn: 'VIP Karaoke Rooms', floor: 'TẦNG 6', floorEn: 'FLOOR 6' },
  { key: 'restaurant', name: 'Bếp Trung Tâm & Room Service 24/7', nameEn: 'Central Kitchen & 24/7 In-Room Dining', floor: 'TẦNG 2', floorEn: 'FLOOR 2' },
  { key: 'parking_bike', name: 'Bãi Xe Máy & Xe Đạp', nameEn: 'Motorbike & Bike Parking', floor: 'HẦM B1', floorEn: 'BASEMENT B1' },
  { key: 'parking_car', name: 'Bãi Đỗ Ô Tô & Sạc EV', nameEn: 'Car Parking & EV Charging', floor: 'HẦM B2', floorEn: 'BASEMENT B2' },
];

const DESTINATION_LOCALIZATION = {
  infinity_pool: {
    vi: {
      name: 'Hồ Bơi Vô Cực',
      floorLevel: 'TẦNG 5',
      time: '3 Phút',
      step1Text: 'Chặng 1: Đi từ sảnh chính đến Thang máy A và bấm lên Tầng 5.',
      step2Text: 'Chặng 2: Ra khỏi thang máy, rẽ trái đi hết hành lang qua cửa kính là đến Hồ bơi vô cực.',
    },
    en: {
      name: 'Infinity Pool',
      floorLevel: 'FLOOR 5',
      time: '3 min',
      step1Text: 'Step 1: Walk from the main lobby to Elevator A and press Floor 5.',
      step2Text: 'Step 2: Exit the elevator, turn left and walk down the corridor through the glass door to the Infinity Pool.',
    },
  },
  gym: {
    vi: {
      name: 'Phòng Tập Thể Hình',
      floorLevel: 'TẦNG 5',
      time: '3 Phút',
      step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 5.',
      step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng xuống cuối hành lang để vào Phòng tập thể hình.',
    },
    en: {
      name: 'Fitness & Gym Center',
      floorLevel: 'FLOOR 5',
      time: '3 min',
      step1Text: 'Step 1: Go to Elevator A and press Floor 5.',
      step2Text: 'Step 2: Exit the elevator and walk straight ahead to enter the Fitness & Gym Center.',
    },
  },
  locker_room: {
    vi: {
      name: 'Phòng Thay Đồ & Tắm',
      floorLevel: 'TẦNG 5',
      time: '3 Phút',
      step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 5.',
      step2Text: 'Chặng 2: Ra khỏi thang máy, phòng thay đồ & tắm nằm cạnh khu hồ bơi, phía cánh trái tầng 5.',
    },
    en: {
      name: 'Locker Room & Showers',
      floorLevel: 'FLOOR 5',
      time: '3 min',
      step1Text: 'Step 1: Go to Elevator A and press Floor 5.',
      step2Text: 'Step 2: Exit the elevator; the Locker Room & Showers are next to the pool terrace on the left wing of Floor 5.',
    },
  },
  spa: {
    vi: {
      name: 'Thảo Mộc Spa & Massage',
      floorLevel: 'TẦNG 5',
      time: '3 Phút',
      step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 5.',
      step2Text: 'Chặng 2: Ra khỏi thang máy, rẽ trái 15m vào cửa phòng Spa.',
    },
    en: {
      name: 'Thao Moc Herbal Spa & Massage',
      floorLevel: 'FLOOR 5',
      time: '3 min',
      step1Text: 'Step 1: Go to Elevator A and press Floor 5.',
      step2Text: 'Step 2: Exit the elevator and turn left 15m to the Spa entrance.',
    },
  },
  restaurant: {
    vi: {
      name: 'Bếp Trung Tâm & Gọi Món 24/7 (Quầy Nhận Món)',
      floorLevel: 'TẦNG 2',
      time: '2 Phút',
      step1Text: 'Chặng 1: Đi từ sảnh tiếp tân ra Thang máy A và bấm lên Tầng 2.',
      step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng theo hành lang vào Quầy Nhận Món. Khách sạn không có nhà hàng tại chỗ, phục vụ ăn uống tận phòng 24/7.',
    },
    en: {
      name: 'Central Kitchen & 24/7 Dining (Pickup Counter)',
      floorLevel: 'FLOOR 2',
      time: '2 min',
      step1Text: 'Step 1: Walk from reception to Elevator A and press Floor 2.',
      step2Text: 'Step 2: Exit the elevator and walk straight down the corridor to the Pickup Counter. The hotel has no dine-in restaurant; meals are served 24/7 in your room.',
    },
  },
  kitchen: {
    vi: {
      name: 'Khu Bếp Chính',
      floorLevel: 'TẦNG 2',
      time: '2 Phút',
      step1Text: 'Chặng 1: Đi từ sảnh tiếp tân ra Thang máy A và bấm lên Tầng 2.',
      step2Text: 'Chặng 2: Ra khỏi thang máy, đi dọc hành lang bên phải rẽ vào cửa Khu Bếp Chính.',
    },
    en: {
      name: 'Main Kitchen',
      floorLevel: 'FLOOR 2',
      time: '2 min',
      step1Text: 'Step 1: Walk from reception to Elevator A and press Floor 2.',
      step2Text: 'Step 2: Exit the elevator and follow the right corridor into the Main Kitchen.',
    },
  },
  preparation_area: {
    vi: {
      name: 'Khu Sơ Chế Thực Phẩm',
      floorLevel: 'TẦNG 2',
      time: '2.5 Phút',
      step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 2.',
      step2Text: 'Chặng 2: Đi qua sảnh nhận món sang phòng sơ chế thực phẩm góc bên trái.',
    },
    en: {
      name: 'Food Preparation Area',
      floorLevel: 'FLOOR 2',
      time: '2.5 min',
      step1Text: 'Step 1: Go to Elevator A and press Floor 2.',
      step2Text: 'Step 2: Walk past the pickup counter to the preparation room on the far left.',
    },
  },
  warehouse: {
    vi: {
      name: 'Kho Nguyên Liệu & Thực Phẩm',
      floorLevel: 'TẦNG 2',
      time: '2 Phút',
      step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 2.',
      step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng theo hành lang vào Kho thực phẩm bên tay phải.',
    },
    en: {
      name: 'Food & Supply Warehouse',
      floorLevel: 'FLOOR 2',
      time: '2 min',
      step1Text: 'Step 1: Go to Elevator A and press Floor 2.',
      step2Text: 'Step 2: Exit the elevator and walk straight down the corridor to the warehouse on the right.',
    },
  },
  restroom_f2: {
    vi: {
      name: 'Nhà Vệ Sinh Tầng 2',
      floorLevel: 'TẦNG 2',
      time: '2 Phút',
      step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 2.',
      step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng xuống cuối hành lang để vào Nhà Vệ Sinh Nam/Nữ.',
    },
    en: {
      name: 'Floor 2 Restroom',
      floorLevel: 'FLOOR 2',
      time: '2 min',
      step1Text: 'Step 1: Go to Elevator A and press Floor 2.',
      step2Text: 'Step 2: Exit the elevator and walk to the end of the corridor to the Restrooms.',
    },
  },
  rooftop_coffee: {
    vi: {
      name: 'Cà Phê Sân Thượng',
      floorLevel: 'TẦNG 6',
      time: '4 Phút',
      step1Text: 'Chặng 1: Di chuyển tới Thang máy A và bấm lên Tầng 6 (Cao nhất).',
      step2Text: 'Chặng 2: Ra khỏi thang máy, rẽ trái là tới Rooftop Coffee với view toàn cảnh thành phố.',
    },
    en: {
      name: 'Rooftop Coffee with City View',
      floorLevel: 'FLOOR 6',
      time: '4 min',
      step1Text: 'Step 1: Go to Elevator A and press Floor 6 (Top Floor).',
      step2Text: 'Step 2: Exit the elevator and turn left to Rooftop Coffee with City View.',
    },
  },
  bar: {
    vi: {
      name: 'Quầy Bar Sân Thượng',
      floorLevel: 'TẦNG 6',
      time: '4 Phút',
      step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 6.',
      step2Text: 'Chặng 2: Ra khỏi thang máy, rẽ trái đi khoảng 10m là tới Sky Lounge Bar.',
    },
    en: {
      name: 'Sky Lounge Bar',
      floorLevel: 'FLOOR 6',
      time: '4 min',
      step1Text: 'Step 1: Go to Elevator A and press Floor 6.',
      step2Text: 'Step 2: Exit the elevator and turn left, walk about 10m to the Sky Lounge Bar.',
    },
  },
  karaoke: {
    vi: {
      name: 'Phòng VIP Karaoke',
      floorLevel: 'TẦNG 6',
      time: '4 Phút',
      step1Text: 'Chặng 1: Đi tới Thang máy A và bấm lên Tầng 6.',
      step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng sang cánh phải tầng 6 là Phòng VIP Karaoke.',
    },
    en: {
      name: 'VIP Karaoke Rooms',
      floorLevel: 'FLOOR 6',
      time: '4 min',
      step1Text: 'Step 1: Go to Elevator A and press Floor 6.',
      step2Text: 'Step 2: Exit the elevator and walk straight to the right wing of Floor 6 for the VIP Karaoke Rooms.',
    },
  },
  front_desk: {
    vi: {
      name: 'Quầy Lễ Tân',
      floorLevel: 'TẦNG TRỆT',
      time: '1 Phút',
      step1Text: 'Đi thẳng qua cửa kính sảnh chính, quầy lễ tân nằm ngay bên tay phải quý khách.',
      step2Text: '',
    },
    en: {
      name: 'Front Desk',
      floorLevel: 'GROUND',
      time: '1 min',
      step1Text: 'Walk straight through the main lobby glass doors; the Front Desk is immediately on your right.',
      step2Text: '',
    },
  },
  restroom_ground: {
    vi: {
      name: 'Nhà Vệ Sinh Sảnh Chính',
      floorLevel: 'TẦNG TRỆT',
      time: '1 Phút',
      step1Text: 'Từ sảnh chính, đi về phía tay phải sau quầy lễ tân để vào Nhà Vệ Sinh.',
      step2Text: '',
    },
    en: {
      name: 'Lobby Restroom',
      floorLevel: 'GROUND',
      time: '1 min',
      step1Text: 'From the main lobby, walk to the right past the Front Desk to reach the Restroom.',
      step2Text: '',
    },
  },
  parking_car: {
    vi: {
      name: 'Bãi Đỗ Xe Ô Tô (Hầm B2)',
      floorLevel: 'HẦM B2',
      time: '2 Phút',
      step1Text: 'Chặng 1: Di chuyển tới Thang máy A và bấm xuống Hầm B2.',
      step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng theo hành lang tới khu vực đỗ xe ô tô Hầm B2.',
    },
    en: {
      name: 'Car Parking (Basement B2)',
      floorLevel: 'BASEMENT B2',
      time: '2 min',
      step1Text: 'Step 1: Go to Elevator A and press Basement B2.',
      step2Text: 'Step 2: Exit the elevator and walk straight down the corridor to the B2 Car Parking area.',
    },
  },
  parking_bike: {
    vi: {
      name: 'Bãi Giữ Xe Máy (Hầm B1)',
      floorLevel: 'HẦM B1',
      time: '2 Phút',
      step1Text: 'Chặng 1: Di chuyển tới Thang máy A và bấm xuống Hầm B1.',
      step2Text: 'Chặng 2: Ra khỏi thang máy, đi thẳng theo làn di chuyển vào Bãi đỗ xe máy Hầm B1.',
    },
    en: {
      name: 'Motorbike Parking (Basement B1)',
      floorLevel: 'BASEMENT B1',
      time: '2 min',
      step1Text: 'Step 1: Go to Elevator A and press Basement B1.',
      step2Text: 'Step 2: Exit the elevator and follow the lane straight into the B1 Motorbike Parking area.',
    },
  },
  gift_shop: {
    vi: {
      name: 'Cửa Hàng Lưu Niệm',
      floorLevel: 'TẦNG 6',
      time: '4 Phút',
      step1Text: 'Chặng 1: Di chuyển tới Thang máy A và bấm lên Tầng 6.',
      step2Text: 'Chặng 2: Ra khỏi thang máy, đi qua cửa trung tâm và rẽ vào Cửa Hàng Lưu Niệm bên trái.',
    },
    en: {
      name: 'Aurora Gift Shop',
      floorLevel: 'FLOOR 6',
      time: '4 min',
      step1Text: 'Step 1: Go to Elevator A and press Floor 6.',
      step2Text: 'Step 2: Exit the elevator, pass through the center door, and turn left into the Gift Shop.',
    },
  },
};

export const getLocalizedDestination = (destKey, isEn = false) => {
  const base = HOTEL_DESTINATIONS[destKey] || HOTEL_DESTINATIONS.infinity_pool;
  if (!base) {
    return isEn
      ? {
          id: 'default',
          name: 'Hotel Destination',
          floorLevel: 'GROUND',
          time: '2 min',
          distance: '50m',
          step1Text: 'Follow the main corridor signs.',
          step2Text: 'Arrive at destination.',
          isDifferentFloor: false,
        }
      : {
          id: 'default',
          name: 'Điểm Đến Khách Sạn',
          floorLevel: 'TẦNG TRỆT',
          time: '2 Phút',
          distance: '50m',
          step1Text: 'Đi theo chỉ dẫn hành lang.',
          step2Text: 'Đến nơi.',
          isDifferentFloor: false,
        };
  }

  const mapped = DESTINATION_LOCALIZATION[base.id];
  if (mapped) {
    const loc = isEn ? mapped.en : mapped.vi;
    return { ...base, ...loc };
  }

  if (base.id && base.id.startsWith('room_')) {
    if (!isEn) return base;
    const rNum = base.id.replace('room_', '');
    const fl = rNum.startsWith('4') ? '4' : '3';
    return {
      ...base,
      name: `Guest Room ${rNum}`,
      floorLevel: `FLOOR ${fl}`,
      time: String(base.time || '').replace(/Phút/i, 'min'),
      step1Text: `Step 1: Walk to Elevator A in the lobby and press Floor ${fl}.`,
      step2Text: `Step 2: Exit the elevator and follow the corridor signs to Room ${rNum}.`,
    };
  }

  return base;
};

export const FloorMap = ({
  destinationKey = 'infinity_pool',
  language = 'Tiếng Việt',
  onSelectDestination,
  className = '',
  onClose,
  defaultZoom = 1.0,
  showInlineQr = false,
  showQrModalExternal = false,
  qrCountdown = null,
  onCloseQrModal = null,
  onOpenQrModal = null,
  currentStepExternal = null,
  onStepChange = null,
  onQrExtraChange = null, // báo đường chặng 1 (theo vị trí robot) cho nơi khác tạo mã QR
}) => {
  const isEn = language === 'English' || language === 'EN';
  // Điểm đến được chọn (hỗ trợ chuyển đổi nhanh trực tiếp giữa các cơ sở vật chất)
  const [selectedDestKey, setSelectedDestKey] = useState(destinationKey);
  const [isDestSelectorOpen, setIsDestSelectorOpen] = useState(false);

  useEffect(() => {
    setSelectedDestKey(destinationKey);
  }, [destinationKey]);

  const [customMapConfig, setCustomMapConfig] = useState(null);

  useEffect(() => {
    let active = true;
    fetchGuestMapConfig()
      .then((cfg) => {
        if (active) setCustomMapConfig(cfg);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const dynamicMap = useMemo(
    () => buildDynamicMapData(customMapConfig, HOTEL_FLOORS, HOTEL_DESTINATIONS),
    [customMapConfig]
  );

  // Lấy dữ liệu điểm đến hiện tại theo ngôn ngữ giao tiếp
  const currentDest = useMemo(() => {
    if (dynamicMap.isCustom) {
      return (
        dynamicMap.destinations[selectedDestKey] ||
        Object.values(dynamicMap.destinations)[0] ||
        getLocalizedDestination(selectedDestKey, isEn)
      );
    }
    return getLocalizedDestination(selectedDestKey, isEn);
  }, [dynamicMap, selectedDestKey, isEn]);

  // Hỗ trợ chuyển đổi nhanh giữa Wi-Fi LAN và Tailscale VPN trên màn hình Robot
  const networkHosts = useMemo(() => getDetectedNetworkHosts(), []);

  const [preferredHostIp, setPreferredHostIp] = useState(() => {
    try {
      if (typeof localStorage !== 'undefined') {
        const saved = localStorage.getItem('aurora_qr_network_ip');
        if (saved) return saved;
      }
      if (typeof window !== 'undefined') {
        const h = window.location.hostname;
        if (h && h !== 'localhost' && h !== '127.0.0.1') return h;
      }
    } catch {
      // ignore storage error
    }
    return networkHosts.lanIp || networkHosts.tailscaleIp;
  });

  const handleSelectNetworkIp = (ip) => {
    setPreferredHostIp(ip);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('aurora_qr_network_ip', ip);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('aurora-qr-ip-changed', { detail: ip }));
      }
    } catch {
      // ignore storage error
    }
  };

  useEffect(() => {
    const onIpChanged = (e) => {
      if (e?.detail) setPreferredHostIp(e.detail);
    };
    window.addEventListener('aurora-qr-ip-changed', onIpChanged);
    return () => window.removeEventListener('aurora-qr-ip-changed', onIpChanged);
  }, []);

  // Giữ URL mã QR cố định trong suốt vòng đời của điểm đến này để mã QR không bị giật ma trận

  // Trạng thái Chặng:
  // 1: Chặng 1 (Tầng Trệt ra Thang Máy)
  // 2: Chặng 2 (Từ Thang Máy ra Điểm Đích trên tầng mục tiêu)
  const [activeStep, setActiveStep] = useState(currentDest.isDifferentFloor ? (currentStepExternal || 1) : 2);
  const [autoPlay, setAutoPlay] = useState(true);
  const [isHovering, setIsHovering] = useState(false);

  // Thông báo thay đổi chặng lên component cha (Mobile / Kiosk)
  useEffect(() => {
    if (onStepChange) {
      onStepChange(activeStep);
    }
  }, [activeStep, onStepChange]);

  // Tính toán lộ trình động thông minh với wall-clearance & graph-search
  const activeRoute = useMemo(() => {
    if (dynamicMap.isCustom) {
      if (activeStep === 1) {
        return { pathString: dynamicMap.groundToElevatorPath || '', isValid: true };
      }
      return { pathString: currentDest.routeTarget || '', isValid: true };
    }
    if (activeStep === 1) {
      return { pathString: ROUTE_GROUND_TO_ELEVATOR, isValid: true };
    }
    if (currentDest.routeTarget) {
      return { pathString: currentDest.routeTarget, isValid: true };
    }
    const r = calculateFloorRoute(
      currentDest.isDifferentFloor ? 'ELEVATOR' : 'STANDBY',
      currentDest.coords,
      currentDest.floorId
    );
    return { pathString: r.pathString || currentDest.routeTarget, isValid: r.isValid };
  }, [activeStep, currentDest, dynamicMap]);

  // Zoom & Pan state để phóng to loại bỏ viền trắng thừa của Canva
  const [zoomLevel, setZoomLevel] = useState(defaultZoom);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  // Chế độ hiển thị: 'map' (Bản đồ) hoặc 'qr' (Mã QR) - phân tách rõ ràng "1 là QR 2 là map"
  const [activeMode, setActiveMode] = useState(showQrModalExternal ? 'qr' : 'map');

  useEffect(() => {
    setActiveMode(showQrModalExternal ? 'qr' : 'map');
  }, [showQrModalExternal]);

  // Tầng đang hiển thị ảnh trên màn hình
  // Nếu chặng 1 -> Tầng 3 (Ground). Nếu chặng 2 -> Tầng mục tiêu của điểm đến.
  const activeFloorId = useMemo(() => {
    if (!currentDest.isDifferentFloor) return currentDest.floorId;
    if (activeStep === 1) return dynamicMap.groundFloor?.id || '3';
    return currentDest.floorId;
  }, [activeStep, currentDest, dynamicMap]);

  const activeFloor =
    dynamicMap.floors.find((f) => f.id === activeFloorId) ||
    dynamicMap.groundFloor ||
    dynamicMap.floors[0];

  // Chặng 1 trên map thật Nav2 đang nạp: vị trí robot từ ROS 2 (/tf + /odom) -> waypoint "Thang máy".
  // Thiếu map / waypoint / vị trí => physicalLeg1 = null => giữ nguyên map khách sạn như cũ.
  const { guide: guideMap, loading: isGuideMapLoading } = useGuideMapWithStatus(true);
  const livePose = useRobotMapPose(Boolean(guideMap));
  // Không có robot / mất tín hiệu ROS => dùng icon "Vị trí robot (mặc định)" Admin đặt ở sảnh
  const homePose = useMemo(() => findLayoutRobotHome(guideMap?.navLayout), [guideMap]);
  // Vị trí ROS nằm ngoài map (vd robot đang chạy map khác / pose cũ) => dùng vị trí mặc định
  const livePoseOnMap = useMemo(() => {
    if (!livePose || !guideMap) return null;
    const c = worldToCell(livePose, guideMap.map);
    return c.x >= 0 && c.y >= 0 && c.x <= guideMap.map.width && c.y <= guideMap.map.height ? livePose : null;
  }, [livePose, guideMap]);
  // Chặng 1: robot -> thang máy gần nhất (tính sẵn, dùng chung cho chặng 2 và link QR).
  // Không tìm được đường từ vị trí ROS thì thử từ vị trí mặc định ở sảnh.
  const leg1Pick = useMemo(() => {
    if (!guideMap) return null;
    const targets = guideMap.elevators || [guideMap.elevator];
    for (const pose of [livePoseOnMap, homePose]) {
      if (!pose) continue;
      if (!currentDest.isDifferentFloor) return { pose, choice: null };
      const choice = routeToNearest(guideMap.grid, guideMap.map, pose, targets);
      if (choice) return { pose, choice };
    }
    return null;
  }, [currentDest.isDifferentFloor, guideMap, livePoseOnMap, homePose]);
  const robotPose = leg1Pick?.pose || livePoseOnMap || homePose || null;
  const leg1Choice = leg1Pick?.choice || null;
  const leg1ElevatorName = leg1Choice?.target?.name || null;
  const physicalLeg1 = useMemo(() => {
    if (activeStep !== 1 || !leg1Choice) return null;
    const best = leg1Choice;
    const { map } = guideMap;
    return {
      map,
      image: guideMap.image,
      navLayout: guideMap.navLayout,
      elevator: best.target,
      start: best.r.start,
      goal: best.r.goal,
      yaw: robotPose.yaw,
      robot: true,
      poseIsDefault: Boolean(robotPose.isDefault),
      goalName: best.target.name,
      pathString: best.r.pathString,
      lengthM: best.r.lengthM,
    };
  }, [activeStep, leg1Choice, guideMap, robotPose]);

  // Điểm đến ngay Tầng Trệt (lễ tân, WC sảnh...): robot -> điểm đến trên map Nav2, nếu layout có đặt điểm đó
  const groundLeg = useMemo(() => {
    if (currentDest.isDifferentFloor || currentDest.floorId !== '3' || !guideMap || !robotPose) return null;
    const destObj = findLayoutDestination(guideMap.navLayout, currentDest.id);
    if (!destObj) return null;
    const r = routeOnGrid(guideMap.grid, guideMap.map, robotPose, destObj);
    if (!r) return null;
    return {
      ...r, map: guideMap.map, image: guideMap.image, navLayout: guideMap.navLayout,
      yaw: robotPose.yaw, robot: true, poseIsDefault: Boolean(robotPose.isDefault), goalName: destObj.label || currentDest.name,
    };
  }, [currentDest, guideMap, robotPose]);

  // Chặng 2: thang máy -> điểm đến, trên layout Admin vẽ cho tầng đích (nếu có đủ thang máy + điểm đến)
  const { layout: destFloorLayout, loading: isDestFloorLoading } = useHotelFloorLayout(currentDest.isDifferentFloor ? currentDest.floorId : null);
  const floorRoute = useMemo(() => {
    if (!currentDest.isDifferentFloor || !destFloorLayout) return null;
    const all = findLayoutElevators(destFloorLayout);
    const destObj = findLayoutDestination(destFloorLayout, currentDest.id);
    if (!all.length || !destObj) return null;
    const map = floorMapFromLayout(destFloorLayout, floorLayoutKey(currentDest.floorId));
    // Ra từ đúng thang khách đi lên ở chặng 1 (cùng tên); tầng đích không có thang đó => thang gần điểm đến nhất
    const same = all.filter((e) => e.name === leg1ElevatorName);
    const elevators = same.length ? same : all;
    const best = routeFromNearest(rasterizeLayout(destFloorLayout, map), map, elevators, destObj);
    if (!best) return null;
    return { ...best.r, map, navLayout: destFloorLayout, robot: false, goalName: destObj.label || currentDest.name, startName: best.target.name };
  }, [currentDest, destFloorLayout, leg1ElevatorName]);
  const floorLeg = activeStep === 2 ? floorRoute : null;
  const guideLeg = physicalLeg1 || groundLeg || floorLeg;
  const isWaitingFloorLayout = !guideLeg && (
    activeStep === 1
      ? isGuideMapLoading
      : (currentDest.isDifferentFloor ? isDestFloorLoading : isGuideMapLoading)
  );

  // Đường xuất phát từ robot cho trang QR: tính không phụ thuộc chặng đang xem trên kiosk
  const qrExtra = useMemo(() => {
    if (!guideMap || !robotPose) return null;
    const nl = guideMap.navLayout;
    if (!nl || !((nl.walls || []).length || (nl.objects || []).length)) return null; // chưa có layout Tầng Trệt
    const { map, grid } = guideMap;
    let r = null;
    if (currentDest.isDifferentFloor) r = leg1Choice?.r || null;
    else if (currentDest.floorId === '3') {
      const target = findLayoutDestination(nl, currentDest.id);
      r = target ? routeOnGrid(grid, map, robotPose, target) : null;
    }
    if (!r) return null;
    const f = guestFrameFor(map);
    const pts = r.points.map((p) => cellToFrame(p, f));
    const l2 = floorRoute ? encodeFramePoints(floorRoute.points.map((p) => cellToFrame(p, guestFrameFor(floorRoute.map)))) : null;
    return { nm: map.mapId, l1: encodeFramePoints(pts), el: currentDest.isDifferentFloor ? leg1ElevatorName : null, l2 };
  }, [guideMap, robotPose, currentDest, leg1Choice, leg1ElevatorName, floorRoute]);

  // Link QR: giữ nguyên cơ chế cũ (token 15 phút, chọn Wi-Fi/Tailscale), kèm đường chặng 1 nếu có
  const qrNm = qrExtra?.nm || null;
  const qrL1 = qrExtra?.l1 || null;
  const qrEl = qrExtra?.el || null;
  const qrL2 = qrExtra?.l2 || null;
  const qrMapUrl = useMemo(() => {
    return getMobileGuestMapUrl(currentDest.id, preferredHostIp, qrNm && qrL1 ? { nm: qrNm, l1: qrL1, el: qrEl, l2: qrL2 } : null);
  }, [currentDest.id, preferredHostIp, qrNm, qrL1, qrEl, qrL2]);
  useEffect(() => {
    onQrExtraChange?.(qrNm && qrL1 ? { nm: qrNm, l1: qrL1, el: qrEl, l2: qrL2 } : null);
  }, [qrNm, qrL1, qrEl, qrL2, onQrExtraChange]);

  // Tự động chuyển chặng từ 1 sang 2 sau 10 giây (nếu không có điều phối ngoài) để khách thấy toàn bộ hành trình
  useEffect(() => {
    if (currentStepExternal != null) {
      setActiveStep(currentDest.isDifferentFloor ? currentStepExternal : 2);
      return;
    }
    if (!currentDest.isDifferentFloor) {
      setActiveStep(2);
      return;
    }
    // Reset về chặng 1 khi đổi điểm đến mới
    setActiveStep(1);
    if (!autoPlay) return;

    const timer = setTimeout(() => {
      setActiveStep(2);
      onStepChange?.(2);
    }, 10000);

    return () => clearTimeout(timer);
  }, [selectedDestKey, autoPlay, currentDest.isDifferentFloor, currentStepExternal, onStepChange]);

  // Sync zoom khi đổi điểm đến hoặc defaultZoom
  useEffect(() => {
    setPan({ x: 0, y: 0 });
    setZoomLevel(defaultZoom);
  }, [selectedDestKey, defaultZoom]);

  const handlePointerDown = (e) => {
    setIsDragging(true);
    setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  };

  const handlePointerMove = (e) => {
    if (!isDragging) return;
    setPan({
      x: e.clientX - dragStart.x,
      y: e.clientY - dragStart.y,
    });
  };

  const handlePointerUp = () => {
    setIsDragging(false);
  };

  return (
    <div className={`relative bg-[#F5F2EB] rounded-2xl md:rounded-3xl overflow-hidden border border-[#E3DFD5] shadow-xl flex flex-col ${className || 'w-[720px] h-[558px] shrink-0'}`}>
      
      {/* 1. Thanh tiêu đề nổi (Floating Header Bar): Theme xám nhạt đồng bộ hệ thống, phân tách rõ 1 là Bản Đồ, 2 là Mã QR */}
      <div className="absolute top-2.5 left-2.5 right-2.5 z-30 flex items-center justify-between pointer-events-none gap-2">
        {/* Bộ chọn cơ sở vật chất / điểm đến nhanh (Facility Selector Dropdown) */}
        <div className="relative pointer-events-auto">
          <button
            type="button"
            onClick={() => setIsDestSelectorOpen((prev) => !prev)}
            className="flex items-center gap-1.5 sm:gap-2 bg-white/95 hover:bg-stone-50 text-stone-900 px-3 py-1.5 rounded-full border border-[#E3DFD5] hover:border-stone-400 shadow-xs cursor-pointer active:scale-95 transition-all min-w-0"
            title={isEn ? 'Tap to switch facility or destination' : 'Nhấn để đổi cơ sở vật chất / điểm đến'}
          >
            <span className="font-extrabold text-xs text-stone-900 truncate max-w-[130px] sm:max-w-[190px]">
              {currentDest.name}
            </span>
            <span className="text-[10px] font-mono font-semibold text-stone-700 bg-[#EFECE4] px-1.5 py-0.5 rounded border border-[#E3DFD5] shrink-0 uppercase">
              {currentDest.floorLevel}
            </span>
            <ChevronDown
              className={`w-3.5 h-3.5 text-stone-500 transition-transform duration-200 shrink-0 ${
                isDestSelectorOpen ? 'rotate-180 text-stone-900' : ''
              }`}
            />
          </button>

          {/* Menu Dropdown danh sách cơ sở vật chất */}
          {isDestSelectorOpen && (
            <>
              {/* Overlay tàng hình để đóng menu khi click ra ngoài */}
              <div
                className="fixed inset-0 z-40"
                onClick={() => setIsDestSelectorOpen(false)}
              />
              <div className="absolute top-full left-0 mt-1.5 z-50 w-64 max-h-[280px] overflow-y-auto no-scrollbar rounded-2xl bg-white/95 backdrop-blur-xl border border-[#E3DFD5] shadow-2xl p-1.5 space-y-1 animate-in fade-in zoom-in-95 duration-150">
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-stone-500 px-2.5 py-1 border-b border-[#E3DFD5] flex items-center justify-between">
                  <span>{isEn ? 'Select destination' : 'Chọn cơ sở vật chất'}</span>
                  <span className="text-[9px] font-mono text-stone-400">
                    {HOTEL_KEY_FACILITIES.length} {isEn ? 'PLACES' : 'ĐIỂM ĐẾN'}
                  </span>
                </div>
                {HOTEL_KEY_FACILITIES.map((fac) => {
                  const isSelected = fac.key === selectedDestKey;
                  return (
                    <button
                      key={fac.key}
                      type="button"
                      onClick={() => {
                        setSelectedDestKey(fac.key);
                        setIsDestSelectorOpen(false);
                        if (onSelectDestination) {
                          onSelectDestination(fac.key);
                        }
                      }}
                      className={`w-full px-2.5 py-2 rounded-xl text-left flex items-center justify-between text-xs font-bold transition-all cursor-pointer ${
                        isSelected
                          ? 'bg-[#1A1917] text-white shadow-xs'
                          : 'text-stone-800 hover:bg-[#EFECE4]/80 hover:text-stone-950'
                      }`}
                    >
                      <span className="truncate pr-2">{isEn && fac.nameEn ? fac.nameEn : fac.name}</span>
                      <span
                        className={`text-[9px] font-mono font-semibold px-1.5 py-0.5 rounded shrink-0 ${
                          isSelected
                            ? 'bg-stone-800 text-stone-200 border border-stone-700'
                            : 'bg-[#EFECE4] text-stone-600 border border-[#E3DFD5]'
                        }`}
                      >
                        {isEn && fac.floorEn ? fac.floorEn : fac.floor}
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Nhóm điều khiển: Bản Đồ / Mã QR, Icon chuyển Chặng & Icon Đã Nhớ */}
        <div className="flex items-center gap-1.5 sm:gap-2 pointer-events-auto shrink-0">
          {/* Bộ chuyển 2 chế độ: Bản Đồ / Mã QR */}
          <div className="flex items-center bg-[#EFECE4]/90 backdrop-blur-md p-0.5 rounded-full border border-[#E3DFD5] shadow-xs gap-0.5">
            <button
              type="button"
              onClick={() => {
                setActiveMode('map');
                if (onCloseQrModal) {
                  try { onCloseQrModal(); } catch (e) { }
                }
              }}
              className={`px-2.5 sm:px-3 py-1 rounded-full text-[10px] sm:text-xs font-bold transition-all cursor-pointer flex items-center gap-1 ${
                activeMode === 'map'
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
              title={isEn ? 'View route map' : 'Xem bản đồ chỉ đường'}
            >
              <MapIcon className="w-3.5 h-3.5 text-stone-700" />
              <span>{isEn ? 'Map' : 'Bản Đồ'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveMode('qr');
                if (onOpenQrModal) {
                  try { onOpenQrModal(); } catch (e) { }
                }
              }}
              className={`px-2.5 sm:px-3 py-1 rounded-full text-[10px] sm:text-xs font-bold transition-all cursor-pointer flex items-center gap-1 ${
                activeMode === 'qr'
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
              title={isEn ? 'Scan QR code to save on phone' : 'Quét mã QR lưu vào điện thoại'}
            >
              <QrCode className="w-3.5 h-3.5 text-stone-700" />
              <span>{isEn ? 'QR Code' : 'Mã QR'}</span>
            </button>
          </div>

          {/* Thay nút chặng 1, 2 bằng cụm icon số tròn nhỏ gọn (1) -> (2) */}
          {activeMode === 'map' && currentDest.isDifferentFloor && (
            <div className="flex items-center bg-[#EFECE4]/90 backdrop-blur-md p-0.5 px-1 rounded-full border border-[#E3DFD5] shadow-xs gap-1">
              <button
                type="button"
                onClick={() => {
                  setActiveStep(1);
                  setAutoPlay(false);
                  onStepChange?.(1);
                }}
                className={`w-6 h-6 rounded-full text-[11px] font-black transition-all cursor-pointer flex items-center justify-center ${
                  activeStep === 1
                    ? 'bg-stone-900 text-white shadow-xs'
                    : 'text-stone-600 hover:text-stone-900 hover:bg-white/60'
                }`}
                title={isEn ? 'Step 1: Lobby to Elevator A' : 'Chặng 1: Sảnh đến Thang máy A'}
                aria-label={isEn ? 'Step 1' : 'Chặng 1'}
              >
                1
              </button>

              <ArrowRight className="w-3 h-3 text-stone-400 shrink-0" />

              <button
                type="button"
                onClick={() => {
                  setActiveStep(2);
                  setAutoPlay(false);
                  onStepChange?.(2);
                }}
                className={`w-6 h-6 rounded-full text-[11px] font-black transition-all cursor-pointer flex items-center justify-center ${
                  activeStep === 2
                    ? 'bg-stone-900 text-white shadow-xs'
                    : 'text-stone-600 hover:text-stone-900 hover:bg-white/60'
                }`}
                title={isEn ? `Step 2: Elevator to ${currentDest.name}` : `Chặng 2: Thang máy đến ${currentDest.name}`}
                aria-label={isEn ? 'Step 2' : 'Chặng 2'}
              >
                2
              </button>
            </div>
          )}

          {/* Thay chữ "Đã nhớ" bằng nút icon Check */}
          {onClose && (
            <button
              type="button"
              onClick={() => {
                if (onCloseQrModal) onCloseQrModal();
                onClose();
              }}
              className="w-8 h-8 rounded-full bg-stone-900 hover:bg-black text-white flex items-center justify-center shadow-md active:scale-95 cursor-pointer transition-all border border-stone-800"
              title={isEn ? 'Got it (Close)' : 'Đã nhớ (Đóng)'}
              aria-label={isEn ? 'Got it' : 'Đã nhớ'}
            >
              <Check className="w-4 h-4 stroke-[2.5]" />
            </button>
          )}
        </div>
      </div>

      {/* 2. CHẾ ĐỘ 1: BẢN ĐỒ (activeMode === 'map') */}
      {activeMode === 'map' && (
        <div 
          className="w-full h-full flex-1 relative bg-[#F8F6F1] overflow-hidden flex items-center justify-center select-none touch-none"
          onMouseEnter={() => setIsHovering(true)}
          onMouseLeave={() => setIsHovering(false)}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        >
          {/* Khung Zoom & Pan đồng bộ cả Ảnh và SVG (Đã loại bỏ cụm nút Zoom theo yêu cầu) */}
          <div
            className={`w-full h-full relative ${isDragging ? 'cursor-grabbing duration-0' : 'cursor-grab duration-150'} transition-transform`}
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoomLevel})`,
              transformOrigin: 'center center',
            }}
          >
            {guideLeg ? (
              <GuideLegView leg={guideLeg} />
            ) : isWaitingFloorLayout ? (
              <div className="w-full h-full flex flex-col items-center justify-center gap-2.5 bg-[#FAF8F5] text-stone-600 select-none">
                <div className="w-7 h-7 rounded-full border-2 border-stone-300 border-t-stone-800 animate-spin" />
                <span className="text-xs font-semibold tracking-wide">
                  {isEn ? 'Loading floor map...' : 'Đang tải sơ đồ bản đồ...'}
                </span>
              </div>
            ) : (
            <>
            {/* Ảnh mặt bằng gốc của tầng - key bắt buộc để mobile Safari render lại texture khi đổi tầng */}
            <img
              key={activeFloor.image}
              src={activeFloor.image}
              alt={activeFloor.name}
              className="w-full h-full object-contain pointer-events-none select-none"
              style={{ imageRendering: '-webkit-optimize-contrast' }}
            />

            {/* Lớp SVG Chỉ Đường: Đồng bộ viewBox với kích thước thực tế */}
            <svg
              viewBox={`0 0 ${activeFloor.width || 1840} ${activeFloor.height || 1174}`}
              className="absolute inset-0 w-full h-full pointer-events-none z-10"
              preserveAspectRatio="xMidYMid meet"
            >
              <defs>
                <filter id="sky-glow" x="-30%" y="-30%" width="160%" height="160%">
                  <feDropShadow dx="0" dy="0" stdDeviation="8" floodColor="#38BDF8" floodOpacity="0.5" />
                  <feDropShadow dx="0" dy="0" stdDeviation="3" floodColor="#7DD3FC" floodOpacity="0.7" />
                </filter>
              </defs>

              {/* VẼ LỘ TRÌNH CHẶNG 1: TẦNG TRỆT (LOBBY -> THANG MÁY A) - Màu xanh nhạt dễ nhìn */}
              {activeStep === 1 && (
                <g className="animate-fadeIn">
                  <path
                    d={activeRoute.pathString || ROUTE_GROUND_TO_ELEVATOR}
                    fill="none"
                    stroke="#7DD3FC"
                    strokeWidth="12"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity="0.3"
                    filter="url(#sky-glow)"
                  />
                  <path
                    d={activeRoute.pathString || ROUTE_GROUND_TO_ELEVATOR}
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth="7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray="14 10"
                    className="animate-routeDash"
                  />
                  {/* Điểm xuất phát tĩnh (Chấm xanh nhạt tinh gọn) */}
                  <g transform="translate(350, 580)">
                    <circle r="14" fill="#38BDF8" opacity="0.25" />
                    <circle r="8" fill="#0EA5E9" stroke="#ffffff" strokeWidth="2.5" />
                  </g>
                  {/* Điểm thang máy đích chặng 1 */}
                  <g transform="translate(1715, 560)">
                    <circle r="14" fill="#38BDF8" opacity="0.25" />
                    <circle r="8" fill="#38BDF8" stroke="#ffffff" strokeWidth="2.5" />
                  </g>
                </g>
              )}

              {/* VẼ LỘ TRÌNH CHẶNG 2: TẦNG ĐÍCH (TỪ THANG MÁY -> PHÒNG/KHU VỰC ĐÍCH) - Màu xanh nhạt dễ nhìn */}
              {activeStep === 2 && (
                <g className="animate-fadeIn">
                  <path
                    d={activeRoute.pathString || currentDest.routeTarget}
                    fill="none"
                    stroke="#7DD3FC"
                    strokeWidth="12"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity="0.3"
                    filter="url(#sky-glow)"
                  />
                  <path
                    d={activeRoute.pathString || currentDest.routeTarget}
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth="7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray="14 10"
                    className="animate-routeDash"
                  />
                  {/* Điểm xuất phát chặng 2: chấm xanh nhạt tinh gọn */}
                  {currentDest.isDifferentFloor ? (
                    <g transform="translate(1715, 560)">
                      <circle r="14" fill="#38BDF8" opacity="0.25" />
                      <circle r="8" fill="#0EA5E9" stroke="#ffffff" strokeWidth="2.5" />
                    </g>
                  ) : (
                    <g transform="translate(350, 580)">
                      <circle r="14" fill="#38BDF8" opacity="0.25" />
                      <circle r="8" fill="#0EA5E9" stroke="#ffffff" strokeWidth="2.5" />
                    </g>
                  )}
                  {/* Điểm đích: chấm tròn xanh nhạt tinh tế kết thúc đường đi, không dùng icon mốc ghim to che chữ */}
                  <g transform={`translate(${currentDest.coords.x}, ${currentDest.coords.y})`}>
                    <circle r="14" fill="#38BDF8" opacity="0.3" />
                    <circle r="8" fill="#0EA5E9" stroke="#ffffff" strokeWidth="2.5" />
                  </g>
                </g>
              )}
            </svg>
            </>
            )}
          </div>
          {showInlineQr && (
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={onOpenQrModal}
              className="absolute right-3 top-12 z-20 flex flex-col items-center gap-1 rounded-xl border border-stone-200 bg-white p-2 text-xs font-semibold text-stone-700 shadow-md"
              aria-label={isEn ? 'Enlarge directions QR code' : 'Phóng to mã QR chỉ đường'}
            >
              <QRCodeSVG value={qrMapUrl} size={96} level="M" marginSize={2} />
              <span>{isEn ? 'Scan for directions' : 'Quét để xem đường'}</span>
            </button>
          )}
        </div>
      )}

      {/* 3. CHẾ ĐỘ 2: MÃ QR (activeMode === 'qr') - Tối ưu bố cục ngang cho màn hình Landscape/Kiosk */}
      {activeMode === 'qr' && (
        <div className="w-full h-full flex-1 flex items-center justify-center p-3 sm:p-4 bg-[#F5F2EB] text-stone-900 relative select-none animate-fadeIn pt-14 pb-2">
          <div className="bg-white border border-[#E3DFD5] rounded-3xl p-4 sm:p-5 shadow-xl flex flex-row items-center gap-5 sm:gap-6 max-w-[560px] w-auto">
            {/* Cột trái: Mã QR sắc nét, kích thước chuẩn vừa vặn không bị tràn */}
            <div className="p-2.5 bg-white rounded-2xl shadow-xs border-2 border-[#E3DFD5] flex items-center justify-center shrink-0">
              <QRCodeSVG
                value={qrMapUrl}
                size={135}
                level="M"
                includeMargin={false}
              />
            </div>

            {/* Cột phải: Thông tin & Hướng dẫn & Nút chuyển */}
            <div className="flex flex-col items-start text-left gap-1.5 min-w-0 max-w-[280px] sm:max-w-[320px]">
              <div className="flex items-center gap-1.5 text-[11px] text-stone-500 font-bold uppercase tracking-wider">
                <Smartphone className="w-3.5 h-3.5 text-stone-700 shrink-0" />
                <span>{isEn ? 'Save on your phone' : 'Lưu trên điện thoại'}</span>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-extrabold text-sm sm:text-base text-stone-900 truncate">
                  {currentDest.name}
                </h3>
                <span className="text-[10px] font-mono font-semibold text-stone-700 bg-[#EFECE4] px-1.5 py-0.5 rounded border border-[#E3DFD5] uppercase shrink-0">
                  {currentDest.floorLevel}
                </span>
              </div>

              <div className="flex items-center gap-2 text-xs text-stone-500">
                <span className="flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-stone-400" />
                  <span>{currentDest.time}</span>
                </span>
                <span className="text-stone-300">·</span>
                <span className="flex items-center gap-1">
                  <Footprints className="w-3.5 h-3.5 text-stone-400" />
                  <span>{currentDest.distance}</span>
                </span>
              </div>

              <p className="text-[11px] text-stone-600 leading-snug mt-0.5">
                {isEn
                  ? 'Scan with your phone camera to open the live map and step-by-step directions.'
                  : 'Quét mã bằng camera điện thoại để xem bản đồ và chỉ dẫn đường đi trực tiếp.'}
              </p>

              <div className="w-full flex items-center gap-1 pt-0.5">
                <button
                  type="button"
                  onClick={() => handleSelectNetworkIp(networkHosts.lanIp)}
                  className={`flex-1 py-1 px-2 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                    preferredHostIp === networkHosts.lanIp
                      ? 'bg-[#1C1917] text-[#FAF8F5] border-[#1C1917]'
                      : 'bg-[#FAF8F5] text-stone-600 border-[#E3DFD5] hover:bg-[#EFECE4]'
                  }`}
                  title={isEn ? `Scan over local Wi-Fi (${networkHosts.lanIp})` : `Quét qua Wi-Fi nội bộ (${networkHosts.lanIp})`}
                >
                  Wi-Fi ({networkHosts.lanIp})
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectNetworkIp(networkHosts.tailscaleIp)}
                  className={`flex-1 py-1 px-2 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                    preferredHostIp === networkHosts.tailscaleIp
                      ? 'bg-[#1C1917] text-[#FAF8F5] border-[#1C1917]'
                      : 'bg-[#FAF8F5] text-stone-600 border-[#E3DFD5] hover:bg-[#EFECE4]'
                  }`}
                  title={isEn ? `Scan over Tailscale (${networkHosts.tailscaleIp})` : `Quét qua Tailscale (${networkHosts.tailscaleIp})`}
                >
                  Tailscale ({networkHosts.tailscaleIp})
                </button>
              </div>

              {qrCountdown !== null && qrCountdown >= 0 && (
                <div className="px-2 py-0.5 rounded-full bg-[#EFECE4] text-stone-700 border border-[#E3DFD5] text-[10px] font-mono mt-0.5">
                  {isEn ? `Auto-closes in ${qrCountdown}s` : `Tự động đóng sau ${qrCountdown}s`}
                </div>
              )}

              <div className="pt-1 w-full">
                <button
                  type="button"
                  onClick={() => {
                    setActiveMode('map');
                    if (onCloseQrModal) {
                      try { onCloseQrModal(); } catch (e) { }
                    }
                  }}
                  className="w-full py-2 px-3 rounded-xl bg-[#EFECE4] hover:bg-stone-200 text-stone-800 text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 border border-[#E3DFD5] active:scale-95"
                >
                  <MapIcon className="w-3.5 h-3.5 text-stone-700" />
                  <span>{isEn ? 'View Map' : 'Xem Bản Đồ'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};

/** Khung nhìn (đơn vị ô map) bao layout / vùng đã quét + robot + đích. */
const leg1ViewBox = (leg) => {
  const { map, navLayout, image, start, goal } = leg;
  const xs = [start.x, goal.x];
  const ys = [start.y, goal.y];
  const hasLayout = navLayout && ((navLayout.walls || []).length || (navLayout.objects || []).length);
  if (hasLayout) {
    for (const w of navLayout.walls || []) for (const [x, y] of w.points) { const c = metersToCell(x, y, map); xs.push(c.x); ys.push(c.y); }
    for (const o of navLayout.objects || []) {
      const c = metersToCell(o.x, o.y, map);
      const r = Math.max(o.w, o.h) / map.resolution / 2;
      xs.push(c.x - r, c.x + r); ys.push(c.y - r, c.y + r);
    }
  } else if (image?.bbox) {
    xs.push(image.bbox.x, image.bbox.x + image.bbox.w); ys.push(image.bbox.y, image.bbox.y + image.bbox.h);
  } else {
    xs.push(0, map.width); ys.push(0, map.height);
  }
  const pad = Math.max(map.width, map.height) * 0.06;
  const x0 = Math.min(...xs) - pad;
  const y0 = Math.min(...ys) - pad;
  return { x: x0, y: y0, w: Math.max(...xs) + pad - x0, h: Math.max(...ys) + pad - y0, hasLayout };
};

/**
 * Khung chỉ đường trên layout Admin vẽ / map Nav2:
 *  - robot=true : xuất phát từ vị trí thật của robot (chặng 1, điểm đến ở Tầng Trệt)
 *  - robot=false: xuất phát từ thang máy của tầng đích (chặng 2)
 */
const GuideLegView = ({ leg }) => {
  const { map, image, navLayout, start, goal, yaw, pathString, lengthM, robot, goalName, startName } = leg;
  const vb = leg1ViewBox(leg);
  const u = Math.max(vb.w, vb.h) / 100; // đơn vị nét theo khung nhìn
  const pill = (x, y, text, color) => {
    const fs = u * 2.6;
    const w = text.length * fs * 0.56 + fs * 1.4;
    return (
      <g transform={`translate(${x}, ${y})`}>
        <rect x={-w / 2} y={-fs * 0.95} width={w} height={fs * 1.9} rx={fs * 0.95} fill="#FFFFFF" stroke={color} strokeWidth={u * 0.35} />
        <text textAnchor="middle" dominantBaseline="central" fontSize={fs} fontWeight="800" fill={color}>{text}</text>
      </g>
    );
  };
  const head = robot ? { x: start.x + Math.cos(yaw) * u * 4.5, y: start.y - Math.sin(yaw) * u * 4.5 } : null;
  // Nhãn đích: nếu layout đã ghi tên ngay dưới icon thì không lặp lại
  const goalHasLabel = vb.hasLayout && (navLayout.objects || []).some((o) => o.label && Math.hypot(metersToCell(o.x, o.y, map).x - goal.x, metersToCell(o.x, o.y, map).y - goal.y) < 1);
  return (
    <div className="w-full h-full relative" style={{ background: NAV_THEME.floor }}>
      <svg viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} className="absolute inset-0 w-full h-full pointer-events-none" preserveAspectRatio="xMidYMid meet">
        {vb.hasLayout ? (
          <NavLayoutLayer layout={navLayout} map={map} />
        ) : (
          image && <image href={image.url} x={image.bbox.x} y={image.bbox.y} width={image.bbox.w} height={image.bbox.h} />
        )}
        <path d={pathString} fill="none" stroke="#7DD3FC" strokeWidth={u * 2.6} strokeLinecap="round" strokeLinejoin="round" opacity="0.35" />
        <path d={pathString} fill="none" stroke="#0EA5E9" strokeWidth={u * 1.2} strokeLinecap="round" strokeLinejoin="round"
          strokeDasharray={`${u * 2.6} ${u * 1.8}`} className="animate-routeDash" />
        {/* Đích */}
        <circle cx={goal.x} cy={goal.y} r={u * 3.2} fill="#38BDF8" opacity="0.22" />
        <circle cx={goal.x} cy={goal.y} r={u * 1.7} fill="#0EA5E9" stroke="#fff" strokeWidth={u * 0.6} />
        {!goalHasLabel && pill(goal.x, goal.y - u * 5.5, goalName, '#0369A1')}
        {/* Xuất phát */}
        {robot ? (
          <>
            <circle cx={start.x} cy={start.y} r={u * 4.2} fill="#0EA5E9" opacity="0.16" className="animate-pulse" />
            <line x1={start.x} y1={start.y} x2={head.x} y2={head.y} stroke="#0369A1" strokeWidth={u * 1} strokeLinecap="round" />
            <circle cx={start.x} cy={start.y} r={u * 2} fill="#0369A1" stroke="#fff" strokeWidth={u * 0.7} />
            {pill(start.x, start.y + u * 6.5, 'Bạn đang ở đây', '#0369A1')}
          </>
        ) : (
          <>
            <circle cx={start.x} cy={start.y} r={u * 3} fill="#38BDF8" opacity="0.25" />
            <circle cx={start.x} cy={start.y} r={u * 1.6} fill="#0EA5E9" stroke="#fff" strokeWidth={u * 0.6} />
          </>
        )}
      </svg>
      <div className="absolute bottom-2 left-2 text-[10px] font-semibold text-stone-600 bg-white/90 border border-[#E3DFD5] rounded-full px-2 py-0.5">
        {robot ? `${leg.poseIsDefault ? 'Vị trí đứng mặc định của robot' : 'Vị trí thật của robot'} · ~${lengthM.toFixed(1)} m tới ${goalName}` : `Từ ${startName} · ~${lengthM.toFixed(0)} m tới ${goalName}`}
      </div>
    </div>
  );
};
