import { useState } from 'react';
import { Play, Square } from 'lucide-react';
import { useSpeechSynthesis } from '../../../../hooks/useSpeechSynthesis';
import { formatVoiceOptionLabel, groupVoicesByGender } from '../../../../utils/voiceCatalogHelpers';

export function VieNeuVoiceFields({ isEN, voices, rate, viVoice, enVoice, onViChange, onEnChange, hotel, bot }) {
  const { speak, stop, speechError } = useSpeechSynthesis();
  const [preview, setPreview] = useState(null);
  const groups = groupVoicesByGender(voices, isEN);
  const fields = [
    {
      lang: 'vi-VN', voice: viVoice, onChange: onViChange,
      label: isEN ? 'Vietnamese voice' : 'Giọng tiếng Việt',
      sample: `Xin chào quý khách đến với ${hotel || 'Aurora Grand Hotel'}. Em là ${bot || 'RORA'}, rất hân hạnh được phục vụ quý khách ạ.`,
    },
    {
      lang: 'en-US', voice: enVoice, onChange: onEnChange,
      label: isEN ? 'English voice' : 'Giọng tiếng Anh',
      sample: `Welcome to ${hotel || 'Aurora Grand Hotel'}. I am ${bot || 'RORA'}. How can I help you today?`,
    },
  ];

  function togglePreview({ lang, voice, sample }) {
    if (preview === lang) {
      stop();
      setPreview(null);
      return;
    }
    setPreview(lang);
    speak(sample, { lang, voice, rate, onEnd: () => setPreview(null) });
  }

  return <>
    {fields.map(field => {
      const playing = preview === field.lang;
      const action = playing ? (isEN ? 'Stop' : 'Dừng') : (isEN ? 'Preview' : 'Nghe thử');
      const Icon = playing ? Square : Play;
      return (
        <div key={field.lang} className="min-w-0">
          <div className="text-xs font-semibold mb-1 text-stone-800">
            {field.label} (VieNeu-TTS · {voices.length} {isEN ? 'voices' : 'giọng'})
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label={field.label}
              value={field.voice}
              onChange={event => {
                if (playing) { stop(); setPreview(null); }
                field.onChange(event.target.value);
              }}
              className="flex-1 min-w-0 px-3 py-2 border border-[#D3BF9C] rounded-xl text-xs bg-white cursor-pointer"
            >
              {groups.map(group => (
                <optgroup key={group.key} label={group.label}>
                  {group.options.map(option => (
                    <option key={option.id} value={option.id}>{formatVoiceOptionLabel(option)}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <button
              type="button"
              onClick={() => togglePreview(field)}
              aria-label={`${action} ${field.label}`}
              className="px-3 py-2 rounded-xl border border-[#D3BF9C] text-xs font-semibold cursor-pointer flex items-center gap-1.5 shrink-0 hover:opacity-85"
              style={{ background: playing ? '#252823' : '#F2ECE1', color: playing ? '#FFFFFF' : '#252823' }}
            >
              <Icon className="w-3 h-3 fill-current" />
              {action}
            </button>
          </div>
        </div>
      );
    })}
    {speechError && <p role="alert" className="text-xs text-red-700">{speechError}</p>}
  </>;
}
