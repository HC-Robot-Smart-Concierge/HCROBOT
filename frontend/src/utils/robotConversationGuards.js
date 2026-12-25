export const isTaxiAction = (action) => ['taxi', 'book_taxi', 'taxi_booking'].includes(action);

export function hasFoodMenuIntent(text) {
  const words = String(text || '').toLowerCase().normalize('NFD')
    .replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, ' ');
  if (/\b(?:an cap|an trom)\b/.test(words)) return false;
  return /\b(?:dat mon|goi mon|chon mon|thuc don|menu|do an|mon an|muon an|muon uong|dat do an|food|meal|dish|pizza|com|pho)\b/.test(words);
}

const SERVICE_ACTIONS = new Set([
  'room_service', 'housekeeping', 'laundry', 'maintenance', 'bellman',
  'open_maintenance_menu', 'open_bellman_menu', 'open_food_menu', 'open_room_service_menu',
  'query_order_status', 'show_feedback',
]);
const SERVICE_MENUS = new Set(['maintenance', 'bellman', 'food_menu', 'room_service', 'feedback']);

export function blocksVoiceWayfinding(response) {
  const pendingAction = response.pending_service_action;
  return Boolean(response.catalog_match) || response.action === 'guest_input_blocked' || SERVICE_ACTIONS.has(response.action) || isTaxiAction(response.action)
    || SERVICE_MENUS.has(response.trigger_menu) || Boolean(response.require_room_pin)
    || Boolean(pendingAction && pendingAction !== 'show_map');
}

export function canOpenVoiceVideoCall(response, taxiInProgress = false) {
  return Boolean(response?.trigger_video_call)
    && !taxiInProgress
    && !isTaxiAction(response?.action)
    && !isTaxiAction(response?.pending_service_action);
}

// A room number or a sentence merely containing "có / gọi / help" is not consent.
// This is used only for the answer to the optional emotion-assistance question.
export function assistanceReplyIntent(text) {
  const reply = String(text || '').normalize('NFC').trim().toLowerCase().replace(/[.!?,]+$/g, '');
  if (/^(?:không(?: cần)?(?: gọi)?(?: nữa)?(?: ạ)?|thôi|hủy|tự làm|tự xử lý|no(?: thanks)?|cancel|dismiss)$/.test(reply)) return 'dismiss';
  if (/^(?:có(?: ạ)?|vâng(?: ạ)?|dạ(?: vâng)?|đồng ý|yes(?: please)?|please do|gọi (?:giúp|giùm)(?: tôi| mình| em)?|gọi (?:cho )?nhân viên(?: giúp tôi)?|call (?:the )?staff(?: please)?)$/.test(reply)) return 'confirm';
  return null;
}

/**
 * Single source of truth: returns true when an active workflow owns voice/screen
 * and free-chat mic + fast-path processing must be blocked.
 */
export function shouldBlockChatForWorkflow({
  isWorkflowRunning = false,
  activeStep = null,
  isWorkflowGuestTalking = false,
  isWorkflowClosing = false,
  requestPhase = null,
} = {}) {
  if (!isWorkflowRunning) return false;
  if (isWorkflowClosing || Boolean(requestPhase)) return true;
  if (!activeStep) return true;
  return !isWorkflowGuestTalking;
}

/**
 * Allows standalone/directly wired FEEDBACK steps to run and render, while preserving
 * the COMMUNICATE -> SKIP_FEEDBACK gate when exiting a talk step in the same workflow.
 */
export function canDisplayWorkflowFeedback(step, workflow, talkState) {
  if (!step) return false;
  if (!talkState || !workflow?.id || talkState.workflowId !== workflow.id) {
    return true;
  }
  return talkState.approvedFeedbackStepId === step.step_id;
}

/**
 * Only run the pre-check /input-check round-trip when a frontend local handler will consume
 * speech without calling /api/v1/ai/chat (which already enforces screen_guest_turn on backend).
 */
export function shouldRunLocalInputCheck({
  hasTaxiFlow = false,
  isTaxiVoiceDismiss = false,
  isUnhappyAssistanceOpen = false,
  isWorkflowGuestTalking = false,
  workflowEndIntent = null,
} = {}) {
  return Boolean(
    hasTaxiFlow ||
    isTaxiVoiceDismiss ||
    isUnhappyAssistanceOpen ||
    (isWorkflowGuestTalking && workflowEndIntent)
  );
}

/**
 * Single source of truth: returns true while the guest is actively using any modal/call/escort
 * feature so camera guest-left events, standby timers, or ad players never preempt them.
 */
export function hasActiveGuestInteractionOverlay({
  isVideoCallOpen = false,
  escortInProgress = false,
  isPinModalOpen = false,
  isTaxiModalOpen = false,
  taxiFlowStage = null,
  activeMenuType = null,
  isFacilitiesModalOpen = false,
  isRoomPickerOpen = false,
  isFeedbackModalOpen = false,
  isFeedbackPending = false,
  isUnhappyAssistanceOpen = false,
} = {}) {
  return Boolean(
    isVideoCallOpen ||
    escortInProgress ||
    isPinModalOpen ||
    isTaxiModalOpen ||
    taxiFlowStage ||
    activeMenuType ||
    isFacilitiesModalOpen ||
    isRoomPickerOpen ||
    isFeedbackModalOpen ||
    isFeedbackPending ||
    isUnhappyAssistanceOpen
  );
}

/**
 * Returns true when camera "guest left" signals must be ignored to avoid cutting off an active
 * call, service modal, escort, speech turn, or workflow step.
 */
export function shouldIgnoreGuestLeft({
  isSpeaking = false,
  isSpeechActive = false,
  isProcessing = false,
  hasAiResponseText = false,
  isRouteGuidance = false,
  isWorkflowRunning = false,
  ...overlayState
} = {}) {
  return Boolean(
    isSpeaking ||
    isSpeechActive ||
    isProcessing ||
    hasAiResponseText ||
    isRouteGuidance ||
    isWorkflowRunning ||
    hasActiveGuestInteractionOverlay(overlayState)
  );
}
