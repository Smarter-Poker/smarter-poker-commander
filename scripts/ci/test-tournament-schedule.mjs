// Run each psql fixture in a fresh single-user PostgreSQL cluster.
// The schema and service-role grants are isolated even between fixtures.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const scratch = process.env.TMPDIR || process.env.RUNNER_TEMP;
assert.ok(scratch, 'Set TMPDIR to a task-owned directory');
const bin = process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
for (const name of ['tournament-schedule', 'test-batch-retirement', 'director-live-floor']) {
  const fixturePath = resolve('tests/fixtures', name + '.sql');
  const fixture = readFileSync(fixturePath, 'utf8').replace(/^\\ir (.+)$/gm,
    (_, path) => readFileSync(resolve(dirname(fixturePath), path), 'utf8'));
  const data = mkdtempSync(join(scratch, 'fixture-pg-'));
  try {
    execFileSync(join(bin, 'initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--no-sync', '--encoding=UTF8'], { stdio: 'pipe' });
    const sql = fixture.replace(/\n(?:[ \t]*\n)+/g, '\n') + "\nSELECT 'fixture_verified' AS result;\n\n";
    const output = execFileSync(join(bin, 'postgres'), ['--single', '-j', '-D', data, 'postgres'], { input: sql, encoding: 'utf8' });
    assert.match(output, /result = "fixture_verified"/, name + ' PostgreSQL fixture did not finish');
    console.log(name + ' PostgreSQL fixture passed.');
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
}
