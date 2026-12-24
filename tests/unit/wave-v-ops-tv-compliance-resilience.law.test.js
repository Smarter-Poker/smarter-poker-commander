/**
 * WAVE V PERMANENT LAW & REGRESSION TEST SUITE (2026-12-03)
 *
 * Verifies every Wave V capability end-to-end:
 *  1. Production WebPush VAPID Diagnostics (`/api/health` boolean, `/api/notifications/test-push`, UI)
 *  2. Two-Way SMS Waitlist Reply Webhook (`smsReplyParser.js`, HMAC-SHA1 verification, TwiML & JSON)
 *  3. Recurring Home-Game & Charity Series Engine + Auto-Promote Waitlist (15m claim window)
 *  4. Multi-Venue / Charity Operator Roll-Up Dashboard (`aggregateMultiVenueRollup` + lazy UI)
 *  5. Player-Driven Interest Lists ("Request a Game" Crowd-Trigger, threshold=5, lazy banner)
 *  6. Pre-Order Chips / Digital Rebuy Queue (`commander_floor_calls` real schema, transitions, denominations)
 *  7. Waitlist Transparency & Anti-Bump Audit Trail (fairness metrics, PII redaction, lazy drawer)
 *  8. One-Tap Weekly Room Recap Publisher (7-day metrics, ISO week idempotency, zero cron)
 *  9. Offline Conflict Resolution Drawer (`conflictBus.js`, `resilientWrite.js` 409 emission, lazy mount)
 * 10. Shift Handover Brief & Floor Incident Log (real `commander_audit_logs` columns, lazy panel)
 * 11. Player Self-Exclusion & Responsible Gaming Guardrail (waitlist checkin, tournament register, fill-table)
 * 12. Zero-Leak "60-Second Guided Sandbox" Preview (100% in-memory, zero fetch/DB/Social/PNM writes)
 * 13. API Hygiene (0/0/0), Security Guards, and Zero Client Node `crypto` Polyfill Bloat
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  normalizePhoneDigits,
  parseSmsReplyCommand,
  escapeXml,
  buildTwimlResponse,
} from '../../src/lib/commander/smsReplyParser.js';

import {
  MAX_SERIES_OCCURRENCES,
  generateRecurringOccurrences,
  selectNextWaitlistPromotion,
  computeAttendanceReliability,
} from '../../src/lib/commander/recurringSeries.js';

import {
  DEFAULT_INTEREST_THRESHOLD,
  evaluateInterestTriggers,
} from '../../src/lib/commander/interestTrigger.js';

import {
  addConflict,
  listConflicts,
  resolveConflict,
  clearConflicts,
  subscribeConflicts,
} from '../../src/lib/commander/conflictBus.js';

import { resilientWrite } from '../../src/lib/commander/resilientWrite.js';

import {
  buildSelfExclusionNoteTag,
  parseSelfExclusionNoteTag,
  stripSelfExclusionNoteTag,
  evaluateMemberExclusionRecord,
  checkPlayerSelfExclusion,
  filterExcludedPlayerIds,
} from '../../src/lib/commander/selfExclusionGuard.js';

import {
  SANDBOX_TOUR_STEPS,
  createSandboxState,
  sandboxOpenTable,
  sandboxAddWaitlist,
  sandboxCallNextPlayer,
  sandboxPostHighHand,
  sandboxBuildTvBoard,
} from '../../src/lib/commander/sandboxPreview.js';

import { verifyTwilioRequestSignature } from '../../pages/api/waitlist/sms-reply.js';
import { aggregateMultiVenueRollup } from '../../pages/api/analytics/multi-venue-rollup.js';
import {
  computeDenominationTotal,
  validateChipPreorderTransition,
  serializeChipPreorderDescription,
  parseChipPreorderRow,
} from '../../pages/api/cashier/chip-preorder.js';
import { computeWaitlistFairnessTelemetry } from '../../pages/api/waitlist/audit-trail.js';
import {
  getIsoWeekKey,
  computeWeeklyRecapMetrics,
} from '../../pages/api/broadcasts/weekly-recap.js';
import { buildShiftHandoverBrief } from '../../pages/api/floor/shift-handover.js';
import { formatSocialEventPost } from '../../src/lib/commander/socialAutoPost.js';
import { scanApiHygieneFile } from '../../scripts/scan-api-hygiene.mjs';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('Wave V.1 — WebPush VAPID Diagnostics & Live Test', () => {
  it('/api/health exposes webpush_configured boolean without ever exposing key values', async () => {
    const src = read('pages/api/health.js');
    expect(src).toContain('webpush_configured: Boolean(process.env.VAPID_PRIVATE_KEY && process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY)');
    expect(src).not.toMatch(/webpush_configured:\s*process\.env\./);

    const prevPriv = process.env.VAPID_PRIVATE_KEY;
    const prevPub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    try {
      delete process.env.VAPID_PRIVATE_KEY;
      delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      const healthMod = await import('../../pages/api/health.js');
      let body = null;
      const res = {
        setHeader: vi.fn(),
        status: vi.fn().mockReturnThis(),
        json: vi.fn((payload) => {
          body = payload;
          return res;
        }),
      };
      await healthMod.default({ method: 'GET', headers: {} }, res);
      expect(body.webpush_configured).toBe(false);

      process.env.VAPID_PRIVATE_KEY = 'secret-private-test-key';
      process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'public-test-key';
      await healthMod.default({ method: 'GET', headers: {} }, res);
      expect(body.webpush_configured).toBe(true);
      expect(JSON.stringify(body)).not.toContain('secret-private-test-key');
    } finally {
      if (prevPriv === undefined) delete process.env.VAPID_PRIVATE_KEY;
      else process.env.VAPID_PRIVATE_KEY = prevPriv;
      if (prevPub === undefined) delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      else process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = prevPub;
    }
  });

  it('DistributionHealthCard wires VAPID badge, Send Test Push, Weekly Recap, and lazy 60-Second Sandbox', () => {
    const src = read('src/components/commander/DistributionHealthCard.jsx');
    expect(src).toContain('/api/commander/health');
    expect(src).toContain('/api/commander/notifications/test-push');
    expect(src).toContain('Send Test Push');
    expect(src).toContain('VAPID Configured');
    expect(src).toContain('/api/commander/broadcasts/weekly-recap');
    expect(src).toContain('Preview &amp; Publish Weekly Recap');
    expect(src).toContain('Launch 60-Second Sandbox');
    expect(src).toContain("import('./SandboxPreviewModal')");
  });
});

describe('Wave V.2 — Two-Way SMS Waitlist Reply Parser & Webhook', () => {
  it('parses checkin, extend, cancel, status, and unknown commands accurately', () => {
    for (const txt of ['Y', 'yes', 'HERE!', 'checkin', 'check-in']) {
      expect(parseSmsReplyCommand(txt).command, txt).toBe('checkin');
    }
    for (const txt of ['15', '+15', 'EXTEND', 'late']) {
      const res = parseSmsReplyCommand(txt);
      expect(res.command, txt).toBe('extend');
      expect(res.minutes).toBe(15);
    }
    for (const txt of ['N', 'no', 'DROP', 'cancel', 'LEAVE']) {
      expect(parseSmsReplyCommand(txt).command, txt).toBe('cancel');
    }
    for (const txt of ['STATUS', 'pos', 'position']) {
      expect(parseSmsReplyCommand(txt).command, txt).toBe('status');
    }
    expect(parseSmsReplyCommand('hello there').command).toBe('unknown');
    expect(normalizePhoneDigits('+1 (512) 555-0199')).toBe('5125550199');
  });

  it('escapes XML safely in TwiML and verifies Twilio HMAC-SHA1 signatures with timingSafeEqual', () => {
    const xml = buildTwimlResponse('Table <1> & "2" Ready');
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('Table &lt;1&gt; &amp; &quot;2&quot; Ready');
    expect(escapeXml("Player's Seat")).toBe('Player&apos;s Seat');

    const token = 'test_twilio_auth_token_123';
    const url = 'https://commander.smarter.poker/api/commander/waitlist/sms-reply';
    const params = { Body: 'YES', From: '+15125550199' };
    const sorted = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], '');
    const validSig = crypto.createHmac('sha1', token).update(url + sorted).digest('base64');

    expect(verifyTwilioRequestSignature(token, validSig, [url], params)).toBe(true);
    expect(verifyTwilioRequestSignature(token, 'spoofed-signature', [url], params)).toBe(false);
  });
});

describe('Wave V.3 — Recurring Home-Game Series Engine & Auto-Promote Waitlist', () => {
  it('generates weekly, biweekly, and monthly series capped at 12 occurrences', () => {
    const weekly = generateRecurringOccurrences({
      startDate: '2026-12-04',
      cadence: 'weekly',
      count: 20, // should clamp to MAX_SERIES_OCCURRENCES (12)
      startTime: '19:30',
    });
    expect(weekly).toHaveLength(MAX_SERIES_OCCURRENCES);
    expect(weekly[0].scheduled_date).toBe('2026-12-04');
    expect(weekly[1].scheduled_date).toBe('2026-12-11');

    const biweekly = generateRecurringOccurrences({
      startDate: '2026-12-04',
      cadence: 'biweekly',
      count: 3,
    });
    expect(biweekly.map((o) => o.scheduled_date)).toEqual(['2026-12-04', '2026-12-18', '2027-01-01']);

    const monthly = generateRecurringOccurrences({
      startDate: '2026-01-31',
      cadence: 'monthly',
      count: 3,
    });
    expect(monthly.map((o) => o.scheduled_date)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
  });

  it('selects earliest waitlisted RSVP with a 15-minute claim expiry and computes attendance reliability', () => {
    const fixedNow = Date.UTC(2026, 11, 3, 18, 0, 0);
    const promo = selectNextWaitlistPromotion(
      [
        { id: 'r1', user_id: 'u1', response: 'yes', is_confirmed: true, responded_at: '2026-12-03T10:00:00Z' },
        { id: 'r3', user_id: 'u3', response: 'waitlist', is_confirmed: false, responded_at: '2026-12-03T12:00:00Z' },
        { id: 'r2', user_id: 'u2', response: 'waitlist', is_confirmed: false, responded_at: '2026-12-03T11:00:00Z' },
      ],
      { nowMs: fixedNow }
    );
    expect(promo.promoted?.id).toBe('r2');
    expect(promo.claim_window_minutes).toBe(15);
    expect(promo.claim_expires_at).toBe('2026-12-03T18:15:00.000Z');
    expect(promo.remaining_waitlist_count).toBe(1);

    const reliability = computeAttendanceReliability([
      { checked_in_at: '2026-11-01T20:00:00Z', flaked: false },
      { checked_in_at: '2026-11-08T20:00:00Z', flaked: false },
      { checked_in_at: '2026-11-15T20:00:00Z', flaked: false },
      { flaked: true },
    ]);
    expect(reliability).toEqual({
      score: 75,
      attended: 3,
      noShows: 1,
      total: 4,
      tier: 'reliable',
    });
  });
});

describe('Wave V.4 — Multi-Venue / Charity Operator Roll-Up', () => {
  it('aggregates open tables, waitlists, dealer downs, payouts, and W-2G / CTR flags across venues', () => {
    const rollup = aggregateMultiVenueRollup({
      venues: [
        { id: 101, name: 'Austin Card House', city: 'Austin', state: 'TX' },
        { id: 102, name: 'Dallas Charity Club', city: 'Dallas', state: 'TX' },
      ],
      tables: [
        { venue_id: 101, status: 'in_use' },
        { venue_id: 101, status: 'available' },
        { venue_id: 102, status: 'in_use' },
      ],
      waitlist: [
        { venue_id: 101, status: 'waiting' },
        { venue_id: 101, status: 'called' },
        { venue_id: 102, status: 'seated' },
      ],
      rotations: [
        { venue_id: 101 },
        { venue_id: 101 },
        { venue_id: 102 },
      ],
      cashTransactions: [
        { venue_id: 101, type: 'payout', amount: 12000, player_name: 'High Roller' },
        { venue_id: 102, type: 'cashout', amount: 850, player_name: 'Regular Player' },
      ],
      taxEvents: [
        { venue_id: 101, w2g_generated: false, withholding_required: true },
      ],
    });

    expect(rollup.totals.venue_count).toBe(2);
    expect(rollup.totals.open_tables).toBe(2);
    expect(rollup.totals.active_waitlist).toBe(2);
    expect(rollup.totals.shift_dealer_downs).toBe(3);
    expect(rollup.totals.recent_payouts_total).toBe(12850);
    expect(rollup.totals.w2g_pending_flags).toBe(1);
    expect(rollup.totals.ctr_flags).toBe(1);
  });

  it('analytics.js lazy-loads MultiVenueRollupPanel via next/dynamic ssr: false', () => {
    const src = read('pages/commander/analytics.js');
    expect(src).toContain("import('../../src/components/commander/analytics/MultiVenueRollupPanel')");
    expect(src).toContain('<MultiVenueRollupPanel />');
  });
});

describe('Wave V.5 — Player-Driven Interest Lists Crowd-Trigger', () => {
  it('groups active waiting entries by (game_type, stakes) and flags ready_to_launch >= 5', () => {
    expect(DEFAULT_INTEREST_THRESHOLD).toBe(5);
    const rows = [
      { id: '1', game_type: 'plo', stakes: '2/5', status: 'waiting', signup_method: 'web', checked_in_at: '2026-12-01T18:00:00Z' },
      { id: '2', game_type: 'PLO', stakes: '$2/$5', status: 'waiting', signup_method: 'walk_in' },
      { id: '3', game_type: 'PLO', stakes: '$2/$5', status: 'waiting', signup_method: 'web' },
      { id: '4', game_type: 'PLO', stakes: '$2/$5', status: 'waiting', signup_method: 'walk_in' },
      { id: '5', game_type: 'PLO', stakes: '$2/$5', status: 'waiting', signup_method: 'web', checked_in_at: '2026-12-01T18:00:00Z' },
      { id: '6', game_type: 'nlh', stakes: '1/3', status: 'waiting', signup_method: 'web' },
      { id: '7', game_type: 'nlh', stakes: '1/3', status: 'seated', signup_method: 'walk_in' },
    ];
    const groups = evaluateInterestTriggers(rows);
    expect(groups[0].game_type).toBe('PLO');
    expect(groups[0].stakes).toBe('$2/$5');
    expect(groups[0].count).toBe(5);
    expect(groups[0].ready_to_launch).toBe(true);
    expect(groups[0].players_needed).toBe(0);
    expect(groups[1].ready_to_launch).toBe(false);
    expect(groups[1].players_needed).toBe(4);
  });

  it('open-game.js lazy-loads InterestTriggerBanner via next/dynamic ssr: false', () => {
    const src = read('pages/commander/open-game.js');
    expect(src).toContain("import('../../src/components/commander/games/InterestTriggerBanner')");
    expect(src).toContain('<InterestTriggerBanner');
  });
});

describe('Wave V.6 — Pre-Order Chips / Digital Rebuy Queue', () => {
  it('validates stage transitions, computes denomination totals, and round-trips floor call serialization', () => {
    expect(computeDenominationTotal({ '5': 20, '25': 8, '100': 2 })).toBe(500);
    expect(validateChipPreorderTransition('requested', 'racked').ok).toBe(true);
    expect(validateChipPreorderTransition('racked', 'delivered').ok).toBe(true);
    expect(validateChipPreorderTransition('delivered', 'racked').ok).toBe(false);
    expect(validateChipPreorderTransition('cancelled', 'delivered').ok).toBe(false);

    const desc = serializeChipPreorderDescription({
      stage: 'requested',
      player_name: 'Jordan Lee',
      seat_number: 4,
      denominations: { '5': 10, '25': 6, '100': 3 },
    });
    const parsed = parseChipPreorderRow({
      id: 'fc-1',
      venue_id: 1,
      table_number: 7,
      reason: 'chip_fill',
      description: desc,
      status: 'pending',
    });
    expect(parsed.call_type).toBe('chip_runner');
    expect(parsed.stage).toBe('requested');
    expect(parsed.total_amount).toBe(500);
    expect(parsed.seat_number).toBe(4);
  });

  it('cashier.js lazy-loads ChipPreorderQueuePanel via next/dynamic ssr: false', () => {
    expect(read('pages/commander/cashier.js')).not.toContain("from '../../src/components/commander/cashier/ChipPreorderQueuePanel'");
    const src = read('src/components/commander/cashier/CashierToolsPanel.jsx');
    expect(src).toContain("dynamic(() => import('./ChipPreorderQueuePanel'), { ssr: false");
    expect(src).toContain('<ChipPreorderQueuePanel venueId={venueId} member={selectedPlayer} />');
  });
});

describe('Wave V.7 — Waitlist Transparency & Anti-Bump Audit Trail', () => {
  it('shows reviewed moves without disclosing arbitrary notes', () => {
    const telemetry = computeWaitlistFairnessTelemetry({ auditLogs: [
      { action: 'reorder', metadata: { reason: 'Manager Direction', from_rank: 2, to_rank: 1 } },
      { action: 'reorder', metadata: { reason: 'private note', from_rank: 3, to_rank: 2 } },
    ] });
    expect(telemetry.audit_entries[0]).toMatchObject({ reason: 'Manager Direction', from_rank: 2, to_rank: 1 });
    expect(telemetry.audit_entries[1]).not.toHaveProperty('reason');
    expect(telemetry.manual_skip_count).toBe(2);
  });

  it('computes call-to-seat average, manual skips, priority rate, and redacts player PII', () => {
    const telemetry = computeWaitlistFairnessTelemetry({
      waitlistRows: [
        {
          status: 'seated',
          signup_method: 'web',
          checked_in_at: '2026-12-03T17:50:00Z',
          pass_count: 0,
          last_called_at: '2026-12-03T18:00:00Z',
          seated_at: '2026-12-03T18:04:00Z',
        },
        {
          status: 'seated',
          signup_method: 'web',
          pass_count: 1,
          last_called_at: '2026-12-03T18:10:00Z',
          seated_at: '2026-12-03T18:16:00Z',
        },
      ],
      auditLogs: [
        {
          id: 'al-1',
          action: 'waitlist_manual_skip',
          target_type: 'commander_waitlist',
          target_name: 'Johnathan Doe 512-555-9999',
          actor_name: 'Floor Boss',
          created_at: '2026-12-03T18:12:00Z',
        },
      ],
    });

    expect(telemetry.avg_call_to_seat_minutes).toBe(5);
    expect(telemetry.manual_skip_count).toBe(2);
    expect(telemetry.checked_in_priority_rate).toBe(50);
    expect(telemetry.audit_entries[0].player_display).toBe('Johnathan D.');
    expect(telemetry.audit_entries[0].player_display).not.toContain('512-555-9999');
  });

  it('waitlist/desk.js lazy-loads WaitlistFairnessDrawer via next/dynamic ssr: false', () => {
    const src = read('pages/commander/waitlist/desk.js');
    expect(src).toContain("import('../../../src/components/commander/waitlist/WaitlistFairnessDrawer')");
    expect(src).toContain('<WaitlistFairnessDrawer');
  });
});

describe('Wave V.8 — One-Tap Weekly Room Recap Publisher', () => {
  it('computes 7-day recap metrics, deterministic ISO week key, and PII-redacted social copy', () => {
    const weekKey = getIsoWeekKey(new Date('2026-12-03T12:00:00Z'));
    expect(weekKey).toMatch(/^\d{4}-W\d{2}$/);

    const recap = computeWeeklyRecapMetrics({
      venueId: 42,
      venueName: 'Riverfront Poker Club',
      weekKey,
      games: [
        { game_type: 'NLH', stakes: '$1/$3', started_at: '2026-12-04T20:00:00Z' },
        { game_type: 'NLH', stakes: '$1/$3', started_at: '2026-12-04T20:30:00Z' },
        { game_type: 'PLO', stakes: '$2/$5', started_at: '2026-12-05T19:00:00Z' },
      ],
      highHands: [
        { prize_amount: 500 },
        { prize_amount: 1000 },
      ],
      waitlist: [{ game_type: 'NLH', stakes: '$1/$3', created_at: '2026-12-04T20:15:00Z' }],
    });

    expect(recap.tables_run).toBe(3);
    expect(recap.high_hand_total_paid).toBe(1500);
    expect(recap.top_stakes).toBe('$1/$3 NLH');
    expect(recap.event_key).toBe(`weekly_recap:42:${weekKey}`);
    expect(recap.preview_copy).toContain('WEEKLY ROOM RECAP: Riverfront Poker Club');

    const formatted = formatSocialEventPost('weekly_recap', recap);
    expect(formatted.metadata.commander_event_type).toBe('weekly_recap');
  });
});

describe('Wave V.9 — Offline Conflict Resolution Bus & Drawer', () => {
  beforeEach(() => {
    clearConflicts();
  });

  it('records, lists, subscribes, and resolves 409 conflicts emitted by resilientWrite', async () => {
    const observed = [];
    const unsub = subscribeConflicts((items) => observed.push(items.length));

    const conflictFetch = vi.fn(async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        success: false,
        error: { message: 'Record Updated On Another Terminal' },
        server_state: { status: 'seated', seat_number: 5 },
      }),
    }));

    const writeRes = await resilientWrite(
      '/api/commander/waitlist/123',
      { method: 'PATCH', body: { status: 'called' } },
      {
        actionType: 'waitlist_call',
        label: 'Call Player On Waitlist',
        entityKey: 'waitlist:123',
        fetchImpl: conflictFetch,
      }
    );

    expect(writeRes.status).toBe(409);
    expect(writeRes.conflict).toBe(true);
    const list = listConflicts();
    expect(list).toHaveLength(1);
    expect(list[0].entityKey).toBe('waitlist:123');
    expect(list[0].serverState).toEqual({ status: 'seated', seat_number: 5 });
    expect(observed).toContain(1);

    const resolved = resolveConflict(list[0].id, 'accept_server');
    expect(resolved.resolved).toBe(true);
    expect(listConflicts()).toHaveLength(0);
    unsub();
  });

  it('CommanderPowerHost lazy-loads ConflictResolutionDrawer via next/dynamic ssr: false', () => {
    const src = read('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(src).toContain("import('../ConflictResolutionDrawer')");
    expect(src).toContain('<ConflictResolutionDrawer />');
  });
});

describe('Wave V.10 — Shift Handover Brief & Floor Incident Log', () => {
  it('builds handover brief with open tables, unresolved calls, compliance flags, redacted high hand, and incidents', () => {
    const brief = buildShiftHandoverBrief({
      tables: [{ id: 't1', table_number: 1, game_type: 'NLH', stakes: '$1/$3', status: 'in_use', player_count: 8, max_seats: 9 }],
      waitlist: [{ id: 'w1', status: 'waiting' }, { id: 'w2', status: 'called' }],
      floorCalls: [{ id: 'fc1', status: 'pending', reason: 'dispute' }],
      taxEvents: [{ id: 'tx1', event_type: 'w2g', gross_amount: 6000, net_amount: 5500, w2g_generated: false, withholding_required: false }],
      highHands: [{ id: 'hh1', player_name: 'Alice Smith', hand_rank: 'Quad Aces', prize_amount: 500, table_number: 1 }],
      incidentLogs: [
        {
          id: 'al1',
          target_name: 'Table 1 String Bet Ruling',
          actor_name: 'Floor Manager',
          metadata: { category: 'ruling', severity: 'normal', table_number: 1, summary: 'Table 1 String Bet Ruling' },
        },
      ],
    });

    expect(brief.open_tables_count).toBe(1);
    expect(brief.active_waitlist_count).toBe(2);
    expect(brief.unresolved_calls_count).toBe(1);
    expect(brief.pending_compliance_count).toBe(1);
    expect(brief.current_high_hand.player_display).toBe('Alice S.');
    expect(brief.shift_incidents[0].summary).toBe('Table 1 String Bet Ruling');
  });

  it('floor-calls.js excludes ShiftHandoverPanel so Floor Calls stays focused on rapid call clearing', () => {
    const src = read('pages/commander/floor-calls.js');
    expect(src).not.toContain('<ShiftHandoverPanel');
  });
});

describe('Wave V.11 — Player Self-Exclusion & Responsible Gaming Guardrail', () => {
  it('evaluates active exclusions, note tags, expired cooling-off windows, and promo blast filtering', async () => {
    const futureIso = new Date(Date.now() + 86400000).toISOString();
    const pastIso = new Date(Date.now() - 86400000).toISOString();

    const tag = buildSelfExclusionNoteTag({ exclusionType: 'cooling_off', expiresAt: futureIso });
    expect(parseSelfExclusionNoteTag(`VIP ${tag}`)).toEqual({
      exclusion_type: 'cooling_off',
      expires_at: futureIso,
    });
    expect(stripSelfExclusionNoteTag(`VIP ${tag}`)).toBe('VIP');

    expect(
      evaluateMemberExclusionRecord({ member: { id: 'm1', membership_status: 'active', notes: tag } }).excluded
    ).toBe(true);
    expect(
      evaluateMemberExclusionRecord({
        member: {
          id: 'm2',
          membership_status: 'active',
          notes: buildSelfExclusionNoteTag({ exclusionType: 'cooling_off', expiresAt: pastIso }),
        },
      }).excluded
    ).toBe(false);
    expect(
      evaluateMemberExclusionRecord({ member: { id: 'm3', membership_status: 'self_excluded', notes: '' } }).excluded
    ).toBe(true);

    const filtered = filterExcludedPlayerIds(['p1', 'p2', 'p3'], ['p2']);
    expect(filtered).toEqual({
      allowedPlayerIds: ['p1', 'p3'],
      excludedPlayerIds: ['p2'],
    });

    // Mock Supabase checkPlayerSelfExclusion
    const mockSupabase = {
      from: (table) => ({
        select: () => ({
          eq: () => ({
            is: () => ({
              limit: async () =>
                table === 'commander_self_exclusions'
                  ? {
                      data: [
                        {
                          id: 'ex-1',
                          player_id: 'p-excluded',
                          venue_id: 10,
                          exclusion_type: 'self_exclusion',
                          exclusion_status: 'active',
                          scope: 'venue',
                          expires_at: futureIso,
                          lifted_at: null,
                        },
                      ],
                      error: null,
                    }
                  : { data: [], error: null },
            }),
          }),
        }),
      }),
    };
    const verdict = await checkPlayerSelfExclusion(mockSupabase, {
      venueId: 10,
      playerId: 'p-excluded',
    });
    expect(verdict.excluded).toBe(true);
    expect(verdict.source).toBe('commander_self_exclusions');
  });

  it('wires self-exclusion guard into waitlist checkin, tournament register, and fill-table broadcasts', () => {
    expect(read('pages/api/waitlist/checkin.js')).toContain('checkPlayerSelfExclusion');
    expect(read('pages/api/waitlist/checkin.js')).toContain('SELF_EXCLUDED');
    expect(read('pages/api/tournaments/[id]/register.js')).toContain('checkPlayerSelfExclusion');
    expect(read('pages/api/broadcasts/fill-table.js')).toContain('getExcludedPlayerIdsForVenue');
    expect(read('pages/api/broadcasts/fill-table.js')).toContain('excludePlayerIds');
  });
});

describe('Wave V.12 — Zero-Leak 60-Second Guided Sandbox Preview', () => {
  it('simulates opening tables, calling waitlists, posting high hands, and Wall-TV board purely in-memory', () => {
    expect(SANDBOX_TOUR_STEPS).toHaveLength(4);
    let state = createSandboxState('Test Room');
    expect(state.sandbox).toBe(true);
    expect(state.zero_leak).toBe(true);
    expect(state.tables.length).toBe(3);

    state = sandboxOpenTable(state, { gameType: 'PLO', stakes: '$2/$5' });
    expect(state.tables.length).toBe(4);
    expect(state.completedSteps).toContain('open_table');

    state = sandboxAddWaitlist(state, { playerName: 'Devon C.', gameType: 'PLO', stakes: '$2/$5' });
    state = sandboxCallNextPlayer(state);
    expect(state.completedSteps).toContain('call_waitlist');
    expect(state.waitlist.some((w) => w.status === 'called')).toBe(true);

    state = sandboxPostHighHand(state, { playerName: 'Devon C.', handRank: 'Royal Flush', prizeAmount: 1500, tableNumber: 4 });
    expect(state.highHand.hand_rank).toBe('Royal Flush');
    expect(state.completedSteps).toContain('post_high_hand');

    const tv = sandboxBuildTvBoard(state);
    expect(tv.sandbox).toBe(true);
    expect(tv.totalOpenTables).toBe(4);
    expect(tv.highHand.prize_amount).toBe(1500);
  });

  it('LAW: Sandbox simulator & modal contain ZERO fetch, ZERO Supabase, and ZERO network I/O', () => {
    for (const rel of [
      'src/lib/commander/sandboxPreview.js',
      'src/components/commander/SandboxPreviewModal.jsx',
    ]) {
      const src = read(rel)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
      expect(src, `${rel} must never call fetch()`).not.toMatch(/\bfetch\s*\(/);
      expect(src, `${rel} must never call commanderFetch`).not.toContain('commanderFetch');
      expect(src, `${rel} must never import supabase`).not.toMatch(/supabase/i);
      expect(src, `${rel} must never import XMLHttpRequest`).not.toContain('XMLHttpRequest');
    }
  });
});

describe('Wave V.13 — API Hygiene (0/0/0) & Zero Client Crypto Polyfill Contracts', () => {
  const WAVE_V_ROUTES = [
    'pages/api/notifications/test-push.js',
    'pages/api/waitlist/sms-reply.js',
    'pages/api/home-games/recurring.js',
    'pages/api/analytics/multi-venue-rollup.js',
    'pages/api/games/interest-trigger.js',
    'pages/api/cashier/chip-preorder.js',
    'pages/api/waitlist/audit-trail.js',
    'pages/api/broadcasts/weekly-recap.js',
    'pages/api/floor/shift-handover.js',
    'pages/api/compliance/self-exclusion.js',
  ];

  it('every Wave V API route passes scanApiHygieneFile with 0/0/0 defects and enforces rate limiting + Cache-Control', () => {
    for (const rel of WAVE_V_ROUTES) {
      const src = read(rel);
      const res = scanApiHygieneFile(src);
      expect(res, `${rel} hygiene defects`).toEqual({
        missing_no_store: 0,
        raw_error_leak: 0,
        soft_200_failure: 0,
      });
      expect(src, `${rel} must call applyRateLimit`).toMatch(/\bapplyRateLimit\s*\(/);
      expect(src, `${rel} must set Cache-Control`).toMatch(/Cache-Control/i);
    }
  });

  it('zero client-imported Wave V modules import Node built-in crypto', () => {
    const clientFiles = [
      'src/lib/commander/smsReplyParser.js',
      'src/lib/commander/recurringSeries.js',
      'src/lib/commander/interestTrigger.js',
      'src/lib/commander/conflictBus.js',
      'src/lib/commander/sandboxPreview.js',
      'src/components/commander/analytics/MultiVenueRollupPanel.jsx',
      'src/components/commander/games/InterestTriggerBanner.jsx',
      'src/components/commander/cashier/ChipPreorderQueuePanel.jsx',
      'src/components/commander/waitlist/WaitlistFairnessDrawer.jsx',
      'src/components/commander/ConflictResolutionDrawer.jsx',
      'src/components/commander/floor/ShiftHandoverPanel.jsx',
      'src/components/commander/SandboxPreviewModal.jsx',
      'src/components/commander/DistributionHealthCard.jsx',
    ];
    for (const rel of clientFiles) {
      const src = read(rel);
      expect(src, `${rel} must never import Node crypto`).not.toMatch(/from\s+['"](?:node:)?crypto['"]|require\(\s*['"](?:node:)?crypto['"]\s*\)/);
    }
  });
});
