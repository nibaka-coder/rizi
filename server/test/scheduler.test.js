'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Duplex } = require('node:stream');
const { scheduler } = require('../src/services/scheduler');
const { channels, wechat, smtpSession } = require('../src/services/channels');
const day = '2026-12-29';
const message = {title:'模拟计数',body:'今天 1 项'};
const plan = ()=>({message,entries:[{name:'模拟私密姓名'}]});
function setup(t,scenario='normal') {
  const dir = fs.mkdtempSync(path.join(__dirname,'schedule-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  return {RIZI_REMINDER_MODE:'mock',RIZI_REMINDER_DIR:dir,RIZI_WECHAT_ENABLED:'true',
    RIZI_EMAIL_ENABLED:'true',RIZI_REMINDER_SCENARIO:scenario};
}
const due = ()=>new Date(day+'T00:30:00Z');
test('拒绝公开目录，运行中目录丢失时暂停发送',async t=>{
  const env = setup(t);
  assert.throws(()=>scheduler(env,plan,due,env.RIZI_REMINDER_DIR),/公开目录/);
  const job = scheduler(env,plan,due);
  fs.renameSync(path.join(env.RIZI_REMINDER_DIR,'mock'),path.join(env.RIZI_REMINDER_DIR,'moved'));
  await assert.rejects(job.run());
});
test('默认关闭，真实发送需要独立授权，单通道配置有效',()=>{
  assert.equal(scheduler({},plan).history().mode,'off');
  assert.throws(()=>channels({RIZI_EMAIL_ENABLED:'true'},'live'));
  assert.deepEqual(channels({RIZI_EMAIL_ENABLED:'true'},'mock').route,['email']);
  assert.deepEqual(channels({RIZI_WECHAT_ENABLED:'true'},'mock').route,['wechat','wechat']);
});
test('上海 08:30 调度、并发互斥、重启去重、跨天补当日、记录无正文',async t=>{
  const env = setup(t,'fallback');
  const create = ()=>scheduler(env,plan,due);
  assert.equal(await scheduler(env,plan,()=>new Date(+due()-1)).run(),false);
  assert.deepEqual(await Promise.all([create().run(),create().run()]),[true,false]);
  assert.equal(await create().run(),false);
  const history = create().history();
  assert.doesNotMatch(JSON.stringify(history),/模拟|今天/);
  assert.deepEqual(history.rows[0].attempts.map(a=>a.channel),['wechat','wechat','email']);
  assert.equal(history.rows[0].state,'accepted');
  assert.equal(await create().run(day),false);
  const later = scheduler(env,()=>({entries:[]}),()=>new Date('2027-01-02T15:59:59Z'));
  assert.equal(await later.run(),true);
  assert.deepEqual(later.history().rows.map(r=>r.state),['empty','accepted']);
});
test('仅明确失败允许当天手动一次，手动重读后可跳过',async t=>{
  const env = setup(t,'unavailable');
  const job = scheduler(env,plan,due);
  await job.run();
  assert.equal(job.history().canRetry,true);
  assert.equal(await job.run('2026-12-28'),false);
  const manual = scheduler(env,()=>({entries:[]}),due);
  assert.equal(await manual.run(day),true);
  assert.equal(manual.history().rows[0].state,'empty');
  assert.equal(await job.run(day),false);
});
test('超时、进程中断不补发，空文件按未知处理',async t=>{
  const env = setup(t,'timeout');
  const job = scheduler(env,plan,due);
  await job.run();
  assert.equal(job.history().rows[0].attempts.length,1);
  assert.equal(await job.run(day),false);
  fs.truncateSync(path.join(env.RIZI_REMINDER_DIR,'mock',day+'-0.json'));
  assert.equal(await job.run(),false);
  assert.equal(job.history().rows[0].state,'unknown');
  assert.equal(await job.run(day),false);
});
test('微信只走服务号，受理、拒绝和未知分开处理',async()=>{
  for (const [status,data,expected] of [[200,{code:0,data:{errno:0}},'accepted'],[403,{code:1},'failed'],[503,{},'unknown']]) {
    assert.equal(await wechat('mock',message,async (_,options)=>{
      assert.equal(options.body.get('channel'),'9');
      assert.equal(options.redirect,'error');
      return Response.json(data,{status});
    }),expected);
  }
});
test('邮件协议模拟：多行应答、中文摘要、终态接受与拒绝',async()=>{
  for (const code of [250,550]) {
    const replies = ['250-example\r\n250 AUTH PLAIN','235 ok','250 ok','250 ok','354 ready',`${code} done`];
    const writes = [];
    const socket = new Duplex({read(){},write(data,encoding,callback){
      writes.push(data.toString());this.push(replies.shift()+'\r\n');callback();
    }});
    socket.push('220 hello\r\n');
    const result = await smtpSession(socket,{from:'a@example.invalid',to:'b@example.invalid',password:'mock'},message);
    assert.equal(result,code===250?'accepted':'failed');
    assert.ok(writes.at(-1).includes(Buffer.from(message.body).toString('base64')));
    socket.destroy();
  }
});
