/**
 * NO UNAUTHORIZED BABY BLUE IN CLUB COMMANDER (2026-12-12, owner direction)
 *
 * Every unauthorized baby blue / sky / cyan / ice blue across all Club Commander
 * pages, sub-pages, components, stylesheets and vendored shared files must use
 * the approved Add Player blue (#1054AE) for fills/borders/accents and frost
 * (#F2F7FF) for legible text on dark surfaces.
 *
 * Excluded: World Hub's approved global header skin (approvedHeaderSkin.js) and
 * legacy header rules in CommanderLayout.jsx.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..', '..');

const BANNED_BABY_BLUE = /#(?:3A8FC0|86DAFF|22D3EE|38BDF8|5AA9FF|1981EC|60A5FA|93C5FD|7DD3FC|00D4FF|06B6D4|3B82F6|56BDFF|4AC8FF|3AAEF2|52C9FF|00AEFF|0EA5E9|0284C7|65D6FF|9EE3FF|A6E3FF|94DEFF|83D4FF|40C7FF|8FCFFF|A8DEFB|B4DFF4|00B4FF|45CEFF|009CFF|0AB2FF|8BDFFF|44CAFF|39C4FF|009FF3|18B8FF|7ED3FF|9EE4FF|80DFFF|72B9F4|3AA5FF|9FE2FF|49B1FF|2B97FF|1E8FFF|3D93E0|BFE6FF|79DCFF|74D6FF|8BDEFF|79D4FF|2387C3|9BDCFF|1F8FFF|8CEFFF|82F1FF|7CC4FF|168EFF)(?![0-9A-F])|rgba?\(\s*(?:34,\s*211,\s*238|90,\s*169,\s*255|134,\s*218,\s*255|25,\s*129,\s*236|56,\s*189,\s*248|58,\s*143,\s*192|0,\s*212,\s*255)\b|\b(?:bg|text|border|from|to|via|ring)-(?:cyan|sky)-\d{2,3}\b/i;

const SKIP_FILES = new Set([
  'src/components/commander/shared/approvedHeaderSkin.js',
  'src/components/commander/shared/ApprovedWorldHubHeader.jsx',
  'src/components/commander/dashboard/CobaltDashboardHeader.module.css',
]);

function scan(dir, out = []) {
  for (const name of readdirSync(join(ROOT, dir))) {
    if (name === 'node_modules' || name === '.next' || name === '.git') continue;
    const rel = join(dir, name);
    const full = join(ROOT, rel);
    if (statSync(full).isDirectory()) scan(rel, out);
    else if (/\.(jsx?|tsx?|css|mjs)$/.test(name) && !SKIP_FILES.has(rel)) {
      readFileSync(full, 'utf8').split('\n').forEach((line, idx) => {
        if (/cmd-approved-header|cmd-clubbuttons|approved-global-header|sp-header-/.test(line)) return;
        if (/^\s*\*\s*@param\b/.test(line)) return;
        if (BANNED_BABY_BLUE.test(line)) out.push(`${rel}:${idx + 1}: ${line.trim().slice(0, 100)}`);
      });
    }
  }
  return out;
}

describe('no unauthorized baby blue in Club Commander', () => {
  it('pages/, src/, styles/, and vendor/commander-shared/src/ contain zero baby blues', () => {
    const hits = [
      ...scan('pages'),
      ...scan('src'),
      ...scan('styles'),
      ...scan('vendor/commander-shared/src'),
    ];
    expect(hits, `Unauthorized baby blue remaining:\n${hits.slice(0, 30).join('\n')}`).toEqual([]);
  });
});
