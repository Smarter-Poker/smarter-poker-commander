import { describe, it, expect } from 'vitest';
import fs from 'fs';

describe('accessibility basics (2026-12-06 pass on player-facing screens)', () => {
  it('the document declares its language', () => {
    expect(fs.readFileSync('pages/_document.js', 'utf8')).toMatch(/<Html lang="en">/);
  });
  it('sign-in fields are named for screen readers', () => {
    const login = fs.readFileSync('pages/commander/login.js', 'utf8');
    expect(login).toMatch(/aria-label="Email"/);
    expect(login).toMatch(/aria-label="Password"/);
  });
  it('the kiosk has a title even before a staff session exists', () => {
    const kiosk = fs.readFileSync('pages/commander/kiosk.js', 'utf8');
    expect(kiosk).toMatch(/if \(staffMissing\) return \(\s*<div[^>]*>\s*<SEOHead title="Commander - Kiosk"/);
  });
  it('player tablet labels are readable (no 40% opacity text)', () => {
    const player = fs.readFileSync('pages/commander/player/[tableNumber].js', 'utf8');
    expect(player).not.toMatch(/text-white\/40 uppercase|BDD0E2\]\/40">Open/);
  });
});

describe('every working screen explains itself', () => {
  it.each(['dashboard.js', 'settings.js', 'waitlist/desk.js'])('%s has help behind the "?"', (page) => {
    const src = fs.readFileSync(`pages/commander/${page}`, 'utf8');
    expect(src).toMatch(/<PageHelp\s+title="/);
  });
});
