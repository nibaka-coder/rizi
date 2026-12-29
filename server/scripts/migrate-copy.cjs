'use strict';

// 从已保全、停止写入的 SQLite 快照生成新文件；不导入运行时 db.js。
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { isDeepStrictEqual } = require('node:util');
const { initialize, baseSchema, check } = require('../src/schema');
const { BACKUP_FORMAT, BACKUP_VERSION, readData, planImport } = require('../src/services/restore');

function migrateCopy(source, target) {
  if (!path.isAbsolute(source) || !path.isAbsolute(target)) throw new Error('必须指定绝对路径');
  const input = new Database(source, { readonly: true, fileMustExist: true });
  const reference = new Database(':memory:');
  let output;
  let created = false;
  let verified = false;
  try {
    check(input);
    if (input.pragma('user_version', { simple: true }) !== 0) throw new Error('仅接受原版快照');
    reference.exec(baseSchema);
    const columns = {};
    for (const table of ['people', 'items', 'subscriptions']) {
      const fields = input.pragma(`table_info(${table})`).map(c => c.name);
      const expected = reference.pragma(`table_info(${table})`).map(c => c.name);
      const optional = table === 'subscriptions' ? ['duration', 'purchase_date'] : [];
      if (fields.some(k => !expected.includes(k)) || expected.some(k => !optional.includes(k) && !fields.includes(k))) {
        throw new Error(`${table} 字段不匹配`);
      }
      columns[table] = fields;
    }
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (fs.existsSync(target + suffix)) throw new Error('目标路径存在数据库附属文件');
    }
    fs.closeSync(fs.openSync(target, 'wx', 0o600));
    created = true;
    input.prepare('VACUUM INTO ?').run(target);
    output = new Database(target, { fileMustExist: true });
    initialize(output, { candidate: true });
    for (const [table, fields] of Object.entries(columns)) {
      const sql = `SELECT ${fields.join(',')} FROM ${table} ORDER BY id`;
      if (!isDeepStrictEqual(input.prepare(sql).all(), output.prepare(sql).all())) {
        throw new Error(`${table} 迁移后不一致`);
      }
    }
    const seq = 'SELECT name, seq FROM sqlite_sequence ORDER BY name';
    if (!isDeepStrictEqual(input.prepare(seq).all(), output.prepare(seq).all())) throw new Error('自增序列不一致');
    check(output);
    const data = readData(output);
    const counts = Object.fromEntries(Object.entries(data).map(([key, rows]) => [key, rows.length]));
    const plan = planImport(output, { format: BACKUP_FORMAT, version: BACKUP_VERSION, data, counts }, 'merge');
    if (plan.summary.total !== 0) throw new Error('迁移后备份复核失败');
    verified = true;
  } finally {
    output?.close();
    reference.close();
    input.close();
    if (created && !verified) fs.rmSync(target, { force: true });
  }
}

if (require.main === module) {
  if (process.argv.length !== 4) throw new Error('需要旧快照及全新候选路径；不得对运行中的库执行');
  migrateCopy(process.argv[2], process.argv[3]);
  console.log('候选库校验通过，未切换运行库');
}
module.exports = { migrateCopy };
