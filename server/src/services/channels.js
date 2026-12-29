'use strict';
const tls = require('node:tls');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { scenarios } = require('./reminders');

async function wechat(key, message, request = fetch) {
  const response = await request(`https://sctapi.ftqq.com/${key}.send`, {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
    body:new URLSearchParams({channel:'9', title:message.title, desp:message.body}),
  });
  const data = await response.json();
  if (response.ok && data.code === 0 && data.data?.errno === 0) return 'accepted';
  // 只把明确拒绝请求的响应当作失败。服务器异常、无法解析和重复提示均不补发。
  if ([400,401,403,429].includes(response.status) && Number.isInteger(data.code) && data.code !== 0) return 'failed';
  return 'unknown';
}

const base64 = text => Buffer.from(text).toString('base64');

// 仅支持隐式 TLS 465、AUTH PLAIN 和单收件人。连接异常由调度器按未知结果处理。
async function smtpSession(socket, config, message) {
  const reader = createInterface({input:socket, crlfDelay:Infinity});
  const lines = reader[Symbol.asyncIterator]();
  async function reply(command, expected) {
    if (command) socket.write(command + '\r\n');
    const text = [];
    for (let i=0;i<100;i++) {
      const {value} = await lines.next();
      if (!value || !/^\d{3}[ -]/.test(value)) throw Error();
      const code = Number(value.slice(0,3));
      if (code !== expected) throw Object.assign(Error(),{rejected:code>=400 && code<600});
      text.push(value.slice(4));
      if (value[3] === ' ') return text;
    }
    throw Error();
  }
  try {
    await reply(null,220);
    const capabilities = await reply('EHLO localhost',250);
    if (!capabilities.some(c=>/^AUTH\s+.*\bPLAIN\b/i.test(c))) return 'failed';
    await reply('AUTH PLAIN '+base64(`\0${config.from}\0${config.password}`),235);
    await reply(`MAIL FROM:<${config.from}>`,250);
    await reply(`RCPT TO:<${config.to}>`,250);
    await reply('DATA',354);
    await reply([
      `From: ${config.from}`, `To: ${config.to}`, `Date: ${new Date().toUTCString()}`,
      `Subject: =?UTF-8?B?${base64(message.title)}?=`, 'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
      base64(message.body).match(/.{1,76}/g).join('\r\n'), '.',
    ].join('\r\n'),250);
    return 'accepted';
  } catch (error) {
    return error.rejected ? 'failed' : 'unknown';
  } finally { reader.close(); }
}

async function email(config, message) {
  const socket = tls.connect({host:config.host, servername:config.host, port:465, rejectUnauthorized:true});
  const timer = setTimeout(()=>socket.destroy(new Error('SMTP timeout')),15000);
  try {
    await once(socket,'secureConnect');
    return await smtpSession(socket,config,message);
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

function channels(env, mode) {
  const enabled = ['wechat','email'].filter(c=>env[`RIZI_${c.toUpperCase()}_ENABLED`]==='true');
  if (!enabled.length) throw Error('未指定提醒通道');
  const route = enabled.includes('wechat') ? ['wechat',...enabled] : enabled;
  if (mode === 'mock') {
    const scenario = env.RIZI_REMINDER_SCENARIO || 'normal';
    if (!Object.hasOwn(scenarios,scenario)) throw Error('无效模拟场景');
    return {enabled,route,send:async (channel,message,index)=>scenarios[scenario][index] || 'failed'};
  }
  if (mode !== 'live' || env.RIZI_ALLOW_SEND !== 'true') throw Error('未允许真实发送');
  const key = env.RIZI_SENDKEY;
  if (enabled.includes('wechat') && !/^SCT[a-zA-Z0-9_-]{8,200}$/.test(key || '')) throw Error('微信配置无效');
  const config = {host:env.RIZI_SMTP_HOST, from:env.RIZI_SMTP_FROM, to:env.RIZI_SMTP_TO, password:env.RIZI_SMTP_PASSWORD};
  const address = /^[\w.+-]+@[\w.-]+\.[a-z]+$/i;
  if (enabled.includes('email') && (!/^[a-z0-9.-]+\.[a-z]+$/i.test(config.host || '') ||
      !address.test(config.from) || !address.test(config.to) || !config.password)) throw Error('邮件配置无效');
  return {enabled,route,send:(channel,message)=>channel==='wechat'?wechat(key,message):email(config,message)};
}
module.exports = { channels, wechat, smtpSession };
