// Run the same schedule fixture as psql, in a private single-user PostgreSQL backend.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const scratch = process.env.TMPDIR || process.env.RUNNER_TEMP;
assert.ok(scratch, 'Set TMPDIR to a task-owned directory');
const bin = process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
const fixturePath = resolve('tests/fixtures/tournament-schedule.sql');
const fixture = readFileSync(fixturePath, 'utf8').replace(/^\\ir (.+)$/m, (_, path) => readFileSync(resolve(dirname(fixturePath), path), 'utf8'));
const data = mkdtempSync(join(scratch, 'schedule-pg-'));
try {
  execFileSync(join(bin,'initdb'), ['-D',data,'-U','postgres','-A','trust','--no-locale','--no-sync','--encoding=UTF8'], { stdio: 'pipe' });
  const sql = fixture.replace(/\n(?:[ \t]*\n)+/g,'\n') + "\nSELECT 'tournament_schedule_verified' AS result;\n\n";
  const output = execFileSync(join(bin,'postgres'), ['--single','-j','-D',data,'postgres'], { input: sql, encoding: 'utf8' });
  assert.match(output, /result = "tournament_schedule_verified"/);
  console.log('Tournament schedule PostgreSQL fixture passed.');
} finally {
  rmSync(data, { recursive: true, force: true });
}
