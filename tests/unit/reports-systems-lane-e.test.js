/**
 * Data Exports and Downloads (2026-12-11, Reports & Systems lane E).
 * Changelog: docs/changelog/2026-12-11-reports-and-systems.md
 *
 * Exports: every dataset frame carries rendered Commander artwork that exists
 * on disk, an expired or empty job is never offered as a download, and a
 * journal is never built from a missing summary.
 * Downloads: the release catalog carries each file's checksum and the release
 * notes, and the page leads with artwork from the Commander set.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assetSha256, releaseNotes, buildDesktopCatalog, isMobileUserAgent, platformFromUserAgent,
} from '../../src/lib/commander/desktopRelease';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const exportsSrc = read('pages/commander/exports.js');
const downloadsSrc = read('pages/commander/downloads.js');

const DL = 'https://github.com/Smarter-Poker/club-commander-desktop/releases/download';
const HEX = 'c0ffee11'.repeat(8);

describe('Data Exports page', () => {
  const block = exportsSrc.slice(exportsSrc.indexOf('export const EXPORT_TYPES'), exportsSrc.indexOf('];', exportsSrc.indexOf('export const EXPORT_TYPES')));
  const rows = [...block.matchAll(/value: '([a-z_0-9]+)'.*?art: '([a-z0-9-]+)'/g)].map((m) => ({ value: m[1], art: m[2] }));

  it('offers the eleven datasets the API accepts, each with its own artwork on disk', async () => {
    const { VALID_EXPORT_TYPES } = await import('../../pages/api/exports/index.js');
    expect(rows.map((r) => r.value).sort()).toEqual([...VALID_EXPORT_TYPES].sort());
    expect(new Set(rows.map((r) => r.art)).size).toBe(rows.length);
    for (const r of rows) {
      expect(existsSync(join(ROOT, 'public/images/commander/poker-tools', `${r.art}.webp`)), r.art).toBe(true);
    }
  });

  it('every other frame on the page names artwork that exists', () => {
    const arts = [...exportsSrc.matchAll(/<ExportArt art="([a-z0-9-]+)"/g)].map((m) => m[1]);
    const fallbacks = [...exportsSrc.matchAll(/\|\| '([a-z0-9-]+)'\} small/g)].map((m) => m[1]);
    expect(arts.length).toBeGreaterThanOrEqual(4);
    for (const art of [...arts, ...fallbacks]) {
      expect(existsSync(join(ROOT, 'public/images/commander/poker-tools', `${art}.webp`)), art).toBe(true);
    }
  });

  it('uses no line-icon glyph as a frame icon and no plaque set with baked labels', () => {
    expect(exportsSrc).not.toMatch(/\b(FileText|FileSpreadsheet|BookOpen|Database|Trophy|Users|BarChart3)\b/);
    expect(exportsSrc).not.toContain('/images/commander/icons/');
    expect(exportsSrc).not.toMatch(/—/);
    expect(exportsSrc).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it('downloads straight after creating, and classifies expired and empty jobs', () => {
    expect(exportsSrc).toMatch(/await saveExportFile\(createdJob\)/);
    expect(exportsSrc).toMatch(/expiresMs < nowMs\) return 'expired'/);
    expect(exportsSrc).toMatch(/row_count === 0\) return 'empty'/);
    expect(exportsSrc).toMatch(/state === 'completed' && \(\s*<(?:SatinButton|button)\b/);
    expect(exportsSrc).toMatch(/Number\(exp\.row_count\) >= EXPORT_ROW_CAP/);
  });

  it('the row cap it warns about is the one the processor applies', async () => {
    const api = read('pages/api/exports/index.js');
    const { EXPORT_ROW_LIMIT } = await import('../../src/lib/commander/pagedRead.js');
    const cap = Number(exportsSrc.match(/export const EXPORT_ROW_CAP = (\d+);/)[1]);
    expect(cap).toBe(EXPORT_ROW_LIMIT);
    expect(cap).toBe(250000);
    // Every source is read in pages to that ceiling; no single capped request remains.
    expect(api.match(/readAllPages\([^)]*\{ maxRows: EXPORT_ROW_LIMIT \}\)/g).length).toBeGreaterThanOrEqual(2);
    expect(api).not.toMatch(/\.limit\(10000\)/);
    expect(exportsSrc).toMatch(/exp\.row_limit_reached === true/);
  });

  it('refuses to build a journal or a snapshot from a missing source', () => {
    expect(exportsSrc).toMatch(/apiFailed\(null, closeJson\) \|\| !payload\.summary/);
    expect(exportsSrc).toMatch(/buildAccountingJournalLines\(summaryObj, \{ venueName \}\)\.length === 0/);
    expect(exportsSrc).toMatch(/Could Not Build Room Snapshot\. \$\{label\} Data Is Unavailable\./);
  });

  it('a tournament search looks through every completed tournament', () => {
    expect(exportsSrc).toMatch(/searching \|\| showAllTournaments \? matchingTournaments : matchingTournaments\.slice\(0, 6\)/);
  });
});

describe('Desktop release catalog', () => {
  it('reads a sha256 digest and nothing else as the checksum', () => {
    expect(assetSha256({ digest: `sha256:${HEX}` })).toBe(HEX);
    expect(assetSha256({ digest: `SHA256:${HEX.toUpperCase()}` })).toBe(HEX);
    expect(assetSha256({ digest: `sha512:${HEX}${HEX}` })).toBeNull();
    expect(assetSha256({ digest: 'sha256:short' })).toBeNull();
    expect(assetSha256({})).toBeNull();
    expect(assetSha256(null)).toBeNull();
  });

  it('carries release notes as bounded plain text', () => {
    expect(releaseNotes({ body: '  Faster Start.\r\nPrinting Fixes. ' })).toBe('Faster Start.\nPrinting Fixes.');
    expect(releaseNotes({ body: null })).toBe('');
    expect(releaseNotes({})).toBe('');
    const long = releaseNotes({ body: 'x'.repeat(9000) });
    expect(long.length).toBe(4003);
    expect(long.endsWith('...')).toBe(true);
  });

  it('puts the checksum on each download and the notes on the catalog', () => {
    const tag = 'v9.9.9';
    const name = 'Club-Commander-9.9.9-arm64.dmg';
    const catalog = buildDesktopCatalog({
      tag_name: tag, draft: false, prerelease: false, body: 'Notes Here',
      assets: [
        { name, size: 1000, state: 'uploaded', digest: `sha256:${HEX}`, browser_download_url: `${DL}/${tag}/${name}` },
        { name: 'Club-Commander-9.9.9-x64.dmg', size: 1000, state: 'uploaded', browser_download_url: `${DL}/${tag}/Club-Commander-9.9.9-x64.dmg` },
      ],
    });
    expect(catalog.notes).toBe('Notes Here');
    expect(catalog.platforms.mac.map((d) => [d.arch, d.sha256])).toEqual([['arm64', HEX], ['x64', null]]);
  });

  it('knows a phone or tablet from a computer', () => {
    expect(isMobileUserAgent('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe(true);
    expect(isMobileUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe(true);
    expect(isMobileUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe(false);
    expect(platformFromUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('mac');
  });
});

describe('Downloads page', () => {
  it('leads with the Commander emblem, not the retired banner or a hand-drawn mark', () => {
    expect(downloadsSrc).toContain('data-commander-desktop-emblem');
    expect(downloadsSrc).toContain('/poker-room.webp');
    expect(downloadsSrc).not.toContain('club-commander-logo');
    expect(downloadsSrc).not.toContain('desktop-mark');
    expect(existsSync(join(ROOT, 'public/images/commander/desktop-mark.svg'))).toBe(false);
    expect(existsSync(join(ROOT, 'public/images/commander/poker-tools/poker-room.webp'))).toBe(true);
  });

  it('every floor station frame names artwork that exists', () => {
    const tools = [...downloadsSrc.matchAll(/\$\{TOOL_ART\}\/([a-z0-9-]+\.webp)/g)].map((m) => `public/images/commander/poker-tools/${m[1]}`);
    const headers = [...downloadsSrc.matchAll(/\/images\/smarterdesign\/headers\/([a-z0-9-]+\.webp)/g)].map((m) => `public/images/smarterdesign/headers/${m[1]}`);
    expect(tools.length).toBeGreaterThanOrEqual(6);
    for (const file of [...tools, ...headers]) expect(existsSync(join(ROOT, file)), file).toBe(true);
  });

  it('never guesses a Mac processor: Apple Silicon leads and the Intel build sits beside it', () => {
    expect(downloadsSrc).not.toMatch(/getHighEntropyValues|userAgentData/);
    expect(downloadsSrc).toMatch(/f\.kind === primary\.kind && f\.arch === 'x64'/);
    expect(downloadsSrc).toContain('data-desktop-intel');
  });

  it('shows the checksum, the notes and a stale release for what they are', () => {
    expect(downloadsSrc).toMatch(/primary\.sha256 &&/);
    expect(downloadsSrc).toMatch(/release\?\.notes/);
    expect(downloadsSrc).toMatch(/setStale\(Boolean\(body\.stale\)\)/);
    expect(downloadsSrc).toContain('data-desktop-release-stale');
  });

  it('honours reduced motion and prints no em dash or emoji', () => {
    const css = read('styles/CommanderDownloads.module.css');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none/);
    expect(read('styles/CommanderExports.module.css')).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    for (const src of [downloadsSrc, css]) {
      expect(src).not.toMatch(/—/);
      expect(src).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
