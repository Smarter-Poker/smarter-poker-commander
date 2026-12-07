/**
 * Public Waitlist Join API - POST /api/commander/waitlist/public-join
 * Allows authenticated players to add themselves to a venue waitlist via web.
 * Sets signup_method = 'web' automatically.
 *
 * Auth: Verifies Supabase JWT from Authorization header (Bearer token).
 * Does NOT require staff auth - only a valid logged-in user.
 *
 * Also: cleans up expired web entries (>1 hour, not checked in) on each call.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { captureException } from '../../../src/lib/commander/errorMonitoring';
import { checkPlayerSelfExclusion } from '../../../src/lib/commander/selfExclusionGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { signWaitlistSelfToken } from '../../../src/lib/commander/auth';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { estimateWaitMinutes, venueMinutesPerPosition } from '../../../src/lib/commander/waitEstimate';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Anon client for JWT verification
const supabaseAnon = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
);

const WEB_EXPIRY_MINUTES = 60; // Default remote call-in window (overridden by venue call_timeout_minutes)
const MAX_MULTI_GAME_BATCH = 5;

export function normalizePublicJoinGames(body = {}) {
    const rawGames = Array.isArray(body.games) ? body.games : null;
    if (rawGames && rawGames.length > 0) {
        const seen = new Set();
        const out = [];
        for (const item of rawGames) {
            if (!item || typeof item !== 'object') continue;
            const gt = String(item.game_type || '').trim().toLowerCase();
            const st = String(item.stakes || '').trim();
            if (!gt || !st) continue;
            const key = `${gt}|${normalizeStakes(st)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ game_type: gt, stakes: st });
            if (out.length >= MAX_MULTI_GAME_BATCH) break;
        }
        return out;
    }
    const gt = String(body.game_type || '').trim().toLowerCase();
    const st = String(body.stakes || '').trim();
    return gt && st ? [{ game_type: gt, stakes: st }] : [];
}

function normalizeStakes(stakes) {
    return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

      if (req.method !== 'POST') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      // ═══ Auth: Extract and verify JWT from Authorization header ═══
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
          return res.status(401).json({
              success: false,
              error: { code: 'AUTH_REQUIRED', message: 'Please Sign In To Join The Waitlist' }
          });
      }

      const token = authHeader.replace('Bearer ', '').trim();

      // Try to parse the token - it might be a raw JWT or a JSON object with access_token
      let accessToken = token;
      try {
          const parsed = JSON.parse(token);
          if (parsed.access_token) accessToken = parsed.access_token;
      } catch { /* token is already a raw JWT */ }

      // Verify the user with Supabase
      const { data: authData, error: authError } = await supabaseAnon.auth.getUser(accessToken);
      const user = authData?.user;

      if (authError || !user) {
          return res.status(401).json({
              success: false,
              error: { code: 'AUTH_REQUIRED', message: 'Please Sign In To Join The Waitlist' }
          });
      }

      try {
          const { venue_id, player_phone, player_name } = req.body || {};
          const requestedGames = normalizePublicJoinGames(req.body || {});

          // Validation
          if (!venue_id || requestedGames.length === 0) {
              return res.status(400).json({
                  success: false,
                  error: { code: 'VALIDATION_ERROR', message: 'Venue ID, Game Type, And Stakes Are Required' }
              });
          }

          // Verify venue exists and has Commander enabled
          const [{ data: venue, error: venueError }, { data: venueSettings, error: venueSettingsError }] = await Promise.all([
              getSupabase()
                  .from('poker_venues')
                  .select('id, commander_enabled, name')
                  .eq('id', venue_id)
                  .maybeSingle(),
              getSupabase()
                  .from('commander_venue_settings')
                  .select('call_timeout_minutes')
                  .eq('venue_id', venue_id)
                  .maybeSingle(),
          ]);
          if (venueSettingsError) {
              console.warn('[waitlist/public-join] venue settings lookup warning:', venueSettingsError.message || venueSettingsError);
          }

          const callInWindowMinutes = Math.min(
              180,
              Math.max(15, Number(venueSettings?.call_timeout_minutes) || WEB_EXPIRY_MINUTES)
          );

          if (venueError || !venue) {
              return res.status(404).json({
                  success: false,
                  error: { code: 'NOT_FOUND', message: 'Venue Not Found' }
              });
          }

          if (!venue.commander_enabled) {
              return res.status(400).json({
                  success: false,
                  error: { code: 'VENUE_NOT_COMMANDER', message: 'Venue Is Not Using Commander' }
              });
          }

          // ═══ Auto-delete expired web entries (> callInWindowMinutes, not checked in) ═══
          try {
              const expiryTime = new Date(Date.now() - callInWindowMinutes * 60 * 1000).toISOString();
              const { error: cleanupErr } = await getSupabase()
                  .from('commander_waitlist')
                  .delete()
                  .eq('venue_id', venue_id)
                  .eq('signup_method', 'web')
                  .eq('status', 'waiting')
                  .is('checked_in_at', null)
                  .lt('created_at', expiryTime);
              if (cleanupErr) console.warn('Waitlist cleanup warning:', cleanupErr?.message || cleanupErr);
          } catch (cleanupErr) {
              console.warn('Waitlist cleanup warning:', cleanupErr);
          }

          // Get player's display name and phone from profile
          const { data: profile, error: profileErr } = await getSupabase()
              .from('profiles')
              .select('display_name, full_name, phone')
              .eq('id', user.id)
              .maybeSingle();
          if (profileErr) console.warn('Public waitlist profile lookup warning:', profileErr?.message || profileErr);

          const playerName = player_name || profile?.display_name || profile?.full_name || user.email?.split('@')[0] || 'Web Player';
          const playerPhone = player_phone || profile?.phone || user.phone || null;

          // Responsible-gaming self-exclusion enforcement before adding to any list
          const excl = await checkPlayerSelfExclusion(getSupabase(), {
              venueId: venue_id,
              playerId: user.id,
              playerPhone,
              playerEmail: user.email || null,
          });
          if (excl && excl.excluded) {
              return res.status(403).json({
                  success: false,
                  error: { code: 'SELF_EXCLUDED', message: excl.reason || 'Player Is Currently Self-Excluded' }
              });
          }

          // Fetch existing active waitlist rows for this player at this venue once
          const { data: existingRows, error: existingErr } = await getSupabase()
              .from('commander_waitlist')
              .select('id, game_type, stakes')
              .eq('venue_id', venue_id)
              .eq('player_id', user.id)
              .in('status', ['waiting', 'called']);

          if (existingErr) {
              console.warn('Public waitlist duplicate check error:', existingErr);
              return res.status(500).json({
                  success: false,
                  error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Waitlist Status' }
              });
          }

          const joinedEntries = [];
          const skippedDuplicates = [];
          const callInExpiresAt = new Date(Date.now() + callInWindowMinutes * 60 * 1000).toISOString();

          for (const target of requestedGames) {
              const { game_type, stakes } = target;
              const normTargetStakes = normalizeStakes(stakes);
              const existing = (existingRows || []).find(
                  (r) =>
                      String(r.game_type || '').toLowerCase() === game_type &&
                      normalizeStakes(r.stakes) === normTargetStakes
              );
              if (existing) {
                  skippedDuplicates.push({ game_type, stakes, existing_id: existing.id });
                  continue;
              }

              const [{ data: positionResult, error: positionError }, { data: sameGameRows, error: sameGameErr }] = await Promise.all([
                  getSupabase().rpc('get_next_waitlist_position', {
                      p_venue_id: venue_id,
                      p_game_type: game_type,
                      p_stakes: stakes
                  }),
                  getSupabase()
                      .from('commander_waitlist')
                      .select('position, stakes')
                      .eq('venue_id', venue_id)
                      .ilike('game_type', game_type)
                      .in('status', ['waiting', 'called'])
              ]);

              const rpcPos = (!positionError && Number.isFinite(Number(positionResult)) && Number(positionResult) > 0)
                  ? Number(positionResult)
                  : 1;
              let normNextPos = 1;
              if (sameGameErr) {
                  console.warn('Public waitlist position scan warning:', sameGameErr?.message || sameGameErr);
              } else {
                  const matchedList = (sameGameRows || []).filter(r => normalizeStakes(r.stakes) === normTargetStakes);
                  if (matchedList.length > 0) {
                      normNextPos = Math.max(...matchedList.map(r => Number(r.position) || 0)) + 1;
                  }
              }
              const position = Math.max(rpcPos, normNextPos);
              const estimated_wait_minutes = estimateWaitMinutes(
                  position,
                  await venueMinutesPerPosition(getSupabase(), venue_id, { gameType: game_type })
              );

              const { data: venueGames, error: gamesErr } = await getSupabase()
                  .from('commander_games')
                  .select('id, stakes')
                  .eq('venue_id', venue_id)
                  .ilike('game_type', game_type)
                  .in('status', ['waiting', 'running'])
                  .order('created_at', { ascending: true });
              if (gamesErr) console.warn('Public waitlist active game lookup warning:', gamesErr?.message || gamesErr);

              const activeGame = (venueGames || []).find(g => normalizeStakes(g.stakes) === normTargetStakes) || null;

              const { data: insertedEntry, error: insertError } = await getSupabase()
                  .from('commander_waitlist')
                  .insert({
                      venue_id,
                      game_id: activeGame?.id || null,
                      game_type,
                      stakes,
                      player_id: user.id,
                      player_name: playerName,
                      player_phone: playerPhone,
                      position,
                      signup_method: 'web',
                      status: 'waiting',
                      estimated_wait_minutes
                  })
                  .select()
                  .maybeSingle();

              if (insertError) {
                  console.warn('Public waitlist join insert error:', insertError);
                  if (requestedGames.length === 1) {
                      return res.status(500).json({
                          success: false,
                          error: { code: 'DATABASE_ERROR', message: 'Failed To Join Waitlist' }
                      });
                  }
                  continue;
              }
              joinedEntries.push({
                  entry: insertedEntry,
                  position,
                  estimated_wait: estimated_wait_minutes,
              });
          }

          if (joinedEntries.length === 0) {
              return res.status(400).json({
                  success: false,
                  error: { code: 'ALREADY_ON_WAITLIST', message: 'You Are Already On This Waitlist' }
              });
          }

          const primary = joinedEntries[0];
          const entry = primary.entry;
          const position = primary.position;
          const estimated_wait_minutes = primary.estimated_wait;

          // ═══ Upsert into commander_members for kiosk lookup ═══
          // The kiosk searches commander_members by name/phone, not commander_waitlist.
          // This ensures web sign-ups are findable at the kiosk check-in terminal.
          try {
              const nameParts = playerName.trim().split(/\s+/);
              const firstName = nameParts[0] || playerName;
              const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

              // Check if member already exists for this player+venue
              const { data: existingMember, error: existingMemberErr } = await getSupabase()
                  .from('commander_members')
                  .select('id')
                  .eq('venue_id', venue_id)
                  .eq('email', user.email)
                  .maybeSingle();

              if (existingMemberErr) {
                  console.error('[waitlist/public-join] existingMember lookup failed:', existingMemberErr.message || existingMemberErr);
              } else if (!existingMember) {
                  // Also try phone match
                  let memberByPhone = null;
                  let phoneLookupFailed = false;
                  if (playerPhone) {
                      const { data: mByPhone, error: mByPhoneErr } = await getSupabase()
                          .from('commander_members')
                          .select('id')
                          .eq('venue_id', venue_id)
                          .eq('phone', playerPhone)
                          .maybeSingle();
                      if (mByPhoneErr) {
                          console.error('[waitlist/public-join] member phone lookup failed:', mByPhoneErr.message || mByPhoneErr);
                          phoneLookupFailed = true;
                      } else {
                          memberByPhone = mByPhone;
                      }
                  }

                  if (!phoneLookupFailed && !memberByPhone) {
                      // Create new member record
                      const memberNum = `WEB-${Date.now().toString(36).toUpperCase().slice(-5)}`;
                      noteWrite(await getSupabase().from('commander_members').insert({
                          venue_id,
                          member_number: memberNum,
                          first_name: firstName,
                          last_name: lastName,
                          phone: playerPhone,
                          email: user.email,
                          membership_status: 'active',
                          member_type: 'player',
                          notes: 'Auto-registered via web waitlist sign-up'
                      }), 'waitlist/public-join:commander_members.insert');
                  } else if (memberByPhone) {
                      // Update existing member's name if missing
                      noteWrite(await getSupabase().from('commander_members')
                          .update({ first_name: firstName, last_name: lastName })
                          .eq('id', memberByPhone.id)
                          .is('first_name', null), 'waitlist/public-join:commander_members.update');
                  }
              } else {
                  // Update phone if member exists but phone is missing
                  if (playerPhone) {
                      noteWrite(await getSupabase().from('commander_members')
                          .update({ phone: playerPhone })
                          .eq('id', existingMember.id)
                          .is('phone', null), 'waitlist/public-join:commander_members.update');
                  }
              }
          } catch (memberErr) { console.warn('[App] Handled exception:', memberErr?.message || memberErr); }

          return res.status(201).json({
              success: true,
              data: {
                  entry,
                  // Capability for the joiner's own status link.
                  status_token: entry?.id ? signWaitlistSelfToken(entry.id) : null,
                  entries: joinedEntries.map((j) => j.entry),
                  skipped_duplicates: skippedDuplicates,
                  position,
                  estimated_wait: estimated_wait_minutes,
                  call_in_window_minutes: callInWindowMinutes,
                  call_in_expires_at: callInExpiresAt,
                  check_in_deadline: callInExpiresAt
              }
          });
      } catch (error) {
          captureException(error, { action: 'waitlist_public_join', endpoint: '/api/commander/waitlist/public-join' });
          return res.status(500).json({
              success: false,
              error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
          });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
