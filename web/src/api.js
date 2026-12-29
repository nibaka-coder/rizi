// 统一的 API 请求封装
// 所有请求都带 cookie（HttpOnly 会话），同源自动发送。
let onUnauthorized = null;
export function setUnauthorizedHandler(fn) { onUnauthorized = fn; }

async function request(path, opts = {}) {
  const { refresh, headers: extra, ...rest } = opts;
  const headers = { 'Content-Type': 'application/json', ...extra };
  if (refresh) headers['X-Rizi-Refresh'] = '1';
  const res = await fetch(path, {
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(path.startsWith('/api/backup/') ? 60000 : 15000),
    headers,
    ...rest,
  });
  if ([401,403].includes(res.status) && !['/api/auth/login','/api/auth/status','/api/auth/setup'].includes(path)) {
    // 会话过期/未登录：通知 App 切回登录页
    if (onUnauthorized) onUnauthorized(res.status);
  }
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`, conflict = false;
    try {
      const data = await res.json();
      if (data.error) msg = data.error;
      conflict = !!data.conflict;
    } catch (_) {}
    const err = new Error(msg);
    err.status = res.status;
    err.conflict = conflict;
    throw err;
  }
  if (res.status === 204) return null;
  if (!res.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
    throw new Error('未收到应用响应，请重新验证身份');
  }
  return res.json();
}

export const api = {
  reminderHistory: (retry,signal)=>request(retry?'/api/reminders/retry':'/api/reminders/history',{
    signal, ...(retry?{method:'POST',headers:{'X-Rizi-Retry':retry.mode},body:JSON.stringify({day:retry.day})}:{}),
  }),
  reminderPreview: (day, tag, scenario, signal) => request(`/api/reminders/preview?day=${encodeURIComponent(day)}`, {
    method: scenario ? 'POST' : 'GET', headers:{'X-Rizi-Version':tag}, signal,
    body:scenario ? JSON.stringify({scenario}) : undefined,
  }),
  release: signal => request('/api/release', {signal}),
  auth: {
    status: () => request('/api/auth/status', {signal:AbortSignal.timeout(8000)}),
    setup: (password, setupKey) => request('/api/auth/setup', {
      method: 'POST', body: JSON.stringify({ password, setupKey }),
    }),
    login: (password) => request('/api/auth/login', {
      method: 'POST', body: JSON.stringify({ password }),
    }),
    logout: () => request('/api/auth/logout', { method: 'POST', signal:AbortSignal.timeout(8000) }),
    changePassword: (oldPassword, newPassword) => request('/api/auth/change-password', {
      method: 'POST', body: JSON.stringify({ oldPassword, newPassword }),
    }),
  },
  sync: (known, signal) => request('/api/sync', { signal, headers: known ? {
    'X-Rizi-Version': known.tag, 'X-Rizi-Day': known.config.today,
  } : {} }),
  people: {
    birthdays: (year, tag) => request(`/api/birthdays/${year}`, { headers: { 'X-Rizi-Version': tag } }),
  },
  write: async (tag, type, id, action, data) => {
    const table = { person:'people', item:'items', sub:'subscriptions', date:'dates' }[type];
    const suffix = { save:'', remove:'', service:'/services', renew:'/renew', archive:'/archive', restore:'/archive' }[action];
    const method = action === 'remove' ? 'DELETE' : action === 'save' && id ? 'PUT' : 'POST';
    const result = await request(`/api/${table}${id ? `/${id}` : ''}${suffix}`, {
      method, body: JSON.stringify(data), headers: { 'If-Match': tag },
    });
    if (action==='remove' ? result!==null : !Number.isSafeInteger(result?.id)) {
      throw new Error('未收到完整的写入结果，请核对列表');
    }
    return result;
  },
  backup: {
    status: () => request('/api/backup/status', { refresh: true }),
    exportUrl: '/api/backup/export',
    preview: (payload, mode) => request('/api/backup/import/preview', {
      method: 'POST', body: JSON.stringify({ payload, mode }),
    }),
    import: (payload, mode, revision) => request('/api/backup/import', {
      method: 'POST', body: JSON.stringify({ payload, mode, revision }),
    }),
    now: () => request('/api/backup/now', { method: 'POST' }),
  },
};
