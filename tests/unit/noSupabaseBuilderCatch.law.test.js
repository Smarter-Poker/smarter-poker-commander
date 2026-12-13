/**
 * PERMANENT REGRESSION LAW (2026-12-13):
 * Never chain .catch() or .finally() directly on a Supabase Postgrest query builder.
 *
 * Incident: commit 53f9cc6dc chained `.maybeSingle().catch(() => ({ data: null, error: null }))`
 * in `pages/api/staff/verify-pin.js`. Real `@supabase/postgrest-js` builders
 * (`PostgrestFilterBuilder` / `PostgrestTransformBuilder`) are PromiseLike objects
 * that implement ONLY `.then()` (no `.catch()`, no `.finally()`). Every valid Staff
 * PIN verification across all 15 PIN-protected screens in Commander threw a runtime
 * `TypeError: ...maybeSingle().catch is not a function` -> HTTP 500 Internal Server Error.
 *
 * Always use `.then(onFulfilled, onRejected)`, `Promise.resolve(query).catch(...)`,
 * `query.then((r) => r).catch(...)`, or `try { await query; } catch { ... }`.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { parse } from '@babel/parser';
import { createClient } from '@supabase/supabase-js';
import { createMemoryDb, promiseLike } from './helpers/memoryDb';

const ROOT = join(__dirname, '..', '..');
const SCAN_DIRS = ['pages', 'src', 'vendor', 'scripts'];
const ROOT_FILES = ['middleware.ts'];
const SCAN_EXTS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx']);
const SKIP_DIRS = new Set(['node_modules', '.next', '.git']);

const SKIP_AST_KEYS = new Set(['loc', 'start', 'end', 'tokens', 'comments', 'extra']);

export const POSTGREST_BUILDER_METHODS = new Set([
  'select',
  'insert',
  'upsert',
  'update',
  'delete',
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'like',
  'likeAllOf',
  'likeAnyOf',
  'ilike',
  'ilikeAllOf',
  'ilikeAnyOf',
  'is',
  'isDistinct',
  'in',
  'contains',
  'containedBy',
  'rangeGt',
  'rangeGte',
  'rangeLt',
  'rangeLte',
  'rangeAdjacent',
  'overlaps',
  'textSearch',
  'match',
  'not',
  'notIn',
  'or',
  'filter',
  'regexMatch',
  'regexIMatch',
  'order',
  'limit',
  'range',
  'abortSignal',
  'single',
  'maybeSingle',
  'csv',
  'geojson',
  'explain',
  'rollback',
  'returns',
  'maxAffected',
  'setHeader',
  'overrideTypes',
  'throwOnError',
]);

const NON_SUPABASE_FROM_RECEIVERS = new Set([
  'Array',
  'Buffer',
  'Uint8Array',
  'Int8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
  'Set',
  'Map',
  'Object',
  'String',
  'URL',
  'Readable',
  'Stream',
  'Observable',
  'rxjs',
  'Promise',
  'Intl',
  'Temporal',
  'DateTime',
  'moment',
  'dayjs',
  'path',
  'ethers',
  'BigNumber',
  'Decimal',
]);

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(full, out);
    } else if (ent.isFile() && SCAN_EXTS.has(extname(ent.name))) {
      out.push(full);
    }
  }
  return out;
}

function collectSourceFiles() {
  const files = [];
  for (const dir of SCAN_DIRS) {
    walkFiles(join(ROOT, dir), files);
  }
  for (const rel of ROOT_FILES) {
    const full = join(ROOT, rel);
    if (existsSync(full)) files.push(full);
  }
  return files;
}

export function parseSource(code, filename) {
  const isTS = /\.tsx?$/.test(filename);
  const isPureTs = /\.ts$/.test(filename);
  const sharedPlugins = [
    'decorators-legacy',
    'classProperties',
    'classPrivateProperties',
    'classPrivateMethods',
    'dynamicImport',
    'exportDefaultFrom',
    'exportNamespaceFrom',
    'objectRestSpread',
    'optionalChaining',
    'nullishCoalescingOperator',
    'topLevelAwait',
    'importAttributes',
    'explicitResourceManagement',
  ];
  const primaryPlugins = isPureTs
    ? ['typescript', ...sharedPlugins]
    : isTS
      ? ['typescript', 'jsx', ...sharedPlugins]
      : ['jsx', ...sharedPlugins];

  try {
    return parse(code, {
      sourceType: 'unambiguous',
      allowReturnOutsideFunction: true,
      plugins: primaryPlugins,
    });
  } catch (err) {
    if (isPureTs) {
      return parse(code, {
        sourceType: 'unambiguous',
        allowReturnOutsideFunction: true,
        plugins: ['typescript', 'jsx', ...sharedPlugins],
      });
    }
    throw err;
  }
}

function unwrapExpr(node) {
  let cur = node;
  while (
    cur &&
    (cur.type === 'ParenthesizedExpression' ||
      cur.type === 'TSAsExpression' ||
      cur.type === 'TSNonNullExpression' ||
      cur.type === 'TSSatisfiesExpression' ||
      cur.type === 'TypeCastExpression' ||
      cur.type === 'ChainExpression')
  ) {
    cur = cur.expression;
  }
  return cur;
}

function memberPropName(member) {
  if (!member) return null;
  if (!member.computed && member.property?.type === 'Identifier') {
    return member.property.name;
  }
  if (member.computed && member.property?.type === 'StringLiteral') {
    return member.property.value;
  }
  return null;
}

function isStorageOrAuthAccess(node, code) {
  const expr = unwrapExpr(node);
  if (!expr) return false;
  if (expr.type === 'Identifier') {
    return expr.name === 'storage' || expr.name === 'auth';
  }
  if (expr.type === 'MemberExpression' || expr.type === 'OptionalMemberExpression') {
    const prop = memberPropName(expr);
    if (prop === 'storage' || prop === 'auth') return true;
  }
  if (typeof expr.start === 'number' && typeof expr.end === 'number') {
    const src = code.slice(expr.start, expr.end);
    if (/(?:^|\.)(?:storage|auth)\s*$/.test(src)) return true;
  }
  return false;
}

class ScopeEnv {
  constructor(parent = null, vars = new Map(), helpers = new Map()) {
    this.parent = parent;
    this.vars = vars;
    this.helpers = helpers;
  }

  child() {
    return new ScopeEnv(this);
  }

  cloneChain() {
    const clonedParent = this.parent ? this.parent.cloneChain() : null;
    return new ScopeEnv(clonedParent, new Map(this.vars), new Map(this.helpers));
  }

  getVar(name) {
    for (let cur = this; cur; cur = cur.parent) {
      if (cur.vars.has(name)) return cur.vars.get(name);
    }
    return false;
  }

  getHelper(name) {
    for (let cur = this; cur; cur = cur.parent) {
      if (cur.helpers.has(name)) return cur.helpers.get(name);
    }
    return false;
  }

  declareVar(name, isBuilder) {
    this.vars.set(name, Boolean(isBuilder));
  }

  assignVar(name, isBuilder) {
    for (let cur = this; cur; cur = cur.parent) {
      if (cur.vars.has(name)) {
        cur.vars.set(name, Boolean(isBuilder));
        return;
      }
    }
    this.vars.set(name, Boolean(isBuilder));
  }

  declareHelper(name, returnsBuilder) {
    this.helpers.set(name, Boolean(returnsBuilder));
  }

  assignHelper(name, returnsBuilder) {
    for (let cur = this; cur; cur = cur.parent) {
      if (cur.helpers.has(name)) {
        cur.helpers.set(name, Boolean(returnsBuilder));
        return;
      }
    }
    this.helpers.set(name, Boolean(returnsBuilder));
  }
}

function mergeEnvChains(target, branches) {
  let targetFrame = target;
  let branchFrames = branches.slice();
  while (targetFrame) {
    const varNames = new Set(targetFrame.vars.keys());
    const helperNames = new Set(targetFrame.helpers.keys());
    for (const bf of branchFrames) {
      if (!bf) continue;
      for (const k of bf.vars.keys()) varNames.add(k);
      for (const k of bf.helpers.keys()) helperNames.add(k);
    }
    for (const name of varNames) {
      let merged = false;
      for (const bf of branchFrames) {
        if (bf && bf.getVar(name)) {
          merged = true;
          break;
        }
      }
      targetFrame.vars.set(name, merged);
    }
    for (const name of helperNames) {
      let merged = false;
      for (const bf of branchFrames) {
        if (bf && bf.getHelper(name)) {
          merged = true;
          break;
        }
      }
      targetFrame.helpers.set(name, merged);
    }
    targetFrame = targetFrame.parent;
    branchFrames = branchFrames.map((bf) => (bf ? bf.parent : null));
  }
}

function collectPatternIdentifiers(pattern, out = []) {
  if (!pattern || typeof pattern !== 'object') return out;
  switch (pattern.type) {
    case 'Identifier':
      out.push(pattern.name);
      break;
    case 'RestElement':
      collectPatternIdentifiers(pattern.argument, out);
      break;
    case 'AssignmentPattern':
      collectPatternIdentifiers(pattern.left, out);
      break;
    case 'TSParameterProperty':
      collectPatternIdentifiers(pattern.parameter, out);
      break;
    case 'ArrayPattern':
      for (const el of pattern.elements || []) {
        if (el) collectPatternIdentifiers(el, out);
      }
      break;
    case 'ObjectPattern':
      for (const prop of pattern.properties || []) {
        if (prop.type === 'RestElement') collectPatternIdentifiers(prop.argument, out);
        else collectPatternIdentifiers(prop.value, out);
      }
      break;
    default:
      break;
  }
  return out;
}

function isFunctionLike(node) {
  return (
    node &&
    (node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression')
  );
}

function isPostgrestBuilderExpr(node, env, code) {
  const expr = unwrapExpr(node);
  if (!expr) return false;

  if (expr.type === 'Identifier') {
    return env.getVar(expr.name);
  }

  if (expr.type === 'ConditionalExpression') {
    return (
      isPostgrestBuilderExpr(expr.consequent, env, code) ||
      isPostgrestBuilderExpr(expr.alternate, env, code)
    );
  }

  if (expr.type === 'LogicalExpression') {
    if (expr.operator === '&&') {
      return isPostgrestBuilderExpr(expr.right, env, code);
    }
    return (
      isPostgrestBuilderExpr(expr.left, env, code) ||
      isPostgrestBuilderExpr(expr.right, env, code)
    );
  }

  if (expr.type === 'SequenceExpression') {
    const last = expr.expressions?.[expr.expressions.length - 1];
    return isPostgrestBuilderExpr(last, env, code);
  }

  if (expr.type === 'AssignmentExpression') {
    return isPostgrestBuilderExpr(expr.right, env, code);
  }

  if (expr.type === 'AwaitExpression') {
    return false;
  }

  if (expr.type === 'CallExpression' || expr.type === 'OptionalCallExpression') {
    const callee = unwrapExpr(expr.callee);
    if (!callee) return false;

    if (callee.type === 'Identifier') {
      return env.getHelper(callee.name);
    }

    if (callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression') {
      return false;
    }

    const method = memberPropName(callee);
    if (!method) return false;

    // Calling .then(), .catch(), or .finally() produces a real Promise.
    if (method === 'then' || method === 'catch' || method === 'finally') {
      return false;
    }

    const receiver = unwrapExpr(callee.object);
    if (!receiver) return false;

    // Promise.resolve(builder) / Promise.all(...) produce real Promises.
    if (receiver.type === 'Identifier' && receiver.name === 'Promise') {
      return false;
    }

    if (isStorageOrAuthAccess(receiver, code)) {
      return false;
    }

    if (method === 'from') {
      if (receiver.type === 'Identifier' && NON_SUPABASE_FROM_RECEIVERS.has(receiver.name)) {
        return false;
      }
      return true;
    }

    if (method === 'rpc') {
      return true;
    }

    if (POSTGREST_BUILDER_METHODS.has(method)) {
      return isPostgrestBuilderExpr(receiver, env, code);
    }

    return false;
  }

  return false;
}

function collectBlockHelperDefs(stmts) {
  const defs = [];
  for (const rawStmt of stmts || []) {
    const stmt =
      rawStmt?.type === 'ExportNamedDeclaration' || rawStmt?.type === 'ExportDefaultDeclaration'
        ? rawStmt.declaration
        : rawStmt;
    if (!stmt) continue;
    if (stmt.type === 'FunctionDeclaration' && stmt.id?.type === 'Identifier') {
      defs.push({ name: stmt.id.name, fn: stmt });
    } else if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations || []) {
        const init = unwrapExpr(decl.init);
        if (decl.id?.type === 'Identifier' && isFunctionLike(init)) {
          defs.push({ name: decl.id.name, fn: init });
        }
      }
    }
  }
  return defs;
}

function doesFunctionReturnBuilder(fnNode, outerEnv, code, seenFns = new Set()) {
  if (!fnNode || fnNode.async || fnNode.generator) return false;
  if (seenFns.has(fnNode)) return false;
  seenFns.add(fnNode);

  const fnEnv = outerEnv.child();
  for (const param of fnNode.params || []) {
    for (const name of collectPatternIdentifiers(param)) {
      fnEnv.declareVar(name, false);
      fnEnv.declareHelper(name, false);
    }
  }

  if (fnNode.body && fnNode.body.type !== 'BlockStatement') {
    const result = isPostgrestBuilderExpr(fnNode.body, fnEnv, code);
    seenFns.delete(fnNode);
    return result;
  }

  let returnsBuilder = false;
  const dryState = {
    code,
    filename: '',
    violations: null,
    seenStarts: null,
    seenFns,
    onReturn: (arg, env) => {
      if (arg && isPostgrestBuilderExpr(arg, env, code)) {
        returnsBuilder = true;
      }
    },
  };

  if (fnNode.body?.body) {
    visitStatementList(fnNode.body.body, fnEnv, dryState);
  }
  seenFns.delete(fnNode);
  return returnsBuilder;
}

function registerBlockHelpers(stmts, env, state) {
  const defs = collectBlockHelperDefs(stmts);
  if (defs.length === 0) return;

  for (const { name } of defs) {
    if (!env.helpers.has(name)) {
      env.declareHelper(name, false);
    }
  }

  // Fixpoint over non-async helpers in this block so helper B calling helper A
  // (in any declaration order) propagates builder return status cleanly.
  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;
    for (const { name, fn } of defs) {
      if (fn.async || fn.generator) {
        if (env.helpers.get(name) !== false) {
          env.declareHelper(name, false);
          changed = true;
        }
        continue;
      }
      const returnsBuilder = doesFunctionReturnBuilder(fn, env, state.code, state.seenFns);
      if (returnsBuilder && env.helpers.get(name) !== true) {
        env.declareHelper(name, true);
        changed = true;
      }
    }
    if (!changed) break;
  }
}

function visitStatementList(stmts, env, state) {
  registerBlockHelpers(stmts, env, state);
  for (const stmt of stmts || []) {
    visitNode(stmt, env, state);
  }
}

function visitGenericChildren(node, env, state) {
  for (const key of Object.keys(node)) {
    if (SKIP_AST_KEYS.has(key)) continue;
    const val = node[key];
    if (!val || typeof val !== 'object') continue;
    if (Array.isArray(val)) {
      for (const item of val) {
        if (item && typeof item === 'object' && typeof item.type === 'string') {
          visitNode(item, env, state);
        }
      }
    } else if (typeof val.type === 'string') {
      visitNode(val, env, state);
    }
  }
}

function visitFunctionBody(fnNode, outerEnv, state) {
  // In dry-run return analysis, do NOT descend into nested function bodies
  // (their returns belong to the nested function, not the enclosing helper).
  if (state.onReturn) return;

  const fnEnv = outerEnv.child();
  for (const param of fnNode.params || []) {
    visitNode(param, fnEnv, state);
    for (const name of collectPatternIdentifiers(param)) {
      fnEnv.declareVar(name, false);
      fnEnv.declareHelper(name, false);
    }
  }
  if (fnNode.body) {
    if (fnNode.body.type === 'BlockStatement') {
      visitStatementList(fnNode.body.body, fnEnv, state);
    } else {
      visitNode(fnNode.body, fnEnv, state);
    }
  }
}

function visitNode(node, env, state) {
  if (!node || typeof node !== 'object' || typeof node.type !== 'string') return;

  switch (node.type) {
    case 'Program':
      visitStatementList(node.body, env, state);
      return;

    case 'BlockStatement':
      visitStatementList(node.body, env.child(), state);
      return;

    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
    case 'ObjectMethod':
    case 'ClassMethod':
    case 'ClassPrivateMethod':
      visitFunctionBody(node, env, state);
      return;

    case 'ReturnStatement':
      if (node.argument) {
        visitNode(node.argument, env, state);
        if (state.onReturn) {
          state.onReturn(node.argument, env);
        }
      }
      return;

    case 'VariableDeclaration':
      for (const decl of node.declarations || []) {
        visitNode(decl, env, state);
      }
      return;

    case 'VariableDeclarator': {
      if (node.init) {
        visitNode(node.init, env, state);
      }
      if (node.id?.type === 'Identifier') {
        const unwrappedInit = unwrapExpr(node.init);
        if (isFunctionLike(unwrappedInit)) {
          const returnsBuilder = doesFunctionReturnBuilder(unwrappedInit, env, state.code, state.seenFns);
          env.declareHelper(node.id.name, returnsBuilder);
          env.declareVar(node.id.name, false);
        } else {
          const isBuilder = node.init ? isPostgrestBuilderExpr(node.init, env, state.code) : false;
          env.declareVar(node.id.name, isBuilder);
        }
      } else {
        for (const name of collectPatternIdentifiers(node.id)) {
          env.declareVar(name, false);
        }
      }
      return;
    }

    case 'AssignmentExpression': {
      visitNode(node.right, env, state);
      if (node.left?.type !== 'Identifier') {
        visitNode(node.left, env, state);
        return;
      }
      const name = node.left.name;
      const unwrappedRight = unwrapExpr(node.right);
      if (isFunctionLike(unwrappedRight)) {
        const returnsBuilder = doesFunctionReturnBuilder(unwrappedRight, env, state.code, state.seenFns);
        env.assignHelper(name, returnsBuilder);
        env.assignVar(name, false);
        return;
      }
      const rightIsBuilder = isPostgrestBuilderExpr(node.right, env, state.code);
      if (node.operator === '||=' || node.operator === '??=') {
        env.assignVar(name, env.getVar(name) || rightIsBuilder);
      } else if (node.operator === '&&=') {
        env.assignVar(name, rightIsBuilder);
      } else {
        env.assignVar(name, rightIsBuilder);
      }
      return;
    }

    case 'IfStatement': {
      visitNode(node.test, env, state);
      const beforeEnv = env.cloneChain();
      const thenEnv = env.cloneChain();
      visitNode(node.consequent, thenEnv, state);
      if (node.alternate) {
        const elseEnv = beforeEnv.cloneChain();
        visitNode(node.alternate, elseEnv, state);
        mergeEnvChains(env, [thenEnv, elseEnv]);
      } else {
        mergeEnvChains(env, [beforeEnv, thenEnv]);
      }
      return;
    }

    case 'SwitchStatement': {
      visitNode(node.discriminant, env, state);
      const beforeEnv = env.cloneChain();
      const branchEnvs = [];
      let hasDefault = false;
      let rollingEnv = beforeEnv.cloneChain();
      for (const c of node.cases || []) {
        if (!c.test) hasDefault = true;
        else visitNode(c.test, rollingEnv, state);
        const caseEnv = rollingEnv.cloneChain();
        visitStatementList(c.consequent, caseEnv, state);
        branchEnvs.push(caseEnv);
        const endsWithBreak = (c.consequent || []).some(
          (s) => s.type === 'BreakStatement' || s.type === 'ReturnStatement' || s.type === 'ThrowStatement',
        );
        rollingEnv = endsWithBreak ? beforeEnv.cloneChain() : caseEnv.cloneChain();
      }
      if (!hasDefault) branchEnvs.push(beforeEnv);
      if (branchEnvs.length > 0) mergeEnvChains(env, branchEnvs);
      return;
    }

    case 'TryStatement': {
      const beforeTry = env.cloneChain();
      const tryEnv = env.cloneChain();
      visitNode(node.block, tryEnv, state);
      const exitBranches = [tryEnv];
      if (node.handler) {
        const catchEnv = beforeTry.cloneChain();
        mergeEnvChains(catchEnv, [beforeTry, tryEnv]);
        const scopedCatch = catchEnv.child();
        if (node.handler.param) {
          for (const name of collectPatternIdentifiers(node.handler.param)) {
            scopedCatch.declareVar(name, false);
          }
        }
        visitStatementList(node.handler.body?.body, scopedCatch, state);
        exitBranches.push(catchEnv);
      }
      mergeEnvChains(env, exitBranches);
      if (node.finalizer) {
        visitNode(node.finalizer, env, state);
      }
      return;
    }

    case 'ForStatement': {
      const loopEnv = env.child();
      if (node.init) visitNode(node.init, loopEnv, state);
      const beforeBody = loopEnv.cloneChain();
      for (let iter = 0; iter < 2; iter += 1) {
        if (node.test) visitNode(node.test, loopEnv, state);
        const bodyEnv = loopEnv.cloneChain();
        visitNode(node.body, bodyEnv, state);
        if (node.update) visitNode(node.update, bodyEnv, state);
        mergeEnvChains(loopEnv, [beforeBody, bodyEnv]);
      }
      mergeEnvChains(env, [loopEnv.parent]);
      return;
    }

    case 'ForInStatement':
    case 'ForOfStatement': {
      visitNode(node.right, env, state);
      const loopEnv = env.child();
      if (node.left?.type === 'VariableDeclaration') {
        for (const decl of node.left.declarations || []) {
          for (const name of collectPatternIdentifiers(decl.id)) {
            loopEnv.declareVar(name, false);
          }
        }
      }
      const beforeBody = loopEnv.cloneChain();
      for (let iter = 0; iter < 2; iter += 1) {
        const bodyEnv = loopEnv.cloneChain();
        visitNode(node.body, bodyEnv, state);
        mergeEnvChains(loopEnv, [beforeBody, bodyEnv]);
      }
      mergeEnvChains(env, [loopEnv.parent]);
      return;
    }

    case 'WhileStatement': {
      const beforeBody = env.cloneChain();
      for (let iter = 0; iter < 2; iter += 1) {
        visitNode(node.test, env, state);
        const bodyEnv = env.cloneChain();
        visitNode(node.body, bodyEnv, state);
        mergeEnvChains(env, [beforeBody, bodyEnv]);
      }
      return;
    }

    case 'DoWhileStatement': {
      for (let iter = 0; iter < 2; iter += 1) {
        visitNode(node.body, env, state);
        visitNode(node.test, env, state);
      }
      return;
    }

    case 'CallExpression':
    case 'OptionalCallExpression': {
      const callee = unwrapExpr(node.callee);
      if (
        state.violations &&
        callee &&
        (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression')
      ) {
        const terminator = memberPropName(callee);
        if (
          (terminator === 'catch' || terminator === 'finally') &&
          isPostgrestBuilderExpr(callee.object, env, state.code)
        ) {
          const key = node.start ?? `${callee.property?.loc?.start?.line}:${callee.property?.loc?.start?.column}`;
          if (!state.seenStarts.has(key)) {
            state.seenStarts.add(key);
            const line = callee.property?.loc?.start?.line ?? node.loc?.start?.line ?? 0;
            const snippet = state.code
              .slice(node.start, Math.min(node.end, node.start + 160))
              .replace(/\s+/g, ' ');
            state.violations.push({
              file: state.filename,
              line,
              terminator,
              snippet,
            });
          }
        }
      }
      visitNode(node.callee, env, state);
      for (const arg of node.arguments || []) {
        visitNode(arg, env, state);
      }
      return;
    }

    default:
      visitGenericChildren(node, env, state);
  }
}

export function findDirectSupabaseBuilderCatchCalls(code, filename = 'source.js') {
  const ast = parseSource(code, filename);
  if (!code.includes('catch') && !code.includes('finally')) return [];

  const violations = [];
  const state = {
    code,
    filename,
    violations,
    seenStarts: new Set(),
    seenFns: new Set(),
    onReturn: null,
  };
  visitNode(ast.program, new ScopeEnv(), state);
  return violations;
}

describe('no direct .catch() or .finally() on Supabase Postgrest query builders', () => {
  it('runtime proof: real @supabase/supabase-js Postgrest builders have .then() and lack .catch() and .finally()', () => {
    const sb = createClient(
      'https://example.supabase.co',
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.signature',
    );
    const builders = [
      ['from().select()', sb.from('commander_staff').select('id')],
      ['maybeSingle()', sb.from('commander_staff').select('id').eq('id', 'u1').maybeSingle()],
      ['single()', sb.from('commander_staff').select('id').eq('id', 'u1').single()],
      ['rpc()', sb.rpc('fn_example', { p_id: 'u1' })],
      ['upsert()', sb.from('commander_staff').upsert({ id: 'u1' })],
    ];
    for (const [label, builder] of builders) {
      expect(typeof builder.then, `${label} must implement .then`).toBe('function');
      expect(builder.catch, `${label} must NOT implement .catch`).toBeUndefined();
      expect(builder.finally, `${label} must NOT implement .finally`).toBeUndefined();
    }
  });

  it('AST detector catches direct chains, schema().from(), rpc(), variables, helpers, casts, logical/conditional exprs, optional chaining, and earlier violations before reassignment', () => {
    const badSamples = [
      // Direct chains across PostgREST v2 methods
      `async function f() { await supabase.from('commander_staff').select('*').eq('id', uid).catch(() => null); }`,
      `async function f() { await supabase.from('commander_staff').select('*').maybeSingle().catch(() => ({ data: null })); }`,
      `async function f() { await supabase.from('commander_staff').select('*').single().finally(() => done()); }`,
      `async function f() { await db.rpc('fn_rate_limit_hit', { p_id: '1' }).catch((e) => ({ data: null, error: e })); }`,
      `async function f() { await supabase.schema('public').from('commander_members').upsert({ id: 1 }).maybeSingle().finally(cleanup); }`,
      `async function f() { await supabase.from('logs').insert({ ok: true }).abortSignal(sig).throwOnError().catch(() => {}); }`,
      `async function f() { await supabase.from('items').delete().eq('id', 1).maxAffected(5).setHeader('x-a', '1').catch(() => {}); }`,
      // TypeScript casts and parenthesized expressions
      `async function f() { await (supabase.from('items').delete().eq('id', 1) as any).catch(() => {}); }`,
      `async function f() { await (supabase.from('items').select('*')!).finally(() => {}); }`,
      `async function f() { await (supabase.from('items').select('*') satisfies unknown).catch(() => {}); }`,
      // Optional chaining ?.catch() / ?.finally()
      `async function f() { await supabase.from('t').select('*')?.catch(() => null); }`,
      `async function f() { await supabase.from('t').select('*')?.finally(() => {}); }`,
      `async function f() { await supabase?.from('t')?.select('*')?.maybeSingle()?.catch?.(() => null); }`,
      // Variable-assigned builders & fixpoint re-chaining
      `async function f() { let q = supabase.from('items').select('*'); q = q.eq('active', true); await q.catch(() => ({ data: [] })); }`,
      `async function f() { const q1 = supabase.from('items').select('*'); const q2 = q1.order('id').limit(5); await q2.finally(done); }`,
      // Logical & conditional expressions
      `async function f() { await (cond ? supabase.from('a').select('*') : Promise.resolve(null)).catch(() => null); }`,
      `async function f() { await (fallback || supabase.from('a').select('*')).catch(() => null); }`,
      `async function f() { await (ready && supabase.from('a').select('*'))?.catch(() => null); }`,
      `async function f() { await (supabase.from('a').select('*') ?? fallback).finally(done); }`,
      // Non-async helper functions returning builders (declaration, arrow, and helper-calling-helper)
      `function buildQ(sb) { return sb.from('commander_members').select('*'); } async function f() { await buildQ(supabase).eq('id', 1).catch(() => null); }`,
      `const buildQ = (sb) => sb.rpc('fn_x', {}); async function f() { await buildQ(supabase).finally(done); }`,
      `async function f() { await getWrapped(supabase).catch(() => null); } function getBase(sb) { return sb.from('t').select('*'); } const getWrapped = (sb) => getBase(sb).maybeSingle();`,
      // Conditional reassignment does NOT hide the builder branch
      `async function f(wrap) { let q = supabase.from('t').select('*'); if (wrap) { q = Promise.resolve(q); } await q.catch(() => null); }`,
    ];

    for (const sample of badSamples) {
      const hits = findDirectSupabaseBuilderCatchCalls(sample, 'sample.ts');
      expect(hits.length, `expected detector to flag: ${sample}`).toBe(1);
    }

    // Critical flow-sensitivity check: a later reassignment to a real Promise MUST NOT
    // erase an earlier .catch() violation on the same variable name.
    const earlierViolationThenReassign = [
      `async function f() {`,
      `  let q = supabase.from('commander_members').select('*');`,
      `  await q.catch(() => null);`,
      `  q = Promise.resolve(q);`,
      `  await q.catch(() => null);`,
      `}`,
    ].join('\n');
    const flowHits = findDirectSupabaseBuilderCatchCalls(earlierViolationThenReassign, 'flow.ts');
    expect(flowHits).toHaveLength(1);
    expect(flowHits[0].line).toBe(3);
  });

  it('AST detector allowlists real Promises, storage/auth APIs, async helpers, and non-Supabase receivers', () => {
    const goodSamples = [
      `async function f() { await db.rpc('fn_rate_limit_hit', {}).then((r) => r, (err) => ({ data: null, error: err })); }`,
      `async function f() { await Promise.resolve(supabase.from('t').select('*')).catch(() => ({ data: [] })); }`,
      `async function f() { try { await supabase.rpc('exec_sql', { sql: 'SELECT 1' }); } catch {} }`,
      `async function f() { await supabase.from('t').select('*').then((r) => r).catch(() => null); }`,
      `async function f() { await supabase.from('t').select('*').then((r) => r).finally(() => {}); }`,
      `async function f() { let q = supabase.from('t').select('*'); q = Promise.resolve(q); await q.catch(() => null); }`,
      `async function f() { let q = supabase.from('t').select('*'); q = q.then((r) => r); await q.finally(done); }`,
      `async function f() { await supabase.storage.from('avatars').download('a.png').catch(() => null); }`,
      `async function f() { await supabase.storage.from('avatars').upload('a.png', buf).finally(done); }`,
      `async function f() { await supabase.auth.getUser(token).catch(() => null); }`,
      `async function f() { await supabase.auth.signInWithPassword({ email, password }).finally(done); }`,
      `async function f() { await fetch('/api/health').catch(() => null); }`,
      `async function f(registration) { await registration.update().catch(() => {}); }`,
      `async function f(router) { await router.push('/commander/dashboard').catch(() => {}); }`,
      `async function f() { await Promise.all([supabase.from('a').select('*')]).catch(() => []); }`,
      `Array.from(items).filter(Boolean);`,
      `Buffer.from('abc', 'utf8');`,
      // Async helper wraps builder in a real native Promise
      `async function fetchRow(sb) { return sb.from('t').select('*').maybeSingle(); } async function f() { await fetchRow(supabase).catch(() => null); }`,
      `const fetchRow = async (sb) => sb.rpc('fn_x', {}); async function f() { await fetchRow(supabase).finally(done); }`,
      // Separate scopes reusing the same variable name do not leak across functions
      `function f1() { const q = supabase.from('t').select('*'); return q; } async function f2() { const q = fetch('/api/health'); await q.catch(() => null); }`,
    ];

    for (const sample of goodSamples) {
      const hits = findDirectSupabaseBuilderCatchCalls(sample, 'safe.ts');
      expect(hits, `unexpected false positive on: ${sample}`).toEqual([]);
    }
  });

  it('scans pages/, src/, vendor/, scripts/, and middleware.ts with 0 parse errors and 0 direct builder .catch()/.finally() violations', () => {
    const files = collectSourceFiles();
    expect(files.length).toBeGreaterThan(200);
    expect(files.some((f) => relative(ROOT, f) === 'middleware.ts')).toBe(true);

    const parseErrors = [];
    const violations = [];

    for (const file of files) {
      const rel = relative(ROOT, file);
      const code = readFileSync(file, 'utf8');
      try {
        const hits = findDirectSupabaseBuilderCatchCalls(code, rel);
        violations.push(...hits);
      } catch (err) {
        parseErrors.push(`${rel}: ${err.message}`);
      }
    }

    expect(parseErrors, `Parse errors:\n${parseErrors.join('\n')}`).toEqual([]);
    expect(
      violations,
      violations.map((v) => `${v.file}:${v.line} (.${v.terminator}): ${v.snippet}`).join('\n'),
    ).toEqual([]);
  });

  it('memoryDb test harness and promiseLike() return strict PromiseLike objects (no .catch or .finally)', async () => {
    const pl = promiseLike({ data: { id: 1 }, error: null });
    expect(typeof pl.then).toBe('function');
    expect(pl.catch).toBeUndefined();
    expect(pl.finally).toBeUndefined();
    expect(await pl).toEqual({ data: { id: 1 }, error: null });

    const db = createMemoryDb({
      commander_venue_settings: [
        { venue_id: 42, security_gate_enabled: false },
        { venue_id: 99, security_gate_enabled: true },
      ],
    });

    const maybe = db.client
      .from('commander_venue_settings')
      .select('security_gate_enabled')
      .eq('venue_id', 42)
      .maybeSingle();
    expect(typeof maybe.then).toBe('function');
    expect(maybe.catch).toBeUndefined();
    expect(maybe.finally).toBeUndefined();
    expect((await maybe).data).toEqual({ venue_id: 42, security_gate_enabled: false });

    const singleOne = db.client
      .from('commander_venue_settings')
      .select('security_gate_enabled')
      .eq('venue_id', 42)
      .single();
    expect(typeof singleOne.then).toBe('function');
    expect(singleOne.catch).toBeUndefined();
    expect(singleOne.finally).toBeUndefined();
    expect(await singleOne).toEqual({ data: { venue_id: 42, security_gate_enabled: false }, error: null });

    const singleZero = await db.client
      .from('commander_venue_settings')
      .select('security_gate_enabled')
      .eq('venue_id', 777)
      .single();
    expect(singleZero.data).toBeNull();
    expect(singleZero.error?.code).toBe('PGRST116');

    const singleMany = await db.client
      .from('commander_venue_settings')
      .select('security_gate_enabled')
      .single();
    expect(singleMany.data).toBeNull();
    expect(singleMany.error?.code).toBe('PGRST116');

    const rpcRes = db.client.rpc('fn_noop', {});
    expect(typeof rpcRes.then).toBe('function');
    expect(rpcRes.catch).toBeUndefined();
    expect(rpcRes.finally).toBeUndefined();
    expect(await rpcRes).toEqual({ data: null, error: null });
  });
});
