/**
 * Member Import History And Undo
 * GET  /api/commander/members/import-history          recent imports, one row per import
 * POST /api/commander/members/import-history          { action: 'rollback', import_session_id, approver_pin }
 *
 * Manager-gated. Undo removes only members that import created and that have
 * not been used since: no activity row in any member_id table other than the
 * import's own opening-comp and starting-points rows, not edited by staff, not
 * linked to a player account, and never a banned or self-excluded record
 * (those are kept for compliance). Undo needs a second manager or owner PIN
 * (or the solo-owner exception), and works for 72 hours after the import.
 * Each member is removed with an optimistic check on its updated_at, so a
 * member edited while the undo runs is kept.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveApprovingStaff, refuseWithoutDualCustody } from '../../../src/lib/commander/dualCustody';
import { logAudit } from '../../../src/lib/commander/audit';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { runInBatches } from '../../../src/lib/commander/batchAsync';
import {
  IMPORT_ROLLBACK_ACTIVITY_TABLES,
  IMPORT_ROLLBACK_OWN_ROWS,
  IMPORT_ROLLBACK_WINDOW_HOURS,
  memberRowBlocksRollback,
  groupImportHistory,
} from '../../../src/lib/commander/memberImportRollback';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('members/import-history'));
  }
  return _supabase;
}

const SAFE_SESSION_RE = /^[A-Za-z0-9._:-]{8,120}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Members (of `ids`) that have at least one row in `table`, excluding the import's own rows. */
async function membersWithRows(table, ids, own = null) {
  const found = new Set();
  let remaining = [...ids];
  for (let round = 0; round < 50 && remaining.length > 0; round++) {
    let q = getSupabase().from(table).select('member_id').in('member_id', remaining);
    if (own) q = q.neq(own.column, own.value);
    const { data, error } = await q.limit(1000);
    if (error) throw new Error(`activity check failed on ${table}: ${error.message || error.code || 'error'}`);
    const rows = Array.isArray(data) ? data : [];
    for (const r of rows) if (r?.member_id) found.add(String(r.member_id));
    if (rows.length < 1000) break;
    remaining = remaining.filter((id) => !found.has(String(id)));
  }
  return found;
}

async function loadSessionLogs(venueId, sessionId) {
  const { data, error } = await getSupabase()
    .from('commander_system_log')
    .select('id, action, details, created_at, performed_by_name')
    .eq('venue_id', venueId)
    .in('action', ['members_csv_import_batch', 'members_csv_import_rollback'])
    .order('created_at', { ascending: false })
    .limit(1000);
  if (error) throw error;
  const rows = (Array.isArray(data) ? data : []).filter((r) => r?.details?.import_session_id === sessionId);
  return {
    batches: rows.filter((r) => r.action === 'members_csv_import_batch'),
    rollbacks: rows.filter((r) => r.action === 'members_csv_import_rollback'),
  };
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
    const input = (req.method === 'GET' ? req.query : req.body) || {};
    const staff = await guardManager(req, res, input.venue_id || null);
    if (!staff) return;
    res.setHeader('Cache-Control', 'private, no-store');
    if (input.venue_id && denyCrossVenue(res, staff, { venue_id: input.venue_id }, 'Venue')) return;
    const venueId = staff.venue_id ?? input.venue_id;
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Is Required' });

    if (req.method === 'GET') {
      const sinceIso = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
      const { data, error } = await getSupabase()
        .from('commander_system_log')
        .select('id, action, details, created_at, performed_by_name')
        .eq('venue_id', venueId)
        .in('action', ['members_csv_import_batch', 'members_csv_import_rollback'])
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: false })
        .limit(1000);
      if (error) {
        console.warn('[members/import-history] history read failed:', error.message || error);
        return res.status(503).json({ success: false, error: 'Import History Is Unavailable Right Now' });
      }
      const rows = Array.isArray(data) ? data : [];
      const imports = groupImportHistory(
        rows.filter((r) => r.action === 'members_csv_import_batch'),
        rows.filter((r) => r.action === 'members_csv_import_rollback'),
      ).slice(0, 50);
      return res.status(200).json({ success: true, data: { imports, rollback_window_hours: IMPORT_ROLLBACK_WINDOW_HOURS } });
    }

    if (input.action !== 'rollback') {
      return res.status(400).json({ success: false, error: 'Unknown Action' });
    }
    const sessionId = String(input.import_session_id || '').trim();
    if (!SAFE_SESSION_RE.test(sessionId)) {
      return res.status(400).json({ success: false, error: 'A Valid Import Session Is Required' });
    }

    let session;
    try {
      session = await loadSessionLogs(venueId, sessionId);
    } catch (logErr) {
      console.warn('[members/import-history] session read failed:', logErr?.message || logErr);
      return res.status(503).json({ success: false, error: 'Import History Is Unavailable Right Now' });
    }
    if (session.batches.length === 0) return res.status(404).json({ success: false, error: 'Import Not Found' });
    if (session.rollbacks.length > 0) return res.status(409).json({ success: false, code: 'ALREADY_UNDONE', error: 'This Import Was Already Undone' });
    const lastCommit = session.batches.reduce((max, r) => (String(r.created_at) > max ? String(r.created_at) : max), '');
    if ((Date.now() - Date.parse(lastCommit)) / 3600000 > IMPORT_ROLLBACK_WINDOW_HOURS) {
      return res.status(409).json({ success: false, code: 'UNDO_WINDOW_CLOSED', error: `Imports Can Only Be Undone Within ${IMPORT_ROLLBACK_WINDOW_HOURS} Hours` });
    }
    const createdIds = [...new Set(session.batches.flatMap((r) => (
      Array.isArray(r.details?.response_data?.created_member_ids) ? r.details.response_data.created_member_ids : []
    )).filter((id) => typeof id === 'string' && UUID_RE.test(id)))];
    if (createdIds.length === 0) return res.status(409).json({ success: false, error: 'This Import Did Not Create Any Members' });

    const resolved = await resolveApprovingStaff(req, staff);
    if (resolved.error) return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
    const approvalOut = {};
    if (await refuseWithoutDualCustody(getSupabase(), res, {
      venueId,
      amount: 0,
      actorStaff: resolved.staff,
      terminalStaff: staff,
      req,
      what: 'Undoing A Member Import',
      forceDualCustody: true,
      approvalOut,
    })) return;

    // Current member rows.
    const members = [];
    for (let i = 0; i < createdIds.length; i += 200) {
      const { data, error } = await getSupabase()
        .from('commander_members')
        .select('id, venue_id, user_id, membership_status, created_at, updated_at')
        .eq('venue_id', venueId)
        .in('id', createdIds.slice(i, i + 200));
      if (error) {
        console.warn('[members/import-history] member read failed:', error.message || error);
        return res.status(503).json({ success: false, error: 'Could Not Check The Imported Members' });
      }
      members.push(...(Array.isArray(data) ? data : []));
    }

    const kept = [];
    const candidates = [];
    const byId = new Map(members.map((m) => [String(m.id), m]));
    for (const id of createdIds) {
      const m = byId.get(String(id));
      if (!m) continue; // already gone
      const block = memberRowBlocksRollback(m);
      if (block) kept.push({ member_id: id, reason: block });
      else candidates.push(m);
    }

    // Activity anywhere means the member stays.
    const activeIds = new Set();
    try {
      const ids = candidates.map((m) => String(m.id));
      const checks = [
        ...IMPORT_ROLLBACK_ACTIVITY_TABLES.map((table) => ({ table, own: null })),
        ...Object.entries(IMPORT_ROLLBACK_OWN_ROWS).map(([table, own]) => ({ table, own })),
      ];
      for (let i = 0; i < ids.length; i += 100) {
        const slice = ids.slice(i, i + 100);
        await runInBatches(checks, 8, async ({ table, own }) => {
          for (const id of await membersWithRows(table, slice, own)) activeIds.add(id);
        });
      }
    } catch (actErr) {
      console.warn('[members/import-history] activity check failed:', actErr?.message || actErr);
      return res.status(503).json({ success: false, error: 'Could Not Confirm The Imported Members Are Unused. Nothing Was Removed.' });
    }

    const removed = [];
    await runInBatches(candidates, 10, async (m) => {
      if (activeIds.has(String(m.id))) {
        kept.push({ member_id: m.id, reason: 'Kept: Has Activity Since The Import' });
        return;
      }
      let del = getSupabase().from('commander_members').delete().eq('id', m.id).eq('venue_id', venueId);
      del = m.updated_at ? del.eq('updated_at', m.updated_at) : del.is('updated_at', null);
      const { data, error } = await del.select('id');
      if (error) {
        kept.push({ member_id: m.id, reason: 'Kept: Could Not Be Removed' });
        return;
      }
      if (Array.isArray(data) && data.length === 1) removed.push(m.id);
      else kept.push({ member_id: m.id, reason: 'Kept: Changed While The Undo Was Running' });
    });

    const approverId = approvalOut.approver_id || null;
    const { error: rbLogErr } = await getSupabase().from('commander_system_log').insert({
      venue_id: venueId,
      action: 'members_csv_import_rollback',
      performed_by: UUID_RE.test(String(staff.id || '')) ? staff.id : null,
      performed_by_name: staff.display_name || 'Manager',
      details: {
        import_session_id: sessionId,
        removed_count: removed.length,
        kept_count: kept.length,
        removed_member_ids: removed,
        approver_id: approverId,
        undone_at: new Date().toISOString(),
      },
    });
    if (rbLogErr) console.warn('[members/import-history] undo log write warning:', rbLogErr.message || rbLogErr);

    await logAudit({
      venueId,
      staffId: UUID_RE.test(String(staff.id || '')) ? staff.id : null,
      actorType: 'staff',
      action: 'member_import_rollback',
      actionCategory: normalizeAuditCategory('members'),
      targetType: 'venue',
      targetId: String(venueId),
      targetName: `Import ${sessionId}`,
      changes: { removed_count: removed.length, kept_count: kept.length },
      metadata: { import_session_id: sessionId, dual_custody_approver_id: approverId, actor_name: staff.display_name || null },
      req,
    }).catch((auditErr) => console.warn('[members/import-history] audit warning:', auditErr?.message || auditErr));

    return res.status(200).json({
      success: true,
      data: { removed_count: removed.length, kept_count: kept.length, kept: kept.slice(0, 200) },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[pages/api/members/import-history.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
