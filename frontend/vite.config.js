import { defineConfig, createLogger, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'node:url';

const backendEnvDir = fileURLToPath(new URL('../backend/', import.meta.url));

function bridgePortDefines(mode) {
  const env = loadEnv(mode, backendEnvDir, ['ROSBRIDGE_PORT', 'FOXGLOVE_PORT']);
  const port = (name, fallback) => {
    const value = env[name] ?? String(fallback);
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
      throw new Error(`${name} must be a port between 1 and 65535.`);
    }
    return Number(value);
  };
  const rosbridgePort = port('ROSBRIDGE_PORT', 9090);
  const foxglovePort = port('FOXGLOVE_PORT', 8765);
  if (rosbridgePort === foxglovePort) throw new Error('ROSBRIDGE_PORT and FOXGLOVE_PORT must be different.');
  return { __HCROBOT_ROSBRIDGE_PORT__: rosbridgePort, __HCROBOT_FOXGLOVE_PORT__: foxglovePort };
}

const detectHostNetworkIps = () => {
  let tailscaleIp = '';
  let lanIp = '';
  try {
    const interfaces = os.networkInterfaces();
    for (const [name, addrs] of Object.entries(interfaces)) {
      if (!Array.isArray(addrs)) continue;
      for (const addr of addrs) {
        if (!addr || addr.internal || addr.family !== 'IPv4') continue;
        const ip = addr.address;
        if (ip.startsWith('100.') || name.toLowerCase().includes('tailscale')) {
          if (!tailscaleIp) tailscaleIp = ip;
        } else if (
          ip.startsWith('192.168.') ||
          ip.startsWith('10.') ||
          /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)
        ) {
          if (!lanIp || name.toLowerCase().includes('wi-fi') || name.toLowerCase().includes('wlan')) {
            lanIp = ip;
          }
        }
      }
    }
  } catch {
    // ignore network detection error
  }
  return {
    tailscaleIp: tailscaleIp || '100.64.240.42',
    lanIp: lanIp || '192.168.1.149',
  };
};

const detectedIps = detectHostNetworkIps();

const customLogger = createLogger();
const originalError = customLogger.error.bind(customLogger);
customLogger.error = (msg, options) => {
  if (
    (typeof msg === 'string' && msg.includes('ws proxy socket error')) ||
    options?.error?.code === 'ECONNRESET' ||
    options?.error?.code === 'ECONNABORTED'
  ) {
    return;
  }
  originalError(msg, options);
};

const preventEconnresetPlugin = () => ({
  name: 'prevent-econnreset',
  configureServer(server) {
    // Process-level safeguard for unhandled ECONNRESET in dev
    process.on('uncaughtException', (err) => {
      if (err?.code === 'ECONNRESET' || err?.code === 'ECONNABORTED') {
        return;
      }
      console.error('Uncaught Exception:', err);
    });

    server.httpServer?.on('clientError', (err, socket) => {
      if (err?.code === 'ECONNRESET' || !socket.writable) {
        socket.destroy();
        return;
      }
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    });

    server.httpServer?.on('connection', (socket) => {
      socket.on('error', (err) => {
        if (err?.code === 'ECONNRESET' || err?.code === 'ECONNABORTED') {
          return;
        }
      });
    });

    server.httpServer?.on('upgrade', (req, socket, head) => {
      socket.on('error', (err) => {
        if (err?.code === 'ECONNRESET' || err?.code === 'ECONNABORTED') {
          return;
        }
      });
    });
  },
});

const IGNORED_PROXY_ERRORS = new Set(['ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ECONNREFUSED']);

function attachWsErrorGuards(proxy) {
  proxy.on('error', (err) => {
    if (IGNORED_PROXY_ERRORS.has(err.code)) return;
    console.warn('[vite proxy error]:', err.message);
  });
  proxy.on('open', (proxySocket) => {
    proxySocket.on('error', (err) => {
      if (IGNORED_PROXY_ERRORS.has(err.code)) return;
      console.warn('[vite proxy target socket error]:', err.message);
    });
  });
  proxy.on('proxyReqWs', (_proxyReq, _req, clientSocket) => {
    clientSocket.on('error', (err) => {
      if (IGNORED_PROXY_ERRORS.has(err.code)) return;
      console.warn('[vite proxy client socket error]:', err.message);
    });
  });
}

export default defineConfig(({ mode }) => {
  const bridgePorts = bridgePortDefines(mode);
  return {
    customLogger,
    define: {
      __DETECTED_TAILSCALE_IP__: JSON.stringify(detectedIps.tailscaleIp),
      __DETECTED_LAN_IP__: JSON.stringify(detectedIps.lanIp),
      ...bridgePorts,
    },
    plugins: [react(), basicSsl(), preventEconnresetPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    server: {
      port: 3000,
      host: '0.0.0.0',
      allowedHosts: true,
      strictPort: true,
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:8000',
          changeOrigin: true,
          ws: true,
          configure: attachWsErrorGuards,
        },
        '/rosbridge': {
          target: `ws://127.0.0.1:${bridgePorts.__HCROBOT_ROSBRIDGE_PORT__}`,
          changeOrigin: true,
          ws: true,
          rewrite: (reqPath) => reqPath.replace(/^\/rosbridge/, '') || '/',
          configure: attachWsErrorGuards,
        },
        '/static': {
          target: 'http://127.0.0.1:8000',
          changeOrigin: true,
        },
      },
    },

    test: {
      globals: true,
      environment: 'node',
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (id.includes('@tensorflow') || id.includes('@mediapipe')) {
                return 'vendor-vision';
              }
              if (id.includes('lucide-react')) {
                return 'vendor-icons';
              }
              return 'vendor-core';
            }
          },
        },
      },
      chunkSizeWarningLimit: 1200,
    },
  };
});

