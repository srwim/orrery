// Google Calendar for one staff member: OAuth, free/busy, events Orrery writes, and polling for changes.
// Scopes kept narrow: events on calendars the person owns, their availability, and the one calendar Orrery creates
// for "open for bookings" time. Orrery never sees other calendars' event details.
export const SCOPES = 'https://www.googleapis.com/auth/calendar.events.owned https://www.googleapis.com/auth/calendar.freebusy https://www.googleapis.com/auth/calendar.app.created';
const oauthBase = (env) => env.GOOGLE_OAUTH || 'https://oauth2.googleapis.com';
const apiBase = (env) => env.GOOGLE_API || 'https://www.googleapis.com/calendar/v3';

export function authUrl(env, state, redirectUri) {
  const q = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES, access_type: 'offline', prompt: 'consent', state });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

async function token(env, params) {
  const res = await fetch(`${oauthBase(env)}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, ...params }) });
  const data = await res.json();
  if (!res.ok) throw new Error(`Google sign-in: ${data.error_description || data.error || res.status}`);
  return data;
}
export const exchange = (env, code, redirectUri) => token(env, { grant_type: 'authorization_code', code, redirect_uri: redirectUri });
export const accessToken = async (env, refresh) => (await token(env, { grant_type: 'refresh_token', refresh_token: refresh })).access_token;

async function api(env, access, method, path, body) {
  const res = await fetch(`${apiBase(env)}${path}`, { method, headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 204 || res.status === 410) return null;
  const data = await res.json();
  if (!res.ok) throw new Error(`Google Calendar: ${data.error?.message || res.status}`);
  return data;
}

const iso = (ts) => new Date(ts * 1000).toISOString();

/** Busy ranges per calendar, { [id]: [[from, to], ...] } in Unix seconds. Throws if Google can't read one of them. */
export async function busy(env, access, from, to, ids = ['primary']) {
  const r = await api(env, access, 'POST', '/freeBusy', { timeMin: iso(from), timeMax: iso(to), items: ids.map((id) => ({ id })) });
  const out = {};
  for (const id of ids) {
    const c = r.calendars?.[id];
    if (!c || c.errors?.length) throw new Error(`Google Calendar: can't read ${id === 'primary' ? 'the main calendar' : 'the open-time calendar'} (${c?.errors?.[0]?.reason || 'missing'})`);
    out[id] = (c.busy || []).map((b) => [Date.parse(b.start) / 1000, Date.parse(b.end) / 1000]);
  }
  return out;
}

/** The calendar a staff member fills with "open for bookings" time. Returns its id. */
export async function createCalendar(env, access, summary, timeZone) {
  return (await api(env, access, 'POST', '/calendars', { summary, timeZone, description: 'Times on this calendar are open for clients to book through Orrery. Keep events as Busy. Your main calendar still blocks.' })).id;
}

export async function insertEvent(env, access, { bookingId, summary, description, location, start, end, meet }) {
  const body = {
    summary, description, location, start: { dateTime: iso(start) }, end: { dateTime: iso(end) },
    extendedProperties: { private: { orrery: '1', booking: bookingId } }
  };
  if (meet) body.conferenceData = { createRequest: { requestId: bookingId, conferenceSolutionKey: { type: 'hangoutsMeet' } } };
  const ev = await api(env, access, 'POST', '/calendars/primary/events?conferenceDataVersion=1', body);
  return { id: ev.id, meet: ev.hangoutLink || null };
}
export const moveEvent = (env, access, eventId, start, end) => api(env, access, 'PATCH', `/calendars/primary/events/${encodeURIComponent(eventId)}`, { start: { dateTime: iso(start) }, end: { dateTime: iso(end) } });
export const deleteEvent = (env, access, eventId) => api(env, access, 'DELETE', `/calendars/primary/events/${encodeURIComponent(eventId)}`);

/** Orrery's own events changed since `since` (Unix seconds), deleted ones included. */
export async function changedEvents(env, access, since) {
  const q = new URLSearchParams({ privateExtendedProperty: 'orrery=1', updatedMin: iso(since), showDeleted: 'true', singleEvents: 'true', maxResults: '250' });
  const r = await api(env, access, 'GET', `/calendars/primary/events?${q}`);
  return (r.items || []).map((e) => ({
    id: e.id, booking: e.extendedProperties?.private?.booking, cancelled: e.status === 'cancelled',
    start: e.start?.dateTime ? Date.parse(e.start.dateTime) / 1000 : null, end: e.end?.dateTime ? Date.parse(e.end.dateTime) / 1000 : null
  }));
}

/** Rewrite an event's text (used to remove a deleted client's name). */
export const patchEvent = (env, access, eventId, fields) => api(env, access, 'PATCH', `/calendars/primary/events/${encodeURIComponent(eventId)}`, fields);

/** Give Orrery's access back to Google when a calendar is disconnected. */
export async function revoke(env, refresh) {
  const res = await fetch(`${oauthBase(env)}/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: refresh }) });
  return res.ok;
}
