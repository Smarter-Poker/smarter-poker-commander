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

export function createMaxRowsSupabase(tables = {}) {
  const requests = [];
  function from(table) {
    const filters = [];
    const orders = [];
    let limitVal = null;
    let single = false;
    let offset = 0;
    let update = null;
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
        case 'or': return val.some(([c, o, x]) => {
          const w = row[c];
          const has = w !== null && w !== undefined;
          if (o === 'is') return x === 'null' ? !has : String(w) === x;
          if (o === 'eq') return String(w) === x;
          if (o === 'gte') return has && cmp(w, x) >= 0;
          if (o === 'gt') return has && cmp(w, x) > 0;
          if (o === 'lte') return has && cmp(w, x) <= 0;
          if (o === 'lt') return has && cmp(w, x) < 0;
          return false;
        });
        default: return true;
      }
    });
    const run = () => {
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
      update(payload) { update = { ...payload }; return q; },
      eq(c, v) { filters.push(['eq', c, v]); return q; },
      neq(c, v) { filters.push(['neq', c, v]); return q; },
      in(c, v) { filters.push(['in', c, v]); return q; },
      gt(c, v) { filters.push(['gt', c, v]); return q; },
      gte(c, v) { filters.push(['gte', c, v]); return q; },
      lt(c, v) { filters.push(['lt', c, v]); return q; },
      lte(c, v) { filters.push(['lte', c, v]); return q; },
      is(c, v) { filters.push(['is', c, v]); return q; },
      // Flat `a.op.value,b.op.value` lists only (what the routes use).
      or(expr) {
        const terms = String(expr).split(',').map((t) => {
          const [c, o, ...rest] = t.split('.');
          return [c, o, rest.join('.')];
        });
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
