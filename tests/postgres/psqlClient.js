/**
 * The part of the Supabase client the cage routes use, answered by a real
 * PostgreSQL through psql as service_role. Rows come back as JSON, as
 * PostgREST returns them; errors carry their SQLSTATE as `code`.
 */
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ident = (name) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`unsupported identifier: ${name}`);
  return `"${name}"`;
};
// A list of plain texts is a text[] argument; any other list or object is JSON.
const argument = (v) => (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')
  ? `ARRAY[${v.map(literal).join(',')}]::text[]` : literal(v));
// The one embed the routes here ask for: the entry's player profile.
const embed = (name) => {
  const hit = name.match(/^profiles\s*\((.*)\)$/s);
  if (!hit) return null;
  const cols = hit[1].split(',').map((c) => `'${c.trim()}', p.${ident(c.trim())}`).join(', ');
  return `(SELECT json_build_object(${cols}) FROM public.profiles p WHERE p.id = player_id) AS profiles`;
};
const literal = (v) => (v === null || v === undefined ? 'NULL' : `'${String(typeof v === 'object' ? JSON.stringify(v) : v).replaceAll("'", "''")}'`);
const columnList = (cols) => cols.split(/,(?![^(]*\))/).map((c) => c.trim())
  .map((c) => (c === '*' ? '*' : embed(c) || ident(c))).join(', ');
const orTerm = (term) => {
  const [c, op, ...rest] = term.split('.');
  const sign = { eq: '=', neq: '<>' }[op];
  if (!sign) throw new Error(`unsupported or() term: ${term}`);
  return `${column(c)} ${sign} ${literal(rest.join('.'))}`;
};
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

// One psql stays open for the client's queries (a process for each made a run of
// the probe take seconds). Answers are cut by a marker on both outputs.
let session = null;
let turn = Promise.resolve();
let count = 0;
function open() {
  const child = spawn(process.env.CASHIER_PROBE_PSQL, ['-XAtq', '-v', 'VERBOSITY=verbose', '-U', 'postgres', '-h', process.env.CASHIER_PROBE_PGHOST]);
  const s = { child, out: '', err: '', wake: () => {}, ended: false };
  child.stdout.setEncoding('utf8').on('data', (d) => { s.out += d; s.wake(); });
  child.stderr.setEncoding('utf8').on('data', (d) => { s.err += d; s.wake(); });
  child.on('close', () => { s.ended = true; s.wake(); });
  child.stdin.write('SET standard_conforming_strings=on; SET ROLE service_role;\n');
  return s;
}
export function closePsql() { session?.child.stdin.end(); session = null; }

async function ask(query) {
  const s = session ||= open();
  const mark = `--done-${count += 1}--`;
  s.out = ''; s.err = '';
  await new Promise((resolve, reject) => {
    s.wake = () => {
      if (s.out.includes(`${mark}\n`) && s.err.includes(`${mark}\n`)) resolve();
      else if (s.ended) reject(new Error(`psql ended: ${s.err}`));
    };
    s.child.stdin.write(`${query};\n\\echo ${mark}\n\\warn ${mark}\n`);
  });
  return { out: s.out.slice(0, s.out.indexOf(mark)).trim(), err: s.err };
}

function answer(query) {
  const mine = turn.then(() => ask(query));
  turn = mine.catch(() => {});
  return mine.then(({ out, err }) => {
    const hit = err.match(/(?:ERROR|FATAL):\s+([0-9A-Z]{5}): (.*)/);
    if (hit) return { data: null, error: { code: hit[1], message: hit[2] } };
    if (/psql:|ERROR/.test(err)) throw new Error(err);
    return { data: out ? JSON.parse(out) : null, error: null };
  });
}

const setReturning = new Map();
function returnsSet(fn) {
  if (!setReturning.has(fn)) {
    setReturning.set(fn, answer(`SELECT to_json(coalesce(bool_or(p.proretset), false)) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ${literal(fn)}`)
      .then((r) => r.data === true));
  }
  return setReturning.get(fn);
}

export function psqlClient() {
  const from = (table) => {
    const q = { op: 'select', cols: '*', where: [], order: [], limit: '', offset: '', head: false };
    const b = {
      select(cols = '*', opts = {}) { if (q.op === 'select') q.cols = cols; q.head = opts.head === true; return b; },
      insert(row) { q.op = 'insert'; q.row = row; return b; },
      update(row) { q.op = 'update'; q.row = row; return b; },
      is(c, v) { q.where.push(`${column(c)} IS ${v === null ? 'NULL' : v === true ? 'TRUE' : 'FALSE'}`); return b; },
      in(c, list) { q.where.push(`${column(c)} IN (${list.map(literal).join(',')})`); return b; },
      order(c, { ascending = true } = {}) { q.order.push(`${column(c)} ${ascending ? 'ASC' : 'DESC'}`); return b; },
      limit(n) { q.limit = ` LIMIT ${Number(n)}`; return b; },
      range(from, to) { q.offset = ` OFFSET ${Number(from)}`; q.limit = ` LIMIT ${Number(to) - Number(from) + 1}`; return b; },
      or(expr) { q.where.push(`(${expr.split(',').map(orTerm).join(' OR ')})`); return b; },
      maybeSingle: () => ({
        then: (ok, bad) => exec().then((r) => {
          if (r.error) return r;
          if (r.data.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows' } };
          return { data: r.data[0] || null, error: null };
        }).then(ok, bad),
      }),
      then: (ok, bad) => exec().then(ok, bad),
    };
    for (const [method, op] of Object.entries({ eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'LIKE' })) {
      b[method] = (c, v) => { q.where.push(`${column(c)} ${op} ${literal(v)}`); return b; };
    }
    async function exec() {
      const t = `public.${ident(table)}`;
      const where = q.where.length ? ` WHERE ${q.where.join(' AND ')}` : '';
      const json = (inner) => `WITH r AS (${inner}) SELECT coalesce(json_agg(r), '[]') FROM r`;
      if (q.op === 'select') {
        const r = await answer(json(`SELECT ${columnList(q.cols)} FROM ${t}${where}${q.order.length ? ` ORDER BY ${q.order.join(', ')}` : ''}${q.limit}${q.offset}`));
        return r.error ? r : { data: q.head ? null : r.data, count: r.data.length, error: null };
      }
      const names = Object.keys(q.row);
      const typed = names.map((n) => `(jsonb_populate_record(NULL::${t}, ${literal(q.row)})).${ident(n)}`);
      if (q.op === 'insert') return answer(json(`INSERT INTO ${t} (${names.map(ident).join(',')}) SELECT ${typed.join(',')} RETURNING *`));
      return answer(json(`UPDATE ${t} SET ${names.map((n, i) => `${ident(n)}=${typed[i]}`).join(',')}${where} RETURNING *`));
    }
    return b;
  };
  // A function that returns a table answers a list, as PostgREST does
  // (commander_member_cashier_history, read by the nightly Title 31 check).
  const rpc = (fn, args = {}) => ({
    then: (ok, bad) => returnsSet(fn).then((set) => {
      const call = `public.${ident(fn)}(${Object.entries(args).map(([k, v]) => `${ident(k)} => ${argument(v)}`).join(', ')})`;
      return answer(set ? `SELECT coalesce(json_agg(r), '[]') FROM ${call} r` : `SELECT to_json(${call})`);
    }).then(ok, bad),
  });
  return { from, rpc, auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no account' } }) } };
}
