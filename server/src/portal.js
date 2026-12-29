'use strict';
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function portalUrl(value) {
  if (!value) return null;
  const url = new URL(value);
  const loopback = url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if ((!loopback && url.protocol !== 'https:') || url.username || url.password ||
      url.search || url.hash || url.origin === 'null' || url.href.includes('*')) {
    throw new Error('LifeHub 地址仅允许固定 HTTPS 入口或本地模拟地址');
  }
  return url;
}

function portal(env, webDist) {
  const url = portalUrl(env.RIZI_LIFEHUB_URL);
  const ancestors = url ? `'self' ${url.origin}` : "'self'";
  const expected = env.RIZI_RELEASE_SHA16;
  const version = env.RIZI_RELEASE_NAME;
  return {
    url: url?.href || null,
    headers(req,res,next) {
      res.set('Content-Security-Policy', `frame-ancestors ${ancestors}`);
      res.set('Referrer-Policy','no-referrer');
      if (req.path === '/' || req.path.endsWith('.html') || req.get('Sec-Fetch-Dest') === 'document') {
        res.set('Cache-Control','no-store');
      }
      next();
    },
    release(req,res) {
      res.set('Cache-Control','no-store');
      if (!expected || !version) return res.json({state:'unregistered'});
      try {
        const bytes = fs.readFileSync(path.join(webDist,'index.html'));
        const hash = createHash('sha256').update(bytes).digest('hex').slice(0,16);
        const meta = /<meta name="rizi-release" content="([A-Za-z0-9._+-]+):([0-9a-f-]{36})"/.exec(bytes.toString());
        if (hash === expected && meta && version === meta[1]) {
          return res.json({state:'verified', app:'rizi', version, build:meta[2], hash});
        }
      } catch { /* 未发布或入口暂时不可读，禁止刷新 */ }
      return res.json({state:'mismatch'});
    },
  };
}
module.exports = { portal, portalUrl };
