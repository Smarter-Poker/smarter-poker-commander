/**
 * Currency Transaction Report (CTR) filing tracker.
 *
 * GET  /api/commander/reports/ctr-filings?venue_id=...&status=open|overdue|filed|all
 *      Lists the venue's CTR records (default: open, which includes overdue).
 *      A CTR is due 15 days after its business day (31 CFR 1010.306(a)(1)).
 * POST /api/commander/reports/ctr-filings
 *      { venue_id, id, bsa_id, notes? } records that the CTR was filed with
 *      FinCEN. A record is filed once; a filed record cannot be changed.
 *
 * Records are created by GET /api/commander/reports/title31 when a player's
 * cash in or cash out for the day is more than $10,000.
 *
 * Auth: manager session, own venue only. private, no-store.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { shapeCtrFiling } from './title31';

const STATUSES = ['open', 'overdue', 'filed', 'all'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BSA_ID_RE = /^[A-Za-z0-9-]{1,40}$/;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/ctr-filings');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** Validate a filing body. Returns { value } or { error }. */
export function parseCtrFilingBody(body) {
  const b = body && typeof body === 'object' ? body : {};
  const id = typeof b.id === 'string' ? b.id.trim() : '';
  if (!UUID_RE.test(id)) return { error: 'A CTR Record Is Required' };
  const bsaId = typeof b.bsa_id === 'string' ? b.bsa_id.trim() : '';
  if (!BSA_ID_RE.test(bsaId)) return { error: 'Enter The BSA ID FinCEN Gave The Filed Report' };
  const notes = typeof b.notes === 'string' ? b.notes.trim() : '';
  if (notes.length > 1000) return { error: 'Notes Must Be 1,000 Characters Or Fewer' };
  return { value: { id, bsaId, notes } };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardManager(req, res);
    if (!staff) return;

    const venueId = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id;
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'CTR Filings')) return;

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);

    if (req.method === 'GET') {
      const status = typeof req.query?.status === 'string' ? req.query.status : 'open';
      if (!STATUSES.includes(status)) return res.status(400).json({ success: false, error: 'Invalid Status' });
      let query = supabase
        .from('commander_ctr_filings')
        .select('id, business_date, player_key, player_name, total_cash_in, total_cash_out, due_date, filed_at, filed_by_name, bsa_id, notes')
        .eq('venue_id', venueId);
      if (status === 'open') query = query.is('filed_at', null);
      if (status === 'overdue') query = query.is('filed_at', null).lt('due_date', todayKey);
      if (status === 'filed') query = query.not('filed_at', 'is', null);
      const { data, error } = await query.order('due_date', { ascending: true }).limit(500);
      if (error) throw error;
      const filings = (Array.isArray(data) ? data : []).map((r) => shapeCtrFiling(r, todayKey)).filter(Boolean);
      return res.status(200).json({
        success: true,
        data: {
          business_today: todayKey,
          status,
          open_count: filings.filter((f) => f.status !== 'filed').length,
          overdue_count: filings.filter((f) => f.status === 'overdue').length,
          filings,
        },
      });
    }

    const parsed = parseCtrFilingBody(req.body);
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const { id, bsaId, notes } = parsed.value;
    const { data, error } = await supabase.rpc('commander_record_ctr_filing', {
      p_venue_id: Number(venueId),
      p_filing_id: id,
      p_bsa_id: bsaId,
      p_notes: notes || null,
      p_filed_by: staff.id != null ? String(staff.id) : null,
      p_filed_by_name: staff.display_name || staff.name || null,
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.id) {
      return res.status(409).json({ success: false, error: 'This CTR Is Already Filed Or Is Not At This Venue' });
    }
    await recordStaffAction({
      staff,
      req,
      category: 'admin',
      action: 'ctr_filed',
      targetType: 'commander_ctr_filings',
      targetId: row.id,
      targetName: row.player_name,
      changes: { bsa_id: row.bsa_id, business_date: row.business_date },
      message: `CTR Filed: ${row.player_name}`,
      detail: `Business Day ${row.business_date}, BSA ID ${row.bsa_id}`,
    });
    return res.status(200).json({ success: true, data: { filing: shapeCtrFiling(row, todayKey) } });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* non-fatal */ }
    console.warn('[API Error /reports/ctr-filings]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'CTR Filings Unavailable' });
    }
  }
}
