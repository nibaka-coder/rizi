'use strict';

// 仅生成站内预览和模拟结果。无网络传输、密钥或后台任务。
const { computePerson, computeItem, computeSubscription, diffDays, nextSolarBirthday } = require('./dates');

const rules = {
  person: [7, 1, 0],
  item: [30, 7, 0],
  sub: [7, 3, 1, 0],
  date: [7, 1, 0],
};

function leads(type, advance) {
  if (advance == null) return rules[type];
  // 兼容原单值设置：0 仅当天，其他值替代首次提前量，保留更近的节点。
  return [advance, ...rules[type].slice(1).filter(n => n < advance)];
}

function plan(day, data) {
  const entries = [];
  let next = null;
  function add(type, row, date) {
    if (!date) return;
    const days = diffDays(date, day);
    for (const lead of leads(type, row.remind_days)) {
      if (days === lead) entries.push({type, id:row.id, name:row.name, date, days});
      if (days > lead) {
        const when = new Date(Date.parse(date) - lead * 86400000).toISOString().slice(0,10);
        if (!next || when < next) next = when;
      }
    }
  }
  for (const row of data.people) {
    const person = computePerson(row, day);
    if (person.age == null || person.age >= 0) add('person', row, person.nextDate);
  }
  for (const row of data.items) {
    if (!row.ended_on && row.purchase_date <= day) add('item', row, computeItem(row, day).warrantyEnd);
  }
  for (const row of data.subscriptions) {
    if (!row.archived_on) add('sub', row, computeSubscription(row, day).expiry_date);
  }
  for (const row of data.important_dates) {
    if (row.archived_on) continue;
    const d = row.event_date;
    const date = row.repeat_rule === 'yearly' && d < day
      ? nextSolarBirthday(+d.slice(5,7), +d.slice(8), day) : d;
    add('date', row, date);
  }
  entries.sort((a,b) => a.days - b.days);
  const total = entries.length;
  const today = entries.filter(e => e.days === 0).length;
  // 两个模拟通道都只接收由计数生成的内容，站内明细与外发载荷分离。
  const message = total ? {
    title:`时间管理局｜今日有 ${total} 项提醒`,
    body:`今天发生 ${today} 项，即将到来 ${total-today} 项。请登录时间管理局查看详情。`,
  } : null;
  return {day, time:'08:30', next, entries, message};
}

const scenarios = {
  normal: ['accepted'],
  retry: ['failed','accepted'],
  fallback: ['failed','failed','accepted'],
  timeout: ['unknown'],
  unavailable: ['failed','failed','failed'],
};

function deliver(message, send) {
  const attempts = [];
  if (message) {
    for (const channel of ['wechat','wechat','email']) {
      const status = send(channel,message);
      attempts.push({channel,status});
      if (status !== 'failed') break;
    }
  }
  return attempts;
}

function simulator() {
  // 各故障场景互相隔离。同一日期和场景只跑一次，进程重启后清空。
  const results = new Map();
  return (preview, scenario) => {
    if (!Object.hasOwn(scenarios,scenario)) throw new Error('无效模拟场景');
    const key = `${preview.day}:${scenario}`;
    if (!preview.message) return {state:'empty', attempts:[]};
    if (results.has(key)) return {...results.get(key), state:'duplicate'};
    const sequence = [...scenarios[scenario]];
    const attempts = deliver(preview.message, () => sequence.shift());
    const result = {state:'simulated', attempts, count:preview.entries.length};
    results.set(key,result);
    return result;
  };
}

module.exports = {plan, deliver, simulator, scenarios};
