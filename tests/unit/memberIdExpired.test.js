/**
 * The cashier's expired-ID rule (2026-12-18): the server's venue-day answer
 * (`id_expired`) decides whenever it is present; only a payload without it
 * falls back to this device's date.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMemberIdExpired } from '../../src/lib/commander/memberIdExpired';
import { evaluateMemberScanAlerts } from '../../src/lib/commander/scanFeedback';
import { readCashierWindow } from './helpers/cashierSource.js';

const NOW = new Date(2026, 11, 18, 9, 0, 0);
const read = (p) => readFileSync(join(__dirname, '..', '..', p), 'utf8');

describe('isMemberIdExpired', () => {
  it('the server answer wins over the device date, both ways', () => {
    expect(isMemberIdExpired({ id_expired: false, id_expiry: '2020-01-01' }, NOW)).toBe(false);
    expect(isMemberIdExpired({ id_expired: true, id_expiry: '2030-01-01' }, NOW)).toBe(true);
  });
  it('falls back to the device date only without a server answer', () => {
    expect(isMemberIdExpired({ id_expiry: '2026-12-17' }, NOW)).toBe(true);
    expect(isMemberIdExpired({ id_expiry: '2026-12-18' }, NOW)).toBe(false);
    expect(isMemberIdExpired({ id_expiry: 'junk' }, NOW)).toBe(false);
    expect(isMemberIdExpired({}, NOW)).toBe(false);
    expect(isMemberIdExpired(null, NOW)).toBe(false);
  });
  it('scan alerts use the same rule', () => {
    const codes = (m) => evaluateMemberScanAlerts(m, NOW).map((a) => a.code);
    expect(codes({ id_expired: true })).toContain('ID_EXPIRED');
    expect(codes({ id_expired: false, id_expiry: '2020-01-01' })).not.toContain('ID_EXPIRED');
  });
});

describe('the cashier carries the server answer and shows it', () => {
  const page = readCashierWindow('page');
  it('every member load copies id_expired when the server sends it', () => {
    expect(page.match(/typeof (?:member|m)\.id_expired === 'boolean'/g)?.length).toBe(3);
  });
  it('the player card marks an expired ID with the shared rule', () => {
    expect(page).toContain("import { isMemberIdExpired } from '../../src/lib/commander/memberIdExpired'");
    expect(page).toContain('isMemberIdExpired(selectedPlayer) && <span');
    expect(page).toContain('data-testid="cashier-id-expired"');
  });
  it('the device-date comparison lives in one place', () => {
    expect(read('src/lib/commander/scanFeedback.js')).not.toMatch(/expStr\s*</);
  });
});
