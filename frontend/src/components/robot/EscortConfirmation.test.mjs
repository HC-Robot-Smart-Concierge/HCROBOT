import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { escortConfirmationPrompt, interpretEscortTurn } from '../../hooks/useRobotEscort';
import { EscortConfirmation } from './EscortConfirmation';

describe('escort confirmation', () => {
  it.each([
    [false, 'nhà vệ sinh', ['Xác nhận', 'Đúng rồi ạ'], ['Hủy', 'Thôi'],
      'Quý khách muốn em dẫn đến nhà vệ sinh phải không ạ? Vui lòng nói “xác nhận” để bắt đầu hoặc “hủy” để kết thúc.'],
    [true, 'the restroom', ['Confirm', 'Yes'], ['Cancel', 'No thanks'],
      'Would you like me to take you to the restroom? Please say “confirm” to start or “cancel” to finish.'],
  ])('uses voice confirmation without touch buttons for %s / %s', async (en, destination, confirms, cancels, message) => {
    expect(escortConfirmationPrompt({ en, name: destination })).toEqual({
      message, listen: true, activity: 'GUIDANCE_CONFIRMATION',
    });
    const html = renderToStaticMarkup(createElement(EscortConfirmation, { en, destination, listening: true }));
    expect(html).toContain(destination);
    expect(html).not.toContain('<button');
    expect(html).toContain(en ? 'Please say “confirm” to start or “cancel” to finish.' : 'Vui lòng nói “xác nhận” để bắt đầu hoặc “hủy” để kết thúc.');
    expect(html).not.toContain(en ? 'Tap a button' : 'Chạm một nút');
    const classify = vi.fn();
    for (const spoken of confirms) {
      expect(await interpretEscortTurn(spoken, { stage: 'confirm', destination }, classify)).toMatchObject({ reply: 'confirm' });
    }
    for (const spoken of cancels) {
      expect(await interpretEscortTurn(spoken, { stage: 'confirm', destination }, classify)).toMatchObject({ reply: 'cancel' });
    }
    expect(classify).not.toHaveBeenCalled();
  });
});
