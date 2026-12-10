/**
 * Table Rule Tags API
 * GET   /api/commander/tables/tags?venue_id=...(&table_id=...)
 * PATCH /api/commander/tables/tags
 *   Body: { venue_id, table_id, tags: string[] }
 *
 * Persists curated + custom unconstrained poker-room rule tags
 * (Bomb Pot, Double Board, Mississippi Straddle, Stand-Up, 7-2, Stream, etc.)
 * into `commander_tables.features` and active `commander_games.settings.rule_tags`.
 *
 * Auth: STAFF (`guardStaff` + `denyCrossVenue`)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  CURATED_TABLE_RULE_TAGS,
  extractTableRuleTags,
  mergeTagsIntoFeatures,
  mergeTagsIntoGameSettings,
  normalizeRuleTagList,
} from '../../../src/lib/commander/tableRuleTags';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tables/tags');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'PATCH' || req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const requestedVenueId = req.method === 'GET' ? req.query.venue_id : body.venue_id;
    const venueId = requestedVenueId || (staff && staff !== true ? staff.venue_id : null);
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Table Rule Tags')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const tableId = req.query.table_id ? String(req.query.table_id) : null;
      let q = supabase
        .from('commander_tables')
        .select('id, venue_id, table_number, table_name, game_type, stakes, status, features, current_game_id')
        .eq('venue_id', venueId)
        .order('table_number', { ascending: true })
        .limit(120);
      if (tableId) q = q.eq('id', tableId);

      const { data: tables, error: tErr } = await q;
      if (tErr) throw tErr;

      const { data: games, error: gamesErr } = await supabase
        .from('commander_games')
        .select('id, table_id, is_must_move, settings, status')
        .eq('venue_id', venueId)
        .in('status', ['waiting', 'running'])
        .limit(120);
      if (gamesErr) {
        console.warn('[tables/tags] games lookup warning:', gamesErr.message || gamesErr);
      }

      const gameById = new Map();
      const gameByTable = new Map();
      for (const g of games || []) {
        if (g.id) gameById.set(String(g.id), g);
        if (g.table_id) gameByTable.set(String(g.table_id), g);
      }

      const items = (tables || []).map((t) => {
        const g = (t.current_game_id && gameById.get(String(t.current_game_id))) || gameByTable.get(String(t.id)) || null;
        return {
          table_id: t.id,
          table_number: t.table_number,
          table_name: t.table_name,
          game_type: t.game_type,
          stakes: t.stakes,
          status: t.status,
          tags: extractTableRuleTags(t, g),
        };
      });

      return res.status(200).json({
        success: true,
        data: {
          catalog: CURATED_TABLE_RULE_TAGS,
          tables: items,
        },
      });
    }

    // PATCH / POST: update table rule tags
    // 2026-12-10 route audit (CMD-F): changing a table's rule tags (they are
    // written into the table and its running game) stopped at a staff
    // session. The tag drawer sits on Tables (Manage Games) and the waitlist
    // desk (Manage Waitlist). Reading the tags is unchanged.
    if (denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Changing Table Rule Tags')) return;

    const tableId = body.table_id;
    const rawTags = Array.isArray(body.tags) ? body.tags : [];
    if (!tableId) {
      return res.status(400).json({ success: false, error: 'Table ID Is Required' });
    }

    const { data: table, error: fetchErr } = await supabase
      .from('commander_tables')
      .select('id, venue_id, table_number, features, current_game_id')
      .eq('id', tableId)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!table) {
      return res.status(404).json({ success: false, error: 'Table Not Found' });
    }
    if (denyCrossVenue(res, staff, table, 'Table')) return;

    const normalizedTags = normalizeRuleTagList(rawTags);
    const updatedFeatures = mergeTagsIntoFeatures(table.features, normalizedTags);

    const { error: updateErr } = await supabase
      .from('commander_tables')
      .update({ features: updatedFeatures })
      .eq('id', table.id)
      .eq('venue_id', table.venue_id);

    if (updateErr) throw updateErr;

    // Mirror onto active game settings if a live game is running on this table
    if (table.current_game_id) {
      const { data: activeGame, error: activeGameErr } = await supabase
        .from('commander_games')
        .select('id, venue_id, settings')
        .eq('id', table.current_game_id)
        .eq('venue_id', table.venue_id)
        .maybeSingle();
      if (activeGameErr) {
        console.warn('[tables/tags] active game lookup warning:', activeGameErr.message || activeGameErr);
      }

      if (activeGame) {
        const updatedSettings = mergeTagsIntoGameSettings(activeGame.settings, normalizedTags);
        noteWrite(await supabase
          .from('commander_games')
          .update({ settings: updatedSettings })
          .eq('id', activeGame.id)
          .eq('venue_id', table.venue_id), 'tables/tags:commander_games.update');
      }
    }

    // Best-effort audit log
    try {
      noteWrite(await supabase.from('commander_audit_logs').insert({
        venue_id: table.venue_id,
        action: 'table_rule_tags_updated',
        action_category: 'table',
        target_type: 'commander_tables',
        target_id: String(table.id),
        actor_type: 'staff',
        actor_name: (staff && staff !== true && staff.display_name) || 'Floor Staff',
        metadata: {
          table_number: table.table_number,
          rule_tags: normalizedTags.map((t) => t.label),
        },
      }), 'tables/tags:commander_audit_logs.insert');
    } catch { /* audit log non-fatal */ }

    return res.status(200).json({
      success: true,
      data: {
        table_id: table.id,
        table_number: table.table_number,
        tags: normalizedTags,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* non-fatal */ }
    console.warn('[API Error /tables/tags]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Failed To Update Table Rule Tags' });
    }
  }
}
