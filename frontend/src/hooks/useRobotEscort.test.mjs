import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import {
  escortIntent,
  guidanceLookup,
  useRobotEscort,
  escortReplyIntent,
  interpretEscortTurn,
  resolveEscortSpeechLines,
  shouldAnnounceEscortStatus,
} from './useRobotEscort';

describe('automatic guidance on the active robot map', () => {
  it.each([
    ['Nhà vệ sinh ở đâu?', 'nha ve sinh'],
    ['Thang máy ở đâu?', 'thang may'],
    ['Thang máy', 'thang may'],
    ['Nhà vệ sinh', 'nha ve sinh'],
    ['Đưa tôi tới thang máy A', 'thang may a'],
    ['Tôi muốn đến nhà hàng', 'nha hang'],
    ['Sofa ở đâu?', 'sofa'],
  ])('looks up %s without forcing the ground floor', (query, destination) => {
    expect(guidanceLookup(escortIntent(query))).toEqual({ destination });
  });

  it('respects explicit map requests and ordinary destination floors', () => {
    expect(guidanceLookup(escortIntent('Dẫn tôi tới thang máy A'), { name: 'Thang máy' }, true)).toBeNull();
    expect(guidanceLookup(escortIntent('Cho xem bản đồ đến nhà hàng'), { name: 'Nhà hàng' }, true)).toBeNull();
    expect(guidanceLookup(escortIntent('Dẫn tôi đến nhà hàng tầng 3'))).toEqual({ destination: 'nha hang', floor: 3 });
  });

  it.each([
    ['CONFIRM', 'confirm'],
    ['NO_MATCH', 'request'],
    ['UNAVAILABLE', 'request'],
    ['AMBIGUOUS', 'destination'],
  ])('handles %s without starting the motors', async (status, stage) => {
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({
      status, confirmation: 'test', name: 'Sofa', names: ['Sofa A', 'Sofa B'],
    }) }));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('window', new EventTarget());
    let escort, view, result;
    function Kiosk() {
      escort = useRobotEscort(true, 'test', vi.fn(), vi.fn(), 'test-map');
      return null;
    }
    try {
      await act(async () => { view = create(createElement(Kiosk)); });
      const text = 'Sofa ở đâu?';
      const intent = escortIntent(text);
      await act(async () => {
        result = await escort.consume(text, { intent, destinationLookup: guidanceLookup(intent), en: false });
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0][0]).toMatch(/\/resolve$/);
      expect(escort.context().stage).toBe(stage);
      if (stage === 'request') expect(result).toBeNull();
      else expect(result.listen).toBe(true);
    } finally {
      act(() => view?.unmount());
      vi.unstubAllGlobals();
    }
  });
});

describe('guest escort conversation', () => {
  it.each(['Mình đi thôi', 'Ok em', 'Ừ', 'Đúng rồi ạ', 'Đi luôn đi nhé', 'Go ahead', 'Yes please'])(
    'only accepts "%s" after asking about a specific trip', text => {
      expect(escortReplyIntent(text, { pending: true })).toBe('confirm');
      expect(escortReplyIntent(text, { active: true })).toBeNull();
      expect(escortReplyIntent(text)).toBeNull();
    },
  );
  it.each(['Dừng', 'Dừng lại', 'Không cần nữa ạ', 'Thôi', 'Cancel'])('honors %s without waiting for AI', async text => {
    const classify = vi.fn();
    expect((await interpretEscortTurn(text, { stage: 'confirm' }, classify)).reply).toBe('cancel');
    expect(classify).not.toHaveBeenCalled();
  });
  it('uses the previous question to distinguish going together from consent', async () => {
    const classify = vi.fn().mockResolvedValueOnce({ intent: 'escort' }).mockResolvedValueOnce({ intent: 'confirm' });
    const context = { stage: 'choice', destination: 'thang máy' };
    const text = 'Mình theo sau bạn nha';
    expect((await interpretEscortTurn(text, context, classify)).mode).toBe('escort');
    expect(classify).toHaveBeenCalledWith('interpret', { text, ...context }, expect.anything());
    const confirmed = await interpretEscortTurn(text, { ...context, stage: 'confirm' }, classify);
    expect(confirmed.reply).toBe('confirm');
  });
  it('asks again if the map vs escort answer is ambiguous', async () => {
    const reply = await interpretEscortTurn('Ừ', { stage: 'choice', destination: 'Sofa' }, async () => ({ intent: 'unclear' }));
    expect(reply.clarify).toBe('choice');
    expect(reply.reply).toBeUndefined();
    const yes = await interpretEscortTurn('Đúng', { stage: 'choice', destination: 'Sofa' }, async () => ({ intent: 'unclear' }));
    expect(yes.clarify).toBe('choice');
  });
  it('interprets a change of place as a fresh request even when it starts with yes', async () => {
    const result = await interpretEscortTurn('Ừ, nhưng cho tôi qua sofa trước', { stage: 'confirm', destination: 'WC' },
      async () => ({ intent: 'escort', destination: 'sofa' }));
    expect(result.lookup).toEqual({ destination: 'sofa' });
    expect(result.reply).toBeUndefined();
  });
  it('can ask for another destination and then accept its name alone', async () => {
    const classify = vi.fn().mockResolvedValueOnce({ intent: 'escort' }).mockResolvedValueOnce({ intent: 'escort', destination: 'Nhà vệ sinh' });
    expect((await interpretEscortTurn('Vẫn còn một chỗ', { stage: 'arrival' }, classify)).askDestination).toBe(true);
    const next = await interpretEscortTurn('Nhà vệ sinh', { stage: 'destination' }, classify);
    expect(next.lookup.destination).toBe('nha ve sinh');
    expect(next.requestsEscort).toBe(true);
  });
  it.each([
    'Không còn gì hỗ trợ',
    'Không cần hỗ trợ gì nữa ạ',
    'Không có gì nữa đâu, cảm ơn em',
    'Hết rồi ạ',
    'No further assistance, thanks',
    "Nothing else, that's all",
  ])('immediately finishes arrival wait and returns to route when guest says "%s"', async (text) => {
    const classify = vi.fn();
    expect((await interpretEscortTurn(text, { stage: 'arrival' }, classify)).reply).toBe('cancel');
    expect(classify).not.toHaveBeenCalled();
  });
  it('preserves natural requests and safe clarification when AI is unavailable', async () => {
    const offline = async () => { throw new Error('offline'); };
    const turn = await interpretEscortTurn('Bây giờ tôi muốn ghé qua sofa', { stage: 'request' }, offline);
    expect(turn.lookup).toEqual({ destination: 'sofa' });
    expect((await interpretEscortTurn('Tôi tự đi', { stage: 'choice' }, offline)).mode).toBe('map');
    expect((await interpretEscortTurn('Ừ nhưng đợi chút', { stage: 'confirm' }, offline)).clarify).toBe('confirm');
    expect((await interpretEscortTurn('Được không?', { stage: 'confirm' }, offline)).reply).toBeUndefined();
  });
  it('separates đúng (confirm) from dừng (cancel) after diacritic folding', () => {
    expect(escortReplyIntent('Đúng', { pending: true })).toBe('confirm');
    expect(escortReplyIntent('Đúng rồi ạ', { pending: true })).toBe('confirm');
    expect(escortReplyIntent('Dừng', { pending: true })).toBe('cancel');
    expect(escortReplyIntent('Dừng lại', { active: true })).toBe('cancel');
  });
  it('resolves fallback arrival and goodbye lines safely when active.lines is missing', () => {
    const viLines = resolveEscortSpeechLines({ name: 'Nhà vệ sinh', en: false });
    expect(viLines.arrival).toContain('Nhà vệ sinh');
    expect(viLines.goodbye).toBeTruthy();

    const enLines = resolveEscortSpeechLines({ name: 'the restroom', en: true });
    expect(enLines.arrival).toContain('the restroom');
    expect(enLines.goodbye).toBeTruthy();

    const custom = resolveEscortSpeechLines({
      name: 'Thang máy',
      en: false,
      lines: { escort_arrival_text: 'Tới rồi', escort_goodbye_text: 'Tạm biệt' },
    });
    expect(custom).toEqual({ arrival: 'Tới rồi', goodbye: 'Tạm biệt' });
  });
  it('suppresses duplicate arrival speech after arrival or returning transitions', () => {
    expect(shouldAnnounceEscortStatus({
      status: 'COMPLETED',
      previousStatus: 'RETURNING',
      announcement: 'COMPLETED',
      arrivalHandled: true,
      escortResult: undefined,
    })).toBe(false);
    expect(shouldAnnounceEscortStatus({
      status: 'COMPLETED',
      previousStatus: 'WAITING_RETURN',
      announcement: 'COMPLETED',
      arrivalHandled: false,
      escortResult: undefined,
    })).toBe(false);
    expect(shouldAnnounceEscortStatus({
      status: 'COMPLETED',
      previousStatus: 'RUNNING',
      announcement: 'COMPLETED',
      arrivalHandled: false,
      escortResult: undefined,
    })).toBe(true);
    expect(shouldAnnounceEscortStatus({
      status: 'FAILED',
      previousStatus: 'RETURNING',
      announcement: 'FAILED',
      arrivalHandled: true,
      escortResult: 'FAILED',
    })).toBe(false);
  });
});
