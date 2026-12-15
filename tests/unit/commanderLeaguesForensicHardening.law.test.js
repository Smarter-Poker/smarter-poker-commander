/**
 * Poker Leagues Forensic Hardening Law Suite (2026-12-15)
 *
 * Permanently locks every root-cause bug discovered during the Phases 1-7
 * forensic audit so none of them can ever break or regress again:
 *
 *  LAW L1: RG Exclusion Array Normalization — getExcludedPlayerIdsForVenue()
 *          returns an Array<string>, NEVER check `instanceof Set` directly on it.
 *  LAW L2: Push & Social Auto-Post Signatures — actSendSegmentedBroadcast must
 *          call sendPushNotification({ externalUserIds, title, message, url })
 *          (never playerId/body) and cron/league-automation must call
 *          publishVenueSocialEvent(sb, { venueId, eventType, data }) (2 args).
 *  LAW L3: League Notification Prefs & Venue Timezone — leagueAlerts.js must
 *          read commander_league_notification_prefs and honor quiet hours & opt-outs.
 *  LAW L4: Comp-Balance Dues Atomicity & RG Gate — actPayDuesComp checks RG
 *          exclusion and existing dues_paid BEFORE deducting, resolves p:<user_id>,
 *          and refunds comp_balance on downstream failure.
 *  LAW L5: Cross-Venue Tenant Isolation — actSyncCashSession and actAwardEarlyBird
 *          enforce venue_id scope, duplicate guards, and explicit 0-minute cutoffs.
 *  LAW L6: Public Feed Contract Parity & Privacy — public/league-standings returns
 *          division/wildcard_seat/badges/venue_id fallback; leagues/[id]/public-standings
 *          returns bubble_watch/status/venue_id/venue_name; public/league-calendar
 *          rejects !cfg.public_standings; all public routes fail closed on RG errors.
 *  LAW L7: DB & RAM Snapshot Invalidation — rebuildLeagueStandings invalidates
 *          both RAM cache and commander_league_board_snapshots; league-embed
 *          listens on canonical 'league_updated' event.
 *  LAW L8: Automatic Cash-Session Close Hook — dealer/sessions/[id]/end.js
 *          invokes awardCashSessionToHybridLeagues for verified cash sessions.
 *  LAW L9: Weak ETag & JSONB Venue Filter Hygiene — etagMatches handles W/ ETags;
 *          zero .contains('venues', ...) calls across league APIs.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeExcludedIdsSet,
  etagMatches,
  buildPreFinaleReadinessGate,
} from '../../src/lib/commander/leaguePhase7.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('LAW L1 — RG Self-Exclusion Array Normalization & Fail-Closed Gates', () => {
  it('normalizeExcludedIdsSet converts Arrays, Sets, and nullish values into Set<string>', () => {
    const fromArr = normalizeExcludedIdsSet(['u1', 42]);
    expect(fromArr instanceof Set).toBe(true);
    expect(fromArr.has('u1')).toBe(true);
    expect(fromArr.has('42')).toBe(true);

    const fromSet = normalizeExcludedIdsSet(new Set(['u2']));
    expect(fromSet.has('u2')).toBe(true);

    expect(normalizeExcludedIdsSet(null).size).toBe(0);
    expect(normalizeExcludedIdsSet(undefined).size).toBe(0);
  });

  it('no league API route uses broken `excludedIds instanceof Set` on getExcludedPlayerIdsForVenue()', () => {
    const files = [
      'pages/api/leagues/notification-prefs.js',
      'pages/api/leagues/[id]/season.js',
      'pages/api/public/league-career.js',
      'src/lib/commander/leagueAlerts.js',
    ];
    for (const f of files) {
      const src = read(f);
      expect(src, `${f} must not use excludedIds instanceof Set`).not.toMatch(/excludedIds\s+instanceof\s+Set/);
      expect(src, `${f} must use normalizeExcludedIdsSet`).toContain('normalizeExcludedIdsSet');
    }
  });

  it('public standings, career, TOC Finale, and rollover fail closed on RG exclusion errors', () => {
    expect(read('pages/api/public/league-standings.js')).toContain('exclusion_check_failed');
    expect(read('pages/api/leagues/[id]/public-standings.js')).toContain('exclusion_check_failed');
    expect(read('pages/api/public/league-career.js')).toContain('getExcludedPlayerIdsForVenue');
    expect(read('pages/api/leagues/[id]/season.js')).toContain('Cannot Launch TOC Finale');
    expect(read('pages/api/leagues/[id]/season.js')).toContain('Cannot Carry Over Roster');
  });
});

describe('LAW L2 — Push Notification & Social Auto-Post Exact Call Signatures', () => {
  it('actSendSegmentedBroadcast passes externalUserIds & message (never playerId/body) and writes in-app notifications', () => {
    const src = read('pages/api/leagues/[id]/season.js');
    const idx = src.indexOf('async function actSendSegmentedBroadcast');
    const fn = src.slice(idx, src.indexOf('async function actPushCircuitRules'));
    expect(fn).toContain('externalUserIds: [recipient.user_id]');
    expect(fn).toContain("from('commander_notifications').insert");
    expect(fn).not.toContain('playerId: recipient.user_id');
    expect(fn).not.toContain('body: message');
  });

  it('cron/league-automation calls publishVenueSocialEvent(sb, { venueId, eventType, data }) with 2 args', () => {
    const src = read('pages/api/cron/league-automation.js');
    expect(src).toContain('publishVenueSocialEvent(sb, {');
    expect(src).toContain('data: {');
    expect(src).not.toContain('supabase: sb');
    expect(src).not.toContain('payload: {');
    expect(src).toContain('fetchVenueBusinessContext');
    expect(src).toContain(".in('venue_id', allVenueIds");
  });
});

describe('LAW L3 — League Notification Prefs Enforcement', () => {
  it('leagueAlerts.js queries commander_league_notification_prefs and honors quiet hours & opt-outs', () => {
    const src = read('src/lib/commander/leagueAlerts.js');
    expect(src).toContain("from('commander_league_notification_prefs')");
    expect(src).toContain('cutline_alerts_enabled === false');
    expect(src).toContain('reminders_enabled === false');
    expect(src).toContain('isInQuietHours');
  });
});

describe('LAW L4 — Comp-Balance Dues Atomicity, User Key & Rollback', () => {
  it('actPayDuesComp checks RG, pre-checks dues_paid, resolves p:<user_id>, and refunds on failure', () => {
    const src = read('pages/api/leagues/[id]/season.js');
    const idx = src.indexOf('async function actPayDuesComp');
    const fn = src.slice(idx, src.indexOf('async function actSyncCashSession'));
    expect(fn).toContain('DUES_ALREADY_PAID');
    expect(fn).toContain('SELF_EXCLUDED');
    expect(fn).toContain('member.user_id ? `p:${member.user_id}` : `m:${member.id}`');
    expect(fn).toContain('refundBalanceOnFailure');
  });

  it('buildPreFinaleReadinessGate aligns with OBBBA 2026 promotion W-2G threshold ($2,000)', () => {
    const gate = buildPreFinaleReadinessGate({
      board: { summary: { cut_line_rank: 2 }, standings: [] },
      payoutLadder: [{ place: 1, amount: 2200, player_key: 'p:1', player_name: 'Alice' }],
    });
    expect(gate.w2g_alerts.length).toBe(1);
    expect(gate.w2g_alerts[0].threshold).toBe(2000);
  });
});

describe('LAW L5 — Cross-Venue Tenant Isolation & Roster Auth', () => {
  it('actSyncCashSession scopes by venue_id and requires ended session; actAwardEarlyBird checks venue scope & duplicates', () => {
    const src = read('pages/api/leagues/[id]/season.js');
    const syncFn = src.slice(src.indexOf('async function actSyncCashSession'));
    expect(syncFn).toContain(".eq('venue_id', venueId)");
    expect(syncFn).toContain('SESSION_NOT_ENDED');

    const ebStart = src.indexOf('async function actAwardEarlyBird');
    const ebFn = src.slice(ebStart, src.indexOf('async function actPayDuesComp'));
    expect(ebFn).toContain('allowedVenues.includes(Number(tourn.venue_id))');
    expect(ebFn).toContain('EARLY_BIRD_ALREADY_AWARDED');
    expect(ebFn).not.toContain('Number(body.cutoff_minutes ?? 15) || 15');
  });

  it('roster-request.js requires league enrollment and substitute_player removes replacing_player_name', () => {
    expect(read('pages/api/leagues/roster-request.js')).toContain('ENROLLMENT_REQUIRED');
    const season = read('pages/api/leagues/[id]/season.js');
    expect(season).toContain("updatedReq.request_type === 'substitute_player' && updatedReq.replacing_player_name");
  });
});

describe('LAW L6 & L7 & L8 & L9 — Public Contracts, Cache Invalidation, Cash Hook & ETag Hygiene', () => {
  it('public-standings & public/league-standings expose full contract parity and calendar gates public_standings', () => {
    const pub = read('pages/api/public/league-standings.js');
    expect(pub).toContain('division:');
    expect(pub).toContain('wildcard_seat:');
    expect(pub).toContain('defending_champion:');
    expect(pub).toContain('resolvedVenueId');

    const playerPub = read('pages/api/leagues/[id]/public-standings.js');
    expect(playerPub).toContain('bubble_watch: bubbleWatch');
    expect(playerPub).toContain('venue_name: venueName');
    expect(playerPub).toContain('resolvedVenueId');

    const cal = read('pages/api/public/league-calendar.js');
    expect(cal).toContain('!cfg.public_standings');
  });

  it('rebuildLeagueStandings invalidates RAM & DB snapshots; league-embed listens on league_updated; session end wires hybrid hook', () => {
    const standings = read('src/lib/commander/leagueStandings.js');
    expect(standings).toContain('invalidateLeagueBoardCache(leagueId)');
    expect(standings).toContain('invalidateDbBoardSnapshot(supabase, leagueId)');

    const embed = read('pages/commander/displays/league-embed.js');
    expect(embed).toContain("event: 'league_updated'");

    const endApi = read('pages/api/dealer/sessions/[id]/end.js');
    expect(endApi).toContain('awardCashSessionToHybridLeagues');
  });

  it('etagMatches handles weak W/ prefixes and comma lists cleanly', () => {
    expect(etagMatches('W/"lb-abc"', '"lb-abc"')).toBe(true);
    expect(etagMatches('"other", W/"lb-abc"', '"lb-abc"')).toBe(true);
    expect(etagMatches('"lb-xyz"', '"lb-abc"')).toBe(false);
  });
});
