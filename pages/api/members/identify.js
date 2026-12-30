// Resolve a desk ID scan inside the authenticated venue. Document data belongs in
// the POST body, never in the URL or the result sent back to the scanner.
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';

const PUBLIC_FIELDS = 'id,first_name,last_name,member_number,membership_status,membership_tier,membership_expires,time_balance_minutes,comp_balance';
const COLUMNS = PUBLIC_FIELDS + ',id_number,id_state,date_of_birth';
const LIMIT = 50;
const CANDIDATES = 10;
const unavailable = 'Member Lookup Failed. Search The Directory Or Scan Again.';
const ambiguous = 'ID Match Needs Review. Search The Directory Before Adding A Member.';
const token = value => String(value || '').replace(/[\s-]+/g, '').toUpperCase();
const literal = value => value.replace(/[\\%_]/g, '\\$&');
const text = value => typeof value === 'string' ? value.trim() : '';
let db;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  if (!applyRateLimit(req, res, LIMITS.read)) return;
  try {
    const staff = await guardStaff(req, res);
    if (!staff || denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Member ID Lookup')) return;
    const venue = req.body?.venue_id ?? staff.venue_id;
    if (!venue) return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    if (denyCrossVenue(res, staff, { venue_id: venue }, 'Member')) return;
    const first = text(req.body?.first_name), last = text(req.body?.last_name);
    const doc = token(text(req.body?.id_number)), state = token(text(req.body?.id_state));
    const dob = text(req.body?.date_of_birth);
    if ((!doc && !(first && last)) || doc.length > 128 || first.length > 160 || last.length > 160 ||
        state.length > 32 || (dob && !/^\d{4}-\d{2}-\d{2}$/.test(dob))) {
      return res.status(400).json({ success: false, error: 'Scan A Complete ID Or Search The Directory' });
    }
    db ??= createClient();
    const candidates = () => db.from('commander_members').select(COLUMNS).neq('commander_unlisted', true).eq('venue_id', venue).limit(LIMIT + 1);
    const publicRow = row => Object.fromEntries(PUBLIC_FIELDS.split(',').map(field => [field, row[field]]));
    // The records that could be this person, for staff to choose from. Same
    // public fields as a match: never the ID number or date of birth.
    const review = (rows = []) => res.status(409).json({
      success: false, error: ambiguous, data: { candidates: rows.slice(0, CANDIDATES).map(publicRow) },
    });
    const respondWithMatch = row => res.status(200).json({ success: true, data: { member: row ? publicRow(row) : null } });
    if (doc) {
      // Legacy numbers include arbitrary spaces and dashes. Quote each character
      // for PostgreSQL's regexp and anchor both ends to match the whole number.
      const ignored = '[[:space:]-]*';
      const chars = Array.from(doc, ch => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const pattern = '^' + ignored + chars.join(ignored) + ignored + '$';
      const { data, error } = await candidates().filter('id_number', 'imatch', pattern);
      if (error || !Array.isArray(data)) throw new Error(unavailable);
      if (data.length > LIMIT) return review();
      const sameIssuer = data.filter(row => !state || !row.id_state || token(row.id_state) === state);
      if (sameIssuer.length > 1) return review(sameIssuer);
      if (sameIssuer.length === 1) {
        const row = sameIssuer[0];
        if (dob && row.date_of_birth && row.date_of_birth !== dob) return review([row]);
        const nameConflicts = first && last && row.first_name && row.last_name &&
          (text(row.first_name).toLowerCase() !== first.toLowerCase() ||
           text(row.last_name).toLowerCase() !== last.toLowerCase());
        const issuerConfirmed = state && token(row.id_state) === state;
        const birthConfirmed = dob && row.date_of_birth === dob;
        if (nameConflicts && !(issuerConfirmed && birthConfirmed)) return review([row]);
        return respondWithMatch(row);
      }
    }
    if (first && last) {
      const { data, error } = await candidates().ilike('first_name', literal(first)).ilike('last_name', literal(last));
      if (error || !Array.isArray(data)) throw new Error(unavailable);
      if (data.length > LIMIT) return review();
      const matching = data.filter(row => text(row.first_name).toLowerCase() === first.toLowerCase() &&
        text(row.last_name).toLowerCase() === last.toLowerCase() &&
        (!dob || !row.date_of_birth || row.date_of_birth === dob));
      if (matching.length) {
        const row = matching[0];
        // Never pick a namesake or turn conflicting information into a walk-in.
        if (matching.length > 1 || !dob || row.date_of_birth !== dob ||
            (doc && row.id_number && token(row.id_number) !== doc) ||
            (state && row.id_state && token(row.id_state) !== state)) return review(matching);
        return respondWithMatch(row);
      }
    }
    return respondWithMatch(null);
  } catch {
    console.error('[members/identify] Member lookup unavailable');
    return res.status(503).json({ success: false, error: unavailable });
  }
}
