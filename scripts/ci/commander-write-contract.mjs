#!/usr/bin/env node
/**
 * Reads every `.from(table).insert/.update/.upsert(payload)` in the source and
 * compares it with what production accepts:
 *
 *   - a table that does not exist (reads too)
 *   - a column the table does not have
 *   - a literal value the column's CHECK refuses
 *   - an insert that leaves out a NOT NULL column with no default
 *
 * Uses the syntax tree, not text matching, so it follows what text matching
 * missed (2026-12-23): `cfg.x || 'NLH'`, rows built with `.map()`, payloads and
 * tables held in a constant, spreads, and values passed through a helper in the
 * same file. What it cannot follow it counts in `unresolved`, never guesses.
 *
 *   node scripts/ci/commander-write-contract.mjs              problems
 *   node scripts/ci/commander-write-contract.mjs --unresolved writes not followed
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ts = createRequire(import.meta.url)('typescript');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SOURCE_DIRS = ['pages', 'src', 'vendor/commander-shared/src'];
const WRITES = new Set(['insert', 'update', 'upsert']);
const LIST_CALLS = new Set(['filter', 'slice', 'concat', 'reverse', 'sort']);
const MAX_DEPTH = 8;

export function loadContract(root = ROOT) {
  const read = (name) => JSON.parse(readFileSync(join(root, 'scripts/ci', name), 'utf8'));
  const constraints = read('commander-check-constraints.json');
  return { columns: read('commander-schema-manifest.json').tables, allowed: constraints.tables, required: constraints.required };
}

function unwrap(node) {
  let n = node;
  while (n && (ts.isParenthesizedExpression(n) || ts.isAwaitExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n))) n = n.expression;
  return n;
}

const isFunction = (n) => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n);
const propertyName = (n) => (n && (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) ? n.text : null);
const isEither = (n) => ts.isBinaryExpression(n)
  && (n.operatorToken.kind === ts.SyntaxKind.BarBarToken || n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken);
const isAnd = (n) => ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;

const parsed = new Map();
function parse(file, text) {
  const cached = parsed.get(file);
  if (cached && cached.text === text) return cached;
  const kind = /\.tsx?$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const uses = new Map();
  (function visit(n) {
    if (ts.isIdentifier(n)) {
      if (!uses.has(n.text)) uses.set(n.text, []);
      uses.get(n.text).push(n);
    }
    ts.forEachChild(n, visit);
  }(source));
  // Holds the source, so the cache is replaced rather than stale if it changed.
  const entry = { text, source, uses, file };
  parsed.set(file, entry);
  return entry;
}

/** The declaration an identifier refers to: { variable } | { fn } | { param, index, owner } | { imported } */
function declarationOf(name, from) {
  const inList = (list) => list.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name);
  for (let scope = from.parent; scope; scope = scope.parent) {
    if (isFunction(scope)) {
      const index = scope.parameters.findIndex((p) => ts.isIdentifier(p.name) && p.name.text === name);
      if (index >= 0) return { param: scope.parameters[index], index, owner: scope };
      if (scope.parameters.some((p) => !ts.isIdentifier(p.name) && p.name.getText().match(new RegExp(`\\b${name.replace('$', '\\$')}\\b`)))) return null;
    }
    if ((ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope))
      && scope.initializer && ts.isVariableDeclarationList(scope.initializer)) {
      if (inList(scope.initializer)) return ts.isForOfStatement(scope) ? { eachOf: scope.expression } : null;
    }
    for (const statement of scope.statements || []) {
      if (ts.isVariableStatement(statement)) {
        const variable = inList(statement.declarationList);
        if (variable) return { variable };
      } else if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
        return { fn: statement };
      } else if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
        const named = statement.importClause?.namedBindings;
        const hit = named && ts.isNamedImports(named) && named.elements.find((e) => e.name.text === name);
        if (hit) return { imported: { from: statement.moduleSpecifier.text, name: (hit.propertyName || hit.name).text } };
      }
    }
  }
  return null;
}

function moduleFile(specifier, fromFile) {
  const base = specifier.startsWith('.') ? resolve(dirname(fromFile), specifier)
    : specifier.startsWith('@/') ? join(ROOT, 'src', specifier.slice(2)) : null;
  if (!base) return null;
  for (const ending of ['', '.js', '.jsx', '.mjs', '.ts', '.tsx', '/index.js']) {
    if (existsSync(base + ending) && statSync(base + ending).isFile()) return base + ending;
  }
  return null;
}

/** The value of `export const NAME = ...` in another file. */
function importedConstant({ from, name }, fromFile) {
  const file = moduleFile(from, fromFile);
  if (!file) return null;
  const mod = parse(file, readFileSync(file, 'utf8'));
  for (const statement of mod.source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const hit = statement.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name);
    if (hit?.initializer) return { node: hit.initializer, mod };
  }
  return null;
}

function returnedExpressions(fn) {
  if (!fn.body) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const out = [];
  (function visit(n) {
    if (n !== fn.body && isFunction(n)) return;
    if (ts.isReturnStatement(n) && n.expression) out.push(n.expression);
    ts.forEachChild(n, visit);
  }(fn.body));
  return out;
}

/** Arguments given at position `index` to a function of this file. */
function argumentsFor(owner, index, mod) {
  const name = owner.name?.text
    || (ts.isVariableDeclaration(owner.parent) && ts.isIdentifier(owner.parent.name) ? owner.parent.name.text : null);
  if (!name) return [];
  return (mod.uses.get(name) || [])
    .filter((n) => ts.isCallExpression(n.parent) && n.parent.expression === n)
    .map((n) => n.parent.arguments[index])
    .filter(Boolean);
}

/** Every string literal an expression can produce, as far as it can be followed. */
function stringValues(expression, mod, depth = 0) {
  const n = unwrap(expression);
  if (!n || depth > MAX_DEPTH) return [];
  const again = (e, m = mod) => stringValues(e, m, depth + 1);
  if (ts.isStringLiteralLike(n)) return [n.text];
  if (ts.isConditionalExpression(n)) return [...again(n.whenTrue), ...again(n.whenFalse)];
  if (isEither(n)) return [...again(n.left), ...again(n.right)];
  if (isAnd(n)) return again(n.right);
  if (ts.isIdentifier(n)) {
    const found = declarationOf(n.text, n);
    if (found?.variable?.initializer) return again(found.variable.initializer);
    if (found?.param) {
      return [...(found.param.initializer ? again(found.param.initializer) : []),
        ...argumentsFor(found.owner, found.index, mod).flatMap((a) => again(a))];
    }
    if (found?.imported) {
      const constant = importedConstant(found.imported, mod.file);
      return constant ? again(constant.node, constant.mod) : [];
    }
  }
  return [];
}

/**
 * The object literals an expression can be. Each is { sure, maybe, open }:
 * Maps of key to value expressions, and `open` when a spread or computed key
 * could add keys that cannot be seen. An entry is null when not followable.
 */
function objectsOf(expression, mod, depth = 0) {
  const n = unwrap(expression);
  if (!n || depth > MAX_DEPTH) return [null];
  const again = (e, m = mod) => objectsOf(e, m, depth + 1);
  if (ts.isObjectLiteralExpression(n)) return [readObject(n, mod, depth)];
  if (ts.isArrayLiteralExpression(n)) return n.elements.flatMap((e) => again(ts.isSpreadElement(e) ? e.expression : e));
  if (ts.isConditionalExpression(n)) return [...again(n.whenTrue), ...again(n.whenFalse)];
  if (isEither(n)) return [...again(n.left), ...again(n.right)];
  if (isAnd(n)) return again(n.right);
  if (ts.isCallExpression(n)) {
    if (ts.isPropertyAccessExpression(n.expression)) {
      const method = n.expression.name.text;
      const callback = unwrap(n.arguments[0]);
      if ((method === 'map' || method === 'flatMap') && callback && isFunction(callback)) {
        return returnedExpressions(callback).flatMap((e) => again(e));
      }
      if (LIST_CALLS.has(method)) return again(n.expression.expression);
      return [null];
    }
    if (ts.isIdentifier(n.expression)) {
      const found = declarationOf(n.expression.text, n.expression);
      const fn = found?.fn || (found?.variable?.initializer && isFunction(unwrap(found.variable.initializer)) && unwrap(found.variable.initializer));
      if (fn) return returnedExpressions(fn).flatMap((e) => again(e));
    }
    return [null];
  }
  if (ts.isIdentifier(n)) {
    const found = declarationOf(n.text, n);
    if (found?.param) {
      const given = argumentsFor(found.owner, found.index, mod);
      return given.length ? given.flatMap((a) => again(a)) : [null];
    }
    if (found?.eachOf) return again(found.eachOf);
    if (found?.variable?.initializer) return withLaterChanges(n.text, found.variable, again, mod);
  }
  return [null];
}

function readObject(literal, mod, depth) {
  const shape = { sure: new Map(), maybe: new Map(), open: false };
  const add = (into, key, value) => into.set(key, [...(into.get(key) || []), value]);
  for (const property of literal.properties) {
    if (ts.isSpreadAssignment(property)) {
      const spread = unwrap(property.expression);
      const optional = ts.isConditionalExpression(spread) || isAnd(spread) || isEither(spread);
      for (const inner of objectsOf(isAnd(spread) ? spread.right : spread, mod, depth + 1)) {
        if (!inner) { shape.open = true; continue; }
        if (inner.open) shape.open = true;
        for (const [k, values] of inner.sure) for (const v of values) add(optional ? shape.maybe : shape.sure, k, v);
        for (const [k, values] of inner.maybe) for (const v of values) add(shape.maybe, k, v);
      }
      continue;
    }
    const key = propertyName(property.name);
    if (key === null) { shape.open = true; continue; }
    // A later key replaces an earlier one, including one from a spread.
    shape.maybe.delete(key);
    shape.sure.set(key, [ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer]);
  }
  return shape;
}

/** `row.x = ...`, `row = {...}` and `rows.push({...})` after the declaration. */
function withLaterChanges(name, variable, again, mod) {
  const start = unwrap(variable.initializer);
  const shapes = ts.isArrayLiteralExpression(start) && !start.elements.length ? [] : again(variable.initializer);
  const assigned = [];
  let opened = false;
  for (const use of mod.uses.get(name) || []) {
    if (use === variable.name || declarationOf(name, use)?.variable !== variable) continue;
    const parent = use.parent;
    const assignment = (left) => ts.isBinaryExpression(left.parent) && left.parent.left === left
      && left.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken ? left.parent.right : null;
    if (assignment(use)) shapes.push(...again(assignment(use)));
    else if (ts.isPropertyAccessExpression(parent) && parent.expression === use) {
      if (assignment(parent)) assigned.push([parent.name.text, assignment(parent)]);
      else if (parent.name.text === 'push' && ts.isCallExpression(parent.parent)) {
        shapes.push(...parent.parent.arguments.flatMap((a) => again(ts.isSpreadElement(a) ? a.expression : a)));
      }
    } else if (ts.isElementAccessExpression(parent) && parent.expression === use && assignment(parent)) opened = true;
  }
  if (!shapes.length) return [null];
  return shapes.map((shape) => {
    if (!shape || (!assigned.length && !opened)) return shape;
    const maybe = new Map(shape.maybe);
    for (const [key, value] of assigned) maybe.set(key, [...(maybe.get(key) || []), value]);
    return { sure: shape.sure, maybe, open: shape.open || opened };
  });
}

/** Tables named by the `.from()` a write is chained to; [] when it is not one. */
function tablesOf(chain, mod) {
  let n = unwrap(chain);
  for (let hop = 0; n && hop < 40; hop += 1) {
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'from' && n.arguments.length === 1) {
        const owner = callee.expression;
        if (ts.isPropertyAccessExpression(owner) && owner.name.text === 'storage') return null;
        if (ts.isIdentifier(owner) && ['Array', 'Buffer', 'Object'].includes(owner.text)) return null;
        return stringValues(n.arguments[0], mod);
      }
      n = unwrap(callee);
    } else if (ts.isPropertyAccessExpression(n)) n = unwrap(n.expression);
    else if (ts.isIdentifier(n)) {
      const initializer = declarationOf(n.text, n)?.variable?.initializer;
      if (!initializer) return null;
      n = unwrap(initializer);
    } else return null;
  }
  return null;
}

export function scanSource(text, file, contract) {
  const mod = parse(resolve(ROOT, file), text);
  const problems = new Map();
  const unresolved = [];
  const seenTables = new Set();
  const report = (node, table, column, kind, detail) => {
    const id = `${file} ${table}.${column} ${kind}`;
    if (problems.has(id)) return;
    const line = mod.source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    problems.set(id, { id, line, detail });
  };
  (function visit(n) {
    ts.forEachChild(n, visit);
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return;
    if (n.expression.name.text === 'from') {
      for (const table of tablesOf(n, mod) || []) {
        if (!contract.columns[table]) report(n.expression.name, table, '*', 'unknown table', 'not in the live schema');
      }
      return;
    }
    if (!WRITES.has(n.expression.name.text) || !n.arguments.length) return;
    const op = n.expression.name.text;
    const tables = tablesOf(n.expression.expression, mod);
    if (tables === null) return;
    const line = mod.source.getLineAndCharacterOfPosition(n.expression.name.getStart()).line + 1;
    if (!tables.length) { unresolved.push(`${file}:${line} ${op} table`); return; }
    const shapes = objectsOf(n.arguments[0], mod);
    for (const table of tables) {
      seenTables.add(table);
      const columns = contract.columns[table];
      if (!columns) continue; // reported at its .from()
      for (const shape of shapes) {
        if (!shape) { unresolved.push(`${file}:${line} ${op} ${table}`); continue; }
        for (const [key, values] of [...shape.sure, ...shape.maybe]) {
          if (!(key in columns) || columns[key].endsWith(' (computed)')) { report(n.expression.name, table, key, 'unknown column', 'production has no such column'); continue; }
          const allowed = contract.allowed[table]?.[key];
          if (!allowed) continue;
          for (const value of values.flatMap((v) => stringValues(v, mod))) {
            if (!allowed.includes(value)) report(n.expression.name, table, key, `'${value}'`, `allowed: ${allowed.join(', ')}`);
          }
        }
        if (op === 'update' || shape.open) continue;
        for (const column of contract.required[table] || []) {
          const given = shape.sure.get(column);
          const isNull = given && unwrap(given[0]).kind === ts.SyntaxKind.NullKeyword;
          if ((!given && !shape.maybe.has(column)) || isNull) {
            report(n.expression.name, table, column, 'missing', 'NOT NULL with no default');
          }
        }
      }
    }
  }(mod.source));
  return { problems: [...problems.values()], unresolved, tables: [...seenTables] };
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|jsx|mjs|ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

export function scanRepository(contract = loadContract()) {
  const problems = [];
  const unresolved = [];
  const tables = new Set();
  for (const dir of SOURCE_DIRS) {
    for (const file of walk(join(ROOT, dir))) {
      const text = readFileSync(file, 'utf8');
      if (!/\.from\(/.test(text)) continue;
      const found = scanSource(text, relative(ROOT, file), contract);
      problems.push(...found.problems);
      unresolved.push(...found.unresolved);
      for (const table of found.tables) tables.add(table);
    }
  }
  return { problems, unresolved, tables: [...tables].sort() };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { problems, unresolved, tables } = scanRepository();
  for (const p of problems) console.log(`${p.id}  (line ${p.line}; ${p.detail})`);
  if (process.argv.includes('--unresolved')) console.log(unresolved.join('\n'));
  console.log(`${problems.length} problems, ${tables.length} tables written, ${unresolved.length} payloads not followed`);
}
