/**
 * LAW (2026-12-11): Promotions, High Hands, Drawings, Jackpots, Leaderboard
 * entries and Comps read who-may-do-what from ONE table,
 * src/lib/commander/promotionRoles.js. A route or page in these areas that
 * writes its own role list (`['owner', 'manager']`, `staff.role === ...`,
 * `MANAGER_ROLES`) fails here. Before the table, the award routes compared
 * the role exactly and the drawing route lowercased, and each page kept its
 * own copy of the list.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import {
  canDo, rolesFor, reasonFor, denyUnless, promotionPermissions, PROMOTION_ACTIONS,
} from '../../src/lib/commander/promotionRoles';

const ROOT = resolve(__dirname, '../..');

function walk(dir) {
  const abs = join(ROOT, dir);
  const out = [];
  for (const name of readdirSync(abs)) {
    const p = join(abs, name);
    if (statSync(p).isDirectory()) out.push(...walk(relative(ROOT, p)));
    else if (/\.(js|jsx|ts|tsx)$/.test(name)) out.push(relative(ROOT, p));
  }
  return out;
}

const GOVERNED = [
  'pages/commander/promotions.js',
  'pages/commander/high-hands.js',
  'src/lib/commander/leaderboardRoles.js',
  ...walk('pages/api/promotions'),
  ...walk('pages/api/high-hands'),
  ...walk('pages/api/leaderboards'),
  ...walk('pages/api/comps'),
  ...walk('src/components/commander/promotions'),
];

// A literal role name inside an array or compared with a role, or a role
// list constant from somewhere else.
const ROLE_NAME = "(?:owner|manager|admin|dualrate|floor|cashier|brush|dealer)";
const FORBIDDEN = [
  { why: 'role list literal', re: new RegExp(`\\[\\s*['"]${ROLE_NAME}['"]\\s*,`) },
  { why: 'role compared with a literal', re: new RegExp(`role\\)?\\s*[!=]==?\\s*['"]${ROLE_NAME}['"]`) },
  { why: 'role list constant', re: /\b(?:MANAGER|SUPERVISOR|CASHIER|CASHIER_VIEW|HIGH_HAND_VIEW|PAYOUT|COMP|MANAGE)_ROLES\b/ },
  { why: 'role checked with includes on a list', re: /\.includes\(\s*(?:String\()?staff\w*\??\.role/ },
];

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('promotion role law', () => {
  it('covers the files it claims to', () => {
    expect(GOVERNED.length).toBeGreaterThan(15);
    expect(GOVERNED).toContain('pages/api/promotions/[id]/awards/[awardId].js');
    expect(GOVERNED).toContain('pages/api/promotions/[id]/drawing.js');
  });

  for (const file of GOVERNED) {
    it(`${file} uses promotionRoles.js instead of its own role list`, () => {
      const src = stripComments(readFileSync(join(ROOT, file), 'utf8'));
      const hits = FORBIDDEN.filter((f) => f.re.test(src)).map((f) => f.why);
      expect(hits, `${file}: ${hits.join(', ')}`).toEqual([]);
    });
  }

  it('every route that refuses a role in these areas imports the table', () => {
    const routes = GOVERNED.filter((f) => f.startsWith('pages/api/'));
    for (const file of routes) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      if (/status\(403\)/.test(src) && /\b\w+\??\.role\b/.test(src)) {
        expect(src, file).toMatch(/promotionRoles/);
      }
    }
  });
});

describe('promotionRoles table', () => {
  it('ignores case and spaces in the role', () => {
    expect(canDo('Manager', 'award.pay')).toBe(true);
    expect(canDo(' OWNER ', 'award.void')).toBe(true);
    expect(canDo({ role: 'MANAGER' }, 'highhand.pay')).toBe(true);
    expect(canDo({ role: 'Floor' }, 'highhand.verify')).toBe(true);
  });

  it('keeps the lists the routes enforce in the role matrix', () => {
    expect(rolesFor('award.pay')).toEqual(['owner', 'manager', 'admin']);
    expect(rolesFor('drawing.draw')).toEqual(['owner', 'manager', 'admin']);
    expect(rolesFor('drawing.pay')).toEqual(['owner', 'manager', 'admin']);
    expect(rolesFor('drawing.view')).toEqual(['owner', 'manager', 'admin', 'dualrate', 'floor', 'cashier']);
    expect(rolesFor('highhand.edit')).toEqual(['owner', 'manager', 'admin', 'dualrate', 'floor']);
    expect(rolesFor('highhand.view')).toEqual(['owner', 'manager', 'admin', 'dualrate', 'floor', 'brush']);
    expect(rolesFor('comp.void')).toEqual(['owner', 'manager', 'dualrate']);
    expect(rolesFor('leaderboard.entries')).toEqual(['owner', 'manager']);
    expect(rolesFor('jackpot.ledger_post')).toEqual(['owner', 'manager', 'admin']);
    expect(rolesFor('promo.dual_custody_approve')).toEqual(['owner', 'manager', 'admin', 'dualrate', 'cashier']);
  });

  it('refuses floor all money actions and leaderboard writes, allows admin on drawing and award payouts, and refuses unknown actions', () => {
    for (const a of ['award.record', 'award.approve', 'award.pay', 'award.void', 'highhand.pay', 'highhand.void', 'highhand.delete', 'highhand.close_period', 'highhand.rollover', 'jackpot.payout', 'drawing.pay', 'leaderboard.entries']) {
      expect(canDo('floor', a), a).toBe(false);
      expect(canDo('manager', a), a).toBe(true);
    }
    for (const a of ['award.record', 'award.approve', 'award.void', 'highhand.pay', 'highhand.void', 'highhand.delete', 'highhand.close_period', 'highhand.rollover', 'jackpot.payout', 'leaderboard.entries']) {
      expect(canDo('admin', a), a).toBe(false);
    }
    expect(canDo('admin', 'drawing.draw')).toBe(true);
    expect(canDo('admin', 'drawing.pay')).toBe(true);
    expect(canDo('admin', 'award.pay')).toBe(true);
    expect(canDo('owner', 'no.such.action')).toBe(false);
    expect(canDo('', 'award.pay')).toBe(false);
  });

  it('lets a server-to-server caller through only where the route always did', () => {
    expect(canDo(true, 'drawing.draw')).toBe(true);
    expect(canDo(true, 'award.pay')).toBe(false);
  });

  it('writes a 403 with the reason', () => {
    const res = { code: 0, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    expect(denyUnless(res, { role: 'floor' }, 'award.pay')).toBe(true);
    expect(res.code).toBe(403);
    expect(res.body.error).toBe(reasonFor('award.pay'));
    expect(denyUnless(res, { role: 'manager' }, 'award.pay')).toBe(false);
  });

  it('every action has Title Case reason text and a permissions map', () => {
    for (const [action, rule] of Object.entries(PROMOTION_ACTIONS)) {
      expect(rule.reason.split(' ').every((w) => /^[A-Z0-9,.-]/.test(w)), action).toBe(true);
    }
    const perms = promotionPermissions('manager');
    expect(perms['award.pay']).toBe(true);
    expect(perms['drawing.draw']).toBe(true);
  });
});
