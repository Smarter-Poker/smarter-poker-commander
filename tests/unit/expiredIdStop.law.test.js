/**
 * LAW: the expired-ID stop for Title 31 cash has one rule and every money
 * route that writes a Title 31 counting row calls it (2026-12-22).
 *
 * A new route that writes commander_cash_transactions (or calls one of the
 * database functions that write cash rows) fails this test until it calls
 * checkExpiredIdStop / refuseTournamentChargeIfIdExpired, or is added to
 * EXEMPT with the reason it does not need to. EXEMPT may only shrink.
 * Also pinned: the cashier client handles the refusal on every cashier POST
 * path and the registration dialog, and the ID save route still writes
 * id_expiry (what clears the stop).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isIdExpiredStop, idExpiredOverrideFields, ID_EXPIRED_STOP_CODE as CLIENT_CODE } from '../../src/components/commander/cashier/expiredIdStopClient';
import { ID_EXPIRED_STOP_CODE, ID_EXPIRED_OVERRIDE_REASON_FIELD } from '../../src/lib/commander/expiredIdStop';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const walk = (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (
  e.isDirectory() ? walk(`${dir}/${e.name}`) : (/\.(js|ts)$/.test(e.name) ? [`${dir}/${e.name}`] : [])
));

/** What makes a route a cash-row writer. */
const WRITES = [
  /from\('commander_cash_transactions'\)\s*\.insert\(/,
  /rpc\(\s*'(commander_purchase_membership|commander_purchase_card_time|commander_txn_tournament_rebuy|commander_txn_tournament_addon|commander_convert_tournament_preregistration|commander_enroll_member_with_payment|commander_enroll_member_bundle|fn_commander_promo_payout_atomic)'/,
  /\brecordPromoPayout\(/,
  /\bhandleSplitTenderPost\(/,
];
// gateCashierRowOnExpiredId is the cashier POST's use of checkExpiredIdStop, in the rule's module.
// refusePromoPayoutIfIdExpired (promoPayoutIdStop.js) is the prize payout routes' use of the rule.
const CALLS_RULE = /\b(checkExpiredIdStop|refuseTournamentChargeIfIdExpired|gateCashierRowOnExpiredId|refusePromoPayoutIfIdExpired)\(/;

/** Routes that must call the rule (the set this change enforces). */
const REQUIRED = [
  'pages/api/cashier.js',
  'pages/api/members/quick-renew.js',
  'pages/api/tournaments/[id]/register.js',
  'pages/api/tournaments/[id]/entries/[entryId]/pay.js',
  'pages/api/tournaments/[id]/entries/[entryId]/rebuy.js',
  'pages/api/tournaments/[id]/entries/[entryId]/addon.js',
  'pages/api/time-billing/sessions/[id]/payment.js',
  'pages/api/leagues/[id]/season.js',
  'pages/api/high-hands/[id].js',
  'pages/api/promotions/[id]/awards.js',
  'pages/api/promotions/[id]/awards/[awardId].js',
  'pages/api/promotions/index.js',
];

/** Writers that do not call the rule, each with its reason. May only shrink. */
const EXEMPT = {
  // Enrollment creates the member and captures the ID in the same request:
  // there is no earlier ID on file to have expired. Its bundle refuses cash on
  // an expired ID outright (route and database function, pinned below).
  'pages/api/members/enroll.js': 'enrollment captures the ID it is judged by',
};

describe('every Title 31 cash writer calls the expired-ID rule', () => {
  const writers = walk('pages/api').filter((f) => WRITES.some((re) => re.test(read(f))));

  it('finds the writers (the scan is not empty)', () => {
    expect(writers.length).toBeGreaterThanOrEqual(REQUIRED.length);
    for (const f of REQUIRED) expect(writers, f).toContain(f);
  });

  it('each writer calls the rule or is exempt with a reason', () => {
    const missing = writers.filter((f) => !CALLS_RULE.test(read(f)) && !EXEMPT[f]);
    expect(missing).toEqual([]);
  });

  it('the membership bundle refuses Title 31 cash on an expired ID before any write', () => {
    const src = read('pages/api/members/enroll.js');
    const stop = src.indexOf("code: 'BUNDLE_ID_EXPIRED'");
    expect(stop).toBeGreaterThan(src.indexOf('countsTowardTitle31({'));
    expect(stop).toBeLessThan(src.indexOf("rpc('commander_enroll_member_bundle'"));
  });

  it('every required route calls the rule and none of them is exempt', () => {
    for (const f of REQUIRED) {
      expect(read(f), f).toMatch(CALLS_RULE);
      expect(EXEMPT[f], f).toBeUndefined();
    }
  });

  it('the exemption list only names real writers that still do not call the rule', () => {
    for (const f of Object.keys(EXEMPT)) {
      expect(writers, `${f} no longer writes cash: remove it from EXEMPT`).toContain(f);
      expect(read(f), `${f} now calls the rule: remove it from EXEMPT`).not.toMatch(CALLS_RULE);
    }
  });

  it('the rule decides by the server venue day and never reads a client flag', () => {
    const src = read('src/lib/commander/expiredIdStop.js');
    expect(src).toMatch(/venueTodayKey\(/);
    expect(src).toMatch(/isIdExpired\(member\.id_expiry, todayKey\)/);
    expect(src).not.toMatch(/body\??\.id_expired\b/);
    expect(src).not.toMatch(/req\.body\??\.id_expiry/);
  });

  it('an override is audited before the write and refused when it cannot be recorded', () => {
    for (const f of ['pages/api/tournaments/[id]/register.js', 'pages/api/tournaments/[id]/entries/[entryId]/pay.js',
      'pages/api/time-billing/sessions/[id]/payment.js', 'pages/api/leagues/[id]/season.js']) {
      const src = read(f);
      expect(src, f).toMatch(/recordExpiredIdOverride\(/);
      expect(src, f).toMatch(/OVERRIDE_NOT_RECORDED/);
    }
    const rule = read('src/lib/commander/expiredIdStop.js');
    expect(rule).toMatch(/stop\.override && !\(await recordExpiredIdOverride\(/);
    // The cashier POST goes through gateCashierRowOnExpiredId, which audits the
    // override before the write and answers OVERRIDE_NOT_RECORDED when it cannot.
    const gate = rule.slice(rule.indexOf('export async function gateCashierRowOnExpiredId'));
    expect(gate).toMatch(/if \(stop\.override && !\(await recordExpiredIdOverride\(stop\.override/);
    expect(gate).toMatch(/OVERRIDE_NOT_RECORDED\.status/);
    const cashier = read('pages/api/cashier.js');
    expect(cashier).toMatch(/if \(idGate\.refuse\) return res\.status\(idGate\.refuse\.status\)\.json\(idGate\.refuse\.body\);/);
    expect(cashier.indexOf('gateCashierRowOnExpiredId(getSupabase()')).toBeLessThan(cashier.indexOf('if (membershipSale) {\n      const { member_id, plan_id'));
  });
});

describe('saving an updated ID is what clears the stop', () => {
  it('PUT /api/members/[id] still accepts id_expiry and the Scan Or Enter ID save sends it there', () => {
    const route = read('pages/api/members/[id].js');
    expect(route).toMatch(/'id_type', 'id_number', 'id_state', 'id_expiry'/);
    expect(read('src/lib/commander/memberIdSave.js')).toMatch(/method: 'PUT'/);
    // The rule reads the record fresh on every attempt: no cache of the expiry.
    expect(read('src/lib/commander/expiredIdStop.js')).toMatch(/\.from\('commander_members'\)\s*\n?\s*\.select\('id, venue_id, id_expiry'\)/);
  });
});

describe('the cashier client handles the refusal', () => {
  it('reads both answer shapes and sends the reason field the server reads', () => {
    expect(CLIENT_CODE).toBe(ID_EXPIRED_STOP_CODE);
    expect(isIdExpiredStop({ code: ID_EXPIRED_STOP_CODE, error: 'x' })).toBe(true);
    expect(isIdExpiredStop({ error: { code: ID_EXPIRED_STOP_CODE, message: 'x' } })).toBe(true);
    expect(isIdExpiredStop({ error: 'ID_EXPIRED_UPDATE_REQUIRED' })).toBe(false);
    expect(isIdExpiredStop(null)).toBe(false);
    expect(idExpiredOverrideFields({ reason: ' Renewal seen ' })).toEqual({ [ID_EXPIRED_OVERRIDE_REASON_FIELD]: 'Renewal seen' });
    expect(idExpiredOverrideFields({ reason: 'ab' })).toEqual({});
    expect(idExpiredOverrideFields(null)).toEqual({});
  });

  it('every cashier POST path sends the override and reports the stop', () => {
    const chip = read('src/components/commander/cashier/cashierChipActions.js');
    const sales = read('src/components/commander/cashier/cashierMemberSales.js');
    expect(chip.match(/\.\.\.idExpiredOverrideFields\(idExpiredOverride\)/g)).toHaveLength(2);
    expect(chip.match(/isIdExpiredStop\(json\) && onIdExpiredStop/g)).toHaveLength(2);
    expect(sales.match(/\.\.\.idExpiredOverrideFields\(idExpiredOverride\)/g)).toHaveLength(2);
    expect(sales.match(/isIdExpiredStop\(json\) && onIdExpiredStop/g)).toHaveLength(2);
  });

  it('the registration dialog handles it for registration and for rebuy / add-on, and stays mounted while suspended', () => {
    const modal = read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx');
    expect(modal.match(/isIdExpiredStop\(json\) && onIdExpiredStop/g)).toHaveLength(2);
    expect(modal.match(/\.\.\.idExpiredOverrideFields\(idOverride\)/g)).toHaveLength(2);
    expect(modal).toMatch(/'x-staff-override': JSON\.stringify\(idOverride\.staff\)/);
    expect(modal).toMatch(/open=\{!suspended\}/);
  });

  it('the page asks for a manager PIN for the override and passes the override for one send only', () => {
    const page = read('pages/commander/cashier.js');
    expect(page).toMatch(/if \(action\?\.type === 'set_opening_bank' \|\| action\?\.type === 'id_override'\) return true;/);
    expect(page).toMatch(/if \(action\?\.type === 'id_override'\) return idStop\.runOverride\(action, staff, executeAction\);/);
    expect(page).toMatch(/\{\.\.\.idStop\.seatProps\}/);
    expect(page).toMatch(/\{idStop\.dialog\}/);
    for (const [name, key] of [['doBuyIn', "'buyin'"], ['doCageOperation', "\\{ type: 'cage_op', payload \\}"], ['doAddTime', "'addtime'"], ['doUpdateMembership', "'membership'"]]) {
      expect(page, name).toMatch(new RegExp(`const ${name} = async \\([^)]*idOverride = null\\)[^\\n]*\\n\\s*\\.\\.\\.idStop\\.opts\\(${key}, idOverride\\)`));
    }
    const hook = read('src/components/commander/cashier/useCashierIdExpiredStop.jsx');
    expect(hook).toMatch(/requestPinFor\(\{ type: 'id_override', reason, stop \}\)/);
    expect(hook).toMatch(/setStop\(null\);\s*\n\s*const override = \{ reason: overrideAction\?\.reason, staff \};/);
  });

  it('the dialog offers Capture Updated ID (the existing ID window) and Manager Override, satin and no yellow', () => {
    const dialog = read('src/components/commander/cashier/CashierIdExpiredStopDialog.jsx');
    expect(dialog).toMatch(/Capture Updated ID/);
    expect(dialog).toMatch(/Manager Override/);
    expect(dialog).toMatch(/import\('\.\.\/members\/MemberIdScannerModal'\)/);
    expect(dialog).toMatch(/saveMemberIdEntry\(stop\.memberId/);
    expect(dialog).toMatch(/SatinDialog/);
    expect(dialog).not.toMatch(/yellow|amber|gold/i);
    expect(read('src/components/commander/shared/staffRouteRegistry.js'))
      .toMatch(/'cashier-id-expired-stop': 'src\/components\/commander\/cashier\/CashierIdExpiredStopDialog\.jsx'/);
  });
});

describe('the stop never refuses a recorded operation (2026-12-22 double post)', () => {
  it('every route that calls checkExpiredIdStop names the ledger key it writes', async () => {
    const { readFileSync } = await import('node:fs');
    const { execSync } = await import('node:child_process');
    const files = execSync("grep -rl 'checkExpiredIdStop(' pages src --include=*.js", { encoding: 'utf8' })
      .trim().split('\n').filter((f) => f && !f.endsWith('src/lib/commander/expiredIdStop.js.map'));
    const missing = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      const calls = src.split('checkExpiredIdStop(').slice(1);
      for (const call of calls) {
        if (call.startsWith('supabase, {\n  venueId, memberId, type, paymentMethods')) continue; // the definition
        const args = call.slice(0, call.indexOf('});') + 3);
        if (!/\brecordedKey\s*[:,}]/.test(args)) missing.push(f);
      }
    }
    expect(missing, 'pass recordedKey (null only where the route answers a repeat before the stop, with a comment)').toEqual([]);
  });
});
