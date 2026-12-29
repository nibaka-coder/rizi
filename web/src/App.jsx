import React, { useState, useEffect, useCallback } from 'react';
import { api, setUnauthorizedHandler } from './api';
import { Workspace, labels } from './pages';
import { PersonForm, ItemForm, SubForm, DateForm } from './forms';
import { DetailDrawer } from './detail';
import { SettingsModal } from './settings';
import { AuthGate } from './auth';
import { useSync, checkDraft, SyncNotice } from './sync';
import { ModalNotice } from './components';
import { useRelease } from './release';

// 从 URL hash 读取当前页（如 #/people），便于直达与刷新保持
function tabFromHash() {
  const key = window.location.hash.replace(/^#\/?/, '');
  return Object.hasOwn(labels, key) ? key : 'overview';
}

export default function App() {
  const [authState, setAuthState] = useState('checking'); // checking | gate | ready
  const [gateMode, setGateMode] = useState('login');       // login | setup
  const [needsSetupKey, setNeedsSetupKey] = useState(false);
  const [gateway, setGateway] = useState(false);
  const [reason, setReason] = useState('');
  const channel = React.useRef(null);
  const authAttempt = React.useRef(0);
  const { snapshot, error, load, checkedAt, covered } = useSync(authState === 'ready');
  const { config, people, items, subs, dates, tag, source } = snapshot || {};
  const release = useRelease(authState === 'ready', checkedAt);
  const [tab, setTab] = useState(tabFromHash);
  const [detail, setDetail] = useState(null); // {type, data}
  const [form, setForm] = useState(null); // {type, initial}
  const [toast, setToast] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const writing = React.useRef(false);

  const toastTimer = React.useRef(null);
  const notify = (msg) => {
    clearTimeout(toastTimer.current);
    setToast(msg);
    toastTimer.current = setTimeout(() => setToast(''), 2500);
  };
  useEffect(()=>()=>clearTimeout(toastTimer.current),[]);
  useEffect(()=>{ setToast(''); },[tab]);

  // 检查认证状态：没设密码→设置页；没登录→登录页；否则进入应用
  const checkAuth = useCallback(async () => {
    const attempt = ++authAttempt.current;
    setAuthState('checking');
    try {
      const s = await api.auth.status();
      if (attempt !== authAttempt.current) return;
      if (s?.mode === 'gateway' && s.loggedIn === true) {
        setGateway(true);
        setAuthState('ready');
        return;
      }
      if (s?.mode !== 'local' || typeof s.hasPassword !== 'boolean' || typeof s.loggedIn !== 'boolean') {
        throw new Error('无法确认登录方式');
      }
      setGateway(false);
      if (!s.hasPassword) {
        setGateMode('setup');
        setNeedsSetupKey(!!s.needsSetupKey);
        setAuthState('gate');
      } else if (!s.loggedIn) {
        setGateMode('login');
        setAuthState('gate');
      } else {
        setAuthState('ready');
      }
    } catch (e) {
      if (attempt !== authAttempt.current) return;
      setReason(e.status === 403 ? '当前身份没有访问权限' : e.status === 401 ? '请先完成统一登录' : '暂时无法验证身份');
      setAuthState('locked');
    }
  }, []);

  useEffect(() => { checkAuth(); }, [checkAuth]);

  const endSession = useCallback(message => {
    authAttempt.current++;
    setSettingsOpen(false);
    setDetail(null);
    setForm(null);
    setToast('');
    setUncertain(false);
    setReason(message);
    setAuthState('locked');
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(status => endSession(status === 403 ? '当前身份没有访问权限' : '登录已失效，请重新登录'));
    const bus = typeof BroadcastChannel === 'function' ? new BroadcastChannel('rizi-session') : null;
    channel.current = bus;
    if (bus) bus.onmessage = e => { if (e.data === 'logout') endSession('已在其他页面退出登录'); };
    return () => { setUnauthorizedHandler(null); bus?.close(); channel.current = null; };
  }, [endSession]);

  const logout = async () => {
    endSession('正在退出登录…');
    channel.current?.postMessage('logout');
    try {
      const result = await api.auth.logout();
      if (result?.ok !== true || (gateway && result.mode !== 'gateway')) throw new Error();
      setReason('已退出登录');
      channel.current?.postMessage('logout');
    } catch {
      setReason('此页面已锁定，未能确认服务端退出。请重新检查登录状态。');
    }
  };

  const onAuthSuccess = () => {
    setAuthState('ready');
  };

  // 切换页面时同步 URL hash
  const go = (key) => {
    setTab(key);
    window.location.hash = `/${key}`;
  };

  // 支持浏览器前进/后退
  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const draft = form || detail;
  const conflict = checkDraft(draft, snapshot);
  const closeAll = () => {
    if (writing.current) return;
    setForm(null); setDetail(null); setUncertain(false);
  };
  const openForm = (type, initial = null) => {
    if (writing.current || uncertain) return;
    setToast('');
    setForm({ type, initial, tag:detail?.tag || tag, source:detail?.source || source });
    setDetail(null);
  };
  const write = async (action, body) => {
    if (covered || error || uncertain || conflict?.message || writing.current) throw new Error('请先核对同步状态');
    writing.current = true;
    try {
      const id = (draft.initial || draft.data)?.id;
      return await api.write(tag, draft.type, id, action, body);
    } catch (e) {
      if (!e.status || e.status>=500) setUncertain(true);
      if (e.conflict || !e.status || e.status>=500 || e.status === 404 || e.status === 409) await load(true);
      throw e;
    } finally {
      writing.current = false;
    }
  };

  const saveForm = async (data) => {
    try {
      await write('save', data);
      closeAll();
      await load(true);
      notify('已保存');
    } catch (e) { notify((e.status && e.status<500) || error || conflict || uncertain ? `未保存：${e.message}` : '保存结果未知，请核对列表'); }
  };

  const saveAction = async (action, body) => {
    const updated = await write(action, body);
    let message;
    if (action === 'remove') {
      message = '已删除';
    } else if (action === 'renew') {
      message = `已续费，新到期日 ${updated.expiry_date}`;
    } else if (action === 'service') {
      message = '已记录保养';
    } else {
      message = body.restore ? '已恢复' : '已归档';
    }
    closeAll();
    await load(true);
    notify(message);
  };

  // 认证检查中 / 需要登录或设置密码
  if (authState === 'checking') {
    return <div className="auth-loading">加载中…</div>;
  }
  if (authState === 'gate') {
    return <AuthGate mode={gateMode} needsSetupKey={needsSetupKey}
      appName={config?.appName} onSuccess={onAuthSuccess} />;
  }
  if (authState === 'locked') return <PrivacyScreen message={reason}
    retry={reason==='正在退出登录…' ? null : checkAuth}/>;


  return <>
    {(covered || error) && <PrivacyScreen message={error || '正在重新验证身份…'} retry={error ? ()=>load(true) : null}/>}
    <div className="private-content" hidden={covered || !!error}>
    {!people ? !error && <div className="auth-loading">正在读取记录…</div>
      : <Workspace {...{tab, go, config, people, items, subs, dates, openForm, tag}} update={!!release.update}
      onOpen={(type, data) => {setToast(''); setDetail({type, data, tag, source});}}
      settings={() => { if (!draft) { setToast(''); setSettingsOpen(true); } }} />}
      <ModalNotice.Provider value={<SyncNotice {...{error,load,conflict,uncertain}}
        accept={()=>setForm({...form,tag,source})} reopen={()=>{
          if (writing.current || !window.confirm('放弃当前未保存的内容，查看最新版？')) return;
          setForm(null);
          setDetail({type:draft.type, data:conflict.latest, tag, source});
        }}/>}>
      {detail && (
        <DetailDrawer key={detail.tag} type={detail.type} data={detail.data}
          onClose={closeAll}
          onEdit={(type, data) => openForm(type, data)}
          onAction={saveAction} today={config.today} />
      )}
      {form && (
        <>
          {form.type === 'person' && <PersonForm initial={form.initial} config={config} onSave={saveForm} onClose={closeAll} />}
          {form.type === 'item' && <ItemForm initial={form.initial} config={config} onSave={saveForm} onClose={closeAll} />}
          {form.type === 'sub' && <SubForm initial={form.initial} config={config} onSave={saveForm} onClose={closeAll} />}
          {form.type === 'date' && <DateForm initial={form.initial} config={config} onSave={saveForm} onClose={closeAll} />}
        </>
      )}
      </ModalNotice.Provider>
      {settingsOpen && (
        <SettingsModal onClose={() => setSettingsOpen(false)} onImported={() => load(true)} notify={notify}
          syncError={error} checkedAt={checkedAt} checkSync={()=>load(true)}
          gateway={gateway} onLogout={logout} release={release} />
      )}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  </>;
}

function PrivacyScreen({message,retry}) {
  return <div className="auth-gate" role="status">
    <section className="auth-card"><h1>时间管理局</h1>
      <p className="auth-title">{message}</p>
      {retry && <button className="btn primary" onClick={retry}>重新验证</button>}
    </section>
  </div>;
}
