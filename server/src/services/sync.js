'use strict';

const { createHash, randomUUID } = require('node:crypto');
const db = require('../db');
const { readData } = require('./restore');
const { todayShanghai } = require('./dates');

// 单实例在线同步。重启、恢复和其他连接提交后，旧页面须重新核对。
let epoch = randomUUID();
let revision = 0;
let cached;
const changes = db.prepare('SELECT total_changes()').pluck();
function reset() {
  epoch = randomUUID();
  revision = 0;
  cached = null;
}

function version() {
  const external = db.pragma('data_version', { simple: true });
  if (cached && cached.external !== external) reset();
  const total = changes.get();
  if (!cached || cached.total !== total) {
    const hash = createHash('sha256').update(JSON.stringify(readData(db))).digest('hex');
    cached = { total, external, hash };
  }
  return `"${epoch}:${revision}:${cached.hash}"`;
}

// 比对基线和写入使用同一把 SQLite 写锁，提交成功后才发响应。
function write(fn, status = 200) {
  const run = db.transaction(req => {
    const expected = req.get('If-Match');
    if (!expected) throw Object.assign(new Error('缺少数据版本，请更新页面'), { status: 428 });
    if (expected !== version()) {
      throw Object.assign(new Error('数据已变化，本次操作未写入，请核对最新记录'), { status: 409, conflict: true });
    }
    return fn(req);
  });
  return (req, res) => {
    try {
      const result = run.immediate(req);
      revision++;
      res.status(status).json(result);
    } catch (e) {
      res.status(e.status || 500).json({
        error: e.status ? e.message : '操作失败，已回滚', conflict: !!e.conflict,
      });
    }
  };
}

function snapshot(read) {
  const run = db.transaction((known, day) => {
    const tag = version();
    const today = todayShanghai();
    if (tag === known && today === day) return null;
    return { tag, source: epoch, ...read(today) };
  });
  return (req, res) => {
    const data = run(req.get('X-Rizi-Version'), req.get('X-Rizi-Day'));
    if (!data) return res.status(204).end();
    res.json(data);
  };
}

// 年度生日按需加载；不得把不同版本的生日与当前姓名拼接。
function readAtVersion(req, res, read) {
  const known = req.get('X-Rizi-Version');
  const data = db.transaction(() => known && known !== version() ? null : read())();
  if (!data) return res.status(409).json({ error: '记录已变化，请同步后重新预览' });
  res.json(data);
}

module.exports = { snapshot, write, reset, readAtVersion };
