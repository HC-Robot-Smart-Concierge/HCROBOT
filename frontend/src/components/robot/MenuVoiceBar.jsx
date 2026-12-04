import React from 'react';
import { Mic, Volume2 } from 'lucide-react';

/**
 * Compact header mic trigger shared by all 4 full-screen service menus.
 * Voice subtitle pill (`MenuVoiceSubtitle`) is intentionally hidden inside service menus
 * so it never overlaps menu cards while voice control remains active.
 */
export const MenuVoiceButton = ({
  isListening = false,
  isSpeaking = false,
  isEn = false,
  onToggle = () => {},
}) => {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`h-8 px-3 rounded-full text-[11px] font-bold flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 shadow-sm shrink-0 whitespace-nowrap border ${
        isListening
          ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-500 animate-pulse'
          : isSpeaking
            ? 'bg-amber-600 hover:bg-amber-700 text-white border-amber-500'
            : 'bg-white hover:bg-stone-100 text-stone-800 border-[#E3DFD5]'
      }`}
      title={isEn ? 'Talk to Robot on this menu' : 'Nói chuyện với Robot tại menu này'}
    >
      {isSpeaking ? (
        <Volume2 className="w-3.5 h-3.5 shrink-0" />
      ) : (
        <Mic className="w-3.5 h-3.5 shrink-0" />
      )}
      <span className="hidden sm:inline">
        {isListening
          ? (isEn ? 'Listening...' : 'Đang nghe...')
          : isSpeaking
            ? (isEn ? 'Speaking...' : 'Đang nói...')
            : (isEn ? 'Voice' : 'Nói với Robot')}
      </span>
    </button>
  );
};

export const MenuVoiceSubtitle = () => null;
