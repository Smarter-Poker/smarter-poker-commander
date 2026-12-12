/**
 * GLOBAL HEADER DRIFT & PERFORMANCE LAW (2026-12-12)
 *
 * Guarantees Club Commander's World Hub global header stays byte-identical
 * to the verified manifest (docs/global-header-manifest.json), keeps its
 * static CSS out of JS bundles (styles/approved-global-header.css), and
 * preserves exact World Hub geometry so First-Paint CLS stays zero.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');

describe('World Hub global header parity, checksums, and CSS extraction', () => {
  it('every global-header asset matches its SHA-256 checksum and byte length in docs/global-header-manifest.json', () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'docs/global-header-manifest.json'), 'utf8'));
    for (const [file, meta] of Object.entries(manifest.assets)) {
      const buf = readFileSync(join(ROOT, 'public/images/global-header', file));
      const sha256 = createHash('sha256').update(buf).digest('hex');
      expect(buf.length, `${file} byte count`).toBe(meta.bytes);
      expect(sha256, `${file} sha256`).toBe(meta.sha256);
      if (meta.hashPrefix) {
        expect(sha256.startsWith(meta.hashPrefix), `${file} content-hash prefix`).toBe(true);
      }
    }
  });

  it('keeps static header CSS in styles/approved-global-header.css (not inlined into First-Load JS)', () => {
    const skinJs = readFileSync(join(ROOT, 'src/components/commander/shared/approvedHeaderSkin.js'), 'utf8');
    const barJsx = readFileSync(join(ROOT, 'src/components/commander/shared/ApprovedWorldHubHeader.jsx'), 'utf8');
    const css = readFileSync(join(ROOT, 'styles/approved-global-header.css'), 'utf8');
    const appJs = readFileSync(join(ROOT, 'pages/_app.js'), 'utf8');

    expect(skinJs.length).toBeLessThan(3000);
    expect(barJsx).not.toMatch(/dangerouslySetInnerHTML/);
    expect(appJs).toMatch(/import '\.\.\/styles\/approved-global-header\.css'/);
    expect(css).toContain('--approved-header-surface-height: clamp(58px, 10.2vw, 168px)');
    expect(css).toContain('--app-header-height: var(--approved-header-surface-height)');
    expect(css).toContain('background-size: 266.666667% 266.666667%');
  });
});
