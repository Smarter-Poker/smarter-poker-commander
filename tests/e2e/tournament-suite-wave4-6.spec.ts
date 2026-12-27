import { test, expect, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 90_000 });

const DEMO_VENUE_ID = 'venue-wave6';
const DEMO_TOURNAMENT_ID = 'demo';

interface MockClockOptions {
  onBreak?: boolean;
}

async function installWave4To6ApiMocks(page: Page, opts: MockClockOptions = {}) {
  const onBreak = Boolean(opts.onBreak);

  await page.routeWebSocket((url) => !url.pathname.startsWith('/_next/'), (ws) => ws.close());

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (!url.pathname.startsWith('/api/')) return route.continue();

    if (url.pathname === `/api/commander/tournaments/${DEMO_TOURNAMENT_ID}`) {
      return route.fulfill({
        status: 200,
        json: {
          success: true,
          data: {
            tool_switches: { late_reg_stack: true, finish_eta: true },
            tournament: {
              id: DEMO_TOURNAMENT_ID,
              venue_id: DEMO_VENUE_ID,
              venue_name: 'Riverside Card Room',
              name: 'Wave 6 Main Event Championship',
              status: onBreak ? 'break' : 'running',
              buyin_amount: 500,
              buyin_fee: 65,
              starting_chips: 30000,
              current_entries: 78,
              players_remaining: 42,
              max_entries: 90,
              total_chips_in_play: 2340000,
              guaranteed_pool: 50000,
              actual_prizepool: 52000,
              late_registration_levels: 8,
              current_level: 3,
              scheduled_start: '2026-12-15T18:00:00.000Z',
              blind_structure: [
                { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
                { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
                { level: 3, small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
                { is_break: true, label: 'Color-Up Break', duration: 15 },
              ],
              payout_structure: [
                { position: 1, amount: 18200, pct: 35 },
                { position: 2, amount: 11440, pct: 22 },
                { position: 3, amount: 7800, pct: 15 },
              ],
              settings: {
                game_variant: 'horse',
                currency: 'USD',
                table_max: 9,
              },
            },
          },
        },
      });
    }

    if (url.pathname === `/api/commander/tournaments/${DEMO_TOURNAMENT_ID}/clock`) {
      if (req.method() === 'POST') {
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              satisfaction_pulse: {
                response_count: 1,
                avg_overall: 4.7,
                avg_structure: 5,
                avg_dealers: 4,
                avg_room: 5,
                nps_score: 100,
              },
            },
          },
        });
      }
      return route.fulfill({
        status: 200,
        json: {
          success: true,
          data: {
            server_now_ms: 1797357600000,
            is_bba: true,
            tournament: {
              id: DEMO_TOURNAMENT_ID,
              venue_id: DEMO_VENUE_ID,
              venue_name: 'Riverside Card Room',
              name: 'Wave 6 Main Event Championship',
              status: onBreak ? 'break' : 'running',
              current_entries: 78,
              players_remaining: 42,
              max_entries: 90,
              total_chips_in_play: 2340000,
              guaranteed_pool: 50000,
              actual_prizepool: 52000,
              current_level: 3,
            },
            clock: {
              isRunning: true,
              isPaused: false,
              onBreak,
              timeRemaining: onBreak ? 600 : 845,
            },
            currentBlind: onBreak
              ? { isBreak: true, label: 'Color-Up Break', duration: 15 }
              : { level: 4, smallBlind: 300, bigBlind: 600, ante: 600, isBreak: false },
            blindStructure: [
              { level: 1, smallBlind: 100, bigBlind: 200, ante: 200, duration: 20 },
              { level: 2, smallBlind: 200, bigBlind: 400, ante: 400, duration: 20 },
              { level: 3, smallBlind: 300, bigBlind: 600, ante: 600, duration: 20 },
              { isBreak: true, label: 'Color-Up Break', duration: 15 },
            ],
            payouts: {
              prize_pool: 52000,
              guaranteed_pool: 50000,
              places: [
                { position: 1, amount: 18200, pct: 35 },
                { position: 2, amount: 11440, pct: 22 },
                { position: 3, amount: 7800, pct: 15 },
              ],
            },
            chips: {
              players: [
                { player_id: 'p-1', player_name: 'Maya Chen', chips: 148000, seat_number: 7, dealer_verified: true },
                { player_id: 'p-2', player_name: 'Carlos Vega', chips: 112500, seat_number: 2, dealer_verified: true },
              ],
            },
            wave5_telemetry: {
              mixed_game_rotation: {
                rotation_key: 'horse',
                mode: 'hands',
                hands_per_game: 8,
                current_hand_number: 10,
              },
              pots_leaderboard: {
                formula: 'wsop_weighted',
                standings: [
                  { rank: 1, player_name: 'Maya Chen', points: 420, wins: 2, cashes: 5 },
                  { rank: 2, player_name: 'Carlos Vega', points: 315, wins: 1, cashes: 4 },
                ],
              },
            },
            wave6_telemetry: {
              seat_availability_meter: {
                total_seats_configured: 90,
                seated_players: 78,
                alternates_waiting: 0,
                avg_busts_per_hour: 12,
                open_seats_now: 12,
                est_wait_minutes: 0,
                status: 'immediate_seating',
                label: '12 Open Seats Now',
              },
              satisfaction_pulse: {
                response_count: 0,
                avg_overall: 0,
                avg_structure: 0,
                avg_dealers: 0,
                avg_room: 0,
                nps_score: 0,
              },
              break_sponsor_slides: [
                {
                  id: 'sp-1',
                  sponsor_name: 'Smarter.Poker High Stakes Lounge',
                  headline: 'Championship Series Dinner Break Special',
                  tagline: 'Visit The Club Grille During Break — 15% Off For Seated Players',
                  active: true,
                },
              ],
            },
            wave8_telemetry: {
              alternates_queue: {
                waiting_count: 4,
                called_active_count: 1,
                open_seats: 0,
              },
              media_updates: [
                {
                  id: 'media-w8-1',
                  category: 'notable_hand',
                  headline: 'Maya Chen Scoops Massive 180k Pot With Pocket Aces',
                  body: 'All-in preflop on Table 4 against pocket kings to take the chip lead.',
                  reporter_name: 'Club Media Desk',
                  level: 4,
                  public_visible: true,
                },
              ],
              mystery_bounty_podium: {
                envelopes: [
                  { id: 'env-1', amount: 25000, claimed: false },
                  { id: 'env-2', amount: 10000, claimed: false },
                  { id: 'env-3', amount: 10000, claimed: false },
                  { id: 'env-4', amount: 5000, claimed: true, claimed_by: 'Carlos Vega' },
                ],
                active_reveal: {
                  player_name: 'Maya Chen',
                  amount: 25000,
                  revealed_at: '2026-12-15T20:10:00.000Z',
                },
              },
            },
          },
        },
      });
    }

    if (url.pathname === `/api/commander/tournaments/${DEMO_TOURNAMENT_ID}/entries`) {
      return route.fulfill({
        status: 200,
        json: {
          success: true,
          data: {
            entries: [
              {
                id: 'entry-1',
                player_id: 'p-1',
                player_name: 'Maya Chen',
                status: 'active',
                table_number: 4,
                seat_number: 7,
                current_chips: 148000,
                dealer_verified: true,
              },
              {
                id: 'entry-2',
                player_id: 'p-2',
                player_name: 'Carlos Vega',
                status: 'active',
                table_number: 2,
                seat_number: 3,
                current_chips: 112500,
                dealer_verified: true,
              },
            ],
          },
        },
      });
    }

    if (url.pathname === '/api/commander/tournaments/leaderboards') {
      return route.fulfill({
        status: 200,
        json: {
          success: true,
          data: {
            wave5_pots_standings: [
              { rank: 1, player_name: 'Maya Chen', points: 420, wins: 2, cashes: 5 },
              { rank: 2, player_name: 'Carlos Vega', points: 315, wins: 1, cashes: 4 },
            ],
          },
        },
      });
    }

    if (url.pathname === `/api/commander/tournaments/${DEMO_TOURNAMENT_ID}/satisfaction-pulse`) {
      if (route.request().method() === 'GET' && url.searchParams.get('verify_kind')) {
        const code = url.searchParams.get('code') || '';
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              verified: code === 'PREREG-TEST-1234',
              kind: url.searchParams.get('verify_kind'),
            },
          },
        });
      }
      return route.fulfill({
        status: 200,
        json: { success: true, data: {} },
      });
    }

    if (url.pathname === '/api/commander/public/embed-feed') {
      return route.fulfill({
        status: 200,
        json: {
          success: true,
          data: {
            cash_games: [
              { game_id: 'cg-1', game_type: 'nlh', stakes: '2/5', open_seats: 2, waitlist_count: 0 },
            ],
            tournaments: [],
          },
        },
      });
    }

    return route.fulfill({ status: 200, json: { success: true, data: {} } });
  });
}

test.describe('Tournament Suite Wave 4-6 Interactive Hub & OBS Stream Overlays', () => {
  test('Completed results QR shows recorded awards and refreshes photos without another chip change', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.install();
    await installWave4To6ApiMocks(page);
    const api = '**/api/commander/tournaments/demo';
    const tournament = {
      id: 'demo', name: 'Afternoon Deepstack', venue_id: DEMO_VENUE_ID, status: 'completed',
      buyin_amount: 100, buyin_fee: 20, current_entries: 101, starting_chips: 15000,
      payout_structure: [{ position: 1, amount: 3500 }],
    };
    const entries = [{ id: 'winner', player_name: 'Amanda J.', status: 'eliminated', finish_position: 1, payout_amount: 2790 }];
    await page.route(api, route => route.fulfill({ json: { success: true, data: { tournament } } }));
    await page.route(api + '/entries', route => route.fulfill({ json: { success: true, data: { entries } } }));
    let photo = false;
    await page.route(api + '/media-feed', route => route.fulfill({ json: { success: true, data: {
      tournament_id: tournament.id,
      recap: { players: 101, entries: 160, pool: 16000, places: 16, champion: 'Amanda J.', amount: 2790 },
      updates: photo ? [
        ...Array.from({ length: 22 }, (_, n) => ({ id: 'old-' + n, headline: 'Story ' + n,
          created_at: new Date(Date.UTC(2026, 0, 1, n)).toISOString() })),
        { id: 'photo', headline: 'Winner Photo', author_name: 'Floor Desk', created_at: '2026-01-02T00:00:00Z',
          body_markdown: 'Congratulations!\n\nFinal hand.', share_card_meta: {
            photo_url: '/favicon.ico', report: { level: 4, sb: 500, bb: 1000, ante: 1000 } } },
      ] : [],
    } } }));
    await page.goto('/commander/tournaments/demo/public', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('public-result-totals')).toContainText('101 Players');
    await expect(page.getByTestId('public-result-totals')).toContainText('16 Paid Places');
    for (const label of ['Amanda J.', '$2,790', '160', '$16,000', '$120']) {
      await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    }
    await expect(page.getByText('$3,500', { exact: true })).toHaveCount(0);
    const feed = page.getByTestId('public-live-media-feed');
    await expect(feed.getByText('Congratulations!')).toHaveCount(0);
    photo = true;
    await page.clock.runFor(36000);
    await expect(feed).toContainText('Congratulations!');
    await expect(feed.getByAltText('Winner Photo')).toHaveAttribute('src', '/favicon.ico');
    const lead = feed.locator('article').first();
    for (const label of ['Winner Photo', 'Level 4', 'By Floor Desk', 'Blinds 500 / 1,000', 'Ante 1,000']) {
      await expect(lead).toContainText(label);
    }
    await expect(lead.locator('time')).toHaveAttribute('datetime', '2026-01-02T00:00:00Z');
    await expect(lead.locator('p')).toHaveCount(2);
    await expect(feed).toContainText('Amanda J. wins Afternoon Deepstack');
    await expect(feed.locator('article')).toHaveCount(20);
    await feed.getByRole('button',{name:/Photo Gallery/}).click();
    await expect(feed.locator('article')).toHaveCount(1);
    await feed.getByRole('button',{name:'All Stories'}).click();
    await feed.getByRole('button',{name:'Show Earlier Updates'}).click();
    await expect(feed.locator('article').nth(22)).toContainText('Story 0');
    await expect(feed.locator('article').last()).toContainText('Maya Chen Scoops');
    await expect(feed.locator('article').last().locator('time')).toHaveCount(0);
    await expect(feed.locator('article')).toHaveCount(24);
    await page.locator('a[href="#standings"]').click();
    await expect(page.locator('#standings')).toBeInViewport();
    const finisherCard = page.getByTestId('public-finisher-card');
    await expect(finisherCard).toBeVisible();
    await expect(finisherCard).toContainText('CHAMPION');
    await expect(finisherCard).toContainText('VER-');
    await expect(page.getByTestId('public-finisher-copy-btn')).toBeVisible();

  });

  test('Public Hub renders QR deep-link, Find My Seat, Seat Availability Meter, .ics subscribe, Satisfaction Pulse & EN/ES toggle', async ({ page }) => {
    await installWave4To6ApiMocks(page, { onBreak: false });

    await page.goto(`/commander/tournaments/${DEMO_TOURNAMENT_ID}/public?prereg=PREREG-TEST-1234`, {
      waitUntil: 'domcontentloaded',
    });

    // 1. QR Deep-Link verified card
    const deepLinkCard = page.getByTestId('public-qr-deeplink-card');
    await expect(deepLinkCard).toBeVisible();
    await expect(deepLinkCard).toContainText('PREREG-TEST-1234');
    await expect(deepLinkCard).toContainText('Fast-Track Pre-Reg Verified');

    // 2. Find My Seat interactive lookup
    const findSeatBar = page.getByTestId('public-find-my-seat-bar');
    await expect(findSeatBar).toBeVisible();
    await findSeatBar.locator('input').fill('Maya');
    await expect(findSeatBar).toContainText('Maya Chen');
    await expect(findSeatBar).toContainText('Table 4');
    await expect(findSeatBar).toContainText('Seat 7');

    // 3. Wave 6 Live Seat Availability & Wait-Time Meter
    const seatMeter = page.getByTestId('public-seat-availability-meter');
    await expect(seatMeter).toBeVisible();
    await expect(seatMeter).toContainText('12 Open Seats Now');

    // 4. Wave 6 Subscribe To Schedule (.ics) link
    const icsLink = page.getByTestId('public-ics-subscribe-link');
    await expect(icsLink).toBeVisible();
    await expect(icsLink).toHaveAttribute(
      'href',
      `/api/commander/tournaments?venue_id=${DEMO_VENUE_ID}&format=ics`
    );

    // 5. Wave 6 1-Tap Post-Event Player Satisfaction Pulse
    const pulseCard = page.getByTestId('public-satisfaction-pulse-card');
    await expect(pulseCard).toBeVisible();
    await page.getByTestId('pulse-structure-star-5').click();
    await page.getByTestId('pulse-dealers-star-4').click();
    await page.getByTestId('pulse-room-star-5').click();
    await page.getByTestId('public-satisfaction-submit-btn').click();
    const summaryBadge = page.getByTestId('public-satisfaction-summary-badge');
    await expect(summaryBadge).toBeVisible();
    await expect(summaryBadge).toContainText('Avg 4.7 / 5');
    await expect(summaryBadge).toContainText('NPS 100');

    // 6. Bilingual EN / ES toggle
    const langToggle = page.getByTestId('public-bilingual-toggle');
    await expect(langToggle).toHaveText('EN / ES');
    await langToggle.click();
    await expect(langToggle).toHaveText('ES / EN');

    // 7. Wave 8 Alternates Queue badge, Live Media Updates Feed, Wallet Pass & Shareable Finisher Card
    const altBadge = page.getByTestId('public-alternates-queue-badge');
    await expect(altBadge).toBeVisible();
    await expect(altBadge).toContainText('Alternates Queue: 4 Waiting');

    const mediaFeed = page.getByTestId('public-live-media-feed');
    await expect(mediaFeed).toBeVisible();
    await expect(mediaFeed).toContainText('Maya Chen Scoops Massive 180k Pot With Pocket Aces');
    await expect(mediaFeed).toContainText('notable hand');

    const walletCard = page.getByTestId('public-wallet-pass-card');
    await expect(walletCard).toBeVisible();
    await expect(walletCard).toContainText('CMD-');
    await expect(page.getByTestId('public-wallet-pass-download-btn')).toBeVisible();

    await expect(page.getByTestId('public-finisher-card')).toHaveCount(0);
    await expect(page.getByTestId('public-branded-winner-social-card')).toHaveCount(0);
  });

  test('OBS Stream Overlay renders ?widget=mixed-game and ?widget=pots-leaderboard', async ({ page }) => {
    await installWave4To6ApiMocks(page, { onBreak: false });

    await page.goto(
      `/commander/displays/stream-overlay?tournamentId=${DEMO_TOURNAMENT_ID}&venueId=${DEMO_VENUE_ID}&widget=mixed-game`,
      { waitUntil: 'domcontentloaded' }
    );
    const mixedWidget = page.getByTestId('stream-mixed-game-widget');
    await expect(mixedWidget).toBeVisible();
    await expect(mixedWidget).toContainText('Mixed-Game Rotation');
    await expect(mixedWidget).toContainText('Omaha Hi-Lo');

    await page.goto(
      `/commander/displays/stream-overlay?tournamentId=${DEMO_TOURNAMENT_ID}&venueId=${DEMO_VENUE_ID}&widget=pots-leaderboard`,
      { waitUntil: 'domcontentloaded' }
    );
    const potsWidget = page.getByTestId('stream-pots-leaderboard-widget');
    await expect(potsWidget).toBeVisible();
    await expect(potsWidget).toContainText('Player Of The Series');
    await expect(potsWidget).toContainText('Maya C.');
    await expect(potsWidget).toContainText('420 Pts');
  });

  test('OBS Stream Overlay renders ?widget=seat-availability and break-only ?widget=sponsor-break', async ({ page }) => {
    // 1. Live seat-availability widget
    await installWave4To6ApiMocks(page, { onBreak: false });
    await page.goto(
      `/commander/displays/stream-overlay?tournamentId=${DEMO_TOURNAMENT_ID}&venueId=${DEMO_VENUE_ID}&widget=seat-availability`,
      { waitUntil: 'domcontentloaded' }
    );
    const availWidget = page.getByTestId('stream-seat-availability-widget');
    await expect(availWidget).toBeVisible();
    await expect(availWidget).toContainText('12 Open Seats Now');

    // 2. sponsor-break during active play stays transparent (zero sponsor card, zero shot clocks)
    await page.goto(
      `/commander/displays/stream-overlay?tournamentId=${DEMO_TOURNAMENT_ID}&venueId=${DEMO_VENUE_ID}&widget=sponsor-break`,
      { waitUntil: 'domcontentloaded' }
    );
    await expect(page.getByTestId('stream-sponsor-break-standby')).toBeAttached();
    await expect(page.getByTestId('stream-sponsor-break-widget')).toHaveCount(0);

    // 3. sponsor-break during scheduled break displays sponsor spotlight
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await installWave4To6ApiMocks(page, { onBreak: true });
    await page.goto(
      `/commander/displays/stream-overlay?tournamentId=${DEMO_TOURNAMENT_ID}&venueId=${DEMO_VENUE_ID}&widget=sponsor-break`,
      { waitUntil: 'domcontentloaded' }
    );
    const sponsorWidget = page.getByTestId('stream-sponsor-break-widget');
    await expect(sponsorWidget).toBeVisible();
    await expect(sponsorWidget).toContainText('Smarter.Poker High Stakes Lounge');
    await expect(sponsorWidget).toContainText('Championship Series Dinner Break Special');
    await expect(sponsorWidget).toContainText('Break Timer');
  });

  test('OBS Stream Overlay renders Wave 8 ?widget=mystery-bounty podium with zero shot clocks', async ({ page }) => {
    await installWave4To6ApiMocks(page, { onBreak: false });
    await page.goto(
      `/commander/displays/stream-overlay?tournamentId=${DEMO_TOURNAMENT_ID}&venueId=${DEMO_VENUE_ID}&widget=mystery-bounty`,
      { waitUntil: 'domcontentloaded' }
    );

    const mbWidget = page.getByTestId('stream-mystery-bounty-widget');
    await expect(mbWidget).toBeVisible();
    await expect(mbWidget).toContainText('Mystery Bounty Podium');
    await expect(mbWidget).toContainText('1x $25,000');
    await expect(mbWidget).toContainText('2x $10,000');
    await expect(mbWidget).toContainText('$45,000');

    const revealBanner = page.getByTestId('stream-mystery-bounty-reveal');
    await expect(revealBanner).toBeVisible();
    await expect(revealBanner).toContainText('Live Podium Reveal');
    await expect(revealBanner).toContainText('Maya C.');
    await expect(revealBanner).toContainText('$25,000');

    // Shot clocks must NEVER appear on wall TVs / stream overlays
    await expect(mbWidget).not.toContainText('Shot Clock');
  });
});
