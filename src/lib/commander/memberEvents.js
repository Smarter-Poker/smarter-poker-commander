/**
 * First-party member event stream (2026-12-14, Phase 5).
 *
 * The API routes that sell, renew, hold, adjust and redeem write one row per
 * action into commander_member_events (migration 20261214051500): a venue
 * scoped, append-only outbox that only service_role can read or write. Each
 * write also sends a Realtime broadcast on `commander-member-events-<venue>`
 * that carries the event type and its sequence number and nothing else, so a
 * surface can subscribe and then read what it needs through the staff API
 * (pages/api/memberships/events.js, `after=<seq>`) without polling the
 * database.
 *
 * Writes are best effort: emitMemberEvent never throws and never blocks the
 * action that triggered it. A dedupe key per action makes a replayed request
 * (or a retry after a failed write) write nothing twice.
 */
import { readAllPages } from './pagedRead';

export const MEMBER_EVENTS_TABLE = 'commander_member_events';
export const MEMBER_EVENT_TYPES = Object.freeze([
  'member.tier_upgraded',
  'membership.renewed',
  'membership.expired',
  'membership.held',
  'reward.adjustment_created',
  'reward.redeemed',
]);
export const MEMBER_EVENT_COLUMNS = 'id, venue_id, event_type, member_id, subject_id, payload, created_at';
export const MEMBER_EVENTS_PAGE_MAX = 200;
const BROADCAST_TIMEOUT_MS = 1500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function memberEventsTopic(venueId) {
  return `commander-member-events-${Number(venueId)}`;
}

/** Payload values are kept flat and small: numbers, booleans, short strings, null. */
export function cleanEventPayload(payload) {
  const out = {};
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return out;
  let n = 0;
  for (const [key, value] of Object.entries(payload)) {
    if (n >= 20) break;
    const k = String(key).slice(0, 40);
    if (value === null || typeof value === 'boolean') out[k] = value;
    else if (typeof value === 'number') { if (Number.isFinite(value)) out[k] = value; else continue; }
    else if (typeof value === 'string') out[k] = value.slice(0, 120);
    else continue;
    n += 1;
  }
  return out;
}

/** The row to insert, or null when the input does not describe a known event. */
export function buildMemberEvent({ venueId, type, memberId = null, subjectId = null, dedupeKey = null, payload = {} } = {}) {
  const venue = Number(venueId);
  if (!Number.isSafeInteger(venue) || venue <= 0) return null;
  if (!MEMBER_EVENT_TYPES.includes(type)) return null;
  return {
    venue_id: venue,
    event_type: type,
    member_id: memberId && UUID.test(String(memberId)) ? String(memberId) : null,
    subject_id: subjectId === null || subjectId === undefined || subjectId === '' ? null : String(subjectId).slice(0, 120),
    dedupe_key: dedupeKey ? String(dedupeKey).slice(0, 200) : null,
    payload: cleanEventPayload(payload),
  };
}

/** Zero-PII Realtime nudge: event types and sequence numbers only. Never throws. */
export function nudgeMemberEvents(venueId, rows) {
  try {
    const list = (Array.isArray(rows) ? rows : []).filter((r) => r && r.id != null);
    if (!list.length) return Promise.resolve();
    const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/+$/, '');
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    if (!url || !key || typeof fetch !== 'function') return Promise.resolve();
    if (/^https?:\/\/[^/]*\.invalid(?:\/|$)/i.test(url) && !fetch.mock) return Promise.resolve();
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => { try { controller.abort(); } catch { /* ignore */ } }, BROADCAST_TIMEOUT_MS) : null;
    if (timer && typeof timer.unref === 'function') timer.unref();
    const body = JSON.stringify({
      messages: [{
        topic: memberEventsTopic(venueId),
        event: 'member_event',
        payload: { venue_id: Number(venueId), events: list.slice(0, 50).map((r) => ({ seq: Number(r.id), type: r.event_type })) },
      }],
    });
    return Promise.resolve(fetch(`${url}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` },
      body,
      ...(controller ? { signal: controller.signal } : {}),
    })).catch(() => {}).finally(() => { if (timer) clearTimeout(timer); });
  } catch {
    return Promise.resolve();
  }
}

/**
 * Write events (one or many) best effort. Duplicates are skipped by the
 * (venue_id, dedupe_key) constraint. Returns the rows actually written ([] on
 * any failure); never throws.
 */
export async function emitMemberEvents(db, inputs) {
  try {
    const rows = (Array.isArray(inputs) ? inputs : [inputs]).map(buildMemberEvent).filter(Boolean);
    if (!rows.length || !db?.from) return [];
    const byVenue = new Map();
    for (const row of rows) {
      if (!byVenue.has(row.venue_id)) byVenue.set(row.venue_id, []);
      byVenue.get(row.venue_id).push(row);
    }
    const written = [];
    for (const [venueId, venueRows] of byVenue) {
      const { data, error } = await db.from(MEMBER_EVENTS_TABLE)
        .upsert(venueRows, { onConflict: 'venue_id,dedupe_key', ignoreDuplicates: true })
        .select('id, event_type');
      if (error) {
        console.warn('[memberEvents] write skipped:', error.code || error.message || error);
        continue;
      }
      const inserted = Array.isArray(data) ? data : [];
      written.push(...inserted);
      await nudgeMemberEvents(venueId, inserted);
    }
    return written;
  } catch (err) {
    console.warn('[memberEvents] write skipped:', err?.message || err);
    return [];
  }
}

export async function emitMemberEvent(db, input) {
  const rows = await emitMemberEvents(db, [input]);
  return rows[0] || null;
}

/** Parse the read API's query: after (sequence), types (comma list), limit. */
export function parseEventQuery(query = {}) {
  const afterRaw = String(query.after ?? '0');
  if (!/^\d{1,15}$/.test(afterRaw)) return { error: 'After Must Be An Event Number' };
  const typesRaw = String(query.types || '').trim();
  const types = typesRaw ? [...new Set(typesRaw.split(',').map((t) => t.trim()).filter(Boolean))] : [];
  if (types.some((t) => !MEMBER_EVENT_TYPES.includes(t))) return { error: 'Unknown Event Type' };
  const limitRaw = query.limit === undefined || query.limit === '' ? 100 : Number(query.limit);
  if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > MEMBER_EVENTS_PAGE_MAX) return { error: 'Limit Must Be 1 To 200' };
  const memberId = String(query.member_id || '');
  if (memberId && !UUID.test(memberId)) return { error: 'Invalid Member ID' };
  return { after: Number(afterRaw), types, limit: limitRaw, memberId: memberId || null };
}

/** One page of a venue's events after a sequence number, oldest first. */
export async function readMemberEvents(db, venueId, { after = 0, types = [], limit = 100, memberId = null } = {}) {
  let q = db.from(MEMBER_EVENTS_TABLE).select(MEMBER_EVENT_COLUMNS)
    .eq('venue_id', Number(venueId)).gt('id', after);
  if (types.length) q = q.in('event_type', types);
  if (memberId) q = q.eq('member_id', memberId);
  const { data, error } = await q.order('id', { ascending: true }).limit(limit + 1);
  if (error) throw error;
  const rows = Array.isArray(data) ? data : [];
  const page = rows.slice(0, limit);
  return {
    events: page.map((r) => ({ ...r, seq: Number(r.id) })),
    next_after: page.length ? Number(page[page.length - 1].id) : after,
    has_more: rows.length > limit,
    topic: memberEventsTopic(venueId),
  };
}

/**
 * membership.expired is not an action anybody performs, so it is detected:
 * active members whose expiry passed between `sinceIso` and `nowIso` get one
 * event each (the dedupe key includes the expiry, so a renewal that later
 * runs out again is a new event). Bounded and best effort. Returns the count written.
 */
export async function detectExpiredMemberships(db, venueId, { sinceIso, nowIso = new Date().toISOString(), maxRows = 5000 } = {}) {
  try {
    if (!db?.from || !sinceIso) return 0;
    const { rows } = await readAllPages(() => db.from('commander_members')
      .select('id, membership_tier, membership_expires')
      .eq('venue_id', Number(venueId))
      .eq('membership_status', 'active')
      .gte('membership_expires', sinceIso)
      .lte('membership_expires', nowIso), { maxRows });
    if (!rows.length) return 0;
    const events = rows.map((m) => ({
      venueId,
      type: 'membership.expired',
      memberId: m.id,
      subjectId: m.id,
      dedupeKey: `membership.expired:${m.id}:${m.membership_expires}`,
      payload: { tier: m.membership_tier || null, expired_at: m.membership_expires },
    }));
    let written = 0;
    for (let i = 0; i < events.length; i += 200) {
      written += (await emitMemberEvents(db, events.slice(i, i + 200))).length;
    }
    return written;
  } catch (err) {
    console.warn('[memberEvents] expiry detection skipped:', err?.message || err);
    return 0;
  }
}
