/**
 * Phase 5 Worker 2 Law & Unit Test Suite:
 * - Compliance Dossier, IRS Form W-2G / 1099-MISC HTML & IRIS CSV
 * - Dealer Toke Pool Exact-Cent Reconciliation (JSON / CSV / HTML)
 * - Native Apple Wallet & Google Wallet Pass Payload + HMAC Verification
 * - Sponsor Metric Beacon, OpenGraph Social Preview SVG, Public Live Prize Pool, Quick-Lookup
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildIrsTaxFormHtml,
  buildIrsIrisBatchCsv,
  buildRegulatoryCloseoutDossierHtml,
  buildDealerTokeDistribution,
  buildDealerTokeReportCsv,
  buildDealerTokeReportHtml,
  buildNativeWalletPassPayload,
  verifyWalletPassToken,
} from '../../src/lib/commander/freerollCompliancePack';
import { buildFreerollOgSvg } from '../../pages/api/og/freeroll-card/[id]';

const ROOT = join(__dirname, '..', '..');

const OWNED_SOURCE_FILES = [
  'src/lib/commander/freerollCompliancePack.js',
  'pages/api/freerolls/[id]/closeout-packet.js',
  'pages/api/freerolls/[id]/toke-report.js',
  'pages/api/freerolls/[id]/wallet-pass.js',
  'pages/api/freerolls/[id]/sponsor-metric.js',
  'pages/api/og/freeroll-card/[id].js',
  'pages/api/freerolls/public.js',
  'pages/api/freerolls/quick-lookup.js',
];

const FREEROLL_ID = '11111111-1111-4111-8111-111111111111';
const PLAYER_ID = '22222222-2222-4222-8222-222222222222';
const QUAL_ID = '33333333-3333-4333-8333-333333333333';
const TOURNAMENT_ID = '44444444-4444-4444-8444-444444444444';

function createMockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    headersSent: false,
    body: null,
    headers,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
    send(payload) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
  };
  return res;
}

describe('Phase 5 Worker 2: Static Law Compliance Across All 8 Owned Source Files', () => {
  it('contains zero .toISOString().slice(, zero baby blue, zero em-dashes, and zero .limit(> 1000)', () => {
    for (const rel of OWNED_SOURCE_FILES) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(src, `${rel} must not use .toISOString().slice(`).not.toMatch(/\.toISOString\(\)\s*\.slice\(/);
      expect(src, `${rel} must not use baby blue #0ea5e9`).not.toMatch(/#0ea5e9/i);
      expect(src, `${rel} must not contain em-dash`).not.toContain('\u2014');
      for (const m of src.matchAll(/\.limit\(\s*(\d[\d_]*)\s*\)/g)) {
        const n = Number(m[1].replace(/_/g, ''));
        expect(n, `${rel} .limit(${n}) exceeds 1000`).toBeLessThanOrEqual(1000);
      }
    }
  });
});

describe('freerollCompliancePack.js pure builders', () => {
  const sampleFreeroll = {
    id: FREEROLL_ID,
    venue_id: 42,
    name: 'Quarterly $25K Championship <script>alert(1)</script>',
    qualification_type: 'cash_hours',
    qualification_threshold: 40,
    scheduled_date: '2026-12-20T18:00:00Z',
    prize_pool: 25000,
    progressive_pool_accrued: 2500,
    status: 'completed',
    chop_agreement: { method: 'ICM', approved_by: 'Floor Mike', players: ['p1', 'p2'] },
    settings: {
      bonus_chips: { dealer_addon_enabled: true, dealer_addon_fee: 20, dealer_addon_chips: 5000 },
    },
  };

  const sampleVenue = {
    id: 42,
    name: 'Smarter Poker Club',
    address: '100 Main St',
    city: 'Austin',
    state: 'TX',
    zip: '78701',
    latitude: 30.2672,
    longitude: -97.7431,
  };

  it('buildIrsTaxFormHtml renders XSS-escaped print-ready W-2G / 1099-MISC with masked EIN fallback and dual signature lines', () => {
    const html = buildIrsTaxFormHtml({
      freeroll: sampleFreeroll,
      venue: sampleVenue,
      winner: {
        player_name: 'Alice <b>Winner</b>',
        player_id: PLAYER_ID,
        gross_amount: 6500,
        tin: '123-45-6789',
        chop_adjusted: true,
      },
      formType: 'W-2G',
      taxYear: 2026,
    });

    expect(html).toContain('IRS Form W-2G (Recipient Copy)');
    expect(html).toContain('XX-XXXXXXX');
    expect(html).toContain('XXX-XX-6789');
    expect(html).toContain('$6,500.00');
    expect(html).toContain('Chop-Adjusted');
    expect(html).toContain('Recipient / Winner Signature');
    expect(html).toContain('Authorized Payer / Floor Director Signature');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<b>Winner</b>');
    expect(html).toContain('&lt;b&gt;Winner&lt;/b&gt;');
    expect(html).not.toContain('\u2014');
  });

  it('buildIrsIrisBatchCsv guards formula injection and classifies $600 (1099-MISC) vs $5,000 (W-2G)', () => {
    const csv = buildIrsIrisBatchCsv({
      freeroll: sampleFreeroll,
      venue: sampleVenue,
      winners: [
        { player_name: '=CMD|calc', player_id: 'p1', gross_amount: 5200 },
        { player_name: '+SUM(A1:A2)', player_id: 'p2', gross_amount: 1200 },
        { player_name: '-1+1', player_id: 'p3', gross_amount: 600 },
        { player_name: '@RISK', player_id: 'p4', gross_amount: 599.99 },
      ],
      taxYear: 2026,
    });

    const lines = csv.split('\n');
    expect(lines[0]).toBe(
      'TaxYear,FormType,PayerName,PayerTIN,RecipientName,RecipientID,GrossProceeds,EventDate,EventName,ChopAdjusted'
    );
    expect(lines).toHaveLength(4); // header + 3 reportable ($5200, $1200, $600); excludes $599.99
    expect(lines[1]).toContain('W-2G');
    expect(lines[1]).toContain("'=CMD|calc");
    expect(lines[2]).toContain('1099-MISC');
    expect(lines[2]).toContain("'+SUM(A1:A2)");
    expect(lines[3]).toContain('1099-MISC');
    expect(lines[3]).toContain("'-1+1");
    expect(csv).not.toContain('@RISK');
  });

  it('buildRegulatoryCloseoutDossierHtml combines all 6 compliance sections and escapes HTML', () => {
    const html = buildRegulatoryCloseoutDossierHtml({
      freeroll: sampleFreeroll,
      venue: sampleVenue,
      snapshot: {
        id: 'snap-1',
        created_at: '2026-12-19T23:59:00Z',
        frozen_by_name: 'TD Sarah',
        qualified_count: 64,
        alternate_count: 12,
        total_tracked: 110,
      },
      auditLogs: [
        {
          created_at: '2026-12-19T22:00:00Z',
          actor_name: 'Floor <img src=x>',
          action: 'freeze_cutoff',
          target_name: 'Quarterly',
          changes: { status: 'closed' },
        },
      ],
      disputes: [
        {
          player_name: 'Bob Dispute',
          session_date: '2026-12-15',
          table_number: 5,
          claimed_minutes: 120,
          approved_minutes: 90,
          status: 'approved',
          reviewer_notes: 'Verified with camera',
        },
      ],
      winners: [{ place: 1, player_name: 'Alice Winner', gross_amount: 8000 }],
      chopAgreement: sampleFreeroll.chop_agreement,
      taxEvents: [],
    });

    expect(html).toContain('1. Event Summary &amp; Official 1-Page Rules');
    expect(html).toContain('2. Frozen Qualification Cutoff Snapshot');
    expect(html).toContain('3. Staff Audit Diff Log');
    expect(html).toContain('4. Missing-Hours Dispute Resolutions');
    expect(html).toContain('5. Final Payouts &amp; Chop Agreement');
    expect(html).toContain('6. IRS 1099-MISC / W-2G Tax Summary');
    expect(html).toContain('TD Sarah');
    expect(html).toContain('Bob Dispute');
    expect(html).toContain('Alice Winner');
    expect(html).not.toContain('<img src=x>');
    expect(html).not.toContain('<script>alert(1)</script>');
  });

  it('buildDealerTokeDistribution reconciles exact cents across uneven splits and builds CSV/HTML', () => {
    const dist = buildDealerTokeDistribution({
      freeroll: sampleFreeroll,
      qualifications: [
        { dealer_addon_paid: true, dealer_addon_amount: 20 },
        { dealer_addon_paid: true, dealer_addon_amount: 20 },
        { dealer_addon_paid: true, dealer_addon_amount: 20 },
        { dealer_addon_paid: true, dealer_addon_amount: 20 },
        { dealer_addon_paid: true, dealer_addon_amount: 20 },
        { dealer_addon_paid: false, dealer_addon_amount: 20 },
      ],
      rotations: [
        { dealer_id: 'd1', dealer_name: 'Dealer One', duration_minutes: 30 },
        { dealer_id: 'd2', dealer_name: 'Dealer Two', duration_minutes: 30 },
        { dealer_id: 'd3', dealer_name: 'Dealer Three', duration_minutes: 30 },
      ],
    });

    expect(dist.total_addon_collected).toBe(100);
    expect(dist.addon_paid_count).toBe(5);
    expect(dist.dealer_count).toBe(3);
    expect(dist.reconciled).toBe(true);
    const sumCents = dist.dealers.reduce((s, d) => s + d.share_cents, 0);
    expect(sumCents).toBe(10000);
    const sumDollars = Math.round(dist.dealers.reduce((s, d) => s + d.share_amount, 0) * 100) / 100;
    expect(sumDollars).toBe(100);

    const csv = buildDealerTokeReportCsv(dist);
    expect(csv).toContain('Dealer One');
    expect(csv).toContain('33.34');
    const html = buildDealerTokeReportHtml(dist, { venue: sampleVenue });
    expect(html).toContain('Dealer Add-On Toke Pool Reconciliation');
    expect(html).toContain('$100.00');
  });

  it('buildNativeWalletPassPayload generates Apple pass.json, Google eventTicketObject, geofence & verifiable HMAC token', () => {
    const payload = buildNativeWalletPassPayload({
      freeroll: sampleFreeroll,
      qualification: {
        id: QUAL_ID,
        player_id: PLAYER_ID,
        player_name: 'Jordan Ace',
        starting_chips: 15000,
        bonus_chips: 5000,
        seat_draw_table: 4,
        seat_draw_seat: 7,
        is_qualified: true,
        is_alternate: false,
      },
      venue: sampleVenue,
      origin: 'https://commander.smarter.poker',
    });

    expect(payload.qr_payload).toBe(`FREEROLL:${FREEROLL_ID}:${PLAYER_ID}`);
    expect(payload.apple_pass_json.formatVersion).toBe(1);
    expect(payload.apple_pass_json.barcode.message).toBe(payload.qr_payload);
    expect(payload.apple_pass_json.locations).toHaveLength(1);
    expect(payload.apple_pass_json.locations[0].latitude).toBe(30.2672);
    expect(payload.apple_pass_json.eventTicket.secondaryFields[0].value).toBe('TABLE 4 \u00b7 SEAT 7');
    expect(payload.google_wallet_object.seatInfo.seat.defaultValue.value).toBe('TABLE 4 \u00b7 SEAT 7');
    expect(payload.google_wallet_object.barcode.value).toBe(payload.qr_payload);
    expect(typeof payload.signing_status.apple_signing_configured).toBe('boolean');
    expect(typeof payload.signing_status.google_signing_configured).toBe('boolean');

    const verified = verifyWalletPassToken(payload.verification_token);
    expect(verified).toBeTruthy();
    expect(verified.f).toBe(FREEROLL_ID);
    expect(verified.p).toBe(PLAYER_ID);
    expect(verifyWalletPassToken(`${payload.verification_token}tampered`)).toBeNull();
  });

  it('buildFreerollOgSvg renders 1200x630 #SMARTERDESIGN SVG and escapes XML', () => {
    const svg = buildFreerollOgSvg({
      clubName: 'Smarter <Club>',
      eventTitle: 'Sunday $10K Free Roll',
      prizePoolLabel: '$10,000 GTD',
      qualRuleLabel: 'Log 20+ Live Cash Hours',
      scheduledLabel: 'Sun, Dec 20, 2026',
      qualifiedLabel: '42 Qualified',
      isFallback: false,
    });
    expect(svg).toContain('width="1200" height="630"');
    expect(svg).toContain('#0D192E');
    expect(svg).toContain('#1054AE');
    expect(svg).toContain('SMARTER &lt;CLUB&gt;');
    expect(svg).not.toContain('#0ea5e9');
  });
});

describe('Phase 5 Worker 2 API Route Handlers (mocked Supabase & Auth)', () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  });

  it('sponsor-metric.js validates UUID & metric and invokes commander_freeroll_record_sponsor_metric RPC', async () => {
    const rpcMock = vi.fn().mockResolvedValue({
      data: { status: 'ok', sponsor_impressions: 12, sponsor_clicks: 3 },
      error: null,
    });
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => ({ rpc: rpcMock }),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({
      applyRateLimit: () => true,
      LIMITS: { read: {}, write: {} },
    }));

    const { default: handler } = await import('../../pages/api/freerolls/[id]/sponsor-metric');

    const badRes = createMockRes();
    await handler({ method: 'POST', query: { id: FREEROLL_ID }, body: { metric: 'bad' } }, badRes);
    expect(badRes.statusCode).toBe(400);

    const okRes = createMockRes();
    await handler({ method: 'POST', query: { id: FREEROLL_ID }, body: { metric: 'impression' } }, okRes);
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body).toEqual({
      success: true,
      data: { sponsor_impressions: 12, sponsor_clicks: 3 },
    });
    expect(rpcMock).toHaveBeenCalledWith('commander_freeroll_record_sponsor_metric', {
      p_freeroll_id: FREEROLL_ID,
      p_metric: 'impression',
    });
  });

  it('og/freeroll-card/[id].js returns edge-cached SVG for public freerolls and generic fallback for private freerolls', async () => {
    let freerollRow = {
      id: FREEROLL_ID,
      venue_id: 42,
      name: 'Secret VIP Freeroll',
      qualification_type: 'cash_hours',
      qualification_threshold: 25,
      scheduled_date: '2026-12-20T18:00:00Z',
      prize_pool: 15000,
      progressive_pool_accrued: 500,
      status: 'qualifying',
      is_public: false,
    };

    const mockSb = {
      from: (table) => {
        if (table === 'commander_freerolls') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: freerollRow, error: null }),
              }),
            }),
          };
        }
        if (table === 'poker_venues') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: 42, name: 'Test Poker Club' }, error: null }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({ count: 18, error: null }),
            }),
          }),
        };
      },
    };

    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => mockSb,
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({
      applyRateLimit: () => true,
      LIMITS: { read: {}, write: {} },
    }));

    const { default: handler } = await import('../../pages/api/og/freeroll-card/[id]');

    // Private freeroll must NOT leak name
    const privRes = createMockRes();
    await handler({ method: 'GET', query: { id: FREEROLL_ID } }, privRes);
    expect(privRes.statusCode).toBe(200);
    expect(privRes.headers['content-type']).toContain('image/svg+xml');
    expect(privRes.headers['cache-control']).toBe('public, s-maxage=300, stale-while-revalidate=600');
    expect(privRes.body).not.toContain('Secret VIP Freeroll');

    // Public freeroll renders event details
    freerollRow = { ...freerollRow, name: 'Holiday $15K Free Roll', is_public: true };
    const pubRes = createMockRes();
    await handler({ method: 'GET', query: { id: FREEROLL_ID } }, pubRes);
    expect(pubRes.statusCode).toBe(200);
    expect(pubRes.body).toContain('Holiday $15K Free Roll');
    expect(pubRes.body).toContain('$15,500 GTD');
    expect(pubRes.body).toContain('18 Qualified');
  });

  it('public.js computes live_prize_pool, live_addon_rebuy_total, masked alternate_call_state, winner_recap_payload & sponsor metrics', async () => {
    const futureIso = new Date(Date.now() + 5 * 60000).toISOString();
    const mockSb = {
      from: (table) => {
        if (table === 'commander_freerolls') {
          const chain = {
            select: () => chain,
            in: () => chain,
            order: () => chain,
            limit: () => chain,
            eq: () => chain,
            then: (resolve) =>
              resolve({
                data: [
                  {
                    id: FREEROLL_ID,
                    venue_id: 42,
                    name: 'Sunday Live Pool',
                    qualification_type: 'cash_hours',
                    qualification_threshold: 20,
                    prize_pool: 10000,
                    progressive_pool_accrued: 1500,
                    status: 'running',
                    is_public: true,
                    sponsor_impressions: 320,
                    sponsor_clicks: 14,
                    alternate_call_state: {
                      player_name: 'Marcus Sterling',
                      called_at: new Date().toISOString(),
                      expires_at: futureIso,
                      active: true,
                    },
                    winner_recap_payload: {
                      headline: 'Championship Complete',
                      winners: [{ place: 1, player_name: 'Elena Vance', payout: 4000 }],
                    },
                    settings: { linked_tournament_id: TOURNAMENT_ID },
                  },
                ],
                error: null,
              }),
          };
          return chain;
        }
        if (table === 'commander_freeroll_qualifications') {
          return {
            select: () => ({
              in: () => ({
                order: () => ({ range: async () => ({ data: [], error: null }) }),
              }),
            }),
          };
        }
        if (table === 'commander_tournament_entries') {
          return {
            select: () => ({
              in: () => ({
                limit: async () => ({
                  data: [
                    { tournament_id: TOURNAMENT_ID, total_invested: 40, rebuy_count: 1, addon_taken: true },
                    { tournament_id: TOURNAMENT_ID, total_invested: 20, rebuy_count: 0, addon_taken: true },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        return {};
      },
    };

    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => mockSb,
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({
      applyRateLimit: () => true,
      LIMITS: { read: {}, write: {} },
    }));

    const { default: handler } = await import('../../pages/api/freerolls/public');
    const res = createMockRes();
    await handler({ method: 'GET', query: { freeroll_id: FREEROLL_ID }, headers: {} }, res);

    expect(res.statusCode).toBe(200);
    const fr = res.body.data.freerolls[0];
    expect(fr.effective_prize_pool).toBe(11500);
    expect(fr.live_addon_rebuy_total).toBe(60);
    expect(fr.live_prize_pool).toBe(11560);
    expect(fr.sponsor_impressions).toBe(320);
    expect(fr.sponsor_clicks).toBe(14);
    expect(fr.alternate_call_state.active).toBe(true);
    expect(fr.alternate_call_state.display_name).not.toBe('Marcus Sterling');
    expect(fr.winner_recap_payload.winners[0].display_name).not.toBe('Elena Vance');
  });

  it('quick-lookup.js returns floor answer with live_open_hours and hours_remaining', async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 3600000).toISOString();
    const mockSb = {
      from: (table) => {
        if (table === 'commander_freerolls') {
          const chain = {
            select: () => chain,
            eq: () => chain,
            in: () => chain,
            order: () => chain,
            limit: async () => ({
              data: [
                {
                  id: FREEROLL_ID,
                  venue_id: 42,
                  name: 'Monthly $10K',
                  qualification_type: 'cash_hours',
                  qualification_threshold: 20,
                  status: 'qualifying',
                },
              ],
              error: null,
            }),
          };
          return chain;
        }
        if (table === 'commander_members') {
          const chain = {
            neq: (col, val) => { expect([col, val]).toEqual(['commander_unlisted', true]); return chain; },
            select: () => chain,
            eq: () => chain,
            or: () => chain,
            limit: async () => ({ data: [], error: null }),
          };
          return chain;
        }
        if (table === 'commander_freeroll_qualifications') {
          const chain = {
            neq: (col, val) => { expect([col, val]).toEqual(['commander_unlisted', true]); return chain; },
            select: () => chain,
            in: () => chain,
            ilike: () => chain,
            limit: async () => ({
              data: [
                {
                  id: QUAL_ID,
                  freeroll_id: FREEROLL_ID,
                  player_id: PLAYER_ID,
                  player_name: 'Jordan Ace',
                  hours_logged: 15,
                  is_qualified: false,
                  is_alternate: false,
                  rsvp_status: 'pending',
                  seat_draw_table: 3,
                  seat_draw_seat: 5,
                  streak_weeks: 4,
                },
              ],
              error: null,
            }),
          };
          return chain;
        }
        if (table === 'commander_player_sessions') {
          const chain = {
            select: () => chain,
            eq: () => chain,
            is: () => chain,
            limit: async () => ({
              data: [
                {
                  id: 'sess-1',
                  player_id: PLAYER_ID,
                  player_name: 'Jordan Ace',
                  check_in_at: twoHoursAgo,
                  check_out_at: null,
                },
              ],
              error: null,
            }),
          };
          return chain;
        }
        return {};
      },
    };

    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => mockSb,
    }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => ({ id: 'staff-1', venue_id: 42, role: 'floor' }),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({
      applyRateLimit: () => true,
      LIMITS: { read: {}, write: {} },
    }));

    const { default: handler } = await import('../../pages/api/freerolls/quick-lookup');
    const res = createMockRes();
    await handler({ method: 'GET', query: { q: 'Jordan' }, headers: { 'x-staff-session': 'ok' } }, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.data.results).toHaveLength(1);
    const row = res.body.data.results[0];
    expect(row.freeroll_name).toBe('Monthly $10K');
    expect(row.hours_logged).toBe(15);
    expect(row.live_open_hours).toBeGreaterThanOrEqual(1.9);
    expect(row.hours_remaining).toBeLessThanOrEqual(3.1);
    expect(row.seat_draw_table).toBe(3);
    expect(row.seat_draw_seat).toBe(5);
    expect(row.streak_weeks).toBe(4);
  });

  it('wallet-pass.js supports authenticated player Bearer token and staff ?qualification_id=', async () => {
    const mockSb = {
      from: (table) => {
        if (table === 'commander_freerolls') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: FREEROLL_ID,
                    venue_id: 42,
                    name: 'Monthly $10K',
                    scheduled_date: '2026-12-20T18:00:00Z',
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'commander_freeroll_qualifications') {
          const chain = {
            select: () => chain,
            eq: () => chain,
            maybeSingle: async () => ({
              data: {
                id: QUAL_ID,
                freeroll_id: FREEROLL_ID,
                player_id: PLAYER_ID,
                player_name: 'Jordan Ace',
                starting_chips: 12000,
                bonus_chips: 3000,
                seat_draw_table: 2,
                seat_draw_seat: 9,
                is_qualified: true,
                is_alternate: false,
              },
              error: null,
            }),
          };
          return chain;
        }
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: 42, name: 'Test Club', latitude: 30.2, longitude: -97.7 },
                error: null,
              }),
            }),
          }),
        };
      },
    };

    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => mockSb,
    }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => ({ id: 'staff-1', venue_id: 42, role: 'floor' }),
      getUser: async () => ({ id: PLAYER_ID }),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({
      applyRateLimit: () => true,
      LIMITS: { read: {}, write: {} },
    }));

    const { default: handler } = await import('../../pages/api/freerolls/[id]/wallet-pass');

    const playerRes = createMockRes();
    await handler({ method: 'GET', query: { id: FREEROLL_ID }, headers: { host: 'commander.smarter.poker' } }, playerRes);
    expect(playerRes.statusCode).toBe(200);
    expect(playerRes.body.data.qr_payload).toBe(`FREEROLL:${FREEROLL_ID}:${PLAYER_ID}`);
    expect(playerRes.body.data.apple_pass_json.eventTicket.secondaryFields[0].value).toBe('TABLE 2 \u00b7 SEAT 9');

    const staffRes = createMockRes();
    await handler(
      {
        method: 'GET',
        query: { id: FREEROLL_ID, qualification_id: QUAL_ID },
        headers: { 'x-staff-session': 'ok', host: 'commander.smarter.poker' },
      },
      staffRes
    );
    expect(staffRes.statusCode).toBe(200);
    expect(staffRes.body.data.google_wallet_object.barcode.value).toBe(`FREEROLL:${FREEROLL_ID}:${PLAYER_ID}`);
  });

  it('closeout-packet.js returns json, html dossier, iris_csv, and tax_form_html', async () => {
    const mockSb = {
      from: (table) => {
        if (table === 'commander_freerolls') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: FREEROLL_ID,
                    venue_id: 42,
                    name: 'Annual $20K Freeroll',
                    scheduled_date: '2026-12-20T18:00:00Z',
                    prize_pool: 20000,
                    status: 'completed',
                    completed_winners: [
                      { place: 1, player_name: 'Alice Champ', player_id: PLAYER_ID, gross_amount: 6000 },
                    ],
                    chop_agreement: null,
                    settings: {},
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'poker_venues') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: 42, name: 'Test Poker Room' }, error: null }),
              }),
            }),
          };
        }
        if (table === 'commander_freeroll_snapshots') {
          const chain = {
            select: () => chain,
            eq: () => chain,
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => ({ data: { id: 'snap-1', qualified_count: 50, alternate_count: 5, total_tracked: 80 }, error: null }),
          };
          return chain;
        }
        const emptyChain = {
          select: () => emptyChain,
          eq: () => emptyChain,
          order: () => emptyChain,
          limit: async () => ({ data: [], error: null }),
        };
        return emptyChain;
      },
    };

    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => mockSb,
    }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => ({ id: 'staff-1', venue_id: 42, role: 'manager' }),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({
      applyRateLimit: () => true,
      LIMITS: { read: {}, write: {} },
    }));

    const { default: handler } = await import('../../pages/api/freerolls/[id]/closeout-packet');

    const jsonRes = createMockRes();
    await handler({ method: 'GET', query: { id: FREEROLL_ID, format: 'json' }, headers: { 'x-staff-session': 'ok' } }, jsonRes);
    expect(jsonRes.statusCode).toBe(200);
    expect(jsonRes.body.data.reportable_winners).toHaveLength(1);
    expect(jsonRes.body.data.reportable_winners[0].formType).toBe('W-2G');

    const csvRes = createMockRes();
    await handler({ method: 'GET', query: { id: FREEROLL_ID, format: 'iris_csv' }, headers: { 'x-staff-session': 'ok' } }, csvRes);
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.body).toContain('Alice Champ');

    const formRes = createMockRes();
    await handler({ method: 'GET', query: { id: FREEROLL_ID, format: 'tax_form_html', winner_index: '0' }, headers: { 'x-staff-session': 'ok' } }, formRes);
    expect(formRes.statusCode).toBe(200);
    expect(formRes.body).toContain('IRS Form W-2G (Recipient Copy)');

    const htmlRes = createMockRes();
    await handler({ method: 'GET', query: { id: FREEROLL_ID, format: 'html' }, headers: { 'x-staff-session': 'ok' } }, htmlRes);
    expect(htmlRes.statusCode).toBe(200);
    expect(htmlRes.body).toContain('Regulatory Compliance Closeout Dossier');
  });

  it('toke-report.js reconciles dealer toke pool in json, csv, and html', async () => {
    const mockSb = {
      from: (table) => {
        if (table === 'commander_freerolls') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: FREEROLL_ID,
                    venue_id: 42,
                    name: 'Saturday Toke Freeroll',
                    scheduled_date: '2026-12-20T18:00:00Z',
                    settings: { bonus_chips: { dealer_addon_fee: 20 } },
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'commander_freeroll_qualifications') {
          const chain = {
            select: () => chain,
            eq: () => chain,
            limit: async () => ({
              data: [
                { id: 'q1', dealer_addon_paid: true, dealer_addon_amount: 20 },
                { id: 'q2', dealer_addon_paid: true, dealer_addon_amount: 20 },
                { id: 'q3', dealer_addon_paid: true, dealer_addon_amount: 20 },
              ],
              error: null,
            }),
          };
          return chain;
        }
        if (table === 'commander_dealer_rotations') {
          const chain = {
            select: () => chain,
            eq: () => chain,
            limit: async () => ({
              data: [
                { id: 'r1', dealer_id: 'd1', dealer_name: 'Dealer Alpha', duration_minutes: 60 },
                { id: 'r2', dealer_id: 'd2', dealer_name: 'Dealer Beta', duration_minutes: 30 },
              ],
              error: null,
            }),
          };
          return chain;
        }
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { id: 42, name: 'Test Poker Room' }, error: null }),
            }),
          }),
        };
      },
    };

    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => mockSb,
    }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => ({ id: 'staff-1', venue_id: 42, role: 'manager' }),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({
      applyRateLimit: () => true,
      LIMITS: { read: {}, write: {} },
    }));

    const { default: handler } = await import('../../pages/api/freerolls/[id]/toke-report');

    const jsonRes = createMockRes();
    await handler({ method: 'GET', query: { id: FREEROLL_ID, format: 'json' }, headers: { 'x-staff-session': 'ok' } }, jsonRes);
    expect(jsonRes.statusCode).toBe(200);
    expect(jsonRes.body.data.total_addon_collected).toBe(60);
    expect(jsonRes.body.data.reconciled).toBe(true);
    expect(jsonRes.body.data.dealers[0].share_amount).toBe(40);
    expect(jsonRes.body.data.dealers[1].share_amount).toBe(20);

    const csvRes = createMockRes();
    await handler({ method: 'GET', query: { id: FREEROLL_ID, format: 'csv' }, headers: { 'x-staff-session': 'ok' } }, csvRes);
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain('Dealer Alpha');

    const htmlRes = createMockRes();
    await handler({ method: 'GET', query: { id: FREEROLL_ID, format: 'html' }, headers: { 'x-staff-session': 'ok' } }, htmlRes);
    expect(htmlRes.statusCode).toBe(200);
    expect(htmlRes.body).toContain('Dealer Add-On Toke Pool Reconciliation');
  });
});
