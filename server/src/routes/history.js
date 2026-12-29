'use strict';

const express = require('express');
const db = require('../db');
const { CYCLE_MONTHS } = require('../config');
const { addMonths, todayShanghai, subscriptionExpiry, diffDays, nextSolarBirthday } = require('../services/dates');
const { validDate } = require('../services/restore');
const sync = require('../services/sync');

const router = express.Router();
function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

// 对同一条记录的检查、更新、历史追加共享一个写事务。
function write(fn, status = 200) {
  return sync.write(req => fn(req.params.id, req.body, todayShanghai()), status);
}

function find(table, id) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
  if (!row) fail('记录不存在', 404);
  return row;
}

function importantDates(today) {
  return db.prepare('SELECT * FROM important_dates').all().map(row => {
    const d = row.event_date;
    const nextDate = row.repeat_rule === 'yearly' && d < today
      ? nextSolarBirthday(Number(d.slice(5, 7)), Number(d.slice(8)), today) : d;
    return { ...row, nextDate, days: diffDays(nextDate, today), elapsed: diffDays(today, d) };
  }).sort((a, b) => Number(a.days < 0) - Number(b.days < 0) || a.days - b.days);
}

router.get('/dates/view', (req, res) => res.json(importantDates(todayShanghai())));
function saveDate(id, body) {
  const old = id ? find('important_dates', id) : {};
  if (old.archived_on) fail('请先恢复已归档日期', 409);
  const { name, event_date, repeat_rule = 'once', note = '' } = { ...old, ...body };
  if (typeof name !== 'string' || !name.trim() || !validDate(event_date)
      || !['once', 'yearly'].includes(repeat_rule) || (note != null && typeof note !== 'string')) {
    fail('请检查名称、日期和重复方式');
  }
  const values = [name.trim(), event_date, repeat_rule, note];
  if (id) {
    db.prepare(`UPDATE important_dates SET name=?,event_date=?,repeat_rule=?,note=?,updated_at=datetime('now')
      WHERE id=?`).run(...values, id);
  } else {
    id = db.prepare('INSERT INTO important_dates(name,event_date,repeat_rule,note) VALUES(?,?,?,?)')
      .run(...values).lastInsertRowid;
  }
  return find('important_dates', id);
}
router.post('/dates', write(saveDate, 201));
router.put('/dates/:id', write(saveDate));

function checkItemDate(item, date, today) {
  if (!validDate(date) || date < item.purchase_date || date > today) fail('日期需在购买日和今天之间');
}

router.post('/items/:id/services', write((id, { serviced_on, note = '' }, today) => {
  const item = find('items', id);
  if (item.ended_on) fail('已归档物品不能新增保养', 409);
  checkItemDate(item, serviced_on, today);
  if (typeof note !== 'string') fail('请检查保养备注');
  const result = db.prepare('INSERT INTO item_services(item_id,serviced_on,note) VALUES(?,?,?)')
    .run(id, serviced_on, note.trim());
  return find('item_services', result.lastInsertRowid);
}, 201));

for (const [route, table] of Object.entries({ items: 'items', subscriptions: 'subscriptions', dates: 'important_dates' })) {
  router.post(`/${route}/:id/archive`, write((id, body, today) => {
    const row = find(table, id);
    const restore = body.restore === true;
    if (restore !== Boolean(row.ended_on || row.archived_on)) fail('归档状态已变化，请刷新', 409);
    if (table === 'items') {
      const { ended_on = today, end_reason } = body;
      if (!restore) {
        checkItemDate(row, ended_on, today);
        if (!['sold', 'retired'].includes(end_reason)) fail('请选择出售或报废');
        if (db.prepare('SELECT 1 FROM item_services WHERE item_id=? AND serviced_on>?').get(id, ended_on)) {
          fail('结束日不能早于最后一次保养');
        }
      }
      db.prepare("UPDATE items SET ended_on=?,end_reason=?,updated_at=datetime('now') WHERE id=?")
        .run(restore ? null : ended_on, restore ? null : end_reason, id);
    } else {
      db.prepare(`UPDATE ${table} SET archived_on=?,updated_at=datetime('now') WHERE id=?`)
        .run(restore ? null : today, id);
    }
    return find(table, id);
  }));
}

router.post('/subscriptions/:id/renew', write((id, body, today) => {
  const row = find('subscriptions', id);
  if (row.archived_on) fail('已归档会员不能续费', 409);
  const prior = subscriptionExpiry(row);
  if (body.expected_expiry !== prior || prior !== row.expiry_date) fail('到期日已变化或不一致，请刷新核对', 409);
  const months = (row.duration ?? 1) * CYCLE_MONTHS[row.cycle];
  if (!Number.isSafeInteger(months) || months < 1) fail('订阅周期无效');
  let start = body.from_today && prior < today ? today : prior;
  let next = addMonths(start, months);
  // 沿用原续费推进规则，同时保留真正的上一周期起点，避免月末反推。
  for (let i = 0; next < today && i < 240; i++) {
    start = next;
    next = addMonths(start, months);
  }
  if (!validDate(next) || next < today) fail('无法计算有效到期日，请改从今天起算');
  if (body.expected_next !== next) fail('续费周期已变化，请刷新核对', 409);
  db.prepare("UPDATE subscriptions SET purchase_date=?,expiry_date=?,updated_at=datetime('now') WHERE id=?")
    .run(row.purchase_date ? start : null, next, id);
  db.prepare(`INSERT INTO renewals(subscription_id,renewed_on,prior_expiry,new_expiry,starts_on,months)
    VALUES(?,?,?,?,?,?)`).run(id, today, prior, next, start, months);
  return find('subscriptions', id);
}));

// 防止旧客户端物理删除关联历史，或者编辑后使历史早于购买日。
for (const [table, history, key] of [['items', 'item_services', 'item_id'], ['subscriptions', 'renewals', 'subscription_id']]) {
  router.all(`/${table}/:id`, (req, res, next) => {
    if (!['PUT', 'DELETE'].includes(req.method)) return next();
    const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(req.params.id);
    if (!row) return res.status(404).json({ error: '记录不存在' });
    if (row.ended_on || row.archived_on) return res.status(409).json({ error: '已归档，请先恢复' });
    if (req.method === 'DELETE' && db.prepare(`SELECT 1 FROM ${history} WHERE ${key}=?`).get(row.id)) {
      return res.status(409).json({ error: '有关联历史，请使用归档' });
    }
    if (table === 'items' && req.body?.purchase_date !== undefined &&
        (!validDate(req.body.purchase_date) || db.prepare('SELECT 1 FROM item_services WHERE item_id=? AND serviced_on<?')
          .get(row.id, req.body.purchase_date))) {
      return res.status(400).json({ error: '购买日无效或晚于保养日' });
    }
    next();
  });
}

function withHistory(table, history, key, order) {
  const grouped = new Map();
  for (const row of db.prepare(`SELECT * FROM ${history} ORDER BY ${order} DESC,id DESC`).all()) {
    if (!grouped.has(row[key])) grouped.set(row[key], []);
    grouped.get(row[key]).push(row);
  }
  return db.prepare(`SELECT * FROM ${table}`).all().map(row => ({ ...row, history: grouped.get(row.id) || [] }));
}
module.exports = { router, importantDates, withHistory };
