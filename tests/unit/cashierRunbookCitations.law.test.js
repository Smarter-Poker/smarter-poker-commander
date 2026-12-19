/**
 * LAW: docs/runbooks/cashier.md cites only real routes, files, error codes and
 * probe steps in the repository (2026-12-18).
 *
 * Prevents runbook drift when routes move, error codes are renamed, or probe
 * steps are added or retired.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const RUNBOOK_REL = 'docs/runbooks/cashier.md';
const RUNBOOK = readFileSync(join(ROOT, RUNBOOK_REL), 'utf8');

function walkFiles(relDir, extRe = /\.(?:m?js|jsx|ts|tsx|sql)$/) {
  const absDir = join(ROOT, relDir);
  const out = [];
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walkFiles(rel, extRe));
    else if (extRe.test(entry.name)) out.push(rel);
  }
  return out;
}

/** Resolve an `/api/...` route (with `/api/commander/*` rewrite and `<id>` placeholders) to `pages/api/...`. */
function resolveApiRoute(rawApiPath) {
  const withoutQuery = rawApiPath.split('?')[0].replace(/\/+$/, '');
  const normalized = withoutQuery.replace(/^\/api\/commander(?=\/|$)/, '/api');
  const rel = normalized.replace(/^\/api\/?/, '');
  if (!rel) return false;

  if (rel.endsWith('/*')) {
    const dir = join(ROOT, 'pages/api', rel.slice(0, -2));
    return existsSync(dir) && statSync(dir).isDirectory() && readdirSync(dir).some((f) => f.endsWith('.js'));
  }

  const segments = rel.split('/');
  function matchAt(dir, idx) {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return false;
    const seg = segments[idx];
    const last = idx === segments.length - 1;
    const isPlaceholder = /^<[^>]+>$/.test(seg);
    const entries = readdirSync(dir, { withFileTypes: true });

    if (last) {
      return entries.some((e) => {
        if (e.isFile() && e.name.endsWith('.js')) {
          const base = e.name.slice(0, -3);
          return isPlaceholder ? /^\[[^\]]+\]$/.test(base) : base === seg;
        }
        if (e.isDirectory()) {
          const dirMatch = isPlaceholder ? /^\[[^\]]+\]$/.test(e.name) : e.name === seg;
          return dirMatch && existsSync(join(dir, e.name, 'index.js'));
        }
        return false;
      });
    }

    return entries.some((e) => {
      if (!e.isDirectory()) return false;
      const dirMatch = isPlaceholder ? /^\[[^\]]+\]$/.test(e.name) : e.name === seg;
      return dirMatch && matchAt(join(dir, e.name), idx + 1);
    });
  }

  return matchAt(join(ROOT, 'pages/api'), 0);
}

/** Collect every step name `src/lib/probe/cashierProbe*.mjs` can emit. */
function collectProbeStepNames() {
  const probeFiles = walkFiles('src/lib/probe', /\.mjs$/).filter((f) => f.includes('cashierProbe'));
  const combined = probeFiles.map((f) => readFileSync(join(ROOT, f), 'utf8')).join('\n');
  const names = new Set();

  // Direct literal step/check/skip('name', ...) and steps.push({ name: '...' })
  for (const m of combined.matchAll(/\b(?:step|check|skip)\(\s*'([a-z0-9_]+)'|steps\.push\(\{\s*name:\s*'([a-z0-9_]+)'/g)) {
    names.add(m[1] || m[2]);
  }

  // Operations run through operation({ name }) or skip(name, ...)
  const operations = ['cash_buy_in', 'cash_out', 'chip_fill', 'table_credit', 'add_time', 'membership'];
  for (const op of [...operations, 'drawer_buy_in']) {
    for (const suffix of ['', '_confirm', '_undo', '_undo_confirm']) names.add(`${op}${suffix}`);
  }
  for (const retrySuffix of ['_retry', '_lookup', '_receipt', '_receipt_voided']) {
    names.add(`cash_buy_in${retrySuffix}`);
  }
  names.add('fill_ticket');
  names.add('cashier_drawer');

  // Template step prefixes `${label}_...` expanded with their real callers
  for (const label of ['undo', 'leftover']) {
    for (const suffix of ['_read_cash_row', '_void_cash_row', '_cancel_entry']) names.add(`${label}${suffix}`);
  }
  for (const label of ['payout_undo', 'leftover_payout']) {
    for (const suffix of ['_read', '_void', '_clear']) names.add(`${label}${suffix}`);
  }
  for (const label of ['fill_ticket', 'leftover_ticket']) {
    for (const suffix of ['_undo', '_undo_confirm']) names.add(`${label}${suffix}`);
  }

  return { names, operations };
}

describe('docs/runbooks/cashier.md citations resolve to real repository source', () => {
  it('contains no em dashes and does not retain stale cashier_summary unavailability prose', () => {
    expect(RUNBOOK).not.toContain('\u2014');
    expect(RUNBOOK).not.toContain('legs_unavailable.cashier_summary');
  });

  it('every cited repository file path (scripts/..., src/..., pages/..., docs/...) exists on disk', () => {
    const paths = [...new Set(
      [...RUNBOOK.matchAll(/`((?:scripts|src|pages|docs)\/[A-Za-z0-9_./[\]-]+)`/g)].map((m) => m[1]),
    )];
    expect(paths).toEqual(expect.arrayContaining([
      'scripts/sandbox/extend-cashier-sandbox.sql',
      'scripts/sandbox/provision-cashier-sandbox.sql',
      'src/lib/probe/cashierProbeTicket.mjs',
      'src/lib/probe/cashierProbeExtended.mjs',
      'src/lib/commander/cageReconciliationCheck.js',
      'pages/api/cashier.js',
    ]));
    const missing = paths.filter((p) => !existsSync(join(ROOT, p)));
    expect(missing).toEqual([]);
  });

  it('every cited /api/... route resolves to a real handler under pages/api/', () => {
    const routes = [...new Set(
      [...RUNBOOK.matchAll(/(?:^|[\s`(]|https:\/\/smarter\.poker)(\/api\/[A-Za-z0-9_./<>[\]*?-]+)/gm)]
        .map((m) => m[1].replace(/[.,;:)]+$/, '')),
    )];
    expect(routes).toEqual(expect.arrayContaining([
      '/api/internal/cashier-probe',
      '/api/internal/cage-reconciliation',
      '/api/commander/cashier',
      '/api/commander/receipts/sign-cashier',
      '/api/public/verify-receipt',
      '/api/commander/cashier/title31',
    ]));
    const unresolved = routes.filter((route) => !resolveApiRoute(route));
    expect(unresolved).toEqual([]);
  });

  it('every cited UPPER_SNAKE_CASE error code or env constant exists in pages/api or src/lib', () => {
    const httpVerbs = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
    const codes = [...new Set(
      [...RUNBOOK.matchAll(/`([A-Z][A-Z0-9_]{2,})`/g)]
        .map((m) => m[1])
        .filter((code) => !httpVerbs.has(code)),
    )];
    expect(codes).toEqual(expect.arrayContaining([
      'INVALID_OPENING_BANK',
      'BUSINESS_DATE_CHANGED',
      'DAY_CLOSED',
      'RECEIPT_SIGN_FAILED',
      'RECEIPT_VOID_WRONG',
      'TITLE31_WRONG',
      'COMP_REQUIRES_MEMBER',
      'INSUFFICIENT_COMP_BALANCE',
      'UNBALANCED_SPLIT_TENDER',
      'INVALID_DENOMINATIONS',
      'PLAYER_BOX_REPLAY_WRONG',
    ]));

    const sourceText = [...walkFiles('pages/api'), ...walkFiles('src/lib')]
      .map((rel) => readFileSync(join(ROOT, rel), 'utf8'))
      .join('\n');
    const missing = codes.filter((code) => !sourceText.includes(code));
    expect(missing).toEqual([]);
  });

  it('every probe operation and failing-step table entry in Section 2 matches real cashierProbe steps', () => {
    const { names: realSteps, operations } = collectProbeStepNames();
    const section2 = RUNBOOK.split('## 2. The cashier probe')[1].split('## 3.')[0];
    const tableLines = section2
      .split('\n')
      .filter((line) => line.startsWith('|') && !/^\|[\s-:|]+\|$/.test(line) && !line.startsWith('| Operation |') && !line.startsWith('| Failing step |'));

    expect(tableLines.length).toBeGreaterThan(25);

    const citedSteps = [];
    for (const line of tableLines) {
      const firstCell = line.split('|')[1] || '';
      for (const m of firstCell.matchAll(/`([a-z0-9_<>]+)`/g)) {
        const token = m[1];
        if (token.startsWith('<operation>_')) {
          const suffix = token.slice('<operation>'.length);
          for (const op of operations) citedSteps.push(`${op}${suffix}`);
        } else {
          citedSteps.push(token);
        }
      }
    }

    expect(citedSteps).toEqual(expect.arrayContaining([
      'cash_buy_in',
      'cash_buy_in_receipt',
      'cash_buy_in_receipt_voided',
      'title31_check',
      'fill_ticket',
      'fill_ticket_confirm',
      'fill_ticket_undo',
      'fill_ticket_undo_confirm',
      'opening_bank_check',
      'chip_preorder_check',
      'player_box_check',
    ]));
    const unknownSteps = [...new Set(citedSteps)].filter((stepName) => !realSteps.has(stepName));
    expect(unknownSteps).toEqual([]);
  });
});
