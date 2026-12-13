/**
 * Promotions and Displays backlog, 2026-12-11
 * (docs/changelog/2026-12-11-promotions-displays-backlog.md).
 *
 * Pure rules are imported and run; the routes that changed (leaderboard
 * adjust, comps dashboard totals, high hand void) run for real against the
 * in-memory database behind the real auth.js; page wiring that cannot run
 * here is pinned by reading the source.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/cageTags', () => ({ recordPromoPayout: vi.fn(async () => ({ recorded: true })) }));
vi.mock('../../src/lib/commander/promotionTotals', () => ({ recomputePromotionTotals: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/socialAutoPost', () => ({ publishVenueSocialEvent: vi.fn(async () => null) }));

import { resetWithExtras } from './helpers/cmdbHarness';
import { prizePlaceTitle, prizeTextOf } from '../../src/lib/commander/leaderboardPrizes';
import { canChangeLeaderboardEntries, LEADERBOARD_ENTRY_ROLES } from '../../src/lib/commander/leaderboardRoles';
import { canDo, rolesFor } from '../../src/lib/commander/promotionRoles';
import {
  rerunAnnouncementForm,
  announcementPhase,
  countAnnouncementPhases,
  announcementCountLabel,
  announcementScheduleError,
} from '../../src/lib/commander/announcementForm';

const { default: entries } = await import('../../pages/api/leaderboards/[id]/entries.js');
const { default: comps } = await import('../../pages/api/comps/balances.js');
const { default: highHand } = await import('../../pages/api/high-hands/[id].js');
const { default: highHands } = await import('../../pages/api/high-hands/index.js');

const read = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
const MANAGER = staffRow('mgr-a', 12, 'manager');
const FLOOR = staffRow('floor-a', 12, 'floor');

/** Runs `before` on each read of `table` that ends in maybeSingle, then hands the read back. */
function interceptReads(table, before) {
  const db = harness.db;
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    if (name !== table) return b;
    const baseMaybe = b.maybeSingle;
    b.maybeSingle = async () => {
      const out = await baseMaybe.call(b);
      before(out);
      return out;
    };
    return b;
  };
}

describe('1. TV leaderboard prize place line', () => {
  it('prints a worded place once and a numbered place as Place #N', () => {
    expect(prizePlaceTitle('1st Place')).toBe('1st Place');
    expect(prizePlaceTitle('Main Event Seat')).toBe('Main Event Seat');
    expect(prizePlaceTitle(2)).toBe('Place #2');
    expect(prizePlaceTitle('#3')).toBe('Place #3');
    expect(prizePlaceTitle('', 4)).toBe('Place #4');
    expect(prizePlaceTitle(null, null)).toBe('Prize');
  });

  it('shows the typed prize, not "<place>: <prize>"', () => {
    expect(prizeTextOf({ place: '1st Place', description: '1st Place: Seat Entry' }, '1st Place')).toBe('Seat Entry');
    expect(prizeTextOf({ place: '1st Place', prize: 'Seat Entry', description: '1st Place: Seat Entry' }, '1st Place')).toBe('Seat Entry');
  });

  it('the TV no longer puts "Place" in front of the label', () => {
    const src = read('pages/commander/displays/leaderboard.js');
    expect(src).not.toContain('Place {p.label}');
    expect(src).not.toContain('`#${p.place}`');
    expect(src).toContain('prizePlaceTitle(p.label || place, p.position ?? idx + 1)');
  });
});

describe('2. Drawings: Pay Winner matches server role matrix', () => {
  it('the award route pays for owner, manager, and admin', () => {
    expect(read('pages/api/promotions/[id]/awards/[awardId].js')).toContain('award.${action}');
    expect(rolesFor('award.pay')).toEqual(['owner', 'manager', 'admin']);
    expect(rolesFor('drawing.pay')).toEqual(['owner', 'manager', 'admin']);
  });

  it('the panel takes canPay and disables Pay Winner with the reason from promotionRoles', () => {
    const panel = read('src/components/commander/promotions/DrawingPanel.jsx');
    expect(panel).toContain('canPay = false');
    expect(panel).toContain('disabled={!!busy || !canPay}');
    expect(panel).toContain("reasonFor('drawing.pay')");
    const page = read('pages/commander/promotions.js');
    expect(page).toContain("canPay={canDo(staff, 'drawing.pay')}");
    // Draw Winner: the drawing route draws for owner, manager and admin.
    expect(read('pages/api/promotions/[id]/drawing.js')).toContain("if (!canDo(staff, 'drawing.draw')) {");
    expect(rolesFor('drawing.draw')).toEqual(['owner', 'manager', 'admin']);
  });
});

describe('3. Leaderboard Builder: entry controls follow the server roles', () => {
  it('owner and manager only, as the entries route answers', () => {
    expect(LEADERBOARD_ENTRY_ROLES).toEqual(['owner', 'manager']);
    expect(canChangeLeaderboardEntries('owner')).toBe(true);
    expect(canChangeLeaderboardEntries('manager')).toBe(true);
    for (const role of ['floor', 'dualrate', 'admin', 'cashier', '', null]) expect(canChangeLeaderboardEntries(role)).toBe(false);
    const route = read('pages/api/leaderboards/[id]/entries.js');
    expect(route.match(/if \(!canDo\(staff, 'leaderboard\.(entries|finalize)'\)\) \{/g)).toHaveLength(3);
  });

  it('the page disables add, adjust, remove, finalize and delete with the reason', () => {
    const src = read('pages/commander/leaderboard-builder.js');
    expect(src).toContain('setCanEditEntries(canChangeLeaderboardEntries(s.role));');
    expect(src.match(/title=\{canEditEntries \? undefined : LEADERBOARD_ENTRY_ROLE_REASON\}/g)).toHaveLength(6);
    expect(src).toContain('disabled={addingEntry || !addEntry.player_id || !canEditEntries}');
    expect(src).toContain('{LEADERBOARD_ENTRY_ROLE_REASON}.');
  });

  it('a floor session is refused by the route, as the page now says', async () => {
    resetWithExtras({
      commander_staff: [FLOOR],
      commander_leaderboards: [{ id: 'lb-1', venue_id: 12, leaderboard_type: 'custom', status: 'active' }],
      commander_leaderboard_entries: [],
    });
    const res = await call(entries, {
      method: 'POST', query: { id: 'lb-1' }, headers: await staffHeader(FLOOR),
      body: { action: 'adjust', player_key: 'n:pat', score_delta: 10 },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('4. Streaming: no viewer count that nothing records', () => {
  it('the tile, the per-card count and the status text are gone; the API field stays', () => {
    const page = read('pages/commander/streaming.js');
    expect(page).not.toContain('Total Viewers');
    expect(page).not.toContain('viewer_count');
    expect(page).not.toContain('summary.total_viewers} Viewers');
    expect(read('pages/api/streaming/index.js')).toContain('viewer_count: Number(stream?.viewer_count) || 0');
  });
});

describe('5. Announcements: expired list, Run Again, live and scheduled counts', () => {
  const now = Date.parse('2026-12-11T20:00:00.000Z');
  const live = { id: 'a', starts_at: null, expires_at: null };
  const later = { id: 'b', starts_at: '2026-12-11T22:00:00.000Z', expires_at: null };
  const gone = { id: 'c', title: 'Happy Hour', message: 'Drinks', priority: 'high', type: 'promotion', starts_at: '2026-12-10T18:00:00.000Z', expires_at: '2026-12-10T20:00:00.000Z' };

  it('tells live, scheduled and expired apart', () => {
    expect(announcementPhase(live, now)).toBe('live');
    expect(announcementPhase(later, now)).toBe('scheduled');
    expect(announcementPhase(gone, now)).toBe('expired');
    expect(countAnnouncementPhases([live, later, gone], now)).toEqual({ live: 1, scheduled: 1, expired: 1 });
  });

  it('the count does not call a scheduled announcement active', () => {
    expect(announcementCountLabel([live, later], now)).toBe('1 Live Now | 1 Scheduled');
    expect(announcementCountLabel([live], now)).toBe('1 Live Now');
    expect(announcementCountLabel([live, later], now, 'Live On TVs')).toBe('1 Live On TVs | 1 Scheduled');
  });

  it('Run Again starts a new form with the words and no dates, which saves', () => {
    const form = rerunAnnouncementForm(gone);
    expect(form).toEqual({ title: 'Happy Hour', message: 'Drinks', priority: 'high', type: 'promotion', starts_at: '', expires_at: '' });
    expect(announcementScheduleError(form, now)).toBeNull();
  });

  it('the manager asks for expired rows only when Show Expired is on', () => {
    const src = read('pages/commander/displays/announcements.js');
    expect(src).toContain("include_scheduled=1${showExpired ? '&include_expired=1' : ''}");
    expect(src).toContain('}, [venueId, showExpired]);');
    expect(src).toContain('Show Expired');
    expect(src).toContain('onClick={() => openRunAgain(a)}');
    expect(src).toContain('announcementCountLabel(allAnnouncements, now.getTime())');
    expect(read('pages/commander/notifications.js')).not.toContain('Active Announcement');
    expect(read('pages/commander/announcements.js')).not.toContain('Active On TVs`');
  });
});

describe('6. Escape closes the composer and the announcement forms', () => {
  it('wired on both pages; the composer refuses while sending; a confirm on top keeps the Escape', () => {
    const notif = read('pages/commander/notifications.js');
    expect(notif).toContain('[showComposer, closeComposer]');
    expect(notif).toContain('[showCreateForm, closeAnnouncementForm]');
    expect(notif).toContain('{ yieldToConfirm: true }');
    const close = notif.slice(notif.indexOf('const closeComposer = () => {'));
    expect(close.slice(0, close.indexOf('};'))).toContain('if (composerBusyRef.current) return;');
    const disp = read('pages/commander/displays/announcements.js');
    expect(disp).toContain('useEscapeToClose([[showForm, closeForm]], { yieldToConfirm: true });');
    const hook = read('src/hooks/useEscapeToClose.js');
    expect(hook).toContain('if (e.defaultPrevented) return;');
    // The shared confirm marks the Escape it takes.
    expect(read('vendor/commander-shared/src/components/commander/shared/ConfirmModal.jsx')).toContain('e.preventDefault();\n        handleCancel();');
  });
});

describe('7. Leaderboard +10 / -10 cannot lose an adjustment', () => {
  beforeEach(() => {
    resetWithExtras({
      commander_staff: [MANAGER],
      commander_leaderboards: [{ id: 'lb-1', venue_id: 12, leaderboard_type: 'custom', status: 'active' }],
      commander_leaderboard_entries: [{ id: 'e-1', leaderboard_id: 'lb-1', player_key: 'n:pat', player_name: 'Pat', score: 100, points_earned: 100, hours_played: 0, sessions_count: 0 }],
    });
    harness.db.uniqueKeys = { commander_leaderboard_entries: ['leaderboard_id', 'player_key'] };
  });
  const adjust = async (delta, key = 'n:pat') => call(entries, {
    method: 'POST', query: { id: 'lb-1' }, headers: await staffHeader(MANAGER),
    body: { action: 'adjust', player_key: key, player_name: key === 'n:pat' ? 'Pat' : 'Sam', score_delta: delta },
  });
  const row = (key = 'n:pat') => harness.db.tables.commander_leaderboard_entries.find((r) => r.player_key === key);

  it('a plain adjustment adds to the score', async () => {
    const res = await adjust(10);
    expect(res.statusCode).toBe(200);
    expect(row().score).toBe(110);
    expect(row().points_earned).toBe(110);
  });

  it('a write that lands between the read and the write is kept, not overwritten', async () => {
    // Another staff member's +10 lands right after this request reads 100.
    let interfere = 1;
    interceptReads('commander_leaderboard_entries', () => {
      if (interfere > 0) { interfere -= 1; row().score += 10; row().points_earned += 10; }
    });
    const res = await adjust(10);
    expect(res.statusCode).toBe(200);
    expect(row().score).toBe(120);
  });

  it('a row that keeps changing answers 409 and writes nothing', async () => {
    interceptReads('commander_leaderboard_entries', () => { row().score += 1; });
    const before = harness.db.writes.length;
    const res = await adjust(10);
    expect(res.statusCode).toBe(409);
    expect(harness.db.writes.slice(before).filter((w) => w.op === 'update' && w.matched > 0)).toHaveLength(0);
  });

  it('a first adjustment creates the row; a create that loses retries as an update', async () => {
    const created = await adjust(10, 'n:sam');
    expect(created.statusCode).toBe(200);
    expect(row('n:sam').score).toBe(10);
    // Someone else creates Lee's row after this request found none.
    let raced = false;
    interceptReads('commander_leaderboard_entries', (out) => {
      if (!raced && out.data === null) {
        raced = true;
        harness.db.tables.commander_leaderboard_entries.push({ id: 'e-lee', leaderboard_id: 'lb-1', player_key: 'n:lee', player_name: 'Lee', score: 10, points_earned: 10, hours_played: 0, sessions_count: 0 });
      }
    });
    const res = await adjust(10, 'n:lee');
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_leaderboard_entries.filter((r) => r.player_key === 'n:lee')).toHaveLength(1);
    expect(row('n:lee').score).toBe(20);
  });

  it('never goes below zero', async () => {
    const res = await adjust(-500);
    expect(res.statusCode).toBe(200);
    expect(row().score).toBe(0);
  });
});

describe('8. Comps dashboard totals count every row', () => {
  it('All-Time Awarded and Total Redeemed include rows past 5000 and past a 1000-row read cap', async () => {
    const old = '2026-01-15T18:00:00.000Z';
    const log = [];
    for (let i = 0; i < 5600; i += 1) log.push({ id: `a-${String(i).padStart(5, '0')}`, venue_id: 12, member_id: 'm-1', amount: 1, type: 'award', created_at: old });
    for (let i = 0; i < 1200; i += 1) log.push({ id: `r-${String(i).padStart(5, '0')}`, venue_id: 12, member_id: 'm-1', amount: -2, type: 'redeem', created_at: old });
    resetWithExtras({
      commander_staff: [MANAGER],
      commander_members: [{ id: 'm-1', venue_id: 12, first_name: 'Pat', last_name: 'Player', comp_balance: 0 }],
      commander_member_comp_log: log,
    });
    // PostgREST answers at most its max rows per read (commonly 1000).
    const db = harness.db;
    const baseFrom = db.client.from;
    db.client.from = (name) => {
      const b = baseFrom(name);
      if (name !== 'commander_member_comp_log') return b;
      const baseThen = b.then;
      b.then = (ok, bad) => baseThen.call(b, (res) => ok(Array.isArray(res.data) ? { ...res, data: res.data.slice(0, 1000) } : res), bad);
      return b;
    };
    const res = await call(comps, { method: 'GET', query: { history: '1', venue_id: '12' }, headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(200);
    const summary = res.body.summary || res.body.data?.summary;
    expect(summary.all_time).toBe(5600);
    expect(summary.total_redeemed).toBe(2400);
    expect(summary.total_count).toBe(5600);
    expect(summary.truncated).toBe(false);
  });
});

describe('9. Comp rate weekday and happy hour multipliers', () => {
  it('the columns exist and the form has fields for them', () => {
    const manifest = JSON.parse(read('scripts/ci/commander-schema-manifest.json'));
    const cols = manifest.tables?.commander_comp_rates || manifest.commander_comp_rates
      || Object.values(manifest).find((v) => v && typeof v === 'object' && v.commander_comp_rates)?.commander_comp_rates;
    expect(cols).toHaveProperty('weekday_multiplier');
    expect(cols).toHaveProperty('happy_hour_multiplier');
    const page = [
      'pages/commander/comps.js',
      'src/components/commander/comps/tabs/CompsModals.jsx',
      'src/components/commander/comps/tabs/CompsRatesTab.jsx',
    ].map(read).join('\n');
    expect(page).toContain('Weekday Multiplier');
    expect(page).toContain('Happy Hour Multiplier');
    expect(page).toContain('onChange={e => setRateForm(f => ({ ...f, weekday_multiplier: e.target.value }))}');
    expect(page).toContain('onChange={e => setRateForm(f => ({ ...f, happy_hour_multiplier: e.target.value }))}');
  });
});

describe('10. Void Hand: a verified hand that is not paid', () => {
  const today = new Date().toISOString();
  const verified = { id: 'hh-1', venue_id: 12, player_name: 'Pat', hand_rank: '8', notes: 'Quads', status: 'verified', verified: true, verified_at: today, verified_by: 'mgr-a', created_at: today };
  const smaller = { id: 'hh-2', venue_id: 12, player_name: 'Sam', hand_rank: '6', notes: 'Full House', status: 'verified', verified: true, verified_at: today, verified_by: 'mgr-a', created_at: today };
  const paid = { id: 'hh-3', venue_id: 12, player_name: 'Lee', hand_rank: '7', notes: 'Boat [PAID $500]', status: 'paid', verified: true, verified_at: today, created_at: today };
  const pending = { id: 'hh-4', venue_id: 12, player_name: 'Kim', hand_rank: '5', notes: 'Flush', status: 'pending', verified_at: null, created_at: today };
  beforeEach(() => {
    resetWithExtras({
      commander_staff: [MANAGER, FLOOR],
      commander_high_hands: [{ ...verified }, { ...smaller }, { ...paid }, { ...pending }],
      commander_promotions: [],
      commander_promotion_awards: [],
    });
  });
  const put = async (id, body, who = MANAGER) => call(highHand, { method: 'PUT', query: { id }, headers: await staffHeader(who), body });
  const hand = (id) => harness.db.tables.commander_high_hands.find((h) => h.id === id);

  it('"rejected" is a value the live CHECK accepts', () => {
    const checks = JSON.parse(read('scripts/ci/commander-check-constraints.json'));
    expect(checks.tables.commander_high_hands.status).toContain('rejected');
  });

  it('a manager voids it: it loses its verification and leaves the board', async () => {
    const before = await call(highHands, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(MANAGER) });
    expect(before.body.current_high?.id).toBe('hh-1');
    const res = await put('hh-1', { action: 'void' });
    expect(res.statusCode).toBe(200);
    expect(hand('hh-1')).toMatchObject({ status: 'rejected', verified: false, verified_at: null, verified_by: null, notes: 'Quads' });
    const after = await call(highHands, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(MANAGER) });
    expect(after.body.current_high?.id).toBe('hh-2');
  });

  it('restricted: a paid hand stays as it is', async () => {
    const res = await put('hh-3', { action: 'void' });
    expect(res.statusCode).toBe(409);
    expect(hand('hh-3')).toMatchObject({ status: 'paid', verified_at: today });
  });

  it('restricted: a floor session cannot void', async () => {
    const res = await put('hh-1', { action: 'void' }, FLOOR);
    expect(res.statusCode).toBe(403);
    expect(hand('hh-1').verified_at).toBe(today);
  });

  it('restricted: an unverified hand is deleted, not voided', async () => {
    const res = await put('hh-4', { action: 'void' });
    expect(res.statusCode).toBe(400);
    expect(hand('hh-4').status).toBe('pending');
  });

  it('a voided hand cannot be verified or paid afterwards', async () => {
    await put('hh-1', { action: 'void' });
    expect((await put('hh-1', { action: 'verify' })).statusCode).toBe(409);
    expect((await put('hh-1', { action: 'pay' })).statusCode).toBe(409);
    expect(hand('hh-1').status).toBe('rejected');
  });

  it('a payout that lands first wins: the void answers 409', async () => {
    interceptReads('commander_high_hands', (out) => {
      if (out.data?.id === 'hh-1') { hand('hh-1').notes = 'Quads [PAID $500]'; hand('hh-1').status = 'paid'; }
    });
    const res = await put('hh-1', { action: 'void' });
    expect(res.statusCode).toBe(409);
    expect(hand('hh-1').status).toBe('paid');
  });

  it('the High Hands page offers Void Hand to owner and manager, behind a confirm', () => {
    const src = [
      'pages/commander/high-hands.js',
      'src/components/commander/high-hands/HighHandsLiveBoard.jsx',
      'src/components/commander/high-hands/HighHandsHistoryPanel.jsx',
    ].map(read).join('\n');
    expect(src).toContain("body: JSON.stringify({ action: 'void' })");
    expect(src).toContain("confirmLabel: 'Void Hand'");
    expect(src).toContain('{h.verified_at && !h.is_paid && (');
    expect(src).toContain('onClick={() => handleVoid(h)}');
  });
});

describe('payout controls follow the server roles (follow-up)', () => {
  const { readFileSync } = require('node:fs');
  const { resolve } = require('node:path');
  // The page, its tab components, and extracted awards modal.
  const page = [
    'pages/commander/promotions.js',
    'src/components/commander/promotions/PromotionAwardsModal.jsx',
    'src/components/commander/promotions/tabs/PromotionsTab.jsx',
    'src/components/commander/promotions/tabs/HighHandsTab.jsx',
    'src/components/commander/promotions/tabs/PromoCodesTab.jsx',
    'src/components/commander/promotions/tabs/AnalyticsTab.jsx',
  ].map((p) => readFileSync(resolve(__dirname, '../..', p), 'utf8')).join('\n');

  it('disables Record Award, Approve, Mark Paid and Void for roles the award routes refuse', () => {
    expect(page).toContain("const canRecordAward = canDo(staff, 'award.record');");
    expect(page).toContain("const canApproveAward = canDo(staff, 'award.approve');");
    expect(page).toContain("const canPayAward = canDo(staff, 'award.pay');");
    expect(page).toContain("const canVoidAward = canDo(staff, 'award.void');");
    expect(page).toContain('disabled={!canRecordAward}');
    expect(page).toContain('{showNewAwardForm && canRecordAward && (');
    expect(page).toContain('disabled={isBusy || !canApproveAward}');
    expect(page).toContain('disabled={isBusy || !canPayAward}');
    expect(page.match(/disabled=\{isBusy \|\| !canVoidAward\}/g)).toHaveLength(2);
  });

  it('disables the High Hands tab Mark Paid and Verify with explicit per-action roles', () => {
    expect(page).toContain("const canPayHighHand = canDo(staff, 'highhand.pay');");
    expect(page).toContain("const canVerifyHighHand = canDo(staff, 'highhand.verify');");
    expect(page).toContain('disabled={busy || !canPay}');
    expect(page).toContain('disabled={busy || !canVerify}');
    expect(page).toContain('canPay={resolvedCanPayHighHand}');
    expect(page).toContain('canVerify={canVerifyHighHand}');
  });

  it('the announcements list heading no longer calls scheduled rows active', () => {
    const ann = readFileSync(resolve(__dirname, '../../pages/commander/announcements.js'), 'utf8');
    expect(ann).not.toContain('Active TV & Tablet Announcements');
    expect(ann).toContain("announcementCountLabel(tvAnnouncements, nowMs, 'Live On TVs')})");
  });
});
