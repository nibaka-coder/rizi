// 仅缓存同源、带构建指纹的脚本和样式。导航、认证、备份和业务响应均不落入缓存。
const CACHE = 'rizi-static-v6';
self.addEventListener('install', e => e.waitUntil(self.skipWaiting()));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

async function asset(req, extension) {
  // 嵌入或隐私浏览环境可能禁用 Cache Storage；在线加载仍可正常工作。
  let cache, cached;
  try {
    cache = await caches.open(CACHE);
    cached = await cache.match(req);
  } catch { return fetch(req); }
  if (cached) return cached;
  const result = await fetch(req);
  const mime = (result.headers.get('Content-Type') || '').split(';')[0];
  const valid = extension === 'js' ? ['application/javascript','text/javascript'].includes(mime) : mime === 'text/css';
  if (result.status === 200 && !result.redirected && result.type === 'basic' && valid) {
    await cache.put(req,result.clone()).catch(()=>{});
  }
  return result;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  const file = /^\/assets\/[\w.-]+-[\w-]{8,}\.(js|css)$/.exec(url.pathname);
  if (file && !url.search && ['script','style'].includes(req.destination)) {
    e.respondWith(asset(req,file[1]));
  } else {
    e.respondWith(fetch(req,{cache:'no-store'}));
  }
});
