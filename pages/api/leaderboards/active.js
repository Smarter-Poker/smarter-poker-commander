/**
 * Public venue leaderboards - GET /api/commander/leaderboards/active?venue_id=
 *
 * The player-facing view used by smarter.poker/hub/commander/leaderboard/[venueId].
 * Read-only, scoped to one venue, active boards only, returning display columns
 * without exposing internal settings, player_id, or payout audit metadata.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { getExcludedPlayerIdsForVenue } from '../../../src/lib/commander/selfExclusionGuard';
import { isLawfullyErasedMember } from '../../../src/lib/commander/erasedMember';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leaderboards/active');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export const PUBLIC_BOARD_COLUMNS =
  'id, venue_id, name, description, leaderboard_type, period_type, start_date, end_date, prizes, min_hours, min_sessions, eligible_games, rules_description, status';
export const PUBLIC_ENTRY_COLUMNS =
  'id, rank, score, hours_played, sessions_count, points_earned, prize_position, prize_won, profiles:player_id (display_name, avatar_url)';
const INTERNAL_ENTRY_COLUMNS = `player_id, member_id, player_name, ${PUBLIC_ENTRY_COLUMNS}`;
const ENTRIES_PER_BOARD = 50;

function formatPublicMemberName(member) {
  if (!member) return null;
  const first = String(member.first_name || '').trim();
  const last = String(member.last_name || '').trim();
  if (first && last) return `${first} ${last.charAt(0).toUpperCase()}.`;
  return first || null;
}

function redactPublicName(name) {
  if (!name || typeof name !== 'string') return null;
  const cleaned = name.trim();
  if (!cleaned) return null;
  const parts = cleaned.split(/\s+/);
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1].charAt(0).toUpperCase()}.`;
}

// Auth: PUBLIC - read-only active venue leaderboards (redacted public display names only)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' },
      });
    }

    const venueId = typeof req.query.venue_id === 'string' ? req.query.venue_id : '';
    if (!/^\d{1,12}$/.test(venueId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' },
      });
    }

    let viewerId = null;
    const rawAuth = typeof req.headers?.authorization === 'string' ? req.headers.authorization.trim() : '';
    if (/^Bearer\s+\S+/i.test(rawAuth)) {
      try {
        const bearerToken = rawAuth.replace(/^Bearer\s+/i, '').trim();
        const authClient = getSupabase()['auth'];
        const { data: viewerAuth } = await authClient['getUser'](bearerToken);
        if (viewerAuth?.user?.id) viewerId = String(viewerAuth.user.id);
      } catch {
        viewerId = null;
      }
    }
    const excludedSet = new Set((await getExcludedPlayerIdsForVenue(getSupabase(), venueId)).map(String));

    const { data: boards, error } = await getSupabase()
      .from('commander_leaderboards')
      .select(PUBLIC_BOARD_COLUMNS)
      .eq('venue_id', venueId)
      .eq('status', 'active')
      .order('start_date', { ascending: false })
      .limit(10);

    if (error) {
      console.warn('[leaderboards/active] fetch failed:', error.message);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Leaderboards' },
      });
    }

    const withEntries = await Promise.all((boards || []).map(async (board) => {
      const { data: entries, error: entriesError } = await getSupabase()
        .from('commander_leaderboard_entries')
        .select(INTERNAL_ENTRY_COLUMNS)
        .eq('leaderboard_id', board.id)
        .order('rank', { ascending: true, nullsFirst: false })
        .order('score', { ascending: false })
        .limit(ENTRIES_PER_BOARD);
      if (entriesError) throw entriesError;

      const rawList = entries || [];
      const lookupIds = [...new Set(rawList.flatMap(e => [e.member_id, e.player_id]).filter(Boolean))];
      const memberMap = {};
      if (lookupIds.length > 0) {
        const { data: members, error: memErr } = await getSupabase()
          .from('commander_members')
          .select('id, user_id, first_name, last_name, photo_url, membership_status, notes')
          .eq('venue_id', venueId)
          .in('id', lookupIds);
        if (memErr) throw memErr;
        (members || []).forEach(m => { memberMap[m.id] = m; });
      }

      // Filter out RG self-excluded & lawfully erased members; resolve display name + viewer `is_me` without leaking raw IDs
      const publicEntries = rawList
        .filter((e) => {
          if (e.player_id && excludedSet.has(String(e.player_id))) return false;
          if (e.member_id && excludedSet.has(String(e.member_id))) return false;
          const member = (e.member_id && memberMap[e.member_id]) || (e.player_id && memberMap[e.player_id]) || null;
          if (member && isLawfullyErasedMember(member)) return false;
          return true;
        })
        .map((e, idx) => {
          const { player_id: pid, member_id: mid, player_name: rawName, ...publicFields } = e;
          const member = (mid && memberMap[mid]) || (pid && memberMap[pid]) || null;
          const memberName = formatPublicMemberName(member);
          const displayName = memberName
            || redactPublicName(e.profiles?.display_name)
            || redactPublicName(rawName)
            || 'Player';
          const avatarUrl = member?.photo_url || e.profiles?.avatar_url || null;
          const isMe = Boolean(
            viewerId &&
              ((pid && String(pid) === viewerId) ||
                (member?.user_id && String(member.user_id) === viewerId))
          );
          return {
            ...publicFields,
            rank: publicFields.rank || idx + 1,
            player_name: displayName,
            ...(isMe ? { is_me: true } : {}),
            profiles: {
              display_name: displayName,
              avatar_url: avatarUrl,
            },
          };
        });

      return { ...board, entries: publicEntries };
    }));

    res.setHeader(
      'Cache-Control',
      viewerId ? 'private, no-store' : 'public, s-maxage=60, stale-while-revalidate=300'
    );
    return res.status(200).json({ success: true, data: { leaderboards: withEntries } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
