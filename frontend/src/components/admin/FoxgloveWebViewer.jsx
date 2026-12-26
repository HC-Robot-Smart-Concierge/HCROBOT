import { useRobotControlText } from '../../context/RobotControlLanguage';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FoxgloveViewer } from '@foxglove/embed-react';
import { fetchRos2RuntimeStatus } from '../../services/workflowApi';
import { FOXGLOVE_PORT } from '../../services/rosbridgeService';
import { ExternalLink, Map as MapIcon, RefreshCw, Settings2, Box } from 'lucide-react';
import { SlamMapPreview } from './SlamMapPreview';

const LAYOUT_URL = '/foxglove/hcrobot-slam-layout.json';
const SIDEBARS = { left: 'closed', right: 'closed' };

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

function EmbeddedFoxglove({ websocketUrl, onRetry, onShowMap }) {
  const rc = useRobotControlText();
  const [layout, setLayout] = useState();
  const [status, setStatus] = useState('loading');
  const secure = typeof window !== 'undefined' && window.isSecureContext;
  const data = useMemo(() => ({
    type: 'live', protocol: 'foxglove-websocket', url: websocketUrl,
  }), [websocketUrl]);

  useEffect(() => {
    if (!secure) return;
    const controller = new AbortController();
    fetch(LAYOUT_URL, { signal: controller.signal })
      .then((response) => response.ok ? response.json() : undefined)
      .then((opaqueLayout) => {
        if (!controller.signal.aborted && opaqueLayout?.layout) {
          setLayout({ storageKey: 'hcrobot-slam-2d', opaqueLayout });
        }
      })
      .catch(() => {}); // Foxglove can still open its default layout.
    const timeout = window.setTimeout(() => {
      setStatus((current) => current === 'loading' ? 'waiting' : current);
    }, 15000);
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [secure]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {secure && (
        <FoxgloveViewer
          className="min-h-0 w-full flex-1"
          orgSlug={import.meta.env.VITE_FOXGLOVE_ORG_SLUG || undefined}
          data={data}
          layout={layout}
          initialSidebars={SIDEBARS}
          colorScheme="dark"
          onReady={() => setStatus('ready')}
          onError={() => setStatus('error')}
        />
      )}
      {status !== 'ready' && (
        <div role="status" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-3 py-2 text-xs text-[#EDE7DD]">
          {!secure ? rc('Open this page over HTTPS or localhost to embed Foxglove.')
            : status === 'error' ? rc('Foxglove could not open the connection or layout.')
              : status === 'waiting' ? rc('Foxglove is taking longer than expected. Check your connection or sign in.')
                : rc('Sign in to Foxglove with a Pro, Academic or Enterprise account.')}
          {secure && status !== 'loading' && (
            <button type="button" className="font-semibold underline" onClick={onRetry}>{rc('Refresh')}</button>
          )}
          <button type="button" className="font-semibold underline" onClick={onShowMap}>{rc('View 2D map')}</button>
        </div>
      )}
    </div>
  );
}

export const FoxgloveWebViewer = ({
  active = true,
  grid,
  rosClient,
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
  const [viewer, setViewer] = useState(import.meta.env.VITE_FOXGLOVE_ORG_SLUG ? 'foxglove' : 'map');
  const [showSetup, setShowSetup] = useState(false);
  const [reload, setReload] = useState(0);

  const websocketUrl = import.meta.env.VITE_FOXGLOVE_WS_URL || buildFoxgloveWsUrl(host, port);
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
    if (!active) return;
    checkConnection();
    const intervalId = window.setInterval(checkConnection, 10000);
    return () => window.clearInterval(intervalId);
  }, [active, checkConnection]);

  const selectViewer = (next) => {
    setViewer(next);
    setShowSetup(false);
  };

  return (
    <section aria-label="Foxglove" className="slam-viewer flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-[#D3BF9C] bg-[#252823] text-[#FAF6EB]">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/15 px-3 py-2">
        <div className="slam-viewer-switch" role="group" aria-label={rc('Map')}>
          <button type="button" aria-pressed={viewer === 'map'} onClick={() => selectViewer('map')}>
            <MapIcon size={15} aria-hidden="true" />{rc('2D map')}
          </button>
          <button type="button" aria-pressed={viewer === 'foxglove'} onClick={() => selectViewer('foxglove')}>
            <Box size={15} aria-hidden="true" />Foxglove
          </button>
        </div>
        <div className="flex items-center gap-1">
          <span role="status" className="mr-1 hidden items-center gap-1.5 text-xs text-[#EDE7DD] sm:flex">
            <i className={isBridgeReachable ? 'bg-emerald-400' : 'bg-amber-300'} aria-hidden="true" />
            Foxglove Bridge ·{' '}
            {isBridgeReachable === null ? rc('Checking bridge…') : isBridgeReachable ? rc('Bridge online') : rc('Bridge offline')}
          </span>
          <button type="button" className="slam-tool" title={rc('Check connection')} aria-label={rc('Check connection')}
            onClick={checkConnection} disabled={isChecking}>
            <RefreshCw size={15} className={isChecking ? 'animate-spin' : ''} />
          </button>
          <button type="button" className="slam-tool" title={rc('Foxglove setup')} aria-label={rc('Foxglove setup')}
            aria-expanded={showSetup} onClick={() => setShowSetup(!showSetup)}>
            <Settings2 size={16} />
          </button>
          <a href={foxgloveWebUrl} target="_blank" rel="noopener noreferrer" className="slam-tool"
            title={rc('Open Foxglove in a new tab')} aria-label={rc('Open Foxglove in a new tab')}>
            <ExternalLink size={15} />
          </a>
        </div>
      </header>

      <div className="relative min-h-0 flex-1">
        {active && (viewer === 'foxglove' ? (
          <EmbeddedFoxglove
            key={websocketUrl + ':' + reload}
            websocketUrl={websocketUrl}
            onRetry={() => setReload((value) => value + 1)}
            onShowMap={() => selectViewer('map')}
          />
        ) : (
          <SlamMapPreview grid={grid} rosClient={rosClient} />
        ))}
        {showSetup && (
          <div className="absolute inset-0 z-10 space-y-3 overflow-auto bg-[#252823] p-4 text-xs text-[#EDE7DD]">
            <div className="flex items-center justify-between">
              <h3 className="font-bold">{rc('Foxglove setup')}</h3>
              <button type="button" className="font-semibold underline" onClick={() => setShowSetup(false)}>{rc('Close')}</button>
            </div>
            <p className="break-all font-mono">{websocketUrl}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              <a className="font-semibold underline" href={LAYOUT_URL} download="hcrobot-slam-layout.json">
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
        )}
      </div>
      <footer role="group" aria-label="ROS 2" className="flex shrink-0 flex-wrap items-center gap-2 border-t border-white/15 px-3 py-2">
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
          className="rounded-lg border border-white/25 px-3 py-2 text-xs font-semibold hover:bg-white/10 disabled:opacity-50"
        >
          {rc('Start navigation')}
        </button>
        {activeMapName && (
          <span className="ml-auto min-w-0 truncate text-xs text-[#EDE7DD]">
            {rc('Map')} · <bdi>{activeMapName}</bdi>
          </span>
        )}
        {isRuntimeBusy && <p role="status" className="text-xs text-[#EDE7DD]">{rc('Starting ROS 2...')}</p>}
      </footer>
    </section>
  );
};
