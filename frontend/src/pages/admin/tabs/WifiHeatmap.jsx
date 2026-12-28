import React, { useEffect, useMemo, useState } from 'react';
import { getAuthHeaders } from '../../../services/authApi';

const bands = [
  { color: '#087f65', label: '≥ −60' },
  { color: '#8caa24', label: '≥ −70' },
  { color: '#e18a08', label: '> −76' },
  { color: '#ce3847', label: '≤ −76' },
];
const offlineColor = '#6945b9';

export function heatColor(dbm) {
  if (dbm === null) return offlineColor;
  if (!Number.isFinite(dbm) || dbm >= 0 || dbm < -120) return null;
  return bands[dbm >= -60 ? 0 : dbm >= -70 ? 1 : dbm > -76 ? 2 : 3].color;
}

export function indexWifiCells(survey) {
  if (!survey?.cells?.length || !(survey.cell_m > 0)) return null;
  const key = (x, y) => Math.floor(x / survey.cell_m) + ',' + Math.floor(y / survey.cell_m);
  const cells = new Map(survey.cells.map(cell => [key(cell.x, cell.y), cell]));
  return ({ worldX, worldY }) => cells.get(key(worldX, worldY));
}

const measuredAt = (seconds, vi) => new Date(seconds * 1000).toLocaleString(vi ? 'vi-VN' : 'en-GB',
  { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });

export function WifiCellReadout({ vi, survey, cell }) {
  if (!cell || !survey?.cells.includes(cell)) return null;
  return <div className="pm-heat-readout">
    <i style={{ backgroundColor: heatColor(cell.dbm) }} />
    {cell.dbm === null ? (vi ? 'Mất Wi-Fi' : 'Disconnected') : `${cell.dbm} dBm`}
    <span>{cell.count} {vi ? 'mẫu' : 'samples'} · {measuredAt(cell.seen, vi)}</span>
  </div>;
}

export function drawWifiHeatmap(ctx, survey, frame, config) {
  if (!survey?.cells?.length || survey.map_id !== config.mapId) return;
  const { scale, offsetX, offsetY, roomW, roomH } = frame;
  const size = scale * survey.cell_m;
  if (!Number.isFinite(size) || size <= 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(offsetX, offsetY, roomW, roomH);
  ctx.clip();
  ctx.globalAlpha = 0.54;
  const inset = size > 8 ? 0.6 : 0;
  for (const cell of survey.cells) {
    const color = heatColor(cell.dbm);
    if (!color || (cell.dbm === null) !== (survey.ssid === '') || !Number.isFinite(cell.x)
        || !Number.isFinite(cell.y) || !(cell.count > 0)) continue;
    const x = offsetX + (cell.x - config.originX) * scale;
    const y = offsetY + (config.heightMeters - cell.y + config.originY) * scale;
    ctx.fillStyle = color;
    ctx.fillRect(x - size / 2 + inset, y - size / 2 + inset, size - inset * 2, size - inset * 2);
  }
  ctx.restore();
}

export function useWifiHeatmap({ target, robot, map, version, limited, iface, adapterKind }) {
  const [enabled, setEnabled] = useState(false);
  const [choice, setChoice] = useState(null);
  const [result, setResult] = useState(null);
  const scope = JSON.stringify([target, robot, map, version, iface, adapterKind]);
  const ssid = choice?.scope === scope ? choice.value : null;
  const key = JSON.stringify([scope, ssid]);
  const active = Boolean(enabled && target && map);
  const current = active && result?.key === key ? result : null;
  useEffect(() => {
    if (!active) {
      setResult(null);
      return;
    }
    let disposed = false;
    let timer;
    let controller;
    const poll = async () => {
      controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), 7500);
      try {
        const query = new URLSearchParams({ target_ip: target, map_id: map });
        if (version != null) query.set('version', version);
        if (ssid != null) query.set('ssid', ssid);
        const response = await fetch(`/api/v1/operations/robot/pi5/system/wifi_heatmap?${query}`, {
          headers: getAuthHeaders(), signal: controller.signal, cache: 'no-store',
        });
        if (response.status === 404) {
          if (!disposed) setResult({ key, error: 'upgrade' });
          return;
        }
        if (!response.ok) throw new Error('Heatmap unavailable');
        const data = await response.json();
        if ((iface && data.interface && data.interface !== iface)
          || (adapterKind && data.adapter_kind && data.adapter_kind !== adapterKind)) {
          if (!disposed) setResult({ key, error: 'offline', data: null });
        } else if (data.map_id !== map || !Array.isArray(data.cells) || !Array.isArray(data.networks)
          || (data.cells.length && ((ssid != null && ssid !== data.ssid) || (version != null && version !== data.version)))) {
          throw new Error('Unexpected survey');
        } else if (!disposed) setResult({ key, data });
      } catch {
        if (!disposed) setResult(prev => ({ key, error: 'offline', data: prev?.key === key ? prev.data : null }));
      } finally {
        clearTimeout(deadline);
      }
      if (!disposed) timer = setTimeout(poll, limited ? 30000 : 10000);
    };
    poll();
    return () => { disposed = true; clearTimeout(timer); controller?.abort(); };
  }, [active, key, limited, target, map, ssid, version, iface, adapterKind]);
  const cellAt = useMemo(() => indexWifiCells(current?.data), [current?.data]);
  return { enabled: active, setEnabled, data: current?.data, cellAt, error: current?.error,
    select: value => setChoice({ scope, value }) };
}

export function WifiHeatmapLegend({ vi, layer }) {
  const { enabled, data, error } = layer;
  const text = (vn, en) => vi ? vn : en;
  const total = data?.cells.reduce((n, cell) => n + cell.count, 0) ?? 0;
  const disconnected = text('Mất Wi-Fi · mọi mạng', 'Disconnected · all networks');
  const waiting = {
    bridge: text('Chưa nhận dữ liệu ROS 2. Bật Nav2 và kiểm tra phiên bản cầu nối trên robot hoặc WSL.',
      'Waiting for ROS 2. Start Nav2 and check the bridge version on the Pi or WSL.'),
    pose: text('Đang chờ robot định vị trên bản đồ.', 'Waiting for map localization.'),
    radio: text('Chưa ghi được tín hiệu. Kiểm tra Wi-Fi và bộ nhớ Pi.', 'Check Wi-Fi and Pi storage.'),
  }[data?.collector];
  const last = total ? measuredAt(data.cells[0].seen, vi) : null;
  return <li className="pm-heat">
    <label>
      <input type="checkbox" checked={enabled} onChange={e => layer.setEnabled(e.target.checked)} />
      {text('Bản đồ sóng Wi-Fi', 'Wi-Fi heatmap')}
    </label>
    {enabled && <>
      {data?.interface && <small>{[data.adapter_kind === 'usb' ? 'USB Wi-Fi'
        : data.adapter_kind === 'onboard' ? text('Wi-Fi tích hợp', 'Onboard') : null, data.interface].filter(Boolean).join(' · ')}</small>}
      {data?.networks.length > 0 && <select aria-label={text('Mạng Wi-Fi', 'Wi-Fi network')}
        value={data.ssid} onChange={e => layer.select(e.target.value)}>
        {data.networks.map(name => <option key={name} value={name}>{name || disconnected}</option>)}
      </select>}
      {error && <span role="status">{error === 'upgrade'
        ? text('Cần cập nhật phần mềm trên Pi.', 'Update the Pi software.')
        : text('Chưa tải được số đo mới.', 'New readings unavailable.')}</span>}
      {!error && waiting && <span role="status">{waiting}</span>}
      {!error && !waiting && !total && <span role="status">{data
        ? text('Chưa có mẫu. Bật định vị và cho robot đi qua khu vực cần đo.', 'No samples. Localize and drive through the area.')
        : text('Đang tải số đo…', 'Loading measurements…')}</span>}
      {total > 0 && <>
        <div className="pm-heat-scale">{data.ssid === ''
          ? <span><i style={{ backgroundColor: offlineColor }} />{disconnected}</span>
          : <>{bands.map(b => <span key={b.label}><i style={{ backgroundColor: b.color }} />{b.label}</span>)} dBm</>}
        </div>
        <small>{total} {text('mẫu', 'samples')} · {data.cells.length} {text('ô', 'cells')} × {data.cell_m} m · {last}</small>
      </>}
    </>}
  </li>;
}
