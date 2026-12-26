import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EN_VOICE,
  DEFAULT_VI_VOICE,
  isVieNeuAudio,
  VOICE_POLICY,
  formatVoiceOptionLabel,
  groupVoicesByGender,
  normalizeAvailableVoices,
  normalizeVoiceName,
} from './voiceCatalogHelpers';

describe('voiceCatalogHelpers', () => {
  it('replaces legacy Vietnamese and English voice IDs with default VieNeu voice', () => {
    expect(normalizeVoiceName('vi-VN-HoaiMyNeural')).toBe(DEFAULT_VI_VOICE);
    expect(normalizeVoiceName('vi-VN-NamMinhNeural')).toBe(DEFAULT_VI_VOICE);
    expect(normalizeVoiceName('  Thùy Dung  ')).toBe('Thùy Dung');
    expect(normalizeVoiceName('')).toBe(DEFAULT_VI_VOICE);
    expect(DEFAULT_EN_VOICE).toBe('Trúc Ly');
    expect(normalizeVoiceName('en-US-JennyNeural')).toBe(DEFAULT_EN_VOICE);
    expect(normalizeVoiceName('en-US-GuyNeural', 'Hải Đăng')).toBe('Hải Đăng');
  });

  it('only plays current VieNeu audio, including cached responses', () => {
    const audio = { audio_base64: 'mp3', voice_policy: VOICE_POLICY, provider_used: 'vieneu' };
    expect(isVieNeuAudio(audio)).toBe(true);
    expect(isVieNeuAudio({ ...audio, provider_used: 'vieneu_cached' })).toBe(true);
    expect(isVieNeuAudio({ ...audio, provider_used: 'edge_cached' })).toBe(false);
    expect(isVieNeuAudio({ ...audio, voice_policy: 'fixed-female-v1' })).toBe(false);
    expect(isVieNeuAudio(null)).toBe(false);
  });

  it('normalizes, deduplicates, and groups female and male VieNeu voices', () => {
    const raw = [
      { id: 'Trúc Ly', name: 'Trúc Ly', description: 'Nữ · Bắc · Tự nhiên', gender: 'female' },
      { id: 'Trúc Ly', name: 'Trúc Ly', description: 'duplicate', gender: 'female' },
      { id: 'Hải Đăng', name: 'Hải Đăng', description: 'Nam · Bắc · Tự nhiên', gender: 'male' },
      { id: 'Thùy Dung', name: 'Thùy Dung', description: 'Nữ · Nam · Tin tức', gender: 'female' },
    ];
    const normalized = normalizeAvailableVoices(raw, 'Trúc Ly');
    expect(normalized).toHaveLength(3);

    const groups = groupVoicesByGender(normalized, false);
    expect(groups.map((g) => g.key)).toEqual(['female', 'male']);
    expect(groups[0].label).toBe('Giọng Nữ (2)');
    expect(groups[1].label).toBe('Giọng Nam (1)');
    expect(formatVoiceOptionLabel(normalized[0])).toBe('Trúc Ly — Nữ · Bắc · Tự nhiên');
  });

  it('provides fallback default option when backend list is empty', () => {
    const normalized = normalizeAvailableVoices([], 'Trúc Ly');
    expect(normalized).toHaveLength(1);
    expect(normalized[0].id).toBe(DEFAULT_VI_VOICE);
  });
});
