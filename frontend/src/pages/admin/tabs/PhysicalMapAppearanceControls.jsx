import React, { useState } from 'react';
import { DEFAULT_MAP_APPEARANCE, MAX_MAP_ROTATION } from './physicalMapAppearance';

const FILTERS = [
  ['showGrid', 'Lưới 0,5 m'],
  ['filterNoise', 'Lọc đốm nhiễu'],
  ['smoothWalls', 'Gọt mép tường'],
  ['hideUnknown', 'Ẩn vùng chưa quét'],
];

/** Switch row styled in the calm cream system palette without glow or clutter. */
function ToggleSwitchRow({ label, checked, onChange }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 py-1 text-xs text-[#262626]">
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={Boolean(checked)}
        aria-label={label}
        onClick={onChange}
        className={`relative h-5 w-9 shrink-0 rounded-full border transition-colors cursor-pointer ${
          checked ? 'border-[#262626] bg-[#262626]' : 'border-[#BFBFBD] bg-[#E9E5DC]'
        }`}
      >
        <span
          aria-hidden="true"
          className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white transition-transform ${
            checked ? 'left-0 translate-x-[18px]' : 'left-0.5'
          }`}
        />
      </button>
    </label>
  );
}

/** Combined map appearance tuning and map overlay layer toggles. */
export default function PhysicalMapAppearanceControls({
  appearance,
  hasImage,
  showOriginal,
  onChange,
  onToggleOriginal,
  rotationDegrees,
  estimatedRotation,
  mapLayers = [],
}) {
  const [angleHint, setAngleHint] = useState('');
  const update = (changes, fitView = false) => {
    setAngleHint('');
    onChange({ ...appearance, ...changes }, fitView);
  };
  const autoAlign = () => {
    update(
      {
        schematic: true,
        showGrid: true,
        smoothWalls: true,
        rotation: estimatedRotation === null ? appearance.rotation : null,
      },
      true
    );
    setAngleHint(
      estimatedRotation === null
        ? 'Chưa đủ đường tường rõ để tự cân góc.'
        : estimatedRotation === 0
          ? 'Tường chính đã cân thẳng.'
          : `Đã cân góc ${estimatedRotation}°.`
    );
  };

  return (
    <div className="space-y-3 text-xs text-[#262626]">
      {mapLayers.length > 0 && (
        <div className="space-y-1.5 rounded-xl border border-[#BFBFBD] bg-[#E9E5DC] p-3">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#6B6862]">Lớp trên bản đồ</p>
          <div className="divide-y divide-[#D6D2C9]">
            {mapLayers.map((layer) => (
              <ToggleSwitchRow
                key={layer.key}
                label={layer.label}
                checked={layer.active}
                onChange={layer.onClick}
              />
            ))}
          </div>
        </div>
      )}

      {!hasImage && (
        <p role="status" className="rounded-lg border border-[#E8D49E] bg-[#FDF4DC] px-2.5 py-2 text-[11px] text-[#8C661A]">
          Tải bản đồ đã quét để chỉnh bộ lọc ảnh.
        </p>
      )}

      <fieldset disabled={!hasImage} className="space-y-3 disabled:opacity-50">
        <div role="group" aria-label="Kiểu hiển thị" className="grid grid-cols-2 gap-1 rounded-xl border border-[#BFBFBD] bg-[#E9E5DC] p-1">
          {[[false, 'Bản quét'], [true, 'Sơ đồ tường']].map(([schematic, label]) => (
            <button
              key={label}
              type="button"
              aria-pressed={appearance.schematic === schematic}
              onClick={() => update({ schematic })}
              className={`rounded-lg px-2.5 py-1.5 font-semibold transition-colors cursor-pointer ${
                appearance.schematic === schematic
                  ? 'bg-[#262626] text-[#F2EFE9]'
                  : 'text-[#6B6862] hover:bg-white/60 hover:text-[#262626]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="space-y-1.5 rounded-xl border border-[#BFBFBD] bg-white p-3">
          {FILTERS.map(([key, label]) => (
            <label key={key} className="flex cursor-pointer items-center justify-between gap-3 py-0.5 text-[#262626]">
              <span>{label}</span>
              <input
                type="checkbox"
                className="h-4 w-4 accent-[#262626] cursor-pointer"
                checked={appearance[key]}
                onChange={(event) => update({ [key]: event.target.checked })}
              />
            </label>
          ))}
        </div>

        <div className="space-y-2 rounded-xl border border-[#BFBFBD] bg-white p-3">
          <label className="block space-y-1.5">
            <span className="flex items-center justify-between font-medium">
              <span>Góc xoay</span>
              <span className="tabular-nums font-semibold text-[#262626]">{rotationDegrees}°</span>
            </span>
            <input
              type="range"
              className="block w-full accent-[#262626] cursor-pointer"
              min={-MAX_MAP_ROTATION}
              max={MAX_MAP_ROTATION}
              step="0.25"
              value={rotationDegrees}
              onChange={(event) => update({ rotation: event.target.valueAsNumber })}
            />
          </label>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={autoAlign}
              className="rounded-lg border border-[#BFBFBD] bg-[#E9E5DC] px-2.5 py-1.5 font-semibold text-[#262626] hover:bg-[#DDD8CC] cursor-pointer"
            >
              Căn thẳng tường
            </button>
            <button
              type="button"
              onClick={onToggleOriginal}
              className="rounded-lg border border-[#BFBFBD] bg-white px-2.5 py-1.5 font-medium text-[#262626] hover:bg-[#E9E5DC] cursor-pointer"
            >
              {showOriginal ? 'Bản đã chỉnh' : 'Bản gốc'}
            </button>
            <button
              type="button"
              onClick={() => update(DEFAULT_MAP_APPEARANCE)}
              className="rounded-lg border border-[#BFBFBD] bg-white px-2.5 py-1.5 font-medium text-[#6B6862] hover:bg-[#E9E5DC] hover:text-[#262626] cursor-pointer"
            >
              Đặt lại
            </button>
          </div>
          {angleHint && <p role="status" className="text-[11px] text-[#6B6862]">{angleHint}</p>}
        </div>
      </fieldset>
    </div>
  );
}
