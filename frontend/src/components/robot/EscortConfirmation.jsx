import React, { useEffect, useRef } from 'react';
import { Check, Mic, X } from 'lucide-react';

export function EscortConfirmation({ destination, en, listening, onReply }) {
  const dialog = useRef(null);
  const cancel = en ? 'Cancel' : 'Hủy';
  const confirm = en ? 'Confirm' : 'Xác nhận';

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  const button = 'flex min-h-14 items-center justify-center gap-2 rounded-2xl px-2 text-base font-bold transition-colors touch-manipulation focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 sm:text-lg';
  return (
    <dialog
      ref={dialog}
      aria-labelledby="escort-question"
      aria-describedby="escort-instructions"
      onCancel={event => {
        event.preventDefault();
        onReply(cancel);
      }}
      className="fixed inset-x-0 top-auto bottom-[max(1rem,5dvh)] mx-auto my-0 w-[min(32rem,92vw)] max-w-none max-h-[90dvh] overflow-y-auto rounded-3xl border border-[#D3BF9C] bg-[#FCFAF4] p-5 text-center text-stone-900 shadow-2xl backdrop:bg-stone-950/20 sm:p-6"
    >
      <h2 id="escort-question" className="text-balance text-lg font-semibold leading-snug [overflow-wrap:anywhere] sm:text-xl">
        {en ? 'Would you like me to take you to ' : 'Quý khách muốn em dẫn đến '}
        <strong className="text-teal-800">{destination}</strong>{en ? '?' : ' phải không ạ?'}
      </h2>
      <p id="escort-instructions" className="mt-2 text-sm leading-relaxed text-stone-600 sm:text-base">
        {listening && <Mic aria-label={en ? 'Listening' : 'Đang nghe'} className="mr-1 inline-block h-4 w-4 text-teal-700" />}
        {en ? 'Tap a button or say “confirm” or “cancel”.' : 'Chạm một nút hoặc nói “xác nhận” hay “hủy”.'}
      </p>
      <div className="mt-5 grid grid-cols-2 gap-3">
        <button type="button" className={`${button} border border-stone-300 bg-white hover:bg-stone-100 active:bg-stone-200`} onClick={() => onReply(cancel)}>
          <X size={20} aria-hidden="true" />{cancel}
        </button>
        <button type="button" className={`${button} bg-teal-800 text-white hover:bg-teal-900 active:bg-teal-950`} onClick={() => onReply(confirm)}>
          <Check size={21} aria-hidden="true" />{confirm}
        </button>
      </div>
    </dialog>
  );
}
