'use strict';

const express = require('express');
const path = require('node:path');
const reminders = require('./services/reminders');
const db = require('./db');
const config = require('./config');
const { makeCrud } = require('./routes/crud');
const backup = require('./services/backup');
const { validDate } = require('./services/restore');
const history = require('./routes/history');
const sync = require('./services/sync');
const auth = require('./services/auth');
const {
  todayShanghai,
  computePerson,
  lunarLabel,
  birthdaysInYear,
  computeItem,
  computeSubscription,
  buildOverview,
  addMonths,
} = require('./services/dates');

// 会员写入前：有购买日+时长时自动算出到期日并落库，前端不必自己算
function fillSubscriptionExpiry(body) {
  if (body.purchase_date && body.duration != null) {
    const unitMonths = config.CYCLE_MONTHS[body.cycle] || config.CYCLE_MONTHS.year;
    body.expiry_date = addMonths(body.purchase_date, Number(body.duration) * unitMonths);
  }
  return body;
}

module.exports = function createApp(webDist) {
const app = express();
const site = require('./portal').portal(process.env,webDist);
app.use(site.headers);
app.use('/api', (req,res,next) => {
  res.set('Cache-Control','no-store');
  if (config.gatewayAuth) return config.gatewayAuth(req,res,next);
  next();
});
const parseJson = express.json();
// 大备份只在认证通过后解析，其余接口仍用默认大小上限。
app.use((req, res, next) => req.path.startsWith('/api/backup/import') ? next() : parseJson(req, res, next));

// ---------- 认证（这些接口本身不需要登录） ----------

// 查询认证状态：前端据此决定显示"设置密码 / 登录 / 正常应用"
app.get('/api/auth/status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    mode: 'local',
    hasPassword: auth.hasPassword(),
    loggedIn: auth.isValidSession(auth.readToken(req)),
    needsSetupKey: !!config.SETUP_KEY,
  });
});

// 首次设置密码（仅当尚未设置过时可用）
app.post('/api/auth/setup', (req, res) => {
  const lockMs = auth.lockRemainingMs(req);
  if (lockMs) return res.status(429).json({ error: `尝试次数过多，请 ${Math.ceil(lockMs / 60000)} 分钟后再试` });
  if (auth.hasPassword()) return res.status(409).json({ error: '密码已设置' });
  const password = String(req.body?.password || '');
  if (password.length < 6) return res.status(400).json({ error: '密码至少 6 位' });
  if (config.SETUP_KEY && String(req.body?.setupKey || '') !== config.SETUP_KEY) {
    auth.recordFailure(req);
    return res.status(403).json({ error: '初始化密钥错误或尝试次数过多' });
  }
  auth.clearFailures(req);
  auth.setPassword(password);
  auth.deleteAllSessions();
  const token = auth.createSession();
  res.cookie(auth.COOKIE_NAME, token, auth.cookieOptions());
  res.json({ ok: true });
});

// 登录
app.post('/api/auth/login', (req, res) => {
  const lockMs = auth.lockRemainingMs(req);
  if (lockMs) return res.status(429).json({ error: `尝试次数过多，请 ${Math.ceil(lockMs / 60000)} 分钟后再试` });
  if (!auth.hasPassword()) return res.status(409).json({ error: '尚未设置密码' });
  const password = String(req.body?.password || '');
  if (!auth.verifyPassword(password)) {
    auth.recordFailure(req);
    return res.status(401).json({ error: '密码错误或尝试次数过多' });
  }
  auth.clearFailures(req);
  const token = auth.createSession();
  res.cookie(auth.COOKIE_NAME, token, auth.cookieOptions());
  res.json({ ok: true });
});

// 退出登录
app.post('/api/auth/logout', (req, res) => {
  auth.deleteSession(auth.readToken(req));
  res.clearCookie(auth.COOKIE_NAME, { path: '/' });
  res.json({ ok: true });
});

// 修改密码（需已登录）
app.post('/api/auth/change-password', auth.requireAuth, (req, res) => {
  const oldPassword = String(req.body?.oldPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  if (!auth.verifyPassword(oldPassword)) return res.status(401).json({ error: '原密码错误' });
  if (newPassword.length < 6) return res.status(400).json({ error: '新密码至少 6 位' });
  auth.setPassword(newPassword);
  auth.deleteAllSessions();
  const token = auth.createSession();
  res.cookie(auth.COOKIE_NAME, token, auth.cookieOptions());
  res.json({ ok: true });
});

// ---------- 以下所有 /api 接口都需要登录 ----------
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (config.gatewayAuth) return next();
  return auth.requireAuth(req, res, next);
});

// 基础信息（应用名等可配置常量）——前端从这里读取，集中管理
function clientConfig(today) {
  return {
    portalUrl: site.url,
    appName: config.APP_NAME,
    itemCategories: config.ITEM_CATEGORIES,
    cycleMonths: config.CYCLE_MONTHS,
    windowDays: config.UPCOMING_DAYS,
    today, lunar: lunarLabel(today),
  };
}
app.get('/api/config', (req, res) => res.json(clientConfig(todayShanghai())));
app.get('/api/release', site.release);

const simulate = reminders.simulator();
function dailyPlan(day) {
  return reminders.plan(day, {
    people:db.prepare('SELECT * FROM people').all(),
    items:db.prepare('SELECT * FROM items WHERE ended_on IS NULL').all(),
    subscriptions:db.prepare('SELECT * FROM subscriptions WHERE archived_on IS NULL').all(),
    important_dates:db.prepare('SELECT * FROM important_dates WHERE archived_on IS NULL').all(),
  });
}
const schedule = require('./services/scheduler').scheduler(process.env,db.transaction(dailyPlan),undefined,webDist);
app.locals.startReminders = schedule.start;
app.get('/api/reminders/history',(req,res)=>{
  try { res.json(schedule.history()); }
  catch { res.status(503).json({error:'提醒记录暂不可读'}); }
});
app.post('/api/reminders/retry',async (req,res)=>{
  try {
    const state = schedule.history();
    if (!state.canRetry || !validDate(req.body?.day) || req.get('X-Rizi-Retry')!==state.mode ||
        !await schedule.run(req.body.day)) return res.status(409).json({error:'状态已变化，请刷新发送记录'});
    res.json(schedule.history());
  } catch { res.status(503).json({error:'无法确认结果，请刷新记录，勿重复发送'}); }
});
app.route('/api/reminders/preview').get(preview).post(preview);
function preview(req,res) {
  const day = req.query.day;
  const run = req.method === 'POST';
  const scenario = req.body?.scenario;
  if (!validDate(day) || day < '1901-01-01' || day > '2099-12-31') {
    return res.status(400).json({error:'请选取 1901 至 2099 年之间的有效日期'});
  }
  if (run && (typeof scenario !== 'string' || !Object.hasOwn(reminders.scenarios,scenario))) {
    return res.status(400).json({error:'请选择模拟场景'});
  }
  if (!req.get('X-Rizi-Version')) return res.status(428).json({error:'需要最新数据版本'});
  sync.readAtVersion(req,res,()=>{
    const data = dailyPlan(day);
    return run ? {...data, result:simulate(data,scenario)} : data;
  });
}

app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, history.router);

app.get('/api/overview', (req, res) => {
  const today = todayShanghai();
  const people = db.prepare('SELECT * FROM people').all().map((r) => computePerson(r, today));
  const items = db.prepare('SELECT * FROM items WHERE ended_on IS NULL').all().map((r) => computeItem(r, today));
  const subs = db.prepare('SELECT * FROM subscriptions WHERE archived_on IS NULL').all().map((r) => computeSubscription(r, today));
  const result = buildOverview(people, items, subs, today);
  result.groups.dates = history.importantDates(today).filter(r => !r.archived_on && r.days >= 0 && r.days <= result.windowDays);
  res.json(result);
});

// 分类页也返回带计算字段的数据，前端不用重复算日期
app.get('/api/birthdays/:year', (req, res) => {
  const year = Number(req.params.year);
  if (!Number.isInteger(year) || year < 1901 || year > 2099) return res.status(400).json({ error: '年份超出范围' });
  sync.readAtVersion(req, res, () => db.prepare('SELECT * FROM people').all().flatMap(p => birthdaysInYear(p, year)));
});

function peopleView(today) {
  const rows = db.prepare('SELECT * FROM people').all();
  return rows.map((r) => computePerson(r, today)).sort((a, b) => (a.days ?? 1e9) - (b.days ?? 1e9));
}
function itemsView(today) {
  const rows = history.withHistory('items', 'item_services', 'item_id', 'serviced_on');
  return rows.map((r) => computeItem(r, today));
}
function subsView(today) {
  const rows = history.withHistory('subscriptions', 'renewals', 'subscription_id', 'renewed_on');
  return rows.map((r) => computeSubscription(r, today)).sort((a, b) => a.days - b.days);
}
app.get('/api/people/view', (req,res) => res.json(peopleView(todayShanghai())));
app.get('/api/items/view', (req,res) => res.json(itemsView(todayShanghai())));
app.get('/api/subscriptions/view', (req,res) => res.json(subsView(todayShanghai())));
app.get('/api/sync', sync.snapshot(today => ({
  config: clientConfig(today), people: peopleView(today), items: itemsView(today),
  subs: subsView(today), dates: history.importantDates(today),
})));

// ---------- 数据备份 ----------
app.use('/api/backup', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
// 导出为 JSON 文件（浏览器直接下载）
app.get('/api/backup/export', (req, res) => {
  const data = backup.exportData();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="rizi-backup-v2-${data.exportedAt.slice(0, 10)}.json"`);
  res.send(JSON.stringify(data, null, 2));
});

app.use('/api/backup/import', express.json({ limit: '10mb' }), (err, req, res, next) => {
  if (err.status === 413) return res.status(413).json({ error: '备份请求超过 10 MiB 限制' });
  res.status(400).json({ error: '备份请求格式无效' });
});
app.post(['/api/backup/import/preview', '/api/backup/import'], (req, res) => {
  try {
    const { payload, mode, revision } = req.body;
    const result = req.path.endsWith('/preview')
      ? backup.previewImport(payload, mode) : backup.importData(payload, mode, revision);
    if (result.snapshot) sync.reset();
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// 立即生成一份 SQLite 快照
app.post('/api/backup/now', (req, res) => {
  try {
    res.json(backup.backupNow());
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// 列出已有快照 + 备份目录配置（供前端展示）
app.get('/api/backup/status', (req, res) => {
  res.json({
    dir: config.BACKUP_DIR,
    keep: config.BACKUP_KEEP,
    hour: config.BACKUP_HOUR,
    backups: backup.listBackups(),
  });
});

// 拒绝缓存旧页面反推的购买日，避免只编辑备注也改变历史到期日。
app.put('/api/subscriptions/:id', (req, res, next) => {
  const row = db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: '记录不存在' });
  const body = req.body;
  if (!row.purchase_date || row.duration == null) {
    if ((body.purchase_date !== undefined && body.purchase_date !== row.purchase_date) ||
        (body.duration !== undefined && body.duration !== row.duration)) {
      return res.status(409).json({ error: '旧会员请直接编辑到期日，请刷新页面后重试' });
    }
    if (body.expiry_date !== undefined && !validDate(body.expiry_date)) {
      return res.status(400).json({ error: '到期日期无效' });
    }
  } else if (['purchase_date', 'duration', 'cycle'].every(k => body[k] === undefined || body[k] === row[k])) {
    for (const key of ['purchase_date', 'duration', 'cycle', 'expiry_date']) delete body[key];
  }
  next();
});

// 三张表的通用 CRUD（放在所有专用路由之后，避免 /view 被 /:id 抢先匹配）
app.use('/api/people', makeCrud(db, 'people', [
  'name', 'avatar', 'calendar', 'birth_year', 'birth_month', 'birth_day',
  'is_leap_month', 'remind_days', 'note',
]));
app.use('/api/items', makeCrud(db, 'items', [
  'name', 'category', 'location', 'purchase_date', 'price', 'brand', 'model',
  'serial', 'warranty_months', 'receipt_path', 'note',
]));
app.use('/api/subscriptions', makeCrud(db, 'subscriptions', [
  'name', 'account', 'purchase_date', 'duration', 'expiry_date', 'cycle', 'cost', 'payment_method',
  'remind_days', 'note', 'auto_renew',
], fillSubscriptionExpiry));

// 生产环境托管前端构建产物
const fs = require('fs');
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ error: '接口不存在' });
    if (req.path.startsWith('/assets/') || path.extname(req.path) || !req.accepts('html')) {
      return res.status(404).set('Cache-Control','no-store').end();
    }
    res.set('Cache-Control','no-store');
    res.sendFile(path.join(webDist, 'index.html'));
  });
}

return app;
};
