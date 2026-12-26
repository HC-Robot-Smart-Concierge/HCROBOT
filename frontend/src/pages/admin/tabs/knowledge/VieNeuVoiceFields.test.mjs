import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getVoiceSettings, updateVoiceSettings } from '../../../../services/aiApi';
import { VieNeuVoiceFields } from './VieNeuVoiceFields';

describe('VieNeu voice settings', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('renders independent Vietnamese and English presets from one catalog', () => {
    const html = renderToStaticMarkup(
      React.createElement(VieNeuVoiceFields, {
        isEN: true, voices: ['Trúc Ly', 'Hải Đăng'], viVoice: 'Trúc Ly', enVoice: 'Hải Đăng', rate: 1,
      })
    );
    const [viSelect, enSelect] = html.split('</select>');
    expect(viSelect).toContain('aria-label="Vietnamese voice"');
    expect(viSelect).toMatch(/<option[^>]*selected[^>]*>Trúc Ly</);
    expect(enSelect).toContain('aria-label="English voice"');
    expect(enSelect).toMatch(/<option[^>]*selected[^>]*>Hải Đăng</);
    expect(html).toContain('aria-label="Preview English voice"');
  });

  it('migrates old English settings and saves the chosen VieNeu preset', async () => {
    const saved = { speech_rate: 1.1, vi_voice: 'Thùy Dung', en_voice: 'Hải Đăng' };
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ...saved, en_voice: 'en-US-JennyNeural' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => saved });
    vi.stubGlobal('fetch', fetch);
    expect((await getVoiceSettings()).en_voice).toBe('Thùy Dung');
    expect(await updateVoiceSettings(saved)).toEqual(saved);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual(saved);
  });

  it('reports a failed save instead of broadcasting a local-only change', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403 }));
    await expect(updateVoiceSettings({ en_voice: 'Hải Đăng' })).rejects.toThrow('HTTP 403');
  });
});
