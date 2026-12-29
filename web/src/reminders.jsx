import React, { useEffect, useRef, useState } from 'react';
import { api } from './api';

const scenarios = {
  normal:'微信正常受理', retry:'微信重试成功', fallback:'微信失败，转邮件',
  timeout:'微信超时，结果未知', unavailable:'两条渠道均失败',
};
const outcomes = {accepted:'已受理', failed:'明确失败', unknown:'结果未知'};
const names = {person:'生日',item:'保修到期',sub:'订阅到期',date:'重要日期'};

export function ReminderHistory() {
  const [data,setData] = useState(null);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [confirm,setConfirm] = useState(false);
  const current = useRef(null);
  async function load(retry) {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    const timer = setTimeout(()=>controller.abort(),retry?45000:8000);
    setBusy(true); setError(''); setConfirm(false);
    try {
      const result = await api.reminderHistory(retry,controller.signal);
      if (current.current===controller) setData(result);
    } catch {
      if (current.current===controller) setError(retry?'结果未确认，请刷新记录，勿重复发送。':'暂时无法读取，请重试。');
    } finally {
      clearTimeout(timer);
      if (current.current===controller) { current.current=null; setBusy(false); }
    }
  }
  useEffect(()=>{
    load();
    return ()=>{current.current?.abort(); current.current=null;};
  },[]);
  const live = data?.mode==='live';
  return <div className="reminder-preview">
    <div className="reminder-links">
      <strong>{({off:'定时发送已关闭',mock:'定时模拟 · 不外发',live:'定时发送已开启'})[data?.mode]}</strong>
      <button className="link" disabled={busy} onClick={()=>load()}>{busy?'处理中…':'刷新记录'}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {data && (data.mode==='off'?<p>当前仅可预览。请在服务端配置提醒通道并开启调度。</p>:<>
      <section className="reminder-message">
        <strong>{data.enabled.map(c=>c==='wechat'?'微信':'邮件').join(' → 备用')} · 每天 {data.time}</strong>
        <p>北京时间，摘要只含数量。受理不代表送达。结果未知时不会补发。</p>
      </section>
      {data.running && <p>正在处理，请稍后刷新。</p>}
      {data.canRetry && !error && !busy && (confirm ? <>
        <p>将重新核对今天的记录，{live?'向已配置的渠道发送真实摘要':'模拟重试'}。当天仅可手动重试一次。</p>
        <div className="release-actions">
          <button className="btn ghost" onClick={()=>setConfirm(false)}>取消</button>
          <button className="btn primary" onClick={()=>load({mode:data.mode,day:data.rows[0].day})}>{live?'确认发送':'确认模拟'}</button>
        </div>
      </>:<button className="btn ghost" onClick={()=>setConfirm(true)}>重试今天的汇总</button>)}
      <small>最近 30 条定时及手动记录</small>
      {!data.rows.length && <p>暂无记录</p>}
      {data.rows.map(row=><section className="simulation" key={row.day+row.retry}>
        <strong>{row.day} {row.at} · {row.retry?'手动':'定时'} · {row.state==='empty'?'无提醒，已跳过':outcomes[row.state]}</strong>
        {row.count>0 && <div>摘要共 {row.count} 项</div>}
        {row.attempts.map((a,i)=><div key={i}>{a.channel==='email'?'邮件':i?'微信重试':'微信首发'} · {outcomes[a.status]}</div>)}
      </section>)}
    </>)}
  </div>;
}

function Simulation({result}) {
  const last = result.attempts.at(-1);
  return <div className="simulation" role="status">
    <strong>{result.state === 'duplicate' ? `已拦截重复模拟 · 上次 ${result.count} 项` : '本次模拟结果'}</strong>
    {result.attempts.map(({channel,status},i)=><div key={i}>
      {channel==='email'?'备用邮件':i?'微信重试':'微信首发'} · {outcomes[status]}
    </div>)}
    {last?.status==='unknown' && <p>无法确认是否已受理，停止重试和邮件补发，避免重复。</p>}
    {last?.status==='failed' && <p>两条渠道均失败，保留站内提醒。</p>}
    {last?.status==='accepted' && <p>渠道受理不代表手机已收到或已读。</p>}
  </div>;
}

export function ReminderPreview({today,tag}) {
  const [day,setDay] = useState(today);
  const [scenario,choose] = useState('normal');
  const [state,set] = useState({});
  const [request,start] = useState(null);
  const active = state.day === day && state.tag === tag;
  const preview = active && state.data;
  const busy = request?.scenario && request === state.pending;

  useEffect(()=>{
    if (!day) return;
    const controller = new AbortController();
    const simulate = request?.day === day && request?.tag === tag ? request.scenario : undefined;
    const timer = setTimeout(()=>controller.abort(),8000);
    let alive = true;
    set(old=>({day,tag, pending:request, data:simulate ? old.data : null}));
    api.reminderPreview(day,tag,simulate,controller.signal).then(data=>{
      if (alive) set({day,tag,data});
    }).catch(e=>{
      if (alive) set({day,tag,error:e.status ? e.message : '暂时无法读取提醒，请重试'});
    }).finally(()=>clearTimeout(timer));
    return ()=>{alive=false; controller.abort(); clearTimeout(timer);};
  },[day,tag,request]);

  const changeDay = d => { start(null); setDay(d); };
  return <div className="reminder-preview">
    <div className="reminder-route">
      <strong>微信优先 · 邮件备用</strong>
      <p>仅模拟，不会发送消息。按北京时间每天 08:30 汇总，无提醒时跳过。</p>
    </div>
    <label className="field"><span className="field-label">预览日期</span>
      <input type="date" min="1901-01-01" max="2099-12-31" value={day} disabled={!!busy} onChange={e=>changeDay(e.target.value)}/>
    </label>
    <div className="reminder-links">
      {day!==today && <button className="link" disabled={!!busy} onClick={()=>changeDay(today)}>回到今天</button>}
      {preview?.next && preview.next<='2099-12-31' && <button className="link" disabled={!!busy}
        onClick={()=>changeDay(preview.next)}>预览 {preview.next} 的提醒 →</button>}
    </div>
    {active && state.error ? <p role="alert">{state.error} <button className="link" onClick={()=>start({})}>重试</button></p>
      : !preview ? <p>{day?'正在核对记录…':'请选择日期'}</p>
      : !preview.message ? <p className="empty">当天没有需要发送的提醒</p> : <>
        <section className="reminder-message"><small>隐私摘要 · 微信和邮件共用</small>
          <strong>{preview.message.title}</strong><p>{preview.message.body}</p>
        </section>
        <details className="reminder-list">
          <summary>站内明细 · {preview.entries.length} 项（不外发）</summary>
          {preview.entries.map(e=><div className="detail-row" key={`${e.type}:${e.id}`}>
            <span className="dv">{e.name} · {names[e.type]}</span>
            <small>{e.days?`提前 ${e.days} 天`:'当天'}</small>
          </div>)}
        </details>
        <label className="field"><span className="field-label">模拟场景</span>
          <select value={scenario} disabled={!!busy} onChange={e=>{choose(e.target.value);set({...state,data:{...preview,result:null}});}}>
            {Object.entries(scenarios).map(([k,v])=><option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <button className="btn primary" disabled={!!busy} onClick={()=>start({day,tag,scenario})}>
          {busy?'模拟中…':'模拟发送'}
        </button>
        {preview.result && <Simulation result={preview.result}/>}
      </>}
    <details className="reminder-list">
      <summary>提醒规则与备用策略</summary>
      <p>生日提前 7、1 天，订阅提前 7、3、1 天，保修提前 30、7 天，重要日期提前 7、1 天。发生当天也提醒。</p>
      <p>生日和订阅沿用记录中的提前天数，保留更近的节点。设为 0 时仅当天提醒。已归档记录不参与。</p>
      <p>微信通过 Server酱 Turbo 推送。明确失败后模拟重试一次，再失败转邮件；超时不补发。同一日期的同一场景仅模拟一次，服务重启后清空。</p>
    </details>
  </div>;
}
