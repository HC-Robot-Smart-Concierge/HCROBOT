export const CONVERSATION_ACTIVITY_LABELS = {
  LISTENING: 'Đang chờ khách nói',
  THINKING: 'Đang xử lý câu hỏi',
  RESPONDING: 'Đang trả lời',
  RECOMMENDING: 'Đang gợi ý tiện ích hoặc dịch vụ',
  VERIFYING_ROOM: 'Đang chờ xác thực phòng',
  REQUESTING: 'Đang xử lý yêu cầu dịch vụ',
  REQUEST_SENT: 'Đã gửi yêu cầu dịch vụ',
  REQUEST_FAILED: 'Chưa gửi được yêu cầu dịch vụ',
  DIRECTIONS: 'Đang chỉ đường',
  GUIDANCE_CONFIRMATION: 'Đang chờ xác nhận dẫn đường',
  GUIDANCE_PENDING: 'Đang chuẩn bị dẫn đường',
  GUIDING: 'Đang dẫn đường',
  GUIDANCE_ARRIVED: 'Đã đến nơi',
  GUIDANCE_WAITING_RETURN: 'Đang chờ khách chọn điểm tiếp theo',
  GUIDANCE_STOPPING: 'Đang dừng dẫn đường',
  GUIDANCE_RETURNING: 'Đang quay lại tuyến',
  VIDEO_CALL: 'Đang kết nối lễ tân',
  FEEDBACK: 'Đang mời khách đánh giá',
  FAREWELL: 'Đang chào tạm biệt',
};

const CONVERSATION_ACTIVITY_LABELS_EN = {
  LISTENING: 'Listening for guest',
  THINKING: 'Processing question',
  RESPONDING: 'Responding',
  RECOMMENDING: 'Recommending facilities or services',
  VERIFYING_ROOM: 'Waiting for room verification',
  REQUESTING: 'Handling service request',
  REQUEST_SENT: 'Service request sent',
  REQUEST_FAILED: 'Failed to send service request',
  DIRECTIONS: 'Giving directions',
  GUIDANCE_CONFIRMATION: 'Waiting to confirm escort',
  GUIDANCE_PENDING: 'Preparing to escort',
  GUIDING: 'Escorting guest',
  GUIDANCE_ARRIVED: 'Arrived',
  GUIDANCE_WAITING_RETURN: 'Waiting for the next destination',
  GUIDANCE_STOPPING: 'Stopping escort',
  GUIDANCE_RETURNING: 'Returning to route',
  VIDEO_CALL: 'Connecting to reception',
  FEEDBACK: 'Requesting guest feedback',
  FAREWELL: 'Saying goodbye',
};

export const WORKFLOW_DEVICE_LABELS = {
  robot: 'Xe thật',
  kiosk: 'Màn hình robot',
};

const WORKFLOW_DEVICE_LABELS_EN = {
  robot: 'Physical robot',
  kiosk: 'Robot screen',
};

export function conversationActivityLabel(activity, language = 'VI') {
  if (!activity) return null;
  return language === 'EN'
    ? (CONVERSATION_ACTIVITY_LABELS_EN[activity] || null)
    : (CONVERSATION_ACTIVITY_LABELS[activity] || null);
}

export function workflowDeviceLabel(deviceKey, language = 'VI', robotId = null) {
  const base = language === 'EN'
    ? (WORKFLOW_DEVICE_LABELS_EN[deviceKey] || 'Robot')
    : (WORKFLOW_DEVICE_LABELS[deviceKey] || 'Robot');
  if (deviceKey === 'robot' && robotId) {
    return `${base} ${robotId}`;
  }
  return base;
}

export function currentConversationActivity({
  escortStatus, feedback, closing, videoCall, verifyingRoom, directions, serviceMenu, thinking, speaking, turn,
}) {
  if (escortStatus === 'RUNNING') return 'GUIDING';
  if (escortStatus === 'PENDING') return 'GUIDANCE_PENDING';
  if (escortStatus === 'ARRIVED') return 'GUIDANCE_ARRIVED';
  if (escortStatus === 'WAITING_RETURN') return turn === 'GUIDANCE_CONFIRMATION' ? turn : 'GUIDANCE_WAITING_RETURN';
  if (escortStatus === 'CANCELLING') return 'GUIDANCE_STOPPING';
  if (escortStatus === 'RETURNING') return 'GUIDANCE_RETURNING';
  if (turn === 'GUIDANCE_PENDING') return 'GUIDANCE_PENDING';
  if (feedback) return 'FEEDBACK';
  if (closing) return 'FAREWELL';
  if (videoCall) return 'VIDEO_CALL';
  if (verifyingRoom) return 'VERIFYING_ROOM';
  if (directions) return 'DIRECTIONS';
  if (serviceMenu) return 'REQUESTING';
  if (thinking && turn !== 'REQUESTING') return 'THINKING';
  if (turn === 'RECOMMENDING' && speaking) return turn;
  if (turn && turn !== 'RECOMMENDING') return turn;
  if (speaking) return 'RESPONDING';
  return 'LISTENING';
}

export function liveStepsForWorkflow(devices, workflowId) {
  const liveSteps = Object.create(null);
  if (!workflowId) return liveSteps;
  for (const source of Object.keys(WORKFLOW_DEVICE_LABELS)) {
    const report = devices?.[source];
    if (report?.workflow_id !== workflowId || report.status !== 'RUNNING' || !report.step_id) continue;
    (liveSteps[report.step_id] ??= []).push({ source, activity: report.conversation_activity });
  }
  return liveSteps;
}
