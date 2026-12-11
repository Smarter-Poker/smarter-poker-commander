import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { splitUrgentCalls, FULL_ALERT_MS } from '../../src/lib/commander/floorCallAlert';

const NOW = Date.parse('2026-12-07T05:00:00Z');
const ago = (ms) => new Date(NOW - ms).toISOString();

describe('floor call alert steps aside', () => {
  it('a new call gets the full card; an older one folds into the count', () => {
    const out = splitUrgentCalls([
      { id: 'new', created_at: ago(20000) },
      { id: 'old', created_at: ago(27 * 60000) },
      { id: 'older', created_at: ago(40 * 60000) },
    ], NOW);
    expect(out.fresh.map((c) => c.id)).toEqual(['new']);
    expect(out.waiting.map((c) => c.id)).toEqual(['old', 'older']);
    expect(out.oldestWaitingAt).toBe(ago(40 * 60000));
  });

  it('the boundary is ninety seconds and junk never throws', () => {
    expect(splitUrgentCalls([{ id: 'a', created_at: ago(FULL_ALERT_MS - 1) }], NOW).fresh).toHaveLength(1);
    expect(splitUrgentCalls([{ id: 'a', created_at: ago(FULL_ALERT_MS) }], NOW).waiting).toHaveLength(1);
    expect(splitUrgentCalls(null, NOW)).toEqual({ fresh: [], waiting: [], oldestWaitingAt: null });
    expect(splitUrgentCalls([{ id: 'x' }], NOW).waiting).toHaveLength(1);
  });

  it('the host still shows every call, as a card or in the count', () => {
    const host = fs.readFileSync('src/components/commander/shared/CommanderPowerHost.jsx', 'utf8');
    expect(host).toContain('urgentSplit.fresh.map((call) => (');
    expect(host).toMatch(/Floor Calls Waiting/);
  });
});

describe('locked kiosk', () => {
  const kiosk = fs.readFileSync('pages/commander/kiosk.js', 'utf8');
  it('?lock=1 is remembered and the public kiosk header has no account controls', () => {
    expect(kiosk).toMatch(/params\.get\('lock'\) === '1'\) window\.localStorage\.setItem\('commander_kiosk_locked', '1'\)/);
    const app = fs.readFileSync('pages/_app.js', 'utf8');
    const publicRoutes = app.slice(app.indexOf('const PUBLIC_SCREEN_ROUTES'), app.indexOf('export function isPublicScreenRoute'));
    expect(publicRoutes).toContain("'/commander/kiosk'");
    expect(app).toContain('<PublicGlobalHeader publicScreen />');
  });
  it('the header stays visible and ?lock=0 asks the server (Kiosk Exit PIN) before releasing the device', () => {
    expect(kiosk).not.toMatch(/kioskLocked[\s\S]{0,200}display: none/);
    // wave-2 QA D-8: ?lock=0 no longer unlocks on its own.
    expect(kiosk).not.toMatch(/params\.get\('lock'\) === '0'\) window\.localStorage\.removeItem/);
    expect(kiosk).toMatch(/params\.get\('lock'\) === '0' && locked\) tryUnlock\(''\)/);
    expect(kiosk).toMatch(/\/api\/commander\/settings\/kiosk-exit/);
  });
});
