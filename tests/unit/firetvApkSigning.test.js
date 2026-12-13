import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
it('enforces native release signing boundaries with executable shell regressions', () => {
  const result = spawnSync(process.execPath, ['--test', resolve(process.cwd(), 'tests/integrity/firetv-apk-signing.test.mjs')], {encoding:'utf8'});
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
