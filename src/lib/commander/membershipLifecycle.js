/**
 * Membership lifecycle helpers (2026-12-14): grace period, promo code input,
 * hold and guest pass summaries. Pure functions so the API, the cashier and the
 * tests share one reading of the same rules.
 */

export const GRACE_HOUR_CHOICES = [0, 24, 48, 72];
export const PROMO_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{2,23}$/;
const HOUR_MS = 60 * 60 * 1000;

/** Venue grace window in hours (0, 24, 48 or 72) from desk_customization. */
export function readGraceHours(deskCustomization) {
  const tc = deskCustomization && typeof deskCustomization === 'object' ? deskCustomization.tc_config : null;
  const raw = Number(tc && typeof tc === 'object' ? tc.membership_grace_hours : 0);
  return GRACE_HOUR_CHOICES.includes(raw) ? raw : 0;
}

/** Normalize a typed promo code; returns '' for blank and null for invalid. */
export function normalizePromoCode(raw) {
  const code = String(raw ?? '').trim().toUpperCase();
  if (!code) return '';
  return PROMO_CODE_PATTERN.test(code) ? code : null;
}

/**
 * Membership state for a member row: active, grace (expired but inside the
 * venue window), expired or none. Status other than active never gets grace.
 */
export function membershipState(member, { graceHours = 0, nowMs = Date.now() } = {}) {
  if (!member || typeof member !== 'object') return { state: 'none' };
  const status = String(member.membership_status || '').toLowerCase();
  const expMs = Date.parse(member.membership_expires || '');
  if (!member.membership_tier || !Number.isFinite(expMs)) return { state: 'none' };
  if (status !== 'active') return { state: 'expired', expires_at: member.membership_expires };
  if (expMs > nowMs) return { state: 'active', expires_at: member.membership_expires };
  const graceEnds = expMs + Math.max(0, Number(graceHours) || 0) * HOUR_MS;
  if (graceEnds > nowMs) {
    return { state: 'grace', expires_at: member.membership_expires, grace_ends_at: new Date(graceEnds).toISOString() };
  }
  return { state: 'expired', expires_at: member.membership_expires };
}

/** True when a member is expired but still inside the venue grace window. */
export function isInGracePeriod(member, graceHours, nowMs = Date.now()) {
  return membershipState(member, { graceHours, nowMs }).state === 'grace';
}

/** The open hold from a member's hold rows, or null. */
export function openHold(holds, nowMs = Date.now()) {
  for (const h of Array.isArray(holds) ? holds : []) {
    if (!h || h.ended_early_at) continue;
    const ends = Date.parse(h.ends_at || '');
    if (Number.isFinite(ends) && ends > nowMs) return h;
  }
  return null;
}

/** Days held in the trailing 365 days, net of days handed back. */
export function heldDaysThisYear(holds, nowMs = Date.now()) {
  const since = nowMs - 365 * 24 * HOUR_MS;
  let total = 0;
  for (const h of Array.isArray(holds) ? holds : []) {
    const created = Date.parse(h?.created_at || '');
    if (!Number.isFinite(created) || created <= since) continue;
    total += Math.max(0, Number(h.days || 0) - Number(h.days_returned || 0));
  }
  return total;
}

/** YYYY-MM month key in a time zone, matching the database guest pass count. */
export function monthKeyIn(timeZone, nowMs = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' })
    .formatToParts(new Date(nowMs));
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  return `${y}-${m}`;
}

/** Bucket members for the desk's expiring list. */
export function bucketExpiring(members, { graceHours = 0, nowMs = Date.now(), days = 7 } = {}) {
  const soonUntil = nowMs + days * 24 * HOUR_MS;
  const soon = [];
  const grace = [];
  for (const m of Array.isArray(members) ? members : []) {
    const s = membershipState(m, { graceHours, nowMs });
    const expMs = Date.parse(m?.membership_expires || '');
    if (s.state === 'active' && expMs <= soonUntil) soon.push({ ...m, days_left: Math.max(0, Math.ceil((expMs - nowMs) / (24 * HOUR_MS))) });
    else if (s.state === 'grace') grace.push({ ...m, grace_ends_at: s.grace_ends_at });
  }
  soon.sort((a, b) => Date.parse(a.membership_expires) - Date.parse(b.membership_expires));
  grace.sort((a, b) => Date.parse(a.grace_ends_at) - Date.parse(b.grace_ends_at));
  return { soon, grace };
}
