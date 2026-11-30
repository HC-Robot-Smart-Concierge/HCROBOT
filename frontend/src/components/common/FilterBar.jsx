import React from 'react';
import { Search, X } from 'lucide-react';

const control = 'min-h-[30px] max-w-full rounded-lg border border-[#BFBFBD] bg-white text-xs text-[#262626] focus-within:border-[#626262]';

export function FilterBar({ search, label, children }) {
  return (
    <div className="flex flex-col items-stretch gap-2.5 rounded-xl border border-[#BFBFBD] bg-[#E9E5DC] p-2.5 lg:flex-row lg:items-center lg:justify-between">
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
      className={`${control} inline-flex cursor-pointer items-center gap-1.5 px-2.5 py-1.5 font-semibold transition-colors aria-pressed:border-[#262626] aria-pressed:bg-[#262626] aria-pressed:text-white hover:bg-[#F2EFE9] aria-pressed:hover:bg-[#262626] disabled:cursor-default disabled:opacity-50`}>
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

export function FilterDate({ label, ...props }) {
  return (
    <label className={`${control} flex items-center gap-1.5 px-2.5 py-1.5`}>
      <span className="text-stone-500">{label}</span>
      <input type="date" className="min-w-0 cursor-pointer bg-transparent focus:outline-none" {...props} />
    </label>
  );
}
