/**
 * Member Merge Plan (read only)
 * GET /api/commander/members/merge-plan?venue_id=&keep=<uuid>&merge=<uuid>
 *
 * Managers only (owner, manager, admin), this venue only. Shows, without
 * writing anything, what merging member `merge` into member `keep` would move:
 * every table and column in src/lib/commander/memberMergeInventory.js with the
 * number of rows pointing at each member, and the refusals that would stop the
 * merge. The merge itself must be one database function (one transaction);
 * this route never performs it.
 *
 * Response data:
 *   keep, merge: member summaries (memberRowFor-filtered, ID number masked)
 *   references[]: { table, column, kind, label, on_collision,
 *                   in_merge_function, merge_count, keep_count, available }
 *     available false: the count could not be read (table missing, or a read
 *     error); the count is null, never a guessed 0.
 *   rows_to_move: sum of merge_count over available references
 *   unavailable: number of references whose count could not be read
 *   blockers[]: { code, message }  (MERGE_REFUSALS)
 *   action: { name: 'merge_members', ready: false }  the slot for the merge
 *     action; ready becomes true only when the merge function route exists.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { UUID_RE } from '../../../src/lib/commander/memberQrLookup';
import { isErasedMember, duplicateMemberView } from '../../../src/lib/commander/memberDuplicates';
import {
  MEMBER_REFERENCE_INVENTORY,
  MERGE_REFUSALS,
  ACTIVE_TABLE_SESSION_STATUSES,
  LIVE_TOURNAMENT_ENTRY_STATUSES,
  applyReferenceFilter,
} from '../../../src/lib/commander/memberMergeInventory';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/merge-plan');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function one(value) {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === 'string' ? v.trim() : '';
}

/** Count the rows of one inventory entry pointing at one member. */
export async function countReference(client, entry, memberId, venueId) {
  try {
    let query;
    if (entry.venue_column === 'tournament') {
      query = client
        .from(entry.table)
        .select('id, commander_tournaments!inner(venue_id)', { count: 'exact', head: true })
        .eq('commander_tournaments.venue_id', venueId);
    } else {
      query = client.from(entry.table).select('*', { count: 'exact', head: true });
      if (entry.venue_column) query = query.eq(entry.venue_column, venueId);
    }
    query = applyReferenceFilter(query, entry, memberId);
    const { count, error } = await query;
    if (error) return { count: null, error };
    return { count: Number(count) || 0, error: null };
  } catch (error) {
    return { count: null, error };
  }
}

async function countWhere(client, table, build) {
  try {
    const { count, error } = await build(client.from(table).select('*', { count: 'exact', head: true }));
    return error ? null : Number(count) || 0;
  } catch {
    return null;
  }
}

/** Refusals that apply to this pair, from the two rows and two live-state reads. */
export async function findBlockers(client, keep, merge, venueId) {
  const blockers = [];
  if (isErasedMember(keep) || isErasedMember(merge)) {
    blockers.push({ code: 'ERASED', message: MERGE_REFUSALS.ERASED });
  }
  if (keep.user_id && merge.user_id && String(keep.user_id) !== String(merge.user_id)) {
    blockers.push({ code: 'DIFFERENT_ACCOUNTS', message: MERGE_REFUSALS.DIFFERENT_ACCOUNTS });
  }
  const seated = await Promise.all([keep.id, merge.id].map((id) => countWhere(client, 'commander_table_sessions', (q) => q
    .eq('venue_id', venueId)
    .eq('member_id', id)
    .in('status', ACTIVE_TABLE_SESSION_STATUSES))));
  if (seated[0] > 0 && seated[1] > 0) {
    blockers.push({ code: 'BOTH_SEATED', message: MERGE_REFUSALS.BOTH_SEATED });
  }
  // Same live tournament: the live-identity unique index would refuse the
  // moved entry, so the merge must stop before it starts.
  try {
    const { data, error } = await client
      .from('commander_tournament_entries')
      .select('tournament_id, player_id, metadata, status, commander_tournaments!inner(venue_id)')
      .eq('commander_tournaments.venue_id', venueId)
      .in('status', LIVE_TOURNAMENT_ENTRY_STATUSES)
      .or([keep.id, merge.id, keep.user_id, merge.user_id]
        .filter(Boolean)
        .map((v) => `player_id.eq.${v}`)
        .concat([`metadata->>member_id.eq.${keep.id}`, `metadata->>member_id.eq.${merge.id}`])
        .join(','))
      .limit(500);
    if (!error && Array.isArray(data)) {
      const owner = (row) => {
        const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
        const ids = [row.player_id, meta.member_id].filter(Boolean).map(String);
        const k = ids.includes(String(keep.id)) || (keep.user_id && ids.includes(String(keep.user_id)));
        const m = ids.includes(String(merge.id)) || (merge.user_id && ids.includes(String(merge.user_id)));
        return { k, m };
      };
      const keepT = new Set();
      const mergeT = new Set();
      for (const row of data) {
        const o = owner(row);
        if (o.k) keepT.add(String(row.tournament_id));
        if (o.m) mergeT.add(String(row.tournament_id));
      }
      if ([...mergeT].some((t) => keepT.has(t))) {
        blockers.push({ code: 'BOTH_IN_SAME_LIVE_TOURNAMENT', message: MERGE_REFUSALS.BOTH_IN_SAME_LIVE_TOURNAMENT });
      }
    } else if (error) {
      blockers.push({ code: 'LIVE_STATE_UNKNOWN', message: 'Could Not Check Live Tournament Entries. Review Before Merging.' });
    }
  } catch {
    blockers.push({ code: 'LIVE_STATE_UNKNOWN', message: 'Could Not Check Live Tournament Entries. Review Before Merging.' });
  }
  if (seated.some((n) => n === null)) {
    blockers.push({ code: 'LIVE_STATE_UNKNOWN', message: 'Could Not Check Active Table Sessions. Review Before Merging.' });
  }
  return blockers;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Member Merge Review')) return;

    const venueId = req.query.venue_id ?? staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const keepId = one(req.query.keep);
    const mergeId = one(req.query.merge);
    if (!UUID_RE.test(keepId) || !UUID_RE.test(mergeId)) {
      return res.status(400).json({ success: false, error: 'Choose The Member To Keep And The Member To Merge' });
    }
    if (keepId.toLowerCase() === mergeId.toLowerCase()) {
      return res.status(400).json({ success: false, code: 'SAME_MEMBER', error: MERGE_REFUSALS.SAME_MEMBER });
    }

    const client = getSupabase();
    const { data: rows, error: rowsErr } = await client
      .from('commander_members')
      .select('*')
      .in('id', [keepId, mergeId]);
    if (rowsErr) {
      console.warn('[members/merge-plan] member read failed:', rowsErr.message || rowsErr);
      return res.status(503).json({ success: false, error: 'Could Not Read The Two Members. Please Try Again.' });
    }
    const keep = (rows || []).find((r) => String(r.id).toLowerCase() === keepId.toLowerCase());
    const merge = (rows || []).find((r) => String(r.id).toLowerCase() === mergeId.toLowerCase());
    // A member of another venue is reported exactly like a missing one.
    if (!keep || !merge || String(keep.venue_id) !== String(venueId) || String(merge.venue_id) !== String(venueId)) {
      return res.status(404).json({ success: false, code: 'NOT_IN_VENUE', error: MERGE_REFUSALS.NOT_IN_VENUE });
    }

    const counted = await Promise.all(MEMBER_REFERENCE_INVENTORY.map(async (entry) => {
      const [m, k] = await Promise.all([
        countReference(client, entry, merge.id, venueId),
        countReference(client, entry, keep.id, venueId),
      ]);
      const available = m.error === null && k.error === null;
      return {
        table: entry.table,
        column: entry.column,
        kind: entry.kind,
        label: entry.label,
        on_collision: entry.on_collision,
        in_merge_function: entry.in_merge_function,
        merge_count: available ? m.count : null,
        keep_count: available ? k.count : null,
        available,
      };
    }));
    const blockers = await findBlockers(client, keep, merge, venueId);

    return res.status(200).json({
      success: true,
      data: {
        keep: duplicateMemberView(staff, keep),
        merge: duplicateMemberView(staff, merge),
        references: counted,
        rows_to_move: counted.reduce((sum, r) => sum + (r.available ? r.merge_count : 0), 0),
        unavailable: counted.filter((r) => !r.available).length,
        blockers,
        action: { name: 'merge_members', ready: false },
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[members/merge-plan] error:', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
