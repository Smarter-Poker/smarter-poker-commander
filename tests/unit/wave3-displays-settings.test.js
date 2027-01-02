/**
 * Wave 3D Regression Tests — Tournament TV Displays, Public Page & Event Settings
 *
 * Executes the real exported pure helpers from our Next.js page files (extracted
 * directly via espree AST from the authoritative source) AND asserts critical
 * P0 / P1 invariants across all 10 owned files:
 * - clock-display.js (payout pct/percentage math, single AudioContext, edge-detected break alert, start action, multi-screen rotation, ticker, QR)
 * - public.js (seated/bagged remaining count, pct/percentage payouts, no dead /auth/login or /api/social/create-post, paused/hand_for_hand status)
 * - seating-display.js & structure-display.js (commanderFetch + public fallback, router.isReady deps, no hardcoded 15,000 chips, A-Z search + auto-paging)
 * - settings.js ($0 freeroll preservation, bounty prize pool carve-out, payout sum-to-100% gate, CommanderLayout + LoadError, Save As Venue Template)
 * - owned API routes (private no-store cache headers, denyCrossVenue, $0 freeroll validation, dates[] recurrence)
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import * as espree from 'espree';
import { apiData, asArray, asObject } from '../../src/lib/commander/apiShape.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

/**
 * Extract all named exports (pure helper functions/constants) directly from a
 * Next.js `.js` page file containing JSX and evaluate them in an isolated VM
 * sandbox so unit tests execute the exact production implementations.
 */
function loadExportedHelpers(relPath, extraGlobals = {}) {
  const src = read(relPath);
  const ast = espree.parse(src, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ecmaFeatures: { jsx: true },
  });

  const chunks = [];
  const names = [];
  for (const node of ast.body) {
    if (node.type !== 'ExportNamedDeclaration' || !node.declaration) continue;
    const decl = node.declaration;
    chunks.push(src.slice(decl.start, decl.end));
    if (decl.type === 'FunctionDeclaration' && decl.id?.name) {
      names.push(decl.id.name);
    } else if (decl.type === 'VariableDeclaration') {
      for (const d of decl.declarations) {
        if (d.id?.name) names.push(d.id.name);
      }
    }
  }

  const script = `${chunks.join('\n')}\nmodule.exports = { ${names.join(', ')} };`;
  const sandbox = {
    module: { exports: {} },
    apiData,
    asArray,
    asObject,
    ...extraGlobals,
  };
  vm.runInNewContext(script, sandbox, { filename: relPath });
  return sandbox.module.exports;
}

const clockHelpers = loadExportedHelpers('pages/commander/tournaments/[id]/clock-display.js');
const publicHelpers = loadExportedHelpers('pages/commander/tournaments/[id]/public.js');
const structureHelpers = loadExportedHelpers('pages/commander/tournaments/[id]/structure-display.js', {
  COLOR_UP_THRESHOLDS: [100, 500, 1000, 5000, 25000],
});
const settingsHelpers = loadExportedHelpers('pages/commander/tournaments/[id]/settings.js');

describe('P0-22 & P0-02: TV Clock Display (clock-display.js)', () => {
  it('reads BOTH p.pct (saved by settings.js) and p.percentage without yielding $0.00', () => {
    const { resolvePayoutPct, resolvePayoutAmount } = clockHelpers;
    expect(resolvePayoutPct({ place: 1, pct: 50 })).toBe(50);
    expect(resolvePayoutPct({ place: 2, percentage: 30 })).toBe(30);
    expect(resolvePayoutPct({ place: 3, pct: 20, percentage: 10 })).toBe(20);

    expect(resolvePayoutAmount({ place: 1, pct: 50 }, 10000)).toBe(5000);
    expect(resolvePayoutAmount({ place: 2, percentage: 30 }, 10000)).toBe(3000);
    expect(resolvePayoutAmount({ place: 3, amount: 1850, pct: 20 }, 10000)).toBe(1850);
  });

  it('dispatches start for scheduled/registration events, pause when running, resume when paused', () => {
    const { resolveClockPlayAction } = clockHelpers;
    expect(resolveClockPlayAction('scheduled', 'paused')).toBe('start');
    expect(resolveClockPlayAction('registration', 'paused')).toBe('start');
    expect(resolveClockPlayAction('registering', 'stopped')).toBe('start');
    expect(resolveClockPlayAction('running', 'running')).toBe('pause');
    expect(resolveClockPlayAction('final_table', 'running')).toBe('pause');
    expect(resolveClockPlayAction('paused', 'paused')).toBe('resume');
    expect(resolveClockPlayAction('final_table', 'paused')).toBe('resume');
  });

  it('produces an edge-detection break alert key only while on break', () => {
    const { buildBreakAlertKey } = clockHelpers;
    expect(buildBreakAlertKey(6, true)).toBe('break:6');
    expect(buildBreakAlertKey(6, false)).toBeNull();
    expect(buildBreakAlertKey(13, true)).toBe('break:13');
  });

  it('maps tournament clock_color keys to approved #SMARTERDESIGN dark backgrounds', () => {
    const { CLOCK_COLOR_BACKGROUNDS } = clockHelpers;
    expect(CLOCK_COLOR_BACKGROUNDS.navy).toBe('#0D192E');
    expect(CLOCK_COLOR_BACKGROUNDS.green).toBe('#122B46');
    expect(CLOCK_COLOR_BACKGROUNDS.red).toBe('#2A0A0A');
    expect(CLOCK_COLOR_BACKGROUNDS.royal).toBe('#10264A');
    expect(CLOCK_COLOR_BACKGROUNDS.ice).toBe('#1E3A52');
  });

  it('reuses a single AudioContext, edge-detects breaks, passes from_level, and includes P1 TV upgrades', () => {
    const src = read('pages/commander/tournaments/[id]/clock-display.js');
    expect(src).toContain('audioCtxRef');
    expect(src).toContain('audioCtxRef.current.close()');
    expect(src).toContain('lastBreakAlertKeyRef');
    expect(src).toContain('prevFinalTableRef');
    expect(src).toContain('from_level: currentLevelIdx');
    expect(src).toMatch(/const next = row \? normalizeClockPreset\(row\) : null/);
    expect(src).toContain('setPreset(next)');
    // P1 Table Captain features: announcement ticker, QR to public page
    // Owner rule, 2027-01-02: the clock page shows only the clock, whatever a saved preset says.
    expect(src).not.toMatch(/rotationEnabled|screen_cycle|setActiveScreen|Auto-Rotate|mode="(?:payouts|leaders|seating|schedule)"/);
    expect(src).toContain('clockStartsInSeconds(t, clockState, effectiveNowMs)');
    expect(src).toContain('announce-ticker');
    expect(src).toContain('/commander/tournaments/${id}/public');
    // Phase 5 (2026-12-13): the clock QR opens the phone view.
    expect(src).toContain('/commander/tournaments/${id}/phone');
    expect(src).toContain('<ClockQr target={phonePageUrl}');
    expect(src).toContain('Live Tournament Phone View QR Code');
  });
});

describe('P0-23: Player-Facing Public Page (public.js)', () => {
  it('includes seated and bagged entries in remaining players count', () => {
    const { LIVE_PUBLIC_STATUSES, countRemainingPlayers } = publicHelpers;
    expect(LIVE_PUBLIC_STATUSES).toContain('seated');
    expect(LIVE_PUBLIC_STATUSES).toContain('bagged');
    const entries = [
      { id: '1', status: 'seated', current_chips: 25000 },
      { id: '2', status: 'bagged', current_chips: 45000 },
      { id: '3', status: 'active', current_chips: 18000 },
      { id: '4', status: 'registered', current_chips: 15000 },
      { id: '5', status: 'eliminated', current_chips: 0 },
      { id: '6', status: 'busted', current_chips: 0 },
    ];
    expect(countRemainingPlayers(entries, { players_remaining: 0 })).toBe(4);
    expect(countRemainingPlayers([], { players_remaining: 17 })).toBe(17);
  });

  it('computes non-zero payouts from both p.pct and p.percentage', () => {
    const { resolvePublicPayoutPct, computePublicPayoutAmount } = publicHelpers;
    expect(resolvePublicPayoutPct({ place: 1, pct: 50 })).toBe(50);
    expect(resolvePublicPayoutPct({ place: 2, percentage: 30 })).toBe(30);
    expect(computePublicPayoutAmount({ place: 1, pct: 50 }, 6000)).toBe(3000);
    expect(computePublicPayoutAmount({ place: 2, percentage: 30 }, 6000)).toBe(1800);
  });

  it('computes prize pool respecting official payouts, bounty carve-out, and guarantee floor', () => {
    const { computePublicPrizePool } = publicHelpers;
    expect(computePublicPrizePool({ buyin_amount: 100 }, [], { prize_pool: 12500 })).toBe(12500);
    expect(
      computePublicPrizePool(
        { tournament_type: 'bounty', buyin_amount: 100, bounty_amount: 25, guaranteed_pool: 5000 },
        Array.from({ length: 40 }, (_, i) => ({ id: i, rebuy_count: 0, addon_taken: false })),
        null
      )
    ).toBe(5000);
    expect(
      computePublicPrizePool(
        { tournament_type: 'bounty', buyin_amount: 100, bounty_amount: 25, guaranteed_pool: 2000 },
        Array.from({ length: 40 }, (_, i) => ({ id: i, rebuy_count: 0, addon_taken: false })),
        null
      )
    ).toBe(3000);
  });

  it('supports paused and hand_for_hand statuses and removes dead /auth/login and /api/social/create-post', () => {
    const { STATUS_CONFIG } = publicHelpers;
    expect(STATUS_CONFIG.paused.label).toBe('Paused');
    expect(STATUS_CONFIG.hand_for_hand.label).toBe('Hand-For-Hand');
    const src = read('pages/commander/tournaments/[id]/public.js');
    expect(src).not.toContain('/auth/login');
    expect(src).not.toContain('/api/social/create-post');
    expect(src).toContain('/commander/login');
    expect(src).toContain('/api/commander/tournaments/${id}/story');
  });
});

describe('P0-24: Seating & Structure TV Displays', () => {
  it('seating-display.js uses commanderFetch with public fallback, router.isReady dep, A-Z search & auto-paging', () => {
    const src = read('pages/commander/tournaments/[id]/seating-display.js');
    expect(src).toContain("from '../../../../src/lib/commander/commanderFetch'");
    expect(src).toContain('commanderFetch(');
    expect(src).toContain('[id, router.isReady');
    expect(src).toContain('Find Player Or Table');
    expect(src).toContain('A-Z List');
    expect(src).toContain('autoPage');
  });

  it('structure-display.js uses commanderFetch, removes hardcoded 15,000 chips, and detects color-up breaks', () => {
    const src = read('pages/commander/tournaments/[id]/structure-display.js');
    expect(src).toContain("from '../../../../src/lib/commander/commanderFetch'");
    expect(src).toContain('commanderFetch(');
    expect(src).toContain('[id, router.isReady');
    expect(src).not.toContain("'15,000'");
    expect(src).toContain('Late Reg Ends');
    expect(src).toContain('Print Structure');

    const { detectColorUpLabel } = structureHelpers;
    const sampleLevels = [
      { small_blind: 50, big_blind: 100, duration: 20 },
      { is_break: true, duration: 15 },
      { small_blind: 100, big_blind: 200, duration: 20 },
    ];
    expect(detectColorUpLabel(sampleLevels, 1)).toBe('Color-Up 25s');
  });
});

describe('P0-06 & P0-25: Event Settings (settings.js)', () => {
  it('preserves $0 freerolls and $0 house fees instead of overwriting with $100+$20', () => {
    const { hydrateTournamentNumericFields } = settingsHelpers;
    const hydrated = hydrateTournamentNumericFields({
      buyin_amount: 0,
      buyin_fee: 0,
      starting_chips: 20000,
      rebuy_end_level: 0,
      rebuy_amount: 0,
      addon_amount: 0,
      late_registration_levels: 0,
    });
    expect(hydrated.buyinAmount).toBe(0);
    expect(hydrated.buyinFee).toBe(0);
    expect(hydrated.rebuyLevels).toBe(0);
    expect(hydrated.rebuyCost).toBe(0);
    expect(hydrated.addonCost).toBe(0);
    expect(hydrated.lateRegLevels).toBe(0);
  });

  it('carves out bounty from buy-in and respects guarantee floor in prize pool preview', () => {
    const { computeSettingsPrizePool } = settingsHelpers;
    const pko = computeSettingsPrizePool({
      estimatedEntries: 40,
      buyinAmount: 200,
      tournamentType: 'pko',
      bountyAmount: 50,
      guaranteedPool: 5000,
    });
    expect(pko.netBuyin).toBe(150);
    expect(pko.collectedPool).toBe(6000);
    expect(pko.bountyPool).toBe(2000);
    expect(pko.totalPool).toBe(6000);
    expect(pko.overlay).toBe(0);

    const freeroll = computeSettingsPrizePool({
      estimatedEntries: 50,
      buyinAmount: 0,
      tournamentType: 'freezeout',
      bountyAmount: 0,
      guaranteedPool: 2500,
    });
    expect(freeroll.collectedPool).toBe(0);
    expect(freeroll.totalPool).toBe(2500);
    expect(freeroll.overlay).toBe(2500);
  });

  it('validates payout sum-to-100% for cash events while allowing satellites', () => {
    const { isPayoutSumValid } = settingsHelpers;
    expect(isPayoutSumValid([{ place: 1, pct: 50 }, { place: 2, pct: 30 }, { place: 3, pct: 20 }], 'freezeout')).toBe(true);
    expect(isPayoutSumValid([{ place: 1, pct: 50 }, { place: 2, pct: 30 }], 'freezeout')).toBe(false);
    expect(isPayoutSumValid([], 'freezeout')).toBe(false);
    expect(isPayoutSumValid([], 'satellite')).toBe(true);
  });

  it('wraps in CommanderLayout with LoadError and wires Save As Venue Template + Delete Template', () => {
    const src = read('pages/commander/tournaments/[id]/settings.js');
    expect(src).toContain('<CommanderLayout title="Tournament Settings"');
    expect(src).toContain('<LoadError ');
    expect(src).toContain('Save As Venue Template');
    expect(src).toContain('/api/commander/tournaments/templates');
    expect(src).toContain("method: 'DELETE'");
    expect(src).toContain('Total Allocation Validator');
    expect(src).toContain('Auto-Balance 1st Place');
  });
});

describe('Owned API Routes Security & Hardening', () => {
  it('enforces Cache-Control: private, no-store across staff tournament routes', () => {
    for (const f of [
      'pages/api/tournaments/[id].js',
      'pages/api/tournaments/[id]/tables.js',
      'pages/api/tournaments/[id]/message.js',
      'pages/api/tournaments/[id]/clone.js',
      'pages/api/tournaments/[id]/story.js',
    ]) {
      expect(read(f), f).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    }
  });

  it('uses fail-closed denyCrossVenue and allows $0 freerolls on PUT /api/tournaments/[id]', () => {
    const src = read('pages/api/tournaments/[id].js');
    expect(src).toContain('denyCrossVenue(res, staff, existing)');
    expect(src).toContain('Buy-In Amount Must Be Zero Or Greater');
  });

  it('supports optional dates[] recurrence in clone.js', () => {
    const src = read('pages/api/tournaments/[id]/clone.js');
    expect(src).toContain('Array.isArray(dates)');
  });
});

it('displays settled amounts including zero ahead of the raw clock percentages', () => {
  const t = { payout_structure: [{ place: 1, pct: 100 }] };
  const rows = [{ position: 1, amount: 535, percentage: 3.35 }, {position:2,amount:0,percentage:0.01}];
  const prizes = clockHelpers.clockPrizeRows(t, { payouts: rows });
  expect(prizes.map(row => clockHelpers.resolvePayoutAmount(row, 16000))).toEqual([535, 0]);
  expect(clockHelpers.clockPrizeRows(t, {})).toEqual(t.payout_structure);
});
