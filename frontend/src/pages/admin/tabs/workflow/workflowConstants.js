import { Move, Smile, Volume2, Monitor, Mic, Sliders, Send, Star, MessagesSquare, GitBranch, Clock } from 'lucide-react';

/**
 * Standard Otto Step Types for Hotel Concierge Robot
 */
export const OTTO_STEP_TYPES = [
  {
    type: 'MOVE',
    label: 'MOVE (Di chuyển vị trí)',
    desc: 'Robot di chuyển tự hành đến điểm mốc Waypoint hoặc tọa độ quy định',
    defaultParams: {
      from_waypoint: 'CURRENT',
      from_waypoint_name: 'Vị trí hiện tại của Robot',
      target_waypoint_id: 'FRONT_DESK',
      target_value: 'FRONT_DESK',
      waypoint_name: 'Trước Quầy Lễ Tân (Front Desk)',
      target_x: 11.44,
      target_y: 2.8,
      speed: 0.35,
      timeout_sec: 30,
    },
  },
  {
    type: 'GREET',
    label: 'GREET (Chào hỏi & Biểu cảm)',
    desc: 'Chủ động chào khách bằng giọng nói, biểu cảm khuôn mặt mỉm cười & đèn LED',
    defaultParams: {
      greeting_text: 'Xin chào quý khách! Welcome to our hotel.',
      face_expression: 'HAPPY_SMILE',
      led_color: 'CYAN',
      enable_language_picker: true,
    },
  },
  {
    type: 'COMMUNICATE',
    label: 'COMMUNICATE (Giao tiếp & Đối thoại 2 chiều)',
    desc: 'Đối thoại AI hai chiều (Nói & Nghe). Tự động kết thúc sau 30s im lặng hoặc khi khách chào tạm biệt.',
    defaultParams: {
      initial_prompt: 'Dạ em chào quý khách! Em có thể hỗ trợ gì cho quý khách hôm nay ạ?',
      silence_timeout_sec: 30,
      input_source: 'BOTH',
      ai_agent_enabled: true,
      voice_speed: 1.0,
      language: 'vi-VN',
      prompt_hint: 'Quý khách vui lòng nói yêu cầu hoặc chạm màn hình...',
    },
  },
  {
    type: 'SHOW',
    label: 'SHOW (Hiển thị nội dung màn hình)',
    desc: 'Chỉ đường & mã QR di động, thực đơn ẩm thực đặt món, tiện ích cơ sở vật chất, video/poster quảng cáo',
    defaultParams: {
      screen_mode: 'SERVICES_GRID',
      destination_key: 'infinity_pool',
      display_banner: 'Dịch vụ nghỉ dưỡng 5 sao & Ẩm thực thượng hạng',
      slide_duration_sec: 10,
      speech_text: '',
      media_url: '',
    },
  },
  {
    type: 'SPEAK',
    label: 'SPEAK (Phát lời)',
    desc: 'Đọc nội dung đã cấu hình, ví dụ lời cảm ơn hoặc chào tạm biệt',
    defaultParams: {
      speech_text: 'Em là Robot Concierge. Em có thể giúp quý khách kiểm tra tiện ích và đặt dịch vụ.',
      voice_speed: 1.0,
      language: 'vi-VN',
    },
  },
  {
    type: 'LISTEN',
    label: 'LISTEN (Lắng nghe & Ghi nhận - Kế thừa)',
    desc: 'Chờ khách nói qua micro hoặc chạm nút chọn trên màn hình cảm ứng (Khuyến nghị dùng COMMUNICATE)',
    defaultParams: {
      input_mode: 'VOICE_AND_TOUCH',
      timeout_sec: 15,
      prompt_hint: 'Quý khách vui lòng chạm màn hình hoặc nói yêu cầu...',
    },
  },
  {
    type: 'RECOMMEND',
    label: 'RECOMMEND (Gợi ý thông minh)',
    desc: 'Xử lý logic tự động đề xuất món ăn, dịch vụ spa hoặc điểm tham quan',
    defaultParams: {
      recommend_category: 'DINING_AND_SPA',
      ai_suggestion: true,
      highlight_item: 'Set Trà Chiều & Dịch Vụ Spa Tầng 3',
    },
  },
  {
    type: 'CREATE_REQUEST',
    label: 'CREATE_REQUEST (Khởi tạo yêu cầu dịch vụ)',
    desc: 'Khách xác nhận và gửi phiếu dịch vụ thật tới bộ phận tương ứng (Phục vụ phòng, Bếp, Lễ tân, Bellman, Kỹ thuật, Taxi, Concierge)',
    defaultParams: {
      target_department: 'Room_Service',
      room_source: 'verified_guest',
      fallback_staff: true,
    },
  },
  {
    type: 'FEEDBACK',
    label: 'FEEDBACK (Thu thập đánh giá)',
    desc: 'Hiện màn hình chấm điểm 1 - 5 sao để đo lường mức độ hài lòng của khách',
    defaultParams: {
      survey_type: '5_STAR_RATING',
      question_text: 'Quý khách có hài lòng với sự phục vụ của Robot không?',
      thank_you_message: 'Cảm ơn quý khách đã đánh giá! Chúc quý khách kỳ nghỉ vui vẻ.',
    },
  },
  {
    type: 'CHOICE',
    label: 'CHOICE (Chờ khách chọn & rẽ nhánh)',
    desc: 'Hiện các nút lựa chọn, nghe khách nói tên lựa chọn và chuyển tới bước tương ứng; có nhánh riêng khi hết giờ hoặc khách hủy',
    defaultParams: {
      prompt: 'Quý khách muốn em hỗ trợ theo cách nào ạ?',
      timeout_sec: 30,
      options: [
        { id: 'option-1', label: 'Lựa chọn 1', keywords: [], next_step_id: '' },
        { id: 'option-2', label: 'Lựa chọn 2', keywords: [], next_step_id: '' },
      ],
      timeout_next_step_id: 'END',
      cancel_next_step_id: 'END',
    },
  },
  {
    type: 'FOLLOW_ROUTE',
    label: 'Đi theo tuyến (FOLLOW_ROUTE)',
    desc: 'Chạy tuyến đã gán cho bản đồ của lượt chạy',
    defaultParams: {},
  },
  {
    type: 'WAIT', label: 'Chờ (WAIT)', desc: 'Dừng tại điểm hiện tại trong thời gian cấu hình',
    defaultParams: { duration_sec: 5 },
  },
];

const LEGACY_STEP_TYPES = new Set(['CREATE_REQUEST', 'CHOICE', 'LISTEN']);
export const ADDABLE_OTTO_STEP_TYPES = OTTO_STEP_TYPES.filter(({ type }) => !LEGACY_STEP_TYPES.has(type));

const STEP_TYPE_EN = {
  MOVE: {
    label: 'MOVE (Navigate to waypoint)',
    desc: 'Autonomously navigate to a configured waypoint or map coordinates',
  },
  GREET: {
    label: 'GREET (Greeting & Expression)',
    desc: 'Proactively greet guests with voice, smiling face expression, and LED light',
  },
  COMMUNICATE: {
    label: 'COMMUNICATE (Two-way AI Dialogue)',
    desc: 'Two-way AI conversation (speak & listen). Automatically ends after silence timeout or farewell.',
  },
  SHOW: {
    label: 'SHOW (Display screen content)',
    desc: 'Wayfinding & mobile QR code, dining menu, hotel facilities, or promotional media',
  },
  SPEAK: {
    label: 'SPEAK (Voice announcement)',
    desc: 'Speak configured text such as thank-you messages or announcements',
  },
  LISTEN: {
    label: 'LISTEN (Voice & Touch - Legacy)',
    desc: 'Wait for guest voice or touch input (COMMUNICATE is recommended)',
  },
  RECOMMEND: {
    label: 'RECOMMEND (Smart recommendations)',
    desc: 'Automatically suggest dining items, spa services, or local attractions',
  },
  CREATE_REQUEST: {
    label: 'CREATE_REQUEST (Create service ticket)',
    desc: 'Confirm and submit a service ticket to the assigned hotel department',
  },
  FEEDBACK: {
    label: 'FEEDBACK (Collect guest rating)',
    desc: 'Display a 1-5 star satisfaction survey screen for guests',
  },
  CHOICE: {
    label: 'CHOICE (Guest choice & branching)',
    desc: 'Show choice buttons, listen for voice selection, and branch to matching steps',
  },
  FOLLOW_ROUTE: {
    label: 'FOLLOW_ROUTE (Follow map route)',
    desc: 'Run the route assigned to the selected physical map',
  },
  WAIT: {
    label: 'WAIT (Pause)',
    desc: 'Stay at the current position for a configured duration',
  },
};

export function stepTypeLabel(type, language = 'VI') {
  if (language === 'EN' && STEP_TYPE_EN[type]) return STEP_TYPE_EN[type].label;
  return OTTO_STEP_TYPES.find((item) => item.type === type)?.label || type;
}

export function stepTypeDescription(type, language = 'VI') {
  if (language === 'EN' && STEP_TYPE_EN[type]) return STEP_TYPE_EN[type].desc;
  return OTTO_STEP_TYPES.find((item) => item.type === type)?.desc || '';
}

export function displayStepTitle(step, language = 'VI') {
  const raw = (step?.title || '').replace(/^\d+\.\s*/, '').trim();
  if (!raw) return stepTypeLabel(step?.type || '', language);
  const def = OTTO_STEP_TYPES.find((item) => item.type === step?.type);
  if (def && (raw === def.label || raw === STEP_TYPE_EN[step.type]?.label)) {
    return stepTypeLabel(step.type, language);
  }
  if (raw === 'Về trạm sạc gần nhất' && language === 'EN') return 'Go to nearest charger';
  return raw;
}

/**
 * Clean Neutral Palette Definitions for Otto Steps (Minimalist Slate / Stone)
 */
export const STEP_SCRATCH_THEMES = {
  WAIT: { label: 'Wait', bg: '#ffffff', border: '#cbd5e1', accent: '#334155', icon: Clock },
  MOVE: { label: 'Motion', bg: '#ffffff', border: '#cbd5e1', accent: '#334155', icon: Move },
  FOLLOW_ROUTE: { label: 'Route', bg: '#ffffff', border: '#67e8f9', accent: '#0e7490', icon: Move },
  GREET: { label: 'Looks', bg: '#ffffff', border: '#cbd5e1', accent: '#475569', icon: Smile },
  COMMUNICATE: { label: 'Converse', bg: '#ffffff', border: '#38bdf8', accent: '#0284c7', icon: MessagesSquare },
  SHOW: { label: 'Display', bg: '#ffffff', border: '#cbd5e1', accent: '#334155', icon: Monitor },
  SPEAK: { label: 'Voice', bg: '#ffffff', border: '#cbd5e1', accent: '#475569', icon: Volume2 },
  LISTEN: { label: 'Sensing', bg: '#ffffff', border: '#cbd5e1', accent: '#475569', icon: Mic },
  RECOMMEND: { label: 'Logic', bg: '#ffffff', border: '#cbd5e1', accent: '#334155', icon: Sliders },
  CREATE_REQUEST: { label: 'Dispatch', bg: '#ffffff', border: '#cbd5e1', accent: '#475569', icon: Send },
  FEEDBACK: { label: 'Feedback', bg: '#ffffff', border: '#cbd5e1', accent: '#334155', icon: Star },
  CHOICE: { label: 'Branch', bg: '#ffffff', border: '#fcd34d', accent: '#b45309', icon: GitBranch },
};

/**
 * Danh sách các điểm đến tiện ích chỉ đường đồng bộ với FloorMap và Kiosk
 */
export const WAYFINDING_DESTINATIONS = [
  { key: 'infinity_pool', name: 'Hồ Bơi Vô Cực (Tầng 5)', floorLevel: 'TẦNG 5', category: 'Thư giãn' },
  { key: 'restaurant', name: 'Nhà Hàng & Quầy Nhận Món (Tầng 2)', floorLevel: 'TẦNG 2', category: 'Ẩm thực' },
  { key: 'spa', name: 'Thảo Mộc Spa & Massage (Tầng 5)', floorLevel: 'TẦNG 5', category: 'Chăm sóc sức khỏe' },
  { key: 'gym', name: 'Fitness & Gym Center (Tầng 5)', floorLevel: 'TẦNG 5', category: 'Thể thao' },
  { key: 'rooftop_coffee', name: 'Rooftop Coffee & Bar (Tầng 6)', floorLevel: 'TẦNG 6', category: 'Cafe sân thượng' },
  { key: 'reception', name: 'Quầy Lễ Tân (Tầng Trệt)', floorLevel: 'TẦNG TRỆT', category: 'Tiếp tân' },
  { key: 'restroom_f2', name: 'Nhà Vệ Sinh (Tầng 2)', floorLevel: 'TẦNG 2', category: 'Vệ sinh' },
  { key: 'parking_car', name: 'Bãi Đỗ Xe Ô Tô (Hầm B2)', floorLevel: 'HẦM B2', category: 'Bãi xe' },
  { key: 'gift_shop', name: 'Cửa Hàng Lưu Niệm (Tầng 6)', floorLevel: 'TẦNG 6', category: 'Mua sắm' },
];

