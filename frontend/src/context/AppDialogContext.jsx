import React, { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, HelpCircle, Info, Trash2 } from 'lucide-react';
import { useLanguage } from './LanguageContext';

const AppDialogContext = createContext(null);

export function AppDialogProvider({ children }) {
  const { language } = useLanguage();
  const isEN = language === 'EN';
  const dialogRef = useRef(null);
  const pendingRef = useRef(null);
  const [request, setRequest] = useState(null);
  const titleId = useId();
  const messageId = useId();

  const settle = useCallback((accepted) => {
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    dialogRef.current?.close();
    setRequest(null);
    pending.resolve(accepted);
  }, []);

  const service = useMemo(() => ({
    open(owner, message, options) {
      if (pendingRef.current) return Promise.resolve(false);
      return new Promise((resolve) => {
        pendingRef.current = { owner, resolve };
        setRequest({ message, ...options });
      });
    },
    cancel(owner) {
      if (pendingRef.current?.owner === owner) settle(false);
    },
  }), [settle]);

  useLayoutEffect(() => {
    if (request && !dialogRef.current.open) dialogRef.current.showModal();
  }, [request]);

  const tone = request?.tone;
  const isNotice = tone === 'notice';
  const isDelete = tone === 'delete';
  const isWarning = tone === 'warning';
  const Icon = isDelete ? Trash2 : isWarning ? AlertTriangle : isNotice ? Info : HelpCircle;
  const title = request?.title || (isDelete ? (isEN ? 'Confirm deletion' : 'Xác nhận xóa')
    : isNotice ? (isEN ? 'Notice' : 'Thông báo')
    : isWarning ? (isEN ? 'Warning' : 'Cảnh báo') : (isEN ? 'Confirm action' : 'Xác nhận thao tác'));
  const actionLabel = request?.actionLabel || (isDelete ? (isEN ? 'Delete' : 'Xóa')
    : isNotice ? (isEN ? 'Close' : 'Đóng') : (isEN ? 'Continue' : 'Tiếp tục'));

  return (
    <AppDialogContext.Provider value={service}>
      {children}
      <dialog
        ref={dialogRef}
        role="alertdialog"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        onCancel={(event) => { event.preventDefault(); settle(false); }}
        onKeyDown={(event) => event.stopPropagation()}
        className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-[#DED9D0] bg-[#FAF8F5] p-0 text-[#262626] shadow-2xl backdrop:bg-black/50 backdrop:backdrop-blur-sm"
      >
        {request && <div className="p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${isDelete ? 'bg-red-100 text-red-700' : isWarning ? 'bg-amber-100 text-amber-800' : 'bg-stone-200 text-stone-700'}`}>
              <Icon className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 id={titleId} className="text-base font-bold">{title}</h2>
              <p id={messageId} className="mt-1 whitespace-pre-line break-words text-sm leading-relaxed text-stone-700">{request.message}</p>
            </div>
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-[#E9E5DC] pt-4">
            {!isNotice && <button type="button" onClick={() => settle(false)} className="min-h-10 rounded-lg border border-stone-300 bg-white px-4 py-2 text-sm font-semibold hover:bg-stone-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-600">
              {isEN ? 'Cancel' : 'Hủy'}
            </button>}
            <button type="button" onClick={() => settle(true)} className={`min-h-10 rounded-lg px-4 py-2 text-sm font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${isDelete ? 'bg-red-700 hover:bg-red-800 focus-visible:outline-red-700' : 'bg-[#262626] hover:bg-stone-700 focus-visible:outline-stone-700'}`}>
              {actionLabel}
            </button>
          </div>
        </div>}
      </dialog>
    </AppDialogContext.Provider>
  );
}

export function useAppDialog() {
  const service = useContext(AppDialogContext);
  const owner = useId();

  useEffect(() => () => service?.cancel(owner), [owner, service]);
  return useCallback(
    (message, options) => (service ? service.open(owner, message, options) : Promise.resolve(false)),
    [owner, service],
  );
}
