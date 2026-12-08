import { FoxgloveViewer } from '@foxglove/embed';
import { Download, ExternalLink, MonitorUp, RefreshCw } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRobotControlText } from '../../context/RobotControlLanguage';
import { fetchRos2RuntimeStatus } from '../../services/workflowApi';
import { FOXGLOVE_PORT } from '../../services/rosbridgeService';

const LAYOUT_URL = '/foxglove/hcrobot-slam-layout.json';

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

// Connect from HCROBOT so the local bridge uses the web app's network context.
function openLiveTransport({ url, protocols, onOpen, onMessage, onError, onClose }) {
  const socket = new WebSocket(url, protocols);
  socket.binaryType = 'arraybuffer';
  socket.onopen = () => onOpen(socket.protocol);
  socket.onmessage = (event) => onMessage(event.data);
  socket.onerror = () => onError(new Error('Could not connect to Foxglove Bridge.'));
  socket.onclose = ({ code, reason, wasClean }) => onClose({ code, reason, wasClean });
  return {
    send: (frame) => socket.send(frame),
    close: () => socket.close(),
  };
}

export const FoxgloveWebViewer = ({ host = '127.0.0.1', port = FOXGLOVE_PORT }) => {
  const rc = useRobotControlText();
  const containerRef = useRef(null);
  const [viewerReady, setViewerReady] = useState(false);
  const [viewerError, setViewerError] = useState('');
  const [isBridgeReachable, setIsBridgeReachable] = useState(null);
  const [isChecking, setIsChecking] = useState(false);

  const websocketUrl = buildFoxgloveWsUrl(host, port);
  const foxgloveWebUrl = buildFoxgloveWebUrl(websocketUrl);
  const foxgloveDesktopUrl = buildFoxgloveDesktopUrl(websocketUrl);

  useEffect(() => {
    setViewerReady(false);
    setViewerError('');
    if (!window.isSecureContext) {
      setViewerError(rc('Use localhost or HTTPS to embed Foxglove.'));
      return;
    }

    const controller = new AbortController();
    const viewer = new FoxgloveViewer({
      parent: containerRef.current,
      orgSlug: import.meta.env.VITE_FOXGLOVE_ORG_SLUG || undefined,
    });

    viewer.addEventListener('error', ({ detail }) => {
      setViewerError(detail);
    });
    viewer.addEventListener('ready', () => {
      setViewerReady(true);
      const source = { type: 'live', protocol: 'foxglove-websocket', url: websocketUrl };
      viewer.setDataSource(viewer.getCapabilities().parentOwnedLiveTransport === 'available'
        ? { ...source, transport: openLiveTransport }
        : source);
    });

    fetch(LAYOUT_URL, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error('Could not load the HCROBOT layout.');
        return response.json();
      })
      .then((opaqueLayout) => {
        if (!controller.signal.aborted) viewer.selectLayout({ storageKey: 'hcrobot-slam-2d', opaqueLayout });
      })
      .catch(() => {
        if (!controller.signal.aborted) setViewerError(rc('Could not load the HCROBOT layout.'));
      });

    return () => {
      controller.abort();
      viewer.destroy();
    };
  }, [rc, websocketUrl]);

  const checkConnection = useCallback(async () => {
    setIsChecking(true);
    try {
      const runtime = await fetchRos2RuntimeStatus(AbortSignal.timeout(5000));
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
    <div className="relative flex h-full w-full flex-col overflow-hidden rounded-xl border border-[#D3BF9C] bg-[#252823]">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs text-[#FAF6EB]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold">Foxglove ROS 2</span>
          <span className="rounded border border-[#9E8055] px-2 py-0.5 font-mono text-[10px]">
            {isChecking || isBridgeReachable === null
              ? rc('CHECKING...')
              : isBridgeReachable
                ? `BRIDGE ONLINE (:${port})`
                : `BRIDGE OFFLINE (:${port})`}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={checkConnection}
            disabled={isChecking}
            className="flex items-center gap-1.5 rounded border border-[#9E8055] px-2 py-1 font-semibold hover:bg-[#3A3D36] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${isChecking ? 'animate-spin' : ''}`} />
            {rc('Check connection')}
          </button>
          <a href={LAYOUT_URL} download title={rc('DOWNLOAD 2D LAYOUT')} aria-label={rc('DOWNLOAD 2D LAYOUT')} className="rounded p-1.5 hover:bg-[#3A3D36]">
            <Download className="h-4 w-4" />
          </a>
          <a href={foxgloveWebUrl} target="_blank" rel="noopener noreferrer" title={rc('OPEN FOXGLOVE')} aria-label={rc('OPEN FOXGLOVE')} className="rounded p-1.5 hover:bg-[#3A3D36]">
            <ExternalLink className="h-4 w-4" />
          </a>
          <a href={foxgloveDesktopUrl} target="_blank" rel="noopener noreferrer" title={rc('OPEN DESKTOP APP')} aria-label={rc('OPEN DESKTOP APP')} className="rounded p-1.5 hover:bg-[#3A3D36]">
            <MonitorUp className="h-4 w-4" />
          </a>
        </div>
      </div>

      {viewerError ? (
        <p role="alert" className="shrink-0 bg-[#FAF6EB] px-3.5 py-2 text-xs text-[#252823]">{viewerError}</p>
      ) : !viewerReady && (
        <p role="status" className="shrink-0 px-3.5 pb-2 text-xs text-[#EDE7DD]">
          {rc('Loading Foxglove. Sign in inside the viewer if prompted.')}
        </p>
      )}
      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden [&>iframe]:block" />
    </div>
  );
};
