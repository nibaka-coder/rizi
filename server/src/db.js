'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { DB_PATH } = require('./config');
const { initialize } = require('./schema');

const file = path.resolve(__dirname, '..', DB_PATH);
fs.mkdirSync(path.dirname(file), { recursive: true });
const db = new Database(file);
try {
  initialize(db);
  db.pragma('journal_mode = WAL');
} catch (error) {
  db.close();
  throw error;
}
module.exports = db;
