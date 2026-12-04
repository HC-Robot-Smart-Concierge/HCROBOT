import { describe, expect, it } from 'vitest';
import { blocksVoiceWayfinding, hasFoodMenuIntent } from './robotConversationGuards';

describe('guest conversation guards', () => {
  it.each(['Tôi là "ăn" cắp', 'Tôi muốn ăn cắp', 'Tôi là An', 'Muốn đi dạo'])('does not treat %s as a dining request', (text) => {
    expect(hasFoodMenuIntent(text)).toBe(false);
  });
  it.each(['Mở thực đơn', 'Tôi muốn ăn', 'Gọi hai tô phở', 'I want to order food'])('recognizes %s as dining', (text) => {
    expect(hasFoodMenuIntent(text)).toBe(true);
  });
  it('does not continue wayfinding on a guarded response', () => {
    expect(blocksVoiceWayfinding({ action: 'guest_input_blocked' })).toBe(true);
  });
});
