import React from 'react';
import { X } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';

export const ToastNotification = ({ message, onClose, isError = false }) => {
  const { t } = useLanguage();
  if (!message) return null;

  return (
    <div className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-[100] flex items-center gap-3 rounded-xl border border-[#BFBFBD] bg-white px-3 py-2 font-sans text-[#262626] shadow-sm sm:inset-x-auto sm:bottom-6 sm:right-6 sm:max-w-sm">
      <p role={isError ? 'alert' : 'status'} className="min-w-0 flex-1 whitespace-pre-line break-words pl-1 text-xs font-medium leading-relaxed">
        {message}
      </p>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label={t('opsModalClose')}
          className="grid h-7 w-7 shrink-0 cursor-pointer place-items-center rounded-md text-[#77736E] hover:bg-[#F2EFE9] hover:text-[#262626] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#262626]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
};
