import React, { useState, useRef, useCallback, useEffect } from 'react';
import { api } from './api';
import { COLLECTION } from './events';

export function useSync(ready) {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState('');
  const [checkedAt, setCheckedAt] = useState(null);
  const [covered, cover] = useState(document.hidden);
  const current = useRef(null);
  const pending = useRef(null);
  const enabled = useRef(false);

  const load = useCallback(async (force = false) => {
    if (!enabled.current || (!force && (document.hidden || pending.current))) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const next = await api.sync(current.current, controller.signal);
      if (pending.current !== controller) return;
      if (!next && !current.current) throw new Error('缺少初始数据');
      if (next) {
        if (!next.tag || !next.source || !next.config?.today || !Object.values(COLLECTION).every(k => Array.isArray(next[k]))) {
          throw new Error('数据格式异常');
        }
        current.current = next;
        setSnapshot(next);
        document.title = next.config.appName;
      }
      setCheckedAt(new Date());
      if (!document.hidden && navigator.onLine) {
        delete document.documentElement.dataset.riziPrivate;
        cover(false);
      }
      setError('');
    } catch (e) {
      if (pending.current === controller && e.status !== 401) {
        cover(true);
        setError('无法验证当前会话，请检查网络后重试');
      }
    } finally {
      clearTimeout(timeout);
      if (pending.current === controller) pending.current = null;
    }
  }, []);

  useEffect(() => {
    enabled.current = ready;
    if (!ready) {
      current.current = null;
      setSnapshot(null);
      setCheckedAt(null);
      setError('');
      return;
    }
    const check = () => load();
    const hide = () => {
      document.documentElement.dataset.riziPrivate = 'true';
      pending.current?.abort();
      pending.current = null;
      cover(true);
    };
    const offline = () => { hide(); setError('网络已断开，尚未同步'); };
    const resume = () => document.hidden ? hide() : load(true);
    load(true);
    const timer = setInterval(check, 10000);
    const events = ['online','focus'];
    for (const name of events) window.addEventListener(name, check);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', resume);
    return () => {
      delete document.documentElement.dataset.riziPrivate;
      enabled.current = false;
      pending.current?.abort();
      pending.current = null;
      clearInterval(timer);
      for (const name of events) window.removeEventListener(name, check);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', resume);
    };
  }, [ready, load]);
  return { snapshot, error, load, checkedAt, covered };
}

const fields = {
  name:'名称', note:'备注', birth_year:'出生年', birth_month:'出生月', birth_day:'出生日', calendar:'历法',
  event_date:'日期', repeat_rule:'重复方式', expiry_date:'到期日', purchase_date:'购买日', auto_renew:'自动续费标记',
  archived_on:'归档日', ended_on:'结束日', category:'分类', location:'位置', warranty_months:'保修月数',
  brand:'品牌', model:'型号', remind_days:'提前天数', duration:'时长', account:'账号归属', cycle:'周期',
};

export function checkDraft(draft, snapshot) {
  if (!draft || !snapshot || draft.tag === snapshot.tag) return null;
  if (draft.source !== snapshot.source) return { message:'服务已重启或数据已恢复，请重新打开记录核对。' };
  const old = draft.initial || draft.data;
  if (!old) return { message:'其他记录已更新，请确认没有重复新增。', unchanged:true };
  const latest = snapshot[COLLECTION[draft.type]].find(r => r.id === old.id);
  if (!latest) return { message:'这条记录已在其他设备删除，无法保存。' };
  if (JSON.stringify(old) === JSON.stringify(latest)) return { unchanged:true };
  const changes = Object.entries(fields).filter(([k]) => old[k] !== latest[k])
    .map(([k,label]) => `${label}：${old[k] ?? '空'} → ${latest[k] ?? '空'}`);
  if (latest.history?.length !== old.history?.length) changes.push(`历史记录：${latest.history.length} 条`);
  return { latest, changes, message:'这条记录已更新。请保留需要的内容，再查看最新版。' };
}

export function SyncNotice({error, load, conflict, accept, reopen, uncertain}) {
  if (error) return <div className="sync-notice" role="alert">{error} <button onClick={()=>load(true)}>重试</button></div>;
  if (uncertain) return <div className="sync-notice" role="alert">未收到保存结果。请先关闭并核对列表，避免重复操作。</div>;
  if (!conflict?.message) return null;
  return <div className="sync-notice" role="alert">{conflict.message}
    {conflict.changes?.map(line=><div key={line}>{line}</div>)}
    {conflict.unchanged && <button onClick={accept}>继续新增</button>}
    {conflict.latest && <button onClick={reopen}>查看最新版</button>}
  </div>;
}
