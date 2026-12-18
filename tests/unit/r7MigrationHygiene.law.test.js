/**
 * ROUND 7 MIGRATION HYGIENE & DEADLOCK REGRESSION LAW (2026-12-13)
 *
 * Enforces mandatory PostgreSQL migration invariants on every forward migration
 * with timestamp >= 20261213170000:
 *   1. Line-1 `-- @live-proof:` boolean SQL predicate (matching CI runner extraction).
 *   2. Explicit `SET LOCAL lock_timeout` so DDL never queues indefinitely in production.
 *   3. Explicit `REVOKE ALL` (and `GRANT EXECUTE ... TO service_role` for non-triggers)
 *      for every `SECURITY DEFINER` function defined in the migration.
 *   4. Cross-repo World Hub tables (`social_pages`, `profiles`) referenced in SQL
 *      must be guarded with `to_regclass(...)` for clean-room CI safety.
 *
 * Also pins the Round 7 structural invariants in
 * `20261213170000_commander_r7_deadlock_constraints_and_invites_delete.sql`
 * (global acyclic lock order, tournament table-change guard, invite DELETE grant,
 * hot index, and NOT VALID + VALIDATE CHECK constraints).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations');
const CUTOFF_TIMESTAMP = 20261213170000n;
const WORLD_HUB_TABLES = ['social_pages', 'profiles'];

function stripSqlComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--[^\n]*/g, '');
}

function extractTimestamp(filename) {
  const match = filename.match(/^(\d{14})_/);
  return match ? BigInt(match[1]) : null;
}

/**
 * Extracts every CREATE [OR REPLACE] FUNCTION definition in comment-stripped SQL,
 * handling nested parentheses in parameter defaults and RETURNS TABLE (...) clauses
 * as well as both pre-body and post-body SECURITY DEFINER placement.
 */
function extractFunctionDefinitions(cleanSql) {
  const defs = [];
  const startRe = /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:(?:public|"public")\.)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?\s*\(/gi;
  let match;
  while ((match = startRe.exec(cleanSql)) !== null) {
    const name = match[1].toLowerCase();
    let idx = startRe.lastIndex;
    let depth = 1;
    while (idx < cleanSql.length && depth > 0) {
      if (cleanSql[idx] === '(') depth += 1;
      else if (cleanSql[idx] === ')') depth -= 1;
      idx += 1;
    }
    if (depth !== 0) continue;

    const rest = cleanSql.slice(idx);
    const bodyStart = rest.match(/^([\s\S]*?)\bAS\s+(\$[a-zA-Z0-9_]*\$)/i);
    if (!bodyStart) continue;

    const preBody = bodyStart[1];
    const tag = bodyStart[2];
    const afterOpenTagIdx = idx + bodyStart[0].length;
    const closeTagIdx = cleanSql.indexOf(tag, afterOpenTagIdx);
    if (closeTagIdx === -1) continue;

    const afterCloseTag = cleanSql.slice(closeTagIdx + tag.length);
    const semiIdx = afterCloseTag.indexOf(';');
    const postBody = semiIdx === -1 ? afterCloseTag : afterCloseTag.slice(0, semiIdx);
    const headerAttrs = `${preBody}\n${postBody}`;
    const returnsMatch = preBody.match(/\bRETURNS\s+([a-zA-Z_][a-zA-Z0-9_]*)/i);

    defs.push({
      name,
      returnsType: returnsMatch ? returnsMatch[1].toLowerCase() : '',
      isSecurityDefiner: /\bSECURITY\s+DEFINER\b/i.test(headerAttrs),
      body: cleanSql.slice(afterOpenTagIdx, closeTagIdx),
    });

    startRe.lastIndex = closeTagIdx + tag.length + (semiIdx === -1 ? 0 : semiIdx + 1);
  }
  return defs;
}

/**
 * Evaluates all Round 7 migration hygiene rules against a single migration file.
 * Returns an array of violation strings (empty when compliant).
 */
function auditMigrationHygiene(filename, rawSql) {
  const violations = [];
  const lines = rawSql.split(/\r?\n/);
  const firstLine = lines[0] || '';

  // 1. Line-1 `-- @live-proof:` predicate
  if (!/^--\s*@live-proof:\s*\S+/.test(firstLine)) {
    violations.push(`${filename}: missing line-1 "-- @live-proof: <predicate>" header`);
  }

  const cleanSql = stripSqlComments(rawSql);

  // 2. Explicit `SET LOCAL lock_timeout`
  if (!/\bSET\s+LOCAL\s+lock_timeout\s*=\s*'[^']+'/i.test(cleanSql)) {
    violations.push(`${filename}: missing "SET LOCAL lock_timeout = '...'" guard`);
  }

  // 3. Every SECURITY DEFINER function must have explicit REVOKE ALL and GRANT EXECUTE
  for (const fn of extractFunctionDefinitions(cleanSql)) {
    if (!fn.isSecurityDefiner) continue;

    const isTrigger = fn.returnsType === 'trigger';
    const revokeRe = new RegExp(
      `\\bREVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+[\\s\\S]*?\\b(?:public\\.)?"?${fn.name}"?\\s*\\([^;]*\\bFROM\\s+[^;]*\\bPUBLIC\\b`,
      'i'
    );
    if (!revokeRe.test(cleanSql)) {
      violations.push(`${filename}: SECURITY DEFINER function "${fn.name}" missing explicit REVOKE ALL ... FROM PUBLIC`);
    }

    if (!isTrigger) {
      const grantRe = new RegExp(
        `\\bGRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+[\\s\\S]*?\\b(?:public\\.)?"?${fn.name}"?\\s*\\([^;]*\\bTO\\s+[^;]*\\bservice_role\\b`,
        'i'
      );
      // A helper only other functions call says so outright: revoked from service_role too.
      const internalRe = new RegExp(
        `\\bREVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+(?:public\\.)?"?${fn.name}"?\\s*\\([^;]*\\bFROM\\s+PUBLIC\\b[^;]*\\bservice_role\\b`,
        'i'
      );
      if (!grantRe.test(cleanSql) && !internalRe.test(cleanSql)) {
        violations.push(`${filename}: SECURITY DEFINER function "${fn.name}" missing explicit GRANT EXECUTE ... TO service_role`);
      }
    }
  }

  // 4. Cross-repo World Hub tables (`social_pages`, `profiles`) require `to_regclass(...)` guard
  for (const tbl of WORLD_HUB_TABLES) {
    const refRe = new RegExp(
      `\\b(?:FROM|JOIN|INTO|UPDATE|TABLE|REFERENCES|ON)\\s+(?:ONLY\\s+)?(?:(?:public|"public")\\.)?"?${tbl}"?\\b`,
      'i'
    );
    if (refRe.test(cleanSql)) {
      const guardRe = new RegExp(`\\bto_regclass\\s*\\(\\s*'[^']*\\b${tbl}'\\s*\\)`, 'i');
      if (!guardRe.test(cleanSql)) {
        violations.push(`${filename}: references cross-repo World Hub table "${tbl}" without a to_regclass('...${tbl}') guard`);
      }
    }
  }

  return violations;
}

describe('Round 7 migration hygiene law (>= 20261213170000)', () => {
  it('catches every prohibited migration anti-pattern in synthetic fixtures', () => {
    const missingProof = `BEGIN;\nSET LOCAL lock_timeout = '2s';\nCOMMIT;`;
    expect(auditMigrationHygiene('20261213170001_bad.sql', missingProof)).toContainEqual(
      expect.stringMatching(/@live-proof/)
    );

    const missingLockTimeout = `-- @live-proof: true\nBEGIN;\nSELECT 1;\nCOMMIT;`;
    expect(auditMigrationHygiene('20261213170002_bad.sql', missingLockTimeout)).toContainEqual(
      expect.stringMatching(/SET LOCAL lock_timeout/)
    );

    const unrevokedDefiner = `-- @live-proof: true
BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE OR REPLACE FUNCTION public.bad_rpc(p_id integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN NULL; END $$;
COMMIT;`;
    const definerViolations = auditMigrationHygiene('20261213170003_bad.sql', unrevokedDefiner);
    expect(definerViolations).toContainEqual(expect.stringMatching(/REVOKE ALL/));
    expect(definerViolations).toContainEqual(expect.stringMatching(/GRANT EXECUTE/));

    const postBodyDefiner = `-- @live-proof: true
BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE OR REPLACE FUNCTION public.bad_table_rpc(p_id integer DEFAULT (1 + 1))
RETURNS TABLE (id uuid)
AS $$ BEGIN RETURN; END $$
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public;
COMMIT;`;
    const postBodyViolations = auditMigrationHygiene('20261213170003b_bad.sql', postBodyDefiner);
    expect(postBodyViolations).toContainEqual(expect.stringMatching(/bad_table_rpc.*REVOKE ALL/));
    expect(postBodyViolations).toContainEqual(expect.stringMatching(/bad_table_rpc.*GRANT EXECUTE/));

    const unguardedWorldHub = `-- @live-proof: true
BEGIN;
SET LOCAL lock_timeout = '2s';
UPDATE public.social_pages SET is_public = true;
SELECT id FROM public.profiles LIMIT 1;
COMMIT;`;
    const hubViolations = auditMigrationHygiene('20261213170004_bad.sql', unguardedWorldHub);
    expect(hubViolations).toContainEqual(expect.stringMatching(/social_pages/));
    expect(hubViolations).toContainEqual(expect.stringMatching(/profiles/));

    const guardedWorldHub = `-- @live-proof: true
BEGIN;
SET LOCAL lock_timeout = '2s';
DO $$ BEGIN
  IF to_regclass('public.social_pages') IS NOT NULL AND to_regclass('public.profiles') IS NOT NULL THEN
    PERFORM id FROM public.social_pages LIMIT 1;
    PERFORM id FROM public.profiles LIMIT 1;
  END IF;
END $$;
COMMIT;`;
    expect(auditMigrationHygiene('20261213170005_good.sql', guardedWorldHub)).toEqual([]);
  });

  it('enforces @live-proof, lock_timeout, SECURITY DEFINER grants, and World Hub to_regclass guards on all migrations >= 20261213170000', () => {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .filter((f) => {
        const ts = extractTimestamp(f);
        return ts !== null && ts >= CUTOFF_TIMESTAMP;
      })
      .sort();

    expect(files.length).toBeGreaterThanOrEqual(1);
    expect(files).toContain('20261213170000_commander_r7_deadlock_constraints_and_invites_delete.sql');

    const allViolations = [];
    for (const file of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      allViolations.push(...auditMigrationHygiene(file, sql));
    }

    expect(allViolations, allViolations.join('\n')).toEqual([]);
  });

  it('pins R7 deadlock lock order, SECURITY INVOKER preservation, tournament table-change guards, invite DELETE privilege, index, and validated constraints', () => {
    const r7Sql = readFileSync(
      join(MIGRATIONS_DIR, '20261213170000_commander_r7_deadlock_constraints_and_invites_delete.sql'),
      'utf8'
    );
    const clean = stripSqlComments(r7Sql);
    const defs = extractFunctionDefinitions(clean);
    const defByName = new Map(defs.map((d) => [d.name, d]));

    // All three updated floor/waitlist RPCs MUST stay SECURITY INVOKER (matching their
    // original definitions so they never escalate to postgres superuser unnecessarily)
    // and carry explicit REVOKE ALL / GRANT EXECUTE TO service_role.
    for (const fnName of [
      'commander_close_waitlist_interest',
      'commander_tablet_end_cash_game',
      'commander_floor_table_change_seat',
    ]) {
      const fn = defByName.get(fnName);
      expect(fn, `missing ${fnName} in R7 migration`).toBeTruthy();
      expect(fn.isSecurityDefiner, `${fnName} must remain SECURITY INVOKER (NOT SECURITY DEFINER)`).toBe(false);
      expect(clean).toMatch(
        new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${fnName}[\\s\\S]*?SECURITY\\s+INVOKER\\s+SET\\s+search_path\\s*=\\s*pg_catalog,\\s*public`, 'i')
      );
      expect(clean).toMatch(
        new RegExp(`REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+public\\.${fnName}\\([^;]+\\)\\s+FROM\\s+PUBLIC,\\s*anon,\\s*authenticated`, 'i')
      );
      expect(clean).toMatch(
        new RegExp(`GRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+public\\.${fnName}\\([^;]+\\)\\s+TO\\s+service_role`, 'i')
      );
    }

    // Extract bodies of commander_close_waitlist_interest and commander_tablet_end_cash_game
    // and assert commander_venue_settings FOR UPDATE appears strictly before commander_tables FOR UPDATE.
    for (const fnName of ['commander_close_waitlist_interest', 'commander_tablet_end_cash_game']) {
      const body = defByName.get(fnName).body;
      const beginBody = body.slice(body.toUpperCase().indexOf('BEGIN'));
      const settingsIdx = beginBody.indexOf('commander_venue_settings');
      const tablesIdx = beginBody.indexOf('commander_tables');
      expect(settingsIdx, `${fnName} must lock commander_venue_settings`).toBeGreaterThan(0);
      expect(tablesIdx, `${fnName} must lock commander_tables`).toBeGreaterThan(0);
      expect(
        settingsIdx,
        `${fnName} must lock commander_venue_settings BEFORE commander_tables to prevent 40P01 AB/BA deadlock`
      ).toBeLessThan(tablesIdx);
    }

    // Tournament table-change guard covers both dst_tbl and src_tbl across all 3 columns.
    const tcBody = defByName.get('commander_floor_table_change_seat').body;
    for (const token of [
      "dst_tbl.mode = 'tournament'",
      'dst_tbl.tournament_id IS NOT NULL',
      "dst_tbl.table_purpose = 'tournament'",
      "src_tbl.mode = 'tournament'",
      'src_tbl.tournament_id IS NOT NULL',
      "src_tbl.table_purpose = 'tournament'",
    ]) {
      expect(tcBody, `commander_floor_table_change_seat missing tournament guard: ${token}`).toContain(token);
    }

    // DELETE privilege on commander_member_invites for service_role; PUBLIC/anon/authenticated revoked.
    expect(clean).toMatch(/REVOKE\s+ALL\s+ON\s+public\.commander_member_invites\s+FROM\s+PUBLIC,\s*anon,\s*authenticated/i);
    expect(clean).toMatch(/GRANT\s+SELECT,\s*INSERT,\s*UPDATE,\s*DELETE\s+ON\s+public\.commander_member_invites\s+TO\s+service_role/i);

    // Hot index + NOT VALID / VALIDATE constraints (and NEVER expires_at > created_at, which
    // would break JS millisecond-precision immediate revocation in enroll.js / resend-invite.js).
    expect(clean).toMatch(/CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_commander_member_invites_venue_created\s+ON\s+public\.commander_member_invites\s*\(\s*venue_id,\s*created_at\s+DESC\s*\)/i);
    expect(clean).not.toContain('commander_member_invites_expires_after_created');
    for (const constraintName of [
      'commander_member_invites_email_nonempty',
      'commander_member_invites_token_hash_len',
      'commander_waitlist_closed_games_game_key_len',
    ]) {
      expect(clean).toMatch(new RegExp(`ADD\\s+CONSTRAINT\\s+${constraintName}[\\s\\S]*?NOT\\s+VALID`, 'i'));
      expect(clean).toMatch(new RegExp(`VALIDATE\\s+CONSTRAINT\\s+${constraintName}`, 'i'));
    }
  });
});
