import React from 'react';
import { Zap } from 'lucide-react';
import { WorkflowScheduleSettings } from './WorkflowExecutionSettings';
import { useLanguage } from '../../../../context/LanguageContext';

const TRIGGERS = {
  VI: {
    MANUAL: 'Thủ công',
    SCHEDULE: 'Theo lịch',
    MANUAL_DISPATCH: 'Lễ tân kích hoạt',
    KIOSK_TOUCH: 'Khách chạm màn hình robot',
    GUEST_TAP: 'Khách chạm màn hình',
    PATROL_LOOP: 'Tuần tra lặp và phát loa quảng bá',
  },
  EN: {
    MANUAL: 'Manual',
    SCHEDULE: 'Scheduled',
    MANUAL_DISPATCH: 'Reception dispatch',
    KIOSK_TOUCH: 'Robot screen touch',
    GUEST_TAP: 'Guest touch',
    PATROL_LOOP: 'Patrol loop & broadcast',
  },
};

const triggerValue = (type) => type && type !== 'AUTO_DETECT' ? type : 'MANUAL';

export function triggerLabel(type, language = 'VI') {
  const value = triggerValue(type);
  const table = language === 'EN' ? TRIGGERS.EN : TRIGGERS.VI;
  return Object.hasOwn(table, value) ? table[value] : (language === 'EN' ? 'Legacy setting' : 'Thiết lập cũ');
}

export function WorkflowTriggerPanel({ workflow, onWorkflowMetaChange, scheduleCoverage, readOnly = false }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const triggers = vi ? TRIGGERS.VI : TRIGGERS.EN;
  const value = triggerValue(workflow.trigger_type);

  return (
    <section className="space-y-4 rounded-xl border border-[#D3BF9C] bg-white p-4" aria-label={vi ? 'Cấu hình node kích hoạt' : 'Trigger node configuration'}>
      <h4 className="flex items-center gap-2 text-base font-bold text-stone-900"><Zap className="h-4 w-4" />Trigger</h4>
      {readOnly ? <dl className="space-y-1 text-xs text-stone-700">
        <dt className="font-bold">{vi ? 'Cách khởi chạy' : 'Start method'}</dt>
        <dd>{triggers[value] || value}</dd>
      </dl> : <label className="block space-y-1 text-xs font-bold text-stone-700">
        <span>{vi ? 'Cách khởi chạy' : 'Start method'}</span>
        <select value={value} onChange={(event) => onWorkflowMetaChange('trigger_type', event.target.value)}
          className="w-full rounded-lg border border-[#D3BF9C] bg-white px-3 py-2">
          {Object.entries(triggers).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
          {!Object.hasOwn(triggers, value) && <option value={value}>{vi ? `Giữ thiết lập cũ (${value})` : `Keep legacy setting (${value})`}</option>}
        </select>
      </label>}
      {value === 'SCHEDULE' && <WorkflowScheduleSettings workflow={workflow} onChange={onWorkflowMetaChange} scheduleCoverage={scheduleCoverage} readOnly={readOnly} />}
    </section>
  );
}
