/**
 * Schema-Aware Vitest Supabase Mock Harness (2026-12-02)
 *
 * Loads `scripts/ci/commander-schema-manifest.json` (live PostgreSQL columns & RPC
 * signatures) and validates EVERY runtime `.from(table)` read/filter/order/write
 * and `.rpc(fn, args)` call.
 *
 * Why this exists:
 * Plain mocked Supabase clients accept any column name and return fake rows, which
 * allowed phantom-column bugs (`commander_members.user_id`, `commander_waitlist.updated_at`,
 * `commander_player_sessions.game_type`) to pass mocked unit tests while crashing
 * production with PostgreSQL 42703 (`column does not exist`).
 *
 * Unlike static AST/regex scans, this harness validates dynamically constructed
 * column lists, spread write payloads, and computed `.eq()` / `.order()` calls
 * at test runtime. Since 2026-12-23 writes are also held to the live NOT NULL
 * columns (23502) and CHECK values (23514), from commander-check-constraints.json.
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, '..', '..', 'scripts', 'ci', 'commander-schema-manifest.json');

const CONSTRAINTS = JSON.parse(readFileSync(join(__dirname, '..', '..', 'scripts', 'ci', 'commander-check-constraints.json'), 'utf8'));

let _cachedManifest = null;
export function loadCommanderSchemaManifest() {
  if (!_cachedManifest) {
    _cachedManifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  }
  return _cachedManifest;
}

export function parseSelectColumns(selectStr) {
  const normalized = String(selectStr || '').replace(/\s+/g, ' ').trim();
  if (!normalized || normalized === '*') return { topLevel: [], embedded: [] };
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of normalized) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());

  const topLevel = [];
  const embedded = [];
  for (const part of parts) {
    if (!part || part === '*') continue;
    if (part.includes('(')) {
      const m = part.match(/^([a-zA-Z0-9_]+)(?::[a-zA-Z0-9_!]+)?\s*\(([\s\S]*)\)$/);
      if (m) {
        const inner = parseSelectColumns(m[2]);
        embedded.push({ table: m[1], columns: inner.topLevel });
      }
      continue;
    }
    const col = part.includes(':') ? part.split(':').pop().trim() : part.trim();
    const bare = col.replace(/::.*$/, '').trim();
    if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(bare)) topLevel.push(bare);
  }
  return { topLevel, embedded };
}

function makePgError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export function validateTableColumn(manifest, table, col, context = 'query') {
  const cols = manifest.tables?.[table];
  if (!cols) return;
  if (!Object.prototype.hasOwnProperty.call(cols, col)) {
    throw makePgError('42703', `column ${table}.${col} does not exist (${context})`);
  }
}

export function validateWritePayload(manifest, table, payload, op = 'write') {
  const cols = manifest.tables?.[table];
  if (!cols || !payload) return;
  const rows = Array.isArray(payload) ? payload : [payload];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    for (const key of Object.keys(row)) {
      if (!Object.prototype.hasOwnProperty.call(cols, key)) {
        throw makePgError('42703', `column ${table}.${key} does not exist (${op})`);
      }
      const allowed = CONSTRAINTS.tables[table]?.[key];
      const value = row[key];
      if (allowed && value !== null && value !== undefined && !allowed.includes(value)) {
        throw makePgError('23514', `new row for relation "${table}" violates check constraint on "${key}" (${value})`);
      }
    }
    if (op === 'update') continue;
    for (const column of CONSTRAINTS.required[table] || []) {
      if (row[column] === null || row[column] === undefined) {
        throw makePgError('23502', `null value in column "${column}" of relation "${table}" violates not-null constraint`);
      }
    }
  }
}

/**
 * Create a schema-validating Supabase client mock for Vitest tests.
 *
 * @param {object} [opts]
 * @param {Record<string, any>} [opts.fixtures] - Map of table name -> default rows or resolver `(ctx) => ({ data, error })`
 * @param {Record<string, (args: object) => any>} [opts.rpcHandlers] - Map of RPC name -> result or fn
 * @param {'throw'|'return-error'} [opts.onViolation='throw'] - Throw 42703 immediately or resolve `{ data: null, error }`
 * @param {boolean} [opts.strictUnknownTable=true] - Fail when querying a table absent from the manifest
 * @param {object} [opts.manifest] - Optional custom manifest override (defaults to live commander-schema-manifest.json)
 */
export function createSchemaAwareSupabaseMock(opts = {}) {
  const manifest = opts.manifest || loadCommanderSchemaManifest();
  const fixtures = opts.fixtures || {};
  const rpcHandlers = opts.rpcHandlers || {};
  const onViolation = opts.onViolation || 'throw';
  const strictUnknownTable = opts.strictUnknownTable !== false;
  const recordedCalls = [];

  function handleViolation(err) {
    if (onViolation === 'return-error') return err;
    throw err;
  }

  function from(table) {
    let schemaError = null;
    if (strictUnknownTable && !manifest.tables?.[table]) {
      schemaError = handleViolation(makePgError('42P01', `relation "public.${table}" does not exist`));
    }

    const ctx = {
      table,
      op: 'select',
      select: '*',
      filters: [],
      orders: [],
      payload: null,
      single: false,
      maybeSingle: false,
      limitCount: null,
    };

    function guard(fn) {
      if (schemaError) return;
      try {
        fn();
      } catch (e) {
        schemaError = handleViolation(e);
      }
    }

    function execute() {
      recordedCalls.push({ ...ctx });
      if (schemaError) {
        return { data: null, error: { code: schemaError.code, message: schemaError.message } };
      }
      const fix = fixtures[table];
      if (typeof fix === 'function') return fix(ctx);
      if (fix !== undefined) {
        if (ctx.single || ctx.maybeSingle) {
          const row = Array.isArray(fix) ? (fix[0] ?? null) : fix;
          return { data: row, error: null };
        }
        return { data: Array.isArray(fix) ? fix : [fix], error: null, count: Array.isArray(fix) ? fix.length : 1 };
      }
      return { data: ctx.single || ctx.maybeSingle ? null : [], error: null, count: 0 };
    }

    const builder = {
      select(columns = '*') {
        ctx.select = columns;
        guard(() => {
          const parsed = parseSelectColumns(columns);
          for (const col of parsed.topLevel) {
            validateTableColumn(manifest, table, col, 'select');
          }
          for (const emb of parsed.embedded) {
            if (manifest.tables?.[emb.table]) {
              for (const col of emb.columns) {
                validateTableColumn(manifest, emb.table, col, `embedded select ${emb.table}`);
              }
            }
          }
        });
        return builder;
      },
      insert(payload) {
        ctx.op = 'insert';
        ctx.payload = payload;
        guard(() => validateWritePayload(manifest, table, payload, 'insert'));
        return builder;
      },
      update(payload) {
        ctx.op = 'update';
        ctx.payload = payload;
        guard(() => validateWritePayload(manifest, table, payload, 'update'));
        return builder;
      },
      upsert(payload) {
        ctx.op = 'upsert';
        ctx.payload = payload;
        guard(() => validateWritePayload(manifest, table, payload, 'upsert'));
        return builder;
      },
      delete() {
        ctx.op = 'delete';
        return builder;
      },
      order(col, options) {
        ctx.orders.push({ col, options });
        if (!options?.foreignTable && !options?.referencedTable) {
          guard(() => validateTableColumn(manifest, table, col, 'order'));
        }
        return builder;
      },
      or(expr) {
        ctx.filters.push({ op: 'or', expr });
        guard(() => {
          for (const pred of String(expr || '').split(',')) {
            const pm = pred.trim().match(/^([a-zA-Z_][a-zA-Z0-9_]*)\.(?:eq|neq|gt|gte|lt|lte|like|ilike|is|in|cs|cd|ov)\./);
            if (pm) validateTableColumn(manifest, table, pm[1], 'or');
          }
        });
        return builder;
      },
      limit(n) {
        ctx.limitCount = n;
        return builder;
      },
      range() {
        return builder;
      },
      abortSignal() {
        return builder;
      },
      single() {
        ctx.single = true;
        return Promise.resolve(execute());
      },
      maybeSingle() {
        ctx.maybeSingle = true;
        return Promise.resolve(execute());
      },
      then(resolve, reject) {
        return Promise.resolve(execute()).then(resolve, reject);
      },
    };

    for (const op of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'ilike', 'like', 'contains', 'overlaps']) {
      builder[op] = (col, val) => {
        ctx.filters.push({ op, col, val });
        guard(() => validateTableColumn(manifest, table, col, op));
        return builder;
      };
    }

    return builder;
  }

  async function rpc(fnName, params = {}) {
    const sig = manifest.rpcs?.[fnName];
    if (manifest.rpcs && Object.keys(manifest.rpcs).length > 0) {
      if (!sig) {
        const err = handleViolation(makePgError('42883', `function public.${fnName} does not exist`));
        return { data: null, error: { code: err.code, message: err.message } };
      }
      if (Array.isArray(sig.params) && params && typeof params === 'object') {
        const allowed = new Set(sig.params);
        for (const key of Object.keys(params)) {
          if (!allowed.has(key)) {
            const err = handleViolation(makePgError('42883', `function public.${fnName} has no parameter "${key}"`));
            return { data: null, error: { code: err.code, message: err.message } };
          }
        }
      }
    }
    recordedCalls.push({ op: 'rpc', fnName, params });
    const handler = rpcHandlers[fnName];
    if (typeof handler === 'function') return handler(params);
    if (handler !== undefined) return handler;
    return { data: null, error: null };
  }

  return {
    from,
    rpc,
    recordedCalls,
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
    },
  };
}
