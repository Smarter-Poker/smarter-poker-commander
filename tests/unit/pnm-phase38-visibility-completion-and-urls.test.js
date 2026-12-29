/**
 * Phase 38: Complete Public Visibility Adoption, Tournament Read Rate-Limiting,
 * and Canonical Poker Near Me / QR Embed URL Builders
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  SMARTER_POKER_ORIGIN,
  buildPnmVenueUrl,
  buildPnmWaitlistUrl,
  buildPnmTournamentRegisterUrl,
  buildPnmTournamentClockUrl,
  buildPnmCalendarFeedUrl,
} from '../../src/lib/commander/publicEmbedUrls.js';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Phase 38: publicEmbedUrls canonical link & QR builders', () => {
  it('builds safe, URL-encoded PNM venue, waitlist, tournament, and calendar URLs', () => {
    expect(SMARTER_POKER_ORIGIN).toBe('https://smarter.poker');

    expect(buildPnmVenueUrl(1828)).toBe('https://smarter.poker/hub/venues/1828');
    expect(buildPnmVenueUrl(1828, { ref: 'commander_qr' })).toBe(
      'https://smarter.poker/hub/venues/1828?ref=commander_qr'
    );
    expect(buildPnmVenueUrl(1828, 'qr<script>alert(1)</script>')).toBe(
      'https://smarter.poker/hub/venues/1828?ref=qrscriptalert1script'
    );

    expect(buildPnmWaitlistUrl(1828)).toBe(
      'https://smarter.poker/hub/commander/waitlist/1828?ref=qr_table'
    );
    expect(buildPnmWaitlistUrl(1828, { ref: 'lobby_kiosk' })).toBe(
      'https://smarter.poker/hub/commander/waitlist/1828?ref=lobby_kiosk'
    );

    expect(buildPnmTournamentRegisterUrl('t-99')).toBe(
      'https://smarter.poker/hub/commander/tournament/t-99/register?ref=qr_tournament'
    );
    expect(buildPnmTournamentClockUrl('t-99')).toBe(
      'https://smarter.poker/hub/commander/tournament/t-99/clock?ref=qr_clock'
    );

    expect(buildPnmCalendarFeedUrl(1828)).toBe(
      'https://smarter.poker/api/commander/public/calendar-feed?venue_id=1828'
    );
    expect(buildPnmCalendarFeedUrl(1828, { webcal: true })).toBe(
      'webcal://smarter.poker/api/commander/public/calendar-feed?venue_id=1828'
    );
  });

  it('returns null for missing or blank IDs', () => {
    expect(buildPnmVenueUrl(null)).toBeNull();
    expect(buildPnmVenueUrl('   ')).toBeNull();
    expect(buildPnmWaitlistUrl(undefined)).toBeNull();
    expect(buildPnmTournamentRegisterUrl('')).toBeNull();
    expect(buildPnmTournamentClockUrl('')).toBeNull();
    expect(buildPnmCalendarFeedUrl(null)).toBeNull();
  });
});

describe('Phase 38: 100% publicVisibility.js adoption across all 12 public/PNM Commander routes', () => {
  const PUBLIC_ROUTES = [
    'pages/api/venues/[id].js',
    'pages/api/promotions/active.js',
    'pages/api/public/venue-live-snapshot.js',
    'pages/api/public/embed-feed.js',
    'pages/api/public/venue-offerings.js',
    'pages/api/tournaments/[id]/entries.js',
    'pages/api/tournaments/index.js',
    'pages/api/tournaments/[id].js',
    'pages/api/tournaments/[id]/clock.js',
    'pages/api/games/live.js',
    'pages/api/distribution/health.js',
    'pages/api/distribution/sync.js',
  ];

  it('imports publicVisibility in every PNM-facing Commander API route', () => {
    for (const rel of PUBLIC_ROUTES) {
      const src = read(rel);
      expect(src, `${rel} must import publicVisibility`).toMatch(/commander\/publicVisibility/);
    }
  });

  it('rate-limits public GET reads on tournaments/index.js and tournaments/[id].js', () => {
    expect(read('pages/api/tournaments/index.js')).toContain('applyRateLimit(req, res, LIMITS.read)');
    expect(read('pages/api/tournaments/[id].js')).toContain('applyRateLimit(req, res, LIMITS.read)');
  });

  it('exposes canonical QR and PNM public URLs in distribution/health.js', () => {
    const src = read('pages/api/distribution/health.js');
    expect(src).toContain('publicEmbedUrls');
    expect(src).toContain('pnm_public_url: buildPnmVenueUrl(');
    expect(src).toContain('waitlist_qr_url: buildPnmWaitlistUrl(');
    expect(src).toContain('calendar_feed_url: buildPnmCalendarFeedUrl(');
  });
});
