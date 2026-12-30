/**
 * Public Tamper-Evident Digital Member Pass Lookup API
 * GET /api/public/member-pass?t=<signed_token>
 * (Also reachable via /api/commander/public/member-pass?t=<signed_token>)
 *
 * Verifies the HMAC-SHA256 pass token, checks live membership status and
 * `card_version` so lost/rotated cards or banned/suspended accounts are
 * immediately revoked on the player's phone, and returns ONLY non-PII card-face
 * fields (member display name, member number, tier, club name, resolved sticker
 * theme, and active club-scoped QR code). Never returns phone, email, DOB,
 * home address, or ID documents.
 */
// Auth: PUBLIC - tamper-evident HMAC-signed digital member pass (card-face fields only, zero contact/ID PII).
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { getMemberCardQrPayload } from '../../../src/lib/commander/memberCardQr';
import { lookupPublicMemberPass, readPassTokenParam } from '../../../src/lib/commander/publicMemberPassLookup';
import { getWalletCapabilities } from '../../../src/lib/commander/nativeWalletPass';
import { mintMobilePassToken } from '../../../src/lib/commander/mobilePassToken';
import { resolveEffectiveCardTheme } from '@smarter-poker/commander-shared/components/commander/members/MemberCard';
import { memberKey, profileKey, nameKey } from '../../../src/lib/commander/playerIdentity';
import { parseLeagueConfig, resolvePlayerAlias } from '../../../src/lib/commander/leagueConfig';
import { loadLeagueBoard, readHallOfFame, titleCounts } from '../../../src/lib/commander/leagueBoard';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { leagueMatchesVenue } from '../../../src/lib/commander/leagueEscrow';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/member-pass');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    res.setHeader('Cache-Control', 'no-store, max-age=0');

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const lookup = await lookupPublicMemberPass(getSupabase(), readPassTokenParam(req.query), { logTag: 'public/member-pass' });
    if (!lookup.ok) {
      return res.status(lookup.httpStatus).json(lookup.body);
    }
    const { member, venueName, fullName, liveVersion, isReplaced, isBlocked, resolvedStatus, themePref } = lookup;
    const effectiveTheme = resolveEffectiveCardTheme(member, themePref);
    const staticQrPayload = (!isReplaced && !isBlocked) ? getMemberCardQrPayload(member) : '';
    let mobilePassQr = '';
    if (staticQrPayload && member.qr_code) {
      try {
        const minted = mintMobilePassToken({
          venueId: member.venue_id,
          memberId: member.id,
          cardQrCode: member.qr_code,
        });
        if (minted?.token) mobilePassQr = minted.token;
      } catch { /* fall back to staticQrPayload cleanly */ }
    }
    const qrPayload = mobilePassQr || staticQrPayload;
    const passIsValid = !isReplaced && !isBlocked && Boolean(qrPayload);
    // Native wallet buttons are offered only for a live pass AND only for a
    // provider whose signing credentials are configured (fail closed).
    const walletCaps = passIsValid && staticQrPayload ? getWalletCapabilities() : { appleConfigured: false, googleConfigured: false };

    // Enrich active member pass with strictly non-PII league standing & champion titles (zero dollar earnings).
    let leagueStandings = [];
    let championTitles = 0;
    if (passIsValid && member?.venue_id) {
      try {
        const sb = getSupabase();
        const vid = Number(member.venue_id);
        const candidateKeys = new Set();
        if (member.id) candidateKeys.add(memberKey(member.id));
        if (member.user_id) candidateKeys.add(profileKey(member.user_id));
        const nk = nameKey(fullName || '');
        if (nk) candidateKeys.add(nk);

        if (candidateKeys.size > 0 && Number.isFinite(vid)) {
          try {
            const titlesMap = titleCounts(await readHallOfFame(sb, [vid]));
            for (const k of candidateKeys) {
              championTitles = Math.max(championTitles, titlesMap.get(k) || 0);
            }
          } catch (hofErr) {
            console.warn('[public/member-pass] hall of fame read warning:', hofErr?.message || hofErr);
          }

          let lq = sb
            .from('commander_leagues')
            .select('id, name, season, status, venue_id, venues, scoring_system')
            .eq('status', 'active');
          if (typeof lq.or === 'function') {
            lq = lq.or(`venue_id.eq.${vid},venues.cs.[${vid}]`);
          } else {
            lq = lq.eq('venue_id', vid);
          }
          const { data: activeLeagues, error: lgErr } = await lq.limit(20);
          if (lgErr) throw lgErr;

          for (const lg of activeLeagues || []) {
            if (!leagueMatchesVenue(lg, vid)) continue;
            if (lg.is_public === false) continue;
            const cfg = parseLeagueConfig(lg.scoring_system);
            if (cfg.practice || cfg.is_public === false || cfg.public_standings === false || cfg.visibility === 'private') continue;
            const resolvedKeys = new Set([...candidateKeys].map((k) => resolvePlayerAlias(k, cfg.player_aliases)));
            const { rows: stRows } = await readAllPages(
              () => sb
                .from('commander_league_standings')
                .select('id, player_key, points, events_played').neq('commander_unlisted', true)
                .eq('league_id', lg.id),
              { maxRows: 20000 }
            );
            const activeRows = stRows.filter(
              (r) => (Number(r.events_played) || 0) > 0 || (Number(r.points) || 0) !== 0
            );
            if (!activeRows.some((r) => resolvedKeys.has(r.player_key))) continue;

            const board = await loadLeagueBoard(sb, lg.id, { sync: false, limit: 5000, includeIntegrity: false });
            const me = board?.standings?.find((r) => resolvedKeys.has(r.player_key));
            if (!me) continue;

            leagueStandings.push({
              league_id: lg.id,
              league_name: lg.name,
              season: lg.season || '',
              rank: Number(me.rank) || 1,
              total_players: Number(board.summary?.total_players) || activeRows.length,
              points: Number(me.points) || 0,
              qualified: Boolean(me.qualified),
              clinched: Boolean(me.clinched),
              titles: championTitles,
            });
          }
        }
      } catch (lgLookupErr) {
        console.warn('[public/member-pass] league standing lookup warning:', lgLookupErr?.message || lgLookupErr);
        leagueStandings = [];
      }
    }

    // Phase 6: Enrich digital pass with earned tier, spendable points, expiry, and rewards URL.
    let earnedRewards = null;
    try {
      if (passIsValid && member?.id && member?.venue_id) {
        const sb = getSupabase();
        const { data: ev, error: evErr } = await sb.rpc('commander_member_play_rewards', { p_venue: Number(member.venue_id), p_member: member.id });
        if (evErr) console.warn('[public/member-pass] rewards warning:', evErr.message || evErr);
        const row = Array.isArray(ev) ? ev[0] : ev;
        if (!evErr && row && row.configured && row.enabled) {
          const { data: sp, error: spErr } = await sb.rpc('commander_reward_spendable', { p_venue: Number(member.venue_id), p_member: member.id });
          if (spErr) console.warn('[public/member-pass] spendable warning:', spErr.message || spErr);
          earnedRewards = {
            program_name: row.program_name || 'Earned Venue Rewards',
            tier: row.tier || 'Standard',
            tier_label: row.tier_label || row.tier || 'Standard',
            tier_color: row.tier_color || '#1054AE',
            tier_perk: row.tier_perk || '',
            points: Number(row.points || 0),
            spendable_points: Number(sp?.spendable ?? row.points ?? 0),
            next_tier_label: row.next_tier_label || null,
            points_to_next: Number(row.points_to_next || 0),
            days_left_in_season: row.days_left_in_season ?? null,
          };
        }
      }
    } catch { /* non-fatal on legacy mocks */ }

    return res.status(200).json({
      success: true,
      data: {
        status: resolvedStatus,
        valid: passIsValid,
        venue_id: Number(member.venue_id) || null,
        venue_name: venueName,
        member_name: fullName,
        member_number: member.member_number || '',
        membership_tier: member.membership_tier || 'standard',
        membership_expires: member.membership_expires || null,
        earned_rewards: earnedRewards,
        rewards_url: member.venue_id ? `https://commander.smarter.poker/commander/rewards/${member.venue_id}` : null,
        card_version: liveVersion,
        card_theme: effectiveTheme,
        qr_code: qrPayload,
        rotating: Boolean(mobilePassQr),
        refresh_after_seconds: mobilePassQr ? 45 : null,
        wallet: {
          apple: Boolean(walletCaps.appleConfigured),
          google: Boolean(walletCaps.googleConfigured),
        },
        champion_titles: championTitles,
        league_standing: leagueStandings[0] || null,
        league_standings: leagueStandings,
        message: isReplaced
          ? 'This Digital Pass Was Replaced. Please Request Your New Pass At The Club Desk.'
          : resolvedStatus === 'payment_required'
            ? 'Please Complete Membership Payment At The Club Desk To Activate This Pass.'
            : isBlocked
              ? 'This Membership Pass Is Currently Inactive. Please See Management.'
              : null,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[pages/api/public/member-pass.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
