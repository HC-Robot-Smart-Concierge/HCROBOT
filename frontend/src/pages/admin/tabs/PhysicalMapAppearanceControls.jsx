import React, { useState } from 'react';
import { DEFAULT_MAP_APPEARANCE, MAX_MAP_ROTATION } from './physicalMapAppearance';

const FILTERS = [
  ['showGrid', 'Lưới 0,5 m', '0.5 m grid'],
  ['filterNoise', 'Lọc đốm nhiễu', 'Noise filter'],
  ['smoothWalls', 'Gọt mép tường', 'Smooth walls'],
  ['hideUnknown', 'Ẩn vùng chưa quét', 'Hide unknown areas'],
];

/** Switch row styled in the calm cream system palette without glow or clutter. */
function ToggleSwitchRow({ label, checked, onChange }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 py-1 text-xs text-[#252823]">
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={Boolean(checked)}
        aria-label={label}
        onClick={onChange}
        className={`relative h-5 w-9 shrink-0 rounded-full border transition-colors cursor-pointer ${
          checked ? 'border-[#9E8055] bg-[#9E8055]' : 'border-[#D3BF9C] bg-[#F2ECE1]'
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
  vi = true,
  appearance,
  hasImage,
  showOriginal,
  onChange,
  onToggleOriginal,
  rotationDegrees,
  estimatedRotation,
  mapLayers = [],
}) {
  const t = (vn, en) => (vi ? vn : en);
  const [angleHint, setAngleHint] = useState('');
  const update = (changes, fitView = false) => {
    setAngleHint('');
    onChange({ ...appearance, ...changes }, fitView);
  };
  const autoAlign = () => {
    update(
      {
        schematic: true,
        smoothWalls: true,
        rotation: estimatedRotation === null ? appearance.rotation : null,
      },
      true
    );
    setAngleHint(
      estimatedRotation === null
        ? t('Chưa đủ đường tường rõ để tự cân góc.', 'Not enough clear walls to auto-align.')
        : estimatedRotation === 0
          ? t('Tường chính đã cân thẳng.', 'Main walls are already aligned.')
          : t(`Đã cân góc ${estimatedRotation}°.`, `Aligned by ${estimatedRotation}°.`)
    );
  };

  return (
    <div className="space-y-3 text-xs text-[#252823]">
      {mapLayers.length > 0 && (
        <div className="space-y-1.5 rounded-xl border border-[#D3BF9C] bg-[#F2ECE1] p-3">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#4E4A42]">
            {t('Lớp trên bản đồ', 'Map layers')}
          </p>
          <div className="divide-y divide-[#D3BF9C]">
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
          {t('Tải bản đồ đã quét để chỉnh bộ lọc ảnh.', 'Load a scanned map to adjust image filters.')}
        </p>
      )}

      <fieldset disabled={!hasImage} className="space-y-3 disabled:opacity-50">
        <div role="group" aria-label={t('Kiểu hiển thị', 'Display style')} className="grid grid-cols-2 gap-1 rounded-xl border border-[#D3BF9C] bg-[#F2ECE1] p-1">
          {[
            [true, t('Bản đồ 2D', '2D map')],
            [false, t('Bản quét', 'Raw scan')],
          ].map(([schematic, label]) => (
            <button
              key={String(schematic)}
              type="button"
              aria-pressed={appearance.schematic === schematic}
              onClick={() => update({ schematic })}
              className={`rounded-lg px-2.5 py-1.5 font-semibold transition-colors cursor-pointer ${
                appearance.schematic === schematic
                  ? 'bg-[#9E8055] text-[#FAF6EB]'
                  : 'text-[#4E4A42] hover:bg-white/60 hover:text-[#252823]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="space-y-1.5 rounded-xl border border-[#D3BF9C] bg-white p-3">
          {FILTERS.map(([key, labelVi, labelEn]) => (
            <label key={key} className="flex cursor-pointer items-center justify-between gap-3 py-0.5 text-[#252823]">
              <span>{t(labelVi, labelEn)}</span>
              <input
                type="checkbox"
                className="h-4 w-4 accent-[#252823] cursor-pointer"
                checked={appearance[key]}
                onChange={(event) => update({ [key]: event.target.checked })}
              />
            </label>
          ))}
        </div>

        <div className="space-y-2 rounded-xl border border-[#D3BF9C] bg-white p-3">
          <label className="block space-y-1.5">
            <span className="flex items-center justify-between font-medium">
              <span>{t('Góc xoay', 'Rotation')}</span>
              <span className="tabular-nums font-semibold text-[#252823]">{rotationDegrees}°</span>
            </span>
            <input
              type="range"
              className="block w-full accent-[#252823] cursor-pointer"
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
              className="rounded-lg border border-[#D3BF9C] bg-[#F2ECE1] px-2.5 py-1.5 font-semibold text-[#252823] hover:bg-[#E5DCCD] cursor-pointer"
            >
              {t('Căn thẳng tường', 'Align walls')}
            </button>
            <button
              type="button"
              onClick={onToggleOriginal}
              className="rounded-lg border border-[#D3BF9C] bg-white px-2.5 py-1.5 font-medium text-[#252823] hover:bg-[#F2ECE1] cursor-pointer"
            >
              {showOriginal ? t('Bản đã chỉnh', 'Processed') : t('Bản gốc', 'Original')}
            </button>
            <button
              type="button"
              onClick={() => update(DEFAULT_MAP_APPEARANCE)}
              className="rounded-lg border border-[#D3BF9C] bg-white px-2.5 py-1.5 font-medium text-[#4E4A42] hover:bg-[#F2ECE1] hover:text-[#252823] cursor-pointer"
            >
              {t('Đặt lại', 'Reset')}
            </button>
          </div>
          {angleHint && <p role="status" className="text-[11px] text-[#4E4A42]">{angleHint}</p>}
        </div>
      </fieldset>
    </div>
  );
}
