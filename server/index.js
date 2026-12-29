'use strict';

const app = require('./src/app');
const { PORT, gatewayAuth } = require('./src/config');
const backup = require('./src/services/backup');
const auth = require('./src/services/auth');

const host = gatewayAuth ? '127.0.0.1' : '0.0.0.0';
app.listen(PORT, host, () => {
  if (!gatewayAuth) auth.pruneSessions();
  console.log(`时间管理局服务已启动: http://${host}:${PORT}`);
  backup.startScheduler();
  app.locals.startReminders();
});
