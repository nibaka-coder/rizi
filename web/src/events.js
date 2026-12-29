export const COLLECTION = { person: 'people', item: 'items', sub: 'subs', date: 'dates' };
export const pad = n => String(n).padStart(2, '0');
export const diff = (d, today) => (Date.parse(d) - Date.parse(today)) / 86400000;
export const md = d => `${+d.slice(5,7)}月${+d.slice(8)}日`;
export const weekday = d => '星期' + '日一二三四五六'[new Date(d).getUTCDay()];
export const byDate = (a,b) => a.date.localeCompare(b.date);

export function records(data) {
  return Object.entries(COLLECTION).flatMap(([type, key]) => data[key].map(row => ({
    type, row, key: `${type}:${row.id}`, end: row.ended_on || row.archived_on,
    date: row.nextDate || row.expiry_date || row.warrantyEnd, age: row.age,
  })));
}

// 固定期限不自动滚动。周年日按原日期计算，闰日与服务端同样收敛到月末。
export function yearEvents(active, year, birthdays) {
  const people = new Map(active.filter(x => x.type === 'person').map(x => [x.row.id, x]));
  const events = birthdays.filter(b => people.has(b.id)).map(b => ({ ...people.get(b.id), date:b.date, age:b.age }));
  for (const event of active) {
    const {type,row,date} = event;
    if (type === 'person') continue;
    if (row.repeat_rule === 'yearly') {
      if (year < +row.event_date.slice(0,4)) continue;
      const suffix = row.event_date.slice(4);
      const short = suffix === '-02-29' && new Date(Date.UTC(year,2,0)).getUTCDate() === 28;
      events.push({...event, date:year + (short ? '-02-28' : suffix)});
    } else if (date?.startsWith(`${year}-`)) events.push(event);
  }
  return events.sort(byDate);
}
