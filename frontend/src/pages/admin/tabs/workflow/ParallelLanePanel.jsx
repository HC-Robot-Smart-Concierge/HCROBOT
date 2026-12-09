import React from 'react';
import { Columns2, Trash2 } from 'lucide-react';
import { GUEST_EVENT, disableParallel, setParallelSetting } from '../../../../utils/workflowGraph';
import { parallelOf } from '../../../../utils/workflowLanes';
import { useLanguage } from '../../../../context/LanguageContext';

const SETTINGS = [
  ['no_interaction_sec', 'Không thấy khách / không tương tác thì đi tiếp sau (giây)', 'Resume moving if no guest or interaction after (seconds)', 5, 600, 300],
  ['max_hold_sec', 'Giới hạn chờ khi màn hình mất tín hiệu (giây)', 'Max hold time if screen loses signal (seconds)', 30, 1800, 600],
  ['cooldown_sec', 'Khoảng cách giữa hai lần tự động chào khách (giây)', 'Cooldown between automatic guest greetings (seconds)', 0, 300, 30],
];

/** Settings of the parallel run, shown when the "Có khách" wire is selected. */
export function ParallelLanePanel({ workflow, selectedId, onWorkflowChange, onSelect, readOnly = false }) {
  const { language } = useLanguage();
  const vi = language === 'VI';
  const parallel = parallelOf(workflow);
  if (!parallel) return null;
  const guest = selectedId === GUEST_EVENT;
  return <section className="rounded-xl border border-blue-300 bg-blue-50 p-4 space-y-3 text-xs">
    <h4 className="flex items-center gap-1.5 text-sm font-bold text-blue-900">
      <Columns2 className="w-4 h-4" />{guest ? (vi ? 'Dây Có khách' : 'Guest detected branch') : (vi ? 'Làn Màn hình' : 'Screen lane')}
    </h4>
    <p className="text-blue-900">{guest
      ? (vi
        ? 'Camera Pi phát hiện khuôn mặt ở gần thì xe dừng và chạy các bước sau dây này. Nối bước cuối về quảng cáo để phát tiếp. Khách cũng có thể chạm màn hình để yêu cầu hỗ trợ.'
        : 'When the Pi camera detects a nearby face, the robot pauses and runs the steps on this branch. Connect the last step back to ads to resume. Guests can also tap the screen for help.')
      : (vi
        ? 'Các bước nối từ node này chạy trên màn hình cùng lúc với Làn Xe và lặp lại đến khi xe xong. Làn này chỉ nhận Hiển thị, Phát lời và Chờ.'
        : 'Steps connected here run on the screen in parallel with the Robot lane and repeat until the route finishes. Supports Show, Speak, and Wait.')}</p>
    {guest && <p className="text-blue-900">{vi
      ? 'Nhánh này không bắt buộc. Chỉ khi nhánh có bước Giao tiếp, xe mới dùng camera nhận diện khách; nếu không, người trên tuyến được coi là vật cản.'
      : 'This branch is optional. Camera guest detection is enabled only when a Communicate step is present; otherwise people on the route are treated as obstacles.'}</p>}
    {guest && <p className="text-blue-900">{vi
      ? 'Vật cản trên tuyến làm xe dừng chờ. Quảng cáo vẫn tiếp tục nếu camera Pi chưa phát hiện khách.'
      : 'Obstacles on the route pause the robot. Ads continue playing until the Pi camera detects a guest.'}</p>}
    {SETTINGS.map(([key, labelVi, labelEn, min, max, fallback]) => <label key={key} className="block space-y-1">
      <span className="font-semibold text-blue-950">{vi ? labelVi : labelEn}</span>
      <input type="number" min={min} max={max} step="1" key={parallel[key]} defaultValue={parallel[key] ?? fallback}
        onBlur={(e) => onWorkflowChange(setParallelSetting(workflow, key, e.target.value, min, max))}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        className="w-full rounded-lg border border-blue-300 bg-white px-2 py-1.5" />
    </label>)}
    {!readOnly && <button type="button" onClick={() => { onWorkflowChange(disableParallel(workflow)); onSelect(null); }}
      className="flex items-center gap-1.5 rounded-lg border border-rose-300 px-3 py-1.5 font-bold text-rose-800 hover:bg-rose-50">
      <Trash2 className="w-3.5 h-3.5" />{vi ? 'Tắt Chạy quảng cáo và xóa các bước của 2 làn này' : 'Disable Ads & remove steps from both lanes'}
    </button>}
  </section>;
}
