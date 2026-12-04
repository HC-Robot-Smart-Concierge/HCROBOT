import React, { useState } from 'react';
import { Eye, EyeOff, RotateCcw, Wand2 } from 'lucide-react';
import { DEFAULT_MAP_APPEARANCE, MAX_MAP_ROTATION } from './physicalMapAppearance';

const FILTERS = [
  ['showGrid', 'Lưới 0,5 m'],
  ['filterNoise', 'Lọc đốm nhiễu'],
  ['smoothWalls', 'Gọt mép tường'],
  ['hideUnknown', 'Ẩn vùng chưa quét'],
];

export default function PhysicalMapAppearanceControls({ appearance, hasImage, showOriginal, onChange, onToggleOriginal, rotationDegrees, estimatedRotation }) {
  const [angleHint, setAngleHint] = useState('');
  const update = (changes, fitView = false) => {
    setAngleHint('');
    onChange({ ...appearance, ...changes }, fitView);
  };
  const autoAlign = () => {
    update({ schematic: true, showGrid: true, smoothWalls: true, rotation: estimatedRotation === null ? appearance.rotation : null }, true);
    setAngleHint(estimatedRotation === null ? 'Hướng tường chưa đủ rõ. Bạn có thể chỉnh góc bằng thanh trượt.'
      : estimatedRotation === 0 ? 'Các tường chính đã gần ngang hoặc dọc.' : `Đã cân góc ${estimatedRotation}°.`);
  };

  return (
    <div className="space-y-3 text-xs text-slate-200">
      <p className="text-slate-400">Các chỉnh sửa lớp hiển thị được ghi nhớ theo từng bản đồ trên trình duyệt này.</p>
      {!hasImage && <p role="status" className="text-amber-200">Chọn và tải bản đồ đã quét để chỉnh ảnh.</p>}
      <fieldset disabled={!hasImage} className="space-y-3 disabled:opacity-50">
        <div role="group" aria-label="Kiểu hiển thị" className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-slate-950 p-1">
          {[[false, 'Bản quét'], [true, 'Sơ đồ tường']].map(([schematic, label]) => (
            <button key={label} type="button" aria-pressed={appearance.schematic === schematic}
              onClick={() => update({ schematic })}
              className="rounded-md px-2.5 py-2 font-semibold text-slate-300 hover:bg-slate-800 aria-pressed:bg-slate-700 aria-pressed:text-cyan-100">
              {label}
            </button>
          ))}
        </div>
        <div className="space-y-2 rounded-lg border border-slate-800 p-3">
          {FILTERS.map(([key, label]) => (
            <label key={key} className="flex cursor-pointer items-center justify-between gap-3">
              {label}
              <input type="checkbox" className="h-4 w-4 accent-cyan-500" checked={appearance[key]} onChange={(event) => update({ [key]: event.target.checked })} />
            </label>
          ))}
        </div>
        <div className="space-y-2 rounded-lg border border-slate-800 p-3">
          <label className="block space-y-2">
            <span className="flex items-center justify-between"><span>Góc hiển thị</span><span className="tabular-nums text-cyan-200">{rotationDegrees}°</span></span>
            <input type="range" className="block w-full accent-cyan-500" min={-MAX_MAP_ROTATION} max={MAX_MAP_ROTATION} step="0.25"
              value={rotationDegrees} onChange={(event) => update({ rotation: event.target.valueAsNumber })} />
          </label>
          <button type="button" onClick={autoAlign} className="flex items-center gap-1.5 rounded-lg bg-cyan-950 px-2.5 py-1.5 font-semibold text-cyan-200 hover:bg-cyan-900">
            <Wand2 className="h-4 w-4" /> Căn thẳng bản đồ
          </button>
          {angleHint && <p role="status" className="text-slate-300">{angleHint}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={onToggleOriginal} className="flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1.5 text-slate-200 hover:bg-slate-800">
            {showOriginal ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            {showOriginal ? 'Xem bản đã chỉnh' : 'Xem bản gốc'}
          </button>
          <button type="button" onClick={() => update(DEFAULT_MAP_APPEARANCE)} className="flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1.5 text-slate-200 hover:bg-slate-800">
            <RotateCcw className="h-4 w-4" /> Đặt lại thiết lập
          </button>
        </div>
      </fieldset>
    </div>
  );
}
