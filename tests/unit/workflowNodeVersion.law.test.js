/**
 * WORKFLOWS RUN ON SUPPORTED NODE >= 22 (2026-12-11)
 *
 * Why this exists: Node 20 reached end of life in April 2026, and Node 20's
 * bundled undici client also exhibited a connect-reset hang on the first HTTP
 * request of a process (seen in CI on #378 and fixed deterministically in #406,
 * while also affecting production probe workflows). Every GitHub Actions
 * workflow step that selects a Node.js version must pin Node 22 or newer so
 * EOL Node 20 never creeps back into CI or production probes.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WORKFLOWS_DIR = join(__dirname, '..', '..', '.github', 'workflows');
const MIN_NODE_MAJOR = 22;

function scanWorkflowNodeVersions() {
  const files = readdirSync(WORKFLOWS_DIR)
    .filter((f) => /\.ya?ml$/i.test(f))
    .sort();
  const entries = [];
  for (const file of files) {
    const lines = readFileSync(join(WORKFLOWS_DIR, file), 'utf8').split('\n');
    lines.forEach((line, idx) => {
      const match = line.match(/^\s*node-version:\s*['"]?([^'"#\s]+)['"]?/);
      if (!match) return;
      const raw = match[1];
      const majorMatch = raw.match(/^(\d+)/);
      entries.push({
        file: `.github/workflows/${file}`,
        line: idx + 1,
        raw,
        major: majorMatch ? Number(majorMatch[1]) : NaN,
      });
    });
  }
  return entries;
}

describe('GitHub Actions workflows run on supported Node.js (>= 22)', () => {
  const versions = scanWorkflowNodeVersions();

  it('finds setup-node node-version entries across workflows', () => {
    expect(versions.length).toBeGreaterThanOrEqual(8);
  });

  it('has zero EOL Node versions (< 22) in any workflow', () => {
    const invalid = versions.filter((v) => !Number.isFinite(v.major) || v.major < MIN_NODE_MAJOR);
    expect(
      invalid.map((v) => `${v.file}:${v.line} node-version=${v.raw}`),
      `Every workflow node-version must be >= ${MIN_NODE_MAJOR}`
    ).toEqual([]);
  });
});
