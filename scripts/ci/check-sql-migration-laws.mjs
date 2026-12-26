#!/usr/bin/env node
/**
 * SHARED-DATABASE MIGRATION LAW GATE (World Hub & Club Commander, 2026-12-19)
 * ═══════════════════════════════════════════════════════════════════════════
 * World Hub, Club Commander, and Club Arena all install migrations into ONE
 * shared production PostgreSQL database. Before this gate:
 *   1. Five Commander and four World Hub functions reintroduced `ERRCODE = '40001'`
 *      (`serialization_failure`), causing PostgREST 14 to retry stale writes
 *      forever on pooled connections (~3,500 failed tx/sec on 2026-12-18).
 *   2. Unbounded migrations without `SET LOCAL lock_timeout` and
 *      `SET LOCAL statement_timeout <= '12s'` risked blocking the install queue.
 *   3. `SECURITY DEFINER` routines without `SET search_path` and `REVOKE ... FROM PUBLIC`
 *      exposed owner-privilege execution surfaces.
 *   4. Dropping RLS or union-oversight policies/triggers on union-governed tables
 *      without updating/preserving the covering contract tripped `fn_union_law_selftest`.
 *
 *   5. A banned dash character inside an installed function, even in a comment, keeps
 *      the nightly job check red (`fn_ca_banned_copy_characters`, 2026-12-18 to 12-22).
 *   6. A policy that calls one of our functions fails every read by a role that may not run it,
 *      whatever the rest of the policy says (44 tables on 2026-08-26, commander_freerolls on 2026-12-26).
 *
 * Enforces all of these on:
 *   - every migration added or modified in `BASE...HEAD`, AND
 *   - every migration in `supabase/migrations/` with 14-digit version > `CUTOFF_VERSION`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_CUTOFF_VERSION = '20261219040000';

// Installed by 20261224033943 before law 6 existed. It was a trigger function, which no body can
// call, and its only trigger is dropped in the same file; the live catalog named no caller on
// 2026-12-24. Do not add a name here for a new migration: make the migration ask.
const DROPS_ALREADY_PROVED = new Set(['public.auto_calculate_session_comps']);

export const UNION_OVERSIGHT_TABLES = new Set([
  'club_members',
  'club_wallets',
  'club_wallet_transactions',
  'club_member_daily_stats',
  'club_financial_summary',
  'player_agent_assignments',
  'agents',
  'sub_agents',
  'chip_transactions',
  'settlement_invoices',
  'settlement_periods',
  'credit_requests',
  'agent_commissions',
  'rake_records',
  'bbj_contributions',
  'table_seats',
  'tables',
  'tournaments',
  'tournament_players',
  'chip_ledger',
  'union_wallets',
  'union_clubs',
]);

export const PROTECTED_UNION_TRIGGERS = new Set([
  'trg_tables_union_ownership',
  'trg_tournaments_union_ownership',
  'trg_tables_block_deleted_revival',
  'trg_table_seats_stamp_club',
  'trg_tournament_players_stamp_club',
]);

/** Strip `--` and `/* ... * /` comments while preserving newlines and string/dollar bodies. */
export function stripSqlComments(sql) {
  const out = [];
  let i = 0;
  while (i < sql.length) {
    if (sql.startsWith('--', i)) {
      const eol = sql.indexOf('\n', i);
      if (eol < 0) break;
      out.push('\n');
      i = eol + 1;
    } else if (sql.startsWith('/*', i)) {
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth > 0) {
        if (sql.startsWith('/*', j)) {
          depth++;
          j += 2;
        } else if (sql.startsWith('*/', j)) {
          depth--;
          j += 2;
        } else {
          if (sql[j] === '\n') out.push('\n');
          j++;
        }
      }
      i = j;
    } else if (sql[i] === "'") {
      out.push(sql[i++]);
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          out.push("''");
          i += 2;
        } else if (sql[i] === "'") {
          out.push("'");
          i++;
          break;
        } else {
          out.push(sql[i++]);
        }
      }
    } else if (sql[i] === '$' && /^\$(?:[A-Za-z_]\w*)?\$/.test(sql.slice(i, i + 64))) {
      const tag = sql.slice(i).match(/^\$(?:[A-Za-z_]\w*)?\$/)[0];
      const close = sql.indexOf(tag, i + tag.length);
      const end = close < 0 ? sql.length : close + tag.length;
      out.push(sql.slice(i, end));
      i = end;
    } else {
      out.push(sql[i++]);
    }
  }
  return out.join('');
}

/** Mask comments, string literals, and non-DO `$tag$...$tag$` bodies so top-level DDL parses cleanly. */
export function maskTopLevelSql(sql) {
  const out = sql.split('');
  const blank = (from, to) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  let i = 0;
  let lastSemi = -1;
  while (i < sql.length) {
    if (sql.startsWith('--', i)) {
      const end = sql.indexOf('\n', i);
      const stop = end < 0 ? sql.length : end;
      blank(i, stop);
      i = stop;
    } else if (sql.startsWith('/*', i)) {
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth > 0) {
        if (sql.startsWith('/*', j)) {
          depth++;
          j += 2;
        } else if (sql.startsWith('*/', j)) {
          depth--;
          j += 2;
        } else j++;
      }
      blank(i, j);
      i = j;
    } else if (sql[i] === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j++] === "'") break;
      }
      blank(i, j);
      i = j;
    } else if (sql[i] === '$' && /^\$(?:[A-Za-z_]\w*)?\$/.test(sql.slice(i, i + 64))) {
      const tag = sql.slice(i).match(/^\$(?:[A-Za-z_]\w*)?\$/)[0];
      const close = sql.indexOf(tag, i + tag.length);
      const end = close < 0 ? sql.length : close + tag.length;
      const prefix = out.slice(lastSemi + 1, i).join('');
      blank(i, end);
      if (/^\s*DO\b/i.test(prefix)) {
        const inner = maskTopLevelSql(
          sql.slice(i + tag.length, end - (close < 0 ? 0 : tag.length))
        );
        for (let k = 0; k < inner.length; k++) out[i + tag.length + k] = inner[k];
      }
      i = end;
    } else {
      if (sql[i] === ';') lastSemi = i;
      i++;
    }
  }
  return out.join('');
}

function lineOf(sql, offset) {
  let line = 1;
  for (let k = 0; k < offset && k < sql.length; k++) if (sql[k] === '\n') line++;
  return line;
}

export function parseDurationMs(raw) {
  const s = String(raw || '').trim().replace(/^'|'$/g, '').trim().toLowerCase();
  if (s === '0') return 0;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|seconds?|min|minutes?)?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] || 'ms';
  if (unit.startsWith('ms') || unit.startsWith('millisecond')) return n;
  if (unit.startsWith('min')) return n * 60_000;
  return n * 1_000;
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][\w$]*)`;
const RELATION = String.raw`${IDENT}(?:\s*\.\s*${IDENT})?`;

function bareTableName(relText) {
  const parts = relText
    .match(/"(?:[^"]|"")+"|[A-Za-z_][\w$]*/g)
    .map((p) => (p.startsWith('"') ? p.slice(1, -1).replaceAll('""', '"') : p.toLowerCase()));
  return parts.length === 1 ? parts[0] : parts[0] === 'public' ? parts[1] : `${parts[0]}.${parts[1]}`;
}

function fqFunctionName(relText) {
  const parts = relText
    .match(/"(?:[^"]|"")+"|[A-Za-z_][\w$]*/g)
    .map((p) => (p.startsWith('"') ? p.slice(1, -1).replaceAll('""', '"') : p.toLowerCase()));
  return parts.length === 1 ? `public.${parts[0]}` : `${parts[0]}.${parts[1]}`;
}

export function checkMigrationLaws(sql) {
  const findings = [];
  const stripped = stripSqlComments(sql);
  const masked = maskTopLevelSql(sql);

  // 1. Zero PostgREST-retried SQLSTATE 40001 / serialization_failure raises
  if (!/--\s*serialization-retry-cas-ok:\s*\S/i.test(sql)) {
    for (const m of stripped.matchAll(/ERRCODE\s*=\s*'40001'/gi)) {
      findings.push({
        rule: 'postgrest-rerun-40001',
        line: lineOf(stripped, m.index ?? 0),
        detail: "Raising ERRCODE = '40001' causes PostgREST 14 to retry forever on a pooled connection; use ERRCODE = 'PT409' (HTTP 409) instead",
      });
    }
    for (const m of stripped.matchAll(/\bRAISE\s+EXCEPTION\b[\s\S]{0,240}?\bUSING\b[\s\S]{0,120}?\bERRCODE\s*=\s*'serialization_failure'/gi)) {
      findings.push({
        rule: 'postgrest-rerun-40001',
        line: lineOf(stripped, m.index ?? 0),
        detail: "Raising ERRCODE = 'serialization_failure' causes PostgREST 14 to retry forever; use 'PT409' instead",
      });
    }
  }

  // 2. Bounded SET LOCAL lock_timeout (<= 5s) and SET LOCAL statement_timeout (<= 12s)
  const isNonTxConcurrent =
    /\b(?:CREATE|DROP|REINDEX)\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\b/i.test(masked) &&
    !/\bBEGIN\s*;/i.test(masked);
  const isEmptyOrCommentOnly = masked.trim().length === 0;
  const isMaintenanceWindow = /--\s*@install-window:\s*daily-maintenance\b/i.test(sql);

  if (!isNonTxConcurrent && !isEmptyOrCommentOnly && !isMaintenanceWindow && !/--\s*timeout-budget-ok:\s*\S/i.test(sql)) {
    const stmtTimeoutMatch = /\bSET\s+LOCAL\s+statement_timeout\s*(?:=|\bTO\b)\s*('[^']+'|\d+)/i.exec(stripped);
    if (!stmtTimeoutMatch) {
      findings.push({
        rule: 'missing-statement-timeout',
        line: 1,
        detail: "Ordinary migration must declare `SET LOCAL statement_timeout = '10s'` (<= 12s applier budget)",
      });
    } else {
      const ms = parseDurationMs(stmtTimeoutMatch[1]);
      if (ms === null || ms <= 0 || ms > 12_000) {
        findings.push({
          rule: 'excessive-statement-timeout',
          line: lineOf(stripped, stmtTimeoutMatch.index),
          detail: `SET LOCAL statement_timeout (${stmtTimeoutMatch[1]}) must be > 0 and <= 12s`,
        });
      }
    }

    const lockTimeoutMatch = /\bSET\s+LOCAL\s+lock_timeout\s*(?:=|\bTO\b)\s*('[^']+'|\d+)/i.exec(stripped);
    if (!lockTimeoutMatch) {
      findings.push({
        rule: 'missing-lock-timeout',
        line: 1,
        detail: "Ordinary migration must declare `SET LOCAL lock_timeout = '3s'` (<= 5s)",
      });
    } else {
      const ms = parseDurationMs(lockTimeoutMatch[1]);
      if (ms === null || ms <= 0 || ms > 5_000) {
        findings.push({
          rule: 'excessive-lock-timeout',
          line: lineOf(stripped, lockTimeoutMatch.index),
          detail: `SET LOCAL lock_timeout (${lockTimeoutMatch[1]}) must be > 0 and <= 5s`,
        });
      }
    }
  }

  // 3. SECURITY DEFINER functions pin SET search_path AND revoke PUBLIC execute
  const publicRevoked = new Set();
  for (const m of masked.matchAll(
    new RegExp(
      String.raw`\bREVOKE\s+(?:ALL(?:\s+PRIVILEGES)?|EXECUTE)\s+ON\s+(?:FUNCTION|ROUTINE)\s+(${RELATION})\s*(?:\([^;]*?\))?\s+FROM\s+([^;]+)`,
      'gi'
    )
  )) {
    const roles = m[2].split(',').map((r) => r.trim().replaceAll('"', '').toLowerCase());
    if (roles.includes('public')) {
      publicRevoked.add(fqFunctionName(m[1]));
    }
  }
  const allPublicFunctionsRevoked =
    /\bREVOKE\s+(?:ALL(?:\s+PRIVILEGES)?|EXECUTE)\s+ON\s+ALL\s+(?:FUNCTIONS|ROUTINES)\s+IN\s+SCHEMA\s+public\s+FROM\s+[^;]*\bPUBLIC\b/i.test(
      masked
    );

  const stmtList = masked.split(';');
  let offset = 0;
  for (const stmtText of stmtList) {
    const stmtStart = offset;
    offset += stmtText.length + 1;
    const rawSlice = sql.slice(stmtStart, Math.min(sql.length, offset + 120));
    if (/--\s*(?:security|public-execute)-ok:\s*\S/i.test(rawSlice)) continue;

    const fnMatch = new RegExp(
      String.raw`^\s*CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(${RELATION})`,
      'i'
    ).exec(stmtText);
    if (fnMatch && /\bSECURITY\s+DEFINER\b/i.test(stmtText)) {
      const fnName = fqFunctionName(fnMatch[1]);
      if (!/\bSET\s+search_path\b/i.test(stmtText)) {
        findings.push({
          rule: 'definer-without-search-path',
          line: lineOf(sql, stmtStart),
          detail: `SECURITY DEFINER function ${fnName} must pin SET search_path`,
        });
      }
      const isTrigger = /\bRETURNS\s+trigger\b/i.test(stmtText);
      if (
        fnName.startsWith('public.') &&
        !isTrigger &&
        !allPublicFunctionsRevoked &&
        !publicRevoked.has(fnName)
      ) {
        findings.push({
          rule: 'definer-missing-revoke-public',
          line: lineOf(sql, stmtStart),
          detail: `SECURITY DEFINER function ${fnName} must REVOKE ALL/EXECUTE ON FUNCTION ${fnName}(...) FROM PUBLIC in the same migration`,
        });
      }
    }
  }

  // 4. Union-oversight RLS / policy / trigger preservation (`fn_union_law_selftest` contract)
  if (!/--\s*union-law-ok:\s*\S/i.test(sql)) {
    for (const m of masked.matchAll(
      new RegExp(
        String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${RELATION})\s+DISABLE\s+ROW\s+LEVEL\s+SECURITY`,
        'gi'
      )
    )) {
      const tbl = bareTableName(m[1]);
      if (UNION_OVERSIGHT_TABLES.has(tbl)) {
        findings.push({
          rule: 'union-oversight-rls-disabled',
          line: lineOf(sql, m.index ?? 0),
          detail: `Cannot DISABLE ROW LEVEL SECURITY on union-governed table public.${tbl} (breaches fn_union_law_selftest)`,
        });
      }
    }

    const createdPolicies = new Set();
    for (const m of masked.matchAll(
      new RegExp(
        String.raw`\bCREATE\s+POLICY\s+(${IDENT})\s+ON\s+(?:ONLY\s+)?(${RELATION})`,
        'gi'
      )
    )) {
      const pol = m[1].replaceAll('"', '').toLowerCase();
      const tbl = bareTableName(m[2]);
      createdPolicies.add(`${tbl}:${pol}`);
    }

    for (const m of masked.matchAll(
      new RegExp(
        String.raw`\bDROP\s+POLICY\s+(?:IF\s+EXISTS\s+)?(${IDENT})\s+ON\s+(?:ONLY\s+)?(${RELATION})`,
        'gi'
      )
    )) {
      const pol = m[1].replaceAll('"', '').toLowerCase();
      const tbl = bareTableName(m[2]);
      if (UNION_OVERSIGHT_TABLES.has(tbl) && !createdPolicies.has(`${tbl}:${pol}`)) {
        findings.push({
          rule: 'union-oversight-policy-dropped',
          line: lineOf(sql, m.index ?? 0),
          detail: `DROP POLICY ${pol} ON public.${tbl} without recreating ${pol} in the same migration risks breaching fn_union_law_selftest (update fn_union_law_selftest and annotate -- union-law-ok: <reason> if deliberate)`,
        });
      }
    }

    const createdTriggers = new Set();
    for (const m of masked.matchAll(
      new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+(${IDENT})`, 'gi')
    )) {
      createdTriggers.add(m[1].replaceAll('"', '').toLowerCase());
    }
    for (const m of masked.matchAll(
      new RegExp(String.raw`\bDROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?(${IDENT})`, 'gi')
    )) {
      const trg = m[1].replaceAll('"', '').toLowerCase();
      if (PROTECTED_UNION_TRIGGERS.has(trg) && !createdTriggers.has(trg)) {
        findings.push({
          rule: 'union-oversight-trigger-dropped',
          line: lineOf(sql, m.index ?? 0),
          detail: `DROP TRIGGER ${trg} without recreating it in the same migration breaches fn_union_law_selftest`,
        });
      }
    }
  }

  // 5. No figure, en, em or horizontal-bar dash inside a function body. The database's own
  // check reads the installed body, comments included; text outside $...$ is never installed.
  for (const body of sql.matchAll(/(\$(?:[A-Za-z_]\w*)?\$)[\s\S]*?\1/g)) {
    const at = body[0].search(/[\u2012-\u2015]/);
    if (at < 0) continue;
    findings.push({
      rule: 'banned-dash-in-function',
      line: lineOf(sql, (body.index ?? 0) + at),
      detail: 'Use a plain hyphen inside a function body, comments included; fn_ca_banned_copy_characters refuses this character once installed',
    });
  }

  // 6. A dropped function has no caller left. PostgreSQL does not record calls made inside a
  // PL/pgSQL body, so DROP FUNCTION succeeds under a trigger that still calls it and the next
  // write fails: 20260513134044 dropped calculate_session_comps and no Commander checkout could
  // complete for seven months. The catalog of the shared database is the only place every caller
  // is visible, so the migration asks it: name the function in a pg_proc.prosrc search that raises.
  const defined = new Set([...masked.matchAll(new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+(${RELATION})`, 'gi'))].map((m) => fqFunctionName(m[1])));
  const asks = [...stripped.matchAll(/\bDO\s+(\$(?:[A-Za-z_]\w*)?\$)([\s\S]*?)\1/gi)]
    .map((m) => m[2]).filter((body) => /\bprosrc\b/i.test(body) && /\bRAISE\s+EXCEPTION\b/i.test(body)).join('\n').replace(/\\[mMyY]/g, ' ').toLowerCase();
  for (const m of masked.matchAll(/\bDROP\s+(?:FUNCTION|PROCEDURE|ROUTINE)\s+(?:IF\s+EXISTS\s+)?([^;]+)/gi)) {
    for (const part of m[1].replace(/\([^)]*\)/g, '').split(',')) {
      const rel = new RegExp(RELATION).exec(part);
      if (!rel) continue;
      const fn = fqFunctionName(rel[0]);
      if (defined.has(fn) || DROPS_ALREADY_PROVED.has(fn) || new RegExp(String.raw`(?<![\w$])${fn.split('.')[1].replace(/\$/g, '\\$')}(?![\w$])`).test(asks)) continue;
      findings.push({
        rule: 'dropped-function-callers-unchecked',
        line: lineOf(sql, m.index ?? 0),
        detail: `DROP FUNCTION ${fn}: after the drop, a DO block must search pg_proc.prosrc for ${fn.split('.')[1]} and RAISE EXCEPTION if any body still calls it (docs/changelog/2026-12-24-a-dropped-function-has-no-caller-left.md)`,
      });
    }
  }

  // 7. A policy that calls one of our functions proves its own roles may run it. The catalog
  // knows who may; this file does not, so the migration asks fn_policy_function_grant_gaps().
  const asksGaps = [...stripped.matchAll(/\bDO\s+(\$(?:[A-Za-z_]\w*)?\$)([\s\S]*?)\1/gi)]
    .some((m) => /\bfn_policy_function_grant_gaps\s*\(/i.test(m[2]) && /\bRAISE\s+EXCEPTION\b/i.test(m[2]));
  if (!asksGaps) {
    for (const m of masked.matchAll(/\b(?:CREATE|ALTER)\s+POLICY\b[^;]*/gi)) {
      const call = /\b(?:public\s*\.\s*[a-z_]\w*|fn_\w+)\s*\(/i.exec(m[0]);
      if (!call) continue;
      findings.push({
        rule: 'policy-function-grant-unchecked',
        line: lineOf(sql, m.index ?? 0),
        detail: `A policy calls ${call[0].replace(/\s*\($/, '')}: after it, a DO block must read public.fn_policy_function_grant_gaps() and RAISE EXCEPTION if a role of the policy cannot run it`,
      });
    }
  }

  return findings;
}

export function collectMigrationsToCheck({
  repoRoot = process.cwd(),
  base = process.env.MIGRATION_LAW_BASE || 'origin/main',
  cutoffVersion = DEFAULT_CUTOFF_VERSION,
} = {}) {
  const migDir = join(repoRoot, 'supabase', 'migrations');
  if (!existsSync(migDir)) return [];
  const chosen = new Set();

  for (const name of readdirSync(migDir)) {
    if (!name.endsWith('.sql')) continue;
    const m = /^(\d{14})_/.exec(name);
    if (m && m[1] > cutoffVersion) {
      chosen.add(`supabase/migrations/${name}`);
    }
  }

  try {
    const out = execFileSync(
      'git',
      ['diff', '--name-only', '--diff-filter=ACMR', `${base}...HEAD`, '--', 'supabase/migrations'],
      { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    for (const line of out.split('\n')) {
      const p = line.trim();
      if (/^supabase\/migrations\/[^/]+\.sql$/.test(p) && existsSync(join(repoRoot, p))) {
        chosen.add(p);
      }
    }
  } catch {
    // When base ref is absent in a detached harness, post-cutoff ratchet still runs.
  }

  return [...chosen].sort();
}

function main(argv) {
  const base = argv[0] || process.env.MIGRATION_LAW_BASE || 'origin/main';
  const repoRoot = process.cwd();
  const paths = collectMigrationsToCheck({ repoRoot, base });
  let failures = 0;
  for (const relPath of paths) {
    const sql = readFileSync(join(repoRoot, relPath), 'utf8');
    for (const f of checkMigrationLaws(sql)) {
      console.error(`${relPath}:${f.line}  ${f.rule}  ${f.detail}`);
      failures++;
    }
  }
  console.log(`[sql-migration-laws] ${paths.length} migration(s) checked, ${failures} finding(s).`);
  return failures > 0 ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
