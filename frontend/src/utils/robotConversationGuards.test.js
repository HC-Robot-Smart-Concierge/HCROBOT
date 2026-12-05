import { describe, expect, it } from 'vitest';
import {
  blocksVoiceWayfinding,
  canDisplayWorkflowFeedback,
  hasFoodMenuIntent,
  shouldBlockChatForWorkflow,
} from './robotConversationGuards';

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
});
