import { isPointInZone, isPolygonZone, zoneBounds } from '../physicalMapZones';
import { simulatorShowStatus } from './workflowSimulatorPresentation';
import { LOBBY_DOORS, LOBBY_FIXTURES, LOBBY_HEIGHT, LOBBY_OBSTACLES, LOBBY_PADDING, LOBBY_SCALE, LOBBY_WIDTH } from './simulatorLobbyLayout';

export const ROBOT_INITIAL_POSE = { x: 7.2, y: 9.6, yaw: -Math.PI / 2 };
const entranceY = (LOBBY_DOORS.west.minY + LOBBY_DOORS.west.maxY) / 2;
export const GUEST_ENTRANCE = { x: 0.55, y: entranceY };

const defaultPoints = {
  ROBOT_STANDBY: { x: ROBOT_INITIAL_POSE.x, y: ROBOT_INITIAL_POSE.y, name: 'Vị trí chờ robot', type: 'PARK' },
  CHARGER_STATION: { x: 7.2, y: 11.25, name: 'Trạm sạc robot', type: 'CHARGER' },
  MAIN_ENTRANCE: { x: 0.9, y: entranceY, name: 'Cửa chính sảnh (Main Entrance)', role: 'entrance' },
  FRONT_DESK: { x: 8.95, y: 6.78, name: 'Trước quầy lễ tân (Front Desk)' },
  STAFF_ONLY: { x: 12.07, y: 6.25, name: 'Lối nhân viên sau quầy lễ tân' },
  ELEVATOR: { x: 17.35, y: 6.96, name: 'Cụm thang máy tầng trệt' },
  RESTROOMS: { x: 16.9, y: 2.15, name: 'Lối vào nhà vệ sinh sảnh' },
  STAIRS: { x: 17.65, y: 3.50, name: 'Lối thoát hiểm' },
  LOBBY_LOUNGE: { x: 3.25, y: 10.4, name: 'Khu ghế chờ sảnh' },
  CENTRAL_LOBBY: { x: 8.1, y: 6.25, name: 'Khu vực trung tâm sảnh' },
};
const waypointAliases = {
  DOCK_LOBBY: 'ROBOT_STANDBY', DOCK_01: 'ROBOT_STANDBY', ZONE_LOBBY: 'MAIN_ENTRANCE',
  HOTSPOT_LOBBY: 'CENTRAL_LOBBY', RESTAURANT_GATE: 'FRONT_DESK', CORRIDOR_NORTH: 'RESTROOMS',
  LOBBY_NORTHEAST: 'ELEVATOR', ELEVATOR_CLUSTER: 'ELEVATOR', 'wp-reception': 'FRONT_DESK',
};
const waypointPrefix = 'lobby-v2-';

export const STANDARD_LOBBY_WAYPOINTS = Object.entries(defaultPoints).map(([key, point]) => ({
  id: waypointPrefix + key, key, type: 'WAYPOINT', yaw: 0, floor: 'Sảnh Tầng 1', ...point,
}));
export const LOBBY_WAYPOINTS = Object.fromEntries(STANDARD_LOBBY_WAYPOINTS.map((point) => [point.key, point]));
for (const [alias, key] of Object.entries(waypointAliases)) LOBBY_WAYPOINTS[alias] = LOBBY_WAYPOINTS[key];

export function simulatorWaypointKey(id) {
  if (!id) return null;
  const key = String(id).replace(/^lobby-v2-/, '');
  return waypointAliases[key] || key;
}

export function simulatorParkingEndpoint(endpoints = []) {
  return endpoints.reduce((latest, endpoint) => {
    if (!['PARK', 'PARKING_SPOT'].includes(String(endpoint.type).toUpperCase()) ||
        !Number.isFinite(endpoint.x) || !Number.isFinite(endpoint.y)) return latest;
    return !latest || (endpoint.updated_at || '') >= (latest.updated_at || '') ? endpoint : latest;
  }, null);
}

export function simulatorParkingPose(endpoints = []) {
  const point = simulatorParkingEndpoint(endpoints);
  return point ? { x: point.x, y: point.y, yaw: point.yaw ?? ROBOT_INITIAL_POSE.yaw } : ROBOT_INITIAL_POSE;
}

export function resolveSimulatorWaypoint(id, endpoints = []) {
  if (!id || id === 'CURRENT') return null;
  const key = simulatorWaypointKey(id);
  if (key === 'ROBOT_STANDBY' && id !== waypointPrefix + key) {
    return simulatorParkingEndpoint(endpoints) || LOBBY_WAYPOINTS.ROBOT_STANDBY;
  }
  return endpoints.find((point) => point.id === id || point.name === id || simulatorWaypointKey(point.id) === key || point.key === key)
    || LOBBY_WAYPOINTS[key] || null;
}

const desk = LOBBY_FIXTURES.RECEPTION;
export const SIMULATOR_HOTEL_ZONES = [
  {
    id: 'lobby-v2-keepout-desk', name: 'Khu vực bên trong quầy lễ tân', type: 'KEEP_OUT',
    x: (desk.minX + desk.maxX) / 2, y: (desk.minY + desk.maxY) / 2,
    width: desk.maxX - desk.minX, height: desk.maxY - desk.minY, speed_limit: 0,
  },
  {
    id: 'lobby-v2-speed-reception', name: 'Lối tiếp khách trước quầy lễ tân', type: 'SPEED_ZONE',
    x: 8.75, y: 6.75, width: 2.2, height: 2.6, speed_limit: 0.2,
  },
  {
    id: 'lobby-v2-nostop-east-exit', name: 'Khoảng trống trước cửa thoát hiểm', type: 'NO_STOP',
    x: 19, y: 3.5, width: 1.2, height: 1.48, speed_limit: 0.3,
  },
];

export const isPointInSimulatorZone = (x, y, zone) => {
  if (!zone) return false;
  return isPointInZone(x, y, zone);
};

export const getActiveSimulatorZone = (x, y, zones = SIMULATOR_HOTEL_ZONES) => {
  if (!Array.isArray(zones) || zones.length === 0) return null;
  const priority = { KEEP_OUT: 3, NO_STOP: 2, SPEED_ZONE: 1, SLOW_SPEED: 1 };
  const active = zones.filter((z) => isPointInSimulatorZone(x, y, z));
  if (active.length === 0) return null;
  active.sort((a, b) => (priority[b.type] || 0) - (priority[a.type] || 0));

  // Neu co nhieu SPEED_ZONE chong lan, ap dung van toc nho nhat de dam bao an toan
  const speedZones = active.filter((z) => z.type === 'SPEED_ZONE' || z.type === 'SLOW_SPEED');
  if (speedZones.length > 1 && (active[0].type === 'SPEED_ZONE' || active[0].type === 'SLOW_SPEED')) {
    const minSpeed = Math.min(...speedZones.map((z) => Number(z.speed_limit) || 0.2));
    return {
      ...active[0],
      speed_limit: minSpeed,
    };
  }

  return active[0];
};

export const zoneToSvgRect = (zone) => {
  const bounds = isPolygonZone(zone) ? zoneBounds(zone) : {
    minX: Number(zone.x || 0) - Number(zone.width || 2) / 2,
    maxX: Number(zone.x || 0) + Number(zone.width || 2) / 2,
    minY: Number(zone.y || 0) - Number(zone.height || 2) / 2,
    maxY: Number(zone.y || 0) + Number(zone.height || 2) / 2,
  };
  const zw = bounds.maxX - bounds.minX, zh = bounds.maxY - bounds.minY;
  const minX = bounds.minX, maxY = bounds.maxY;
  const svgX = LOBBY_PADDING + minX * LOBBY_SCALE;
  const svgY = LOBBY_PADDING + (LOBBY_HEIGHT - maxY) * LOBBY_SCALE;
  const svgWidth = zw * LOBBY_SCALE;
  const svgHeight = zh * LOBBY_SCALE;

  return {
    x: svgX,
    y: svgY,
    width: svgWidth,
    height: svgHeight,
  };
};

// Stored MOVE steps carry coordinates from both earlier lobby layouts.
// Retarget stock coordinates only. Named waypoints edited on this map take precedence;
// explicit coordinates and physical-map references keep their own frame.
const legacyPoints = {
  ROBOT_STANDBY: [[3.2, 2.8], [7.2, 9.6]],
  CHARGER_STATION: [[6, 9.6]],
  MAIN_ENTRANCE: [[5.2, 1], [0.9, 6.25]],
  FRONT_DESK: [[6.4, 2], [5.2, 2], [11.44, 2.8]],
  STAFF_ONLY: [[11.44, 6.4]],
  ELEVATOR: [[7.7, 4.2], [7.8, 4.5], [15.6, 6.96]],
  RESTROOMS: [[15.2, 2.4]],
  STAIRS: [[16, 4.8]],
  LOBBY_LOUNGE: [[3.6, 7.2]],
  CENTRAL_LOBBY: [[4.8, 2.5], [8.4, 6.4]],
};
const isChargerEndpoint = (point) => ['CHARGER', 'DOCKING_TARGET'].includes(String(point?.type || '').toUpperCase());

export function originalLobbyWaypoint(id) {
  const coords = legacyPoints[simulatorWaypointKey(id)]?.at(-1);
  return coords ? { x: coords[0], y: coords[1] } : null;
}

export function resolveMoveTarget(step, endpoints = []) {
  const params = step?.params || {};
  const id = params.target_waypoint_id || params.target_value;
  const key = simulatorWaypointKey(id);
  const x = parseFloat(params.target_x), y = parseFloat(params.target_y);
  const hasCoordinates = Number.isFinite(x) && Number.isFinite(y);
  const targetType = String(params.target_type || '').toUpperCase();
  const explicit = ['COORDS', 'COORDINATE', 'COORDINATES'].includes(targetType);
  const foreignMap = params.map_id && !String(params.map_id).startsWith('simulator-lobby');

  if (foreignMap || explicit) return hasCoordinates ? { x, y } : null;
  if (targetType === 'CHARGER') return endpoints.find(isChargerEndpoint) || LOBBY_WAYPOINTS.CHARGER_STATION;

  const endpoint = resolveSimulatorWaypoint(id, endpoints);
  if (!hasCoordinates) return endpoint;
  const isOldDefault = [[0, 0], ...(legacyPoints[key] || [])]
    .some(([px, py]) => Math.abs(px - x) < 0.005 && Math.abs(py - y) < 0.005);
  return endpoint && (isOldDefault || endpoint.id === id || (params.map_id && params.map_id !== 'simulator-lobby'))
    ? endpoint : { x, y };
}

export function simulatorStartPose(workflow, endpoints = []) {
  const initialStep = workflow?.steps?.[0];
  const id = workflow?.simulationWaypoint || (initialStep?.type === 'MOVE' ? initialStep.params?.from_waypoint : null);
  const point = resolveSimulatorWaypoint(id, endpoints);
  if (!point) return simulatorParkingPose(endpoints);
  const yaw = workflow?.simulationWaypoint ? ROBOT_INITIAL_POSE.yaw : point.yaw ?? ROBOT_INITIAL_POSE.yaw;
  return { x: point.x, y: point.y, yaw };
}

export const validateWorkflowStepZone = (step, zones = SIMULATOR_HOTEL_ZONES, customEndpoints = null, robotPose = null) => {
  if (!step) return { valid: true };
  const stepType = step.type || '';
  if (stepType !== 'MOVE' && robotPose) {
    const zone = getActiveSimulatorZone(robotPose.x, robotPose.y, zones);
    if (zone && ['KEEP_OUT', 'NO_STOP'].includes(zone.type)) {
      return { valid: false, zone,
        error: `Không thể thực hiện bước dừng/chờ trong vùng "${zone.name}". Di chuyển robot ra ngoài vùng trước.` };
    }
  }

  if (stepType === 'MOVE') {
    const target = resolveMoveTarget(step, customEndpoints || []);
    if (!target) return { valid: false, error: "Không tìm thấy điểm đến trên bản đồ mô phỏng." };
    const { x: targetX, y: targetY } = target;

    const zone = getActiveSimulatorZone(targetX, targetY, zones);
    if (zone && zone.type === 'KEEP_OUT') {
      return {
        valid: false,
        error: `Điểm đích bước "${step.title || 'MOVE'}" nằm trong Vùng cấm vào "${zone.name}"! Robot không được phép di chuyển vào đây.`,
        zone,
      };
    }
    if (zone && zone.type === 'NO_STOP') {
      return {
        valid: false,
        error: `Điểm đến nằm trong Vùng cấm dừng "${zone.name}". Robot chỉ được đi qua; hãy chọn điểm dừng bên ngoài vùng.`,
        zone,
      };
    }
  }

  return { valid: true };
};

export const meterToSvg = (mx, my) => {
  const x = Number.isFinite(mx) ? mx : ROBOT_INITIAL_POSE.x;
  const y = Number.isFinite(my) ? my : ROBOT_INITIAL_POSE.y;
  return {
    x: LOBBY_PADDING + Math.max(0, Math.min(LOBBY_WIDTH, x)) * LOBBY_SCALE,
    y: LOBBY_PADDING + (LOBBY_HEIGHT - Math.max(0, Math.min(LOBBY_HEIGHT, y))) * LOBBY_SCALE,
  };
};

export const svgToMeter = (x, y) => ({
  x: Number(Math.max(0, Math.min(LOBBY_WIDTH, (x - LOBBY_PADDING) / LOBBY_SCALE)).toFixed(2)),
  y: Number(Math.max(0, Math.min(LOBBY_HEIGHT, LOBBY_HEIGHT - (y - LOBBY_PADDING) / LOBBY_SCALE)).toFixed(2)),
});

export const isLobbyWalkablePoint = (point, margin = 0.25) =>
  Number.isFinite(point?.x) && Number.isFinite(point?.y) &&
  point.x >= margin && point.x <= LOBBY_WIDTH - margin &&
  point.y >= margin && point.y <= LOBBY_HEIGHT - margin &&
  !LOBBY_OBSTACLES.some((box) =>
    point.x >= box.minX - margin && point.x <= box.maxX + margin &&
    point.y >= box.minY - margin && point.y <= box.maxY + margin);

export const getStepActionDetail = (step, language = 'EN') => {
  if (!step) {
    return {
      label: 'READY',
      shortChip: 'San sang',
      detailText: 'Robot o trang thai cho lenh',
      bubbleTitle: 'TRANG THAI',
      bubbleBody: 'San sang phuc vu tai Sanh',
    };
  }

  const type = step.type || 'UNKNOWN';
  const params = step.params || {};
  const rawTitle = (step.title || '').replace(/^\d+\.\s*/, '');

  switch (type) {
    case 'SHOW': {
      const screen = simulatorShowStatus(params, language);
      return {
        label: 'SHOW',
        shortChip: `SHOW: ${screen.label}`,
        detailText: screen.label,
        bubbleTitle: screen.label,
        bubbleBody: params.display_banner || screen.label,
        badgeColor: screen.dotColor,
      };
    }

    case 'COMMUNICATE': {
      const prompt = params.initial_prompt || params.speech_text || params.text || rawTitle || 'Đối thoại hai chiều với khách';
      const timeout = params.silence_timeout_sec || params.timeout || 30;
      const src = params.input_source === 'VOICE' ? 'Giọng nói' : params.input_source === 'TOUCH' ? 'Chạm cảm ứng' : 'Giọng nói & Chạm';
      return {
        label: 'COMMUNICATE',
        shortChip: `COMMUNICATE: Đối thoại AI (30s)`,
        detailText: `Đối thoại AI 2 chiều (${src}): "${prompt}" (Tự ngắt sau ${timeout}s im lặng)`,
        bubbleTitle: 'ĐỐI THOẠI AI 2 CHIỀU (COMMUNICATE)',
        bubbleBody: `"${prompt}"`,
      };
    }

    case 'SPEAK': {
      const speech = params.text || params.speech_text || rawTitle || 'Thong bao toi quy khach';
      return {
        label: 'SPEAK',
        shortChip: `SPEAK: Thong bao`,
        detailText: `Phat giong noi: "${speech}"`,
        bubbleTitle: 'PHAT GIONG NOI (SPEAK)',
        bubbleBody: `"${speech}"`,
      };
    }

    case 'GREET': {
      const greet = params.greeting_text || params.text || 'Dạ em chào quý khách!';
      return {
        label: 'GREET',
        shortChip: `GREET: Chao khach`,
        detailText: `Loi chao don: "${greet}"`,
        bubbleTitle: 'CHAO DON KHACH (GREET)',
        bubbleBody: `"${greet}"`,
      };
    }

    case 'LISTEN': {
      const src =
        params.input_source === 'VOICE'
          ? 'Giong noi'
          : params.input_source === 'TOUCH'
          ? 'Cham cam ung'
          : 'Giong noi / Cham cam ung';
      const prompt = rawTitle || 'Cho khach tuong tac';
      return {
        label: 'LISTEN',
        shortChip: `LISTEN: ${params.input_source === 'TOUCH' ? 'Cham Robot' : 'Giong noi'}`,
        detailText: `Tiep nhan tu khach: ${prompt} (Kenh: ${src})`,
        bubbleTitle: 'DANG LANG NGHE (LISTEN)',
        bubbleBody: `${prompt} (${src})`,
      };
    }

    case 'RECOMMEND': {
      const item =
        params.highlight_item || params.item_name || params.category || 'Mon an & Tien ich sanh';
      return {
        label: 'RECOMMEND',
        shortChip: `RECOMMEND: Goi y`,
        detailText: `Goi y thong minh: ${item}`,
        bubbleTitle: 'GOI Y THONG MINH (RECOMMEND)',
        bubbleBody: item,
      };
    }

    case 'CREATE_REQUEST': {
      const req =
        params.note ||
        `${params.service_type || 'Dich vu buong phong'} (Phong ${params.room_number || 'Sanh'})`;
      return {
        label: 'CREATE_REQUEST',
        shortChip: `REQUEST: Gui yeu cau`,
        detailText: `Tao phieu yeu cau he thong: ${req}`,
        bubbleTitle: 'TAO PHIEU YEU CAU (REQUEST)',
        bubbleBody: req,
      };
    }

    case 'CHOICE': {
      const options = Array.isArray(params.options) ? params.options : [];
      const prompt = params.prompt || rawTitle || 'Chờ khách lựa chọn';
      const labels = options.map((o) => o?.label || o?.id).filter(Boolean).join(' / ');
      return {
        label: 'CHOICE',
        shortChip: `CHOICE: ${options.length} lựa chọn`,
        detailText: `Chờ khách chọn: ${labels || prompt}`,
        bubbleTitle: 'CHỜ KHÁCH LỰA CHỌN (CHOICE)',
        bubbleBody: prompt,
      };
    }

    case 'FEEDBACK': {
      const q = params.question || 'Khao sat danh gia chat luong phuc vu tai sanh';
      return {
        label: 'FEEDBACK',
        shortChip: `FEEDBACK: Khao sat`,
        detailText: `Thu thap danh gia: ${q}`,
        bubbleTitle: 'KHAO SAT Y KIEN (FEEDBACK)',
        bubbleBody: q,
      };
    }

    case 'MOVE': {
      const fromWpKey = params.from_waypoint;
      const toWpKey = params.target_value || params.target_waypoint_id;
      const fromWpName =
        params.from_waypoint_name ||
        (fromWpKey && LOBBY_WAYPOINTS[fromWpKey]?.name) ||
        'Vị trí hiện tại';
      const toWpName =
        params.waypoint_name ||
        (toWpKey && LOBBY_WAYPOINTS[toWpKey]?.name) ||
        params.target_value ||
        'Điểm đến';

      const isCurrentStart = !fromWpKey || fromWpKey === 'CURRENT';
      const toShort = toWpName.split('(')[0].trim();
      const fromShort = fromWpName.split('(')[0].trim();

      return {
        label: 'MOVE',
        shortChip: isCurrentStart ? `MOVE: ${toShort}` : `MOVE: ${fromShort} ➔ ${toShort}`,
        detailText: isCurrentStart
          ? `Điều hướng né vật cản đến: ${toWpName}`
          : `Lộ trình: ${fromWpName} ➔ ${toWpName}`,
        bubbleTitle: isCurrentStart ? 'DI CHUYỂN NÉ VẬT CẢN (MOVE)' : 'LỘ TRÌNH ĐIỂM MỐC (MOVE)',
        bubbleBody: isCurrentStart ? `Đến: ${toWpName}` : `Từ: ${fromWpName}\nĐến: ${toWpName}`,
      };
    }

    default:
      return {
        label: type,
        shortChip: type,
        detailText: rawTitle || type,
        bubbleTitle: type,
        bubbleBody: rawTitle || type,
      };
  }
};

// DANH SACH KICH BAN MO PHONG DU PHONG (BUILT-IN FALLBACK WORKFLOWS)
// Dam bao simulator luon luon hoat dong ngay ca khi API backend chua tai xong
export const BUILTIN_SIMULATOR_WORKFLOWS = [
  {
    id: 'wf-01-welcome',
    name: 'Workflow 1: Don tiep & Chao mung khach tai Cua Sanh',
    description: 'Robot tu tram cho di chuyen ra Cua chinh don khach moi vao sanh, chao hoi va mo menu.',
    steps: [
      {
        step_id: 'wf1-step-1',
        type: 'MOVE',
        title: '1. Di chuyen ra Cua chinh don khach',
        params: {
          from_waypoint: 'ROBOT_STANDBY',
          from_waypoint_name: 'Vị Trí Chờ Robot Sảnh',
          target_type: 'LOCATION',
          target_value: 'MAIN_ENTRANCE',
          waypoint_name: 'Cửa Chính Ra Vào Sảnh (Main Entrance)',
          target_x: LOBBY_WAYPOINTS.MAIN_ENTRANCE.x,
          target_y: LOBBY_WAYPOINTS.MAIN_ENTRANCE.y,
          speed: 0.35,
        },
      },
      {
        step_id: 'wf1-step-2',
        type: 'GREET',
        title: '2. Chao don khach niem no',
        params: {
          template_id: 'TPL_WELCOME',
          language: 'vi',
          expression: 'SMILE',
          greeting_text: 'Da em chao quy khach! Chao mung quy khach den voi khach san.',
        },
      },
      {
        step_id: 'wf1-step-3',
        type: 'SHOW',
        title: '3. Mo man hinh chon ngon ngu',
        params: {
          screen_type: 'LANGUAGE_SELECT',
          content_id: 'UI_LANG',
          timeout: 4,
        },
      },
      {
        step_id: 'wf1-step-4',
        type: 'COMMUNICATE',
        title: '4. Giao tiếp & xác nhận yêu cầu của khách',
        params: {
          initial_prompt: 'Dạ em chào quý khách, em có thể hỗ trợ quý khách thông tin gì ạ?',
          silence_timeout_sec: 30,
          input_source: 'BOTH',
        },
      },
      {
        step_id: 'wf1-step-5',
        type: 'SHOW',
        title: '5. Bat thuc don tien ich sanh & dich vu',
        params: {
          screen_type: 'MENU',
          content_id: 'UI_MAIN_MENU',
          timeout: 4,
        },
      },
    ],
  },
  {
    id: 'wf-04-call-staff',
    name: 'Workflow 4: Huong dan & Dan khach toi Quay Le Tan (Front Desk)',
    description: 'Dan khach tu khu sofa qua Quay Le Tan khi khach can gap nhan vien truc tiep.',
    steps: [
      {
        step_id: 'wf4-step-1',
        type: 'COMMUNICATE',
        title: '1. Thong bao huong dan & doi thoai voi khach',
        params: {
          initial_prompt: 'Xin moi quy khach di theo em toi quay tiep tan a.',
          silence_timeout_sec: 30,
        },
      },
      {
        step_id: 'wf4-step-2',
        type: 'MOVE',
        title: '2. Dan khach toi Quay Le Tan (Front Desk)',
        params: {
          from_waypoint: 'LOBBY_LOUNGE',
          from_waypoint_name: 'Khu Sofa Khách Chờ Sảnh',
          target_type: 'LOCATION',
          target_value: 'FRONT_DESK',
          waypoint_name: 'Trước Quầy Lễ Tân (Front Desk)',
          target_x: LOBBY_WAYPOINTS.FRONT_DESK.x,
          target_y: LOBBY_WAYPOINTS.FRONT_DESK.y,
          speed: 0.35,
        },
      },
      {
        step_id: 'wf4-step-3',
        type: 'SHOW',
        title: '3. Man hinh ket noi nhan vien truc quay',
        params: {
          screen_type: 'QR_CODE',
          content_id: 'UI_CONFIRMATION',
          timeout: 4,
        },
      },
    ],
  },
  {
    id: 'wf-07-guide-tour',
    name: 'Workflow 7: Chi duong & Dan khach toi Cum Thang May (Elevator)',
    description: 'Dan khach tu Tram Cho sang Cum Thang May, tu dong ne vach ngan 4.4m va di qua cua thong.',
    steps: [
      {
        step_id: 'wf7-step-1',
        type: 'SHOW',
        title: '1. Bat so do ban do sanh Tang Tret',
        params: {
          screen_type: 'MAP',
          content_id: 'MAP_LOBBY',
          timeout: 3,
        },
      },
      {
        step_id: 'wf7-step-2',
        type: 'COMMUNICATE',
        title: '2. Huong dan khach di theo robot toi thang may',
        params: {
          initial_prompt: 'Da, em xin phep dan quy khach toi cum thang may de len phong a.',
          silence_timeout_sec: 30,
        },
      },
      {
        step_id: 'wf7-step-3',
        type: 'MOVE',
        title: '3. Dan duong toi Cum Thang May',
        params: {
          target_type: 'LOCATION',
          target_value: 'ELEVATOR',
          waypoint_name: 'Cum Thang May (Elevator)',
          target_x: LOBBY_WAYPOINTS.ELEVATOR.x,
          target_y: LOBBY_WAYPOINTS.ELEVATOR.y,
          speed: 0.35,
        },
      },
      {
        step_id: 'wf7-step-4',
        type: 'COMMUNICATE',
        title: '4. Thong bao da den khu vuc thang may & giai dap them',
        params: {
          initial_prompt: 'Chung ta da den khu vuc thang may. Chuc quy khach mot ngay tot lanh! Quy khach can em giup gi them khong a?',
          silence_timeout_sec: 30,
        },
      },
    ],
  },
  {
    id: 'wf-05-feedback',
    name: 'Workflow 5: Danh gia dich vu & Robot ve Tram Sac Sanh',
    description: 'Thu thap danh gia hai long va dua robot quay ve tram sac Robot Sanh.',
    steps: [
      {
        step_id: 'wf5-step-1',
        type: 'SHOW',
        title: '1. Hien giao dien cham diem 5 sao',
        params: {
          screen_type: 'FEEDBACK',
          timeout: 3,
        },
      },
      {
        step_id: 'wf5-step-2',
        type: 'FEEDBACK',
        title: '2. Thu thap diem hai long tu khach',
        params: {
          question: 'Quy khach co hai long voi su phuc vu cua robot khong a?',
        },
      },
      {
        step_id: 'wf5-step-3',
        type: 'MOVE',
        title: '3. Robot tro ve Vi Tri Cho Sanh',
        params: {
          target_type: 'STANDBY',
          target_value: 'ROBOT_STANDBY',
          waypoint_name: 'Vị Trí Chờ Robot Sảnh',
          target_x: LOBBY_WAYPOINTS.ROBOT_STANDBY.x,
          target_y: LOBBY_WAYPOINTS.ROBOT_STANDBY.y,
          speed: 0.35,
        },
      },
    ],
  },
];
