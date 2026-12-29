'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const Database = require('better-sqlite3');
const db = require('../db');
const config = require('../config');
const { todayShanghai } = require('./dates');
const { BACKUP_FORMAT, BACKUP_VERSION, TABLES, readData, planImport, applyImport } = require('./restore');

const backupDir = path.resolve(__dirname, '../..', config.BACKUP_DIR);
fs.mkdirSync(backupDir, { recursive: true });

function exportData() {
  const data = db.transaction(() => readData(db))();
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    appName: config.APP_NAME,
    exportedAt: new Date().toISOString(),
    counts: Object.fromEntries(TABLES.map(t => [t, data[t].length])),
    data,
  };
}

function previewImport(payload, mode) {
  return planImport(db, payload, mode).summary;
}

function importData(payload, mode, revision) {
  const plan = planImport(db, payload, mode);
  if (plan.summary.revision !== revision) throw new Error('数据或备份已变化，请重新预览并确认');
  if (mode === 'merge' && !plan.summary.total) return plan.summary;
  // VACUUM 不能在事务中执行。先核验恢复点与预览一致，再在写锁中复核。
  const snapshot = backupNow('restore', plan.before);
  applyImport(db, plan);
  return { ...plan.summary, snapshot: snapshot.file };
}

const dailyName = /^rizi-\d{4}-\d{2}-\d{2}\.db$/;
const savedName = /^rizi-\d{4}-\d{2}-\d{2}-(manual|restore)-[\da-f-]{36}\.db$/;

function info(file) {
  const st = fs.statSync(path.join(backupDir, file));
  return { file, date: file.slice(5, 15), size: st.size, mtime: st.mtime.toISOString() };
}

function backupNow(kind = 'manual', expected) {
  if (!['daily', 'manual', 'restore'].includes(kind)) throw new Error('快照类型无效');
  const base = `rizi-${todayShanghai()}`;
  const file = kind === 'daily' ? `${base}.db` : `${base}-${kind}-${randomUUID()}.db`;
  const target = path.join(backupDir, file);
  if (kind === 'daily' && fs.existsSync(target)) return info(file);
  const temp = path.join(backupDir, `.${randomUUID()}.partial`);
  try {
    db.prepare('VACUUM INTO ?').run(temp);
    const snapshot = new Database(temp, { readonly: true, fileMustExist: true });
    try {
      if (snapshot.pragma('integrity_check', { simple: true }) !== 'ok'
          || snapshot.pragma('foreign_key_check').length) throw new Error('快照完整性检查失败');
      if (expected && !isDeepStrictEqual(readData(snapshot), expected)) throw new Error('快照内容已变化');
    } finally { snapshot.close(); }
    // 同目录原子发布，禁止覆盖并发生成的同名文件。
    fs.linkSync(temp, target);
  } catch {
    throw new Error('无法创建并验证快照，请检查存储空间和目录权限后重试');
  } finally {
    fs.rmSync(temp, { force: true });
  }
  if (kind === 'daily') prune();
  return info(file);
}

function listBackups() {
  if (!fs.existsSync(backupDir)) return [];
  return fs.readdirSync(backupDir)
    .filter(f => dailyName.test(f) || savedName.test(f))
    .map(info).sort((a, b) => b.mtime.localeCompare(a.mtime));
}

function prune() {
  if (!Number.isSafeInteger(config.BACKUP_KEEP) || config.BACKUP_KEEP < 1) return;
  const files = fs.readdirSync(backupDir).filter(f => dailyName.test(f)).sort().reverse();
  for (const f of files.slice(config.BACKUP_KEEP)) {
    try { fs.unlinkSync(path.join(backupDir, f)); } catch (_) {}
  }
}

let scheduler = null;
function startScheduler() {
  if (scheduler) return;
  const check = () => {
    try {
      const hour = Number(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Shanghai', hour: '2-digit', hour12: false,
      }).format(new Date()));
      if (hour >= config.BACKUP_HOUR) backupNow('daily');
    } catch (e) {
      console.error('[backup] 自动备份失败:', e.message);
    }
  };
  if (config.BACKUP_ON_START) check();
  scheduler = setInterval(check, 60 * 60 * 1000);
  scheduler.unref();
}

module.exports = {
  exportData, previewImport, importData, backupNow, listBackups, startScheduler,
  BACKUP_FORMAT, BACKUP_VERSION, backupDir,
};
