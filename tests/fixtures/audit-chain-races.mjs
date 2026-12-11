// Concurrent inserts into one venue's audit chain (2026-12-11). Forty
// connections insert at once; the chain must come out 1..N with every link
// pointing at the one before it and verify as valid. Run by
// scripts/ci/test-audit-chain-and-export-purge.sh with PSQL_SOCKET set.
import { spawn } from 'node:child_process';

const pg = process.env.PG_BIN;
const host = process.env.PSQL_SOCKET;
const venue = 42;
const writers = 40;

function psql(sql) {
  return new Promise((resolve, reject) => {
    const p = spawn(`${pg}/psql`, ['-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-h', host, '-c', sql]);
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(err || `psql exited ${code}`))));
  });
}

await Promise.all(Array.from({ length: writers }, (_, i) => psql(
  `begin; insert into commander_audit_logs (venue_id, action, changes) values (${venue}, 'race', '{"n": ${i}}'); select pg_sleep(0.01); commit;`,
)));

const seqs = await psql(`select string_agg(chain_seq::text, ',' order by chain_seq) from commander_audit_logs where venue_id = ${venue}`);
const expected = Array.from({ length: writers }, (_, i) => String(i + 1)).join(',');
if (seqs !== expected) throw new Error(`chain sequence ${seqs} is not 1..${writers}`);
const verdict = await psql(`select valid::text || ' ' || checked from commander_verify_audit_chain(${venue})`);
if (verdict !== `true ${writers}`) throw new Error(`concurrent chain did not verify: ${verdict}`);
console.log(`Passed ${writers} concurrent writers: one unbroken chain.`);
