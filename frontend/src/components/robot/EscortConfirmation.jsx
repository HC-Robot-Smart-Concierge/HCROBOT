import React from 'react';
import { Mic } from 'lucide-react';

export function EscortConfirmation({ destination, en, listening }) {
  const prompt = en
    ? 'Please say “confirm” to start or “cancel” to finish.'
    : 'Vui lòng nói “xác nhận” để bắt đầu hoặc “hủy” để kết thúc.';

  return (
    <section
      role="status"
      aria-live="polite"
      aria-labelledby="escort-question"
      aria-describedby="escort-instructions"
      className="pointer-events-none fixed inset-x-0 top-[max(3.25rem,7dvh)] z-[95] mx-auto w-[min(32rem,92vw)] rounded-3xl border border-[#D3BF9C] bg-[#FCFAF4]/95 px-5 py-4 text-center text-stone-900 shadow-2xl backdrop-blur-xs sm:px-6 sm:py-5"
    >
      <h2 id="escort-question" className="text-balance text-lg font-semibold leading-snug [overflow-wrap:anywhere] sm:text-xl">
        {en ? 'Would you like me to take you to ' : 'Quý khách muốn em dẫn đến '}
        <strong className="text-teal-800">{destination}</strong>{en ? '?' : ' phải không ạ?'}
      </h2>
      <p id="escort-instructions" className="mt-2 flex items-center justify-center gap-1.5 text-sm leading-relaxed text-stone-700 sm:text-base">
        {listening && <Mic aria-label={en ? 'Listening' : 'Đang nghe'} className="h-4 w-4 shrink-0 animate-pulse text-teal-700" />}
        <span>{listening ? (en ? `Listening… ${prompt}` : `Đang nghe… ${prompt}`) : prompt}</span>
      </p>
    </section>
  );
}
