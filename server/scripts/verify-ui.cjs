'use strict';
// Node 22 + Chrome。参数为隔离构建目录及可选的 Chrome 可执行文件。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout:delay} = require('node:timers/promises');
const express = require('express');
const repo = path.resolve(__dirname,'../..');
const dist = fs.realpathSync(process.argv[2] || '');
const relative = path.relative(repo,dist);
assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative) && fs.existsSync(path.join(dist,'index.html')));
const temp = fs.mkdtempSync(path.join(repo,'.ui-test-'));
Object.assign(process.env,{
  DB_PATH:path.join(temp,'demo.db'),BACKUP_DIR:path.join(temp,'snapshots'),
  RIZI_AUTH_MODE:'local',RIZI_REMINDER_MODE:'off',RIZI_ALLOW_SEND:'false',COOKIE_SECURE:'false',
  RIZI_LIFEHUB_URL:'',SETUP_KEY:'',APP_NAME:'时间管理局',RIZI_RELEASE_NAME:'',RIZI_RELEASE_SHA16:'',
});
const app = require('../src/application')(dist);
const db = require('../src/db');
const day = require('../src/services/dates').todayShanghai();
const host = express();
let fault = '', writes = 0;
host.get('/frame',(_,res)=>res.send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{margin:0;border:0}iframe{width:100%;height:100dvh;display:block}</style><iframe src="/#/items"></iframe>'));
host.use((req,res,next)=>{
  if (req.method==='POST' && req.path==='/api/dates') {
    writes++;
    if (fault==='reject') return res.status(400).json({error:'模拟校验失败'});
    if (fault==='lost') res.json = ()=>{
      res.type('json').write('{"id":');
      setTimeout(()=>res.destroy(),30);
    };
  }
  next();
});
host.use(app);
const server = host.listen(0,'127.0.0.1');
const chrome = spawn(process.argv.slice(3).find(a=>!a.startsWith('--')) || 'C:/Program Files/Google/Chrome/Application/chrome.exe',[
  '--headless=new','--disable-sync','--disable-background-networking','--no-first-run',
  '--user-data-dir='+path.join(temp,'profile'),'--remote-debugging-pipe','about:blank',
],{stdio:['ignore','ignore','ignore','pipe','pipe']});
const pending = new Map();
let seq=0, buffer='', sessionId;
chrome.stdio[4].setEncoding('utf8').on('data',data=>{
  const parts=(buffer+data).split('\0');
  buffer=parts.pop();
  for (const part of parts) {
    const m=JSON.parse(part);
    if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  }
});
function cmd(method,params={}) {
  return new Promise((resolve,reject)=>{
    const id=++seq;
    pending.set(id,r=>r.error?reject(Error(r.error.message)):resolve(r.result));
    chrome.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0');
  });
}
async function js(expression) {
  const result=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || expression);
  return result.result.value;
}
async function wait(expression) {
  for(let i=0;i<80;i++) {
    if(await js(expression)) return;
    await delay(75);
  }
  throw Error('页面未达到预期：'+expression);
}
async function click(selector) {
  await js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await delay(120);
}
async function fill(selector,value) {
  await js(`(()=>{
    const field=document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,${JSON.stringify(value)});
    field.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await delay(60);
}
async function size(width,height=844) {
  await cmd('Emulation.setDeviceMetricsOverride',{width,height,mobile:width<981,deviceScaleFactor:1});
  await delay(120);
}
async function shot(name) {
  if (!process.argv.includes('--screenshots')) return;
  const bytes=Buffer.from((await cmd('Page.captureScreenshot')).data,'base64');
  fs.writeFileSync(path.join(repo,'docs/screenshots',`qa-${name}.png`),bytes);
}
async function run() {
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const {targetId}=await cmd('Target.createTarget',{url:'about:blank'});
  sessionId=(await cmd('Target.attachToTarget',{targetId,flatten:true})).sessionId;
  await size(390);
  await cmd('Page.navigate',{url:origin+'/api/auth/status'});
  await delay(450);
  assert.equal(await js(`fetch('/api/auth/setup',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({password:crypto.randomUUID()})}).then(r=>r.status)`),200);
  await cmd('Page.navigate',{url:origin+'/#/dates'});
  await wait('!!document.querySelector(".list .empty")');
  await click('#bottom .add');
  await fill('[name=name]','海边旅行');
  await click('.modal-backdrop');
  assert(await js('!!document.querySelector(".discard") && document.querySelector("main").inert'));
  await shot('draft');
  await click('.discard .primary');
  assert.equal(await js('document.querySelector("[name=name]").value'),'海边旅行');
  await js(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))`);
  await wait('!!document.querySelector(".discard")');
  await click('.discard .danger-ghost');
  assert.equal(writes,0);
  assert(await js('!document.querySelector("main").inert'));
  await click('#bottom .add');
  await fill('[name=name]','旅行纪念日');
  fault='reject';
  await click('.form .primary');
  assert.equal(await js('document.querySelector("[name=name]").value'),'旅行纪念日');
  fault='lost';
  await click('.form .primary');
  await wait('!!document.querySelector(".sync-notice")');
  const beforeClick=writes;
  await click('.form .primary');
  assert.equal(writes,beforeClick);
  assert.equal(db.prepare('SELECT count(*) FROM important_dates').pluck().get(),1);
  fault='';
  await click('.modal-close');
  await click('.discard .danger-ghost');
  console.log('通过：空态、遮罩、Esc、放弃修改、校验失败保留输入、提交后断线防重复');
  for(const [tab,name] of [['people','小满'],['items','旅行相机'],['subs','云朵音乐']]) {
    await js(`location.hash='/${tab}'`);
    await delay(150);
    await click('#bottom .add');
    await fill('.form input',name);
    if(tab==='people') {
      await fill('[placeholder="11"]',String(+day.slice(5,7)));
      await fill('[placeholder="20"]',String(+day.slice(8)));
    }
    if(tab==='items') await fill('[placeholder="12"]','12');
    await click('.form .primary');
    await wait('!document.querySelector(".modal") && !!document.querySelector(".list .row")');
    await click('.list .row');
    if(tab==='people') {
      assert(await js('document.querySelector(".detail").innerText.includes("未记录")'));
      await click('.detail-actions .danger-ghost');
      await click('.form .ghost');
      await click('.modal-close');
    } else if(tab==='items') {
      await click('.detail-actions .primary');
      await fill('.form textarea','清洁镜头');
      await size(320,430);
      await js('document.querySelector(".form textarea").focus()');
      await click('.form .ghost');
      await click('.discard .primary');
      assert.equal(await js('document.querySelector(".form textarea").value'),'清洁镜头');
      await size(390);
      await click('.form .primary');
      await wait('!document.querySelector(".modal")');
      await click('.list .row');
      assert(await js('!!document.querySelector(".history")&&!document.querySelector(".danger-ghost")'));
      await click('.modal-close');
    } else {
      await click('.detail-actions .danger-ghost');
      assert(await js('document.querySelector(".delete-impact").innerText.includes("停止扣费")'));
      assert(await js('!document.querySelector(".toast")'));
      await shot('delete');
      await click('.form .ghost');
      await click('.detail-actions .success');
      await click('.form .primary');
      await wait('!document.querySelector(".modal")');
      assert.equal(db.prepare('SELECT count(*) FROM renewals').pluck().get(),1);
    }
  }
  console.log('通过：四类新增、未知出生年、保养历史与删除保护、取消删除、续费');
  await js("location.hash='/dates'");
  await wait('document.querySelector(".list")?.innerText.includes("旅行纪念日")');
  await click('.list .row');
  await click('.detail-actions .ghost:last-child');
  await click('.form .primary');
  await wait('!!document.querySelector(".list .empty")');
  await js("location.hash='/archive'");
  await wait('!!document.querySelector(".list .row")');
  await click('.list .row');
  await click('.detail-actions .primary');
  await click('.form .primary');
  await wait('!!document.querySelector(".list .empty")');
  assert.equal(db.prepare('SELECT archived_on FROM important_dates').pluck().get(),null);
  await js("location.hash='/items'");
  await delay(180);
  await click('#bottom .add');
  await fill('.form input','模拟超长物品名称'.repeat(20));
  await click('.form .primary');
  await wait('document.querySelectorAll(".list .row").length===2');
  await js(`[...document.querySelectorAll(".list .row")].find(b=>b.innerText.includes("模拟超长")).click()`);
  await wait('!!document.querySelector(".detail-actions")');
  await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]});
  await size(320);
  await click('.detail-actions .danger-ghost');
  assert(await js('document.querySelector(".modal").scrollWidth<=document.querySelector(".modal").clientWidth'));
  await click('.form .danger');
  await wait('document.querySelectorAll(".list .row").length===1 && !document.querySelector(".modal")');
  await cmd('Emulation.setEmulatedMedia',{features:[]});
  console.log('通过：重要日期归档与恢复、320 暗色长名称、确认删除');
  for(const tab of ['overview','people','items','subs','dates','calendar','timeline','manage','archive']) {
    await js(`location.hash='/${tab}'`);
    await delay(180);
    assert(await js(`document.querySelector('h1').textContent===${JSON.stringify({
      overview:'时间概览',people:'生日',items:'物品',subs:'订阅',dates:'重要日期',
      calendar:'日历',timeline:'时间轴',manage:'管理',archive:'历史归档',
    }[tab])}`),tab);
    for(const width of [320,390,768,1440]) {
      await size(width);
      assert(await js('document.documentElement.scrollWidth<=innerWidth && !!document.querySelector("main")'),tab+' '+width);
    }
  }
  await size(390);
  await click('[aria-label=搜索]');
  await fill('input[type=search]','清洁镜头');
  assert(await js('document.querySelector(".modal .row").innerText.includes("旅行相机")'));
  await click('.modal-close');
  await click('[aria-label=提醒中心]');
  await click('.reminder-tabs button:last-child');
  await wait('document.body.innerText.includes("定时发送已关闭")');
  await click('.modal-close');
  await click('#bottom button:last-child');
  await click('.setting-sec:has(.backup-list) button');
  await wait('!!document.querySelector(".backup-row")');
  assert(await js('document.querySelector(".backup-row").innerText.includes("手动")'));
  await click('.modal-close');
  await cmd('Page.navigate',{url:origin+'/frame'});
  await delay(850);
  await js(`document.querySelector('iframe').contentDocument.querySelector('.row').click()`);
  for(const width of [320,390,768,1440]) {
    await size(width);
    assert(await js(`(()=>{const d=document.querySelector('iframe').contentDocument;
      const m=d.querySelector('.modal');return !!d.querySelector('.history') && m.scrollWidth<=m.clientWidth+1})()`));
  }
  console.log('通过：九个页面四档宽度、搜索历史、提醒、设置、同源 iframe 详情');
}
const timeout=setTimeout(()=>{chrome.kill();process.exitCode=1;server.closeAllConnections();server.close();},70000);
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
  clearTimeout(timeout);
  server.closeAllConnections(); server.close(); db.close();
  if (chrome.exitCode===null && !chrome.signalCode) {
    const exit=once(chrome,'exit');
    chrome.kill(); await exit;
  }
  fs.rmSync(temp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
});
