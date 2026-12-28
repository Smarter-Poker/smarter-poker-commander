// @ts-check
/**
 * Audit category contract.
 *
 * commander_audit_logs.action_category has a database CHECK constraint. Any
 * value outside AUDIT_DB_CATEGORIES makes the insert fail, and because audit
 * writes are deliberately non-blocking, that failure is silent: the action
 * succeeds and its audit row never exists. Waves L through V added nine writers
 * with categories the database rejects (cashier, compliance, security, ...).
 *
 * Every direct insert into commander_audit_logs passes its category through
 * normalizeAuditCategory() and keeps the original, more specific label in
 * metadata.category_detail. The law test
 * tests/unit/audit-category-db-contract.law.test.js keeps it that way.
 */

// Mirrors the live CHECK constraint on commander_audit_logs.action_category.
export const AUDIT_DB_CATEGORIES = Object.freeze([
  'auth',
  'waitlist',
  'game',
  'table',
  'tournament',
  'player',
  'promotion',
  'comp',
  'settings',
  'staff',
  'export',
  'admin',
]);

// Mirrors the live CHECK constraint on commander_audit_logs.status.
export const AUDIT_DB_STATUSES = Object.freeze(['success', 'failure', 'warning']);

/** @type {Readonly<Record<string, string>>} */
const DETAIL_TO_DB = Object.freeze({
  cashier: 'admin',
  cage: 'admin',
  compliance: 'admin',
  security: 'admin',
  marketing: 'promotion',
  dealers: 'staff',
  dealer: 'staff',
  floor: 'table',
  member: 'player',
  members: 'player',
});

/**
 * Maps any category label to one the database accepts.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeAuditCategory(raw) {
  const key = String(raw || '').trim().toLowerCase();
  if (AUDIT_DB_CATEGORIES.includes(/** @type {any} */ (key))) return key;
  return DETAIL_TO_DB[key] || 'admin';
}
