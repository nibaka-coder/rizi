'use strict';

const path = require('node:path');
module.exports = require('./application')(path.resolve(__dirname, '../../web/dist'));
