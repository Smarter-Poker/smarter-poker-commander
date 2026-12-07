/**
 * LAW: the "Create Your Club Page" reminder never opens over working screens.
 *
 * Found 2026-12-06 in the screen-by-screen review: the full-screen reminder
 * opened on Cashier, the Floor Map and every other screen, for every role,
 * every day until dismissed.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const source = fs.readFileSync(
  path.join(process.cwd(), 'vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx'),
  'utf8'
);
const block = source.split('// club-page-reminder:start')[1].split('// club-page-reminder:end')[0];
// eslint-disable-next-line no-new-func
const shouldOffer = new Function(`${block}; return shouldOfferClubPageReminder;`)();

const NOW = Date.parse('2026-12-06T18:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

describe('club page reminder law', () => {
  it('is offered to a manager on the dashboard', () => {
    expect(shouldOffer({ role: 'manager', pathname: '/commander/dashboard', lastDismissed: null, now: NOW })).toBe(true);
  });

  it('is never offered on a working screen', () => {
    for (const pathname of ['/commander/cashier', '/commander/floor', '/commander/waitlist/desk', '/commander/td/[id]/clock']) {
      expect(shouldOffer({ role: 'owner', pathname, lastDismissed: null, now: NOW })).toBe(false);
    }
  });

  it('is never offered to floor, cashier or dealer roles', () => {
    for (const role of ['dealer', 'floor', 'cashier', 'staff', '', undefined]) {
      expect(shouldOffer({ role, pathname: '/commander/dashboard', lastDismissed: null, now: NOW })).toBe(false);
    }
  });

  it('"Remind Me Later" holds for seven days', () => {
    const args = { role: 'owner', pathname: '/commander/dashboard', now: NOW };
    expect(shouldOffer({ ...args, lastDismissed: new Date(NOW - 6 * DAY).toISOString() })).toBe(false);
    expect(shouldOffer({ ...args, lastDismissed: new Date(NOW - 8 * DAY).toISOString() })).toBe(true);
  });

  it('the dialog is only opened through the gate', () => {
    const opens = source.match(/setShowClubPagePopup\(true\)/g) || [];
    expect(opens).toHaveLength(1);
    expect(source).toMatch(/if \(reminderAllowed\) setShowClubPagePopup\(true\)/);
  });
});
