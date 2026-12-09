import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import { previewWorkflowSchedule } from '../../../../services/workflowApi';
import { executionConfig, robotScheduleConflicts, WEEK_DAYS } from '../../../../utils/workflowExecution';
import { useSystemSettings } from '../../../../context/SystemSettingsContext';
import { useLanguage } from '../../../../context/LanguageContext';

const WEEK_DAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const inputClass = 'w-full px-3 py-2 rounded-lg border border-[#D3BF9C] bg-white text-xs focus:outline-none focus:border-stone-800';
const HOURS_24 = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES_60 = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));
const noBlockedTimes = () => false;

function parseTime24(value) {
  const [rawHour = '08', rawMinute = '00'] = String(value || '08:00').split(':');
  const hour = HOURS_24.includes(rawHour.padStart(2, '0')) ? rawHour.padStart(2, '0') : '08';
  const minute = MINUTES_60.includes(rawMinute.padStart(2, '0')) ? rawMinute.padStart(2, '0') : '00';
  return { hour, minute };
}

function normalizeTypedTime24(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return null;
  let h;
  let m;
  if (clean.includes(':')) {
    const parts = clean.split(':');
    if (parts.length !== 2 || !/^\d{1,2}$/.test(parts[0]) || !/^\d{1,2}$/.test(parts[1])) return null;
    h = Number(parts[0]);
    m = Number(parts[1]);
  } else if (/^\d{3,4}$/.test(clean)) {
    const padded = clean.padStart(4, '0');
    h = Number(padded.slice(0, 2));
    m = Number(padded.slice(2, 4));
  } else if (/^\d{1,2}$/.test(clean)) {
    h = Number(clean);
    m = 0;
  } else {
    return null;
  }
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function Time24Input({ value, onChange, ariaLabel, allowEmpty = false, isBlocked = noBlockedTimes, vi = true }) {
  const { hour, minute } = parseTime24(value);
  const canonical = allowEmpty && !value ? '' : `${hour}:${minute}`;
  const [draft, setDraft] = useState(canonical);
  const [attemptedTime, setAttemptedTime] = useState(null);
  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);
  const hourListRef = useRef(null);
  const minuteListRef = useRef(null);

  useEffect(() => {
    setDraft(canonical);
  }, [canonical]);

  useEffect(() => {
    if (!open) return undefined;
    const centerSelected = (listEl) => {
      if (!listEl) return;
      const selected = listEl.querySelector('[data-selected="true"]');
      if (!selected) return;
      listEl.scrollTop = Math.max(0, selected.offsetTop - listEl.clientHeight / 2 + selected.clientHeight / 2);
    };
    centerSelected(hourListRef.current);
    centerSelected(minuteListRef.current);

    const handleOutside = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    const handleKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const commitDraft = (rawText) => {
    if (allowEmpty && !rawText.trim()) {
      setAttemptedTime(null);
      if (canonical) onChange(null);
      return;
    }
    const normalized = normalizeTypedTime24(rawText);
    setAttemptedTime(normalized);
    if (normalized && !isBlocked(normalized)) {
      setDraft(normalized);
      if (normalized !== canonical) onChange(normalized);
    } else {
      setDraft(canonical);
    }
  };

  const handleInputChange = (event) => {
    let next = event.target.value.replace(/[^\d:]/g, '').slice(0, 5);
    if (/^\d{4}$/.test(next)) {
      next = `${next.slice(0, 2)}:${next.slice(2, 4)}`;
    }
    setDraft(next);
    const complete = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(next);
    setAttemptedTime(complete ? next : null);
    if (complete && !isBlocked(next)) onChange(next);
  };

  const choose = (time) => {
    setAttemptedTime(null);
    onChange(time);
  };
  const blockedMessage = vi ? 'Giờ này trùng lịch của xe.' : 'This time overlaps another robot workflow.';

  return (
    <div ref={containerRef} className="relative">
      <div className="inline-flex items-center rounded-lg border border-[#D3BF9C] bg-white focus-within:border-stone-800">
        <input
          type="text"
          inputMode="numeric"
          aria-label={ariaLabel}
          placeholder="HH:MM"
          maxLength={5}
          value={draft}
          onChange={handleInputChange}
          onBlur={() => commitDraft(draft)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitDraft(draft);
              setOpen(false);
            }
          }}
          className="w-16 px-2.5 py-2 bg-transparent text-xs font-mono font-semibold text-stone-900 focus:outline-none"
        />
        <button
          type="button"
          aria-label={vi ? `Chọn ${ariaLabel}` : `Select ${ariaLabel}`}
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
          className="px-2 py-2 text-stone-500 hover:text-stone-900 border-l border-[#E0D0B4] focus:outline-none cursor-pointer"
        >
          <ChevronDown className="w-3.5 h-3.5" />
        </button>
      </div>
      {attemptedTime && isBlocked(attemptedTime) && (
        <p role="status" className="mt-1 text-[11px] font-medium text-rose-700">{blockedMessage}</p>
      )}

      {open && (
        <div className="absolute left-0 top-full mt-1 z-30 w-36 rounded-xl border border-[#E0D0B4] bg-white shadow-lg p-1.5 grid grid-cols-2 gap-1">
          <div ref={hourListRef} className="relative max-h-44 overflow-y-auto space-y-0.5 pr-0.5">
            <p className="sticky top-0 bg-white px-1.5 py-0.5 text-[10px] font-bold text-stone-500 uppercase">{vi ? 'Giờ' : 'Hour'}</p>
            {HOURS_24.map((h) => {
              const availableMinute = isBlocked(`${h}:${minute}`)
                ? MINUTES_60.find((m) => !isBlocked(`${h}:${m}`))
                : minute;
              const disabled = availableMinute === undefined;
              return (
                <button
                  key={h}
                  type="button"
                  disabled={disabled}
                  title={disabled ? blockedMessage : undefined}
                  data-selected={h === hour ? 'true' : undefined}
                  onClick={() => choose(`${h}:${availableMinute}`)}
                  className={`w-full px-2 py-1 rounded-md text-xs font-mono font-semibold text-center cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                    h === hour ? 'bg-stone-900 text-white' : 'text-stone-700 enabled:hover:bg-stone-100'
                  }`}
                >
                  {h}
                </button>
              );
            })}
          </div>
          <div ref={minuteListRef} className="relative max-h-44 overflow-y-auto space-y-0.5 pl-0.5 border-l border-[#E8DCC6]">
            <p className="sticky top-0 bg-white px-1.5 py-0.5 text-[10px] font-bold text-stone-500 uppercase">{vi ? 'Phút' : 'Min'}</p>
            {MINUTES_60.map((m) => (
              <button
                key={m}
                type="button"
                disabled={isBlocked(`${hour}:${m}`)}
                data-selected={m === minute ? 'true' : undefined}
                onClick={() => {
                  choose(`${hour}:${m}`);
                  setOpen(false);
                }}
                className={`w-full px-2 py-1 rounded-md text-xs font-mono font-semibold text-center cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                  m === minute ? 'bg-stone-900 text-white' : 'text-stone-700 enabled:hover:bg-stone-100'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function WorkflowScheduleSettings({ workflow, onChange, scheduleCoverage, readOnly = false }) {
  const { timezone: systemTimezone } = useSystemSettings();
  const { language } = useLanguage();
  const vi = language === 'VI';
  const weekDays = vi ? WEEK_DAYS : WEEK_DAYS_EN;
  const config = executionConfig(workflow.execution_config);
  const { execution_mode, schedules } = config;
  const [preview, setPreview] = useState([]);
  const [previewState, setPreviewState] = useState('');
  const hasEnabledSchedule = schedules.some((item) => item.enabled);
  const previewKey = JSON.stringify({ execution_mode, schedules });

  useEffect(() => {
    setPreview([]);
    if (readOnly || !hasEnabledSchedule) { setPreviewState(''); return undefined; }
    const controller = new AbortController();
    setPreviewState(vi ? 'Đang tính lịch…' : 'Calculating schedule…');
    const timer = setTimeout(() => {
      previewWorkflowSchedule(JSON.parse(previewKey), controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) { setPreview(data.occurrences); setPreviewState(''); }
        })
        .catch((err) => { if (!controller.signal.aborted) setPreviewState(err.message); });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [previewKey, hasEnabledSchedule, vi, readOnly]);

  if (readOnly) return <div className="space-y-2 text-xs">
    <h5 className="font-bold text-stone-700">{vi ? 'Lịch lặp theo tuần' : 'Weekly schedule'}</h5>
    {!schedules.length && <p className="text-stone-500">{vi ? 'Chưa có lịch.' : 'No schedules yet.'}</p>}
    {schedules.map((schedule, index) => (
      <div key={index} className="space-y-1 rounded-lg border border-[#E0D0B4] bg-stone-50 px-3 py-2">
        <p><strong>{schedule.time}{schedule.end_time ? `–${schedule.end_time}` : ''}</strong>{' '}
          {schedule.end_time && schedule.end_time < schedule.time && (vi ? '(qua ngày hôm sau)' : '(ends the following day)')}</p>
        <p>{schedule.days.map((day) => weekDays[day]).join(', ')} · {schedule.timezone}</p>
        <p className="text-stone-600">{schedule.enabled === false ? (vi ? 'Lịch đang tắt' : 'Schedule disabled') : (vi ? 'Lịch đang bật' : 'Schedule enabled')}</p>
      </div>
    ))}
  </div>;

  const update = (schedules) => onChange('execution_config', { ...config, schedules });
  const updateSchedule = (index, patch) => update(schedules.map((item, i) => i === index ? { ...item, ...patch } : item));

  return (
    <div className="space-y-4">
      {execution_mode === 'SCREEN' && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{vi
        ? 'Workflow chế độ Màn hình sẽ tự chạy đúng lịch khi màn hình Robot đang mở và rảnh. Xe thật tự chạy khi đến lịch và chế độ tự đi sẵn sàng.'
        : 'Screen-mode workflows run automatically on schedule when the Robot screen is open and idle. Physical robot runs start on schedule when Navigation is ready.'}</p>}
      <div className="flex items-center justify-between gap-2">
        <h5 className="font-bold text-xs text-stone-700">{vi ? 'Lịch lặp theo tuần' : 'Weekly schedule'}</h5>
        <button type="button" disabled={schedules.length >= 20} onClick={() => update([...schedules, { time: '08:00', days: [0, 1, 2, 3, 4], timezone: systemTimezone, enabled: true }])} className="inline-flex items-center gap-1 text-xs font-bold px-3 py-2 rounded-lg border border-[#D3BF9C] hover:bg-stone-50 disabled:opacity-40">
          <Plus className="w-3 h-3" /> {vi ? 'Thêm lịch' : 'Add schedule'}
        </button>
      </div>
      {!schedules.length && <p className="text-xs text-stone-500">{vi ? 'Chưa có lịch. Thêm giờ và chọn các ngày muốn chạy.' : 'No schedules yet. Add a time and select days to run.'}</p>}
      {schedules.length > 0 && scheduleCoverage?.at(-1) > 0 && (
        <p className="text-xs text-stone-600">{vi ? 'Giờ mờ trùng với lịch khác của xe vào ngày đã chọn.' : 'Dimmed times overlap another robot workflow on a selected day.'}</p>
      )}
      {schedules.map((schedule, index) => (
        <div key={index} className="rounded-lg border border-[#E0D0B4] p-3 space-y-3 bg-stone-50/60">
          <div className="flex flex-wrap items-end gap-3">
            <div className="text-xs font-semibold space-y-1">
              <span className="block">{vi ? 'Giờ bắt đầu' : 'Start time'}</span>
              <Time24Input
                value={schedule.time}
                onChange={(time) => updateSchedule(index, { time })}
                isBlocked={(time) => robotScheduleConflicts({ ...schedule, time, end_time: null }, scheduleCoverage)}
                ariaLabel={vi ? `Giờ chạy lịch ${index + 1}` : `Schedule ${index + 1} run time`}
                vi={vi}
              />
            </div>
            <div className="space-y-1 text-xs font-semibold">
              <span className="block">{vi ? 'Giờ kết thúc (tùy chọn)' : 'End time (optional)'}</span>
              <Time24Input
                value={schedule.end_time}
                onChange={(end_time) => updateSchedule(index, { end_time })}
                isBlocked={(end_time) => robotScheduleConflicts({ ...schedule, end_time }, scheduleCoverage)}
                ariaLabel={vi ? `Giờ kết thúc lịch ${index + 1}` : `Schedule ${index + 1} end time`}
                allowEmpty
                vi={vi}
              />
            </div>
            <label className="text-xs font-semibold space-y-1 flex-1 min-w-40">
              <span>{vi ? 'Múi giờ' : 'Time zone'}</span>
              <select className={inputClass} value={schedule.timezone} onChange={(e) => updateSchedule(index, { timezone: e.target.value })}>
                <option value="Asia/Ho_Chi_Minh">{vi ? 'Việt Nam (UTC+7)' : 'Vietnam (UTC+7)'}</option>
                <option value="Asia/Bangkok">Bangkok (UTC+7)</option>
                <option value="UTC">UTC (UTC+0)</option>
                <option value="Asia/Singapore">Singapore (UTC+8)</option>
                <option value="Asia/Tokyo">Tokyo (UTC+9)</option>
                <option value="America/New_York">New York (UTC-5)</option>
              </select>
            </label>
            <label className="flex items-center gap-2 py-2 text-xs"><input type="checkbox" checked={schedule.enabled} onChange={(e) => updateSchedule(index, { enabled: e.target.checked })} /> {vi ? 'Bật lịch' : 'Enabled'}</label>
            <button type="button" aria-label={vi ? `Xóa lịch ${index + 1}` : `Delete schedule ${index + 1}`} onClick={() => update(schedules.filter((_, i) => i !== index))} className="p-2 rounded-lg text-rose-700 hover:bg-rose-50"><Trash2 className="w-4 h-4" /></button>
          </div>
          {schedule.end_time && schedule.end_time < schedule.time && (
            <p className="text-xs text-stone-500">{vi ? 'Kết thúc vào ngày hôm sau.' : 'Ends the following day.'}</p>
          )}
          <div className="flex flex-wrap gap-2" role="group" aria-label={vi ? `Ngày chạy lịch ${index + 1}` : `Schedule ${index + 1} days`}>
            {weekDays.map((day, value) => <button type="button" key={day} aria-pressed={schedule.days.includes(value)} onClick={() => updateSchedule(index, { days: schedule.days.includes(value) ? schedule.days.filter((d) => d !== value) : [...schedule.days, value].sort() })} className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${schedule.days.includes(value) ? 'bg-stone-800 text-white border-stone-800' : 'bg-white text-stone-600 border-[#D3BF9C]'}`}>{day}</button>)}
          </div>
        </div>
      ))}
      <div className="border-t border-[#E0D0B4] pt-3 text-xs space-y-2" aria-live="polite">
        <p className="font-bold text-stone-700">
          {systemTimezone === 'Asia/Ho_Chi_Minh'
            ? (vi ? '5 lần kích hoạt dự kiến · hiển thị theo giờ Việt Nam' : 'Next 5 scheduled runs · shown in Vietnam time')
            : (vi ? `5 lần kích hoạt dự kiến · hiển thị theo múi giờ hệ thống (${systemTimezone})` : `Next 5 scheduled runs · shown in system time zone (${systemTimezone})`)}
        </p>
        {!workflow.is_active && <p className="text-amber-800">{vi ? 'Workflow đang tắt. Các mốc bên dưới chỉ là dự kiến khi bật lại.' : 'Workflow is inactive. Upcoming times below take effect once enabled.'}</p>}
        {previewState && <p className="text-stone-500">{previewState}</p>}
        {!hasEnabledSchedule && <p className="text-stone-500">{vi ? 'Không có lịch đang bật.' : 'No enabled schedules.'}</p>}
        <ol className="space-y-1 text-stone-600">{preview.map((date) => <li key={date}>{new Intl.DateTimeFormat(vi ? 'vi-VN' : 'en-US', { timeZone: systemTimezone, weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(date))}</li>)}</ol>
      </div>
    </div>
  );
}
