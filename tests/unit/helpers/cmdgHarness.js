/**
 * CMD-G (2026-12-10) additions to the handler harness.
 *
 * `routePath(rel)` resolves a route from the working tree or, with CMDG_PRE
 * set to a copy of the tree as it stood before this lane, from that copy:
 * that is how each cmdg test was shown to fail on the old route.
 *
 * `resetCmdg(seed)` is the CMD-E database and storage plus two things the
 * in-memory builder does not do and these routes depend on:
 *  - `ilike` as Postgres reads a pattern (`%` any text, `_` one character,
 *    a backslash makes the next character literal);
 *  - `select('a, b, c')` returns only the named columns (a select of `*` or
 *    one with embedded relations returns the whole row, as before).
 */
import { resetCmde } from './cmdeHarness';

export function routePath(rel) {
  const base = process.env.CMDG_PRE;
  return base ? `${base}/${rel}` : `../../${rel}`;
}

export function likeToRegExp(pattern) {
  let out = '';
  const s = String(pattern);
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) { i += 1; out += s[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
    if (c === '%') { out += '[\\s\\S]*'; continue; }
    if (c === '_') { out += '[\\s\\S]'; continue; }
    out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`, 'i');
}

const predicate = (test) => ({ map: () => ({ includes: (cell) => test(cell) }) });

export function resetCmdg(seed = {}) {
  const db = resetCmde(seed);
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    const baseOr = b.or;
    b.or = (expression) => {
      const filters = expression.split(',').map(part => /^(\w+)\.ilike\.(.+)$/.exec(part));
      if (filters.every(Boolean)) {
        const ids = (db.tables[name] || []).filter(row =>
          filters.some(([,field,pattern]) => likeToRegExp(pattern).test(row[field] || ''))
        ).map(row => row.id);
        return b.in('id', ids);
      }
      return baseOr.call(b, expression);
    };
    b.ilike = (col, pattern) => {
      const re = likeToRegExp(pattern);
      return b.in(col, predicate((cell) => cell !== 'null' && cell !== 'undefined' && re.test(cell)));
    };
    let columns = null;
    const baseSelect = b.select;
    b.select = (cols, opts) => {
      if (typeof cols === 'string' && !cols.includes('*') && !cols.includes('(')) {
        columns = cols.split(',').map((c) => c.trim()).filter(Boolean);
      }
      return baseSelect.call(b, cols, opts);
    };
    const pick = (row) => {
      if (!columns || !row || typeof row !== 'object') return row;
      const out = {};
      for (const c of columns) if (c in row) out[c] = row[c];
      return out;
    };
    const baseThen = b.then;
    b.then = (ok, bad) => baseThen.call(b, (res) => ok(res && Array.isArray(res.data) ? { ...res, data: res.data.map(pick) } : res), bad);
    const baseMaybe = b.maybeSingle;
    b.maybeSingle = () => ({
      then(ok, bad) {
        return Promise.resolve(baseMaybe.call(b)).then((res) => (res && res.data ? { ...res, data: pick(res.data) } : res)).then(ok, bad);
      },
    });
    return b;
  };
  return db;
}
