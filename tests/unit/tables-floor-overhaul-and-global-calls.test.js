/**
 * Regression suite for Commander Tables & Floor Overhaul + Room-Wide Flashing Floor Calls
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCashierExcludedPath, isCashierRole } from '../../src/components/commander/shared/GlobalFloorCallOverlay.jsx';
import { resolvePlayerAvatar, fallbackPlayerAvatar } from '../../src/lib/commander/playerAvatar.js';
import { attentionAlertKey, pruneDismissedFloorAlerts, filterDismissedFeed } from '../../src/lib/commander/floorAttentionServer.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('GlobalFloorCallOverlay screens and cashier exclusion', () => {
  it('excludes all cashier paths, cashier customer displays, login routes, and cashier role', () => {
    expect(isCashierExcludedPath('/commander/cashier')).toBe(true);
    expect(isCashierExcludedPath('/commander/cashier/fills')).toBe(true);
    expect(isCashierExcludedPath('/commander/displays/cashier-customer')).toBe(true);
    expect(isCashierExcludedPath('/commander/login')).toBe(true);
    expect(isCashierExcludedPath('/commander/tables')).toBe(false);
    expect(isCashierExcludedPath('/commander/floor')).toBe(false);
    expect(isCashierExcludedPath('/commander/dealer-rotation')).toBe(false);
    expect(isCashierExcludedPath('/commander/displays/waitlist')).toBe(false);
    expect(isCashierExcludedPath('/commander/dealer/1')).toBe(false);
    expect(isCashierExcludedPath('/commander/kiosk')).toBe(false);

    expect(isCashierRole({ role: 'cashier' })).toBe(true);
    expect(isCashierRole({ role: 'Cashier' })).toBe(true);
    expect(isCashierRole({ role: 'floor' })).toBe(false);
    expect(isCashierRole({ role: 'manager' })).toBe(false);
    expect(isCashierRole(null)).toBe(false);
  });

  // Owner rule, 2027-01-02: staff computers and Tournament Director tablets only.
  it('mounts on CommanderLayout and, for unanswered calls only, the Waiting List TV', () => {
    const mounts = execFileSync('git', ['grep', '-l', '<GlobalFloorCallOverlay', '--', 'pages', 'src'], { cwd: ROOT, encoding: 'utf8' })
      .trim().split('\n').sort();
    expect(mounts).toEqual([
      'src/components/commander/displays/TvDisplayShell.jsx',
      'src/components/commander/shared/CommanderLayout.jsx',
    ]);
    const shell = read('src/components/commander/displays/TvDisplayShell.jsx');
    expect(shell.match(/<GlobalFloorCallOverlay/g)).toHaveLength(1);
    expect(shell).toMatch(/screenName === 'Waitlist' && \(\s*<GlobalFloorCallOverlay venueId=\{venueId\} unansweredOnly /);
    expect(read('pages/commander/displays/waitlist.js')).toContain('screenName="Waitlist"');
    for (const rel of ['tables', 'players', 'clock', 'register', 'index']) {
      expect(read(`pages/commander/td/[tournamentId]/${rel}.js`)).toContain('<CommanderLayout');
    }
    expect(read('pages/commander/tournaments/[id]/clock-display.js')).not.toContain('screenName="Waitlist"');
  });

  it('hides floor calls on the wallboard unless a staff computer opened it', () => {
    const wallboard = read('pages/commander/displays/floor-wallboard.js');
    expect(wallboard).toContain('const showFloorCalls = isPreview && !isTvMode;');
    expect(wallboard).toContain('const showCalls = showFloorCalls && (');
    expect(wallboard).toContain('{showFloorCalls && (');
    expect(wallboard).toContain('feeds: { ...attention.feeds, calls: null }');
  });

  it('keeps the flashing Floor Call banner and its one-tap clear', () => {

    const overlaySrc = read('src/components/commander/shared/GlobalFloorCallOverlay.jsx');
    expect(overlaySrc).toContain('FLOOR CALL');
    expect(overlaySrc).toContain('Clear Floor Call');
    expect(overlaySrc).toContain('cmdFloorCallFlash');
    expect(overlaySrc).toContain('role="alert"');
    expect(overlaySrc).not.toContain('role="dialog"');
  });
});

describe('Player avatar resolver and black-rail table felt branding', () => {
  it('resolves valid photo URLs and falls back deterministically to illustrated avatars', () => {
    expect(resolvePlayerAvatar('https://cdn.smarter.poker/u1.jpg', 's1')).toBe('https://cdn.smarter.poker/u1.jpg');
    const a = resolvePlayerAvatar(null, 't1-s3-Emily');
    const b = resolvePlayerAvatar('', 't1-s3-Emily');
    expect(a).toBe(b);
    expect(a).toMatch(/\/images\/avatars\/[a-z]+\.webp$/);
    expect(fallbackPlayerAvatar('seed-a')).toBe(fallbackPlayerAvatar('seed-a'));
  });

  it('Tables page renders club logo + game/stakes branding, avatars, Table Advisor, Pit Tools, and omits removed clutter', () => {
    const tablesSrc = read('pages/commander/tables.js');
    expect(tablesSrc).toContain('Table Advisor');
    expect(tablesSrc).toContain('Pit Tools');
    expect(tablesSrc).toContain('resolvePlayerAvatar');
    expect(tablesSrc).toContain('venueLogoUrl');
    expect(tablesSrc).not.toContain('Demand Advisor');
    expect(tablesSrc).not.toContain('Private Booking');
    expect(tablesSrc).not.toContain('Maintenance Log');

    const drawersSrc = read('src/components/commander/tables/TablesSecondaryDrawers.jsx');
    expect(drawersSrc).not.toContain('Table-Change Queue');
    expect(drawersSrc).not.toContain("key: 'maintenance'");
  });
});

describe('Dashboard Clear Alerts and Open Cash Game removal', () => {
  it('prunes expired alert dismissals and filters dismissed rows cleanly', () => {
    const now = Date.parse('2026-12-13T20:00:00Z');
    const rowA = { label: 'Table 3 Clock Running 27 Hr', detail: 'Brian Anderson · Seat 5', href: '/commander/tables?table=3' };
    const rowB = { label: 'Table 2 Needs A Dealer', detail: '1/2 NLH', href: '/commander/dealer-rotation?tableId=t2' };
    const keyA = attentionAlertKey(rowA);
    const keyB = attentionAlertKey(rowB);
    expect(keyA).not.toBe(keyB);

    const pruned = pruneDismissedFloorAlerts({
      [keyA]: now - 1000,
      old_key: now - (30 * 60 * 60 * 1000),
    }, now);
    expect(pruned[keyA]).toBeDefined();
    expect(pruned.old_key).toBeUndefined();

    const filtered = filterDismissedFeed({ rows: [rowA, rowB] }, pruned);
    expect(filtered.rows).toHaveLength(1);
    expect(attentionAlertKey(filtered.rows[0])).toBe(keyB);
  });

  it('removes redundant Open Cash Game card from dashboard floor drawer and exposes Clear Alerts in FloorAttention', () => {
    const dashSrc = read('pages/commander/dashboard.js');
    expect(dashSrc).not.toContain("label: 'Open Cash Game'");

    const attSrc = read('src/components/commander/floor/FloorAttention.jsx');
    expect(attSrc).toContain('Clear Alerts');
    expect(attSrc).toContain('/api/commander/floor/attention');
  });
});
