// Pins the three outcomes of the ZAP gate. A gate that reads "no report" as
// "no findings" would pass every build it could not scan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateZapReport, EXIT_CLEAN, EXIT_HIGH, EXIT_UNKNOWN } from '../../scripts/security/zap-gate.mjs';

const GATE = fileURLToPath(new URL('../../scripts/security/zap-gate.mjs', import.meta.url));
const alert = (riskcode, name = 'Example') => ({
  alert: name,
  riskcode: String(riskcode),
  pluginid: '10003',
  count: '1',
  instances: [{ uri: 'http://localhost/x' }],
});
const report = (...alerts) => ({ site: [{ '@name': 'http://localhost', alerts }] });

test('a High alert fails the build', () => {
  const result = evaluateZapReport(report(alert(0), alert(3, 'Vulnerable JS Library')));
  assert.equal(result.exit, EXIT_HIGH);
  assert.equal(result.high[0].name, 'Vulnerable JS Library');
});

test('medium, low and informational alerts do not fail the build', () => {
  assert.equal(evaluateZapReport(report(alert(0), alert(1), alert(2))).exit, EXIT_CLEAN);
});

test('a report with no site is unknown, not clean', () => {
  assert.equal(evaluateZapReport({ site: [] }).exit, EXIT_UNKNOWN);
  assert.equal(evaluateZapReport({}).exit, EXIT_UNKNOWN);
  assert.equal(evaluateZapReport(null).exit, EXIT_UNKNOWN);
});

test('a scan that raised nothing reached nothing, so it is unknown', () => {
  assert.equal(evaluateZapReport(report()).exit, EXIT_UNKNOWN);
});

test('an unreadable risk code is unknown', () => {
  assert.equal(evaluateZapReport(report(alert('severe'))).exit, EXIT_UNKNOWN);
});

test('the three exit codes are distinct', () => {
  assert.equal(new Set([EXIT_CLEAN, EXIT_HIGH, EXIT_UNKNOWN]).size, 3);
});

test('the command line returns the same three codes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zap-gate-'));
  const run = (name, body) => {
    const file = join(dir, name);
    if (body !== undefined) writeFileSync(file, body);
    return spawnSync(process.execPath, [GATE, file]).status;
  };
  assert.equal(run('clean.json', JSON.stringify(report(alert(2)))), EXIT_CLEAN);
  assert.equal(run('high.json', JSON.stringify(report(alert(3)))), EXIT_HIGH);
  assert.equal(run('broken.json', '<html>'), EXIT_UNKNOWN);
  assert.equal(run('missing.json', undefined), EXIT_UNKNOWN);
});
