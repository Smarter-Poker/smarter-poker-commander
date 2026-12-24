/**
 * scanFeedbackTone.js: a distinct tone and vibration for every cashier scan
 * outcome, with mute and haptics preferences honoured and no call able to throw.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  SCAN_OUTCOME_FEEDBACK,
  browserVibrator,
  scanOutcomeFeedback,
  signalScanOutcome,
} from '../../src/lib/commander/scanFeedbackTone';
import { readCashierWindow } from './helpers/cashierSource.js';

const read = (rel) => readFileSync(resolve(__dirname, '../..', rel), 'utf8');

describe('outcome mapping', () => {
  it('success and failure use different tones and different vibration patterns', () => {
    expect(SCAN_OUTCOME_FEEDBACK.success.tone).toBe('success');
    expect(SCAN_OUTCOME_FEEDBACK.failure.tone).toBe('error');
    expect(SCAN_OUTCOME_FEEDBACK.success.vibrate).not.toEqual(SCAN_OUTCOME_FEEDBACK.failure.vibrate);
  });

  it('an unknown outcome is a failure, never silence', () => {
    expect(scanOutcomeFeedback('weird')).toBe(SCAN_OUTCOME_FEEDBACK.failure);
    expect(scanOutcomeFeedback(undefined)).toBe(SCAN_OUTCOME_FEEDBACK.failure);
    expect(scanOutcomeFeedback(true)).toBe(SCAN_OUTCOME_FEEDBACK.success);
    expect(scanOutcomeFeedback('alert')).toBe(SCAN_OUTCOME_FEEDBACK.alert);
  });
});

describe('signalScanOutcome', () => {
  it('plays the tone and vibrates the pattern', () => {
    const playTone = vi.fn(() => true);
    const vibrate = vi.fn(() => true);
    expect(signalScanOutcome('success', { playTone, vibrate })).toEqual({ tone: true, vibrated: true });
    expect(playTone).toHaveBeenCalledWith('success');
    expect(vibrate).toHaveBeenCalledWith([40]);
    signalScanOutcome('failure', { playTone, vibrate });
    expect(playTone).toHaveBeenLastCalledWith('error');
    expect(vibrate).toHaveBeenLastCalledWith([90, 60, 90]);
  });

  it('a muted tone (playScanTone answers false) is reported, and vibration still happens', () => {
    const vibrate = vi.fn(() => true);
    expect(signalScanOutcome('success', { playTone: () => false, vibrate })).toEqual({ tone: false, vibrated: true });
  });

  it('haptics turned off: no vibration', () => {
    const vibrate = vi.fn();
    expect(signalScanOutcome('failure', { playTone: () => true, vibrate, hapticsEnabled: () => false }).vibrated).toBe(false);
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('nothing it calls can throw out of it', () => {
    const boom = () => { throw new Error('NotAllowedError'); };
    expect(signalScanOutcome('success', { playTone: boom, vibrate: boom, hapticsEnabled: boom })).toEqual({ tone: false, vibrated: false });
    expect(signalScanOutcome('success')).toEqual({ tone: false, vibrated: false });
  });

  it('the vibration pattern handed out is a copy, so a caller cannot change the table', () => {
    signalScanOutcome('success', { vibrate: (p) => { p.push(999); return true; } });
    expect(SCAN_OUTCOME_FEEDBACK.success.vibrate).toEqual([40]);
  });
});

describe('browserVibrator', () => {
  it('null where navigator.vibrate is missing; bound where it exists', () => {
    expect(browserVibrator(undefined)).toBeNull();
    expect(browserVibrator({})).toBeNull();
    const nav = { vibrate: vi.fn(function vib() { return this === nav; }) };
    expect(browserVibrator(nav)([10])).toBe(true);
    expect(nav.vibrate).toHaveBeenCalledWith([10]);
  });
});

describe('wiring (source contract)', () => {
  it('the cashier page signals every scan outcome through the lazily loaded device module', () => {
    const page = readCashierWindow('page');
    expect(page).toContain("devices?.signalCashierScan?.(outcome)");
    const start = page.indexOf('const handleScanResult = async (qrData) => {');
    const body = page.slice(start, page.indexOf('const handleScanResultRef = useRef(null);', start));
    expect(body.match(/signal\('success'\)/g)).toHaveLength(2); // voucher, member found
    expect(body.match(/signal\('failure'\)/g)).toHaveLength(3); // 403, other refusal or not found, network
    // No static import: the page's first load must not grow.
    expect(page).not.toMatch(/^import .*scanFeedbackTone/m);
  });

  it('the device module and the dialog use playScanTone, the haptics preference and the guarded vibrator', () => {
    const device = read('src/components/commander/cashier/cashierDeviceActions.js');
    expect(device).toContain('playTone: playScanTone');
    expect(device).toContain('hapticsEnabled: tabletHapticsEnabled');
    const modal = read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx');
    expect(modal).toContain("import { scanSignal } from './cashierScanSignal';");
    expect(read('src/components/commander/cashier/cashierScanSignal.js')).toContain('signalScanOutcome(outcome, { playTone: playScanTone, vibrate: browserVibrator(), hapticsEnabled: tabletHapticsEnabled })');
    const lookup = modal.slice(modal.indexOf('const lookupByCode = useCallback('), modal.indexOf('}, [venueId, mode, onChangeMode, onSelectPlayer, lookupSatelliteVoucher]);'));
    expect(lookup).not.toContain('playScanTone(');
    expect(lookup).toContain("scanSignal('success')");
  });
});

describe('signalCashierScan', () => {
  it('vibrates with the failure pattern when the device supports it', async () => {
    vi.resetModules();
    vi.doMock('../../src/lib/commander/scanFeedback', () => ({ playScanTone: vi.fn(() => true) }));
    vi.doMock('../../src/lib/commander/tabletFeedback', () => ({ tabletHapticsEnabled: () => true }));
    const vibrate = vi.fn(() => true);
    vi.stubGlobal('navigator', { vibrate });
    const { signalCashierScan } = await import('../../src/components/commander/cashier/cashierDeviceActions');
    expect(signalCashierScan('failure')).toEqual({ tone: true, vibrated: true });
    expect(vibrate).toHaveBeenCalledWith([90, 60, 90]);
    vi.unstubAllGlobals();
    vi.doUnmock('../../src/lib/commander/scanFeedback');
    vi.doUnmock('../../src/lib/commander/tabletFeedback');
  });
});
