// 仅演练虚构数据。无路径参数、不启动调度器、不接触应用现有目录。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const Database = require('better-sqlite3');

assert.equal(process.argv.length, 2, '本脚本不接受任何参数');
const root = fs.mkdtempSync(path.join(__dirname, 'verify-'));
const file = path.join(root, 'mock.db');
const backups = path.join(root, 'snapshots');
Object.assign(process.env, {
  RIZI_AUTH_MODE: 'local',
  RIZI_REMINDER_MODE: 'off',
  DB_PATH: file, BACKUP_DIR: backups, BACKUP_KEEP: '2', BACKUP_ON_START: 'false',
  COOKIE_SECURE: 'false', SESSION_DAYS: '1', SETUP_KEY: '', UPCOMING_DAYS: '30',
  APP_NAME: '模拟验证',
});
const { TABLES: tables } = require('../src/services/restore');
const { baseSchema, initialize } = require('../src/schema');
const { migrateCopy } = require('./migrate-copy.cjs');
const read = conn => Object.fromEntries(tables.map(t =>
  [t, conn.prepare(`SELECT * FROM ${t} ORDER BY id`).all()]));
function check(conn) {
  assert.equal(conn.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(conn.pragma('foreign_key_check'), []);
}

function legacy() {
  const old = new Database(path.join(root, 'legacy.db'));
  try {
    old.exec(`
      CREATE TABLE subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, account TEXT DEFAULT '',
        expiry_date TEXT NOT NULL, cycle TEXT NOT NULL DEFAULT 'year' CHECK(cycle IN ('month','quarter','year')),
        cost REAL, payment_method TEXT DEFAULT '', remind_days INTEGER NOT NULL DEFAULT 7,
        note TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO subscriptions(id,name,expiry_date,cycle,created_at,updated_at)
      VALUES(41,'模拟旧订阅','2027-03-31','month','2025-01-01','2025-03-02');
    `);
    old.exec(baseSchema);
    assert.throws(() => initialize(old), /旧库受保护/);
    assert.throws(() => old.transaction(() => {
      initialize(old, { candidate: true });
      throw new Error('模拟中断');
    })(), /模拟中断/);
    assert.equal(old.pragma('user_version', { simple: true }), 0);
    assert(!old.pragma('table_info(subscriptions)').some(c => c.name === 'purchase_date'));
    return old.prepare('SELECT * FROM subscriptions').get();
  } finally { old.close(); }
}

async function verifyApi(app, db) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const origin = `http://127.0.0.1:${server.address().port}/api/`;
    let session = '';
    async function call(route, method, body, status = 200, headers) {
      if (!headers && method !== 'GET' && /^(people|items|subscriptions|dates)\b/.test(route)) {
        headers = { 'If-Match': (await call('sync', 'GET')).tag };
      }
      const res = await fetch(origin + route, {
        method, redirect: 'error', headers: { 'Content-Type': 'application/json', Cookie: session, ...headers },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, status, `${method} ${route}`);
      if (route === 'auth/setup') session = res.headers.get('set-cookie').split(';')[0];
      return status === 204 ? null : res.json();
    }
    await call('overview', 'GET', undefined, 401);
    await call('sync', 'GET', undefined, 401);
    await call('auth/setup', 'POST', { password: randomUUID() });
    const inputs = {
      people: { name: '模拟生日', birth_month: 2, birth_day: 29 },
      items: { name: '模拟物品', purchase_date: '2026-01-31', warranty_months: 1 },
      subscriptions: { name: '模拟订阅', purchase_date: '2096-01-31', cycle: 'month', duration: 1 },
    };
    const before = read(db);
    const base = await call('sync','GET');
    const checkVersion = { 'X-Rizi-Version': base.tag, 'X-Rizi-Day': base.config.today };
    await call('sync','GET',undefined,204,checkVersion);
    await call('items','POST',inputs.items,428,{});
    const match = { 'If-Match': base.tag };
    const item = await call('items','POST',inputs.items,201,match);
    await call('birthdays/2027','GET',undefined,409,checkVersion);
    assert((await call('items','POST',inputs.items,409,match)).conflict);
    const latest = await call('sync','GET',undefined,200,checkVersion);
    assert.notEqual(latest.tag,base.tag);
    assert(latest.items.some(i=>i.id===item.id));
    const pathItem = `items/${item.id}`;
    const current = { 'If-Match': latest.tag };
    await call(pathItem,'PUT',{note:'设备甲'},200,current);
    assert((await call(pathItem,'PUT',{note:'设备乙'},409,current)).conflict);
    await call(pathItem,'DELETE',undefined,409,current);
    await call(`${pathItem}/services`,'POST',{serviced_on:base.config.today},409,current);
    assert.equal((await call(pathItem,'GET')).note,'设备甲');
    await call(pathItem,'DELETE',undefined,204);
    assert.notEqual((await call('sync','GET')).tag,base.tag);
    assert.deepEqual(read(db),before);
    console.log('通过：未登录、缺版本、无变化、重复新增、过期编辑/删除/保养和内容回退保护');
    for (const [table, input] of Object.entries(inputs)) {
      const row = await call(table, 'POST', input, 201);
      const route = `${table}/${row.id}`;
      assert.deepEqual(await call(route, 'GET'), row);
      const changed = await call(route, 'PUT', { note: '模拟修改' });
      assert.equal(changed.note, '模拟修改');
      if (table === 'subscriptions') {
        assert.equal(changed.expiry_date, '2096-02-29');
      }
      await call(route, 'DELETE', undefined, 204);
      await call(route, 'GET', undefined, 404);
    }
    assert.deepEqual(read(db), before);
    await verifyHistory(call, db);
    const old = await call('subscriptions/41', 'PUT', { note: '仅改备注' });
    assert.equal(old.expiry_date, '2027-03-31');
    assert.equal(old.purchase_date, null);
    assert.equal(old.duration, null);
    await call('subscriptions/41', 'PUT', { purchase_date: '2027-02-28', duration: 1, cycle: 'month' }, 409);
    await call('subscriptions/41', 'PUT', { expiry_date: '2027-02-29' }, 400);
    assert.equal((await call('subscriptions/41', 'GET')).expiry_date, '2027-03-31');
    const payload = await call('backup/export', 'GET');
    const request = { payload, mode: 'replace' };
    const preview = await call('backup/import/preview', 'POST', request);
    await call('backup/import', 'POST', request, 400);
    const edited = await call('subscriptions/41', 'PUT', { expiry_date: '2027-04-30' });
    assert.equal(edited.expiry_date, '2027-04-30');
    await call('backup/import', 'POST', { ...request, revision: preview.revision }, 400);
    assert.equal((await call('subscriptions/41', 'GET')).expiry_date, '2027-04-30');
    const fresh = await call('backup/import/preview', 'POST', request);
    const beforeRestore = await call('sync','GET');
    assert.equal(fresh.impact.subscriptions.changed, 1);
    const result = await call('backup/import', 'POST', { ...request, revision: fresh.revision });
    assert.match(result.snapshot, /-restore-/);
    assert.notEqual((await call('sync','GET')).source,beforeRestore.source);
    const saved = new Database(path.join(backups, result.snapshot), { readonly: true, fileMustExist: true });
    try { assert.equal(read(saved).subscriptions[0].expiry_date, '2027-04-30'); }
    finally { saved.close(); }
    assert.deepEqual(read(db), payload.data);
    console.log('通过：旧订阅直编与旧客户端拦截、预览变更阻断、恢复前快照核验');
    console.log('通过：未登录拒绝、三类 API 增查改删、闰年月末续费');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

async function verifyHistory(call, db) {
  const today = require('../src/services/dates').todayShanghai();
  const date = await call('dates', 'POST', { name: '模拟纪念日', event_date: today, repeat_rule: 'yearly' }, 201);
  await call('dates', 'POST', { name: '错误', event_date: '2027-02-29' }, 400);
  await call(`dates/${date.id}`, 'PUT', { note: '修改' });
  assert.equal((await call('overview', 'GET')).groups.dates[0].days, 0);
  await call(`dates/${date.id}/archive`, 'POST', {});
  assert.equal((await call('overview', 'GET')).groups.dates.length, 0);
  await call(`dates/${date.id}/archive`, 'POST', { restore: true });
  const item = await call('items', 'POST', { name: '模拟设备', purchase_date: '2020-01-01' }, 201);
  const path = `items/${item.id}`;
  await call(`${path}/services`, 'POST', { serviced_on: '2019-01-01' }, 400);
  await call(`${path}/services`, 'POST', { serviced_on: '2020-01-02', note: '保养' }, 201);
  await call(`${path}/archive`, 'POST', { ended_on: '2020-01-01', end_reason: 'sold' }, 400);
  await call(`${path}/archive`, 'POST', { ended_on: '2020-01-03', end_reason: 'sold' });
  const ended = (await call('items/view', 'GET')).find(i => i.id === item.id);
  assert.equal(ended.ownedDays, 2);
  assert.equal(ended.history.length, 1);
  await call(`${path}/services`, 'POST', { serviced_on: today }, 409);
  await call(`${path}/archive`, 'POST', { restore: true });
  await call(path, 'DELETE', undefined, 409);
  await call(`${path}/archive`, 'POST', { ended_on: '2020-01-03', end_reason: 'retired' });
  const sub = await call('subscriptions', 'POST', { name: '模拟月订阅', purchase_date: '2096-01-31', cycle: 'month', duration: 1, auto_renew: 1 }, 201);
  const route = `subscriptions/${sub.id}`;
  const preview = async (day, version, status=200) => {
    const headers = {'X-Rizi-Version':version || (await call('sync','GET')).tag};
    const data = await call(`reminders/preview?day=${day}`, 'GET', undefined, status, headers);
    return data?.entries?.some(e=>e.type==='sub' && e.id===sub.id);
  };
  const initial = (await call('sync','GET')).tag;
  assert.equal(await preview('2096-02-29',initial),true);
  const body = { expected_expiry: '2096-02-29', expected_next: '2096-03-29' };
  db.exec("CREATE TEMP TRIGGER stop_renew BEFORE INSERT ON renewals BEGIN SELECT RAISE(ABORT,'模拟中断'); END");
  await call(`${route}/renew`, 'POST', body, 500);
  db.exec('DROP TRIGGER stop_renew');
  assert.deepEqual(await call(route, 'GET'), sub);
  const renewed = await call(`${route}/renew`, 'POST', body);
  assert.equal(renewed.purchase_date, '2096-02-29');
  assert.equal(renewed.expiry_date, '2096-03-29');
  await preview('2096-02-29',initial,409);
  assert.equal(await preview('2096-02-29'),false);
  assert.equal(await preview('2096-03-29'),true);
  await call(`${route}/renew`, 'POST', body, 409);
  assert.equal((await call('subscriptions/view', 'GET')).find(s => s.id === sub.id).history.length, 1);
  await call(route, 'DELETE', undefined, 409);
  await call(`${route}/archive`, 'POST', {});
  assert.equal(await preview('2096-03-29'),false);
  console.log('通过：提醒预览拒绝旧版本，续费与归档移除原提醒');
  console.log('通过：重要日期、保养持有期、归档恢复、续费失败回滚、重复续费及历史删除保护');
}

function rehearseSchema(before) {
  const target = path.join(root, 'candidate.db');
  fs.copyFileSync(path.join(root, 'restored.db'), target, fs.constants.COPYFILE_EXCL);
  const conn = new Database(target, { fileMustExist: true });
  try {
    initialize(conn);
    initialize(conn);
    assert.equal(conn.pragma('user_version', { simple: true }), 2);
    assert.deepEqual(read(conn), before);
    assert.throws(() => conn.prepare("INSERT INTO item_services(item_id,serviced_on) VALUES(999,'2026-12-29')").run(), /FOREIGN KEY/);
    check(conn);
    console.log('通过：候选增量结构中断回滚、重复执行、旧字段与外键核验');
  } finally { conn.close(); }
}

function verifyRecovery(db, backup, dates) {
  const exported = JSON.parse(JSON.stringify(backup.exportData()));
  const before = read(db);
  assert.deepEqual(exported.data, before);
  assert.equal(exported.version, 2);
  assert.deepEqual(exported.counts, { people: 2, items: 2, subscriptions: 3, important_dates: 1, item_services: 1, renewals: 1 });
  const derive = data => [
    data.people.map(p => dates.computePerson(p, '2026-12-29')),
    data.items.map(i => dates.computeItem(i, '2026-12-29')),
    data.subscriptions.map(s => dates.computeSubscription(s, '2026-12-29')),
  ];
  const computed = derive(before);
  assert.equal(computed[0][0].age, null);
  assert.equal(computed[1][0].warrantyEnd, '2028-02-29');
  assert.equal(computed[2][0].expiry_date, '2027-03-31');
  assert.equal(computed[2][1].expiry_date, '2027-02-28');
  for (const date of ['2000-01-01', '2000-01-02']) {
    db.exec(`VACUUM INTO '${path.join(backups, `rizi-${date}.db`).replaceAll("'", "''")}'`);
  }
  const first = backup.backupNow();
  const second = backup.backupNow();
  assert.notEqual(first.file, second.file);
  const snap = backup.backupNow('daily');
  assert.deepEqual(backup.backupNow('daily'), snap);
  const files = backup.listBackups().map(x => x.file);
  assert(files.includes(first.file) && files.includes(second.file) && files.some(f => f.includes('-restore-')));
  assert.deepEqual(files.filter(f => /^rizi-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort(), ['rizi-2000-01-02.db', snap.file]);
  const restored = path.join(root, 'restored.db');
  fs.copyFileSync(path.join(backups, snap.file), restored, fs.constants.COPYFILE_EXCL);
  const copy = new Database(restored, { readonly: true, fileMustExist: true });
  try {
    check(copy);
    assert.deepEqual(read(copy), before);
    assert.deepEqual(derive(read(copy)), computed);
  } finally { copy.close(); }
  console.log('通过：快照复制到新文件、完整性、轮换、业务字段与派生日期');
  rehearseSchema(before);
  console.log('通过：同日手动快照互不覆盖、自动快照幂等与独立轮换');
  assert.equal(db.name, file);
  const restore = (payload, mode) => backup.importData(payload, mode, backup.previewImport(payload, mode).revision);
  assert.equal(restore(exported, 'replace').total, 10);
  assert.deepEqual(read(db), before);
  assert.deepEqual(derive(read(db)), computed);
  assert.equal(restore(exported, 'merge').total, 0);
  assert.deepEqual(read(db), before);
  check(db);
  console.log('通过：JSON v2 六表十条往返、重复合并、ID/时间戳/全字段和派生日期一致');
  const probes = [
    ['缺少物品表', p => { delete p.data.items; }],
    ['非法生日历法', p => { p.data.people[0].calendar = 'invalid'; }],
    ['版本未知', p => { p.version = 999; }],
    ['计数不符', p => { p.counts.items = 99; }],
    ['重复订阅 ID', p => { p.data.subscriptions[1].id = 41; }],
    ['无效公历日期', p => { p.data.items[0].purchase_date = '2027-02-29'; }],
    ['非法提前天数', p => { p.data.people[0].remind_days = -1; }],
    ['额外字段', p => { p.data.items[0].unknown = true; }],
    ['丢失可空字段', p => { delete p.data.items[0].price; }],
    ['无关联物品', p => { p.data.item_services[0].item_id = 999; }],
    ['无关联订阅', p => { p.data.renewals[0].subscription_id = 999; }],
    ['续费结束日期错误', p => { p.data.renewals[0].new_expiry = '2099-01-01'; }],
    ['无效重复规则', p => { p.data.important_dates[0].repeat_rule = 'bad'; }],
  ];
  for (const [label, mutate] of probes) {
    const p = structuredClone(exported);
    mutate(p);
    assert.throws(() => backup.previewImport(p, 'replace'), label);
    assert.deepEqual(read(db), before);
  }
  const conflict = structuredClone(exported);
  conflict.data.items[0].name = '不同内容';
  assert.throws(() => backup.previewImport(conflict, 'merge'), /冲突/);
  const old = structuredClone(exported);
  old.version = 1;
  old.format = 'rizi-backup';
  for (const t of ['important_dates', 'item_services', 'renewals']) {
    delete old.data[t];
    delete old.counts[t];
  }
  old.data.items = old.data.items.slice(0, 1);
  old.counts.items = 1;
  delete old.data.items[0].ended_on;
  delete old.data.items[0].end_reason;
  old.data.subscriptions = old.data.subscriptions.slice(0, 2);
  old.counts.subscriptions = 2;
  for (const row of old.data.subscriptions) {
    delete row.auto_renew;
    delete row.archived_on;
  }
  delete old.data.subscriptions[0].purchase_date;
  delete old.data.subscriptions[0].duration;
  assert.equal(restore(old, 'merge').total, 0);
  assert.throws(() => backup.previewImport(old, 'replace'), /仅允许合并/);
  old.data.items[0].id = 101;
  assert.equal(restore(old, 'merge').total, 1);
  assert.equal(read(db).item_services.length, 1);
  restore(exported, 'replace');
  assert.deepEqual(read(db), before);
  db.exec(`CREATE TEMP TRIGGER stop_insert BEFORE INSERT ON items BEGIN SELECT RAISE(ABORT,'模拟中断'); END`);
  assert.throws(() => restore(conflict, 'replace'), /物品/);
  db.exec('DROP TRIGGER stop_insert');
  assert.deepEqual(read(db), before);
  fs.renameSync(backups, path.join(root, 'offline'));
  assert.throws(() => restore(conflict, 'replace'), /快照/);
  assert.deepEqual(read(db), before);
  console.log(`通过：${probes.length} 类异常拒绝、同 ID 冲突、旧格式兼容、写入中断回滚和快照失败阻断`);
}

async function main() {
  const old = legacy();
  const source = path.join(root, 'legacy.db');
  const original = fs.readFileSync(source);
  migrateCopy(source, file);
  assert.throws(() => migrateCopy(source, file), /EEXIST/);
  assert.deepEqual(fs.readFileSync(source), original);
  const broken = path.join(root, 'invalid-source.db');
  fs.copyFileSync(source, broken);
  const invalid = new Database(broken);
  invalid.exec("UPDATE subscriptions SET expiry_date='2027-02-29'");
  invalid.close();
  const rejected = path.join(root, 'rejected.db');
  assert.throws(() => migrateCopy(broken, rejected), /会员/);
  assert(!fs.existsSync(rejected));
  console.log('通过：旧库逐字节不变、目标冲突拒绝、无效候选不发布');
  const config = require('../src/config');
  assert.equal(config.DB_PATH, file);
  assert.equal(config.BACKUP_DIR, backups);
  const db = require('../src/db');
  try {
    assert.equal(db.name, file);
    assert.deepEqual(read(db).subscriptions, [{ ...old, purchase_date: null, duration: null, auto_renew: 0, archived_on: null }]);
    const backup = require('../src/services/backup');
    assert.equal(backup.backupDir, backups);
    const dates = require('../src/services/dates');
    db.exec(`
      INSERT INTO people(id,name,calendar,birth_month,birth_day,is_leap_month,remind_days)
      VALUES (7,'模拟农历','lunar',8,15,1,0);
      INSERT INTO people(id,name,birth_year,birth_month,birth_day,remind_days)
      VALUES (14,'模拟公历',2000,2,29,20);
      INSERT INTO items(id,name,purchase_date,warranty_months,price)
      VALUES (22,'模拟设备','2027-01-31',13,0);
      INSERT INTO subscriptions(id,name,purchase_date,duration,cycle,expiry_date,cost)
      VALUES (54,'模拟月卡','2027-01-31',1,'month','2027-02-28',0);
    `);
    assert.equal(dates.todayShanghai(new Date('2026-12-31T15:59:59Z')), '2026-12-31');
    assert.equal(dates.todayShanghai(new Date('2026-12-31T16:00:00Z')), '2027-01-01');
    assert.equal(dates.nextLunarBirthday(1, 1, '2026-12-29'), '2027-02-06');
    assert.equal(dates.nextSolarBirthday(2, 29, '2026-12-29'), '2027-02-28');
    console.log('通过：旧库补列、上海跨年、农历正月初一、闰日生日');
    const people = [0, 20].map(remind_days => ({ days: 10, remind_days }));
    console.log(`相同生日距今 10 天，提前 0/20 天：首页纳入 ${dates.buildOverview(people, [], [], '2026-12-29').groups.birthdays.length}/2`);
    await verifyApi(require('../src/app'), db);
    verifyRecovery(db, backup, dates);
  } finally { db.close(); }
}
main().catch(err => { console.error(err); process.exitCode = 1; })
  .finally(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
