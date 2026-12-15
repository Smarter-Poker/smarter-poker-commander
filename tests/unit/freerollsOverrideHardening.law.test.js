// Free Rolls Phase 3 independent security review fixes (2026-12-13).
//
// 1. Manager PIN override attempts draw on the shared staff PIN guess budget,
//    like every other route that checks a staff PIN.
// 2. The client can never assert "override_pin_verified": only the server's
//    own role or PIN check counts, and only that reaches the audit row.
// 3. The PIN gate covers typed starting and bagged stacks above the room's own
//    stack rules, not only bonus chips (bagged chips seed the stack).
// 4. Player self-service seat deferral obeys the room's policy setting.
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const read = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('Free Rolls manager override and deferral hardening', () => {
  const quals = read('pages/api/freerolls/[id]/qualifications.js');
  const my = read('pages/api/freerolls/my.js');
  const page = read('pages/commander/freerolls.js');

  it('manager PIN tries go through the shared guess budget before verifyPin', () => {
    expect(quals).toContain("from '../../../../src/lib/commander/pinGuessBudget'");
    const fn = quals.slice(quals.indexOf('async function resolveManagerPinOverride'));
    const gateAt = fn.indexOf('openPinGate(');
    const verifyAt = fn.indexOf('verifyPin(');
    expect(gateAt).toBeGreaterThan(-1);
    expect(verifyAt).toBeGreaterThan(gateAt);
    expect(fn).toContain('pinGate.fail()');
    expect(fn).toContain('sendPinRefusal(');
  });

  it('never trusts a client-asserted override_pin_verified flag', () => {
    expect(quals).not.toMatch(/req\.body\?\.override_pin_verified/);
    expect(page).not.toContain('override_pin_verified');
  });

  it('PIN gate covers starting and bagged stack overrides, not only bonus chips', () => {
    const fn = quals.slice(quals.indexOf('function needsManagerPin'), quals.indexOf('async function resolveManagerPinOverride'));
    expect(fn).toContain('bonus > threshold');
    expect(fn).toContain('starting > stackCeiling');
    expect(fn).toContain('bagged > stackCeiling');
    expect(quals.match(/= needsManagerPin\(settings, \{/g)?.length).toBe(2);
    expect(quals.match(/if \(pinCheck\.refused\) return;/g)?.length).toBe(4);
  });

  it('the add-player screen sends the verified PIN so the server can check it', () => {
    expect(page).toContain('executeAddPlayer(targetId, { manager_pin: verifiedPin || undefined })');
    expect(page).toContain('pinOverride.manager_pin ? { manager_pin: pinOverride.manager_pin }');
  });

  it('seat deferral obeys the room policy instead of always allowing it', () => {
    const block = my.slice(my.indexOf('const deferPolicyEnabled'), my.indexOf('DEFERRAL_NOT_ALLOWED'));
    expect(block).not.toContain('targetInSameVenue');
    expect(block).toContain("double_qualifier_policy === 'defer_next'");
    expect(block).toContain("no_show_policy === 'defer_allowed'");
  });
});
