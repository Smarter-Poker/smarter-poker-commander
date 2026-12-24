/**
 * DEVICES, ACCESSIBILITY, TABLET SCROLL AND PAGE WEIGHT (Lane H, 2026-12-11)
 *
 * docs/changelog/2026-12-11-lane-h-device-a11y-weight.md. Pins what that
 * change made true, so it cannot quietly come back:
 *  1. the offline write queue (offlineQueue.js) is not on the first load of
 *     the pages that write through resilientWrite: resilientWrite reads the
 *     staff identity from offlineContext.js and loads the queue on demand,
 *     and a write that must be queued still is;
 *  2. the player's waitlist status page takes the member card QR helper from
 *     its own module, not from the cashier helper set;
 *  3. the dashboard's TV wall card art loads after first paint;
 *  4. the page glow is a fixed layer, never `background-attachment: fixed`
 *     (which repainted the whole page on every wheel-scroll frame);
 *  5. page bar and toolbar keys are at least 44x44 on a phone;
 *  6. the device, accessibility and tablet scroll specs run in CI, in a job
 *     the required `build` check needs, with WebKit installed.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('the offline write queue loads on demand', () => {
  const rw = read('src/lib/commander/resilientWrite.js');

  it('resilientWrite has no static import of the queue', () => {
    expect(rw).not.toMatch(/^import[^;]*from '\.\/offlineQueue'/m);
    expect(rw).toMatch(/^import \{ offlineWriteContext \} from '\.\/offlineContext';$/m);
    expect(rw).toMatch(/import\((?:\/\* webpackChunkName: "\w+" \*\/ )?'\.\/offlineEnqueue'\)/);
    expect(read('src/lib/commander/offlineEnqueue.js')).toMatch(/export \{ enqueueIdbMutation, resolveOfflineActionUrl \} from '\.\/offlineQueue';/);
  });

  it('offlineQueue still exports the same identity reader', async () => {
    const queue = await import('../../src/lib/commander/offlineQueue.js');
    const context = await import('../../src/lib/commander/offlineContext.js');
    expect(queue.offlineWriteContext).toBe(context.offlineWriteContext);
  });

  it('a write that fails for lack of network is still queued', async () => {
    const { resilientWrite } = await import('../../src/lib/commander/resilientWrite.js');
    const fetchImpl = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const res = await resilientWrite('/api/commander/waitlist', { method: 'POST', body: { player_name: 'Queue Law' } }, { actionType: 'waitlist_join', fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ ok: true, status: 202, queuedOffline: true });
    expect(res.mutation?.url).toMatch(/\/waitlist/);
  });

  it('a write that may not be queued reports it, never a fake success', async () => {
    const { resilientWrite } = await import('../../src/lib/commander/resilientWrite.js');
    const fetchImpl = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const res = await resilientWrite('/api/commander/waitlist', { method: 'POST' }, { actionType: 'waitlist_join', allowOfflineQueue: false, fetchImpl });
    expect(res).toMatchObject({ ok: false, queuedOffline: false });
  });
});

describe('the player status page carries only what it uses', () => {
  it('takes the member card QR helper from its own module', () => {
    const page = read('pages/commander/waitlist/status/[id].js');
    expect(page).toContain("from '../../../../src/lib/commander/memberCardQr'");
    expect(page).not.toContain('cashier/cashierUtils');
  });

  it('the cashier helpers re-export the same function', async () => {
    const cashier = await import('../../src/components/commander/cashier/cashierUtils.js');
    const own = await import('../../src/lib/commander/memberCardQr.js');
    expect(cashier.getMemberCardQrPayload).toBe(own.getMemberCardQrPayload);
    expect(own.getMemberCardQrPayload({ id: 'uuid-only' })).toBeNull();
    expect(own.getMemberCardQrPayload({ qr_code: ' CMD-1 ', member_number: '7' })).toBe('CMD-1');
    expect(own.getMemberCardQrPayload({ member_number: ' 77 ' })).toBe('77');
  });
});

describe('the dashboard TV wall art', () => {
  it('loads after first paint, with the same photo while it loads', () => {
    const page = read('pages/commander/dashboard.js');
    expect(page).not.toMatch(/^import DisplayWallArtwork/m);
    expect(page).toMatch(/const DisplayWallArtwork = dynamic\(\(\) => import\('\.\.\/\.\.\/src\/components\/commander\/dashboard\/DisplayWallArtwork'\)/);
    expect(page).toMatch(/loading: \(\) => <div className=\{styles\.artwork\}[^\n]*displays-approved-480\.webp/);
  });
});

describe('the page glow does not repaint on scroll', () => {
  const css = read('styles/commander-smarterdesign.css').replace(/\/\*[\s\S]*?\*\//g, '');
  it('is a fixed layer, not a fixed background', () => {
    expect(css).not.toMatch(/background-attachment:\s*fixed/);
    const layer = /body\.cmd-sd::before \{([^}]*)\}/.exec(css)?.[1] || '';
    expect(layer).toMatch(/position: fixed;/);
    expect(layer).toMatch(/z-index: -1;/);
    expect(layer).toMatch(/pointer-events: none;/);
    expect(layer).toMatch(/radial-gradient\(ellipse at 50% -10%, #12304f 0, transparent 55%\)/);
    expect(css).toMatch(/body\.cmd-sd \{ background: transparent; \}/);
  });
});

describe('touch targets on a phone', () => {
  it('page bar and toolbar keys are at least 44x44 below 768px', () => {
    const relief = read('styles/commander-staff-relief.css');
    const block = /@media screen and \(max-width: 767px\) \{\s*\.cmd-sd :is\(\.cmd-page-bar, \[data-page-bar\]\) :is\(button, a\[href\], \[role="button"\], \[role="tab"\], summary\) \{([^}]*)\}/.exec(relief)?.[1] || '';
    expect(block).toMatch(/min-height: 44px;/);
    expect(block).toMatch(/min-width: 44px;/);
  });
});

describe('the checks run on every pull request', () => {
  const ci = read('.github/workflows/ci.yml');
  const device = ci.slice(ci.indexOf('\n  device:\n'), ci.indexOf('\n  build:\n'));

  it('in the device job the required build check needs', () => {
    expect(ci).toMatch(/^ {4}needs: \[verify, postgres, browser, device\]$/m);
    expect(device).toMatch(/runs-on: ubuntu-24\.04/);
    // The installer has a time limit and a second server (2026-12-22: a slow
    // Ubuntu mirror used up the whole job twice before any test ran).
    expect(device).toContain('bash scripts/ci/install-playwright-browsers.sh chromium webkit');
    const installer = read('scripts/ci/install-playwright-browsers.sh');
    expect(installer).toMatch(/timeout --kill-after=15 "\$1" npx playwright install --with-deps/);
    expect(installer).toContain('http://archive.ubuntu.com/ubuntu');
    expect(installer.trimEnd().endsWith('exit 1')).toBe(true);
    const seconds = [...installer.matchAll(/LIMIT_SECONDS:-(\d+)/g)].map((m) => Number(m[1]));
    const jobMinutes = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(device)[1]);
    expect(seconds).toHaveLength(2);
    // Both attempts must leave the tests at least 8 minutes of the job.
    expect(seconds[0] + seconds[1]).toBeLessThanOrEqual((jobMinutes - 8) * 60);
    for (const spec of ['device-coverage', 'staff-accessibility', 'tablet-scroll']) {
      expect(device).toContain(`tests/e2e/${spec}.spec.ts`);
    }
    expect(device).toContain('--project=chromium --project=webkit');
    const shards = JSON.parse(/^ {8}shard: (\[[\d, ]+\])$/m.exec(device)[1]);
    expect(device).toContain(`--shard=\${{ matrix.shard }}/${shards.length}`);
    expect(device).not.toMatch(/continue-on-error/);
  });

  it('axe-core is a pinned devDependency and the specs are blocking', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.devDependencies['axe-core']).toMatch(/^\d+\.\d+\.\d+$/);
    const a11y = read('tests/e2e/staff-accessibility.spec.ts');
    expect(a11y).toContain("require.resolve('axe-core/axe.min.js')");
    expect(a11y).toMatch(/v\.impact !== 'serious' && v\.impact !== 'critical'/);
    for (const spec of ['device-coverage', 'staff-accessibility', 'tablet-scroll']) {
      const src = read(`tests/e2e/${spec}.spec.ts`);
      expect(src).not.toMatch(/test\.fixme|test\.only|continue-on-error/);
    }
  });
});
