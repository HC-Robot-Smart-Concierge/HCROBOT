import { describe, expect, it } from 'vitest';
import { buildTaxiBookingPayload } from './taxiAssistance';
import {
  getTaxiCloseFollowUpMessage,
  isConciergeVoiceIntent,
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

describe('taxi option voice intents and self-booking close follow-up', () => {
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

  it('asks follow-up when self-booking closes via X, Close button, or 45s auto-close', () => {
    expect(getTaxiCloseFollowUpMessage({ justBooked: false, closeReason: 'auto', isEn: false }))
      .toBe('Dạ vâng, quý khách có cần em hỗ trợ gì thêm không ạ?');
    expect(getTaxiCloseFollowUpMessage({ justBooked: false, closeReason: 'self_booking_manual', isEn: false }))
      .toBe('Dạ vâng, quý khách có cần em hỗ trợ gì thêm không ạ?');
    expect(getTaxiCloseFollowUpMessage({ justBooked: false, closeReason: 'manual', isEn: false }))
      .toBeNull();
  });
});
