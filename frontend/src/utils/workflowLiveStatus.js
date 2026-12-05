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
  GUIDANCE_STOPPING: 'Đang dừng dẫn đường',
  GUIDANCE_RETURNING: 'Đang quay lại tuyến',
  VIDEO_CALL: 'Đang kết nối lễ tân',
  FEEDBACK: 'Đang mời khách đánh giá',
  FAREWELL: 'Đang chào tạm biệt',
};
export const WORKFLOW_DEVICE_LABELS = {
  robot: 'Xe thật RC-001',
  kiosk: 'Màn hình robot',
  phone_test: 'Điện thoại thử',
};

export function currentConversationActivity({
  escortStatus, feedback, closing, videoCall, verifyingRoom, directions, serviceMenu, thinking, speaking, turn,
}) {
  if (escortStatus === 'RUNNING') return 'GUIDING';
  if (escortStatus === 'PENDING') return 'GUIDANCE_PENDING';
  if (escortStatus === 'CANCELLING') return 'GUIDANCE_STOPPING';
  if (escortStatus === 'RETURNING') return 'GUIDANCE_RETURNING';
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
  for (const [source, report] of Object.entries(devices || {})) {
    if (report?.workflow_id !== workflowId || report.status !== 'RUNNING' || !report.step_id) continue;
    (liveSteps[report.step_id] ??= []).push({ source, activity: report.conversation_activity });
  }
  return liveSteps;
}
