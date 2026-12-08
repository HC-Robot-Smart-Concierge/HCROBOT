import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';

const control = 'min-h-[30px] max-w-full rounded-lg border border-[#D3BF9C] bg-white text-xs text-[#252823] focus-within:border-[#6F675B]';

export function FilterBar({ search, label, children }) {
  return (
    <div className="flex flex-col items-stretch gap-2.5 rounded-xl border border-[#D3BF9C] bg-[#F2ECE1] p-2.5 lg:flex-row lg:items-center lg:justify-between">
      {search && <div className="w-full shrink-0 lg:w-72 xl:w-80">{search}</div>}
      {React.Children.toArray(children).length > 0 && (
        <div className={`flex min-w-0 flex-wrap items-center gap-2 ${search ? 'lg:justify-end' : ''}`}
          role={label ? 'group' : undefined} aria-label={label}>
          {children}
        </div>
      )}
    </div>
  );
}

export function FilterSearch({ value, onChange, placeholder, onSubmit, maxLength, onClear, clearLabel }) {
  const Wrapper = onSubmit ? 'form' : 'div';
  return (
    <Wrapper onSubmit={onSubmit} className="relative">
      {onSubmit ? (
        <button type="submit" aria-label={placeholder} title={placeholder}
          className="absolute inset-y-0 left-0 flex w-8 cursor-pointer items-center justify-center rounded-l-lg text-stone-500 hover:text-stone-900 focus-visible:z-10">
          <Search aria-hidden="true" size={14} />
        </button>
      ) : (
        <Search aria-hidden="true" size={14}
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-500" />
      )}
      <input type="search" value={value} onChange={onChange} placeholder={placeholder} aria-label={placeholder}
        maxLength={maxLength}
        className={`${control} w-full py-1.5 pl-8 placeholder:text-stone-500 focus:outline-none ${onClear ? 'pr-8 [&::-webkit-search-cancel-button]:hidden' : 'pr-3'}`} />
      {onClear && value && (
        <button type="button" onClick={onClear} aria-label={clearLabel}
          className="absolute inset-y-0 right-0 flex w-8 cursor-pointer items-center justify-center rounded-r-lg text-stone-500 hover:text-stone-900">
          <X aria-hidden="true" size={14} />
        </button>
      )}
    </Wrapper>
  );
}

export function FilterSelect({ label, children, ...props }) {
  return (
    <select aria-label={label} className={`${control} cursor-pointer px-2.5 py-1.5 font-medium`} {...props}>
      {children}
    </select>
  );
}

export function FilterButton({ active, children, ...props }) {
  return (
    <button type="button" aria-pressed={active} {...props}
      className={`${control} inline-flex cursor-pointer items-center gap-1.5 px-2.5 py-1.5 font-semibold transition-colors aria-pressed:border-[#252823] aria-pressed:bg-[#9E8055] aria-pressed:text-white hover:bg-[#FAF6EB] aria-pressed:hover:bg-[#9E8055] disabled:cursor-default disabled:opacity-50`}>
      {children}
    </button>
  );
}

export function FilterChoices({ label, value, options, onChange }) {
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-wrap items-center gap-2">
      {options.map((option) => (
        <FilterButton key={option.value} active={value === option.value} onClick={() => {
          if (value !== option.value) onChange(option.value);
        }}>
          {option.label}
        </FilterButton>
      ))}
    </div>
  );
}

export function FilterMultiChoices({ label, allLabel, values = [], options = [], onChange }) {
  const isAllActive = !Array.isArray(values) || values.length === 0;

  const handleToggle = (optValue) => {
    const current = Array.isArray(values) ? values : [];
    if (current.includes(optValue)) {
      onChange(current.filter((v) => v !== optValue));
    } else {
      onChange([...current, optValue]);
    }
  };

  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-wrap items-center gap-2">
      {allLabel && (
        <FilterButton active={isAllActive} onClick={() => { if (!isAllActive) onChange([]); }}>
          {allLabel}
        </FilterButton>
      )}
      {options.map((option) => {
        const isSelected = Array.isArray(values) && values.includes(option.value);
        return (
          <FilterButton key={option.value} active={isSelected} onClick={() => handleToggle(option.value)}>
            {option.label}
          </FilterButton>
        );
      })}
    </div>
  );
}

export function FilterMultiSelect({
  label,
  allLabel,
  selectedLabel,
  values = [],
  options = [],
  onChange,
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);
  const selected = Array.isArray(values) ? values : [];

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const toggleOption = (optValue) => {
    if (selected.includes(optValue)) {
      onChange(selected.filter((v) => v !== optValue));
    } else {
      onChange([...selected, optValue]);
    }
  };

  let displayText = allLabel;
  if (selected.length === 1) {
    const matched = options.find((o) => o.value === selected[0]);
    if (matched) {
      displayText = matched.count !== undefined ? `${matched.label} (${matched.count})` : matched.label;
    }
  } else if (selected.length > 1) {
    displayText = typeof selectedLabel === 'function'
      ? selectedLabel(selected.length)
      : `${selected.length}`;
  }

  const hasSelection = selected.length > 0;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={`min-h-[30px] max-w-full rounded-lg border px-2.5 py-1.5 text-xs font-medium inline-flex items-center gap-2 cursor-pointer transition-colors ${
          hasSelection
            ? 'border-[#9E8055] bg-[#9E8055] text-white'
            : 'border-[#D3BF9C] bg-white text-[#252823] hover:bg-[#FAF6EB]'
        }`}
      >
        <span className="truncate max-w-[180px]">{displayText}</span>
        <ChevronDown size={13} className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="listbox"
          aria-multiselectable="true"
          className="absolute right-0 mt-1.5 min-w-[215px] max-w-[280px] max-h-64 overflow-y-auto rounded-xl border border-[#D3BF9C] bg-white p-1.5 shadow-lg z-30"
        >
          <button
            type="button"
            onClick={() => {
              onChange([]);
              setOpen(false);
            }}
            className={`w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold cursor-pointer transition-colors ${
              !hasSelection ? 'bg-[#FAF6EB] text-[#252823]' : 'text-[#252823] hover:bg-[#FCFAF4]'
            }`}
          >
            <span className="truncate">{allLabel}</span>
            {!hasSelection && <Check size={13} className="shrink-0 text-[#252823]" />}
          </button>

          <div className="my-1 border-t border-[#E2D3B9]" />

          {options.map((opt) => {
            const checked = selected.includes(opt.value);
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={checked}
                onClick={() => toggleOption(opt.value)}
                className="w-full flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs text-[#252823] hover:bg-[#FAF6EB] cursor-pointer transition-colors"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0 transition-colors ${
                      checked ? 'border-[#9E8055] bg-[#9E8055] text-white' : 'border-[#D3BF9C] bg-white'
                    }`}
                  >
                    {checked && <Check size={10} strokeWidth={3} />}
                  </span>
                  <span className={`truncate ${checked ? 'font-semibold' : 'font-normal'}`}>{opt.label}</span>
                </span>
                {opt.count !== undefined && (
                  <span className="text-[11px] font-mono text-stone-500 shrink-0">{opt.count}</span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function FilterClearButton({ onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="min-h-[30px] rounded-lg border border-[#D3BF9C] bg-[#FCFAF4] px-2.5 py-1.5 text-xs font-semibold text-[#252823] inline-flex items-center gap-1 cursor-pointer hover:bg-white hover:border-[#9E8055] transition-colors"
    >
      <X size={13} aria-hidden="true" />
      <span>{children}</span>
    </button>
  );
}

export function FilterDate({ label, ...props }) {
  return (
    <label className={`${control} flex items-center gap-1.5 px-2.5 py-1.5`}>
      <span className="text-stone-500">{label}</span>
      <input type="date" className="min-w-0 cursor-pointer bg-transparent focus:outline-none" {...props} />
    </label>
  );
}
