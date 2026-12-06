const DEFAULT_BACKEND_ORIGIN = 'https://yungwhore.taila9018b.ts.net';

function buildProxyRequest(request, backendOrigin, pathname, search) {
  const targetUrl = new URL(`${backendOrigin}${pathname}${search}`);
  const headers = new Headers(request.headers);
  headers.set('host', targetUrl.host);
  return {
    targetUrl,
    proxyRequest: new Request(targetUrl.toString(), {
      method: request.method,
      headers,
      body: ['GET', 'HEAD'].includes(request.method) ? null : request.body,
      redirect: 'follow',
    }),
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const backendOrigin = (env?.BACKEND_ORIGIN || DEFAULT_BACKEND_ORIGIN).replace(/\/+$/, '');

    // 1. Chuyển tiếp toàn bộ API calls (/api/*), static uploads (/static/*) và /health về Tailscale Funnel Backend trên Laptop
    if (
      url.pathname.startsWith('/api') ||
      url.pathname.startsWith('/static') ||
      url.pathname === '/health'
    ) {
      const { targetUrl, proxyRequest } = buildProxyRequest(request, backendOrigin, url.pathname, url.search);

      // Hỗ trợ WebSocket Upgrade nguyên bản qua Cloudflare Worker
      if (request.headers.get('Upgrade') === 'websocket') {
        return fetch(targetUrl.toString(), request);
      }

      try {
        return await fetch(proxyRequest);
      } catch (err) {
        return new Response(
          JSON.stringify({
            error: 'Backend Gateway Error',
            message: 'Khong the ket noi toi Backend Laptop qua Tailscale Funnel',
            details: err.message,
          }),
          {
            status: 502,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
    }

    // 2. Ưu tiên proxy bản đồ động (/maps/*) từ Backend Laptop; nếu backend offline/404 thì fallback về static assets trong dist
    if (url.pathname.startsWith('/maps/')) {
      try {
        const { proxyRequest } = buildProxyRequest(request, backendOrigin, url.pathname, url.search);
        const backendRes = await fetch(proxyRequest);
        if (backendRes.ok) {
          return backendRes;
        }
      } catch {
        // Fallback sang env.ASSETS khi backend tạm thời không phản hồi
      }
    }

    // 3. Các assets tĩnh (HTML, CSS, JS, ảnh) được phục vụ từ thư mục dist của Vite
    const assetResponse = await env.ASSETS.fetch(request);

    // Đảm bảo index.html, sw.js, manifest.json KHÔNG BAO GIỜ bị cache để PWA tự động cập nhật code mới tức thì
    const pathname = url.pathname.toLowerCase();
    if (
      pathname === '/' ||
      pathname === '/index.html' ||
      pathname === '/map.html' ||
      pathname === '/sw.js' ||
      pathname === '/manifest.json' ||
      pathname === '/manifest-login.json'
    ) {
      const responseHeaders = new Headers(assetResponse.headers);
      responseHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
      responseHeaders.set('Pragma', 'no-cache');
      responseHeaders.set('Expires', '0');
      return new Response(assetResponse.body, {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers: responseHeaders,
      });
    }

    return assetResponse;
  },
};

