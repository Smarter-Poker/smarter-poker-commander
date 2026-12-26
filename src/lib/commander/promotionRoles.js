/**
 * Who may do what in Promotions, High Hands, Drawings, Jackpots, Leaderboard
 * entries and Comps (2026-12-11, lane 3; reviewed 2026-12-12, lane 1).
 *
 * Every route and every page button in those areas reads this one table.
 * `tests/unit/promotionRoles.law.test.js` fails if a route or page in these
 * areas writes a role list of its own again.
 *
 * Role Matrix Summary:
 *  - OWNER_MANAGER:       owner, manager
 *      (create/edit/delete promotions, record/approve/void awards, high hand
 *      pay/void/delete/close-period/rollover, jackpot manage/drop/payout/close,
 *      leaderboard entries/finalize/delete - floor cannot adjust points)
 *  - OWNER_MANAGER_ADMIN: owner, manager, admin
 *      (drawing rules, draw winner, pay winner / award.pay, jackpot ledger
 *      post, promotion results analytics)
 *  - SUPERVISORS:         owner, manager, admin, dualrate, floor
 *      (high hand verify/edit/prize, leaderboard edit metadata)
 *  - DUAL_CUSTODY_APPROVERS: owner, manager, admin, dualrate, cashier
 *      (second distinct staff PIN approval on payouts >= venue threshold)
 *  - DRAWING_DESK:        owner, manager, admin, dualrate, floor, cashier
 *  - HIGH_HAND_BOARD:     owner, manager, admin, dualrate, floor, brush
 *  - COMP_STAFF:          owner, manager, dualrate
 *
 * Pure; safe on the server and in the browser.
 */

export const OWNER_MANAGER = Object.freeze(['owner', 'manager']);
export const OWNER_MANAGER_ADMIN = Object.freeze(['owner', 'manager', 'admin']);
export const SUPERVISORS = Object.freeze(['owner', 'manager', 'admin', 'dualrate', 'floor']);
export const DUAL_CUSTODY_APPROVERS = Object.freeze(['owner', 'manager', 'admin', 'dualrate', 'cashier']);
export const DRAWING_DESK = Object.freeze(['owner', 'manager', 'admin', 'dualrate', 'floor', 'cashier']);
export const HIGH_HAND_BOARD = Object.freeze(['owner', 'manager', 'admin', 'dualrate', 'floor', 'brush']);
export const COMP_STAFF = Object.freeze(['owner', 'manager', 'dualrate']);

const PAY_REASON = 'An Owner Or Manager Records And Pays Awards';
const PAY_WINNER_REASON = 'An Owner, Manager, Or Admin Pays Winners';

/**
 * action -> { roles, reason, service }
 * `service: true` lets a server-to-server caller (guardStaff returns `true`)
 * through, as the drawing route always has. Everything else needs a role.
 */
export const PROMOTION_ACTIONS = Object.freeze({
  // Promotions themselves.
  'promotion.create': { roles: OWNER_MANAGER, reason: 'An Owner Or Manager Creates Promotions' },
  'promotion.edit': { roles: OWNER_MANAGER, reason: 'An Owner Or Manager Edits Promotions' },
  'promotion.delete': { roles: OWNER_MANAGER, reason: 'An Owner Or Manager Deletes Promotions' },
  'promotion.settings': { roles: OWNER_MANAGER, reason: 'An Owner Or Manager Changes Promotion Settings' },
  'promotion.automation_pause': {
    roles: OWNER_MANAGER_ADMIN,
    reason: 'An Owner, Manager, Or Admin Controls Room Automation Pause',
  },

  // Awards.
  'award.record': { roles: OWNER_MANAGER, reason: PAY_REASON },
  'award.approve': { roles: OWNER_MANAGER, reason: PAY_REASON },
  'award.pay': { roles: OWNER_MANAGER_ADMIN, reason: PAY_WINNER_REASON },
  'award.void': { roles: OWNER_MANAGER, reason: PAY_REASON },

  // Dual-custody second-staff PIN approval on promotion payouts.
  'promo.dual_custody_approve': {
    roles: DUAL_CUSTODY_APPROVERS,
    reason: 'An Authorized Second Staff Member Must Approve This Payout',
  },

  // High hands.
  'highhand.view': { roles: HIGH_HAND_BOARD, reason: 'The High-Hand Board Is Not Available For Your Role' },
  'highhand.verify': { roles: SUPERVISORS, reason: 'A Floor Supervisor Or Manager Verifies High Hands' },
  'highhand.edit': { roles: SUPERVISORS, reason: 'A Floor Supervisor Or Manager Changes High Hands' },
  'highhand.prize': { roles: SUPERVISORS, reason: 'A Floor Supervisor Or Manager Sets A High Hand Prize' },
  // The Record High Hand form starts with Verify ticked for these roles.
  'highhand.auto_verify': { roles: OWNER_MANAGER, reason: 'Owner Or Manager Only' },
  'highhand.pay': { roles: OWNER_MANAGER, reason: 'Owner Or Manager Only' },
  'highhand.void': { roles: OWNER_MANAGER, reason: 'Owner Or Manager Only' },
  'highhand.delete': { roles: OWNER_MANAGER, reason: 'Owner Or Manager Only' },
  'highhand.close_period': { roles: OWNER_MANAGER, reason: 'Owner Or Manager Only' },
  'highhand.rollover': { roles: OWNER_MANAGER, reason: 'Owner Or Manager Only' },
  'highhand.tv_publish': { roles: OWNER_MANAGER_ADMIN, reason: 'An Owner, Manager, Or Admin Publishes To Room TVs' },

  // Drawings.
  'drawing.view': { roles: DRAWING_DESK, reason: 'Drawings Are Not Available For Your Role', service: true },
  'drawing.entries': { roles: DRAWING_DESK, reason: 'Drawings Are Not Available For Your Role', service: true },
  'drawing.rules': { roles: OWNER_MANAGER_ADMIN, reason: 'An Owner Or Manager Changes Drawing Rules', service: true },
  'drawing.draw': { roles: OWNER_MANAGER_ADMIN, reason: 'An Owner, Manager, Or Admin Draws The Winner', service: true },
  // Drawing winners are paid through the award route; admin matches owner/manager authority.
  'drawing.pay': { roles: OWNER_MANAGER_ADMIN, reason: PAY_WINNER_REASON },

  // Progressive jackpots (Bad Beat pools on the Promotions page).
  'jackpot.manage': { roles: OWNER_MANAGER, reason: 'An Owner Or Manager Manages Jackpot Pools' },
  'jackpot.drop': { roles: OWNER_MANAGER, reason: 'An Owner Or Manager Adds Jackpot Drops' },
  'jackpot.payout': { roles: OWNER_MANAGER, reason: 'An Owner Or Manager Pays Out A Jackpot' },
  'jackpot.close': { roles: OWNER_MANAGER, reason: 'An Owner Or Manager Closes A Jackpot Pool' },
  // The pool ledger posts through guardManager (owner, manager, admin).
  'jackpot.ledger_post': { roles: OWNER_MANAGER_ADMIN, reason: 'Manager Role Required To Post Entries' },
  'jackpot.escrow_post': { roles: DUAL_CUSTODY_APPROVERS, reason: 'An Owner, Manager, Admin, Dualrate, Or Cashier Posts Escrow Entries' },

  // Promotions Now panel (read only; each action still has its own rule).
  'promotions.now': { roles: ['owner', 'manager', 'admin', 'dualrate', 'floor', 'cashier', 'brush'], reason: 'Promotions Now Is Not Available For Your Role' },
  // Promotion results on the Analytics tab.
  'promotions.results': { roles: OWNER_MANAGER_ADMIN, reason: 'An Owner Or Manager Reads Promotion Results' },

  // Ledger and daily report for the cage.
  'ledger.view': { roles: ['owner', 'manager', 'admin', 'dualrate', 'floor', 'cashier'], reason: 'The Promotions Ledger Is Not Available For Your Role' },
  // Jackpot solvency & reserve risk forecasting.
  'promotion.view': { roles: ['owner', 'manager', 'admin', 'dualrate', 'floor', 'cashier'], reason: 'Promotion Solvency Forecasting Is Not Available For Your Role' },
  // IRS W-2G pending-TIN & filing batch queue.
  'report.tax': {
    roles: ['owner', 'manager', 'admin', 'gm', 'cashier'],
    reason: 'Owner, Manager, Admin, GM, Or Cashier Role Required For W-2G Filing Queue',
  },
  'report.tax.write': {
    roles: ['owner', 'manager', 'admin', 'gm'],
    reason: 'An Owner, Manager, Admin, Or GM Updates W-2G Filing Status',
  },

  // Leaderboards (floor cannot manually adjust entries without manager role).
  'leaderboard.edit': { roles: SUPERVISORS, reason: 'A Floor Supervisor Or Manager Edits Boards' },
  'leaderboard.entries': { roles: OWNER_MANAGER, reason: 'An Owner Or Manager Adds, Adjusts And Removes Entries, Finalizes And Deletes Boards' },
  'leaderboard.finalize': { roles: OWNER_MANAGER, reason: 'An Owner Or Manager Adds, Adjusts And Removes Entries, Finalizes And Deletes Boards' },
  'leaderboard.delete': { roles: OWNER_MANAGER, reason: 'An Owner Or Manager Adds, Adjusts And Removes Entries, Finalizes And Deletes Boards' },

  // Comps.
  'comp.view': { roles: ['owner', 'manager', 'admin', 'gm', 'dualrate', 'floor', 'cashier'], reason: 'Comp Records Are Not Available For Your Role' },
  'comp.issue': { roles: COMP_STAFF, reason: 'Comp Issuance Requires Owner, Manager, Or Dual Rate Role' },
  'comp.void': { roles: COMP_STAFF, reason: 'Void Or Revoke Requires Owner, Manager, Or Dual Rate Role' },
  'comp.rates': { roles: COMP_STAFF, reason: 'Owner, Manager, Or Dual Rate Role Required' },
  'comp.expiry': { roles: OWNER_MANAGER, reason: 'An Owner Or Manager Manages Comp Expiry' },
});

/** Canonical read-only view of the role matrix for docs, diagnostics, and tests. */
export const PROMOTION_ROLE_MATRIX = Object.freeze(
  Object.fromEntries(
    Object.entries(PROMOTION_ACTIONS).map(([action, rule]) => [action, Object.freeze([...rule.roles])])
  )
);

/** Lower case, trimmed role from a role string or a staff object. */
export function roleOf(staffOrRole) {
  if (staffOrRole && typeof staffOrRole === 'object') return String(staffOrRole.role || '').trim().toLowerCase();
  return String(staffOrRole || '').trim().toLowerCase();
}

/** The roles that may take `action` (an empty list for an unknown action). */
export function rolesFor(action) {
  return PROMOTION_ACTIONS[action]?.roles || [];
}

/** The sentence shown on a disabled button or in a 403. */
export function reasonFor(action) {
  return PROMOTION_ACTIONS[action]?.reason || 'This Action Is Not Available For Your Role';
}

/**
 * True when this role (string) or staff session (object, or `true` for a
 * server-to-server caller) may take `action`. Unknown actions are refused.
 */
export function canDo(staffOrRole, action) {
  const rule = PROMOTION_ACTIONS[action];
  if (!rule) return false;
  if (staffOrRole === true) return Boolean(rule.service);
  const role = roleOf(staffOrRole);
  return Boolean(role) && rule.roles.includes(role);
}

/** Writes a 403 with the action's reason and returns true when the caller must stop. */
export function denyUnless(res, staff, action, extra = {}) {
  if (canDo(staff, action)) return false;
  res.status(403).json({ success: false, code: 'FORBIDDEN', error: reasonFor(action), ...extra });
  return true;
}

/** Every permission the page needs, in one object, from the signed-in role. */
export function promotionPermissions(staffOrRole) {
  const out = {};
  for (const action of Object.keys(PROMOTION_ACTIONS)) out[action] = canDo(staffOrRole, action);
  return out;
}

const promotionRoles = {
  PROMOTION_ACTIONS, roleOf, rolesFor, reasonFor, canDo, denyUnless, promotionPermissions,
};
export default promotionRoles;
