import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Needs Attention "Clocks Running" links open a seat on Tables and focus its
// Unseat Player control. The handling loads after first paint so it stays out
// of the Tables first-load budget (2026-12-11), but it must stay wired.
const tables = readFileSync('pages/commander/tables.js', 'utf8');
const deepLink = readFileSync('src/components/commander/tables/TablesDeepLink.jsx', 'utf8');

describe('Tables deep links from Needs Attention', () => {
  it('Tables renders the deferred deep-link handler with its seat opener', () => {
    expect(tables).toMatch(/const TablesAddons = dynamic\(\(\) => import\('..\/..\/src\/components\/commander\/tables\/TablesAddons'\), \{ ssr: false \}\)/);
    expect(tables).toContain('tables={tables} openSeat={setSeatDrawer} />');
    const addons = readFileSync('src/components/commander/tables/TablesAddons.jsx', 'utf8');
    expect(addons).toContain('<TablesDeepLink tables={tables} openSeat={openSeat} selectTable={selectTable} />');
    expect(addons).toContain('<FloorSuggestions venueId={venueId} games={games} onMoveGames={onMoveGames} />');
    expect(tables).not.toContain("from '../../src/lib/commander/useFocusParam'");
  });

  it('the handler opens the linked seat once and focuses the clearing control', () => {
    expect(deepLink).toMatch(/router\.query\.tableId/);
    expect(deepLink).toMatch(/router\.query\.seat/);
    expect(deepLink).toMatch(/opened\.current === key/);
    expect(deepLink).toMatch(/openSeat\(\{ tableId: table\.id, seatNumber \}\)/);
    expect(deepLink).toContain('useFocusParam();');
  });
});
