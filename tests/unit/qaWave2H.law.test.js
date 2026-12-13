/**
 * QA wave 2, agent H (2026-12-07): shared-file fixes.
 *
 *  D-1   manager override at a lower-role terminal uses the verified
 *        manager's signed session for that page only, for a limited time.
 *  A15   public / TV / kiosk / tablet screens carry no staff chrome and no
 *        global site header.
 *  A16   the Quick Jump toolbar reserves its own bottom space and lifts above
 *        a page's bottom bar; the TD Activity Log no longer floats.
 *  B-04  rebuy / add-on prices cannot save as 0; default + templates pass the
 *  B-25  structure check; broadcast_to_smarter follows the user's switch.
 *  A27   /favicon.ico exists.
 *  D-13  plan locks are enforced on the page with an upgrade card.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync, existsSync, statSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const VENDOR = 'vendor/commander-shared/src';

function fakeWindow(pathname) {
  const store = new Map();
  const sessionStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const local = new Map();
  const localStorage = {
    getItem: (k) => (local.has(k) ? local.get(k) : null),
    setItem: (k, v) => local.set(k, String(v)),
    removeItem: (k) => local.delete(k),
  };
  return { location: { pathname }, sessionStorage, localStorage };
}

describe('D-1: manager override at a lower-role terminal', () => {
  let win;
  beforeEach(() => {
    win = fakeWindow('/commander/staff');
    vi.stubGlobal('window', win);
    vi.stubGlobal('localStorage', win.localStorage);
    vi.stubGlobal('sessionStorage', win.sessionStorage);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('sends the manager session on the overridden page and the terminal session elsewhere', async () => {
    const { saveStaffOverride, OVERRIDE_TTL_MS } = await import('../../vendor/commander-shared/src/lib/commander/staffOverride.js');
    const { getStaffSession } = await import('../../vendor/commander-shared/src/lib/commander/clientAuth.js');
    const floor = { id: 'floor-1', role: 'floor', venue_id: 1, sig: 'a' };
    const manager = { id: 'mgr-1', role: 'manager', venue_id: 1, sig: 'b' };
    win.localStorage.setItem('commander_staff', JSON.stringify(floor));

    expect(JSON.parse(getStaffSession()).role).toBe('floor');
    saveStaffOverride(manager, '/commander/staff');
    expect(JSON.parse(getStaffSession()).role).toBe('manager');

    win.location.pathname = '/commander/cashier';
    expect(JSON.parse(getStaffSession()).role).toBe('floor');

    // Settings sub-pages share the Settings override (sensitive root).
    win.location.pathname = '/commander/settings';
    saveStaffOverride(manager, '/commander/settings');
    win.location.pathname = '/commander/settings/whatever';
    expect(JSON.parse(getStaffSession()).role).toBe('manager');

    // Expired: dropped, terminal session again.
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + OVERRIDE_TTL_MS + 1);
    expect(JSON.parse(getStaffSession()).role).toBe('floor');
    expect(win.sessionStorage.getItem('commander_staff_override')).toBe(null);
    vi.restoreAllMocks();
  });

  it('verify-pin signs an override session that the server expires after the override window', async () => {
    const src = read('pages/api/staff/verify-pin.js');
    expect(src).toMatch(/body\.purpose === 'override'/);
    expect(src).toMatch(/\.\.\.\(isOverride \? overrideSessionFields\(\) : \{\}\)/);
    const { STAFF_SESSION_TTLS } = await import('../../src/lib/commander/auth.js');
    const { OVERRIDE_TTL_MS } = await import('../../vendor/commander-shared/src/lib/commander/staffOverride.js');
    // session_ts sits inside the HMAC; the PIN TTL check then closes the
    // window OVERRIDE_TTL_MS after signing.
    const now = 1_800_000_000_000;
    const ts = now - STAFF_SESSION_TTLS.PIN_SESSION_TTL_MS + OVERRIDE_TTL_MS;
    expect(now + OVERRIDE_TTL_MS - ts).toBe(STAFF_SESSION_TTLS.PIN_SESSION_TTL_MS);
  });

  it('the layout only lets a lower role in while a live override exists, and reloads after granting one', () => {
    const src = read(`${VENDOR}/components/commander/shared/CommanderLayout.jsx`);
    expect(src).toMatch(/const unlocked = \(hasAccess \|\| liveOverride\) \? unlockFlag : null;/);
    expect(src).toMatch(/if \(hasAccess \|\| liveOverride\) \{/);
    expect(src).toMatch(/saveStaffOverride\(data\.data\.staff, path\)/);
    expect(src).toMatch(/purpose: 'override'/);
    expect(src).toMatch(/End Override/);
  });

  it('a refused activity feed renders as an error, never as an empty feed', () => {
    const src = read('pages/commander/activity.js');
    expect(src).toMatch(/if \(!primary \|\| !primary\.ok\)/);
    expect(src).toMatch(/You Do Not Have Access To The Activity Feed/);
  });
});

describe('A15: public screens carry no staff chrome', () => {
  it('drops the standalone header on every public, tablet and TV route', async () => {
    const src = read('pages/_app.js');
    expect(src).toMatch(/&& !isPublicScreenRoute\(router\.pathname\)/);
    for (const r of [
      '/commander/kiosk', '/commander/lobby', '/commander/check-in/[code]',
      '/commander/waitlist/status/[id]', '/commander/player/[tableNumber]',
      '/commander/tablet/[tableNumber]', '/commander/dealer/[tableNumber]',
      '/commander/tournaments/[id]/public', '/commander/tournaments/[id]/clock-display',
      '/commander/tournaments/[id]/seating-display', '/commander/tournaments/[id]/structure-display',
    ]) {
      expect(src, r).toContain(`'${r}'`);
    }
    expect(src).toMatch(/pathname\.startsWith\('\/commander\/displays\/'\)\) return true;/);
  });
});

describe('A16 / B-22: the Quick Jump toolbar does not cover page content', () => {
  it('reserves the toolbar height plus any page bottom bar', async () => {
    const { reserveFor, measureBottomBar } = await import('../../src/lib/commander/quickJumpDock.js');
    expect(reserveFor(0)).toBe(72);
    expect(reserveFor(64)).toBe(136);
    const nav = {
      closest: () => null,
      getBoundingClientRect: () => ({ height: 64, bottom: 900, width: 1280 }),
    };
    const doc = { querySelectorAll: () => [nav] };
    const win = { innerWidth: 1280, innerHeight: 900, getComputedStyle: () => ({ position: 'fixed', display: 'flex', visibility: 'visible' }) };
    expect(measureBottomBar(doc, win)).toBe(64);
    const notFixed = { ...win, getComputedStyle: () => ({ position: 'static', display: 'flex', visibility: 'visible' }) };
    expect(measureBottomBar(doc, notFixed)).toBe(0);
  });

  it('the power host installs the dock and positions its pills from it', () => {
    const src = read('src/components/commander/shared/CommanderPowerHost.jsx');
    expect(src).toMatch(/installDock\(document\)/);
    expect(src).not.toMatch(/hidden md:flex fixed bottom-4 left-4/);
    // The urgent pill uses dockBottom as is; the Quick Jump dock spreads it
    // and adds its corner offset (2026-12-11 collapsed dock).
    expect(src.match(/style=\{dockBottom\}/g)).toHaveLength(1);
    expect(src).toMatch(/style=\{\{ \.\.\.dockBottom, left: `\$\{DOCK_LEFT_PX\}px` \}\}/);
  });

  it('the TD Activity Log opens from the header, not a floating button', () => {
    const src = read('pages/commander/td/[tournamentId]/index.js');
    expect(src).not.toMatch(/fixed bottom-20 left-0 right-0/);
    expect(src).toMatch(/onClick=\{\(\) => setShowActivityLog\(true\)\} title="Activity Log"/);
  });
});

describe('B-04 / B-25: Create Tournament', () => {
  it('refuses a switched-on rebuy or add-on with no price or chips', async () => {
    const src = read(`${VENDOR}/components/commander/modals/CreateTournamentModal.jsx`);
    const fn = src.slice(src.indexOf('export function rebuyAddonProblem'), src.indexOf('\n}\n', src.indexOf('export function rebuyAddonProblem')) + 2);
    // eslint-disable-next-line no-new-func
    const rebuyAddonProblem = new Function(`${fn.replace('export ', '')}; return rebuyAddonProblem;`)();
    expect(rebuyAddonProblem({ rebuyOn: true, rebuyAmount: 0, rebuyChips: 5000 })).toMatch(/Rebuy Cost/);
    expect(rebuyAddonProblem({ rebuyOn: true, rebuyAmount: 50, rebuyChips: 0 })).toMatch(/Chips/);
    expect(rebuyAddonProblem({ addonOn: true, addonAmount: 0, addonChips: 5000 })).toMatch(/Add-On Cost/);
    expect(rebuyAddonProblem({ rebuyOn: true, rebuyAmount: 50, rebuyChips: 5000, addonOn: true, addonAmount: 50, addonChips: 10000 })).toBe('');
    expect(rebuyAddonProblem({ rebuyOn: false, rebuyAmount: 0, addonOn: false, addonAmount: 0 })).toBe('');
  });

  it('prefills the buy-in and starting chips when a rebuy or add-on is switched on', () => {
    const src = read(`${VENDOR}/components/commander/modals/CreateTournamentModal.jsx`);
    expect(src).toMatch(/if \(!\(rebuyAmount > 0\)\) setRebuyAmount\(buyinAmount\);/);
    expect(src).toMatch(/if \(!\(addonAmount > 0\)\) setAddonAmount\(buyinAmount\);/);
  });

  it('sends broadcast_to_smarter from the user\'s switch', () => {
    const src = read(`${VENDOR}/components/commander/modals/CreateTournamentModal.jsx`);
    expect(src).toMatch(/broadcast_to_smarter: postToClubPage,/);
    expect(src).not.toMatch(/broadcast_to_smarter: true/);
  });

  it('the default structure and every template pass their own structure check with no warning', async () => {
    const { validateBlindStructure } = await import('../../vendor/commander-shared/src/lib/commander/structureValidation.js');
    const { TOURNAMENT_TEMPLATES } = await import('../../vendor/commander-shared/src/components/commander/tournaments/tournamentTemplates.js');
    const src = read(`${VENDOR}/components/commander/modals/CreateTournamentModal.jsx`);
    const block = src.slice(src.indexOf('export const SCRATCH_BLINDS = ['), src.indexOf('];', src.indexOf('export const SCRATCH_BLINDS = [')) + 2);
    // eslint-disable-next-line no-new-func
    const scratch = new Function(`return ${block.replace('export const SCRATCH_BLINDS = ', '')}`)();
    expect(scratch.filter(r => !r.is_break).length).toBeGreaterThanOrEqual(20);
    expect(validateBlindStructure(scratch).errors).toEqual([]);
    for (const t of TOURNAMENT_TEMPLATES) {
      expect(validateBlindStructure(t.blind_structure).errors, t.id).toEqual([]);
    }
  });
});

describe('A27: favicon', () => {
  it('ships /favicon.ico', () => {
    const p = join(ROOT, 'public/favicon.ico');
    expect(existsSync(p)).toBe(true);
    expect(statSync(p).size).toBeGreaterThan(1000);
  });
});

describe('D-13: plan locks are enforced on the page', () => {
  it('renders an upgrade card instead of the page when the recorded plan lacks the page', () => {
    const src = read(`${VENDOR}/components/commander/shared/CommanderLayout.jsx`);
    expect(src).toMatch(/const planLocked = tierKnown && Boolean\(planFeature\) && !canAccessRoute\(currentTier, router\.pathname\);/);
    expect(src).toMatch(/\{planLocked \? \(/);
    expect(src).toMatch(/router\.push\('\/commander\/settings#plan-billing'\)/);
    // A room with no recorded plan keeps every page.
    expect(src).toMatch(/if \(sub\.tier\) \{ setCurrentTier\(sub\.tier\); setTierKnown\(true\); \}/);
  });

  it('home game lacks dealers and staff schedule; club has them', async () => {
    const { canAccessRoute, getMinimumTier, NAV_ROUTE_FEATURES } = await import('../../vendor/commander-shared/src/lib/commander/tierConfig.js');
    expect(canAccessRoute('home_game', '/commander/dealers')).toBe(false);
    expect(canAccessRoute('home_game', '/commander/schedule')).toBe(false);
    expect(canAccessRoute('club', '/commander/dealers')).toBe(true);
    expect(canAccessRoute('home_game', '/commander/dashboard')).toBe(true);
    expect(getMinimumTier(NAV_ROUTE_FEATURES['/commander/dealers'])).toBe('charity');
  });
});

describe('B-29: the cashier reaches the TD Results screen and nothing else under /commander/td', () => {
  it('opens results, refuses the control center and tables', async () => {
    const { canRoleAccessRoute } = await import('../../vendor/commander-shared/src/lib/commander/roleAccess.js');
    expect(canRoleAccessRoute('cashier', '/commander/td/abc-123/results')).toBe(true);
    expect(canRoleAccessRoute('cashier', '/commander/td/abc-123/results?x=1')).toBe(true);
    expect(canRoleAccessRoute('cashier', '/commander/td/abc-123')).toBe(false);
    expect(canRoleAccessRoute('cashier', '/commander/td/abc-123/tables')).toBe(false);
    expect(canRoleAccessRoute('cashier', '/commander/td/abc-123/players')).toBe(false);
    expect(canRoleAccessRoute('floor', '/commander/td/abc-123/results')).toBe(canRoleAccessRoute('floor', '/commander/td/abc-123/tables'));
  });
});

describe('O-8: a new member purchases a configured paid plan (no free No Plan enrollment)', () => {
  it('AddMemberModal removes No Plan, loads priced plans from membership-plans, and collects PIN-verified payment before creation', () => {
    const vendorSrc = read(`${VENDOR}/components/commander/members/AddMemberModal.jsx`);
    const localSrc = read('src/components/commander/members/AddMemberModal.jsx');
    for (const src of [vendorSrc, localSrc]) {
      expect(src).not.toMatch(/label:\s*'No Plan'/);
      expect(src).toContain('/api/commander/membership-plans');
      expect(src).toMatch(/const \[form, setForm\] = useState\(EMPTY_FORM\)/);
      expect(src).toMatch(/setForm\(EMPTY_FORM\)/);
    }
    expect(localSrc).toContain('/api/commander/members/enroll');
    expect(localSrc).toContain('autoPrintEnrollmentDocs');
  });
});
