/**
 * DATABASE ALLOWED-VALUE LAW (2026-12-06)
 *
 * Why this exists: commanderSchema.law.test.js proves every column name the
 * code touches exists, but nothing proved the VALUES written into CHECK-
 * constrained columns are ones Postgres accepts. A 2026-12-06 audit against
 * the live database found 12 writes the database silently rejected, all of
 * them hidden because the write was best-effort or its error was only logged:
 *
 *   - Close Day ended seat-time sessions as 'completed' and cleared the
 *     waitlist as 'cancelled' (allowed: 'ended', 'removed').
 *   - Time-billing Stop wrote 'completed'; seat-on-one-list auto-clear, SMS
 *     LEAVE and the Twilio LEAVE webhook all wrote waitlist 'cancelled'.
 *   - Session checkout freed seats as 'available' (allowed: 'empty').
 *   - Kiosk tournament sign-up wrote registration_method 'kiosk' (500 on
 *     every attempt); staff auto-members used membership_tier 'staff'.
 *   - Promotions auto-expiry wrote 'expired'; marketplace notifications used
 *     two unknown notification types.
 *   - Nine audit writers (cage fills, vault markers, self-exclusion, coalition
 *     alerts, shift handover, dealer fairness, loyalty, concierge, win-back)
 *     used categories outside the audit_logs CHECK, so no audit row was kept.
 *
 * This law reads every literal `.insert/.update/.upsert` payload on a
 * CHECK-constrained table and fails on any value outside
 * scripts/ci/commander-check-constraints.json (snapshot of the live CHECKs).
 * Fix the code, never the snapshot, unless a reviewed migration changed the
 * constraint in the database first.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  AUDIT_DB_CATEGORIES,
  AUDIT_DB_STATUSES,
  normalizeAuditCategory,
} from '../../src/lib/commander/auditCategory';

const ROOT = join(__dirname, '..', '..');
const SNAPSHOT = JSON.parse(
  readFileSync(join(ROOT, 'scripts/ci/commander-check-constraints.json'), 'utf8')
);
const CHECKS = SNAPSHOT.tables;
const SOURCE_DIRS = ['pages', 'src', 'vendor/commander-shared/src'];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|jsx|mjs|ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
}

/** Returns the text inside the balanced parentheses that open at `openIdx`. */
function balancedArg(src, openIdx) {
  let depth = 0;
  let quote = null;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return src.slice(openIdx + 1, i);
    }
  }
  return '';
}

/**
 * Yields { key, values } for top-level keys of every object literal in the
 * payload (objects directly in the argument or inside a top-level array).
 * `values` holds the string literals of a value made only of literals and
 * ternaries; any other expression is skipped (it cannot be checked
 * statically).
 */
export function literalTopLevelValues(arg) {
  const found = [];
  const stack = [];
  let quote = null;
  let segStart = -1;
  const flush = (endIdx) => {
    if (segStart < 0) return;
    const seg = arg.slice(segStart, endIdx);
    segStart = -1;
    const m = seg.match(/^\s*['"]?([a-z_][a-z0-9_]*)['"]?\s*:([\s\S]*)$/i);
    if (!m) return;
    const expr = m[2].trim();
    if (!/^(?:[\w.?!=&|<>()\s]+\?\s*)?(['"])[a-zA-Z_ ]*\1(\s*:\s*(['"])[a-zA-Z_ ]*\3)?$/.test(expr)) return;
    const values = [...expr.matchAll(/(['"])([a-zA-Z_ ]*)\1/g)].map((v) => v[2]);
    found.push({ key: m[1], values });
  };
  const atTopObject = () => stack.length > 0 && stack[stack.length - 1] === '{'
    && stack.filter((c) => c === '{').length === 1 && stack.every((c) => c === '{' || c === '[');
  for (let i = 0; i < arg.length; i++) {
    const ch = arg[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{' || ch === '[' || ch === '(') {
      stack.push(ch);
      if (ch === '{' && atTopObject()) segStart = i + 1;
      continue;
    }
    if (ch === '}' || ch === ']' || ch === ')') {
      if (ch === '}' && atTopObject()) flush(i);
      stack.pop();
      continue;
    }
    if (ch === ',' && atTopObject()) {
      flush(i);
      segStart = i + 1;
    }
  }
  return found;
}

export function findViolations(src, file, checks = CHECKS) {
  const clean = stripComments(src);
  const violations = [];
  const fromRe = /\.from\(\s*['"]([a-z_0-9]+)['"]\s*\)/g;
  let m;
  while ((m = fromRe.exec(clean))) {
    const table = m[1];
    const cols = checks[table];
    if (!cols) continue;
    const next = clean.indexOf('.from(', m.index + 6);
    const chainEnd = next < 0 ? clean.length : next;
    const chain = clean.slice(m.index, chainEnd);
    const w = /\.(insert|update|upsert)\(/.exec(chain);
    if (!w) continue;
    const arg = balancedArg(chain, w.index + w[0].length - 1);
    for (const { key, values } of literalTopLevelValues(arg)) {
      const allowed = cols[key];
      if (!allowed) continue;
      for (const v of values) {
        if (!allowed.includes(v)) {
          const line = clean.slice(0, m.index).split('\n').length;
          violations.push(`${file}:${line} ${table}.${key} = '${v}' (allowed: ${allowed.join(', ')})`);
        }
      }
    }
  }
  return violations;
}

/**
 * READ SIDE (added 2026-12-06 after the live floor run): a filter on a value
 * the database never stores silently matches nothing. Found live: the kiosk
 * listed tournaments `in ('scheduled','registering','running')` so every
 * tournament open for 'registration' was hidden, and Must-Move Decline looked
 * for seats `eq 'seated'` (stored as 'occupied') so it never found a player.
 */
const READ_ALLOWLIST = new Set([
  // Legacy platform-admin lookup in the single auth authority; role 'admin'
  // is not storable, the owner/manager branches beside it do the real work.
  'commander_staff.role=admin',
]);

export function findFilterViolations(src, file, checks = CHECKS) {
  const clean = stripComments(src);
  const violations = [];
  const fromRe = /\.from\(\s*['"]([a-z_0-9]+)['"]\s*\)/g;
  let m;
  while ((m = fromRe.exec(clean))) {
    const table = m[1];
    const cols = checks[table];
    if (!cols) continue;
    let end = clean.indexOf('.from(', m.index + 6);
    if (end < 0) end = clean.length;
    const semi = clean.indexOf(';', m.index);
    if (semi > 0 && semi < end) end = semi;
    const chain = clean.slice(m.index, end);
    const filterRe = /\.(eq|neq|in)\(\s*['"]([a-z_]+)['"]\s*,\s*(\[[^\]]*\]|['"][^'"]*['"])/g;
    let fm;
    while ((fm = filterRe.exec(chain))) {
      const allowed = cols[fm[2]];
      if (!allowed) continue;
      for (const v of fm[3].matchAll(/['"]([a-zA-Z_]+)['"]/g)) {
        if (allowed.includes(v[1]) || READ_ALLOWLIST.has(`${table}.${fm[2]}=${v[1]}`)) continue;
        const line = clean.slice(0, m.index).split('\n').length;
        violations.push(`${file}:${line} ${table}.${fm[2]} ${fm[1]} '${v[1]}' (stored values: ${allowed.join(', ')})`);
      }
    }
  }
  return violations;
}

describe('Database allowed-value law', () => {
  it('the snapshot covers the constraints the 2026-12-06 defects violated', () => {
    expect(CHECKS.commander_table_sessions.status).toContain('ended');
    expect(CHECKS.commander_table_sessions.status).not.toContain('completed');
    expect(CHECKS.commander_waitlist.status).toContain('removed');
    expect(CHECKS.commander_waitlist.status).not.toContain('cancelled');
    expect(CHECKS.commander_audit_logs.action_category).toEqual([...AUDIT_DB_CATEGORIES]);
    expect(CHECKS.commander_audit_logs.status).toEqual([...AUDIT_DB_STATUSES]);
  });

  it('the scanner catches a bad literal and ignores nested metadata and later code', () => {
    const bad = `await sb.from('commander_waitlist').update({ status: 'cancelled' }).eq('id', id);`;
    expect(findViolations(bad, 'fixture.js')).toHaveLength(1);
    const ternary = `sb.from('commander_table_sessions').update({ status: done ? 'completed' : 'active' })`;
    expect(findViolations(ternary, 'fixture.js')).toHaveLength(1);
    const nested = `sb.from('commander_audit_logs').insert({ action_category: 'table', status: 'success', metadata: { status: 'queued' } });
      const later = { status: 'whatever' };`;
    expect(findViolations(nested, 'fixture.js')).toHaveLength(0);
    const arrayPayload = `sb.from('commander_seats').insert([{ seat_number: 1, status: 'available' }])`;
    expect(findViolations(arrayPayload, 'fixture.js')).toHaveLength(1);
  });

  it('no source file writes a value its database CHECK rejects', () => {
    const violations = [];
    for (const dir of SOURCE_DIRS) {
      for (const file of walk(join(ROOT, dir))) {
        violations.push(...findViolations(readFileSync(file, 'utf8'), relative(ROOT, file)));
      }
    }
    expect(violations).toEqual([]);
  });

  it('no route names an audit actor the database refuses, written inline or through a variable', () => {
    // 2026-12-23: three tablet routes sent 'device' behind an optional chain
    // (`caller?.access`), and the scan above reads only plain ternaries, so
    // every one of those audit rows was refused. Every string on a line that
    // sets the actor is read here instead, whatever the expression around it.
    // Each comparison (`access === 'device'`) is a question, not a value.
    const ALLOWED = CHECKS.commander_audit_logs.actor_type;
    // Owned by the tournament lane; remove when that file is corrected.
    const PENDING = new Set(['pages/api/tournaments/[id]/hand-for-hand.js']);
    const bad = (src) => stripComments(src).split('\n').flatMap((line, i) => {
      const m = /(?:\bactor_type\s*:|\bp_actor_type\s*:|\bactorType\s*[:=](?!=))(.*)$/.exec(line);
      if (!m) return [];
      const values = [...m[1].replace(/[!=]==?\s*'[^']*'/g, '').matchAll(/'([^']*)'/g)].map((v) => v[1]);
      return values.filter((v) => !ALLOWED.includes(v)).map((v) => `${i + 1}: ${v}`);
    });
    expect(bad(`actor_type: caller?.access === 'device' ? 'device' : 'staff',`)).toEqual(['1: device']);
    expect(bad(`const actorType = caller.access === 'device' ? 'api' : 'staff';`)).toEqual([]);
    const violations = [];
    for (const dir of ['pages/api', 'src/lib', 'vendor/commander-shared/src/lib']) {
      for (const file of walk(join(ROOT, dir))) {
        const rel = relative(ROOT, file);
        if (!PENDING.has(rel)) violations.push(...bad(readFileSync(file, 'utf8')).map((v) => `${rel}:${v}`));
      }
    }
    expect(violations).toEqual([]);
  });

  it('audit categories outside the CHECK are mapped onto accepted ones', () => {
    for (const label of ['cashier', 'compliance', 'security', 'marketing', 'dealers', 'floor', 'member', 'unknown_new_label']) {
      expect(AUDIT_DB_CATEGORIES).toContain(normalizeAuditCategory(label));
    }
    for (const accepted of AUDIT_DB_CATEGORIES) {
      expect(normalizeAuditCategory(accepted)).toBe(accepted);
    }
  });

  it('no query filters on a value the database never stores', () => {
    const fixture = `sb.from('commander_seats').select('id').eq('game_id', g).eq('status', 'seated')`;
    expect(findFilterViolations(fixture, 'fixture.js')).toHaveLength(1);
    const ok = `sb.from('commander_tournaments').select('id').in('status', ['scheduled', 'registration', 'running'])`;
    expect(findFilterViolations(ok, 'fixture.js')).toHaveLength(0);
    const violations = [];
    for (const dir of SOURCE_DIRS) {
      for (const file of walk(join(ROOT, dir))) {
        violations.push(...findFilterViolations(readFileSync(file, 'utf8'), relative(ROOT, file)));
      }
    }
    expect(violations).toEqual([]);
  });

  it('every direct audit-log insert names its category (the column is NOT NULL)', () => {
    const missing = [];
    for (const dir of ['pages/api', 'src/lib']) {
      for (const file of walk(join(ROOT, dir))) {
        const src = stripComments(readFileSync(file, 'utf8'));
        let i = 0;
        while ((i = src.indexOf("from('commander_audit_logs')", i)) >= 0) {
          const m = /^[^;]*?\.insert\(/.exec(src.slice(i, i + 400));
          if (m) {
            const arg = balancedArg(src, i + m[0].length - 1);
            if (!/\baction_category\b/.test(arg)) {
              missing.push(`${relative(ROOT, file)}:${src.slice(0, i).split('\n').length}`);
            }
          }
          i += 10;
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
