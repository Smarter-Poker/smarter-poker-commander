/**
 * Phase 37 Shared Public Visibility & Rate-Limit Hardening Tests
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  LIVE_FRESH_WINDOW_MS,
  liveFreshCutoffIso,
  isPublicVenueRow,
  isPublicTournamentRow,
  stripTournamentInternalFields,
} from '../../src/lib/commander/publicVisibility.js';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Phase 37: publicVisibility.js shared helper', () => {
  it('computes a 24-hour freshness cutoff ISO string', () => {
    expect(LIVE_FRESH_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
    const fixedNow = Date.parse('2026-12-16T12:00:00Z');
    expect(liveFreshCutoffIso(fixedNow)).toBe('2026-12-15T12:00:00.000Z');
  });

  it('evaluates isPublicVenueRow accurately for active, inactive, suppressed, and alias venues', () => {
    expect(isPublicVenueRow(null)).toBe(false);
    expect(isPublicVenueRow({ id: 1, is_active: true, is_suppressed: false, canonical_venue_id: null })).toBe(true);
    expect(isPublicVenueRow({ id: 2 })).toBe(true);
    expect(isPublicVenueRow({ id: 3, is_active: false })).toBe(false);
    expect(isPublicVenueRow({ id: 4, is_suppressed: true })).toBe(false);
    expect(isPublicVenueRow({ id: 5, canonical_venue_id: 1 })).toBe(false);
  });

  it('evaluates isPublicTournamentRow and strips internal settings', () => {
    const clean = { id: 't1', name: 'Daily NLH', broadcast_to_smarter: null, settings: { clock_state: {} }, poker_venues: { id: 1, is_active: true, is_suppressed: false, canonical_venue_id: null } };
    expect(isPublicTournamentRow(clean)).toBe(true);
    expect(isPublicTournamentRow({ ...clean, broadcast_to_smarter: false })).toBe(false);
    expect(isPublicTournamentRow({ ...clean, settings: { test_batch: 'qa-1' } })).toBe(false);
    expect(isPublicTournamentRow({ ...clean, settings: { is_test_data: true } })).toBe(false);
    expect(isPublicTournamentRow({ ...clean, poker_venues: { id: 1, is_suppressed: true } })).toBe(false);

    const stripped = stripTournamentInternalFields(clean);
    expect(stripped.settings).toBeUndefined();
    expect(stripped.id).toBe('t1');
  });

  it('wires publicVisibility.js across public venue/feed/entry routes and rate-limits GET on venues/[id].js', () => {
    for (const rel of [
      'pages/api/venues/[id].js',
      'pages/api/tournaments/[id]/entries.js',
      'pages/api/promotions/active.js',
      'pages/api/public/venue-live-snapshot.js',
      'pages/api/public/embed-feed.js',
      'pages/api/public/venue-offerings.js',
    ]) {
      const src = read(rel);
      expect(src).toContain('publicVisibility');
      // embed-feed reads at its card-room cap (publicRoomBudget.mjs), one reader's allowance = LIMITS.read.
      expect(src).toMatch(/LIMITS\.read|EMBED_FEED_LIMIT/);
    }
  });
});
