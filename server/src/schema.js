'use strict';

const baseSchema = `
  CREATE TABLE IF NOT EXISTS people (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    avatar        TEXT DEFAULT '',
    calendar      TEXT NOT NULL DEFAULT 'solar' CHECK(calendar IN ('solar','lunar')),
    birth_year    INTEGER,
    birth_month   INTEGER NOT NULL,
    birth_day     INTEGER NOT NULL,
    is_leap_month INTEGER NOT NULL DEFAULT 0,
    remind_days   INTEGER NOT NULL DEFAULT 7,
    note          TEXT DEFAULT '',
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS items (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL,
    category        TEXT NOT NULL DEFAULT '其他',
    location        TEXT DEFAULT '',
    purchase_date   TEXT NOT NULL,
    price           REAL,
    brand           TEXT DEFAULT '',
    model           TEXT DEFAULT '',
    serial          TEXT DEFAULT '',
    warranty_months INTEGER,
    receipt_path    TEXT DEFAULT '',
    note            TEXT DEFAULT '',
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS subscriptions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL,
    account         TEXT DEFAULT '',
    purchase_date   TEXT,
    duration        INTEGER,
    expiry_date     TEXT NOT NULL,
    cycle           TEXT NOT NULL DEFAULT 'year' CHECK(cycle IN ('month','quarter','year')),
    cost            REAL,
    payment_method  TEXT DEFAULT '',
    remind_days     INTEGER NOT NULL DEFAULT 7,
    note            TEXT DEFAULT '',
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- 认证：单行配置（密码哈希）+ 会话表
  CREATE TABLE IF NOT EXISTS auth (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    salt          TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token       TEXT PRIMARY KEY,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at  TEXT NOT NULL
  );
`;

const additions = `
  ALTER TABLE items ADD COLUMN ended_on TEXT;
  ALTER TABLE items ADD COLUMN end_reason TEXT CHECK(end_reason IN ('sold','retired'));
  ALTER TABLE subscriptions ADD COLUMN auto_renew INTEGER NOT NULL DEFAULT 0 CHECK(auto_renew IN (0,1));
  ALTER TABLE subscriptions ADD COLUMN archived_on TEXT;
  CREATE TABLE important_dates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, event_date TEXT NOT NULL,
    repeat_rule TEXT NOT NULL DEFAULT 'once' CHECK(repeat_rule IN ('once','yearly')),
    note TEXT, archived_on TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE item_services (
    id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES items(id),
    serviced_on TEXT NOT NULL, note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX by_item ON item_services(item_id, serviced_on);
  CREATE TABLE renewals (
    id INTEGER PRIMARY KEY AUTOINCREMENT, subscription_id INTEGER NOT NULL REFERENCES subscriptions(id),
    renewed_on TEXT NOT NULL, prior_expiry TEXT NOT NULL, new_expiry TEXT NOT NULL,
    starts_on TEXT NOT NULL, months INTEGER NOT NULL CHECK(months > 0),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX by_subscription ON renewals(subscription_id, id);
  PRAGMA user_version = 2;
`;

function check(db) {
  if (db.pragma('integrity_check', { simple: true }) !== 'ok' || db.pragma('foreign_key_check').length) {
    throw new Error('数据库完整性校验失败');
  }
}

// 只在空库或明确创建的隔离副本上运行。现有旧库启动时不做原地升级。
function initialize(db, { candidate = false } = {}) {
  db.pragma('foreign_keys = ON');
  const version = db.pragma('user_version', { simple: true });
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").pluck().all();
  if (version === 2) {
    for (const t of ['people', 'items', 'subscriptions', 'important_dates', 'item_services', 'renewals', 'auth', 'sessions']) {
      if (!names.includes(t)) throw new Error('新版数据库缺表，已停止启动');
    }
    return;
  }
  if (version !== 0) throw new Error('未知数据库版本，已停止启动');
  if (names.length) {
    if (!candidate) throw new Error('旧库受保护，请先在独立副本上迁移并验证');
    const expected = ['people', 'items', 'subscriptions', 'auth', 'sessions'];
    if (names.some(t => !expected.includes(t)) || expected.slice(0, 3).some(t => !names.includes(t))
        || names.includes('auth') !== names.includes('sessions')) throw new Error('旧库布局不匹配');
  }
  db.transaction(() => {
    db.exec(baseSchema);
    const cols = db.pragma('table_info(subscriptions)').map(c => c.name);
    if (!cols.includes('purchase_date')) db.exec('ALTER TABLE subscriptions ADD COLUMN purchase_date TEXT');
    if (!cols.includes('duration')) db.exec('ALTER TABLE subscriptions ADD COLUMN duration INTEGER');
    db.exec(additions);
    check(db);
  }).immediate();
}

module.exports = { initialize, baseSchema, check };
