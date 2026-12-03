import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const viewerPage = /^\/robot\/simulation\/[\da-f]{32}\/?$/i;
const viewerApi = /^\/api\/v1\/workflows\/simulation-screen\/[\da-f]{32}$/i;
const activeAds = '/api/v1/advertisements/active';
const recommendations = '/api/v1/ai/service-recommendations';
const staticFiles = /^\/(?:assets|images|maps|icons)\/|^\/(?:floor-plan\.svg|manifest\.json|favicon\.ico)$/;
const backend = 'http://127.0.0.1:8000';

export default defineConfig({
  build: {
    outDir: fileURLToPath(new URL('./node_modules/.cache/hcrobot-simulation-preview', import.meta.url)),
  },
  preview: {
    host: '127.0.0.1',
    port: 3197,
    strictPort: true,
    allowedHosts: ['.ts.net'],
    proxy: {
      '/api/': backend,
    },
  },
  plugins: [{
    name: 'simulation-preview-routes',
    configurePreviewServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
        const read = request.method === 'GET' || request.method === 'HEAD';
        const readRoute = viewerPage.test(pathname) || viewerApi.test(pathname) ||
          pathname === activeAds || staticFiles.test(pathname);
        const smallRecommendation = request.method === 'POST' && pathname === recommendations &&
          Number(request.headers['content-length']) > 0 && Number(request.headers['content-length']) <= 1024;
        if ((read && readRoute) || smallRecommendation) {
          next();
          return;
        }
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Not found');
      });
    },
  }],
});
