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
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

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

const AVERAGE_WAIT_PER_POSITION = 15;
const WEB_EXPIRY_MINUTES = 60; // Auto-delete after 1 hour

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
          const { venue_id, game_type: rawGameType, stakes, player_phone, player_name } = req.body || {};
          const game_type = (rawGameType || '').toLowerCase();

          // Validation
          if (!venue_id || !game_type || !stakes) {
              return res.status(400).json({
                  success: false,
                  error: { code: 'VALIDATION_ERROR', message: 'Venue ID, Game Type, And Stakes Are Required' }
              });
          }

          // Verify venue exists and has Commander enabled
          const { data: venue, error: venueError } = await getSupabase()
              .from('poker_venues')
              .select('id, commander_enabled, name')
              .eq('id', venue_id)
              .maybeSingle();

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

          // ═══ Auto-delete expired web entries (>1 hour, not checked in) ═══
          try {
              const expiryTime = new Date(Date.now() - WEB_EXPIRY_MINUTES * 60 * 1000).toISOString();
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

          const normTargetStakes = normalizeStakes(stakes);

          // Check if player already on this waitlist using normalized stakes
          const { data: existingRows, error: existingErr } = await getSupabase()
              .from('commander_waitlist')
              .select('id, stakes')
              .eq('venue_id', venue_id)
              .ilike('game_type', game_type)
              .eq('player_id', user.id)
              .in('status', ['waiting', 'called']);

          if (existingErr) {
              console.warn('Public waitlist duplicate check error:', existingErr);
              return res.status(500).json({
                  success: false,
                  error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Waitlist Status' }
              });
          }

          const existing = (existingRows || []).find(r => normalizeStakes(r.stakes) === normTargetStakes);
          if (existing) {
              return res.status(400).json({
                  success: false,
                  error: { code: 'ALREADY_ON_WAITLIST', message: 'You Are Already On This Waitlist' }
              });
          }

          // Get player's display name and phone from profile
          const { data: profile, error: profileErr } = await getSupabase()
              .from('profiles')
              .select('display_name, full_name, phone')
              .eq('id', user.id)
              .maybeSingle();
          if (profileErr) console.warn('Public waitlist profile lookup warning:', profileErr?.message || profileErr);

          const playerName = player_name || profile?.display_name || profile?.full_name || user.email?.split('@')[0] || 'Web Player';
          // Phone priority: request body > profiles table > Supabase auth user.phone
          const playerPhone = player_phone || profile?.phone || user.phone || null;

          // Compute next position using normalized stakes so "$1/$3" and "1/3" never collide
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
          const estimated_wait_minutes = position * AVERAGE_WAIT_PER_POSITION;

          // Find matching active game using normalized stakes
          const { data: venueGames, error: gamesErr } = await getSupabase()
              .from('commander_games')
              .select('id, stakes')
              .eq('venue_id', venue_id)
              .ilike('game_type', game_type)
              .in('status', ['waiting', 'running'])
              .order('created_at', { ascending: true });
          if (gamesErr) console.warn('Public waitlist active game lookup warning:', gamesErr?.message || gamesErr);

          const activeGame = (venueGames || []).find(g => normalizeStakes(g.stakes) === normTargetStakes) || null;

          // Insert waitlist entry
          const { data: entry, error: insertError } = await getSupabase()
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
              return res.status(500).json({
                  success: false,
                  error: { code: 'DATABASE_ERROR', message: 'Failed To Join Waitlist' }
              });
          }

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
                      await getSupabase().from('commander_members').insert({
                          venue_id,
                          member_number: memberNum,
                          first_name: firstName,
                          last_name: lastName,
                          phone: playerPhone,
                          email: user.email,
                          membership_status: 'active',
                          member_type: 'player',
                          notes: 'Auto-registered via web waitlist sign-up'
                      });
                  } else if (memberByPhone) {
                      // Update existing member's name if missing
                      await getSupabase().from('commander_members')
                          .update({ first_name: firstName, last_name: lastName })
                          .eq('id', memberByPhone.id)
                          .is('first_name', null);
                  }
              } else {
                  // Update phone if member exists but phone is missing
                  if (playerPhone) {
                      await getSupabase().from('commander_members')
                          .update({ phone: playerPhone })
                          .eq('id', existingMember.id)
                          .is('phone', null);
                  }
              }
          } catch (memberErr) { console.warn('[App] Handled exception:', memberErr?.message || memberErr); }

          return res.status(201).json({
              success: true,
              data: {
                  entry,
                  position,
                  estimated_wait: estimated_wait_minutes,
                  check_in_deadline: new Date(Date.now() + WEB_EXPIRY_MINUTES * 60 * 1000).toISOString()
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
