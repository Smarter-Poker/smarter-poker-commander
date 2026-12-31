/**
 * The demo signs itself in as one shared account. On smarter.poker that login
 * shares a localStorage key with the player's own, so it signed players out and
 * left them on the Hub as the demo account, Not VIP (2026-12-31).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { demoUrlOffPlayerSite } from '../../src/lib/commander/clubJaqkDemoProspect';

const read = (rel) => readFileSync(join(process.cwd(), rel), 'utf8');
const DEMO = 'https://commander.smarter.poker/commander/demo';

describe('the demo never signs in on the player site', () => {
  it('sends both player origins to the Commander origin with the query kept', () => {
    expect(demoUrlOffPlayerSite({ hostname: 'smarter.poker', search: '' })).toBe(DEMO);
    expect(demoUrlOffPlayerSite({ hostname: 'WWW.smarter.poker' })).toBe(DEMO);
    expect(demoUrlOffPlayerSite({ hostname: 'smarter.poker', search: '?outreach=ao_1111222233334444&org=A%26B' }))
      .toBe(`${DEMO}?outreach=ao_1111222233334444&org=A%26B`);
  });

  it('opens the surface the visitor picked, not the one in the address', () => {
    expect(demoUrlOffPlayerSite({ hostname: 'smarter.poker', search: '?manual=1&next=cash&surface=tv&org=Room' }, '/commander/cashier'))
      .toBe(`${DEMO}?surface=%2Fcommander%2Fcashier&org=Room`);
  });

  it('runs in place everywhere else', () => {
    for (const hostname of ['commander.smarter.poker', 'localhost', '127.0.0.1', 'evil-smarter.poker', '']) {
      expect(demoUrlOffPlayerSite({ hostname, search: '?surface=tv' }, '/commander/tables')).toBeNull();
    }
    expect(demoUrlOffPlayerSite(null)).toBeNull();
  });

  it('is asked before a demo session exists, on the demo page and the sign-in form', () => {
    const demo = read('pages/commander/demo.js');
    expect(demo.indexOf('demoUrlOffPlayerSite(window.location')).toBeGreaterThan(0);
    expect(demo.indexOf('demoUrlOffPlayerSite(window.location')).toBeLessThan(demo.indexOf("fetch('/api/commander/demo/jaqk-launch'"));
    const login = read('pages/commander/login.js');
    const submit = login.slice(login.indexOf('async function handleSubmit'));
    expect(submit.indexOf('demoUrlOffPlayerSite({')).toBeGreaterThan(0);
    expect(submit.indexOf('demoUrlOffPlayerSite({')).toBeLessThan(submit.indexOf('signInWithPassword({'));
  });
});
