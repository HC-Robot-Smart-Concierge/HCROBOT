import { describe, expect, it } from 'vitest';
import { buildTaxiBookingPayload } from './taxiAssistance';
import {
  getTaxiCloseFollowUpMessage,
  isConciergeVoiceIntent,
  isDismissVoiceIntent,
  isExplicitEndConversationIntent,
  isSelfBookingVoiceIntent,
} from '../components/robot/RobotTaxiModal';

describe('taxi assistance from a sightseeing recommendation', () => {
  it('keeps the destination with the verified room and booking details', () => {
    expect(buildTaxiBookingPayload({
      activeRoomNumber: '301', destination: ' Bãi biển Non Nước ', partySize: 2, note: ' Meet at the lobby ',
    })).toEqual({
      booking_mode: 'assistance', room_number: '301', destination: 'Bãi biển Non Nước', party_size: 2,
      vehicle_type: null, description: 'Meet at the lobby',
    });
  });

  it('keeps the regular assistance payload for bookings without a destination', () => {
    expect(buildTaxiBookingPayload({ activeRoomNumber: '301' })).not.toHaveProperty('destination');
  });
});

describe('taxi option voice intents and self-booking dismiss behavior', () => {
  it.each([
    'phương án 1',
    'lựa chọn 1',
    'cách 1',
    'tự đặt xe',
    'tự đạp xe',
    'lựa chọn một',
  ])('matches option 1 (self-booking) for "%s"', (phrase) => {
    expect(isSelfBookingVoiceIntent(phrase)).toBe(true);
    expect(isConciergeVoiceIntent(phrase)).toBe(false);
  });

  it.each([
    'phương án 2',
    'lựa chọn 2',
    'cách 2',
    'nhờ nhân viên đặt xe giúp',
  ])('matches option 2 (concierge booking) for "%s"', (phrase) => {
    expect(isConciergeVoiceIntent(phrase)).toBe(true);
    expect(isSelfBookingVoiceIntent(phrase)).toBe(false);
  });

  it('dismisses self-booking hotline on plain thank-you and asks follow-up instead of ending immediately', () => {
    expect(isDismissVoiceIntent('cảm ơn')).toBe(true);
    expect(isExplicitEndConversationIntent('cảm ơn')).toBe(false);
    expect(getTaxiCloseFollowUpMessage({ justBooked: false, closeReason: 'voice_dismiss', isEn: false }))
      .toContain('hỗ trợ gì thêm không');
  });

  it('treats explicit no-further-help phrases as ending the conversation', () => {
    expect(isExplicitEndConversationIntent('cảm ơn, không cần hỗ trợ gì thêm')).toBe(true);
  });
});
