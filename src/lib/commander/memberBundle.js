/**
 * Add Member bundle checkout + Quick Renew helpers (2026-12-13).
 *
 * Pure functions shared by the Add Member screen and /api/members/enroll and
 * /api/members/quick-renew. The database stays the authority on every price:
 * commander_enroll_member_bundle re-checks the seat-time package and the
 * tournament buy-in, and commander_purchase_membership re-checks the plan.
 */

export const BUNDLE_KINDS = Object.freeze(['seat_time', 'tournament']);

// The same statuses the cashier's Tournament tab offers for cage registration.
export const BUNDLE_OPEN_TOURNAMENT_STATUSES = Object.freeze(['scheduled', 'registration', 'registering', 'running']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONEY_MAX = 1000000;

// Without bulk packages the cashier sells these durations at the hourly rate;
// commander_purchase_card_time accepts exactly these (60 always, the rest only
// when the room has no bulk packages).
const RATE_DURATIONS = Object.freeze([
  { label: '1 Hour', minutes: 60 },
  { label: '2 Hours', minutes: 120 },
  { label: '3 Hours', minutes: 180 },
  { label: '4 Hours', minutes: 240 },
  { label: '5 Hr Pack', minutes: 300 },
  { label: '20 Hr Pack', minutes: 1200 },
]);

export function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function isMoney(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MONEY_MAX
    && Math.round(value * 100) === Math.round(value * 1000) / 10;
}

/**
 * Seat-time choices for the bundle, built exactly like the Cashier's time
 * options so the database price check accepts them.
 */
export function bundleSeatTimeOptions({ rate, packages } = {}) {
  const hourly = Number(rate) > 0 ? roundMoney(Number(rate)) : 0;
  const bulk = (Array.isArray(packages) ? packages : [])
    .map((pkg) => ({ hours: Number(pkg?.hours) || 0, price: Number(pkg?.price) || 0, name: pkg?.name }))
    .filter((pkg) => pkg.hours > 0 && pkg.price > 0);
  const options = [];
  if (hourly > 0) options.push({ key: 'hourly-60', label: '1 Hour', minutes: 60, price: hourly });
  if (bulk.length > 0) {
    bulk.forEach((pkg, idx) => {
      const minutes = Math.round(pkg.hours * 60);
      options.push({ key: `pkg-${idx}-${minutes}`, label: pkg.name || `${pkg.hours} Hr Pack`, minutes, price: roundMoney(pkg.price) });
    });
  } else if (hourly > 0) {
    RATE_DURATIONS.slice(1).forEach((d) => {
      options.push({ key: `default-${d.minutes}`, label: d.label, minutes: d.minutes, price: roundMoney(Number(rate) * (d.minutes / 60)) });
    });
  }
  return options;
}

export function tournamentBuyInTotal(tournament) {
  return roundMoney((Number(tournament?.buyin_amount) || 0) + (Number(tournament?.buyin_fee) || 0));
}

/** Tournaments a bundle can enter: open for registration and with a paid buy-in. */
export function bundleOpenTournaments(list) {
  return (Array.isArray(list) ? list : []).filter((t) => t && t.id
    && BUNDLE_OPEN_TOURNAMENT_STATUSES.includes(String(t.status || '').toLowerCase())
    && !(String(t.status || '').toLowerCase() === 'running' && t.late_reg_open === false)
    && tournamentBuyInTotal(t) > 0);
}

/**
 * Validates the optional bundle_addon request field.
 * Returns { ok: true, value: null } when absent.
 */
export function parseBundleAddon(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Invalid Bundle Add-On' };
  const kind = raw.kind;
  if (!BUNDLE_KINDS.includes(kind)) return { ok: false, error: 'Invalid Bundle Add-On' };
  const price = typeof raw.price === 'number' ? raw.price : (typeof raw.price === 'string' ? Number(raw.price) : NaN);
  if (!isMoney(price)) return { ok: false, error: 'Invalid Bundle Add-On Price' };
  if (kind === 'seat_time') {
    const minutes = raw.minutes;
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 100000) return { ok: false, error: 'Invalid Seat Time Package' };
    return { ok: true, value: { kind, minutes, price: roundMoney(price) } };
  }
  const tournamentId = typeof raw.tournament_id === 'string' ? raw.tournament_id.trim() : '';
  if (!UUID_RE.test(tournamentId)) return { ok: false, error: 'Select An Open Tournament' };
  return { ok: true, value: { kind, tournament_id: tournamentId.toLowerCase(), price: roundMoney(price) } };
}

/** Amount due for membership plus the optional add-on. */
export function bundleAmountDue(planPrice, addon) {
  return roundMoney(roundMoney(planPrice) + (addon ? roundMoney(addon.price) : 0));
}

function isoDateInPast(isoDate, todayKey) {
  return typeof isoDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(isoDate) && isoDate.slice(0, 10) < todayKey;
}

/**
 * Quick Renew compliance: an ID re-scan is needed only when the ID on file has
 * expired, or the club's current waiver version (desk_customization.id_security
 * .waiver_version) differs from the version the member signed
 * (commander_members.waiver_version) while the club requires a waiver.
 */
export function quickRenewCompliance({ member, idSecurity, todayKey }) {
  const idExpired = Boolean(member?.id_expiry) && isoDateInPast(String(member.id_expiry), todayKey);
  const waiverRequired = idSecurity?.require_waiver_on_enroll !== false;
  const clubVersion = String(idSecurity?.waiver_version || 'v1').trim() || 'v1';
  const signedVersion = member?.waiver_version ? String(member.waiver_version).trim() : '';
  const waiverOutdated = waiverRequired && signedVersion !== clubVersion;
  return {
    id_expired: idExpired,
    waiver_outdated: waiverOutdated,
    needs_rescan: idExpired || waiverOutdated,
    waiver_version: clubVersion,
    signed_waiver_version: signedVersion || null,
  };
}

export function normalizeIdToken(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** The request field for /api/members/enroll (display-only fields removed). */
export function toBundleAddonRequest(addon) {
  if (!addon || !BUNDLE_KINDS.includes(addon.kind)) return null;
  if (addon.kind === 'seat_time') return { kind: 'seat_time', minutes: addon.minutes, price: roundMoney(addon.price) };
  return { kind: 'tournament', tournament_id: addon.tournament_id, price: roundMoney(addon.price) };
}
