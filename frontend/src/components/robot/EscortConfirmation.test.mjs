import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { escortConfirmationPrompt, interpretEscortTurn } from '../../hooks/useRobotEscort';
import { EscortConfirmation } from './EscortConfirmation';

describe('escort confirmation', () => {
  it.each([
    [false, 'nhà vệ sinh', 'Xác nhận', 'Hủy',
      'Quý khách muốn em dẫn đến nhà vệ sinh phải không ạ? Vui lòng nói “xác nhận” để bắt đầu hoặc “hủy” để kết thúc.'],
    [true, 'the restroom', 'Confirm', 'Cancel',
      'Would you like me to take you to the restroom? Please say “confirm” to start or “cancel” to finish.'],
  ])('matches the spoken prompt and both touch replies for %s / %s', async (en, destination, confirm, cancel, message) => {
    expect(escortConfirmationPrompt({ en, name: destination })).toEqual({
      message, listen: true, activity: 'GUIDANCE_CONFIRMATION',
    });
    const html = renderToStaticMarkup(createElement(EscortConfirmation, { en, destination, listening: true }));
    expect(html).toContain(destination);
    expect(html.match(/<button /g)).toHaveLength(2);
    const classify = vi.fn();
    for (const [label, reply] of [[confirm, 'confirm'], [cancel, 'cancel']]) {
      expect(html).toContain(`${label}</button>`);
      expect(await interpretEscortTurn(label, { stage: 'confirm', destination }, classify)).toMatchObject({ reply });
    }
    expect(classify).not.toHaveBeenCalled();
  });
});
