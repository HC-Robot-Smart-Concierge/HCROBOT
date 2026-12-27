import { expect, it } from 'vitest';
import {
  EXTENDED_INCOMPLETE_SILENCE_MS,
  getSemanticSilenceDebounce,
  HOTEL_REQUEST_SILENCE_MS,
  INTERIM_FINALIZE_DEBOUNCE_MS,
} from './useSpeechRecognition';

it.each([
  'Cho tôi gọi món.', 'Mở menu', 'Tôi muốn đặt dịch vụ', 'Cho tôi gọi đồ ăn', 'Mở menu dịch vụ phòng', 'Tôi muốn dọn phòng',
  'Mật khẩu Wi-Fi là gì?', 'Can I order food?', 'What’s the WiFi password?',
  'Địa chỉ khách sạn', 'What is the hotel address?', 'What’s the hotel’s address?',
  'Dịch vụ phòng', 'Room service', 'Mở menu bảo trì', 'Dịch vụ hành lý', 'Luggage services',
])('speeds up only the final version of %s', text => {
  expect(getSemanticSilenceDebounce(text, true)).toBe(HOTEL_REQUEST_SILENCE_MS);
  expect(getSemanticSilenceDebounce(text, false)).toBeGreaterThanOrEqual(INTERIM_FINALIZE_DEBOUNCE_MS);
});

it.each(['Cho tôi hỏi', 'Cho tôi gọi món và', 'Mở menu...', 'I need', 'Phòng 302'])(
  'leaves room to finish %s', text => {
    expect(getSemanticSilenceDebounce(text, true)).toBe(EXTENDED_INCOMPLETE_SILENCE_MS);
  },
);

it('does not accelerate a longer order just because the first words match', () => {
  expect(getSemanticSilenceDebounce('Cho tôi gọi món phở bò', true)).toBeGreaterThan(HOTEL_REQUEST_SILENCE_MS);
  expect(getSemanticSilenceDebounce('Room service and', true)).toBe(EXTENDED_INCOMPLETE_SILENCE_MS);
  expect(getSemanticSilenceDebounce('Địa chỉ khách sạn và', true)).toBe(EXTENDED_INCOMPLETE_SILENCE_MS);
});
