import React, { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { previewWorkflowSchedule } from '../../../../services/workflowApi';
import { executionConfig, WEEK_DAYS } from '../../../../utils/workflowExecution';
import { useSystemSettings } from '../../../../context/SystemSettingsContext';

const inputClass = 'w-full px-3 py-2 rounded-lg border border-stone-300 bg-white text-xs focus:outline-none focus:border-stone-800';

export function WorkflowScheduleSettings({ workflow, onChange }) {
  const { timezone: systemTimezone } = useSystemSettings();
  const config = executionConfig(workflow.execution_config);
  const { execution_mode, schedules } = config;
  const [preview, setPreview] = useState([]);
  const [previewState, setPreviewState] = useState('');
  const hasEnabledSchedule = schedules.some((item) => item.enabled);
  const previewKey = JSON.stringify({ execution_mode, schedules });

  useEffect(() => {
    setPreview([]);
    if (!hasEnabledSchedule) { setPreviewState(''); return undefined; }
    const controller = new AbortController();
    setPreviewState('Đang tính lịch…');
    const timer = setTimeout(() => {
      previewWorkflowSchedule(JSON.parse(previewKey), controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) { setPreview(data.occurrences); setPreviewState(''); }
        })
        .catch((err) => { if (!controller.signal.aborted) setPreviewState(err.message); });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [previewKey, hasEnabledSchedule]);

  const update = (schedules) => onChange('execution_config', { ...config, schedules });
  const updateSchedule = (index, patch) => update(schedules.map((item, i) => i === index ? { ...item, ...patch } : item));

  return (
    <div className="space-y-4">
      {execution_mode === 'SCREEN' && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">Lịch của chế độ Màn hình dùng để xem trước. Xe thật tự chạy khi đến lịch và Navigation sẵn sàng.</p>}
      <div className="flex items-center justify-between gap-2">
        <h5 className="font-bold text-xs text-stone-700">Lịch lặp theo tuần</h5>
        <button type="button" disabled={schedules.length >= 20} onClick={() => update([...schedules, { time: '08:00', days: [0, 1, 2, 3, 4], timezone: systemTimezone, enabled: true }])} className="inline-flex items-center gap-1 text-xs font-bold px-3 py-2 rounded-lg border border-stone-300 hover:bg-stone-50 disabled:opacity-40">
          <Plus className="w-3 h-3" /> Thêm lịch
        </button>
      </div>
      {!schedules.length && <p className="text-xs text-stone-500">Chưa có lịch. Thêm giờ và chọn các ngày muốn chạy.</p>}
      {schedules.map((schedule, index) => (
        <div key={index} className="rounded-lg border border-stone-200 p-3 space-y-3 bg-stone-50/60">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs font-semibold space-y-1"><span>Giờ chạy</span><input aria-label={`Giờ chạy lịch ${index + 1}`} type="time" value={schedule.time} onChange={(e) => updateSchedule(index, { time: e.target.value })} className={inputClass} /></label>
            <label className="text-xs font-semibold space-y-1 flex-1 min-w-40">
              <span>Múi giờ</span>
              <select className={inputClass} value={schedule.timezone} onChange={(e) => updateSchedule(index, { timezone: e.target.value })}>
                <option value="Asia/Ho_Chi_Minh">Việt Nam (UTC+7)</option>
                <option value="Asia/Bangkok">Bangkok (UTC+7)</option>
                <option value="UTC">UTC (UTC+0)</option>
                <option value="Asia/Singapore">Singapore (UTC+8)</option>
                <option value="Asia/Tokyo">Tokyo (UTC+9)</option>
                <option value="America/New_York">New York (UTC-5)</option>
              </select>
            </label>
            <label className="flex items-center gap-2 py-2 text-xs"><input type="checkbox" checked={schedule.enabled} onChange={(e) => updateSchedule(index, { enabled: e.target.checked })} /> Bật lịch</label>
            <button type="button" aria-label={`Xóa lịch ${index + 1}`} onClick={() => update(schedules.filter((_, i) => i !== index))} className="p-2 rounded-lg text-rose-700 hover:bg-rose-50"><Trash2 className="w-4 h-4" /></button>
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label={`Ngày chạy lịch ${index + 1}`}>
            {WEEK_DAYS.map((day, value) => <button type="button" key={day} aria-pressed={schedule.days.includes(value)} onClick={() => updateSchedule(index, { days: schedule.days.includes(value) ? schedule.days.filter((d) => d !== value) : [...schedule.days, value].sort() })} className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${schedule.days.includes(value) ? 'bg-stone-800 text-white border-stone-800' : 'bg-white text-stone-600 border-stone-300'}`}>{day}</button>)}
          </div>
        </div>
      ))}
      <div className="border-t border-stone-200 pt-3 text-xs space-y-2" aria-live="polite">
        <p className="font-bold text-stone-700">
          {systemTimezone === 'Asia/Ho_Chi_Minh'
            ? '5 lần kích hoạt dự kiến · hiển thị theo giờ Việt Nam'
            : `5 lần kích hoạt dự kiến · hiển thị theo múi giờ hệ thống (${systemTimezone})`}
        </p>
        {!workflow.is_active && <p className="text-amber-800">Workflow đang tắt. Các mốc bên dưới chỉ là dự kiến khi bật lại.</p>}
        {previewState && <p className="text-stone-500">{previewState}</p>}
        {!hasEnabledSchedule && <p className="text-stone-500">Không có lịch đang bật.</p>}
        <ol className="space-y-1 text-stone-600">{preview.map((date) => <li key={date}>{new Intl.DateTimeFormat('vi-VN', { timeZone: systemTimezone, weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(date))}</li>)}</ol>
      </div>
    </div>
  );
}
