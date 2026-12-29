'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const { todayShanghai } = require('./dates');
const { channels } = require('./channels');

const clock = new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'});
const time = '08:30';

function scheduler(env, plan, now = ()=>new Date(), webDist) {
  const mode = env.RIZI_REMINDER_MODE || 'off';
  if (mode === 'off') return {start(){}, history:()=>({mode,time,rows:[],enabled:[]})};
  const {enabled,route,send} = channels(env,mode);
  const root = env.RIZI_REMINDER_DIR;
  if (!path.isAbsolute(root || '')) throw Error('提醒记录需要独立绝对路径');
  const target = path.join(root,mode);
  // 真实调度要求运维事先挂载好持久目录，目录遗失时禁止从空记录开始。
  if (mode==='mock') fs.mkdirSync(target,{recursive:true,mode:0o700});
  const dir = fs.realpathSync(target);
  if (webDist) {
    const publicRoot = fs.existsSync(webDist) ? fs.realpathSync(webDist) : path.resolve(webDist);
    const relative = path.relative(publicRoot,dir);
    if (!path.isAbsolute(relative) && relative!=='..' && !relative.startsWith('..'+path.sep)) {
      throw Error('发送记录禁止保存在公开目录');
    }
  }
  const original = fs.statSync(dir);
  function checkDir() {
    const current = fs.statSync(dir);
    if (!current.isDirectory() || current.ino!==original.ino || current.dev!==original.dev) throw Error('提醒目录异常');
  }
  checkDir();
  let running = false;
  const file = (day,retry)=>path.join(dir,`${day}-${retry?1:0}.json`);
  function read(name) {
    let raw;
    try { raw = fs.readFileSync(name,'utf8'); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    // 空文件表示发送前已占位，进程中断时禁止自动重发。
    try {
      const row = JSON.parse(raw);
      if (['accepted','failed','unknown','empty'].includes(row.state) && Array.isArray(row.attempts)) return row;
    } catch {}
    return {state:'unknown',attempts:[]};
  }
  function history() {
    checkDir();
    const today = todayShanghai(now());
    const rows = fs.readdirSync(dir).filter(n=>/^\d{4}-\d\d-\d\d-[01]\.json$/.test(n))
      .sort().reverse().slice(0,30).map(n=>({
        ...read(path.join(dir,n)),day:n.slice(0,10),retry:n.endsWith('-1.json'),
      }));
    const last = rows[0];
    return {mode,time,enabled,rows,running,canRetry:!running && last?.day===today && !last.retry && last.state==='failed'};
  }
  async function run(retryDay) {
    const date = now(), day = todayShanghai(date);
    const retry = !!retryDay;
    if (running || clock.format(date)<time || (retry && retryDay!==day)) return false;
    checkDir();
    const first = read(file(day,false));
    if ((retry ? first?.state!=='failed' : !!first) || read(file(day,true))) return false;
    const preview = plan(day);
    const row = {at:clock.format(date),count:preview.entries.length,attempts:[],state:'empty'};
    const name = file(day,retry);
    // 先独占创建并落盘，再触发外部请求。两个进程竞争时只有一个可以发送。
    let fd;
    try { fd = fs.openSync(name,'wx',0o600); }
    catch (e) { if (e.code==='EEXIST') return false; throw e; }
    running = true;
    try {
      fs.fsyncSync(fd);
      if (process.platform !== 'win32') {
        const parent = fs.openSync(dir,'r');
        try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
      }
      if (preview.message) {
        for (const channel of route) {
          let state;
          try { state = await send(channel,preview.message,row.attempts.length); }
          catch { state = 'unknown'; }
          row.state = ['accepted','failed'].includes(state) ? state : 'unknown';
          row.attempts.push({channel,status:row.state});
          if (row.state!=='failed' || row.attempts.length===route.length) break;
          if (mode==='live' && route[row.attempts.length]==='wechat') await delay(5000);
          if (todayShanghai(now())!==day) break;
          checkDir();
          // 重试前重读，避免续费或归档后继续使用旧摘要。
          const fresh = plan(day);
          if (JSON.stringify(fresh.entries)!==JSON.stringify(preview.entries)) break;
        }
      }
      fs.writeFileSync(fd,JSON.stringify(row));
      fs.fsyncSync(fd);
      return true;
    } finally { running=false; fs.closeSync(fd); }
  }
  function start() {
    const tick = ()=>run().catch(()=>console.error('提醒调度异常，请核对记录目录和服务状态'));
    tick();
    setInterval(tick,60000).unref();
  }
  return {run,start,history};
}
module.exports = {scheduler};
