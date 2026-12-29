'use strict';

// 新版有外键及历史记录，停用旧的三表清空命令，避免不完整重置。

const dryRun = process.argv.includes('--dry-run');
if (!dryRun) throw new Error('已停用旧版清空命令。测试请指定全新的 DB_PATH 和 BACKUP_DIR。');
const db = require('../src/db');
const { TABLES: tables } = require('../src/services/restore');

try {
  const counts = tables.map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]);
  console.log('【预览】当前各表记录数：');
  for (const [t, n] of counts) console.log(`  ${t.padEnd(14)} ${n} 条`);
} finally {
  db.close();
}
