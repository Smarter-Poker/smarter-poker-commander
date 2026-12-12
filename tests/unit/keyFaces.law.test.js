import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// Owner direction 2026-12-11: every Commander key matches the Members /
// Add Table example. Light strikes the top lip and fades into a deep face,
// and a softer light rises above the bottom lip. The face never fades from
// light at the top to dark at the bottom (the old cyan-to-navy cobalt).
const css = readFileSync('styles/commander-smarterdesign.css', 'utf8');
const token = (name) => {
  const m = css.match(new RegExp(`${name}:\\s*linear-gradient\\(180deg,([^;]+)\\);`));
  if (!m) throw new Error(`${name} is not a single 180deg gradient`);
  return [...m[1].matchAll(/#([0-9a-f]{6})\s+([\d.]+)%/gi)].map(([, hex, at]) => ({
    at: Number(at),
    lum: [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0),
  }));
};

describe('Commander key faces', () => {
  for (const name of ['--sd-cobalt', '--sd-control', '--sd-danger-key']) {
    it(`${name} is lit at both lips and deepest inside the face`, () => {
      const stops = token(name);
      const darkest = stops.reduce((a, s) => (s.lum < a.lum ? s : a));
      expect(darkest.at).toBeGreaterThan(35);
      expect(darkest.at).toBeLessThan(90);
      expect(stops[0].lum).toBeGreaterThan(darkest.lum * 2);
      const lift = Math.max(...stops.filter(s => s.at > darkest.at).map(s => s.lum));
      expect(lift).toBeGreaterThan(darkest.lum * 1.3);
    });
  }
  it('defines the approved Add Player blue', () => {
    expect(css).toMatch(/--sd-blue:\s*#1054ae;/i);
  });
  it('no longer carries the cyan-to-navy fade', () => {
    expect(css).not.toMatch(/#8bd5ff 0%, #168eff 7%/i);
  });
});
