import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// QA sweep 2026-12-07: Download PNG fetch()ed api.qrserver.com, which the CSP
// connect-src refuses, so the PNG download never worked.
describe('QR code download does not depend on connect-src', () => {
  it('draws the image through a canvas instead of fetch()', () => {
    const src = readFileSync(join(process.cwd(), 'pages/commander/qr-code.js'), 'utf8');
    const fn = src.slice(src.indexOf('async function handleDownload'), src.indexOf('Fallback: generate'));
    expect(fn).not.toMatch(/await fetch\(/);
    expect(src).not.toContain('api.qrserver.com');
    expect(fn).toContain('img.src = qrImage');
    expect(fn).toContain('canvas.toBlob');
    const cfg = readFileSync(join(process.cwd(), 'next.config.js'), 'utf8');
    expect(cfg).toMatch(/img-src[^"]*https:/);
  });
});
