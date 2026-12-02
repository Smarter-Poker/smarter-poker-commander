/**
 * Wave 4A Regression Tests: All 8 TV Displays, Print Station, QR Code, Table Vibes & Display/Print APIs
 * Proves every P0 bug fix and P1 Table Captain 1:1+ upgrade stays permanently locked in source.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('Wave 4A — Display & Print API Route Fixes', () => {
  it('displays/[deviceId]/content.js queries real leaderboard columns (status, prizes, score, points_earned)', () => {
    const src = read('pages/api/displays/[deviceId]/content.js');
    expect(src).toContain(".eq('status', 'active')");
    expect(src).toContain('prizes');
    expect(src).toContain('score');
    expect(src).toContain('points_earned');
    expect(src).toContain('profiles:player_id');
    // Must NEVER query nonexistent columns
    expect(src).not.toMatch(/\.eq\(\s*['"]is_active['"]\s*,\s*true\s*\)/);
    expect(src).not.toMatch(/\.select\([^)]*prize_pool[^)]*\)/);
    expect(src).not.toMatch(/\.order\(\s*['"]points['"]/);
    expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
  });

  it('displays/index.js enforces staff venue ownership, removes nonexistent updated_at write, and sets no-store', () => {
    const src = read('pages/api/displays/index.js');
    expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(src).toContain('handleGet(req, res, _staff)');
    expect(src).toContain('handlePost(req, res, _staff)');
    expect(src).not.toContain('updated_at: new Date().toISOString()');
    expect(src).toContain('Not Authorized For This Venue');
  });

  it('displays/[deviceId]/config.js enforces venue ownership on GET, PATCH, and DELETE', () => {
    const src = read('pages/api/displays/[deviceId]/config.js');
    expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(src).toContain('handleGet(req, res, deviceId, _staff)');
    const matches = src.match(/Not Authorized For This Venue/g) || [];
    expect(matches.length).toBeGreaterThanOrEqual(3);
  });

  it('all owned display and print-jobs API routes set Cache-Control: private, no-store', () => {
    const apiFiles = [
      'pages/api/displays/index.js',
      'pages/api/displays/status.js',
      'pages/api/displays/heartbeat.js',
      'pages/api/displays/[deviceId]/config.js',
      'pages/api/displays/[deviceId]/content.js',
      'pages/api/displays/[deviceId]/heartbeat.js',
      'pages/api/print-jobs/index.js',
      'pages/api/print-jobs/[id].js',
    ];
    for (const file of apiFiles) {
      const src = read(file);
      expect(src, `${file} missing private, no-store`).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    }
  });
});

describe('Wave 4A — P0 Bug Fixes Across All 8 TV Displays', () => {
  it('displays/tables.js ALWAYS passes &venue_id= to dealer/sessions and dealer/sessions-batch', () => {
    const src = read('pages/commander/displays/tables.js');
    expect(src).toMatch(/\/api\/commander\/dealer\/sessions-batch\?tables=.*&venue_id=/);
    expect(src).toMatch(/\/api\/commander\/dealer\/sessions\?table=.*&venue_id=/);
    // Must not contain the broken call without venue_id
    expect(src).not.toMatch(/\/api\/commander\/dealer\/sessions\?table=\$\{tNum\}`/);
    // Must not have the duplicate Content-Type typo
    expect(src).not.toContain("'application/json' || ''");
    // Must clean up visibilitychange listener
    expect(src).toContain("document.removeEventListener('visibilitychange', handleVisibility)");
    // Must surface fallback notice when BarcodeDetector is unsupported
    expect(src).toContain('scannerUnsupported');
  });

  it('displays/index.js passes ?venue_id= on tournaments, fetches real venue tables, and fixes ?preview=1 URL corruption', () => {
    const src = read('pages/commander/displays/index.js');
    expect(src).toContain('/api/commander/tournaments?venue_id=${vid}');
    expect(src).toContain('/api/commander/tables?venue_id=${vid}');
    expect(src).not.toContain('[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]');
    expect(src).toContain("path.includes('?') ? '&' : '?'");
    expect(src).not.toContain('`${path}?preview=1`');
    // P1 Table Captain Device Pairing & Remote Playlist wired to display APIs
    expect(src).toContain('/api/commander/displays?venue_id=${vid}');
    expect(src).toContain('/api/commander/displays/status?venue_id=${vid}');
    expect(src).toContain('/config');
    expect(src).toContain('/commander/displays/tables');
    expect(src).toContain('layout=waitlist+high_hand+clock');
  });

  it('displays/combined.js fixes ClockPanel & PromotionsPanel response shape mismatches and adds High Hand panel', () => {
    const src = read('pages/commander/displays/combined.js');
    // Uses commanderFetch (not bare fetch with stale x-staff-session header)
    expect(src).toContain('commanderFetch');
    expect(src).not.toContain('json.data?.remaining_seconds');
    expect(src).not.toContain('p.is_active !== false');
    expect(src).not.toContain('promo.prize_amount || promo.jackpot_amount');
    // Reads real clock.js fields
    expect(src).toContain('clock?.timeRemaining');
    expect(src).toContain('clock.isPaused');
    expect(src).toContain('currentBlind.smallBlind');
    expect(src).toContain('currentBlind.bigBlind');
    // Reads real promotions fields & filters status=active
    expect(src).toContain('&status=active');
    expect(src).toContain('promo?.prize_value');
    expect(src).toContain('promo?.promotion_type');
    // P1: High Hand split panel + auto-resolve tournament + Scan-To-Join QR
    expect(src).toContain("case 'high_hand':");
    expect(src).toContain('/api/commander/high-hands?venue_id=${vid}');
    expect(src).toContain('useClubBranding');
    expect(src).toContain("document.removeEventListener('visibilitychange', handleVisibility)");
  });

  it('displays/dealers.js queries real current_status / break_started_at and joins active rotations + tables', () => {
    const src = read('pages/commander/displays/dealers.js');
    expect(src).toContain('commanderFetch');
    expect(src).toContain("d.current_status === 'on_break'");
    expect(src).toContain('d.break_started_at');
    expect(src).toContain('/api/commander/dealers/rotations?venue_id=${venueId}');
    expect(src).toContain('/api/commander/dealers/schedule?venue_id=${venueId}');
    expect(src).toContain('/api/commander/tables?venue_id=${venueId}');
    // Must NEVER use nonexistent status / break_started / first_name columns
    expect(src).not.toContain("d.status === 'dealing'");
    expect(src).not.toContain("d.status === 'break'");
    expect(src).not.toContain('d.break_started)');
    expect(src).not.toContain('d.first_name');
    expect(src).toContain('PUSH DUE');
    expect(src).toContain('Up Next Push String');
    expect(src).toContain("document.removeEventListener('visibilitychange', handleVisibility)");
  });

  it('displays/announcements.js defaults staff panel CLOSED, sorts urgent FIRST, and replaces native confirm()', () => {
    const src = read('pages/commander/displays/announcements.js');
    expect(src).toContain('const [showPanel, setShowPanel] = useState(false);');
    expect(src).not.toContain('const [showPanel, setShowPanel] = useState(true);');
    expect(src).toContain('urgent: 0');
    expect(src).toContain('sortAnnouncementsByPriority');
    expect(src).toContain('requestConfirm(');
    expect(src).not.toMatch(/[^a-zA-Z]confirm\(/);
    // Realtime subscription must not depend on showPanel
    expect(src).not.toMatch(/\[venueId,\s*fetchData,\s*showPanel/);
  });

  it('displays/waitlist.js wires High Hand banner, Bad Beat Jackpot, Scan-To-Join QR, fullscreen, and error UI', () => {
    const src = read('pages/commander/displays/waitlist.js');
    expect(src).toContain('/api/commander/high-hands?venue_id=${vid}');
    expect(src).toContain('requestFullscreen');
    expect(src).toContain('Scan To Join');
    expect(src).toContain('fetchError');
    expect(src).toContain('estWaitMin');
    expect(src).toContain('pixelShift');
  });

  it('displays/promotions.js uses commanderFetch, forwards AbortSignal, aborts on cleanup, and wires High Hand Hero Slide', () => {
    const src = read('pages/commander/displays/promotions.js');
    expect(src).toContain('commanderFetch');
    expect(src).toContain('_c.abort()');
    expect(src).toContain('/api/commander/high-hands?venue_id=${vid}');
    expect(src).toContain("entities: ['promotions', 'high_hands', 'settings']");
    expect(src).toContain('CURRENT HIGH HAND LEADER');
    expect(src).toContain('BAD BEAT JACKPOT');
    // Must not use prohibited indigo or orange hues
    expect(src).not.toContain('indigo-');
    expect(src).not.toContain('orange-');
  });

  it('displays/leaderboard.js paginates full roster beyond 200, syncs leaderboards+leagues, and renders Prize Ladder', () => {
    const src = read('pages/commander/displays/leaderboard.js');
    expect(src).toContain('PAGE_SIZE = 500');
    expect(src).not.toContain('limit=200');
    expect(src).toContain("entities: ['members', 'leaderboards', 'leagues']");
    expect(src).toContain('Prize Ladder');
    expect(src).toContain('text-3xl');
    expect(src).toContain('if (!r.ok) return {}');
  });
});

describe('Wave 4A — Print Station, QR Code & Table Vibes Fixes', () => {
  it('print-station.js uses inputMode="text" for table ranges and includes Test, Cash Seat, Member Card & W-2G templates', () => {
    const src = read('pages/commander/print-station.js');
    expect(src).toContain('inputMode="text"');
    expect(src).not.toContain('inputMode="numeric"');
    expect(src).toContain('buildTestReceiptHtml');
    expect(src).toContain('buildCashSeatReceiptHtml');
    expect(src).toContain('buildMemberCardReceiptHtml');
    expect(src).toContain('buildW2GReceiptHtml');
    expect(src).toContain('Print Test Receipt');
    expect(src).toContain('/api/commander/members/card');
    expect(src).toContain('/api/commander/tax/w2g');
    expect(src).toContain('offlineError');
    expect(src).not.toContain('maximum-scale=1');
  });

  it('qr-code.js fixes fullscreen contrast, downloads via Blob/ObjectURL, guards requestFullscreen, and supports 3 modes + print poster', () => {
    const src = read('pages/commander/qr-code.js');
    expect(src).not.toContain('bg-white flex flex-col items-center justify-center p-8 cursor-pointer');
    expect(src).toContain('bg-[#040D18] text-[#F2F7FF]');
    expect(src).toContain('URL.createObjectURL');
    expect(src).toContain('requestFullscreen?.()');
    expect(src).toContain('qr-print-poster');
    expect(src).toContain('@media print');
    expect(src).toContain('Join Waitlist');
    expect(src).toContain('Live Lobby');
  });

  it('table-vibes.js guards staff.venue_id, uses dark #SMARTERDESIGN theme, guards recent_comments, exports CSV, and toggles TV badges', () => {
    const src = read('pages/commander/table-vibes.js');
    expect(src).toContain('if (!staff?.venue_id) return;');
    expect(src).toContain('Array.isArray(v.recent_comments)');
    expect(src).toContain('bg-[#040D18]');
    expect(src).not.toContain("background: '#F0F2F5'");
    expect(src).toContain('Hottest Action Table');
    expect(src).toContain('Export CSV');
    expect(src).toContain('commander_show_vibe_badges');
    // Zero raw emoji in table-vibes.js
    expect(src).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
  });
});
