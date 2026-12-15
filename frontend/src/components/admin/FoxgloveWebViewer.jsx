import { useRobotControlText } from '../../context/RobotControlLanguage';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchRos2RuntimeStatus } from '../../services/workflowApi';
import { FOXGLOVE_PORT } from '../../services/rosbridgeService';
import { ExternalLink } from 'lucide-react';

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
    <section aria-label="Foxglove" className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-[#D3BF9C] bg-[#252823] text-[#FAF6EB]">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/15 px-4 py-2.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h2 className="text-sm font-bold">Foxglove</h2>
          <span role="status" className="text-xs text-[#EDE7DD]">
            {isBridgeReachable === null ? rc('Checking bridge…') : isBridgeReachable ? rc('Bridge online') : rc('Bridge offline')}
          </span>
        </div>
        <button
          type="button"
          onClick={checkConnection}
          disabled={isChecking}
          className="rounded-md border border-white/25 px-3 py-1.5 text-xs font-semibold hover:bg-white/10 disabled:opacity-50"
        >
          {rc('Check connection')}
        </button>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        <div className="mx-auto w-full max-w-xl space-y-5">
          <a
            href={foxgloveWebUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-lg bg-[#FAF6EB] px-4 py-2.5 text-xs font-bold text-[#252823] hover:bg-white"
          >
            {rc('Open live map')}
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>

          <div role="group" aria-label="ROS 2" className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onStartMapping}
              disabled={isRuntimeBusy || !onStartMapping}
              className="rounded-lg border border-white/25 px-3 py-2 text-xs font-semibold hover:bg-white/10 disabled:opacity-50"
            >
              {rc('Scan map')}
            </button>
            <button
              type="button"
              onClick={onStartNavigation}
              disabled={isRuntimeBusy || !onStartNavigation}
              className="rounded-lg border border-white/25 px-3 py-2 text-left text-xs font-semibold hover:bg-white/10 disabled:opacity-50"
            >
              {rc('Start navigation')}
            </button>
            {activeMapName && (
              <span className="max-w-full break-words self-center text-xs text-[#EDE7DD]">
                {rc('Map')} · <bdi>{activeMapName}</bdi>
              </span>
            )}
          </div>
          {isRuntimeBusy && <p role="status" className="text-xs text-[#EDE7DD]">{rc('Starting ROS 2...')}</p>}

          <details className="border-t border-white/15 pt-3 text-xs text-[#EDE7DD]">
            <summary className="cursor-pointer font-semibold hover:text-white">{rc('Foxglove setup')}</summary>
            <div className="mt-3 space-y-3">
              <p className="break-all font-mono">{websocketUrl}</p>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                <a className="font-semibold underline" href="/foxglove/hcrobot-slam-layout.json" download="hcrobot-slam-layout.json">
                  {rc('Download 2D layout')}
                </a>
                <a className="font-semibold underline" href={foxgloveDesktopUrl} target="_blank" rel="noopener noreferrer">
                  {rc('Open desktop app')}
                </a>
              </div>
              <ol className="list-decimal space-y-1 pl-5">
                <li>{rc('In Foxglove, choose')} <strong>Layouts → Import from file</strong>.</li>
                <li>{rc('Select layout')} <strong>HCROBOT SLAM 2D</strong>.</li>
                <li>{rc('Set Fixed frame and Display frame to')} <strong>map</strong>{rc(', and Follow mode to')} <strong>Off</strong>.</li>
                <li>{rc('Enable topic')} <strong>/foxglove/robot_marker</strong>. {rc('Keep the URDF layer disabled.')}</li>
              </ol>
            </div>
          </details>
        </div>
      </div>
    </section>
  );
};
