import React, { useState, useEffect, useRef } from 'react';
import { api } from './api';
import { Modal, Field } from './components';
import { ChangePasswordForm } from './auth';
import { Icon } from './icons';
import { ReleaseSection } from './release';

function fmtSize(n) {
  if (n == null) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function SettingsModal({ onClose, onImported, notify, onLogout, syncError, checkedAt, checkSync, gateway, release }) {
  const [editingPassword,setEditingPassword] = useState(false);
  const [status, setStatus] = useState(null);
  const [mode, setMode] = useState('merge');
  const [payload, setPayload] = useState(null);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const fileRef = useRef(null);

  const loadStatus = async () => {
    try { setStatus(await api.backup.status()); } catch (e) { notify(`读取备份状态失败：${e.message}`); }
  };
  useEffect(() => { loadStatus(); }, []);

  const onPickFile = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setBusy(true);
    setError('');
    setPayload(null);
    setPreview(null);
    setFileName(f.name);
    try {
      if (f.size > 10 * 1024 * 1024) throw new Error('备份文件超过 10 MiB 限制');
      const text = await f.text();
      const data = JSON.parse(text);
      if (!['rizi-backup', 'rizi-backup-v2'].includes(data.format)) throw new Error('不是「时间管理局」的备份文件');
      if (data.version === 1) setMode('merge');
      setPayload(data);
    } catch (err) {
      setPayload(null);
      setError(`文件读取失败：${err.message}`);
    }
    e.target.value = '';
    setBusy(false);
  };

  const doImport = async () => {
    if (!payload) { notify('请先选择一个备份文件'); return; }
    setError('');
    setBusy(true);
    try {
      if (!preview) {
        setPreview(await api.backup.preview(payload, mode));
        return;
      }
      const r = await api.backup.import(payload, mode, preview.revision);
      notify(r.snapshot ? `导入完成，已写入 ${r.total} 条，原数据已留存快照` : '记录均已存在，无需导入');
      await loadStatus();
      if (onImported) await onImported();
      onClose();
    } catch (e) {
      setPreview(null);
      if (preview && (!e.status || e.status>=500)) {
        setError('导入结果未确认，请核对当前记录和快照后重新预览。');
        await Promise.all([loadStatus(),onImported?.()]);
      } else setError(`${preview?'导入':'预览'}失败：${e.message}`);
    }
    finally { setBusy(false); }
  };

  const doBackupNow = async () => {
    setBusy(true);
    try {
      const r = await api.backup.now();
      notify(`已生成快照：${r.file}（${fmtSize(r.size)}）`);
      await loadStatus();
    } catch (e) { notify(`备份失败：${e.message}`); }
    finally { setBusy(false); }
  };

  return (
    <Modal title="设置与备份" onClose={onClose} busy={busy} wide>
      <div className="settings">
        <ReleaseSection release={release} protectedInput={busy || !!payload || editingPassword}/>
        <section className="setting-sec">
          <h4>设备同步</h4>
          <p className="setting-hint" role="status">{syncError || `上次检查：${checkedAt?.toLocaleTimeString('zh-CN') || '正在检查'}`}<br/>
            页面打开时每 10 秒检查一次。草稿仅留在当前页面，离线时无法保存。</p>
          <button className="btn ghost" onClick={checkSync}>立即检查</button>
        </section>
        <section className="setting-sec">
          <h4>导出备份</h4>
          <p className="setting-hint">
            导出生日、物品、订阅、重要日期和历史记录（含归档）。新版备份无法用旧版程序恢复。
          </p>
          <a className="btn primary" href={api.backup.exportUrl} download>⬇ 下载备份文件</a>
        </section>

        <section className="setting-sec">
          <h4>导入恢复</h4>
          <p className="setting-hint">选择 JSON 文件。旧版三表备份仅支持合并，遇到同 ID 内容冲突会停止。</p>
          <Field label="备份文件">
            <input ref={fileRef} type="file" accept=".json,application/json" disabled={busy} onChange={onPickFile} />
          </Field>
          {fileName && <p className="setting-file">已选择：{fileName}</p>}
          {error && <p role="alert">{error}</p>}
          <Field label="导入方式">
            <select disabled={busy} value={mode} onChange={(e) => { setMode(e.target.value); setError(''); setPreview(null); }}>
              <option value="merge">合并（保留现有数据，只补进新记录）</option>
              <option value="replace" disabled={payload?.version === 1}>覆盖（替换全部业务记录和历史）</option>
            </select>
          </Field>
          {preview && <div className="expiry-preview" role="status">
            <strong>{mode === 'replace' ? '覆盖恢复' : '合并导入'} · 变化预览</strong>
            {Object.entries({ people: '生日', items: '物品', subscriptions: '订阅', important_dates: '重要日期', item_services: '保养记录', renewals: '续费记录' }).map(([key, label]) => {
              const { added, changed, removed } = preview.impact[key];
              return <div key={key}>{label}：新增 {added}，修改 {changed}，移除 {removed}</div>;
            })}
            <div>写入前将创建独立快照。</div>
          </div>}
          <div className="form-actions">
            {preview && <button type="button" className="btn ghost" disabled={busy} onClick={() => setPreview(null)}>取消</button>}
            <button type="button" className="btn primary" disabled={busy || !payload} onClick={doImport}>
              {busy ? '处理中…' : !preview ? '校验并预览' : mode === 'replace' ? '确认覆盖' : '确认合并'}
            </button>
          </div>
        </section>

        <section className="setting-sec">
          <h4>自动快照</h4>
          <p className="setting-hint">
            服务每天在服务器上生成数据库快照。
            自动快照保留最近 {status?.keep ?? 7} 份。手动和导入前快照单独保留，请留意磁盘空间。
          </p>
          <button className="btn ghost" disabled={busy} onClick={doBackupNow}>📸 立即生成快照</button>
          <div className="backup-list">
            {(status?.backups || []).length === 0 && <p className="setting-hint">还没有快照文件。</p>}
            {status?.backups?.map((b) => (
              <div key={b.file} className="backup-row">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }} title={b.file}>
                  <Icon name="box" size={16} /> {b.file.includes('-manual-') ? '手动' : b.file.includes('-restore-') ? '导入前' : '自动'} · {new Date(b.mtime).toLocaleString('zh-CN')}
                </span>
                <span className="muted">{fmtSize(b.size)}</span>
              </div>
            ))}
          </div>
        </section>

        {onLogout && (
          <section className="setting-sec">
            <h4>安全</h4>
            {gateway ? <p className="setting-hint">此应用使用统一登录，密码由身份服务管理。</p> : <details className="change-pw-toggle" onToggle={e=>{
              const el = e.currentTarget;
              setEditingPassword(el.open || Array.from(el.querySelectorAll('input')).some(i=>i.value));
            }}>
              <summary>修改密码</summary>
              <ChangePasswordForm notify={notify} />
            </details>}
            <button className="btn ghost logout-btn" onClick={onLogout}>{gateway?'统一退出登录':'退出登录'}</button>
          </section>
        )}
      </div>
    </Modal>
  );
}
