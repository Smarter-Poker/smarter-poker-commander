import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';
/**
 * Public Waitlist Join API - POST /api/commander/waitlist/public-join
 * Allows authenticated players to add themselves to a venue waitlist via web.
 * Sets signup_method = 'web' automatically.
 *
 * Auth: Verifies Supabase JWT from Authorization header (Bearer token).
 * Does NOT require staff auth - only a valid logged-in user.
 *
 * Also: expires overdue remote arrival holds (src/lib/commander/remoteHold) on each call.
 */
import { expireSeatCalls } from '../../../src/lib/commander/waitlistTimeout';
import { cashWaitlistProjection } from '../../../src/lib/commander/cashWaitlist';
import { readCashWaitlistContext, cashGameAdmission } from '../../../src/lib/commander/cashWaitlistAdmission';
import { hasPublicWaitlist, mobileGameKey, mobileWaitlistAccess } from '../../../src/lib/commander/publicWaitlistAccess';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { captureException } from '../../../src/lib/commander/errorMonitoring';
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../src/lib/commander/selfExclusionGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { signWaitlistSelfToken } from '../../../src/lib/commander/auth';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { estimateWaitMinutes, venueMinutesPerPosition } from '../../../src/lib/commander/waitEstimate';
import { expireRemoteHolds, loadRemoteHoldMinutes } from '../../../src/lib/commander/remoteHold';
import { WAITLIST_FULL_MESSAGE } from '../../../src/lib/commander/venueSettings';
import { readWaitlistPages } from '../../../src/lib/commander/readWaitlistPages';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveAnonKey, SUPABASE_URL_FALLBACK } from '../../../src/lib/supabaseKeys';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('waitlist/public-join');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Anon client for JWT verification (uses resolveAnonKey so disabled legacy JWTs fail-safe to publishable key)
const supabaseAnon = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || SUPABASE_URL_FALLBACK,
    resolveAnonKey(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY).key
);

const MAX_MULTI_GAME_BATCH = 5;

// SQLSTATE from the admission trigger after it rechecks the committed queue.
const ADMISSION_CONFLICTS = {
    PWL04: { code: 'WAITLIST_GAME_CLOSED', message: 'This Waitlist Is Closed.' },
    PWL02: { code: 'WAITLIST_FULL', message: WAITLIST_FULL_MESSAGE },
    PWL03: { code: 'GAME_UNAVAILABLE', message: 'This Game Is Not Accepting Mobile Joins. Please See The Desk.' },
};
const DATABASE_ERROR = { code: 'DATABASE_ERROR', message: 'Failed To Join Waitlist' };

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
          const { venue_id, player_name } = req.body || {};
          const requestedGames = normalizePublicJoinGames(req.body || {});

          // Validation
          if (!venue_id || requestedGames.length === 0) {
              return res.status(400).json({
                  success: false,
                  error: { code: 'VALIDATION_ERROR', message: 'Venue ID, Game Type, And Stakes Are Required' }
              });
          }

          // Verify venue exists and has Commander enabled
          const { data: venue, error: venueError } = await getSupabase()
              .from('poker_venues')
              .select('id, commander_enabled, name, is_active, is_suppressed, canonical_venue_id')
              .eq('id', venue_id)
              .maybeSingle();

          if (venueError || !hasPublicWaitlist(venue)) {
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

          // One arrival-hold rule for every remote sign-up (QA wave 2 A24):
          // the room's call_in_hold_minutes, else 60. The desk, TVs and the
          // status page draw and expire the same hold.
          const callInWindowMinutes = await loadRemoteHoldMinutes(getSupabase(), venue_id);

          // Expire overdue remote holds (stored as passed, restorable from
          // Waitlist History) instead of hard-deleting web entries.
          await expireRemoteHolds(getSupabase(), venue_id);

          // Get player's display name and phone from profile
          const { data: profile, error: profileErr } = await getSupabase()
              .from('profiles')
              .select('display_name, full_name, phone, phone_verified')
              .eq('id', user.id)
              .maybeSingle();
          if (profileErr) console.warn('Public waitlist profile lookup warning:', profileErr?.message || profileErr);

          // 2026-12-10 route audit (CMD-F). The phone came from the request,
          // so a signed-in player could put any number on a list; it is
          // texted when the entry is called and written onto a member row.
          // No join page sends a phone. The number is now the caller's own
          // verified one: the account phone once verified, else the phone
          // the sign-in itself confirmed, else none (push and in-app still
          // reach the player).
          const typedName = typeof player_name === 'string' ? player_name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60) : '';
          const playerName = typedName || profile?.display_name || profile?.full_name || user.email?.split('@')[0] || 'Web Player';
          const accountPhone = profile?.phone || user.phone || null;
          const playerPhone = (profile?.phone_verified === true && profile.phone)
              || (user.phone_confirmed_at && user.phone)
              || null;

          // Responsible-gaming self-exclusion enforcement before adding to any list
          const excl = await checkPlayerSelfExclusion(getSupabase(), {
              venueId: venue_id,
              playerId: user.id,
              // The exclusion check keeps reading the account's number, verified or not.
              playerPhone: accountPhone,
              playerEmail: user.email || null,
          });
          if (excl && excl.excluded) {
              return res.status(403).json({
                  success: false,
                  error: { code: 'SELF_EXCLUDED', message: excl.reason || 'Player Is Currently Self-Excluded' }
              });
          }
          // An exclusion record that cannot be read is a refusal, never a pass.
          if (!excl || excl.unavailable) {
              return res.status(503).json({
                  success: false,
                  error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE }
              });
          }

          // Release this account's expired call before testing for an active duplicate.
          await expireSeatCalls(getSupabase(), venue_id, { playerId: user.id });

          // Fetch existing active waitlist rows for this player at this venue once
          const { data: existingRaw, error: existingErr } = await getSupabase()
              .from('commander_waitlist')
              .select('id, game_id, game_type, stakes')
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

          const cashContext = await readCashWaitlistContext(getSupabase(),venue_id);
          const existingRows = cashWaitlistProjection({...cashContext,waitlist:existingRaw || []}).waitlist;

          // The room's "Max Waitlist Size" setting (wave-2 QA D-8).
          const alreadyListed = new Set((existingRows || []).map(mobileGameKey));
          const placesNeeded = new Set(requestedGames.map(mobileGameKey).filter(key => !alreadyListed.has(key))).size;
          const access = await mobileWaitlistAccess(getSupabase(), venue, callInWindowMinutes, undefined, placesNeeded);
          if (access.mobile_waitlist_reason === 'full') {
              return res.status(409).json({ success: false, error: { code: 'WAITLIST_FULL', message: WAITLIST_FULL_MESSAGE } });
          }
          const offered = new Set(access.mobile_games.map(mobileGameKey));
          if (access.mobile_waitlist_mode !== 'join' || requestedGames.some(game => !offered.has(mobileGameKey(game)))) {
              return res.status(409).json({
                  success: false,
                  error: { code: 'GAME_UNAVAILABLE', message: 'This Game Is Not Accepting Mobile Joins. Please See The Desk.' }
              });
          }

          const joinedEntries = [];
          const skippedDuplicates = [];
          const failedGames = [];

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

              const { data: sameGameRows, error: sameGameErr } = await readWaitlistPages(() => getSupabase()
                  .from('commander_waitlist')
                  .select('id, position, stakes')
                  .eq('venue_id', venue_id)
                  .ilike('game_type', game_type)
                  .in('status', ['waiting', 'called']));
              if (sameGameErr) {
                  console.warn('Public waitlist position scan failed:', sameGameErr?.message || sameGameErr);
                  failedGames.push({ game_type, stakes, code: DATABASE_ERROR.code });
                  continue;
              }
              const position = sameGameRows.reduce((max, row) =>
                  normalizeStakes(row.stakes) === normTargetStakes ? Math.max(max, Number(row.position) || 0) : max, 0) + 1;
              const estimated_wait_minutes = estimateWaitMinutes(
                  position,
                  await venueMinutesPerPosition(getSupabase(), venue_id, { gameType: game_type })
              );

              const admission = cashGameAdmission(cashContext,game_type,stakes);
              if(!admission.allowed) { failedGames.push({game_type,stakes,error:'Cash Game Is No Longer Available'});continue; }
              const activeGame = admission.activeGame;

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

              if (insertError?.code === 'PWL01') {
                  skippedDuplicates.push({ game_type, stakes });
                  continue;
              }
              if (insertError || !insertedEntry?.id) {
                  const conflict = ADMISSION_CONFLICTS[insertError?.code];
                  if (!conflict) console.warn('Public waitlist join insert error:', insertError);
                  failedGames.push({ game_type, stakes, code: (conflict ?? DATABASE_ERROR).code });
                  continue;
              }
              joinedEntries.push({
                  entry: insertedEntry,
                  position,
                  estimated_wait: estimated_wait_minutes,
              });
          }

          if (joinedEntries.length === 0 && failedGames.length) {
              const code = failedGames[0].code;
              const conflict = failedGames.every(game => game.code === code)
                  ? Object.values(ADMISSION_CONFLICTS).find(error => error.code === code)
                  : null;
              return res.status(conflict ? 409 : 500).json({
                  success: false, data: { failed_games: failedGames, skipped_duplicates: skippedDuplicates },
                  error: conflict ?? DATABASE_ERROR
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
          const callInExpiresAt = entry?.hold_expires_at || null;
          const position = primary.position;
          const estimated_wait_minutes = primary.estimated_wait;

          // === Upsert into commander_members for kiosk lookup ===
          // The kiosk searches commander_members by name/phone, not commander_waitlist.
          // This ensures web sign-ups are findable at the kiosk check-in terminal
          // and linked to the authenticated Smarter.Poker account (user_id).
          try {
              const nameParts = playerName.trim().split(/\s+/);
              const firstName = nameParts[0] || playerName;
              const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

              // 1. Look up existing linked member by (venue_id, user_id) first
              const { data: memberByUser, error: byUserErr } = await getSupabase()
                  .from('commander_members')
                  .select('id, user_id, phone, first_name')
                  .eq('venue_id', venue_id)
                  .eq('user_id', user.id)
                  .maybeSingle();

              if (byUserErr) {
                  console.error('[waitlist/public-join] member user_id lookup failed:', byUserErr.message || byUserErr);
              } else if (memberByUser) {
                  if (playerPhone && !memberByUser.phone) {
                      noteWrite(await getSupabase().from('commander_members')
                          .update({ phone: playerPhone })
                          .eq('id', memberByUser.id)
                          .is('phone', null), 'waitlist/public-join:commander_members.update_phone');
                  }
              } else {
                  // 2. Check by email when available
                  let existingMember = null;
                  let emailLookupFailed = false;
                  if (user.email) {
                      const { data: byEmail, error: byEmailErr } = await getSupabase()
                          .from('commander_members')
                          .select('id, user_id, phone, first_name')
                          .eq('venue_id', venue_id)
                          .eq('email', user.email)
                          .maybeSingle();
                      if (byEmailErr) {
                          console.error('[waitlist/public-join] existingMember lookup failed:', byEmailErr.message || byEmailErr);
                          emailLookupFailed = true;
                      } else {
                          existingMember = byEmail;
                      }
                  }

                  if (!emailLookupFailed && !existingMember) {
                      // 3. Also try phone match
                      let memberByPhone = null;
                      let phoneLookupFailed = false;
                      if (playerPhone) {
                          const { data: mByPhone, error: mByPhoneErr } = await getSupabase()
                              .from('commander_members')
                              .select('id, user_id, phone, first_name')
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
                          // 4. Create new member record already linked to user.id
                          const memberNum = `WEB-${Date.now().toString(36).toUpperCase().slice(-5)}`;
                          const { error: insErr } = await getSupabase().from('commander_members').insert({
                              venue_id,
                              user_id: user.id,
                              member_number: memberNum,
                              first_name: firstName,
                              last_name: lastName,
                              phone: playerPhone,
                              email: user.email || null,
                              membership_status: 'active',
                              member_type: 'player',
                              notes: 'Auto-registered via web waitlist sign-up'
                          });
                          if (insErr && insErr.code !== '23505') {
                              noteWrite({ error: insErr }, 'waitlist/public-join:commander_members.insert');
                          }
                      } else if (memberByPhone) {
                          // Update missing name and safely backfill user_id if unlinked
                          noteWrite(await getSupabase().from('commander_members')
                              .update({ first_name: firstName, last_name: lastName })
                              .eq('id', memberByPhone.id)
                              .is('first_name', null), 'waitlist/public-join:commander_members.update');
                          if (!memberByPhone.user_id) {
                              const { error: linkErr } = await getSupabase().from('commander_members')
                                  .update({ user_id: user.id })
                                  .eq('id', memberByPhone.id)
                                  .is('user_id', null);
                              if (linkErr && linkErr.code !== '23505') {
                                  noteWrite({ error: linkErr }, 'waitlist/public-join:commander_members.backfill_user_id');
                              }
                          }
                      }
                  } else if (existingMember) {
                      // Update phone if missing and safely backfill user_id if unlinked
                      if (playerPhone && !existingMember.phone) {
                          noteWrite(await getSupabase().from('commander_members')
                              .update({ phone: playerPhone })
                              .eq('id', existingMember.id)
                              .is('phone', null), 'waitlist/public-join:commander_members.update');
                      }
                      if (!existingMember.user_id) {
                          const { error: linkErr } = await getSupabase().from('commander_members')
                              .update({ user_id: user.id })
                              .eq('id', existingMember.id)
                              .is('user_id', null);
                          if (linkErr && linkErr.code !== '23505') {
                              noteWrite({ error: linkErr }, 'waitlist/public-join:commander_members.backfill_user_id');
                          }
                      }
                  }
              }
          } catch (memberErr) { console.warn('[App] Handled exception:', memberErr?.message || memberErr); }

          return res.status(201).json({
              success: true,
              data: {
                  entry,
                  // Capability for the joiner's own status link.
                  venue_time_zone: await fetchVenueTimeZone(getSupabase(), venue_id),
                  status_token: entry?.id ? signWaitlistSelfToken(entry.id) : null,
                  entries: joinedEntries.map((j) => j.entry),
                  skipped_duplicates: skippedDuplicates,
                  failed_games: failedGames,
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
