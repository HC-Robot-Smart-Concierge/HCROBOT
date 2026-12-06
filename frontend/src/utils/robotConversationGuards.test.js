import { describe, expect, it } from 'vitest';
import {
  blocksVoiceWayfinding,
  canDisplayWorkflowFeedback,
  hasActiveGuestInteractionOverlay,
  hasFoodMenuIntent,
  shouldBlockChatForWorkflow,
  shouldIgnoreGuestLeft,
  shouldRunLocalInputCheck,
} from './robotConversationGuards';
import { getNextSnapshotDelayMs } from '../hooks/usePiGuestFace';
import { resolveRobotPowerUrl } from '../hooks/useRobotBattery';

describe('guest conversation guards', () => {
  it.each(['Tôi là "ăn" cắp', 'Tôi muốn ăn cắp', 'Tôi là An', 'Muốn đi dạo'])('does not treat %s as a dining request', (text) => {
    expect(hasFoodMenuIntent(text)).toBe(false);
  });
  it.each(['Mở thực đơn', 'Tôi muốn ăn', 'Gọi hai tô phở', 'I want to order food'])('recognizes %s as dining', (text) => {
    expect(hasFoodMenuIntent(text)).toBe(true);
  });
  it('does not continue wayfinding on guarded or feedback responses', () => {
    expect(blocksVoiceWayfinding({ action: 'guest_input_blocked' })).toBe(true);
    expect(blocksVoiceWayfinding({ action: 'show_feedback' })).toBe(true);
    expect(blocksVoiceWayfinding({ trigger_menu: 'feedback' })).toBe(true);
  });

  it('blocks free-chat mic and fast-path on all non-chat workflow steps', () => {
    for (const type of ['FEEDBACK', 'CHOICE', 'LISTEN', 'SHOW', 'SPEAK', 'GREET', 'RECOMMEND', 'WAIT', 'CREATE_REQUEST', 'MOVE']) {
      expect(shouldBlockChatForWorkflow({
        isWorkflowRunning: true,
        activeStep: { step_id: `step-${type}`, type },
        isWorkflowGuestTalking: false,
      })).toBe(true);
    }
    expect(shouldBlockChatForWorkflow({
      isWorkflowRunning: true,
      activeStep: { step_id: 'talk-1', type: 'COMMUNICATE' },
      isWorkflowGuestTalking: true,
      isWorkflowClosing: false,
    })).toBe(false);
    expect(shouldBlockChatForWorkflow({
      isWorkflowRunning: true,
      activeStep: { step_id: 'talk-1', type: 'COMMUNICATE' },
      isWorkflowGuestTalking: true,
      isWorkflowClosing: true,
    })).toBe(true);
    expect(shouldBlockChatForWorkflow({ isWorkflowRunning: false })).toBe(false);
  });

  it('allows standalone FEEDBACK steps while respecting COMMUNICATE skip decisions', () => {
    const step = { step_id: 'fb-1', type: 'FEEDBACK' };
    const workflow = { id: 'wf-1' };
    expect(canDisplayWorkflowFeedback(step, workflow, null)).toBe(true);
    expect(canDisplayWorkflowFeedback(step, workflow, { workflowId: 'other-wf', approvedFeedbackStepId: null })).toBe(true);
    expect(canDisplayWorkflowFeedback(step, workflow, { workflowId: 'wf-1', approvedFeedbackStepId: null })).toBe(false);
    expect(canDisplayWorkflowFeedback(step, workflow, { workflowId: 'wf-1', approvedFeedbackStepId: 'fb-1' })).toBe(true);
  });

  it('runs local input-check only when a frontend handler consumes the utterance without /chat', () => {
    expect(shouldRunLocalInputCheck({ isWorkflowGuestTalking: true, workflowEndIntent: null })).toBe(false);
    expect(shouldRunLocalInputCheck({ isWorkflowGuestTalking: true, workflowEndIntent: 'done' })).toBe(true);
    expect(shouldRunLocalInputCheck({ isWorkflowGuestTalking: true, workflowEndIntent: 'feedback' })).toBe(true);
    expect(shouldRunLocalInputCheck({ hasTaxiFlow: true })).toBe(true);
    expect(shouldRunLocalInputCheck({ isTaxiVoiceDismiss: true })).toBe(true);
    expect(shouldRunLocalInputCheck({ isUnhappyAssistanceOpen: true })).toBe(true);
    expect(shouldRunLocalInputCheck({})).toBe(false);
  });

  it('paces Pi camera snapshot polling and backs off exponentially on errors', () => {
    expect(getNextSnapshotDelayMs({ ok: true, present: false })).toBe(1000);
    expect(getNextSnapshotDelayMs({ ok: true, present: true })).toBe(1500);
    expect(getNextSnapshotDelayMs({ hidden: true })).toBe(3000);
    expect(getNextSnapshotDelayMs({ ok: false, consecutiveErrors: 1 })).toBe(2000);
    expect(getNextSnapshotDelayMs({ ok: false, consecutiveErrors: 2 })).toBe(4000);
    expect(getNextSnapshotDelayMs({ ok: false, consecutiveErrors: 3 })).toBe(8000);
    expect(getNextSnapshotDelayMs({ ok: false, consecutiveErrors: 5 })).toBe(10000);
  });

  it('routes battery polling through same-origin HTTPS proxy on workers.dev', () => {
    expect(resolveRobotPowerUrl('https:')).toBe('/api/v1/operations/robot/power');
    expect(resolveRobotPowerUrl('http:')).toMatch(/^http:\/\/.+:8000\/api\/v1\/system\/power$/);
  });

  it('suppresses ads and ignores camera guest-left while video call, escort, or service modals are active', () => {
    expect(hasActiveGuestInteractionOverlay({})).toBe(false);
    expect(hasActiveGuestInteractionOverlay({ isVideoCallOpen: true })).toBe(true);
    expect(hasActiveGuestInteractionOverlay({ escortInProgress: true })).toBe(true);
    expect(hasActiveGuestInteractionOverlay({ activeMenuType: 'food' })).toBe(true);
    expect(hasActiveGuestInteractionOverlay({ isFeedbackModalOpen: true })).toBe(true);
    expect(hasActiveGuestInteractionOverlay({ isTaxiModalOpen: true })).toBe(true);

    // Guest steps out of camera frame during a live staff call -> must NOT reset session or show ads.
    expect(shouldIgnoreGuestLeft({ isVideoCallOpen: true })).toBe(true);
    expect(shouldIgnoreGuestLeft({ escortInProgress: true })).toBe(true);
    expect(shouldIgnoreGuestLeft({ isFeedbackModalOpen: true })).toBe(true);
    expect(shouldIgnoreGuestLeft({ isWorkflowRunning: true })).toBe(true);
    expect(shouldIgnoreGuestLeft({})).toBe(false);
  });
});
