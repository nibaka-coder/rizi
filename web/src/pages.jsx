import React, { useState, useEffect } from 'react';
import { api } from './api';
import { Modal } from './components';
import { ReminderPreview, ReminderHistory } from './reminders';
import { paths } from './symbols';
import { COLLECTION, records, yearEvents, byDate, diff, pad, md, weekday } from './events';
export { COLLECTION };

export const labels = { overview:'时间概览', calendar:'日历', timeline:'时间轴', manage:'管理',
  people:'生日', items:'物品', subs:'订阅', dates:'重要日期', archive:'历史归档' };
const icons = { overview:'home', people:'birthday', items:'item', subs:'subscription', dates:'important' };
const categories = Object.values(COLLECTION);
function Glyph({name, arrow}) {
  return <svg aria-hidden="true" className={arrow ? 'arrow' : ''} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[icons[name] || name]} /></svg>;
}
const badge = (key, symbol) => <span className={`icon ${icons[key] || key}`}><Glyph name={symbol || key}/></span>;
const empty = text => <p className="empty">{text}</p>;
function Count({days}) {
  if (!days) return <span className="now">今天</span>;
  return <span className={`count ${days < 0 ? 'late' : days <= 3 ? 'soon' : ''}`}>
    <b>{Math.abs(days)}</b>天{days < 0 ? '前' : '后'}</span>;
}

function RecordRow({entry, event, today, open}) {
  const {row:r, type, date, age, end} = entry;
  const days = date && diff(date,today);
  let title = r.name, sub, right = date && <Count days={days}/>;
  if (end) {
    sub = `${labels[COLLECTION[type]]} · ${end}`;
    right = <small>{({sold:'已出售',retired:'已报废'})[r.end_reason] || '已归档'}</small>;
  } else if (type === 'person') {
    if (event) title += '的生日';
    else if (r.currentAge != null && days !== 0) title += ` · ${r.currentAge} 岁`;
    const ageText = age == null ? '未记年份' : `${days === 0 ? '今天满' : days > 0 ? '将满' : '满'} ${age} 岁`;
    sub = event ? ageText : `${r.calendar === 'lunar' ? `农历${r.is_leap_month ? '闰' : ''}` : '公历'}${r.birth_month}月${r.birth_day}日 · ${date ? ageText : '待核对日期'}`;
  } else if (type === 'item') {
    if (event) { title += ' 保修到期'; sub = '物品保修'; }
    else {
      sub = `${r.purchase_date} 购入`;
      right = r.ownedDays < 0 ? <small>尚未购入</small> : <span className="count"><b>{r.ownedDays.toLocaleString('en-US')}</b>天</span>;
    }
  } else if (type === 'sub') {
    sub = (event ? '' : `${date} `) + (r.auto_renew ? '自动续费' : '订阅到期');
    if (!event && days < 0) right = <span className="late">已过期</span>;
  } else {
    sub = r.repeat_rule === 'yearly' ? event ? '周年纪念' : `每年 ${md(r.event_date)}` : event ? '重要日期' : date;
    if (!event && days < 0) right = <span className="count">已过 <b>{-days}</b>天</span>;
  }
  return <button className="row" onClick={() => open(type,r)}>
    {badge(COLLECTION[type], type === 'item' && event ? 'shield' : null)}
    <span className="copy"><strong>{title}</strong><span className="sub">{event && `${md(date)} ${weekday(date)} · `}{sub}</span></span>
    {right}<Glyph name="next" arrow/>
  </button>;
}

function Calendar({selected, select, today, events, mini, go}) {
  const [year,month] = selected.split('-').map(Number);
  const prefix = selected.slice(0,8);
  const space = (new Date(prefix+'01').getUTCDay()+6)%7;
  const days = new Date(Date.UTC(year,month,0)).getUTCDate();
  const marks = new Set(events.map(e => e.date));
  const shift = n => select(new Date(Date.UTC(year,month-1+n,1)).toISOString().slice(0,10));
  return <section className={`panel calendar ${mini ? '' : 'big'}`}>
    <div className="title"><h2>{year}年 {month}月</h2><div className="tools">
      <button className="mini" aria-label="上个月" disabled={prefix==='1901-01-'} onClick={()=>shift(-1)}><Glyph name="prev"/></button>
      <button className="mini" aria-label="回到今天" onClick={()=>select(today)}>今</button>
      <button className="mini" aria-label="下个月" disabled={prefix==='2099-12-'} onClick={()=>shift(1)}><Glyph name="next"/></button>
    </div></div>
    <div className="grid">{[...'一二三四五六日'].map(d=><small key={d}>{d}</small>)}
      {Array.from({length:days},(_,i)=>{
        const d=prefix+pad(i+1), marked=marks.has(d);
        return <button key={d} style={i===0 ? {gridColumnStart:space+1} : undefined}
          className={`day ${d===today?'today':''} ${!mini && d===selected?'selected':''}`}
          aria-label={d+(marked?' 有事件':'')} onClick={()=>{select(d); if(mini) go('calendar');}}>
          {i+1}{marked && <i/>}</button>;
      })}
    </div>
    {mini && <button className="link" onClick={()=>go('calendar')}>查看日历<Glyph name="next"/></button>}
  </section>;
}

function useBirthdays(year, tag) {
  const [state,set] = useState({});
  const [attempt,retry] = useState(0);
  useEffect(()=>{
    let active = true;
    api.people.birthdays(year,tag).then(rows=>{if(active) set({year,tag,rows});})
      .catch(()=>{if(active) set({year,tag,error:true});});
    return ()=>{ active=false; };
  },[year,tag,attempt]);
  if (state.year!==year || state.tag!==tag) return {status:empty('正在加载日历…')};
  if (state.error) return {status:<button className="link" onClick={()=>retry(attempt+1)}>生日加载失败，点击重试</button>};
  return state;
}

export function Workspace({tab,go,config,people,items,subs,dates,onOpen,openForm,settings,tag,update}) {
  const {today,lunar,appName}=config;
  const [selected,select]=useState(today);
  const [range,setRange]=useState(30);
  const [past,setPast]=useState(false);
  const [popup,show]=useState('');
  const [query,search]=useState('');
  useEffect(()=>{show(''); window.scrollTo(0,0);},[tab]);
  const year=+today.slice(0,4);
  const viewYear=tab==='timeline' ? year : +selected.slice(0,4);
  const current=useBirthdays(viewYear,tag);
  const adjacent=useBirthdays(year+(past?-1:1),tag);
  const all=records({people,items,subs,dates});
  const active=all.filter(e=>!e.end);
  const listFor=k=>k==='archive' ? all.filter(e=>e.end) : active.filter(e=>COLLECTION[e.type]===k);
  const monthEvents=yearEvents(active,viewYear,current.rows||[]).filter(e=>e.date.startsWith(selected.slice(0,7)));
  const upcoming=n=>active.filter(e=>e.date && diff(e.date,today)>=0 && diff(e.date,today)<=n).sort(byDate);
  const overdue=active.filter(e=>e.row.expired).sort(byDate);
  const open=(type,row)=>{show('');onOpen(type,row);};
  const add=k=>{
    show('');
    const type=Object.keys(COLLECTION).find(t=>COLLECTION[t]===k);
    if(type) openForm(type); else show('新增');
  };
  const rows=(list,event=false,message='暂无记录')=>list.length ? list.map(e=>
    <RecordRow key={`${e.key}-${e.date}`} entry={e} {...{today,event,open}}/>) : empty(message);
  const calendar=mini=> <>{current.status}<Calendar {...{selected,select,today,mini,go}} events={monthEvents}/></>;
  const cards=adding=><div className="cards">{(adding?categories:[...categories,'archive']).map(k=>
    <button className="panel" key={k} onClick={()=>adding?add(k):go(k)}>{badge(k)}
      <span className="copy"><strong>{labels[k]}</strong>{!adding && <small>{listFor(k).length} 条记录</small>}</span>
    </button>)}</div>;
  const reminders=n=><>{!!overdue.length && <><div className="group">已过期订阅</div>{rows(overdue)}<div className="group">即将到来</div></>}
    {rows(upcoming(n),true,'这段时间没有提醒')}</>;
  function home(){
    return <div className="layout home"><div className="stack">
      <section className="hero"><span>{year} 年　{weekday(today)}　·　{lunar}</span><strong>{md(today)}</strong>
        <button onClick={()=>{setPast(false);go('timeline');}}>未来 30 天有 <b>{upcoming(30).length}</b> 件重要的事<Glyph name="next"/></button>
      </section>
      <div className="mobile quick">{categories.map(k=><button key={k} onClick={()=>go(k)}>{badge(k)}{labels[k]}</button>)}</div>
      <section className="panel list"><div className="title"><h2>近期提醒</h2>
        <select aria-label="提醒范围" className="picker" value={range} onChange={e=>setRange(+e.target.value)}>
          {[7,30,90].map(n=><option key={n} value={n}>未来 {n} 天</option>)}</select></div>
        {reminders(range)}</section>
    </div><div className="stack">{calendar(true)}
      <section className="panel list assets"><div className="title"><h2>物品陪伴</h2>
        <button className="link" onClick={()=>go('items')}>查看全部<Glyph name="next"/></button></div>
        {rows(listFor('items').sort((a,b)=>b.row.purchase_date.localeCompare(a.row.purchase_date)).slice(0,3))}
      </section></div></div>;
  }
  function timeline(){
    const list=[...yearEvents(active,year,current.rows||[]),...yearEvents(active,year+(past?-1:1),adjacent.rows||[])]
      .filter(e=>{const n=diff(e.date,today); return past ? n<0 && n>=-365 : n>=0 && n<=365;}).sort(byDate);
    if(past) list.reverse();
    const groups={};
    for (const entry of list) (groups[entry.date.slice(0,7)] ??= []).push(entry);
    return <section className="panel list"><div className="switcher">{[false,true].map(v=>
      <button key={String(v)} className={past===v?'on':''} onClick={()=>setPast(v)}>{v?'过去一年':'未来一年'}</button>)}</div>
      {current.status || adjacent.status || (!list.length ? empty('这一年没有记录') : Object.entries(groups).map(([m,events])=>
        <React.Fragment key={m}><div className="group">{m.slice(0,4)} 年 {+m.slice(5)} 月</div>{rows(events,true)}</React.Fragment>))}
    </section>;
  }
  function page(){
    if(tab==='overview') return home();
    if(tab==='manage') return cards(false);
    if(tab==='calendar'||tab==='timeline') return <>
      <div className="switcher">{['calendar','timeline'].map(k=><button key={k} className={tab===k?'on':''} onClick={()=>go(k)}>{labels[k]}</button>)}</div>
      {tab==='timeline'?timeline():<div className="layout">{calendar(false)}<div className="stack">
        <section className="panel list"><h2>{md(selected)} {weekday(selected)}</h2>{!current.status && rows(monthEvents.filter(e=>e.date===selected),true,'这一天没有记录')}</section>
        <section className="panel list"><h2>本月事件</h2>{!current.status && rows(monthEvents,true,'本月没有记录')}</section>
      </div></div>}</>;
    const list=listFor(tab);
    if(tab!=='items' && tab!=='archive') list.sort((a,b)=>(a.date||'~').localeCompare(b.date||'~'));
    return <section className={`panel list ${tab==='items'?'assets':''}`}><div className="title">
      <h2>{({items:'正在使用',subs:'订阅清单'})[tab]||labels[tab]} · {list.length}</h2>
      {tab!=='archive' && <button className="link" onClick={()=>add(tab)}><Glyph name="plus"/>新增{labels[tab]}</button>}
    </div>{rows(list)}</section>;
  }
  const brand=<div className="brand"><span className="mark"><Glyph name="logo"/></span>{appName}</div>;
  const mobileTab=tab==='timeline'?'calendar':categories.includes(tab)||tab==='archive'?'manage':tab;
  const portal=window.self===window.top && config.portalUrl;
  const nav=(k,mobile=false)=><button key={k} aria-label={k==='settings' && update?'设置，有可用更新':undefined}
    className={`${(mobile?mobileTab:tab)===k?'on':''} ${k==='settings' && update?'has-update':''}`}
    onClick={()=>k==='settings'?settings():go(k)}><Glyph name={k}/>{k==='settings'?'设置':mobile && k==='overview'?'首页':mobile && k==='calendar'?'时间':labels[k]}</button>;
  const matches=all.filter(({row:r,date})=>[r.name,r.note,r.category,r.brand,r.model,r.location,r.account,date,r.purchase_date,r.event_date,
    ...(r.history||[]).flatMap(h=>[h.note,h.serviced_on,h.renewed_on,h.new_expiry])].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <aside>{brand}{nav('overview')}{nav('calendar')}{nav('timeline')}<small>记录管理</small>
      {categories.map(k=>nav(k))}<footer>{nav('archive')}{nav('settings')}</footer></aside>
    <main>{portal && <div className="portal-link"><a href={portal} referrerPolicy="no-referrer"><Glyph name="prev"/>返回 LifeHub</a></div>}
      <header>{tab==='overview'?<><h1 className="desktop">时间概览</h1><div className="mobile">{brand}</div></>:<h1>{labels[tab]}</h1>}
      <div className="tools">
        <button aria-label="搜索" className="circle" onClick={()=>{search('');show('搜索');}}><Glyph name="search"/></button>
        <button aria-label="提醒中心" className={`circle ${overdue.length||upcoming(7).length?'dot':''}`} onClick={()=>show('提醒中心')}><Glyph name="bell"/></button>
        <button className="primary" onClick={()=>add(tab)}><Glyph name="plus"/>新增</button>
      </div></header><div id="content">{page()}</div></main>
    <nav id="bottom" aria-label="手机导航">{nav('overview',true)}{nav('calendar',true)}
      <button className="add" aria-label="新增" onClick={()=>add(tab)}><Glyph name="plus"/></button>
      {nav('manage',true)}{nav('settings',true)}</nav>
    {popup && <Modal title={['推送预览','发送记录'].includes(popup)?'提醒中心':popup} onClose={()=>show('')}>
      {popup==='新增'?cards(true):popup==='搜索'?<>
        <input autoFocus type="search" aria-label="搜索所有记录" placeholder="名称、备注、日期或历史记录" value={query} onChange={e=>search(e.target.value)}/>
        {query.trim() ? rows(matches,false,'没有匹配的记录') : empty('搜索范围包含历史归档')}
      </>:<>
        <div className="switcher reminder-tabs">
          <button className={popup==='提醒中心'?'on':''} onClick={()=>show('提醒中心')}>未来 7 天</button>
          <button className={popup==='推送预览'?'on':''} onClick={()=>show('推送预览')}>推送预览</button>
          <button className={popup==='发送记录'?'on':''} onClick={()=>show('发送记录')}>发送记录</button>
        </div>
        {popup==='提醒中心'?reminders(7):popup==='发送记录'?<ReminderHistory/>:<ReminderPreview today={today} tag={tag}/>}
      </>}
    </Modal>}
  </>;
}
