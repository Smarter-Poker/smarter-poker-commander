// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';

const lint = async (code) => {
  const eslint = new ESLint({ overrideConfigFile: 'eslint.undef.config.mjs' });
  const [result] = await eslint.lintText(code, { filePath: 'src/lib/commander/zzImportProbe.js' });
  return result.messages.map((m) => `${m.ruleId}: ${m.message}`);
};

describe('a name the other file no longer exports fails the required check (2026-12-24)', () => {
  it('in our own files, and through a shim over the shared package', async () => {
    expect(await lint("import { gone } from './apiShape';\nexport default gone;\n")).toEqual(["import/named: gone not found in './apiShape'"]);
    expect(await lint("import { gone } from './businessDate';\nexport default gone;\n")).toEqual(["import/named: gone not found in './businessDate'"]);
  }, 60000);

  it('and real names pass both ways', async () => {
    expect(await lint("import { asArray } from './apiShape';\nimport { addDaysToKey } from './businessDate';\nexport default [asArray, addDaysToKey];\n")).toEqual([]);
  }, 60000);
});
