// 仅使用隔离模拟身份和数据库，不访问真实网关。
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { gateway } = require('../src/gateway');

async function run() {
  const root = fs.mkdtempSync(path.join(__dirname, 'verify-gateway-'));
  const key = randomBytes(32).toString('hex');
  const origin = 'https://mock.invalid';
  assert.throws(() => gateway({ RIZI_AUTH_MODE:'gateway' }));
  assert.throws(() => gateway({ RIZI_AUTH_MODE:'unknown' }));
  Object.assign(process.env, {
    DB_PATH:path.join(root,'mock.db'), BACKUP_DIR:path.join(root,'backups'),
    RIZI_AUTH_MODE:'gateway', RIZI_ALLOWED_USER:'test-owner', RIZI_PROXY_KEY:key, RIZI_REMINDER_MODE:'off',
    RIZI_PUBLIC_ORIGIN:origin, SETUP_KEY:'', BACKUP_ON_START:'false',
  });
  const app = require('../src/app');
  const db = require('../src/db');
  const server = app.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const url = `http://127.0.0.1:${server.address().port}/api/`;
    const user = { 'X-Rizi-User':'test-owner' };
    const trusted = { 'X-Rizi-Proxy-Key':key };
    const allowed = { ...trusted, ...user, Origin:origin };
    async function check(route, headers, expected, method='GET') {
      const res = await fetch(url+route,{method, headers, redirect:'error'});
      assert.equal(res.status,expected,route);
      assert.equal(res.headers.get('cache-control'),'no-store');
      return res.json();
    }
    for (const route of ['auth/status','sync','people/view','backup/export','backup/status']) {
      await check(route, user, 403);
      await check(route, trusted, 401);
      await check(route, {...trusted,'X-Rizi-User':'other'}, 403);
      await check(route, allowed, 200);
    }
    for (const route of ['setup','login','change-password']) await check(`auth/${route}`,allowed,403,'POST');
    await check('auth/logout',allowed,503,'POST');
    await check('backup/now',{...allowed,Origin:'https://other.invalid'},403,'POST');
    const status = await check('auth/status',allowed,200);
    assert.deepEqual(status,{mode:'gateway', loggedIn:true});
    assert.equal(db.prepare('select count(*) from sessions').pluck().get(),0);
    console.log('通过：网关配置失败关闭、直连拒绝、单用户授权、写入来源、备份鉴权、本地登录停用、未接管注销阻断');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    db.close();
    fs.rmSync(root,{recursive:true,force:true});
  }
}
run().catch(err=>{console.error(err);process.exitCode=1;});
