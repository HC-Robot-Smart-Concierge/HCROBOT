import { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { getMobileGuestMapUrl } from '../../../../components/robot/FloorMap';
import { TAXI_PARTNERS } from '../../../../utils/taxiAssistance';

export function SimulatorGuestJourney({ workflowName, scene, choices, index, total, language, onNext, onChoose, onCancel }) {
  const [entry, setEntry] = useState('');
  const en = language !== 'VI';
  const t = (vi, english) => en ? english : vi;
  const actor = {
    guest: t('Khách', 'Guest'),
    robot: 'Rora',
    staff: t('Nhân viên', 'Staff'),
  }[scene.actor] || t('Hệ thống', 'System');
  const example = scene.pin ? (scene.pin === 'wrong' ? '0000' : '2468') : scene.room;
  const qrUrl = scene.destination ? getMobileGuestMapUrl(scene.destination) : null;

  function handleSubmit(event) {
    event.preventDefault();
    if (example && entry !== example) return;
    onNext();
  }

  return (
    <section className="absolute bottom-5 left-1/2 z-30 max-h-[91%] w-[min(490px,94%)] -translate-x-1/2 overflow-auto rounded-xl border border-stone-300 bg-white p-4 text-stone-900 shadow-xl">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-stone-500">{t('Mô phỏng tương tác với khách', 'Guest interaction simulation')}</p>
          <h3 className="mt-1 text-sm font-semibold">{workflowName}</h3>
        </div>
        <span className="shrink-0 text-xs tabular-nums text-stone-500">{index + 1}/{total}</span>
      </div>
      <div className="mt-3 rounded-lg border border-stone-200 bg-stone-50 p-3" aria-live="polite">
        <p className="text-xs font-semibold">{actor}</p>
        <p className="mt-1 text-sm">{scene.text}</p>
      </div>
      {scene.ticket && (
        <p className="mt-2 text-xs text-stone-600">
          {t('Mã phiếu mô phỏng', 'Demo ticket code')} <span className="font-mono font-semibold">{scene.ticket}</span>
        </p>
      )}
      {scene.directory && (
        <dl className="mt-3 divide-y divide-stone-200 rounded-lg border border-stone-200 px-3">
          {TAXI_PARTNERS.map((partner) => (
            <div key={partner.id} className="flex items-center justify-between gap-3 py-1.5 text-xs">
              <dt>{en ? partner.nameEn : partner.name}</dt>
              <dd className="shrink-0 font-mono">{partner.hotline}</dd>
            </div>
          ))}
        </dl>
      )}
      {qrUrl && (
        <a href={qrUrl} target="_blank" rel="noreferrer" className="mt-3 flex items-center gap-3 text-xs underline">
          <QRCodeSVG value={qrUrl} size={100} marginSize={2} />
          {t('Mở chỉ đường trên điện thoại', 'Open directions on a phone')}
        </a>
      )}
      <form onSubmit={handleSubmit} className="mt-3 space-y-3">
        {example && (
          <label className="block text-xs">
            {scene.pin ? t('Mã PIN mô phỏng', 'Demo PIN') : t('Số phòng mẫu', 'Demo room')}{' '}
            <span className="font-mono font-semibold">{example}</span>
            <input
              type={scene.pin ? 'password' : 'text'}
              inputMode="numeric"
              autoComplete="off"
              maxLength={example.length}
              value={entry}
              onChange={(event) => setEntry(event.target.value.replace(/\D/g, ''))}
              className="mt-1 block w-28 rounded-md border border-stone-300 px-2 py-1 font-mono"
            />
          </label>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {choices?.map((option) => (
            <button key={option.id} type="button" onClick={() => onChoose(option.id)}
              className="rounded-md border border-stone-300 px-3 py-1.5 text-xs font-semibold hover:bg-stone-100">
              {option.label}
            </button>
          ))}
          {choices?.length > 0 && (
            <button type="button" onClick={onCancel} className="rounded-md border border-stone-300 px-3 py-1.5 text-xs">
              {t('Hủy', 'Cancel')}
            </button>
          )}
          {scene.rating && [1, 2, 3, 4, 5].map((value) => (
            <button key={value} type="button" onClick={() => onNext()} aria-label={t(`${value} sao`, `${value} stars`)}
              className="rounded-md border border-stone-300 px-2 py-1 text-xs hover:bg-stone-100">
              {value} ★
            </button>
          ))}
          {!choices?.length && <button type="submit" disabled={Boolean(example) && entry !== example}
            className="rounded-md bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40">
            {scene.pin ? t('Xác minh', 'Verify') : scene.rating ? t('Bỏ qua', 'Skip') : index === total - 1 ? t('Kết thúc', 'Finish') : t('Tiếp theo', 'Next')}
          </button>}
        </div>
      </form>
    </section>
  );
}
