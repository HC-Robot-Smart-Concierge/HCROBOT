import { batteryIds, batteryJoinError, endlessRouteError, LANE_TYPES, laneMembers, parallelError, parallelOf, robotIds, runsForever } from './workflowLanes';
import { hasAdGuestSequence, isGuestWaitingAd } from './workflowFlow';

export const WEEK_DAYS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

const SCHEDULE_TIMEZONE_OFFSETS = {
  'Asia/Ho_Chi_Minh': 7,
  'Asia/Bangkok': 7,
  UTC: 0,
  'Asia/Singapore': 8,
  'Asia/Tokyo': 9,
  'America/New_York': -5,
};

const SHORT_WEEKDAY_TO_INDEX = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

function getScheduleLocalParts(date, timeZone = 'Asia/Ho_Chi_Minh') {
  const tz = timeZone || 'Asia/Ho_Chi_Minh';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const map = {};
    for (const part of parts) {
      if (part.type !== 'literal') map[part.type] = part.value;
    }
    const weekday = SHORT_WEEKDAY_TO_INDEX[map.weekday];
    const hour = map.hour === '24' ? '00' : map.hour;
    if (weekday !== undefined && hour && map.minute) {
      return { weekday, time: `${hour}:${map.minute}` };
    }
  } catch {
    // Fallback to fixed offset when Intl timezone is unavailable.
  }
  const offsetHours = SCHEDULE_TIMEZONE_OFFSETS[tz] ?? 7;
  const shifted = new Date(date.getTime() + offsetHours * 3600_000);
  const weekday = (shifted.getUTCDay() + 6) % 7;
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return { weekday, time: `${hh}:${mm}` };
}

function utcMinuteStamp(date) {
  const yyyy = date.getUTCFullYear();
  const mo = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}${mo}${dd}T${hh}${mi}`;
}

export function dueScreenScheduleSlot(workflow, now = new Date()) {
  if (!workflow || !workflow.is_active || workflow.trigger_type !== 'SCHEDULE') return null;
  if (!Array.isArray(workflow.steps) || workflow.steps.length === 0) return null;
  const config = executionConfig(workflow.execution_config);
  if (config.execution_mode !== 'SCREEN' || config.ui_start_disconnected || config.route) return null;
  const schedules = Array.isArray(config.schedules) ? config.schedules : [];
  for (const item of schedules) {
    if (!item?.enabled || !Array.isArray(item.days) || !item.time) continue;
    const local = getScheduleLocalParts(now, item.timezone);
    if (item.days.includes(local.weekday) && local.time === item.time) {
      return `${workflow.id}:${utcMinuteStamp(now)}`;
    }
  }
  return null;
}

export function findDueScreenWorkflow(workflows = [], now = new Date(), consumedSlots = null) {
  if (!Array.isArray(workflows) || workflows.length === 0) return null;
  for (const workflow of workflows) {
    const slot = dueScreenScheduleSlot(workflow, now);
    if (!slot) continue;
    if (consumedSlots && typeof consumedSlots.has === 'function' && consumedSlots.has(slot)) {
      continue;
    }
    return { workflow, slot };
  }
  return null;
}

export function executionConfig(value = {}) {
  return { execution_mode: 'SCREEN', robot_id: 'RC-001', repeat_mode: 'COUNT', repeat_count: 1, interval_seconds: 0, schedules: [], ...value };
}

export function isChargerMove(step) {
  return step.type === 'MOVE' && step.params?.target_type === 'CHARGER' && step.params?.target_x == null;
}

export function executionError(workflow, { allowDraft = false, forSave = false } = {}) {
  const config = executionConfig(workflow.execution_config);
  if (config.ui_start_disconnected) {
    return forSave && allowDraft ? '' : 'Nối node Bắt đầu với một bước trước khi chạy workflow.';
  }
  if (!['SCREEN', 'ROBOT'].includes(config.execution_mode)) return 'Chọn chế độ thực thi hợp lệ.';
  if (config.execution_mode === 'ROBOT') {
    if (!forSave) {
      const joinError = batteryJoinError(workflow);
      if (joinError) return joinError;
    }
    // Parallel workflow: only the vehicle lane has to be drivable; the other lanes run on the screen.
    const parallel = parallelOf(workflow);
    const laneError = parallelError(workflow, { forSave });
    if (laneError) return laneError;
    const endless = endlessRouteError(workflow);
    if (endless) return endless;
    const lanes = parallel ? laneMembers(workflow) : null;
    const battery = new Set(batteryIds(workflow));
    const driving = new Set(robotIds(workflow));
    if (!forSave && [...battery].some((id) => driving.has(id))) return 'Nhánh pin yếu không được dùng chung bước với Làn Xe.';
    const driveIds = lanes ? new Set([...lanes.robot, ...battery]) : null;
    const driven = (workflow.steps || []).filter((s) => !driveIds || driveIds.has(s.step_id));
    if (driven.some((s) => !(battery.has(s.step_id) && !driving.has(s.step_id)
      ? LANE_TYPES.battery : LANE_TYPES.robot).has(s.type))) {
      return 'Xe thật hiện hỗ trợ Di chuyển, Đi theo tuyến và Chờ. Đặt bước giao tiếp ở làn màn hình, hoặc nối SPEAK và SHOW vào nhánh pin yếu.';
    }
    if (driven.some((s) => s.type === 'MOVE' && !isChargerMove(s) && !s.params?.map_id)) return 'Bước MOVE cần gắn map. Hãy dùng bước Đi theo tuyến với tuyến lưu từ Khu vực robot làm việc.';
  }
  if (config.execution_mode === 'SCREEN') {
    const steps = workflow.steps || [];
    if (steps.some((step, index) => isGuestWaitingAd(step, steps) && !hasAdGuestSequence(steps, index))) {
      return 'Nối bước quảng cáo chờ khách tới Chào hỏi, Gợi ý hoặc Giao tiếp.';
    }
  }
  if (!['COUNT', 'CONTINUOUS'].includes(config.repeat_mode)) return 'Chọn chế độ lặp hợp lệ.';
  if (!Number.isInteger(config.repeat_count) || config.repeat_count < 1 || config.repeat_count > 1000) return 'Số vòng phải từ 1 đến 1000.';
  if (!Number.isInteger(config.interval_seconds) || config.interval_seconds < 0 || config.interval_seconds > 86400) return 'Thời gian nghỉ phải từ 0 đến 86400 giây.';
  if (!allowDraft && workflow.trigger_type === 'SCHEDULE' && !config.schedules.some((s) => s.enabled)) return 'Thêm ít nhất một lịch đang bật.';
  const slots = new Set();
  for (const schedule of config.schedules) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(schedule.time) || !schedule.days.length) return 'Mỗi lịch cần giờ hợp lệ và ít nhất một ngày trong tuần.';
    if (!schedule.enabled) continue;
    for (const day of schedule.days) {
      const key = `${schedule.timezone}:${day}:${schedule.time}`;
      if (slots.has(key)) return 'Các lịch đang bật không được trùng giờ, ngày và múi giờ.';
      slots.add(key);
    }
  }
  return '';
}

export function workflowName(workflow, language) {
  if (language !== 'VI') return workflow.name_en || workflow.name;
  return workflow.name_en
    ? workflow.name.replace(/^Workflow (\d+):/, 'Kịch bản $1:').replace(/\s*\((?:Room Service|Front Desk|Elevator)\)/g, '')
    : workflow.name;
}

const LEGACY_TEMPLATE_IDS = new Set([
  'wf-01-welcome', 'wf-02-recommend', 'wf-03-room-service', 'wf-04-call-staff', 'wf-05-feedback',
  'wf-06-idle-promo', 'wf-07-guide-tour', 'wf-08-wakeup', 'wf-09-dinner-guide', 'wf-10-low-battery',
]);

export function isLegacyWorkflowTemplate(workflow) {
  return LEGACY_TEMPLATE_IDS.has(workflow.id) && /^Workflow\s+\d+\s*:/i.test(workflow.name || '');
}

const STEP_LABELS = {
  MOVE: ['Move', 'Di chuyển'],
  GREET: ['Greet', 'Chào khách'],
  SPEAK: ['Speak', 'Phát lời thoại'],
  LISTEN: ['Listen', 'Lắng nghe'],
  SHOW: ['Show', 'Hiển thị'],
  COMMUNICATE: ['Converse', 'Trò chuyện'],
  RECOMMEND: ['Recommend', 'Gợi ý'],
  CREATE_REQUEST: ['Create request', 'Tạo yêu cầu'],
  FEEDBACK: ['Feedback', 'Đánh giá'],
  WAIT: ['Wait', 'Chờ'],
  CHOICE: ['Choice', 'Lựa chọn'],
  FOLLOW_ROUTE: ['Follow route', 'Đi theo tuyến'],
};

export function workflowStepLabel(type, language) {
  return STEP_LABELS[type]?.[language === 'VI' ? 1 : 0] || type;
}

export function executionSummary(workflow, language = 'VI') {
  const config = executionConfig(workflow.execution_config);
  const vi = language === 'VI';
  const rounds = config.repeat_mode === 'CONTINUOUS' || runsForever(workflow)
    ? (vi ? 'Lặp liên tục' : 'Continuous')
    : (vi ? `${config.repeat_count} vòng / lượt` : `${config.repeat_count} ${config.repeat_count === 1 ? 'round' : 'rounds'} per run`);
  const robot = config.execution_mode === 'ROBOT';
  const mode = robot ? (vi ? 'Xe thật' : 'Physical robot') : (vi ? 'Màn hình' : 'Screen');
  if (workflow.trigger_type !== 'SCHEDULE') return `${mode} · ${rounds}`;
  const enabled = config.schedules.filter((s) => s.enabled).length;
  const schedule = vi ? `${enabled} lịch bật` : `${enabled} enabled ${enabled === 1 ? 'schedule' : 'schedules'}`;
  const behavior = robot ? (vi ? 'Tự chạy khi backend hoạt động' : 'Runs while backend is online')
    : (vi ? 'Tự chạy khi mở màn hình Robot' : 'Runs while Robot screen is open');
  return `${mode} · ${rounds} · ${schedule} · ${behavior}`;
}
