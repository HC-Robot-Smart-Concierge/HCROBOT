import React, { useState } from 'react';
import { BatteryCharging, BatteryLow, Columns2, Plus, X } from 'lucide-react';
import { ADDABLE_OTTO_STEP_TYPES, OTTO_STEP_TYPES, STEP_SCRATCH_THEMES, stepTypeDescription, stepTypeLabel } from '../workflowConstants';
import { useLanguage } from '../../../../../context/LanguageContext';

// Where a step runs, shown after its name.
const RUNS_ON_VI = { MOVE: 'Robot', FOLLOW_ROUTE: 'Robot', WAIT: 'Robot, Màn hình' };
const RUNS_ON_EN = { MOVE: 'Robot', FOLLOW_ROUTE: 'Robot', WAIT: 'Robot, Screen' };

export function createStep(type, overrides = {}) {
  const def = OTTO_STEP_TYPES.find((item) => item.type === type);
  return {
    step_id: `step-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    type,
    title: def?.label || type,
    params: JSON.parse(JSON.stringify(def?.defaultParams || {})),
    ...overrides,
  };
}

/** Real robot: drives to the charger nearest the robot, picked at run time (no coordinates). */
export function createChargerStep() {
  return createStep('MOVE', {
    title: 'Về trạm sạc gần nhất',
    params: { target_type: 'CHARGER', target_value: 'NEAREST_CHARGER', waypoint_name: 'Trạm sạc gần nhất', speed: 0.35, timeout_sec: 120 },
  });
}

export function NodePalette({ robotMode, hasBatteryBranch, hasParallel = false, onAdd, onAddBattery, onEnableParallel }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const runsOn = vi ? RUNS_ON_VI : RUNS_ON_EN;
  const [open, setOpen] = useState(false);
  const pick = (action) => { action(); setOpen(false); };
  return <div className="absolute left-3 top-3 z-10">
    <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
      className="flex items-center gap-1.5 rounded-lg bg-[#9E8055] px-3 py-2 text-xs font-bold text-white shadow hover:bg-[#86693F]">
      {open ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}{vi ? 'Thêm node' : 'Add node'}
    </button>
    {open && <div role="menu" className="mt-2 w-72 max-h-[60vh] overflow-y-auto rounded-xl border border-[#D3BF9C] bg-white p-2 shadow-xl space-y-1">
      {robotMode && <>
        <p className="px-2 pt-1 text-[10px] font-bold uppercase tracking-wide text-stone-500">{vi ? 'Xe thật' : 'Physical robot'}</p>
        {!hasParallel && onEnableParallel && <button type="button" role="menuitem" onClick={() => pick(onEnableParallel)}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-blue-50">
          <Columns2 className="w-4 h-4 text-blue-600" /><span><b>{vi ? 'Chạy quảng cáo' : 'Play ads'}</b><br /><span className="text-stone-500">{vi ? 'Vừa đi tuyến vừa quảng cáo, gặp người thì nói chuyện' : 'Play ads while following route and talk to detected guests'}</span></span>
        </button>}
        <button type="button" role="menuitem" onClick={() => pick(() => onAdd(createChargerStep()))}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-stone-100">
          <BatteryCharging className="w-4 h-4 text-emerald-700" /><span><b>{vi ? 'Về trạm sạc gần nhất' : 'Go to nearest charger'}</b><br /><span className="text-stone-500">{vi ? 'Chọn trạm sạc gần xe nhất lúc chạy' : 'Pick the nearest charging station at run time'}</span></span>
        </button>
        {!hasBatteryBranch && <button type="button" role="menuitem" onClick={() => pick(onAddBattery)}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-amber-50">
          <BatteryLow className="w-4 h-4 text-amber-600" /><span><b>{vi ? 'Nhánh pin yếu' : 'Low-battery branch'}</b><br /><span className="text-stone-500">{vi ? 'Khi pin dưới ngưỡng thì bỏ dở tuyến' : 'Abort route when battery drops below threshold'}</span></span>
        </button>}
        <p className="px-2 pt-2 text-[10px] font-bold uppercase tracking-wide text-stone-500">{vi ? 'Khối lệnh' : 'Step blocks'}</p>
      </>}
      {ADDABLE_OTTO_STEP_TYPES.map((item) => {
        const Icon = (STEP_SCRATCH_THEMES[item.type] || STEP_SCRATCH_THEMES.WAIT).icon;
        return <button key={item.type} type="button" role="menuitem" onClick={() => pick(() => onAdd(createStep(item.type)))}
          title={stepTypeDescription(item.type, language)}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-stone-100">
          <Icon className="w-4 h-4 shrink-0 text-stone-600" />
          <span>{stepTypeLabel(item.type, language)} <span className="whitespace-nowrap text-stone-500">({runsOn[item.type] || (vi ? 'Màn hình' : 'Screen')})</span></span>
        </button>;
      })}
    </div>}
  </div>;
}
