import React, { useEffect } from 'react';
import { Icon } from './icons';

// 倒计时徽标：临近紫色、今天高亮、过期红色。支持大号用于 Hero 区。
export function CountBadge({ days, expired, showToday }) {
  let cls = 'badge';
  let text;
  if (expired) { cls += ' badge-danger'; text = `已过${-days}天`; }
  else if (days === 0) { cls += ' badge-today'; text = showToday || '今天'; }
  else { cls += ' badge-normal'; text = `${days}天`; }
  return <span className={cls}>{text}</span>;
}

// 头像：优先用线性图标（tone 决定配色），否则用自定义 emoji。
const TONE_COLORS = {
  sub: { bg: '#fff1e8', fg: '#e07a3f' },
  birthday: { bg: '#f3ecff', fg: '#8b5cf6' },
  warranty: { bg: '#eaf1ff', fg: '#4a7bd4' },
  person: { bg: '#f3ecff', fg: '#8b5cf6' },
};

export function Avatar({ emoji, icon, bg, fg, tone = 'person', size = 'md' }) {
  const palette = TONE_COLORS[tone] || TONE_COLORS.person;
  return (
    <span className={`avatar avatar-${size}`} style={{ background: bg || palette.bg, color: fg || palette.fg }}>
      {icon ? <Icon name={icon} size={size === 'lg' ? 24 : 20} /> : (emoji || '·')}
    </span>
  );
}

export function Empty({ text }) {
  return (
    <div className="empty">
      <span className="empty-icon"><Icon name="inbox" size={30} /></span>
      <span>{text}</span>
    </div>
  );
}

export const ModalNotice = React.createContext(null);
const Dismiss = React.createContext(null);
export function CancelButton({disabled}) {
  return <button type="button" className="btn ghost" disabled={disabled} onClick={React.useContext(Dismiss)}>取消</button>;
}
// 通用弹窗壳
export function Modal({ title, onClose, children, wide, busy=false }) {
  const dialog = React.useRef(null);
  const dirty = React.useRef(false);
  const [confirm,setConfirm] = React.useState(false);
  const label = React.useId();
  const dismiss = () => {
    if (busy || !dialog.current?.getClientRects().length) return;
    if (dirty.current) setConfirm(true);
    else onClose();
  };
  React.useLayoutEffect(()=>{
    const node = dialog.current;
    const prior = document.activeElement;
    const background = Array.from(node.parentElement.children).filter(el=>el!==node && !el.inert);
    background.forEach(el=>{el.inert=true;});
    if (!node.contains(prior)) node.focus({preventScroll:true});
    const viewport = window.visualViewport;
    function resize() {
      if (!viewport || viewport.scale!==1) return;
      node.style.height = `${viewport.height}px`;
      node.style.top = `${viewport.offsetTop}px`;
      if (node.contains(document.activeElement) && document.activeElement.matches('input,textarea,select')) {
        document.activeElement.scrollIntoView({block:'nearest'});
      }
    }
    resize();
    viewport?.addEventListener('resize',resize);
    viewport?.addEventListener('scroll',resize);
    return ()=>{
      viewport?.removeEventListener('resize',resize);
      viewport?.removeEventListener('scroll',resize);
      background.forEach(el=>{el.inert=false;});
      prior?.focus({preventScroll:true});
    };
  },[]);
  useEffect(() => {
    const guard = e => {
      if (!dirty.current && !busy) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload',guard);
    return ()=>window.removeEventListener('beforeunload',guard);
  },[busy]);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || e.repeat) return;
      if (confirm) setConfirm(false); else dismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const mark = e => { if (e.target.closest('form.form')) dirty.current=true; };
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby={label} tabIndex={-1}
      ref={dialog} onClick={e=>{if(e.target===e.currentTarget) dismiss();}}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`}>
        <div className="modal-top"><div className="modal-head">
          <h3 id={label}>{title}</h3>
          <button type="button" className="icon-btn modal-close" disabled={busy} onClick={dismiss} aria-label="关闭"><Icon name="close" size={18} /></button>
        </div>
        <ModalNotice.Consumer>{notice => notice}</ModalNotice.Consumer></div>
        {confirm && <div className="discard" role="alert">
          <strong>放弃未保存的修改？</strong><p>关闭后，本次输入无法恢复。</p>
          <div className="form-actions">
            <button type="button" autoFocus className="btn primary" onClick={()=>setConfirm(false)}>继续编辑</button>
            <button type="button" className="btn danger-ghost" onClick={onClose}>放弃修改</button>
          </div>
        </div>}
        <div className="modal-body" hidden={confirm} aria-busy={busy} onChangeCapture={mark}
          onClickCapture={e=>{if(e.target.closest('.segmented button:not(.on)')) mark(e);}}>
          <Dismiss.Provider value={dismiss}>{children}</Dismiss.Provider>
        </div>
      </div>
    </div>
  );
}

// 表单字段
export function Field({ label, hint, children }) {
  return (
    <label className="field">
      <span className="field-label">{label}{hint && <em> · {hint}</em>}</span>
      {children}
    </label>
  );
}
