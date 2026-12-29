import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';

const [version = 'dev', build] = document.querySelector('meta[name="rizi-release"]')?.content.split(':') || [];
const interval = 6 * 60 * 60 * 1000;

export function useRelease(ready, checkedAt) {
  const [result, setResult] = useState({});
  const last = useRef(0);
  const pending = useRef(null);
  const check = useCallback(async (target = null, canReload = () => false) => {
    if (!ready || pending.current || document.hidden) return;
    const controller = new AbortController();
    pending.current = controller;
    last.current = Date.now();
    const timer = setTimeout(()=>controller.abort(),8000);
    setResult(old => ({...old,busy:true}));
    try {
      const data = await api.release(controller.signal);
      if (pending.current !== controller) return;
      if (data?.state === 'unregistered') return setResult({message:'尚未登记发布标记'});
      if (data?.state === 'mismatch') return setResult({message:'首页与发布标记不一致，已暂停更新'});
      if (!build || data?.state !== 'verified' || data.app !== 'rizi' ||
          !/^[a-f0-9]{16}$/.test(data.hash) || !/^[a-f0-9-]{36}$/.test(data.build) ||
          !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(data.version)) throw new Error();
      const changed = version !== data.version || build !== data.build;
      const stamp = `${data.version} · ${data.hash.slice(0,8)}`;
      if (!changed) return setResult({message:'当前已是最新版本'});
      if (target && target.hash === data.hash && target.build === data.build &&
          target.version === data.version && !document.hidden && canReload()) {
        const href = new URL(location.href);
        href.searchParams.set('v',data.hash);
        location.replace(href.href);
        return;
      }
      const label = target ? '请再次确认更新' : version === data.version ? '同一版本有新构建' : '发现新版本';
      setResult({update:data, message:`${label}：${stamp}`});
    } catch {
      if (pending.current === controller) setResult({message:'暂时无法检查更新，请稍后重试'});
    } finally {
      clearTimeout(timer);
      if (pending.current === controller) pending.current = null;
    }
  },[ready]);

  useEffect(()=>{
    if (!ready) { last.current=0; setResult({}); }
    return ()=>{pending.current?.abort(); pending.current=null;};
  },[ready]);
  useEffect(()=>{
    if (ready && checkedAt && (!last.current || Date.now()-last.current>=interval)) check();
  },[ready,checkedAt,check]);
  return {...result,version,check};
}

export function ReleaseSection({release, protectedInput}) {
  const [confirm,setConfirm] = useState(null);
  const section = useRef(null);
  const canReload = () => {
    const node = section.current;
    if (!node?.getClientRects().length || node.dataset.blocked === 'true') return false;
    return !Array.from(document.querySelectorAll('.change-pw-form input')).some(input => input.value);
  };
  const {version,update,busy,message,check} = release;
  const confirming = update && confirm === update.hash && !protectedInput;
  return <section className="setting-sec release" ref={section} data-blocked={protectedInput}>
    <h4>应用版本 <small>{version}</small></h4>
    <p className="setting-hint" role="status">{busy?'正在核对发布标记…':message || '等待检查'}</p>
    {update && protectedInput && <p className="setting-hint">请先完成或取消当前操作，再更新应用。</p>}
    {confirming && <p className="setting-hint">确认后将重新加载当前页面。已保存的记录不受影响。</p>}
    <div className="release-actions">
      {confirming ? <>
        <button className="btn ghost" disabled={busy} onClick={()=>setConfirm(null)}>取消</button>
        <button className="btn primary" disabled={busy} onClick={()=>{setConfirm(null);check(update,canReload);}}>确认更新</button>
      </> : <>
        <button className="btn ghost" disabled={busy} onClick={()=>check()}>检查更新</button>
        {update && <button className="btn primary" disabled={busy || protectedInput} onClick={()=>setConfirm(update.hash)}>更新应用</button>}
      </>}
    </div>
  </section>;
}
