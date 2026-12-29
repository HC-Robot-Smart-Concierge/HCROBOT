import React, { useEffect, useRef } from 'react';
import { Bot, ChevronDown, Gauge, Layers, LocateFixed, Map as MapIcon, Square, Undo2, Workflow, X } from 'lucide-react';
import { SCHEMATIC_ANNOTATIONS } from './physicalMapSchematicAnnotations';
import { ConnectionButton } from './RobotConnection';
import { EcoButton } from './RobotEco';
import { WifiHeatmapLegend } from './WifiHeatmap';
import './physical-map.css';

const statusLabels = {
  offline: ['Mất kết nối ROS', 'ROS offline'],
  starting: ['Đang khởi động', 'Starting'],
  inactive: ['Chưa bật định vị', 'Localization off'],
  otherMap: ['Khác bản đồ', 'Different map'],
  waiting: ['Chờ vị trí', 'Waiting for pose'],
  estimate: ['Vị trí ước tính', 'Estimated position'],
  located: ['Đã định vị', 'Localized'],
};

export function PhysicalMapToolbar({
  vi, name, robotId, status, speed, heading, showLegend, workflowOpen, onWorkflow, onSystem,
  onFocusRobot, navigating, onStop, piNav = false,
  connection, networkOpen, networkTrigger, onNetwork, heatmap,
  ecoOpen, ecoTrigger, onEco,
  canUndo = false, undoCount = 0, onUndo = null,
}) {
  const legend = useRef(null);
  const text = (vn, en) => vi ? vn : en;
  const label = piNav && status === 'offline' ? text('Mất kết nối Pi', 'Pi offline') : text(...statusLabels[status]);
  const focus = text('Tìm robot trên bản đồ', 'Locate robot on map');
  const library = text('Thư viện workflow', 'Workflow library');
  const libraryAction = workflowOpen ? text('Đóng thư viện workflow', 'Close workflow library') : library;
  const system = text('Hệ thống & Định vị', 'System & Localization');
  const legendTitle = text('Chú thích bản đồ', 'Map legend');
  useEffect(() => {
    const close = (event) => {
      if (legend.current?.open && (event.key === 'Escape' || !legend.current.contains(event.target))) {
        legend.current.open = false;
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);
  return (
    <div className="pm-toolbar">
      <button type="button" className="pm-primary" onClick={onWorkflow} aria-expanded={workflowOpen}
        aria-label={libraryAction} title={libraryAction} aria-haspopup="dialog">
        {workflowOpen ? <X size={17} /> : <Workflow size={17} />}
        <span className="pm-label">{library}</span>
        <span className="pm-short">Workflow</span>
      </button>
      <button type="button" className="pm-map" title={name + ' · ' + system} onClick={onSystem}>
        <MapIcon size={16} /><span className="truncate">{name}</span><ChevronDown size={14} />
      </button>
      {(showLegend || heatmap) && <details ref={legend} className="pm-legend" data-heat={heatmap?.enabled}>
        <summary title={legendTitle} aria-label={legendTitle}>
          <Layers size={16} /><span className="pm-label">{heatmap?.enabled ? 'Wi-Fi' : text('Chú thích', 'Legend')}</span>
        </summary>
        <ul>
          {heatmap && <WifiHeatmapLegend vi={vi} layer={heatmap} />}
          {showLegend && Object.values(SCHEMATIC_ANNOTATIONS).map(({ label: vn, labelEn, color, tint, icon }) => (
            <li key={vn}>
              <svg width="24" height="24" viewBox="-3 -3 18 18" fill="none" stroke={color} strokeLinecap="round"
                strokeLinejoin="round" strokeWidth="1.25" aria-hidden="true" style={{ background: tint, borderRadius: 6 }}>
                <path d={icon} />
              </svg>
              {text(vn, labelEn)}
            </li>
          ))}
        </ul>
      </details>}
      {onUndo && (
        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo}
          title={text('Hoàn tác chỉnh sửa vừa rồi (Ctrl+Z)', 'Undo last edit (Ctrl+Z)')}
          aria-label={text('Hoàn tác chỉnh sửa', 'Undo edit')}
        >
          <Undo2 size={15} />
          <span className="pm-label">
            {undoCount > 0
              ? `${text('Hoàn tác', 'Undo')} (${undoCount})`
              : text('Hoàn tác', 'Undo')}
          </span>
        </button>
      )}
      <div className="pm-robot">
        <button type="button" onClick={onSystem} title={robotId + ' · ' + system}
          className="pm-robot-status" data-status={status}>
          <Bot size={17} /><span className="pm-robot-id">{robotId}</span>
          <span className="pm-state">{label}</span>
        </button>
        {connection && <ConnectionButton connection={connection} vi={vi} expanded={networkOpen}
          buttonRef={networkTrigger} onClick={onNetwork} />}
        {onEco && <EcoButton vi={vi} eco={connection?.eco} expanded={ecoOpen} buttonRef={ecoTrigger} onClick={onEco} />}
        <span className="pm-speed" title={text('Tốc độ xe', 'Vehicle speed')}>
          <Gauge size={16} />{speed == null ? '—' : Math.abs(speed).toFixed(2)} <small>m/s</small>
        </span>
        {heading != null && <span className="pm-heading" title={text('Góc hướng trên bản đồ', 'Map heading')}>
          {((Math.round(heading * 180 / Math.PI) % 360) + 360) % 360}°
        </span>}
        <button type="button" onClick={onFocusRobot} disabled={!onFocusRobot} title={focus} aria-label={focus}>
          <LocateFixed size={18} />
        </button>
      </div>
      {navigating && <button type="button" className="pm-stop" onClick={onStop}>
        <Square size={13} fill="currentColor" />{text('Dừng', 'Stop')}
      </button>}
    </div>
  );
}
