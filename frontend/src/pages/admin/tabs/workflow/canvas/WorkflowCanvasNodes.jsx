import React from 'react';
import { Handle, Position } from '@xyflow/react';
import { AlertTriangle, BatteryLow, CornerDownLeft, Flag, Infinity as InfinityIcon, Navigation, Play, Repeat, RotateCw, Zap } from 'lucide-react';
import { isChargerMove, workflowStepLabel } from '../../../../../utils/workflowExecution';
import { CONVERSATION_ACTIVITY_LABELS, WORKFLOW_DEVICE_LABELS } from '../../../../../utils/workflowLiveStatus';
import { useLanguage } from '../../../../../context/LanguageContext';
import { useRobotControlText } from '../../../../../context/RobotControlLanguage';
import { STEP_SCRATCH_THEMES } from '../workflowConstants';
import { triggerLabel } from '../WorkflowTriggerPanel';

export const OK_COLOR = '#16a34a';
export const ERROR_COLOR = '#dc2626';
export const BATTERY_COLOR = '#d97706';
export const SCREEN_COLOR = '#2563eb';
export const GUEST_COLOR = '#9333ea';
const OUTPUT_ROW = 22;
const HEADER = 58;

const handleStyle = (color) => ({ width: 11, height: 11, background: color, border: '2px solid #fff' });

function communicateActivityLabel(activity) {
  switch (activity) {
    case 'DIRECTIONS':
    case 'GUIDANCE_CONFIRMATION':
    case 'GUIDANCE_PENDING':
    case 'GUIDING':
    case 'GUIDANCE_STOPPING':
      return 'Đang dẫn đường';
    case 'GUIDANCE_RETURNING':
      return CONVERSATION_ACTIVITY_LABELS[activity];
    case 'THINKING':
    case 'RESPONDING':
    case 'RECOMMENDING':
      return 'Đang trả lời thông tin';
    case 'VERIFYING_ROOM':
    case 'REQUESTING':
      return 'Đang yêu cầu dịch vụ';
    case 'VIDEO_CALL':
      return 'Đang kết nối nhân viên';
    default:
      return null;
  }
}

function StartNode({ data, selected }) {
  const rc = useRobotControlText();
  // Guest demo scenarios have no trigger to configure.
  if (data?.guestDemo) return <div className="flex items-center gap-1.5 rounded-full bg-stone-900 text-white px-4 py-2 text-xs font-bold shadow">
    <Play className="w-3.5 h-3.5" />{rc(data?.parallel ? 'Start · Robot lane' : 'Start')}
    <Handle type="source" id="ok" position={Position.Right} style={handleStyle(OK_COLOR)} />
  </div>;
  return <div className={`relative rounded-xl bg-stone-900 text-white shadow ${selected ? 'ring-2 ring-offset-2 ring-stone-500' : ''}`}>
    <button type="button" disabled={!data.onConfigure} onClick={(event) => { event.stopPropagation(); data.onConfigure(); }}
      className="nodrag nopan block w-full rounded-xl px-4 py-2 text-left text-xs" aria-label="Cấu hình Trigger">
      <span className="flex items-center gap-1.5 font-bold"><Zap className="h-3.5 w-3.5" />Trigger</span>
      <span className="mt-0.5 block max-w-36 truncate text-[10px] text-stone-300">
        {triggerLabel(data.triggerType)}{data.triggerType === 'SCHEDULE' && ` · ${data.scheduleCount} lịch`}
      </span>
    </button>
    <Handle type="source" id="ok" position={Position.Right} style={handleStyle(OK_COLOR)} />
  </div>;
}

function EndNode() {
  const rc = useRobotControlText();
  return <div className="flex items-center gap-1.5 rounded-full bg-white border-2 border-stone-800 text-stone-800 px-4 py-2 text-xs font-bold shadow">
    <Handle type="target" position={Position.Left} style={handleStyle('#57534e')} />
    <Flag className="w-3.5 h-3.5" />{rc('End')}
  </div>;
}

function BatteryNode({ data, selected }) {
  return <div className={`rounded-xl border-2 bg-amber-50 px-3 py-2 text-xs shadow min-w-[190px] ${selected ? 'border-amber-600 ring-2 ring-amber-300' : 'border-amber-400'}`}>
    <div className="flex items-center gap-1.5 font-bold text-amber-900"><BatteryLow className="w-4 h-4" />Khi pin dưới</div>
    <label className="mt-1 flex items-center gap-1 text-amber-900">
      <input
        type="number" min="5" max="90" step="1" key={data.threshold} defaultValue={data.threshold}
        aria-label="Ngưỡng pin yếu (%)" readOnly={data.readOnly}
        onBlur={(e) => data.onThreshold?.(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        className="nodrag nopan w-14 rounded border border-amber-300 bg-white px-1 py-0.5 font-mono"
      />%
      <span className="text-[10px] text-amber-700">· bỏ dở tuyến</span>
    </label>
    <Handle type="target" position={Position.Left} isConnectable={false} style={handleStyle(BATTERY_COLOR)} />
    <Handle type="source" id="ok" position={Position.Right} style={handleStyle(BATTERY_COLOR)} />
  </div>;
}

function StepNode({ data, selected }) {
  const rc = useRobotControlText();
  const { language } = useLanguage();
  const { step, index, outputs, issues = [], lane, live = [] } = data;
  const theme = STEP_SCRATCH_THEMES[step.type] || STEP_SCRATCH_THEMES.WAIT;
  const Icon = theme.icon;
  const typeLabel = workflowStepLabel(step.type, language);
  const retries = step.params?.on_error?.retry_count || 0;
  const charger = isChargerMove(step);
  const border = live.length ? OK_COLOR : issues.length ? '#f59e0b' : selected ? theme.accent : theme.border;
  const height = HEADER + Math.max(0, outputs.length - 1) * OUTPUT_ROW;
  return <div
    title={issues.join('\n') || undefined}
    className={`relative rounded-xl bg-white shadow-sm text-xs w-[210px] ${selected ? 'ring-2 ring-stone-300' : ''}`}
    style={{ border: `2px solid ${border}`, minHeight: height }}
  >
    <Handle type="target" position={Position.Left} style={handleStyle('#57534e')} />
    <div className="flex items-start gap-2 px-3 pt-2 pr-14">
      <span className="mt-0.5 rounded-md p-1" style={{ background: `${theme.accent}15`, color: theme.accent }}><Icon className="w-3.5 h-3.5" /></span>
      <div className="min-w-0">
        <p className="font-bold text-stone-900 truncate">{index + 1}. {step.title || step.type}</p>
        <p className="text-[10px] text-stone-500 truncate">{charger ? 'Trạm sạc gần nhất (chọn lúc chạy)' : typeLabel}</p>
      </div>
    </div>
    <div className="flex flex-wrap gap-1 px-3 pb-2 pt-1">
      {data.forever && <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1 text-[10px] font-bold text-amber-900"><InfinityIcon className="w-3 h-3" />Chạy hoài</span>}
      {lane === 'screen' && <span className="inline-flex items-center gap-0.5 rounded bg-blue-50 px-1 text-[10px] text-blue-800"><Repeat className="w-3 h-3" />Màn hình</span>}
      {lane === 'guest' && <span className="inline-flex items-center gap-0.5 rounded bg-purple-50 px-1 text-[10px] text-purple-800"><CornerDownLeft className="w-3 h-3" />Gặp khách</span>}
      {retries > 0 && <span className="inline-flex items-center gap-0.5 rounded bg-sky-50 px-1 text-[10px] text-sky-800"><RotateCw className="w-3 h-3" />{retries}</span>}
      {issues.length > 0 && <span className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1 text-[10px] text-amber-800"><AlertTriangle className="w-3 h-3" />Cần sửa</span>}
    </div>
    {live.length > 0 && (
      <div role="status" className="mt-1 space-y-1 rounded-b-lg border-t border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[10px] text-emerald-950">
        {live.map(({ source, activity }) => {
          const label = step.type === 'COMMUNICATE' ? communicateActivityLabel(activity) : null;
          return (
            <div key={source}>
              <p className="font-semibold">{WORKFLOW_DEVICE_LABELS[source] || 'Robot'} · Đang chạy</p>
              {label && <p>{label}</p>}
            </div>
          );
        })}
      </div>
    )}
    {outputs.map((out, i) => {
      const top = 24 + i * OUTPUT_ROW;
      const color = out.error ? ERROR_COLOR : OK_COLOR;
      const label = out.error ? rc('Error') : out.handle === 'timeout' ? rc('Timeout') : out.handle === 'cancel' ? rc('Cancel') : out.label;
      return <React.Fragment key={out.handle}>
        {label && <span className="absolute right-3 text-[9px] font-semibold" style={{ top: top - 7, color }}>{label}</span>}
        <Handle type="source" id={out.handle} position={Position.Right} style={{ ...handleStyle(color), top }} />
      </React.Fragment>;
    })}
  </div>;
}

function EscortNode({ data }) {
  const { language } = useLanguage();
  const english = language === 'English';
  const live = {
    GUIDANCE_PENDING: 'Preparing to guide',
    GUIDING: 'Guiding',
    GUIDANCE_STOPPING: 'Stopping guidance',
    GUIDANCE_RETURNING: 'Returning to the route',
  }[data.activity];
  return <div className="w-48 rounded-lg border border-violet-300 bg-violet-50 px-3 py-2 text-violet-950 shadow-sm">
    <Handle type="target" position={Position.Left} isConnectable={false} style={handleStyle(GUEST_COLOR)} />
    <div className="flex items-center gap-2 text-xs font-semibold">
      <Navigation className="h-4 w-4" />{english ? 'Guide guest' : 'Dẫn đường'}
    </div>
    {live && <div role="status" className="mt-1 text-[10px]">
      {english ? live : CONVERSATION_ACTIVITY_LABELS[data.activity]}
    </div>}
    <Handle type="source" position={Position.Right} isConnectable={false} style={handleStyle(GUEST_COLOR)} />
  </div>;
}

export const NODE_TYPES = {
  start: StartNode, end: EndNode, battery: BatteryNode, step: StepNode, escort: EscortNode,
};
