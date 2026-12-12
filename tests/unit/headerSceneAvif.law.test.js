/**
 * HEADER SCENE AVIF VARIANT LAW (2026-12-12, Wave 4)
 *
 * Every Club Commander #SmarterDesign page-header scene ships an AVIF sibling
 * alongside its WebP source (full and 640px responsive copy), strictly smaller
 * than WebP, and CommanderImageHeader serves it via <picture><source type="image/avif">.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const HEADERS_DIR = join(ROOT, 'public/images/smarterdesign/headers');

describe('header scene AVIF optimization', () => {
  it('every *-scene.webp and *-scene-640.webp has a valid, smaller .avif sibling', () => {
    const webps = readdirSync(HEADERS_DIR)
      .filter((f) => /-(?:scene|scene-640)\.webp$/.test(f))
      .sort();
    expect(webps.length).toBeGreaterThanOrEqual(130);

    const missing = [];
    const invalid = [];
    const bloated = [];

    for (const file of webps) {
      const avif = file.replace(/\.webp$/, '.avif');
      const webpPath = join(HEADERS_DIR, file);
      const avifPath = join(HEADERS_DIR, avif);
      if (!existsSync(avifPath)) {
        missing.push(avif);
        continue;
      }
      const buf = readFileSync(avifPath);
      const ftyp = buf.subarray(4, 12).toString('ascii');
      if (!ftyp.startsWith('ftyp') || (!buf.subarray(8, 24).toString('ascii').includes('avif') && !buf.subarray(8, 24).toString('ascii').includes('avis'))) {
        invalid.push(avif);
      }
      const webpSize = statSync(webpPath).size;
      const avifSize = statSync(avifPath).size;
      if (avifSize >= webpSize) {
        bloated.push(`${avif} (${avifSize} >= ${webpSize})`);
      }
    }

    expect(missing, 'missing AVIF header scenes').toEqual([]);
    expect(invalid, 'invalid AVIF ISO-BMFF headers').toEqual([]);
    expect(bloated, 'AVIF variants larger than WebP').toEqual([]);
  });

  it('CommanderImageHeader serves AVIF via <picture> while preserving the WebP srcSet fallback', () => {
    const src = readFileSync(join(ROOT, 'src/components/commander/shared/CommanderImageHeader.jsx'), 'utf8');
    expect(src).toContain('<picture className="cmd-sd-header__scene-picture"');
    expect(src).toContain('type="image/avif"');
    expect(src).toContain('${asset}-scene-640.avif 640w, ${asset}-scene.avif ${sceneWidth}w');
    expect(src).toContain('fetchPriority="high"');
  });
});
