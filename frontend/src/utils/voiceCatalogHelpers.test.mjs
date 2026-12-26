import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VI_VOICE,
  formatVoiceOptionLabel,
  groupViVoicesByGender,
  normalizeAvailableViVoices,
  normalizeViVoiceName,
} from './voiceCatalogHelpers';

describe('voiceCatalogHelpers', () => {
  it('replaces legacy EdgeTTS Vietnamese voice IDs with default VieNeu voice', () => {
    expect(normalizeViVoiceName('vi-VN-HoaiMyNeural')).toBe(DEFAULT_VI_VOICE);
    expect(normalizeViVoiceName('vi-VN-NamMinhNeural')).toBe(DEFAULT_VI_VOICE);
    expect(normalizeViVoiceName('  Thùy Dung  ')).toBe('Thùy Dung');
    expect(normalizeViVoiceName('')).toBe(DEFAULT_VI_VOICE);
  });

  it('normalizes, deduplicates, and groups female and male VieNeu voices', () => {
    const raw = [
      { id: 'Trúc Ly', name: 'Trúc Ly', description: 'Nữ · Bắc · Tự nhiên', gender: 'female' },
      { id: 'Trúc Ly', name: 'Trúc Ly', description: 'duplicate', gender: 'female' },
      { id: 'Hải Đăng', name: 'Hải Đăng', description: 'Nam · Bắc · Tự nhiên', gender: 'male' },
      { id: 'Thùy Dung', name: 'Thùy Dung', description: 'Nữ · Nam · Tin tức', gender: 'female' },
    ];
    const normalized = normalizeAvailableViVoices(raw, 'Trúc Ly');
    expect(normalized).toHaveLength(3);

    const groups = groupViVoicesByGender(normalized, false);
    expect(groups.map((g) => g.key)).toEqual(['female', 'male']);
    expect(groups[0].label).toBe('Giọng Nữ (2)');
    expect(groups[1].label).toBe('Giọng Nam (1)');
    expect(formatVoiceOptionLabel(normalized[0])).toBe('Trúc Ly — Nữ · Bắc · Tự nhiên');
  });

  it('provides fallback default option when backend list is empty', () => {
    const normalized = normalizeAvailableViVoices([], 'Trúc Ly');
    expect(normalized).toHaveLength(1);
    expect(normalized[0].id).toBe(DEFAULT_VI_VOICE);
  });
});
