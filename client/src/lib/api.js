// BASE_URL comes from vite.config.js's `base` option (e.g. "/journal/").
// Using it here means API calls stay correct no matter what path this app
// is served under.
const API_BASE = import.meta.env.BASE_URL.replace(/\/$/, '') + '/api';

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const isJson = res.headers.get('content-type')?.includes('application/json');
  const body = isJson ? await res.json() : null;
  if (!res.ok) {
    throw new Error(body?.error || `Request failed (${res.status})`);
  }
  return body;
}

export const api = {
  // auth
  login: (username, password) =>
    request('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  logout: () => request('/auth/logout', { method: 'POST' }),
  session: () => request('/auth/session'),

  // guest account management (admin only — server enforces this too)
  listUsers: () => request('/auth/users'),
  createUser: (data) => request('/auth/users', { method: 'POST', body: JSON.stringify(data) }),
  deleteUser: (id) => request(`/auth/users/${id}`, { method: 'DELETE' }),

  // positions
  listPositions: (status, year) => {
    const q = [];
    if (status) q.push(`status=${status}`);
    if (year) q.push(`year=${year}`);
    return request(`/positions${q.length ? `?${q.join('&')}` : ''}`);
  },
  getPosition: (id) => request(`/positions/${id}`),
  createPosition: (data) => request('/positions', { method: 'POST', body: JSON.stringify(data) }),
  updatePosition: (id, data) => request(`/positions/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deletePosition: (id) => request(`/positions/${id}`, { method: 'DELETE' }),
  summary: () => request('/positions/summary'),

  // year close-out / prior years
  priorYears: () => request('/positions/years'),
  archivePreview: (year) => request(`/positions/archive-preview?year=${year}`),
  archiveYear: (year) => request('/positions/archive', { method: 'POST', body: JSON.stringify({ year }) }),
  undoArchive: () => request('/positions/unarchive', { method: 'POST' }),

  // trades
  parseOrderText: (text) => request('/trades/parse', { method: 'POST', body: JSON.stringify({ text }) }),
  createTrade: (data) => request('/trades', { method: 'POST', body: JSON.stringify(data) }),
  updateTrade: (id, data) => request(`/trades/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteTrade: (id) => request(`/trades/${id}`, { method: 'DELETE' }),

  // notes
  listNotes: () => request('/notes'),
  createNote: (data) => request('/notes', { method: 'POST', body: JSON.stringify(data) }),
  updateNote: (id, data) => request(`/notes/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteNote: (id) => request(`/notes/${id}`, { method: 'DELETE' }),
  reorderNotes: (items) => request('/notes/reorder', { method: 'POST', body: JSON.stringify({ items }) }),
  noteImageUrl: (imageId) => `${API_BASE}/notes/images/${imageId}`,
  deleteNoteImage: (imageId) => request(`/notes/images/${imageId}`, { method: 'DELETE' }),
  // Raw bytes, not JSON — so this skips the JSON request() helper.
  uploadNoteImage: async (noteId, blob) => {
    const res = await fetch(`${API_BASE}/notes/${noteId}/images`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': blob.type },
      body: blob,
    });
    const body = res.headers.get('content-type')?.includes('application/json') ? await res.json() : null;
    if (!res.ok) {
      throw new Error(
        body?.error || (res.status === 413 ? 'Picture is too large for the server' : `Upload failed (${res.status})`)
      );
    }
    return body;
  },

  // calendar events
  listEvents: (start, end) => request(`/events?start=${start}&end=${end}`),
  createEvent: (data) => request('/events', { method: 'POST', body: JSON.stringify(data) }),
  updateEvent: (id, data) => request(`/events/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteEvent: (id) => request(`/events/${id}`, { method: 'DELETE' }),

  // calendar feed (Finnhub)
  calendarStatus: () => request('/calendar/status'),
  calendarSync: (only = 'both') => request('/calendar/sync', { method: 'POST', body: JSON.stringify({ only }) }),
  newsList: (days = 3) => request(`/news?days=${days}`),
  newsSync: () => request('/news/sync', { method: 'POST' }),
  newsSyncStatus: () => request('/news/sync/status'),
  calendarSyncStatus: () => request('/calendar/sync/status'),
  addWatchSymbol: (symbol) => request('/calendar/watchlist', { method: 'POST', body: JSON.stringify({ symbol }) }),
  removeWatchSymbol: (symbol) => request(`/calendar/watchlist/${encodeURIComponent(symbol)}`, { method: 'DELETE' }),

  // schwab
  schwabStatus: () => request('/schwab/status'),
  schwabAuthUrl: () => request('/schwab/auth-url'),
  schwabTransactions: (days) => request(`/schwab/transactions?days=${days}`),
};

export function fmtMoney(n) {
  const v = Number(n || 0);
  const sign = v < 0 ? '-' : '';
  return `${sign}$${Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
