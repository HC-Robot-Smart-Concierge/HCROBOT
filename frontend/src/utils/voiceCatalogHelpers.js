export const DEFAULT_VI_VOICE = 'Trúc Ly';
export const DEFAULT_EN_VOICE = 'en-US-JennyNeural';

const LEGACY_VI_VOICES = new Set(['vi-VN-HoaiMyNeural', 'vi-VN-NamMinhNeural']);

export const FALLBACK_VI_VOICE_OPTION = {
  id: DEFAULT_VI_VOICE,
  name: DEFAULT_VI_VOICE,
  description: 'Nữ · Bắc · Phong cách tự nhiên',
  gender: 'female',
  region: 'north',
  featured: 2,
  provider: 'vieneu',
};

export function normalizeViVoiceName(value, fallback = DEFAULT_VI_VOICE) {
  const cleaned = typeof value === 'string' ? value.trim() : '';
  if (!cleaned || LEGACY_VI_VOICES.has(cleaned)) {
    return fallback;
  }
  return cleaned;
}

export function normalizeAvailableViVoices(list, currentVoice = DEFAULT_VI_VOICE) {
  const seen = new Set();
  const normalized = [];

  for (const item of Array.isArray(list) ? list : []) {
    const id = typeof item === 'string' ? item.trim() : String(item?.id || item?.name || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    normalized.push(
      typeof item === 'string'
        ? { id, name: id, description: '', gender: 'unknown', region: 'unknown', featured: null, provider: 'vieneu' }
        : {
            id,
            name: String(item.name || id).trim(),
            description: String(item.description || '').trim(),
            gender: String(item.gender || 'unknown').toLowerCase(),
            region: String(item.region || 'unknown').toLowerCase(),
            featured: item.featured ?? null,
            provider: item.provider || 'vieneu',
          }
    );
  }

  if (normalized.length === 0) {
    normalized.push({ ...FALLBACK_VI_VOICE_OPTION });
    seen.add(FALLBACK_VI_VOICE_OPTION.id);
  }

  const safeCurrent = normalizeViVoiceName(currentVoice);
  if (safeCurrent && !seen.has(safeCurrent)) {
    normalized.unshift({
      id: safeCurrent,
      name: safeCurrent,
      description: '',
      gender: 'unknown',
      region: 'unknown',
      featured: null,
      provider: 'vieneu',
    });
  }

  return normalized;
}

export function formatVoiceOptionLabel(voice) {
  if (!voice) return DEFAULT_VI_VOICE;
  const name = String(voice.name || voice.id || DEFAULT_VI_VOICE).trim();
  const desc = String(voice.description || '').trim();
  return desc ? `${name} — ${desc}` : name;
}

export function groupViVoicesByGender(voices, isEN = false) {
  const normalized = normalizeAvailableViVoices(voices);
  const female = normalized.filter((v) => v.gender === 'female');
  const male = normalized.filter((v) => v.gender === 'male');
  const other = normalized.filter((v) => v.gender !== 'female' && v.gender !== 'male');

  const groups = [];
  if (female.length > 0) {
    groups.push({
      key: 'female',
      label: isEN ? `Female Voices (${female.length})` : `Giọng Nữ (${female.length})`,
      options: female,
    });
  }
  if (male.length > 0) {
    groups.push({
      key: 'male',
      label: isEN ? `Male Voices (${male.length})` : `Giọng Nam (${male.length})`,
      options: male,
    });
  }
  if (other.length > 0) {
    groups.push({
      key: 'other',
      label: isEN ? `Other Voices (${other.length})` : `Giọng Khác (${other.length})`,
      options: other,
    });
  }
  return groups;
}
