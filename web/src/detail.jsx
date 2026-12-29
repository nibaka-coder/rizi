import React from 'react';
import { Modal, Field, CancelButton } from './components';
import { addMonths } from './forms';
import { Icon } from './icons';

function Row({ k, v }) {
  if (v == null || v === '') return null;
  return <div className="detail-row"><span className="dk">{k}</span><span className="dv">{v}</span></div>;
}

function ActionForm({ action, type, data, today, onAction, busy, setBusy }) {
  const [fromToday, setFromToday] = React.useState(false);
  const [error, setError] = React.useState('');
  const item = type === 'item';
  const labels = { remove:'确认删除', renew: '确认续费', archive: '确认归档', restore: '恢复记录', service: '保存保养记录' };
  const months = (data.duration ?? 1) * ({ month: 1, quarter: 3, year: 12 }[data.cycle] || 1);
  let start = fromToday ? today : data.expiry_date;
  let next;
  if (action === 'renew') {
    next = addMonths(start, months);
    for (let i = 0; next < today && i < 240; i++) {
      start = next;
      next = addMonths(start, months);
    }
  }
  async function submit(e) {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    if (action === 'renew') Object.assign(body, {
      from_today: fromToday, expected_expiry: data.expiry_date, expected_next: next,
    });
    if (action === 'restore') body.restore = true;
    setBusy(true);
    try { await onAction(action, body); }
    catch (err) { setError(err.message); setBusy(false); }
  }
  return <form className="form" onSubmit={submit}>
    {action==='remove' && <div className="delete-impact">
      <strong>确定删除「{data.name}」？</strong>
      <p>{type==='person'?'将移除这条生日及今后的生日提醒。':item?
        '将移除这件物品的购买信息、持有时长和保修提醒。若已出售或报废，可以改用归档。':
        '将移除这条订阅及到期提醒。删除不会取消实际订阅或停止扣费。'}</p>
      <p>删除会同步到其他设备，无法从历史归档恢复。</p>
    </div>}
    {action === 'service' && <>
      <Field label="保养日期"><input name="serviced_on" type="date" min={data.purchase_date} max={today} defaultValue={today} required /></Field>
      <Field label="保养内容"><textarea rows="3" name="note" placeholder="例如：更换机油和滤芯" /></Field>
    </>}
    {action === 'archive' && <>
      {item && <>
        <Field label="结束原因"><select name="end_reason"><option value="sold">出售</option><option value="retired">报废</option></select></Field>
        <Field label="结束日期"><input type="date" name="ended_on" min={data.history?.[0]?.serviced_on || data.purchase_date} max={today} defaultValue={today} required /></Field>
      </>}
      <div className="expiry-preview">{item && '持有天数将计算到结束日。'}归档后停止提醒，保留历史，可从本分类的历史归档中恢复。</div>
    </>}
    {action === 'restore' && <div className="expiry-preview">恢复后将重新显示在列表并参与提醒。{item && '持有天数将从购买日连续计算至今。'}</div>}
    {action === 'renew' && <>
      <Row k="原到期日" v={data.expiry_date} />
      {data.expiry_date < today && <Field label="起算规则">
        <select value={fromToday ? 'today' : 'previous'} onChange={e => setFromToday(e.target.value === 'today')}>
          <option value="previous">沿用旧周期，推进到未过期</option><option value="today">从今天起算</option>
        </select>
      </Field>}
      <div className="expiry-preview">本期从 {start} 起，共 {months} 个月<br />新到期日：<strong>{next}</strong></div>
      <small>仅记录已发生的续费，不会实际扣款。</small>
    </>}
    {error && <div className="history-error" role="alert">{error}</div>}
    <div className="form-actions">
      <CancelButton disabled={busy}/>
      <button className={action==='remove'?'btn danger':'btn primary'} disabled={busy}>{busy?'处理中…':labels[action]}</button>
    </div>
  </form>;
}

export function DetailDrawer({ type, data, onClose, onEdit, onAction, today }) {
  const [action, setAction] = React.useState(null);
  const [busy,setBusy] = React.useState(false);
  if (!data) return null;
  if (action) return <Modal key={action} title={action==='remove'?'删除记录':data.name} busy={busy} onClose={()=>setAction(null)}>
    <ActionForm {...{ action, type, data, today, onAction, busy, setBusy }} />
  </Modal>;
  const archived = data.ended_on || data.archived_on;
  let title = '', body = null;

  if (type === 'person') {
    title = data.name;
    body = <>
      <Row k="称呼" v={data.name} />
      <Row k="历法" v={data.calendar === 'lunar' ? '农历' : '公历'} />
      <Row k="生日" v={data.calendar === 'lunar' ? `农历${data.birth_month}月${data.birth_day}日` : `${data.birth_month}月${data.birth_day}日`} />
      <Row k="出生年" v={data.birth_year || '未记录'} />
      <Row k="下次生日" v={data.nextDate} />
      <Row k="倒计时" v={data.countdown} />
      {data.currentAge != null && <Row k="当前年龄" v={`${data.currentAge} 周岁`} />}
      {data.age != null && <Row k={data.days ? '将满' : '今天满'} v={`${data.age} 岁`} />}
      <Row k="提前提醒" v={`${data.remind_days} 天`} />
      <Row k="备注" v={data.note} />
    </>;
  } else if (type === 'item') {
    title = data.name;
    body = <>
      <Row k="分类" v={data.category} />
      <Row k="位置" v={data.location} />
      <Row k="购买日" v={data.purchase_date} />
      <Row k={archived ? '曾拥有' : '已拥有'} v={`${data.ownedDays} 天 · ${data.usedText}`} />
      {archived && <Row k={data.end_reason === 'sold' ? '出售日期' : '报废日期'} v={archived} />}
      <Row k="价格" v={data.price != null ? `¥${data.price}` : null} />
      <Row k="品牌型号" v={[data.brand, data.model].filter(Boolean).join(' ')} />
      <Row k="序列号" v={data.serial} />
      <Row k="保修月数" v={data.warranty_months} />
      <Row k="保修到期" v={data.warrantyEnd || '未记录'} />
      {!archived && <Row k="保修状态" v={data.warrantyText} />}
      <Row k="发票路径" v={data.receipt_path} />
      <Row k="备注" v={data.note} />
    </>;
  } else if (type === 'sub') {
    title = data.name;
    const unitText = { month: '个月', quarter: '个季度', year: '年' };
    body = <>
      <Row k="账号归属" v={data.account} />
      <Row k="购买日期" v={data.purchase_date || '未记录'} />
      {data.purchase_date != null && data.duration != null && (
        <Row k="购买时长" v={`${data.duration} ${unitText[data.cycle] || '年'}`} />
      )}
      <Row k="到期日" v={data.expiry_date} />
      <Row k="状态" v={archived ? '已归档' : data.countdown} />
      <Row k="自动续费" v={data.auto_renew ? '是' : '否'} />
      <Row k="提前提醒" v={`${data.remind_days} 天`} />
      <Row k="备注" v={data.note} />
    </>;
  } else if (type === 'date') {
    title = data.name;
    body = <>
      <Row k="记录日期" v={data.event_date} />
      <Row k="重复方式" v={data.repeat_rule === 'yearly' ? '每年' : '单次'} />
      {data.elapsed >= 0 && <Row k="已经过去" v={`${data.elapsed} 天`} />}
      {data.days >= 0 && <Row k="下次日期" v={`${data.nextDate} · ${data.days ? `还有 ${data.days} 天` : '今天'}`} />}
      <Row k="备注" v={data.note} />
    </>;
  }

  return (
    <Modal title={title} onClose={onClose}>
      <div className="detail">{body}{data.archived_on && <Row k="归档日期" v={data.archived_on} />}</div>
      {!!data.history?.length && <section className="history">
        <h4>{type === 'item' ? '保养记录' : '续费历史'} · {data.history.length}</h4>
        {data.history.map(h => type === 'item'
          ? <Row key={h.id} k={h.serviced_on} v={h.note || '日常保养'} />
          : <Row key={h.id} k={h.renewed_on} v={`${h.prior_expiry} → ${h.new_expiry}`} />)}
      </section>}
      <div className="detail-actions">
        {archived ? <button className="btn primary" onClick={() => setAction('restore')}>恢复记录</button> : <>
          {type === 'sub' && <button className="btn success" onClick={() => setAction('renew')}><Icon name="refresh" size={16} /> 标记已续费</button>}
          {type === 'item' && <button className="btn primary" onClick={() => setAction('service')}>记录保养</button>}
          <button className="btn ghost" onClick={() => onEdit(type, data)}>编辑</button>
          {type !== 'person' && <button className="btn ghost" onClick={() => setAction('archive')}>{type === 'item' ? '出售 / 报废' : '归档'}</button>}
          {type !== 'date' && !data.history?.length && <button className="btn danger-ghost" onClick={() => setAction('remove')}>删除</button>}
        </>}
      </div>
    </Modal>
  );
}
