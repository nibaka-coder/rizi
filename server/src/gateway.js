'use strict';

const { timingSafeEqual } = require('node:crypto');

// 仅适用于同机反向代理；应用不解析浏览器提交的 SSO Cookie 或转发地址。
function gateway(env) {
  const mode = env.RIZI_AUTH_MODE ?? 'local';
  if (mode === 'local') return null;
  if (mode !== 'gateway') throw new Error('未知认证模式');
  const user = env.RIZI_ALLOWED_USER;
  const key = env.RIZI_PROXY_KEY;
  const origin = env.RIZI_PUBLIC_ORIGIN;
  if (!user || !/^[\w.@+-]{1,128}$/.test(user) || !/^[a-f0-9]{64}$/.test(key || '')) {
    throw new Error('网关模式需指定唯一授权用户及独立代理密钥');
  }
  const url = new URL(origin);
  if (url.origin !== origin || (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))) {
    throw new Error('网关来源必须为 HTTPS origin 或本地模拟地址');
  }
  const secret = Buffer.from(key);
  return (req, res, next) => {
    const presented = Buffer.from(req.get('X-Rizi-Proxy-Key') || '');
    const identity = req.get('X-Rizi-User');
    if (req.socket.remoteAddress !== '127.0.0.1' || presented.length !== secret.length ||
        !timingSafeEqual(secret, presented)) {
      return res.status(403).json({ error:'无法确认代理来源' });
    }
    if (!identity) return res.status(401).json({ error:'请通过统一登录验证身份' });
    if (identity !== user) return res.status(403).json({ error:'此账号没有访问权限' });
    if (!['GET','HEAD'].includes(req.method) && req.get('Origin') !== origin) {
      return res.status(403).json({ error:'请求来源不匹配' });
    }
    // 网关必须消费注销请求；透传到应用时不能假报成功。
    if (/^\/auth(?:\/|$)/i.test(req.path)) {
      if (req.method === 'GET' && req.path === '/auth/status') return res.json({ mode:'gateway', loggedIn:true });
      if (req.path === '/auth/logout') return res.status(503).json({ error:'统一注销尚未由网关处理' });
      return res.status(403).json({ error:'已停用本地认证' });
    }
    next();
  };
}

module.exports = { gateway };
