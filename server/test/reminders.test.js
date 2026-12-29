'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {plan, simulator, deliver} = require('../src/services/reminders');
const empty = {people:[],items:[],subscriptions:[],important_dates:[]};
const day = '2025-01-29';
const row = {id:1,name:'模拟隐私姓名',note:'私密备注'};
const data = {
  people:[{...row,calendar:'lunar',birth_month:1,birth_day:1}],
  items:[{...row,purchase_date:'2024-02-29',warranty_months:12}],
  subscriptions:[{...row,expiry_date:'2025-02-01',account:'模拟账号',remind_days:7}],
  important_dates:[{...row,event_date:'2020-01-30',repeat_rule:'yearly'}],
};
test('农历生日、周年、订阅和闰日保修共用计数摘要',()=>{
  const p = plan(day,data);
  assert.deepEqual(p.entries.map(e=>e.days),[0,1,3,30]);
  assert.equal(p.next,'2025-01-30');
  assert.equal(p.message.title,'时间管理局｜今日有 4 项提醒');
  assert.match(p.message.body,/今天发生 1 项，即将到来 3 项/);
  const attempts = deliver(p.message, (channel,message)=>{
    assert.deepEqual(Object.keys(message),['title','body']);
    assert.doesNotMatch(JSON.stringify(message),/模拟|私密|2025/);
    return channel==='wechat'?'failed':'accepted';
  });
  assert.deepEqual(attempts.map(a=>a.channel),['wechat','wechat','email']);
});
test('0 天只在当天提醒，归档、已过期及无保修不参与',()=>{
  const records = {...empty,subscriptions:[{...row,expiry_date:'2025-01-30',remind_days:0},
    {...row,expiry_date:day,archived_on:day},{...row,expiry_date:'2025-01-28'}],
    items:[{...data.items[0],ended_on:day},{...row,purchase_date:day}],
    important_dates:[{...row,event_date:day,archived_on:day}]};
  assert.equal(plan(day,records).message,null);
  assert.equal(plan('2025-01-30',records).entries.length,1);
});
test('模拟空日、去重、有限重试、未知停止及双渠道失败',()=>{
  const run = simulator();
  const p = plan(day,data);
  assert.equal(run(plan(day,empty),'normal').state,'empty');
  for(const [key,expected] of Object.entries({
    normal:['accepted'],retry:['failed','accepted'],fallback:['failed','failed','accepted'],
    timeout:['unknown'],unavailable:['failed','failed','failed'],
  })){
    assert.deepEqual(run(p,key).attempts.map(a=>a.status),expected);
    assert.equal(run(p,key).state,'duplicate');
  }
  assert.throws(()=>run(p,'constructor'));
});
