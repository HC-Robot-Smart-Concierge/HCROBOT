import React from 'react';
import { ADDABLE_OTTO_STEP_TYPES } from '../workflow/workflowConstants';

export const StudioWorkflowPanel = ({
  activeWf,
  onAddStep,
  onMoveStep,
  onRemoveStep,
  isSimulating,
  simStepIndex,
  simLogs,
  setHighlightedWpId,
}) => {
  return (
    <div className="flex-1 min-h-0 flex flex-col p-3 overflow-y-auto space-y-2">
      {/* Add Step Dropdown */}
      <div className="flex items-center gap-2 shrink-0 pb-1">
        <span className="text-[10px] font-semibold" style={{ color: '#4E4A42' }}>
          Thêm Step:
        </span>
        <select
          onChange={(e) => {
            if (e.target.value) {
              onAddStep(e.target.value);
              e.target.value = '';
            }
          }}
          defaultValue=""
          className="flex-1 px-2 py-1 rounded text-xs font-bold border cursor-pointer focus:outline-none"
          style={{ backgroundColor: '#252823', color: '#FAF6EB', borderColor: '#252823' }}
        >
          <option value="" disabled>
            + Chọn bước chuẩn Otto
          </option>
          {ADDABLE_OTTO_STEP_TYPES.map((st) => (
            <option key={st.type} value={st.type}>
              {st.label}
            </option>
          ))}
        </select>
      </div>

      {/* Steps Cards */}
      <div className="space-y-2 flex-1 overflow-y-auto pr-1">
        {(activeWf?.steps || []).map((step, idx) => {
          const isCurrentSim = simStepIndex === idx;
          const isMove = step.type === 'MOVE';

          return (
            <div
              key={step.step_id || idx}
              className={`p-2.5 rounded-xl border text-xs space-y-1.5 transition-all ${
                isCurrentSim ? 'ring-2 ring-emerald-500 shadow-md' : ''
              }`}
              style={{
                backgroundColor: isCurrentSim ? '#F0FDF4' : '#FCFAF4',
                borderColor: isCurrentSim ? '#10B981' : '#E2D8C8',
              }}
              onMouseEnter={() => {
                if (isMove && step.params?.target_waypoint_id) {
                  setHighlightedWpId(step.params.target_waypoint_id);
                }
              }}
              onMouseLeave={() => setHighlightedWpId(null)}
            >
              {/* Step Header */}
              <div className="flex items-center justify-between gap-1 border-b pb-1.5" style={{ borderColor: '#E0D0B4' }}>
                <div className="flex items-center gap-1.5 truncate">
                  <span
                    className="w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-bold shrink-0"
                    style={{ backgroundColor: '#252823', color: '#FAF6EB' }}
                  >
                    {idx + 1}
                  </span>
                  <span
                    className="px-1.5 py-0.2 rounded text-[9px] font-mono font-bold border uppercase shrink-0"
                    style={{
                      backgroundColor: isMove ? '#252823' : '#52525B',
                      color: '#FFFFFF',
                      borderColor: isMove ? '#252823' : '#52525B',
                    }}
                  >
                    {step.type}
                  </span>
                  <span className="font-bold text-xs truncate" style={{ color: '#252823' }}>
                    {step.title}
                  </span>
                </div>

                {/* Reorder and Delete */}
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onMoveStep(idx, -1)}
                    disabled={idx === 0}
                    className="px-1 py-0.2 rounded text-[10px] border disabled:opacity-30 cursor-pointer"
                    style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#252823' }}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    onClick={() => onMoveStep(idx, 1)}
                    disabled={idx === activeWf.steps.length - 1}
                    className="px-1 py-0.2 rounded text-[10px] border disabled:opacity-30 cursor-pointer"
                    style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#252823' }}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveStep(idx)}
                    className="px-1.5 py-0.2 rounded text-[10px] border cursor-pointer hover:text-red-700"
                    style={{ backgroundColor: '#FFFFFF', borderColor: '#D3BF9C', color: '#4E4A42' }}
                  >
                    ✕
                  </button>
                </div>
              </div>

              {/* Step Details & Waypoint link */}
              {isMove && (
                <div className="text-[11px] font-mono" style={{ color: '#6D28D9' }}>
                  Đích đến: <strong>{step.params?.waypoint_name || 'Tọa độ'}</strong> (X:{step.params?.target_x || 0}, Y:
                  {step.params?.target_y || 0})
                </div>
              )}
              {step.type === 'SPEAK' && (
                <div className="text-[11px] truncate italic" style={{ color: '#4E4A42' }}>
                  "{step.params?.speech_text || 'Đọc lời chào ra loa'}"
                </div>
              )}
              {step.type === 'GREET' && (
                <div className="text-[11px]" style={{ color: '#4E4A42' }}>
                  Biểu cảm: <strong>{step.params?.face_expression || 'SMILE'}</strong>
                </div>
              )}
              {step.type === 'SHOW' && (
                <div className="text-[11px]" style={{ color: '#4E4A42' }}>
                  Màn hình: <strong>{step.params?.screen_mode || 'MENU'}</strong>
                </div>
              )}
              {step.type === 'LISTEN' && (
                <div className="text-[11px]" style={{ color: '#4E4A42' }}>
                  Kênh: <strong>{step.params?.input_mode || 'VOICE/TOUCH'}</strong> (Chờ:{' '}
                  {step.params?.timeout_sec || 15}s)
                </div>
              )}
              {step.type === 'RECOMMEND' && (
                <div className="text-[11px]" style={{ color: '#4E4A42' }}>
                  Gợi ý: <strong>{step.params?.highlight_item || 'Ẩm thực & Spa'}</strong>
                </div>
              )}
              {step.type === 'CREATE_REQUEST' && (
                <div className="text-[11px]" style={{ color: '#4E4A42' }}>
                  Phiếu gửi:{' '}
                  <strong>
                    {step.params?.target_department === 'Housekeeping'
                      ? 'Room Service'
                      : step.params?.target_department || 'Room Service'}
                  </strong>
                </div>
              )}
              {step.type === 'FEEDBACK' && (
                <div className="text-[11px]" style={{ color: '#4E4A42' }}>
                  Khảo sát: <strong>1 - 5 Sao</strong>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Simulation Logs Output */}
      {simLogs.length > 0 && (
        <div
          className="p-2.5 rounded-xl border text-[10px] font-mono space-y-1 max-h-32 overflow-y-auto shrink-0"
          style={{ backgroundColor: '#252823', color: '#F2ECE1', borderColor: '#252823' }}
        >
          <div
            className="text-[9px] font-bold uppercase tracking-wider text-emerald-400 border-b pb-0.5 mb-1"
            style={{ borderColor: '#333' }}
          >
            LOG MÔ PHỎNG TIẾN TRÌNH:
          </div>
          {simLogs.map((log, lIdx) => (
            <div key={lIdx} className="leading-tight">
              {log}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
