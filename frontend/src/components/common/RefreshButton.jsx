import React from 'react';
import { RotateCw } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';

export function RefreshButton({ onClick, loading = false, disabled = false, iconOnly = false }) {
  const { t } = useLanguage();
  const label = t('refreshAction');

  return (
    <button
      type="button"
      className={`dashboard-refresh-button inline-flex min-h-[30px] shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#D3BF9C] bg-white py-1.5 text-xs font-semibold text-[#252823] transition-colors hover:bg-[#F2ECE1]/80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#252823] disabled:cursor-default disabled:opacity-60 ${iconOnly ? 'px-2' : 'px-3.5'}`}
      onClick={onClick}
      disabled={loading || disabled}
      aria-busy={loading || undefined}
      aria-label={iconOnly ? label : undefined}
      title={iconOnly ? label : undefined}
    >
      <RotateCw aria-hidden="true" className={`h-3.5 w-3.5 ${loading ? 'motion-safe:animate-spin' : ''}`} />
      {!iconOnly && <span>{label}</span>}
    </button>
  );
}
