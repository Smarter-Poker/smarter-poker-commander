/**
 * The part of the Supabase client the cage routes use, answered by a real
 * PostgreSQL through psql as service_role. Rows come back as JSON, as
 * PostgREST returns them; errors carry their SQLSTATE as `code`.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ident = (name) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`unsupported identifier: ${name}`);
  return `"${name}"`;
};
const literal = (v) => (v === null || v === undefined ? 'NULL' : `'${String(typeof v === 'object' ? JSON.stringify(v) : v).replaceAll("'", "''")}'`);
const column = (name) => {
  const [base, key] = String(name).split('->>');
  return key ? `${ident(base)}->>${literal(key)}` : ident(base);
};

export async function sql(query, { role = 'postgres' } = {}) {
  const { stdout } = await run(process.env.CASHIER_PROBE_PSQL, [
    '-XAtq', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-U', 'postgres', '-h', process.env.CASHIER_PROBE_PGHOST,
    '-c', `SET standard_conforming_strings=on; SET ROLE ${role}; ${query}`,
  ]);
  return stdout.trim();
}

async function answer(query) {
  try {
    const out = await sql(query, { role: 'service_role' });
    return { data: out ? JSON.parse(out) : null, error: null };
  } catch (err) {
    const hit = String(err.stderr || '').match(/ERROR:\s+([0-9A-Z]{5}): (.*)/);
    if (!hit) throw err;
    return { data: null, error: { code: hit[1], message: hit[2] } };
  }
}

export function psqlClient() {
  const from = (table) => {
    const q = { op: 'select', cols: '*', where: [], order: [], limit: '', head: false };
    const b = {
      select(cols = '*', opts = {}) { if (q.op === 'select') q.cols = cols; q.head = opts.head === true; return b; },
      insert(row) { q.op = 'insert'; q.row = row; return b; },
      update(row) { q.op = 'update'; q.row = row; return b; },
      is(c, v) { q.where.push(`${column(c)} IS ${v === null ? 'NULL' : v === true ? 'TRUE' : 'FALSE'}`); return b; },
      in(c, list) { q.where.push(`${column(c)} IN (${list.map(literal).join(',')})`); return b; },
      order(c, { ascending = true } = {}) { q.order.push(`${column(c)} ${ascending ? 'ASC' : 'DESC'}`); return b; },
      limit(n) { q.limit = ` LIMIT ${Number(n)}`; return b; },
      maybeSingle: () => ({
        then: (ok, bad) => exec().then((r) => {
          if (r.error) return r;
          if (r.data.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows' } };
          return { data: r.data[0] || null, error: null };
        }).then(ok, bad),
      }),
      then: (ok, bad) => exec().then(ok, bad),
    };
    for (const [method, op] of Object.entries({ eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' })) {
      b[method] = (c, v) => { q.where.push(`${column(c)} ${op} ${literal(v)}`); return b; };
    }
    async function exec() {
      const t = `public.${ident(table)}`;
      const where = q.where.length ? ` WHERE ${q.where.join(' AND ')}` : '';
      const json = (inner) => `WITH r AS (${inner}) SELECT coalesce(json_agg(r), '[]') FROM r`;
      if (q.op === 'select') {
        const cols = q.cols.split(',').map((c) => (c.trim() === '*' ? '*' : ident(c.trim()))).join(', ');
        const r = await answer(json(`SELECT ${cols} FROM ${t}${where}${q.order.length ? ` ORDER BY ${q.order.join(', ')}` : ''}${q.limit}`));
        return r.error ? r : { data: q.head ? null : r.data, count: r.data.length, error: null };
      }
      const names = Object.keys(q.row);
      const typed = names.map((n) => `(jsonb_populate_record(NULL::${t}, ${literal(q.row)})).${ident(n)}`);
      if (q.op === 'insert') return answer(json(`INSERT INTO ${t} (${names.map(ident).join(',')}) SELECT ${typed.join(',')} RETURNING *`));
      return answer(json(`UPDATE ${t} SET ${names.map((n, i) => `${ident(n)}=${typed[i]}`).join(',')}${where} RETURNING *`));
    }
    return b;
  };
  const rpc = (fn, args = {}) => ({
    then: (ok, bad) => answer(`SELECT to_json(public.${ident(fn)}(${Object.entries(args).map(([k, v]) => `${ident(k)} => ${literal(v)}`).join(', ')}))`).then(ok, bad),
  });
  return { from, rpc, auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no account' } }) } };
}
