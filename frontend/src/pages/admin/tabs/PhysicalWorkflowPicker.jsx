import React, { useState } from 'react';
import { ArrowLeft, ArrowLeftRight, Bot, Check, ChevronRight, List, Monitor, Search, X } from 'lucide-react';
import { routeBindingForMap, workflowUsesVehicle } from '../../../utils/physicalMapRoute';
import { displayStepTitle } from './workflow/workflowConstants';

const searchable = (value) => String(value ?? '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replaceAll('đ', 'd').trim();

export const routeStepLabel = (step, vi) =>
  displayStepTitle(step, vi ? 'VI' : 'EN').replace(/\s*\(FOLLOW_ROUTE\)$/i, '');

export function PhysicalWorkflowPicker({
  vi, workflows, selected, running, locked, loading, routes, mapId, stepId, onSelect, changing, setChanging,
  children, showSteps = true, loadError = '',
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const text = (vn, en) => vi ? vn : en;
  const vehicleLabel = text('Xe thật', 'Robot');
  const screenLabel = text('Màn hình', 'Screen');
  const type = (wf) => workflowUsesVehicle(wf) ? vehicleLabel : screenLabel;
  const steps = selected?.steps?.filter((step) => step.type === 'FOLLOW_ROUTE') || [];
  const assigned = (step) => {
    const id = routeBindingForMap(step, routes, mapId).route_id;
    return routes.some((route) => route.id === id && route.execution_config.route.map_id === mapId);
  };
  const choose = async (wf) => {
    if (wf?.id !== selected?.id) {
      const first = wf?.steps?.find((step) => step.type === 'FOLLOW_ROUTE');
      if ((await onSelect(wf, first?.step_id)) === false) return;
    }
    setChanging(false);
    setQuery('');
  };

  if (!selected || (changing && !running)) {
    const needle = searchable(query);
    const results = workflows.filter((wf) =>
      (filter === 'all' || workflowUsesVehicle(wf) === (filter === 'robot'))
      && (!needle || searchable(wf.name).includes(needle)));
    const searchLabel = text('Tìm workflow', 'Search workflows');
    return <section className="pm-library">
      {selected && <div className="pm-row">
        <button type="button" className="pm-link" onClick={() => setChanging(false)}>
          <ArrowLeft size={15} />{text('Quay lại', 'Go back')}
        </button>
        <button type="button" className="pm-link" disabled={locked} onClick={() => choose(null)}>
          <X size={14} />{text('Bỏ chọn', 'Clear selection')}
        </button>
      </div>}
      <div className="pm-search">
        <Search size={16} />
        <input type="search" aria-label={searchLabel} placeholder={searchLabel + '…'} value={query}
          onChange={(event) => setQuery(event.target.value)} />
        {query && <button type="button" onClick={() => setQuery('')} aria-label={text('Xóa tìm kiếm', 'Clear search')}>
          <X size={15} />
        </button>}
      </div>
      <div className="pm-filters" role="group" aria-label={text('Loại workflow', 'Workflow type')}>
        {[['all', List, text('Tất cả', 'All')], ['robot', Bot, vehicleLabel], ['screen', Monitor, screenLabel]].map(([key, Icon, label]) =>
          <button type="button" key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
            <Icon size={15} aria-hidden="true" />{label}
          </button>)}
      </div>
      {loading ? <p role="status">{text('Đang tải thư viện…', 'Loading library…')}</p> :
        <p className="pm-library-count" role="status">{results.length} workflow</p>}
      {!loading && !loadError && !results.length && <div className="pm-empty">
        {workflows.length ? <>
          <p>{text('Không tìm thấy workflow phù hợp.', 'No matching workflows.')}</p>
          <button type="button" className="pm-link" onClick={() => { setQuery(''); setFilter('all'); }}>
            {text('Xóa bộ lọc', 'Clear filters')}
          </button>
        </> : text('Chưa có workflow. Tạo và lưu workflow trong mục Tự động hóa.', 'Create and save a workflow in Automation.')}
      </div>}
      <ul>
        {results.map((wf) => (
          <li key={wf.id}>
            <button type="button" className="pm-library-item" disabled={locked}
              aria-current={wf.id === selected?.id} onClick={() => choose(wf)}>
              <span className="pm-wf-title">
                <strong title={wf.name}>{wf.name}</strong>
                <span>{type(wf)} · {wf.steps?.length || 0} {text('bước', 'steps')} · <span data-enabled={!!wf.is_active}>
                  {wf.is_active ? text('Đã bật', 'Enabled') : text('Đang tắt', 'Disabled')}</span>
                </span>
              </span>
              {wf.id === selected?.id ? <Check size={16} /> : <ChevronRight size={16} />}
            </button>
          </li>
        ))}
      </ul>
    </section>;
  }

  return <section>
    <div className="pm-selected-workflow">
      <div className="pm-wf-title">
        <h3 title={selected.name}>{selected.name}</h3>
        <span>{running ? text('Lượt chạy hiện tại', 'Current run') : type(selected)}
          {selected.steps && ` · ${selected.steps.length} ${text('bước', 'steps')}`}
        </span>
      </div>
      {!running && <button type="button" className="pm-change" disabled={locked} onClick={() => setChanging(true)}
        aria-label={text('Đổi workflow', 'Change workflow')}>
        <ArrowLeftRight size={14} />{text('Đổi', 'Change')}
      </button>}
    </div>
    {children}
    {!running && showSteps && steps.length > 0 && <div className="pm-route-steps">
      <div className="pm-row">
        <h4>{text('Bước đi theo tuyến', 'Route steps')}</h4>
        <span>{steps.filter(assigned).length}/{steps.length} {text('đã gán', 'assigned')}</span>
      </div>
      <div className="pm-step-list">
        {steps.map((step) => {
          const active = step.step_id === stepId;
          const ready = assigned(step);
          const title = routeStepLabel(step, vi);
          return <button type="button" key={step.step_id} disabled={locked} aria-pressed={active}
            onClick={() => !active && onSelect(selected, step.step_id)}>
            <span className="pm-step-index">{selected.steps.indexOf(step) + 1}</span>
            <span className="pm-step-name" title={title}>{title}</span>
            <span className="pm-step-status" data-ready={ready}>
              {ready && <Check size={13} />}{ready ? text('Đã gán', 'Assigned') : text('Chưa gán', 'Pending')}
            </span>
          </button>;
        })}
      </div>
    </div>}
  </section>;
}
