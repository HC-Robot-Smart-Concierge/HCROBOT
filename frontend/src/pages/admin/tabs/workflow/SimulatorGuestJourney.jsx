import { QRCodeSVG } from 'qrcode.react';
import { getMobileGuestMapUrl } from '../../../../components/robot/FloorMap';
import { useTaxiPartners } from '../../../../hooks/useGuestServiceOptions';

export function SimulatorGuestJourney({ workflowName, scene, playback, index, total, language, paused, onChoose, onCancel }) {
  const taxiPartners = useTaxiPartners(Boolean(scene));
  const en = language !== 'VI';
  const t = (vi, english) => en ? english : vi;
  const actors = {
    guest: t('Khách', 'Guest'),
    robot: 'Rora',
    staff: t('Nhân viên', 'Staff'),
    system: t('Hệ thống', 'System'),
  };
  const { moments, index: momentIndex, mainIndex, choices } = playback;
  const visibleLines = moments.slice(0, momentIndex + 1).slice(-3);
  const showScreen = momentIndex >= mainIndex;
  const showChoices = momentIndex === mainIndex && choices.length > 0;
  const qrUrl = showScreen && scene.destination ? getMobileGuestMapUrl(scene.destination) : null;

  return (
    <section className="absolute bottom-5 left-1/2 z-30 max-h-[91%] w-[min(490px,94%)] -translate-x-1/2 overflow-auto rounded-xl border border-stone-300 bg-white p-4 text-stone-900 shadow-xl">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-stone-500">{t('Mô phỏng tương tác với khách', 'Guest interaction simulation')}</p>
          <h3 className="mt-1 text-sm font-semibold">{workflowName}</h3>
        </div>
        <span className="shrink-0 text-xs tabular-nums text-stone-500">{index + 1}/{total}</span>
      </div>
      <div className="mt-3 space-y-2" role="log" aria-label={t('Hội thoại', 'Conversation')}>
        {visibleLines.map((line, offset) => (
          <div key={momentIndex - visibleLines.length + 1 + offset}
            className={`rounded-lg border border-stone-200 p-2.5 ${line.actor === 'guest' ? 'ml-5 bg-[#F4F1EB]' : 'mr-5 bg-stone-50'}`}>
            <p className="text-xs font-semibold">{actors[line.actor]}</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm">{line.text}</p>
            {(line.pin || line.room) && (
              <p className="mt-1 font-mono text-xs font-semibold">{line.pin ? (line.pin === 'wrong' ? '0000' : '2468') : line.room}</p>
            )}
            {line.rating && <p aria-label={t('5 sao', '5 stars')} className="mt-1 text-sm">★★★★★</p>}
          </div>
        ))}
      </div>
      {showScreen && scene.ticket && (
        <p className="mt-2 text-xs text-stone-600">
          {t('Mã phiếu mô phỏng', 'Demo ticket code')} <span className="font-mono font-semibold">{scene.ticket}</span>
        </p>
      )}
      {showScreen && scene.directory && (
        <dl className="mt-3 divide-y divide-stone-200 rounded-lg border border-stone-200 px-3">
          {taxiPartners.map((partner) => (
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
      {showChoices && (
        <div className="mt-3 flex flex-wrap gap-2">
          {choices.map((option) => (
            <button key={option.id} type="button" disabled={paused} onClick={() => onChoose(option.id)}
              className="rounded-md border border-stone-300 px-3 py-1.5 text-xs font-semibold hover:bg-stone-100 disabled:opacity-50">
              {option.label}
            </button>
          ))}
          <button type="button" disabled={paused} onClick={onCancel}
            className="rounded-md border border-stone-300 px-3 py-1.5 text-xs disabled:opacity-50">{t('Hủy', 'Cancel')}</button>
        </div>
      )}
    </section>
  );
}
