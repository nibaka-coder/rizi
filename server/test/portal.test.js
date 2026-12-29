'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { portal, portalUrl } = require('../src/portal');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

test('门户仅允许固定地址，嵌入只授权精确来源', () => {
  for (const url of ['http://hub.invalid','//hub.invalid','https://*.invalid','https://user@hub.invalid',
    'https://hub.invalid/?next=https://other.invalid', 'javascript:void(0)']) {
    assert.throws(()=>portalUrl(url));
  }
  for (const url of [null,'https://hub.invalid/apps/']) {
    const site = portal({ RIZI_LIFEHUB_URL:url });
    const headers = {};
    site.headers({path:'/'},{set:(key,value)=>{headers[key]=value;}},()=>{});
    assert.equal(site.url,url);
    assert.equal(headers['Content-Security-Policy'],`frame-ancestors 'self'${url?' https://hub.invalid':''}`);
  }
});

test('版本标记须匹配构建名称和首页，缺失和错配均不可更新', t => {
  const dir = fs.mkdtempSync(path.join(__dirname,'portal-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const html = '<meta name="rizi-release" content="rc.1:12345678-1234-1234-1234-123456789abc">';
  const hash = createHash('sha256').update(html).digest('hex').slice(0,16);
  const env = {RIZI_RELEASE_NAME:'rc.1', RIZI_RELEASE_SHA16:hash};
  const read = config => {
    let result;
    portal(config,dir).release({}, {set(){},json(data){result=data;}});
    return result;
  };
  assert.equal(read({}).state,'unregistered');
  assert.equal(read(env).state,'mismatch');
  fs.writeFileSync(path.join(dir,'index.html'),html);
  assert.equal(read(env).hash,hash);
  assert.equal(read({...env,RIZI_RELEASE_NAME:'rc.2'}).state,'mismatch');
  fs.appendFileSync(path.join(dir,'index.html'),' ');
  assert.equal(read(env).state,'mismatch');
});
