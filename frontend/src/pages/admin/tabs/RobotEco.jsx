import React, { useEffect, useRef, useState } from 'react';
import { Leaf } from 'lucide-react';
import { getAuthHeaders } from '../../../services/authApi';
import './robot-eco.css';

const modes = [
  ['auto', 'Tự động', 'Auto'],
  ['eco', 'Tiết kiệm', 'Eco'],
  ['normal', 'Bình thường', 'Normal'],
];
const reasons = {
  undervoltage: ['Pi đang thiếu áp', 'Undervoltage'],
  throttled: ['Pi đang giới hạn hiệu năng', 'Thermal or power limit'],
  voltage_v: ['Điện áp thấp', 'Low voltage'],
  temp_c: ['Nhiệt độ cao', 'High temperature'],
  ram_pct: ['RAM gần đầy', 'High memory use'],
  cpu_pct: ['CPU tải cao', 'High CPU use'],
  swap_pages_sec: ['Đọc ghi swap nhiều', 'Heavy swapping'],
  wifi: ['Wi-Fi yếu', 'Weak Wi-Fi'],
};

export function EcoButton({ eco, vi, expanded, buttonRef, onClick }) {
  const label = vi ? 'Tiết kiệm' : 'Eco';
  const state = !eco ? (vi ? 'Chưa có dữ liệu' : 'Unavailable')
    : eco.active ? (vi ? 'Đang bật' : 'Active') : (vi ? 'Đang tắt' : 'Inactive');
  const title = [label, modes.find(([key]) => key === eco?.mode)?.[vi ? 1 : 2], state].filter(Boolean).join(' · ');
  return (
    <button type="button" className="pm-eco-button" ref={buttonRef} onClick={onClick}
      aria-expanded={expanded} aria-haspopup="dialog" title={title} aria-label={title}
      data-active={eco?.active} data-forced={eco?.forced}>
      <Leaf size={17} aria-hidden="true" /><span>{label}</span>
      {eco && <small>{eco.active ? (vi ? 'Bật' : 'On') : eco.mode === 'auto' ? (vi ? 'Tự động' : 'Auto') : (vi ? 'Tắt' : 'Off')}</small>}
    </button>
  );
}

export function EcoPanel({ robotId, eco, vi, refresh }) {
  const [pending, setPending] = useState(null);
  const [error, setError] = useState('');
  const request = useRef(null);
  const text = (vn, en) => vi ? vn : en;
  const unknown = text('Chưa xác nhận được chế độ. Kiểm tra kết nối rồi thử lại.', 'Mode unconfirmed. Check the connection and try again.');
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!pending?.confirmed) return;
    if (eco?.mode === pending.mode) {
      setPending(null);
      return;
    }
    const timer = setTimeout(() => {
      setPending(null);
      setError(unknown);
    }, 12000);
    return () => clearTimeout(timer);
  }, [eco?.mode, pending, unknown]);

  async function select(mode) {
    if (pending || !eco || mode === eco.mode) return;
    const controller = new AbortController();
    request.current = controller;
    const timeout = setTimeout(() => controller.abort(), 8000);
    setPending({ mode });
    setError('');
    try {
      const response = await fetch('/api/v1/operations/robot/eco-mode', {
        method: 'POST', headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ robot_id: robotId, mode }), signal: controller.signal,
      });
      const result = await response.json();
      if (!response.ok || result?.confirmed !== true || result.robot_id !== robotId || result.mode !== mode) {
        setError(vi && typeof result?.detail === 'string' ? result.detail : unknown);
        setPending(null);
        return;
      }
      setPending({ mode, confirmed: true });
      refresh();
    } catch {
      setError(unknown);
      setPending(null);
    } finally {
      clearTimeout(timeout);
      request.current = null;
    }
  }

  const warnings = Array.isArray(eco?.reasons) ? eco.reasons.map(k => reasons[k]?.[vi ? 0 : 1]).filter(Boolean) : [];
  const metrics = [
    [text('Đầu vào', 'Input'), eco?.voltage_v, ' V', 2],
    [text('Nhiệt độ', 'Temperature'), eco?.temp_c, ' °C', 1],
    ['CPU', eco?.cpu_pct, '%', 0],
    ['RAM', eco?.ram_pct, '%', 0],
    ['Swap', eco?.swap_mb, ' MB', 0],
    [text('Đọc ghi swap', 'Swap I/O'), eco?.swap_pages_sec, text(' trang/s', ' pages/s'), 0],
  ];
  return (
    <div className="pm-eco">
      <div className="pm-eco-options" role="group" aria-label={text('Chế độ Pi', 'Pi mode')}>
        {modes.map(([key, vn, en]) => (
          <button type="button" key={key} disabled={!eco || !!pending} aria-pressed={eco?.mode === key}
            onClick={() => select(key)}>{text(vn, en)}</button>
        ))}
      </div>
      {!eco ? (
        <div className="pm-eco-absent">
          <p>{text('Chưa nhận được trạng thái tiết kiệm. Kiểm tra MQTT và phiên bản phần mềm trên Pi của robot này.',
            'No recent Eco status. Check MQTT and the Pi software version for this robot.')}</p>
          <button type="button" onClick={refresh}>{text('Tải lại', 'Refresh')}</button>
        </div>
      ) : (
        <>
          <div className="pm-eco-status" data-warning={!!warnings.length} role="status">
            <strong>{eco.forced ? text('Pi đang tự bảo vệ', 'Pi protection active')
              : eco.active ? text('Đang tiết kiệm', 'Eco active') : text('Đang chạy bình thường', 'Normal operation')}</strong>
            {warnings.length > 0 && <p>{warnings.join(' · ')}</p>}
            {eco.recovering && <p>{text('Chờ tải và nguồn ổn định để trở về bình thường.', 'Waiting for load and power to stabilize.')}</p>}
            {eco.mode === 'auto' && !eco.active && !warnings.length && <p>{text('Pi sẽ giảm tải khi nguồn yếu, tải cao hoặc Wi-Fi yếu.', 'The Pi will adapt to low voltage, high load or weak Wi-Fi.')}</p>}
          </div>
          <dl>{metrics.map(([label, value, unit, digits]) => (
            <div key={label}><dt>{label}</dt><dd>{Number.isFinite(value) ? value.toFixed(digits) + unit : '—'}</dd></div>
          ))}</dl>
          <p>{text('Khi tiết kiệm, video từ xa tối đa 320 × 240, 5 hình/giây. Pi gửi báo cáo phần cứng ít hơn. Cảm biến an toàn, định vị và nhận diện người giữ nguyên.',
            'Eco limits remote video to 320 × 240 at 5 fps and sends fewer hardware reports. Safety sensors, localization and person detection are unchanged.')}</p>
          <details>
            <summary>{text('Khi nào Pi tự giảm tải?', 'When does the Pi reduce load?')}</summary>
            <p>{text('Tự động bật sau 2 mẫu liên tiếp nếu nguồn dưới 4,85 V, nhiệt độ từ 75 °C, CPU hoặc RAM từ 85%, swap từ 256 trang/giây hoặc Wi-Fi yếu. Tắt sau 30 giây ổn định.',
              'Auto activates after two consecutive readings below 4.85 V, at 75 °C, 85% CPU or RAM, 256 swap pages/s, or on weak Wi-Fi. It clears after 30 stable seconds.')}</p>
            <p>{text('Khi Pi báo thiếu áp hoặc giới hạn hiệu năng, mọi chế độ đều giảm tải ngay. Giới hạn Wi-Fi vẫn hoạt động độc lập.',
              'Active undervoltage or throttling overrides all modes immediately. Wi-Fi limits remain independent.')}</p>
          </details>
        </>
      )}
      {pending && <p role="status">{pending.confirmed ? text('Đang cập nhật số đo…', 'Refreshing readings…')
        : text('Đang chờ Pi xác nhận…', 'Waiting for Pi confirmation…')}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
