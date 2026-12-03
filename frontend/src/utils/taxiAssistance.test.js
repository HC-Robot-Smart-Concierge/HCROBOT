import { describe, expect, it } from 'vitest';
import { buildTaxiBookingPayload } from './taxiAssistance';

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
