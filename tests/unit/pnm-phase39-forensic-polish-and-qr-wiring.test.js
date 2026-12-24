/**
 * Phase 39: 2-Day Forensic Bug Audit, QR Deep-Link Wiring & UI Polish Tests
 * Covers settings dirty-tab tracking, website URL scheme validation, claim reset,
 * home-game bounds, DistributionHealthCard QR links, and venue-timezone promos.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Phase 39: Commander 2-day forensic fixes & QR/distribution UI wiring', () => {
  it('tracks all 7 Phase 32 PNM directory fields in SETTINGS_TABS[0].profile', () => {
    const src = read('pages/commander/settings.js');
    for (const field of ['hours_weekday', 'hours_weekend', 'tagline', 'about', 'poker_tables', 'games_offered', 'stakes_cash']) {
      expect(src).toContain(`'${field}'`);
    }
  });

  it('validates website URL scheme, normalizes non-string tagline/about, and includes paused/final_table in venues/[id]', () => {
    const venueApi = read('pages/api/venues/[id].js');
    expect(venueApi).toContain("['scheduled', 'registration', 'running', 'paused', 'final_table']");
    expect(venueApi).toContain('Website Must Start With http:// Or https://');
    expect(venueApi).toContain("typeof val === 'string' ? (val.trim().slice(0, 160) || null) : null");
    expect(venueApi).toContain("typeof val === 'string' ? (val.trim().slice(0, 2000) || null) : null");

    const settingsApi = read('pages/api/settings.js');
    expect(settingsApi).toContain("typeof venueProfile.tagline === 'string' ? (venueProfile.tagline.trim().slice(0, 160) || null) : null");
    expect(settingsApi).toContain("typeof venueProfile.about === 'string' ? (venueProfile.about.trim().slice(0, 2000) || null) : null");
  });

  it('clears pre-filled clubInfo when clicking Register A Different Venue Instead', () => {
    const regSrc = read('pages/commander/register.js');
    expect(regSrc).toContain('setLinkedVenueId(null);');
    expect(regSrc).toContain('setClubInfo((prev) => ({');
  });

  it('caps starting_stack <= 10000000 on home-games PATCH and normalizes format case-insensitively on POST', () => {
    const patchSrc = read('pages/api/home-games/events/[id].js');
    expect(patchSrc).toContain('Math.min(parsedStack, 10000000)');

    const postSrc = read('pages/api/home-games/events/index.js');
    expect(postSrc).toContain("String(format || 'cash').trim().toLowerCase() === 'tournament'");
  });

  it('wires pnm_public_url, waitlist_qr_url, balanced 4-col grid, async clipboard, and ?mode= QR deep-links', () => {
    const cardSrc = read('src/components/commander/DistributionHealthCard.jsx');
    expect(cardSrc).toContain('data.embed.pnm_public_url');
    expect(cardSrc).toContain('data.embed.waitlist_qr_url');
    expect(cardSrc).toContain('/commander/qr-code?mode=pnm_listing');
    expect(cardSrc).toContain('/commander/qr-code?mode=waitlist');
    expect(cardSrc).toContain('grid sm:grid-cols-2 lg:grid-cols-4 gap-2.5');
    for (const url of ['pnm_public_url', 'waitlist_qr_url']) {
      expect(cardSrc).toContain(`if (!await copyText(data.embed.${url})) throw new Error`);
    }
    expect(cardSrc).toContain("setNotice({ type: 'error', text: 'Could Not Copy To Clipboard' })");
    expect(cardSrc).not.toContain('navigator.clipboard');

    const qrSrc = read('pages/commander/qr-code.js');
    expect(qrSrc).toContain('router.query?.mode');
    expect(qrSrc).toContain('publicEmbedUrls');
    expect(qrSrc).toContain('buildPnmVenueUrl');
    expect(qrSrc).toContain('buildPnmWaitlistUrl');
    expect(qrSrc).toContain('buildPnmCalendarFeedUrl');
  });

  it('uses venue timezone and start_date + end_date window for active promotions in distribution/health.js', () => {
    const healthSrc = read('pages/api/distribution/health.js');
    expect(healthSrc).toContain('select(\'id, status, start_date, end_date\')');
    expect(healthSrc).toContain('businessDateKey(new Date(), venueTimeZone(venue))');
  });
});
