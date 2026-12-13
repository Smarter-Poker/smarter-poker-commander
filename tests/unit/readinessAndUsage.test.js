import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { isReadinessReport } from '../../src/components/commander/system/GoLiveReadinessCard';
import { buildGoLiveReadiness } from '../../src/lib/commander/goLiveReadiness';
import { normalizeScreenPath, shouldRecordScreen, summarizeScreenUsage } from '../../src/lib/commander/screenUsage';

describe('go-live readiness', () => {
  it('accepts the producer contract and rejects incomplete responses before rendering', () => {
    const real = buildGoLiveReadiness({});
    expect(isReadinessReport(real)).toBe(true);
    for (const invalid of [null, {}, { ...real, blocking: undefined }, { ...real, items: [null] }, { ...real, items: [{ label: {} }] }]) {
      expect(isReadinessReport(invalid)).toBe(false);
    }
  });

  it('an empty room is not ready and names what blocks it', () => {
    const r = buildGoLiveReadiness({});
    expect(r.ready).toBe(false);
    expect(r.score).toBe(0);
    expect(r.blocking).toContain('Tables Set Up');
    expect(r.blocking).toContain('A Practice Day Opened And Closed');
  });

  it('a set-up room is ready even with texts, cards and email not connected', () => {
    const r = buildGoLiveReadiness({ tables: 8, gameTypes: 0, managersWithPin: 1, activeStaff: 4, daysClosed: 1 });
    expect(r.ready).toBe(true);
    expect(r.score).toBe(100);
    const texts = r.items.find((i) => i.key === 'texts');
    expect(texts).toMatchObject({ ok: false, required: false });
    expect(texts.detail).toMatch(/Not Connected/);
  });

  it('the route reports only whether a service is connected, never a key', () => {
    const src = fs.readFileSync('pages/api/readiness.js', 'utf8');
    expect(src).toMatch(/guardManager\(req, res\)/);
    expect(src).toMatch(/textsConfigured: isSmsConfigured\(env\)/);
    expect(src).not.toMatch(/json\([^)]*env\./);
  });
});

describe('screen usage', () => {
  it('collapses ids so one screen is one screen', () => {
    expect(normalizeScreenPath('/commander/td/[tournamentId]/clock')).toBe('/commander/td/[id]/clock');
    expect(normalizeScreenPath('/commander/td/453912d4-9c4f-4011-8124-6ad199eae9ff/clock?x=1')).toBe('/commander/td/[id]/clock');
    expect(normalizeScreenPath('/commander/dealer/4')).toBe('/commander/dealer/[n]');
    expect(normalizeScreenPath('/hub/anything')).toBeNull();
  });

  it('records a screen once per device per day', () => {
    const store = new Map();
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    expect(shouldRecordScreen(storage, '/commander/floor', '2026-12-06')).toBe(true);
    expect(shouldRecordScreen(storage, '/commander/floor', '2026-12-06')).toBe(false);
    expect(shouldRecordScreen(storage, '/commander/tables', '2026-12-06')).toBe(true);
    expect(shouldRecordScreen(storage, '/commander/floor', '2026-12-07')).toBe(true);
    expect(shouldRecordScreen(null, '/commander/floor', '2026-12-07')).toBe(false);
  });

  it('ranks screens by use', () => {
    const out = summarizeScreenUsage([
      { details: { screen: '/commander/floor' } }, { details: { screen: '/commander/tables' } },
      { details: { screen: '/commander/floor' } }, { details: {} }, null,
    ]);
    expect(out).toEqual([{ screen: '/commander/floor', opens: 2 }, { screen: '/commander/tables', opens: 1 }]);
  });

  it('stores no player or staff identity', () => {
    const src = fs.readFileSync('pages/api/usage.js', 'utf8');
    expect(src).toMatch(/details: \{ screen, role: staff\.role \|\| null \}/);
    expect(src).not.toMatch(/performed_by: staff/);
  });
});

describe('menu essentials toggle', () => {
  const layout = fs.readFileSync('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx', 'utf8');
  it('shows every screen unless staff choose the short menu on that device', () => {
    expect(layout).toMatch(/const \[essentialsOnly, setEssentialsOnly\] = useState\(false\);/);
    expect(layout).toMatch(/if \(essentialsOnly && !item\.essential && !isActive\) return null;/);
    expect(layout).toMatch(/\{essentialsOnly \? 'Show All Screens' : 'Show Essentials Only'\}/);
  });
});
