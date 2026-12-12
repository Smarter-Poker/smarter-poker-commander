/**
 * An in-memory Supabase fake that answers like PostgREST on this project:
 * every request returns AT MOST 1,000 rows whatever `.limit()` asks for
 * (max_rows). A route that asks once for 5,000 rows gets the first 1,000 and
 * nothing says so, which is the bug class the r3 sweep (2026-12-11) fixed in
 * the tax and compliance routes. Supports the builder calls those routes use.
 */
export const MAX_ROWS = 1000;

function cmp(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function matchAtom(row, c, o, x) {
  const w = row[c];
  const has = w !== null && w !== undefined;
  if (o === 'is') return x === 'null' || x === null ? !has : String(w) === String(x);
  if (o === 'eq') return String(w) === String(x);
  if (o === 'neq') return String(w) !== String(x);
  if (o === 'gte') return has && cmp(w, x) >= 0;
  if (o === 'gt') return has && cmp(w, x) > 0;
  if (o === 'lte') return has && cmp(w, x) <= 0;
  if (o === 'lt') return has && cmp(w, x) < 0;
  if (o === 'cs') {
    if (!Array.isArray(w)) return false;
    const raw = String(x).replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean);
    return raw.every((item) => w.map(String).includes(item));
  }
  return false;
}

function splitTopLevel(expr) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(expr.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = expr.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseOrTerm(term) {
  if (term.startsWith('and(') && term.endsWith(')')) {
    const inner = splitTopLevel(term.slice(4, -1)).map(parseOrTerm);
    return { kind: 'and', terms: inner };
  }
  const [c, o, ...rest] = term.split('.');
  return { kind: 'atom', c, o, x: rest.join('.') };
}

function evalOrTerm(row, node) {
  if (node.kind === 'and') return node.terms.every((t) => evalOrTerm(row, t));
  return matchAtom(row, node.c, node.o, node.x);
}

function matchLike(val, pattern, caseInsensitive = false) {
  if (val === null || val === undefined) return false;
  const escaped = String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
  return new RegExp(`^${escaped}$`, caseInsensitive ? 'i' : '').test(String(val));
}

export function createMaxRowsSupabase(tables = {}) {
  const requests = [];
  function from(table) {
    const filters = [];
    const orders = [];
    let limitVal = null;
    let single = false;
    let offset = 0;
    let update = null;
    let insertRows = null;
    let upsertCfg = null;
    let isDelete = false;
    const matches = (row) => filters.every(([op, col, val]) => {
      const v = row[col];
      const present = v !== null && v !== undefined;
      switch (op) {
        case 'eq': return String(v) === String(val);
        case 'neq': return String(v) !== String(val);
        case 'in': return val.map(String).includes(String(v));
        case 'gt': return present && cmp(v, val) > 0;
        case 'gte': return present && cmp(v, val) >= 0;
        case 'lt': return present && cmp(v, val) < 0;
        case 'lte': return present && cmp(v, val) <= 0;
        case 'is': return val === null ? !present : v === val;
        case 'like': return matchLike(v, val, false);
        case 'ilike': return matchLike(v, val, true);
        case 'contains': {
          if (val && typeof val === 'object' && !Array.isArray(val)) {
            if (!v || typeof v !== 'object') return false;
            return Object.entries(val).every(([k, ev]) => String(v[k]) === String(ev));
          }
          return Array.isArray(v) && Array.isArray(val) && val.every((x) => v.includes(x));
        }
        case 'not': {
          const [subOp, subVal] = val;
          if (subOp === 'in') {
            const list = Array.isArray(subVal)
              ? subVal.map(String)
              : String(subVal).replace(/^\(|\)$/g, '').split(',').map((s) => s.trim().replace(/^"|"$/g, ''));
            return !list.includes(String(v));
          }
          return !matchAtom(row, col, subOp, subVal);
        }
        case 'or': return val.some((node) => evalOrTerm(row, node));
        default: return true;
      }
    });
    const run = () => {
      if (!tables[table]) tables[table] = [];
      if (insertRows) {
        const list = (Array.isArray(insertRows) ? insertRows : [insertRows]).map((r, i) => ({
          id: r.id ?? `${table}-${tables[table].length + i + 1}`,
          ...r,
        }));
        tables[table].push(...list);
        requests.push({ table, insert: list.length, returned: list.length });
        if (single) return { data: list[0] ? { ...list[0] } : null, error: null };
        return { data: list.map((r) => ({ ...r })), error: null };
      }
      if (upsertCfg) {
        const list = Array.isArray(upsertCfg.rows) ? upsertCfg.rows : [upsertCfg.rows];
        const conflictCols = String(upsertCfg.onConflict || '').split(',').map((s) => s.trim()).filter(Boolean);
        for (const r of list) {
          const idx = conflictCols.length
            ? tables[table].findIndex((ex) => conflictCols.every((c) => String(ex[c]) === String(r[c])))
            : -1;
          if (idx >= 0) {
            tables[table][idx] = { ...tables[table][idx], ...r };
          } else {
            tables[table].push({ id: r.id ?? `${table}-${tables[table].length + 1}`, ...r });
          }
        }
        requests.push({ table, upsert: list.length, returned: list.length });
        if (single) return { data: list[0] ? { ...list[0] } : null, error: null };
        return { data: list.map((r) => ({ ...r })), error: null };
      }
      if (isDelete) {
        const kept = [];
        const removed = [];
        for (const r of tables[table]) {
          if (matches(r)) removed.push(r);
          else kept.push(r);
        }
        tables[table] = kept;
        requests.push({ table, delete: removed.length, returned: removed.length });
        if (single) return { data: removed[0] ? { ...removed[0] } : null, error: null };
        return { data: removed.map((r) => ({ ...r })), error: null };
      }
      if (update) {
        const hit = (tables[table] || []).filter(matches);
        hit.forEach((r) => Object.assign(r, update));
        requests.push({ table, update: { ...update }, filters: filters.map((f) => [...f]), returned: hit.length });
        if (single) return { data: hit[0] ? { ...hit[0] } : null, error: null };
        return { data: hit.map((r) => ({ ...r })), error: null };
      }
      let out = (tables[table] || []).filter(matches);
      for (const [col, asc] of [...orders].reverse()) {
        out = [...out].sort((a, b) => cmp(a[col], b[col]) * (asc ? 1 : -1));
      }
      out = out.slice(offset, offset + Math.min(limitVal ?? MAX_ROWS, MAX_ROWS));
      requests.push({ table, filters: filters.map((f) => [...f]), returned: out.length });
      if (single) return { data: out[0] ? { ...out[0] } : null, error: null };
      return { data: out.map((r) => ({ ...r })), error: null };
    };
    const q = {
      select() { return q; },
      insert(payload) { insertRows = payload; return q; },
      upsert(payload, opts = {}) { upsertCfg = { rows: payload, ...opts }; return q; },
      delete() { isDelete = true; return q; },
      update(payload) { update = { ...payload }; return q; },
      eq(c, v) { filters.push(['eq', c, v]); return q; },
      neq(c, v) { filters.push(['neq', c, v]); return q; },
      in(c, v) { filters.push(['in', c, v]); return q; },
      gt(c, v) { filters.push(['gt', c, v]); return q; },
      gte(c, v) { filters.push(['gte', c, v]); return q; },
      lt(c, v) { filters.push(['lt', c, v]); return q; },
      lte(c, v) { filters.push(['lte', c, v]); return q; },
      is(c, v) { filters.push(['is', c, v]); return q; },
      like(c, v) { filters.push(['like', c, v]); return q; },
      ilike(c, v) { filters.push(['ilike', c, v]); return q; },
      contains(c, v) { filters.push(['contains', c, v]); return q; },
      not(c, op, v) { filters.push(['not', c, [op, v]]); return q; },
      or(expr) {
        const terms = splitTopLevel(String(expr)).map(parseOrTerm);
        filters.push(['or', null, terms]);
        return q;
      },
      order(c, opts = {}) { orders.push([c, opts.ascending !== false]); return q; },
      limit(n) { limitVal = n; return q; },
      range(a, b) { offset = a; limitVal = b - a + 1; return q; },
      maybeSingle() { single = true; return Promise.resolve(run()); },
      single() { single = true; return Promise.resolve(run()); },
      then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
    };
    return q;
  }
  return { from, requests, tables };
}
