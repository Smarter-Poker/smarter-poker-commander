/**
 * Canonical Poker Near Me / Smarter.Poker public URL & QR/embed link builders
 * for Club Commander venues, live waitlists, and tournaments.
 *
 * Ensures every QR table tent, website embed, and outbound Commander link
 * uses consistent, URL-encoded paths and allowlisted attribution parameters.
 */

export const SMARTER_POKER_ORIGIN = 'https://smarter.poker';

function sanitizeRef(ref) {
  if (typeof ref !== 'string') return '';
  const cleaned = ref.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return cleaned;
}

function appendRef(url, ref) {
  const cleanRef = sanitizeRef(ref);
  if (!cleanRef) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}ref=${encodeURIComponent(cleanRef)}`;
}

function normalizeUrlOpts(refOrOpts, defaultRef, baseUrlArg) {
  if (refOrOpts && typeof refOrOpts === 'object') {
    return {
      ref: refOrOpts.ref !== undefined ? refOrOpts.ref : defaultRef,
      baseUrl: refOrOpts.baseUrl || baseUrlArg || SMARTER_POKER_ORIGIN,
      webcal: Boolean(refOrOpts.webcal),
    };
  }
  return {
    ref: refOrOpts !== undefined ? refOrOpts : defaultRef,
    baseUrl: baseUrlArg || SMARTER_POKER_ORIGIN,
    webcal: false,
  };
}

export function buildPnmVenueUrl(venueId, refOrOpts = '', baseUrl = SMARTER_POKER_ORIGIN) {
  if (venueId === null || venueId === undefined || String(venueId).trim() === '') return null;
  const opts = normalizeUrlOpts(refOrOpts, '', baseUrl);
  const base = String(opts.baseUrl || SMARTER_POKER_ORIGIN).replace(/\/+$/, '');
  const url = `${base}/hub/venues/${encodeURIComponent(String(venueId).trim())}`;
  return appendRef(url, opts.ref);
}

export function buildPnmWaitlistUrl(venueId, refOrOpts = 'qr_table', baseUrl = SMARTER_POKER_ORIGIN) {
  if (venueId === null || venueId === undefined || String(venueId).trim() === '') return null;
  const opts = normalizeUrlOpts(refOrOpts, 'qr_table', baseUrl);
  const base = String(opts.baseUrl || SMARTER_POKER_ORIGIN).replace(/\/+$/, '');
  const url = `${base}/hub/commander/waitlist/${encodeURIComponent(String(venueId).trim())}`;
  return appendRef(url, opts.ref);
}

export function buildPnmTournamentRegisterUrl(tournamentId, refOrOpts = 'qr_tournament', baseUrl = SMARTER_POKER_ORIGIN) {
  if (tournamentId === null || tournamentId === undefined || String(tournamentId).trim() === '') return null;
  const opts = normalizeUrlOpts(refOrOpts, 'qr_tournament', baseUrl);
  const base = String(opts.baseUrl || SMARTER_POKER_ORIGIN).replace(/\/+$/, '');
  const url = `${base}/hub/commander/tournament/${encodeURIComponent(String(tournamentId).trim())}/register`;
  return appendRef(url, opts.ref);
}

export function buildPnmTournamentClockUrl(tournamentId, refOrOpts = 'qr_clock', baseUrl = SMARTER_POKER_ORIGIN) {
  if (tournamentId === null || tournamentId === undefined || String(tournamentId).trim() === '') return null;
  const opts = normalizeUrlOpts(refOrOpts, 'qr_clock', baseUrl);
  const base = String(opts.baseUrl || SMARTER_POKER_ORIGIN).replace(/\/+$/, '');
  const url = `${base}/hub/commander/tournament/${encodeURIComponent(String(tournamentId).trim())}/clock`;
  return appendRef(url, opts.ref);
}

export function buildPnmCalendarFeedUrl(venueId, optsOrBaseUrl = SMARTER_POKER_ORIGIN) {
  if (venueId === null || venueId === undefined || String(venueId).trim() === '') return null;
  const opts = typeof optsOrBaseUrl === 'object' && optsOrBaseUrl !== null
    ? { baseUrl: optsOrBaseUrl.baseUrl || SMARTER_POKER_ORIGIN, webcal: Boolean(optsOrBaseUrl.webcal) }
    : { baseUrl: optsOrBaseUrl || SMARTER_POKER_ORIGIN, webcal: false };
  let base = String(opts.baseUrl || SMARTER_POKER_ORIGIN).replace(/\/+$/, '');
  if (opts.webcal) {
    base = base.replace(/^https?:\/\//i, 'webcal://');
  }
  return `${base}/api/commander/public/calendar-feed?venue_id=${encodeURIComponent(String(venueId).trim())}`;
}
