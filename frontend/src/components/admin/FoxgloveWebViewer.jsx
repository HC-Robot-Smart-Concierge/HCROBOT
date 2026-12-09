import { useRobotControlText } from '../../context/RobotControlLanguage';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchRos2RuntimeStatus } from '../../services/workflowApi';
import { FOXGLOVE_PORT } from '../../services/rosbridgeService';
import {
  Download,
  ExternalLink,
  Loader2,
  MonitorUp,
  RefreshCw,
} from 'lucide-react';

export const buildFoxgloveWsUrl = (host = '127.0.0.1', port = FOXGLOVE_PORT) =>
  `ws://${host}:${port}`;

export const buildFoxgloveWebUrl = (websocketUrl) => {
  const query = new URLSearchParams({
    ds: 'foxglove-websocket',
    'ds.url': websocketUrl,
    openIn: 'web',
  });
  return `https://app.foxglove.dev/~/view?${query.toString()}`;
};

export const buildFoxgloveDesktopUrl = (websocketUrl) => {
  const query = new URLSearchParams({
    ds: 'foxglove-websocket',
    'ds.url': websocketUrl,
    openIn: 'desktop',
  });
  return `https://app.foxglove.dev/~/view?${query.toString()}`;
};

export const FoxgloveWebViewer = ({
  host = '127.0.0.1',
  port = FOXGLOVE_PORT,
  onStartMapping,
  onStartNavigation,
  isRuntimeBusy = false,
  activeMapName = 'phong_lam_viec',
}) => {
  const rc = useRobotControlText();
  const [isBridgeReachable, setIsBridgeReachable] = useState(null);
  const [isChecking, setIsChecking] = useState(false);

  const websocketUrl = useMemo(() => buildFoxgloveWsUrl(host, port), [host, port]);
  const foxgloveWebUrl = useMemo(() => buildFoxgloveWebUrl(websocketUrl), [websocketUrl]);
  const foxgloveDesktopUrl = useMemo(() => buildFoxgloveDesktopUrl(websocketUrl), [websocketUrl]);

  const checkConnection = useCallback(async () => {
    setIsChecking(true);
    try {
      const runtime = await fetchRos2RuntimeStatus();
      setIsBridgeReachable(Boolean(runtime?.foxglove_online));
    } catch {
      setIsBridgeReachable(false);
    } finally {
      setIsChecking(false);
    }
  }, []);

  useEffect(() => {
    checkConnection();
    const intervalId = window.setInterval(checkConnection, 10000);
    return () => window.clearInterval(intervalId);
  }, [checkConnection]);

  return (
    <div className="relative w-full h-full flex flex-col rounded-xl overflow-hidden border border-[#D3BF9C] bg-[#252823]">
      <div className="min-h-10 py-2 px-3.5 bg-[#252823] border-b border-[#252823] flex flex-wrap gap-2 items-center justify-between text-xs text-[#EDE7DD] shrink-0 select-none">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="font-bold tracking-wide text-[#FAF6EB] text-[11px]">
            {rc('FOXGLOVE ROS 2 · EXTERNAL VIEWER')}
          </span>
          <span
            className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold border"
            style={
              isBridgeReachable
                ? { backgroundColor: '#FAF6EB', color: '#252823', borderColor: '#FAF6EB' }
                : { backgroundColor: '#252823', color: '#E2D8C8', borderColor: '#3A3D36' }
            }
          >
            {isBridgeReachable
              ? `BRIDGE ONLINE (:${port})`
              : isChecking
              ? rc('CHECKING...')
              : `BRIDGE OFFLINE (:${port})`}
          </span>
        </div>

        <button
          type="button"
          onClick={checkConnection}
          className="px-2.5 py-1 text-[11px] font-semibold rounded bg-[#9E8055] hover:bg-[#86693F] text-[#FAF6EB] border border-[#3A3D36] flex items-center gap-1.5 transition-all cursor-pointer"
        >
          <RefreshCw className={`w-3 h-3 ${isChecking ? 'animate-spin' : ''}`} />
          <span>{rc('Check connection')}</span>
        </button>
      </div>

      <div className="relative flex-1 min-h-0 overflow-y-auto bg-[#252823] px-4 py-6 flex items-start justify-center">
        <div className="w-full max-w-3xl rounded-2xl border border-[#252823] bg-[#252823] p-6 text-[#FAF6EB]">
          <div className="flex flex-col items-center text-center">
            <div className="w-14 h-14 rounded-2xl bg-[#9E8055] border border-[#3A3D36] flex items-center justify-center mb-4">
              <MonitorUp className="w-6 h-6 text-[#FAF6EB]" />
            </div>
            <h2 className="text-lg font-bold text-[#FAF6EB]">{rc('Open the live map in Foxglove')}</h2>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-[#EDE7DD]">
              {rc("View the live ROS 2 map in Foxglove. Connect to the robot's Foxglove Bridge at")}{' '}
              <strong className="text-[#FAF6EB] font-mono">{websocketUrl}</strong>.
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <a
                href={foxgloveWebUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-4 py-2.5 rounded-xl bg-[#FAF6EB] hover:bg-white text-[#252823] font-bold text-xs flex items-center gap-2 transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{rc('OPEN FOXGLOVE')}</span>
              </a>
              <a
                href="/foxglove/hcrobot-slam-layout.json"
                download="hcrobot-slam-layout.json"
                className="px-4 py-2.5 rounded-xl border border-[#3A3D36] bg-[#9E8055] hover:bg-[#86693F] text-[#FAF6EB] font-semibold text-xs flex items-center gap-2 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{rc('DOWNLOAD 2D LAYOUT')}</span>
              </a>
              <a
                href={foxgloveDesktopUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-4 py-2.5 rounded-xl border border-[#3A3D36] bg-[#9E8055] hover:bg-[#86693F] text-[#FAF6EB] font-semibold text-xs flex items-center gap-2 transition-colors"
              >
                <MonitorUp className="w-3.5 h-3.5" />
                <span>{rc('OPEN DESKTOP APP')}</span>
              </a>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div className="rounded-xl border border-[#252823] bg-[#252823] p-4">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#FAF6EB]">
                {rc('ONE-TIME SETUP')}
              </h3>
              <ol className="mt-2.5 list-decimal pl-5 space-y-1.5 text-xs leading-relaxed text-[#EDE7DD]">
                <li>
                  {rc('Download')} <strong className="text-[#FAF6EB]">hcrobot-slam-layout.json</strong>.
                </li>
                <li>
                  {rc('In Foxglove, choose')} <strong className="text-[#FAF6EB]">Layouts → Import from file</strong>.
                </li>
                <li>
                  {rc('Select layout')} <strong className="text-[#FAF6EB]">HCROBOT SLAM 2D</strong>.
                </li>
                <li>
                  {rc('Set Fixed frame and Display frame to')} <strong className="text-[#FAF6EB]">map</strong>
                  {rc(', and Follow mode to')} <strong className="text-[#FAF6EB]">Off</strong>.
                </li>
                <li>
                  {rc('Enable topic')} <strong className="text-[#FAF6EB]">/foxglove/robot_marker</strong>
                  {rc('; keep the URDF custom layer disabled to avoid incorrectly scaled shapes.')}
                </li>
                <li>{rc('Local/global costmaps, the grid and TF labels are hidden for a clearer map.')}</li>
              </ol>
            </div>

            <div className="rounded-xl border border-[#252823] bg-[#252823] p-4">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#FAF6EB]">
                {rc('START ROS 2')}
              </h3>
              <div className="mt-2.5 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={onStartMapping}
                  disabled={isRuntimeBusy || !onStartMapping}
                  className="p-3 rounded-xl border border-[#3A3D36] bg-[#9E8055] hover:bg-[#86693F] disabled:opacity-50 text-left transition-colors cursor-pointer"
                >
                  <span className="block text-xs font-bold text-[#FAF6EB]">{rc('SCAN MAP')}</span>
                  <span className="block text-[10px] font-medium text-white mt-1">SLAM Toolbox realtime</span>
                </button>
                <button
                  type="button"
                  onClick={onStartNavigation}
                  disabled={isRuntimeBusy || !onStartNavigation}
                  className="p-3 rounded-xl border border-[#3A3D36] bg-[#9E8055] hover:bg-[#86693F] disabled:opacity-50 text-left transition-colors cursor-pointer"
                >
                  <span className="block text-xs font-bold text-[#FAF6EB]">NAVIGATION</span>
                  <span className="block text-[10px] font-medium text-white mt-1">
                    Map: {activeMapName || rc('not selected')}
                  </span>
                </button>
              </div>
              {isRuntimeBusy && (
                <div className="mt-3 flex items-center gap-2 text-xs text-[#EDE7DD]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{rc('Starting ROS 2...')}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="min-h-7 py-1 px-3.5 bg-[#252823] border-t border-[#252823] flex flex-wrap gap-1 items-center justify-between text-[9px] text-[#EDE7DD] font-mono shrink-0 select-none">
        <span>
          <strong className="text-[#EDE7DD]">TOPICS:</strong> /map • /scan • /tf • /foxglove/robot_marker
        </span>
        <span>Viewer: app.foxglove.dev</span>
      </div>
    </div>
  );
};
