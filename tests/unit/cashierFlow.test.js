/**
 * Cashier flow routing (src/lib/commander/cashierFlow.js).
 *
 * Why this exists: on 2026-12-17 a "return to this flow" target that was only
 * cleared on a successful selection sent every later card read to Add Time.
 * The rules now live in one pure module; every transition is pinned here.
 */
import { describe, expect, it } from 'vitest';
import { CASHIER_FLOWS, CLUB_FEATURE_FLOWS, DEFAULT_SCAN_MODE, IDLE_LOOKUP, LOOKUP_OUTCOMES, SCAN_MODES, canOpenFlow, flowNeedsClubFeatures, flowSurface, isCashierFlow, normalizeScanMode, settleLookup, startLookup, unpromptedScanFlow, withoutClubOnlyTarget } from '../../src/lib/commander/cashierFlow';
import { parseCashierDeepLink } from '../../src/lib/commander/cashierFlowDeferred';

const CLUB = { showClubFeatures: true };
const NO_CLUB = { showClubFeatures: false };

describe('cashier flows', () => {
  it('is the fixed set, and only Add Time and Membership need club features', () => {
    expect([...CASHIER_FLOWS].sort()).toEqual([
      'addtime', 'buyin', 'cash_out', 'chip_fill', 'membership', 'register_tournament', 'seat_cash', 'table_credit',
    ]);
    expect([...CLUB_FEATURE_FLOWS].sort()).toEqual(['addtime', 'membership']);
    for (const flow of CASHIER_FLOWS) {
      expect(isCashierFlow(flow)).toBe(true);
      expect(flowNeedsClubFeatures(flow)).toBe(flow === 'addtime' || flow === 'membership');
      expect(canOpenFlow(flow, CLUB)).toBe(true);
      expect(canOpenFlow(flow, NO_CLUB)).toBe(!(flow === 'addtime' || flow === 'membership'));
    }
  });

  it('refuses anything that is not a flow', () => {
    for (const bad of [null, undefined, '', 'tournament_cash_out', 'buy_in', 42, {}, 'constructor', 'toString']) {
      expect(isCashierFlow(bad)).toBe(false);
      expect(canOpenFlow(bad, CLUB)).toBe(false);
      expect(flowSurface(bad)).toBeNull();
    }
  });

  it('maps each flow to the page state it lives in', () => {
    expect(flowSurface('buyin')).toEqual({ surface: 'buyin', value: true });
    for (const op of ['cash_out', 'chip_fill', 'table_credit']) expect(flowSurface(op)).toEqual({ surface: 'cage_op', value: op });
    expect(flowSurface('addtime')).toEqual({ surface: 'addtime', value: true });
    expect(flowSurface('membership')).toEqual({ surface: 'membership', value: true });
    for (const mode of ['register_tournament', 'seat_cash']) expect(flowSurface(mode)).toEqual({ surface: 'seat_or_tournament', value: mode });
  });
});

describe('pending lookup', () => {
  it('starts from a flow, or from nowhere', () => {
    for (const flow of CASHIER_FLOWS) expect(startLookup(flow)).toEqual({ returnTo: flow });
    expect(startLookup()).toBe(IDLE_LOOKUP);
    expect(startLookup(null)).toBe(IDLE_LOOKUP);
    expect(startLookup('not_a_flow')).toBe(IDLE_LOOKUP);
  });

  it('selected, cancelled and failed each return to the flow and clear the target', () => {
    for (const outcome of ['selected', 'cancelled', 'failed']) {
      for (const flow of CASHIER_FLOWS) {
        const settled = settleLookup(startLookup(flow), outcome, CLUB);
        expect(settled.resume).toBe(flow);
        expect(settled.state).toBe(IDLE_LOOKUP);
      }
    }
  });

  it('a lookup started from nowhere resumes nothing', () => {
    for (const outcome of ['selected', 'cancelled', 'failed']) {
      expect(settleLookup(startLookup(), outcome, CLUB)).toEqual({ state: IDLE_LOOKUP, resume: null });
      expect(settleLookup(undefined, outcome, CLUB)).toEqual({ state: IDLE_LOOKUP, resume: null });
      expect(settleLookup({ returnTo: 'garbage' }, outcome, CLUB)).toEqual({ state: IDLE_LOOKUP, resume: null });
    }
  });

  it('the abandoned lookup: start from Add Time, cancel, then an unrelated selection does NOT resume Add Time', () => {
    let state = startLookup('addtime');
    const cancelled = settleLookup(state, 'cancelled', CLUB);
    expect(cancelled.resume).toBe('addtime'); // closing the search returns to Add Time once
    state = cancelled.state;
    expect(state).toBe(IDLE_LOOKUP);
    // Later: an unprompted card read selects a player. Nothing is waiting.
    const later = settleLookup(state, 'selected', CLUB);
    expect(later.resume).toBeNull();
    expect(later.state).toBe(IDLE_LOOKUP);
    // So the station default applies, not Add Time.
    expect(unpromptedScanFlow({ fromQrScan: true, resumed: Boolean(later.resume), anyFlowOpen: false, defaultScanMode: 'register_tournament' }))
      .toBe('register_tournament');
  });

  it('a card that is not found keeps the flow waiting; the next outcome still clears it', () => {
    const waiting = startLookup('cash_out');
    const notFound = settleLookup(waiting, 'card_not_found', CLUB);
    expect(notFound).toEqual({ state: waiting, resume: null });
    const picked = settleLookup(notFound.state, 'selected', CLUB);
    expect(picked).toEqual({ state: IDLE_LOOKUP, resume: 'cash_out' });
  });

  it('a satellite voucher always lands on Tournament Registration and clears the target', () => {
    expect(settleLookup(startLookup('addtime'), 'voucher', CLUB)).toEqual({ state: IDLE_LOOKUP, resume: 'register_tournament' });
    expect(settleLookup(IDLE_LOOKUP, 'voucher', NO_CLUB)).toEqual({ state: IDLE_LOOKUP, resume: 'register_tournament' });
  });

  it('a club-only flow does not resume once club features are off, and the target is still cleared', () => {
    for (const flow of CLUB_FEATURE_FLOWS) {
      expect(settleLookup(startLookup(flow), 'selected', NO_CLUB)).toEqual({ state: IDLE_LOOKUP, resume: null });
      expect(withoutClubOnlyTarget(startLookup(flow))).toBe(IDLE_LOOKUP);
    }
    const buyin = startLookup('buyin');
    expect(withoutClubOnlyTarget(buyin)).toBe(buyin);
    expect(withoutClubOnlyTarget(null)).toBe(IDLE_LOOKUP);
  });

  it('no outcome other than card_not_found can leave a target behind', () => {
    for (const outcome of LOOKUP_OUTCOMES) {
      for (const flow of CASHIER_FLOWS) {
        const { state } = settleLookup(startLookup(flow), outcome, CLUB);
        if (outcome === 'card_not_found') expect(state.returnTo).toBe(flow);
        else expect(state).toBe(IDLE_LOOKUP);
      }
    }
    // An unknown outcome is treated as an exit, never as "keep waiting".
    expect(settleLookup(startLookup('addtime'), 'something_new', CLUB).state).toBe(IDLE_LOOKUP);
  });

  it('lookup states cannot be mutated in place', () => {
    expect(Object.isFrozen(IDLE_LOOKUP)).toBe(true);
    expect(Object.isFrozen(startLookup('buyin'))).toBe(true);
  });
});

describe('unprompted card read', () => {
  const base = { fromQrScan: true, resumed: false, anyFlowOpen: false };

  it('follows the station default', () => {
    expect(unpromptedScanFlow({ ...base, defaultScanMode: 'register_tournament' })).toBe('register_tournament');
    expect(unpromptedScanFlow({ ...base, defaultScanMode: 'seat_cash' })).toBe('seat_cash');
    expect(unpromptedScanFlow({ ...base, defaultScanMode: 'buy_in' })).toBe('buyin');
    expect(unpromptedScanFlow({ ...base, defaultScanMode: 'cash_out' })).toBe('cash_out');
    expect(unpromptedScanFlow({ ...base, defaultScanMode: 'profile_only' })).toBeNull();
  });

  it('a missing or unknown preference is Tournament Registration', () => {
    expect(DEFAULT_SCAN_MODE).toBe('register_tournament');
    expect([...SCAN_MODES]).toEqual(['register_tournament', 'seat_cash', 'buy_in', 'cash_out', 'profile_only']);
    for (const bad of [undefined, null, '', 'addtime', 'nonsense']) {
      expect(normalizeScanMode(bad)).toBe('register_tournament');
      expect(unpromptedScanFlow({ ...base, defaultScanMode: bad })).toBe('register_tournament');
    }
  });

  it('does nothing when the read was asked for, resumed a flow, or something is already open', () => {
    for (const defaultScanMode of SCAN_MODES) {
      expect(unpromptedScanFlow({ ...base, defaultScanMode, fromQrScan: false })).toBeNull();
      expect(unpromptedScanFlow({ ...base, defaultScanMode, resumed: true })).toBeNull();
      expect(unpromptedScanFlow({ ...base, defaultScanMode, anyFlowOpen: true })).toBeNull();
    }
    expect(unpromptedScanFlow()).toBeNull();
  });
});

describe('deep link', () => {
  it('maps each action to its flow', () => {
    const id = '0b9d6c0e-6a55-4d0e-9a53-0d6a3c1d2e3f';
    expect(parseCashierDeepLink({ action: 'addtime', member_id: id })).toEqual({ memberId: id, action: 'addtime', flow: 'addtime', needsClubFeatures: true });
    expect(parseCashierDeepLink({ action: 'buy_time', member_id: id })).toMatchObject({ flow: 'addtime', needsClubFeatures: true });
    expect(parseCashierDeepLink({ action: 'membership', member_id: id })).toMatchObject({ flow: 'membership', needsClubFeatures: true });
    expect(parseCashierDeepLink({ action: 'cashout', member_id: id })).toMatchObject({ flow: 'cash_out', needsClubFeatures: false });
    expect(parseCashierDeepLink({ action: 'register_tournament', member_id: id })).toMatchObject({ flow: 'register_tournament', needsClubFeatures: false });
  });

  it('a link that names only the member selects the player and opens nothing', () => {
    expect(parseCashierDeepLink({ member_id: 'm-1' })).toEqual({ memberId: 'm-1', action: null, flow: null, needsClubFeatures: false });
    expect(parseCashierDeepLink({ memberId: 'm-2' })).toMatchObject({ memberId: 'm-2', flow: null });
  });

  it('an unknown action selects the player and opens nothing', () => {
    for (const action of ['delete', 'buyin', 'constructor', '__proto__', 'toString']) {
      expect(parseCashierDeepLink({ action, member_id: 'm-1' })).toMatchObject({ memberId: 'm-1', flow: null, needsClubFeatures: false });
    }
  });

  it('takes the first of a repeated parameter, prefers member_id, and trims', () => {
    expect(parseCashierDeepLink({ action: ['membership', 'cashout'], member_id: [' m-1 ', 'm-9'] })).toMatchObject({ memberId: 'm-1', flow: 'membership' });
    expect(parseCashierDeepLink({ member_id: 'm-1', memberId: 'm-2' }).memberId).toBe('m-1');
  });

  it('no usable member id means no intent', () => {
    for (const query of [undefined, null, {}, { action: 'addtime' }, { member_id: '' }, { member_id: '   ' }, { member_id: 7 }, { member_id: 'x'.repeat(129) }]) {
      expect(parseCashierDeepLink(query)).toBeNull();
    }
  });

  it('never reads a name from the link', () => {
    const intent = parseCashierDeepLink({ action: 'addtime', member_id: 'm-1', member: 'Ada Lovelace' });
    expect(Object.keys(intent).sort()).toEqual(['action', 'flow', 'memberId', 'needsClubFeatures']);
    expect(JSON.stringify(intent)).not.toContain('Ada');
  });
});
