'use strict';

const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const Database = require('better-sqlite3');
const { subscriptionExpiry, addMonths } = require('./dates');

const LEGACY = ['people', 'items', 'subscriptions'];
const TABLES = [...LEGACY, 'important_dates', 'item_services', 'renewals'];
// 旧版只看 format，必须更换标识才能阻止旧程序误接收六表文件。
const BACKUP_FORMAT = 'rizi-backup-v2';
const BACKUP_VERSION = 2;
const labels = { people: '亲人', items: '物品', subscriptions: '会员',
  important_dates: '重要日期', item_services: '保养记录', renewals: '续费记录' };
const integer = (n, min = 0) => Number.isSafeInteger(n) && n >= min;
const text = v => typeof v === 'string' && v.trim().length > 0;
const numbers = new Set(['id', 'birth_year', 'birth_month', 'birth_day', 'is_leap_month',
  'remind_days', 'price', 'warranty_months', 'duration', 'cost', 'auto_renew', 'item_id', 'subscription_id', 'months']);

function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const date = new Date(`${s}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === s;
}

function validFields(t, r) {
  if (!integer(r.id, 1) || !text(r.created_at)) return false;
  for (const [k, v] of Object.entries(r)) {
    if (v != null && !(numbers.has(k) ? Number.isFinite(v) : typeof v === 'string')) return false;
  }
  if (t === 'item_services') return integer(r.item_id, 1) && validDate(r.serviced_on);
  if (t === 'renewals') return integer(r.subscription_id, 1) && integer(r.months, 1)
    && [r.prior_expiry, r.new_expiry, r.renewed_on, r.starts_on].every(validDate)
    && r.starts_on >= r.prior_expiry && addMonths(r.starts_on, r.months) === r.new_expiry;
  if (!text(r.name) || !text(r.updated_at) || (r.archived_on != null && !validDate(r.archived_on))) return false;
  if (t === 'important_dates') return validDate(r.event_date) && ['once', 'yearly'].includes(r.repeat_rule);
  if (t === 'items') return text(r.category) && validDate(r.purchase_date)
    && ((r.ended_on === null && r.end_reason === null) ||
      (validDate(r.ended_on) && r.ended_on >= r.purchase_date && ['sold', 'retired'].includes(r.end_reason)))
    && (r.warranty_months == null || integer(r.warranty_months));
  if (!integer(r.remind_days)) return false;
  if (t === 'people') {
    const max = r.calendar === 'lunar' ? 30 : new Date(Date.UTC(2000, r.birth_month, 0)).getUTCDate();
    return ['solar', 'lunar'].includes(r.calendar) && [0, 1].includes(r.is_leap_month)
      && (r.birth_year == null || (integer(r.birth_year, 1) && r.birth_year <= 9999))
      && integer(r.birth_month, 1) && r.birth_month <= 12
      && integer(r.birth_day, 1) && r.birth_day <= max;
  }
  if (![0, 1].includes(r.auto_renew) || !validDate(r.expiry_date) || !['month', 'quarter', 'year'].includes(r.cycle)) return false;
  if (r.purchase_date == null && r.duration == null) return true;
  return validDate(r.purchase_date) && integer(r.duration, 1) && subscriptionExpiry(r) === r.expiry_date;
}

function readData(conn) {
  return Object.fromEntries(TABLES.map(t => [t, conn.prepare(`SELECT * FROM ${t} ORDER BY id`).all()]));
}

// 临时库只采用本地表结构；文件内容永不参与生成 SQL。
function insertRows(conn, table, rows) {
  const cols = conn.pragma(`table_info(${table})`).map(c => c.name);
  const stmt = conn.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?')})`);
  for (const [index, row] of rows.entries()) {
    try {
      const missing = cols.some(k => !Object.hasOwn(row, k));
      if (missing || Object.keys(row).some(k => !cols.includes(k)) || !validFields(table, row)) {
        throw new Error('invalid');
      }
      stmt.run(...cols.map(c => row[c] ?? null));
    } catch {
      throw new Error(`${labels[table]}第 ${index + 1} 条：字段、日期或 ID 无效，请检查备份`);
    }
  }
}

function fromLegacy(t, row) {
  if (t === 'people') return row;
  const extra = t === 'items' ? { ended_on: null, end_reason: null } : { auto_renew: 0, archived_on: null };
  if (Object.keys(extra).some(k => Object.hasOwn(row, k))) throw new Error('旧备份含有新版字段，请检查版本');
  return t === 'items' ? { ...row, ...extra } : { purchase_date: null, duration: null, ...row, ...extra };
}

function normalize(db, payload, mode) {
  const legacy = payload?.format === 'rizi-backup' && payload.version === 1;
  if (!legacy && (payload?.format !== BACKUP_FORMAT || payload.version !== BACKUP_VERSION)) {
    throw new Error('备份格式或版本不支持');
  }
  if (legacy && mode === 'replace') throw new Error('旧版备份仅允许合并，避免覆盖归档和历史记录');
  const tables = legacy ? LEGACY : TABLES;
  if (Object.keys(payload.data || {}).length !== tables.length || Object.keys(payload.counts || {}).length !== tables.length) {
    throw new Error('备份的业务表或计数不完整');
  }
  const staging = new Database(':memory:');
  try {
    staging.pragma('foreign_keys = ON');
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?");
    for (const t of TABLES) {
      staging.exec(schema.get(t).sql);
      if (!tables.includes(t)) continue;
      const rows = payload.data[t];
      if (!Array.isArray(rows) || payload.counts?.[t] !== rows.length) {
        throw new Error(`${labels[t]}数据缺失或条数不符`);
      }
      insertRows(staging, t, legacy ? rows.map(row => fromLegacy(t, row)) : rows);
    }
    if (staging.prepare(`SELECT 1 FROM item_services s JOIN items i ON s.item_id=i.id
        WHERE s.serviced_on<i.purchase_date OR s.serviced_on>i.ended_on LIMIT 1`).get()) {
      throw new Error('保养日期不在物品持有期内');
    }
    return readData(staging);
  } finally { staging.close(); }
}

function planImport(db, payload, mode) {
  if (!['merge', 'replace'].includes(mode)) throw new Error('导入方式无效');
  const incoming = normalize(db, payload, mode);
  const before = db.transaction(() => readData(db))();
  const writes = {}, impact = {}, skipped = {}, inserted = {};
  let total = 0;
  for (const t of TABLES) {
    const existing = new Map(before[t].map(r => [r.id, r]));
    let added = 0, changed = 0;
    writes[t] = incoming[t].filter(row => {
      const old = existing.get(row.id);
      existing.delete(row.id);
      if (!old) added++;
      else if (!isDeepStrictEqual(old, row)) {
        if (mode === 'merge') throw new Error(`${labels[t]} ID ${row.id} 内容冲突，已停止合并`);
        changed++;
      }
      return !old || mode === 'replace';
    });
    impact[t] = { added, changed, removed: mode === 'replace' ? existing.size : 0 };
    inserted[t] = writes[t].length;
    skipped[t] = incoming[t].length - inserted[t];
    total += inserted[t];
  }
  const revision = createHash('sha256').update(JSON.stringify([mode, before, incoming])).digest('hex');
  return { before, writes, summary: { revision, mode, impact, inserted, skipped, total } };
}

function applyImport(db, plan) {
  db.transaction(() => {
    if (!isDeepStrictEqual(readData(db), plan.before)) throw new Error('当前数据已变化，请重新预览');
    if (plan.summary.mode === 'replace') {
      for (const t of [...TABLES].reverse()) db.exec(`DELETE FROM ${t}`);
    }
    for (const t of TABLES) {
      insertRows(db, t, plan.writes[t]);
    }
    const result = readData(db);
    for (const t of TABLES) {
      const expected = plan.summary.mode === 'replace' ? plan.writes[t]
        : [...plan.before[t], ...plan.writes[t]].sort((a, b) => a.id - b.id);
      if (!isDeepStrictEqual(result[t], expected)) throw new Error('写入后核验失败，已回滚');
    }
  }).immediate();
}

module.exports = { BACKUP_FORMAT, BACKUP_VERSION, TABLES, readData, planImport, applyImport, validDate };
