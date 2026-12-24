import React, { useState } from 'react';
import { Bot, Check, ChevronRight, Monitor, Route, Search } from 'lucide-react';
import { routeBindingForMap, workflowUsesVehicle } from '../../../utils/physicalMapRoute';
import { displayStepTitle } from './workflow/workflowConstants';

const searchable = (value) => String(value ?? '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replaceAll('đ', 'd').trim();

export function PhysicalWorkflowPicker({
  vi, workflows, selected, running, locked, loading, routes, mapId, stepId, onSelect, changing, setChanging,
}) {
  const [query, setQuery] = useState('');
  const text = (vn, en) => vi ? vn : en;
  const steps = selected?.steps?.filter((step) => step.type === 'FOLLOW_ROUTE') || [];
  const assigned = (step) => {
    const id = routeBindingForMap(step, routes, mapId).route_id;
    return routes.some((route) => route.id === id && route.execution_config.route.map_id === mapId);
  };
  const showList = !selected || (changing && !running);
  const needle = searchable(query);
  const results = needle ? workflows.filter((wf) => searchable(wf.name).includes(needle)) : workflows;
  const searchLabel = text('Tìm workflow', 'Search workflows');
  const type = (wf) => workflowUsesVehicle(wf) ? text('Xe thật', 'Physical robot') : text('Màn hình', 'Screen');
  const choose = async (wf) => {
    if (wf?.id !== selected?.id) {
      const first = wf?.steps?.find((step) => step.type === 'FOLLOW_ROUTE');
      if ((await onSelect(wf, first?.step_id)) === false) return;
    }
    setChanging(false);
    setQuery('');
  };
  if (showList) return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="font-bold">{text('Chọn workflow', 'Select workflow')} · {results.length}</h3>
        {selected && <button type="button" onClick={() => setChanging(false)}
          className="font-semibold text-[#155f55] underline">{text('Quay lại', 'Go back')}</button>}
      </div>
      {selected && <button type="button" disabled={locked} onClick={() => choose(null)}
        className="flex w-full items-center justify-between gap-2 rounded-lg bg-[#f5f0e6] px-3 py-2 text-left font-semibold text-stone-700">
        <span className="truncate">{selected.name}</span>
        <span className="shrink-0 text-xs text-[#155f55] underline">{text('Bỏ chọn', 'Clear')}</span>
      </button>}
      <label className="flex items-center gap-2 rounded-lg border border-[#d9d1c3] bg-white px-3 text-[#686259] focus-within:border-[#22796e]">
        <Search size={15} />
        <input type="search" aria-label={searchLabel} placeholder={searchLabel + '…'} value={query}
          onChange={(event) => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent text-[13px] text-stone-900" />
      </label>
      {loading && <p role="status">{text('Đang tải thư viện…', 'Loading library…')}</p>}
      {!loading && !results.length && <p role="status" className="rounded-lg border border-dashed border-[#d9d1c3] p-4 text-center leading-relaxed text-stone-600">
        {workflows.length ? text('Không tìm thấy workflow phù hợp.', 'No matching workflows.')
          : text('Chưa có workflow. Tạo và lưu workflow trong mục Tự động hóa.', 'Create and save a workflow in Automation.')}
      </p>}
      <ul className="space-y-2">
        {results.map((wf) => {
          const vehicle = workflowUsesVehicle(wf);
          const Icon = vehicle ? Bot : Monitor;
          return <li key={wf.id}>
            <button type="button" disabled={locked} onClick={() => choose(wf)}
              className="flex w-full items-center gap-2.5 rounded-xl border border-[#e2daca] bg-white p-3 text-left transition-colors hover:border-[#7aac9f] hover:bg-[#f5faf8] disabled:opacity-60">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[#edf5f2] text-[#155f55]"><Icon size={18} /></span>
              <span className="min-w-0 flex-1">
                <strong className="block break-words text-[13px] leading-5">{wf.name}</strong>
                <span className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-stone-600">
                  {type(wf)} · {wf.steps?.length || 0} {text('bước', 'steps')} ·
                  <span className={wf.is_active ? 'font-semibold text-[#166354]' : 'text-stone-500'}>
                    {wf.is_active ? text('Đã bật', 'Enabled') : text('Đang tắt', 'Disabled')}
                  </span>
                </span>
              </span>
              {wf.id === selected?.id ? <Check size={15} /> : <ChevronRight size={15} />}
            </button>
          </li>;
        })}
      </ul>
    </section>
  );

  return <section className="space-y-3">
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0">
        <h3 className="break-words text-[15px] font-bold leading-5">{selected.name}</h3>
        <p className="mt-1 text-xs text-stone-600">
          {running ? text('Lượt chạy hiện tại', 'Current run') : type(selected)}
          {selected.steps && ` · ${selected.steps.length} ${text('bước', 'steps')}`}
        </p>
      </div>
      {!running && <button type="button" disabled={locked} onClick={() => setChanging(true)}
        className="shrink-0 rounded-lg border border-[#d9d1c3] bg-white px-3 py-2 font-semibold hover:bg-[#f4eee3] disabled:opacity-50">
        {text('Đổi', 'Change')}
      </button>}
    </div>
    {!running && steps.length > 0 && <div className="space-y-2">
      <h4 className="flex items-center gap-1.5 font-bold">
        <Route size={15} />{text('Gán tuyến theo bước', 'Assign routes')}
        <span className="ml-auto text-[11px] font-medium text-stone-600">
          {steps.filter(assigned).length}/{steps.length} {text('đã gán', 'assigned')}
        </span>
      </h4>
      <div className="max-h-44 space-y-1 overflow-auto">
        {steps.map((step) => {
          const active = step.step_id === stepId;
          const ready = assigned(step);
          return <button type="button" key={step.step_id} disabled={locked} aria-pressed={active}
            onClick={() => !active && onSelect(selected, step.step_id)}
            className={`flex w-full items-center gap-2 rounded-lg border p-2 text-left disabled:opacity-60 ${active
              ? 'border-[#88b7aa] bg-[#ebf5f0] text-[#164f47]' : 'border-[#dfd9cc] bg-white hover:bg-[#f6f2e9]'}`}>
            <span className="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-[#155f55] text-[11px] text-white">{selected.steps.indexOf(step) + 1}</span>
            <span className="min-w-0 flex-1 break-words font-semibold">{displayStepTitle(step, vi ? 'VI' : 'EN')}</span>
            {ready ? <Check size={15} className="shrink-0 text-[#155f55]" aria-label={text('Đã gán', 'Assigned')} />
              : <span className="shrink-0 text-[11px] text-amber-800">{text('Chưa gán', 'Pending')}</span>}
          </button>;
        })}
      </div>
    </div>}
  </section>;
}
