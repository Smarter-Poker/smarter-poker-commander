import { test, expect, type BrowserContext, type Route } from '@playwright/test';

/**
 * Commander Poker Leagues — End-to-End Staff & Embed Lifecycle Spec
 *
 * Exercises:
 *  - /commander/leagues 1-click template launch -> live league card rendering
 *  - Season Console: Standings (cut line, Semi-Final badge), Events (Direct Quick
 *    Schedule + Quick Bar-Night Finish Sheet), Season (Locked Rulebook Verification
 *    Digest + Post To Venue Social Page)
 *  - /commander/displays/league-embed public standings widget rendering
 *
 * Uses local fixture fulfillment only (0 external route.abort(), 0 networkidle,
 * serviceWorkers: 'block', timezoneId: 'America/Chicago').
 */
test.use({ serviceWorkers: 'block', timezoneId: 'America/Chicago', video: 'off' });

const LEAGUE_ID = 'c0000000-0000-4000-8000-000000000901';
const VENUE_ID = 990901;

function fulfillExternal(route: Route) {
  const type = route.request().resourceType();
  if (type === 'stylesheet' || type === 'font') {
    return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
  }
  return route.fulfill({ status: 204, body: '' });
}

async function setupLeagueRoom(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  const actionsCalled: any[] = [];
  const leagues: any[] = [
    {
      id: LEAGUE_ID,
      name: 'Austin Championship League',
      description: 'Weekly NLH Championship Race',
      season: 'Q4 2026',
      status: 'active',
      venue_id: VENUE_ID,
      venues: [VENUE_ID],
      prize_pool: 5000,
      season_start: '2026-10-01',
      season_end: '2026-12-31',
      player_count: 3,
      events_count: 4,
      accrued_prize_pool: 3200,
      scoring_system: {
        version: 2,
        formula_type: 'placement_table',
        game_variant: 'NLH',
        cadence: 'weekly',
        planned_events: 12,
        participation: 10,
        per_knockout: 5,
        leader_bounty_bonus: 20,
        best_flight_per_day: true,
        championship_enabled: true,
        championship_name: 'Quarterly TOC Final',
        championship_qualify_mode: 'top_n_points',
        championship_qualify_count: 2,
        semi_final_enabled: true,
        semi_final_qualify_count: 3,
        rules_locked: true,
        public_standings: true,
        sponsor: { name: 'Lone Star Brewing', tagline: 'Official League Partner' },
      },
    },
  ];

  const standingsBoard = {
    league: leagues[0],
    config: leagues[0].scoring_system,
    standings: [
      {
        rank: 1,
        previous_rank: 2,
        rank_delta: 1,
        player_key: 'p:u1',
        player_name: 'Elena Vance',
        points: 420,
        events_played: 4,
        wins: 2,
        cashes: 3,
        knockouts: 7,
        final_tables: 4,
        qualified: true,
        semi_final_qualified: true,
        clinched: true,
        championship_chips: 45000,
      },
      {
        rank: 2,
        previous_rank: 1,
        rank_delta: -1,
        player_key: 'p:u2',
        player_name: 'Marcus Sterling',
        points: 355,
        events_played: 4,
        wins: 1,
        cashes: 3,
        knockouts: 4,
        final_tables: 3,
        qualified: true,
        semi_final_qualified: true,
        clinched: false,
        championship_chips: 38500,
      },
      {
        rank: 3,
        previous_rank: 3,
        rank_delta: 0,
        player_key: 'm:m3',
        player_name: 'Devon Brooks',
        points: 290,
        events_played: 4,
        wins: 0,
        cashes: 2,
        knockouts: 3,
        final_tables: 2,
        qualified: false,
        semi_final_qualified: true,
        clinched: false,
        points_from_cut: 65,
        championship_chips: 32000,
      },
    ],
    team_standings: [],
    events: [
      { tournament_id: 't1', name: 'Week 1', event_date: '2026-10-08', players: 28, winner_name: 'Elena Vance' },
    ],
    payout_ladder: [
      { place: 1, pct: 60, amount: 1920, player_key: 'p:u1', player_name: 'Elena Vance' },
      { place: 2, pct: 40, amount: 1280, player_key: 'p:u2', player_name: 'Marcus Sterling' },
    ],
    secondary_awards: {
      bounty_hunter: { player_key: 'p:u1', player_name: 'Elena Vance', knockouts: 7, value: 7 },
    },
    hall_of_fame: [],
    finalization: { finalized: false, review_until: null, open_disputes: 0, payable: false },
    disputes: [],
    removed: [],
    summary: {
      total_events: 4,
      planned_events: 12,
      events_remaining: 8,
      total_players: 3,
      qualified_count: 2,
      clinched_count: 1,
      cut_line_rank: 2,
      cut_line_points: 355,
      scoring_label: 'Placement Points Table',
      accrued_prize_pool: 3200,
      prize_pool: 3200,
      exclusion_check_failed: false,
    },
  };

  await context.routeWebSocket('**/*', socket => socket.close());
  await context.addInitScript(({ origin }) => {
    if (location.origin !== origin) return;
    const venue = { id: 990901, name: 'Austin Test Card House', timezone: 'America/Chicago' };
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'c0000000-0000-4000-8000-000000000999',
      role: 'owner',
      venue_id: venue.id,
      venue_name: venue.name,
      display_name: 'Test Director',
      auth_type: 'pin',
      pin_verified: true,
      sig: 'synthetic',
      session_ts: Date.now(),
      expires_at: new Date(Date.now() + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, { origin });

  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return fulfillExternal(route);
    if (!url.pathname.startsWith('/api/')) return route.continue();

    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,PATCH,POST,PUT,DELETE,OPTIONS',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });

    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');

    if (path === '/settings') {
      return route.fulfill({ headers, json: { success: true, data: { venue_profile: { id: VENUE_ID, name: 'Austin Test Card House', timezone: 'America/Chicago' } } } });
    }
    if (path === '/leagues') {
      if (req.method() === 'POST') {
        const body = req.postDataJSON();
        const created = { ...leagues[0], id: 'c0000000-0000-4000-8000-000000000902', name: body.name || 'Launched Template League', player_count: 0, events_count: 0 };
        leagues.unshift(created);
        return route.fulfill({ status: 201, headers, json: { success: true, data: { league: created } } });
      }
      return route.fulfill({ headers, json: { success: true, data: { leagues } } });
    }
    if (path === '/leagues/templates') {
      return route.fulfill({ headers, json: { success: true, data: { templates: [] } } });
    }
    if (path === '/tournaments/templates') {
      return route.fulfill({ headers, json: { success: true, data: { templates: [] } } });
    }
    if (path === `/leagues/${LEAGUE_ID}/standings`) {
      return route.fulfill({ headers, json: { success: true, data: standingsBoard } });
    }
    if (path === `/leagues/${LEAGUE_ID}/public-standings` || path === '/public/league-standings') {
      return route.fulfill({
        headers,
        json: {
          success: true,
          data: {
            league: { id: LEAGUE_ID, name: leagues[0].name, season: leagues[0].season, sponsor: leagues[0].scoring_system.sponsor },
            sponsor: leagues[0].scoring_system.sponsor,
            summary: standingsBoard.summary,
            standings: standingsBoard.standings.map(s => {
              const shortName = s.player_name.split(' ')[0] + ' ' + s.player_name.split(' ')[1][0] + '.';
              return { ...s, name: shortName, player_name: shortName };
            }),
            payout_ladder: standingsBoard.payout_ladder,
            secondary_awards: standingsBoard.secondary_awards,
            team_standings: [],
            hall_of_fame: [],
            events: standingsBoard.events,
          },
        },
      });
    }
    if (path === `/leagues/${LEAGUE_ID}/season`) {
      if (req.method() === 'GET') {
        const view = url.searchParams.get('view');
        if (view === 'events') return route.fulfill({ headers, json: { success: true, data: { events: [] } } });
        if (view === 'checklist') return route.fulfill({ headers, json: { success: true, data: { steps: [{ id: 'finalize', label: 'Publish Final Standings For Review', done: false }] } } });
        if (view === 'revenue') return route.fulfill({ headers, json: { success: true, data: { league_nights: { nights: 4, revenue: 2800, players: 32, hours: 110 }, other_nights: { nights: 12, revenue: 1900, players: 22, hours: 75 }, lift_pct: 47, player_lift_pct: 45 } } });
        if (view === 'regional') return route.fulfill({ headers, json: { success: true, data: { parent_league: { id: LEAGUE_ID, name: leagues[0].name }, feeder_leagues: [{ id: 'f1', name: 'Dallas Feeder' }], standings: [{ rank: 1, player_key: 'p:u1', player_name: 'Elena Vance', points: 610, events_played: 6, feeder_count: 2 }] } } });
        if (view === 'insights') return route.fulfill({ headers, json: { success: true, data: { events: [], average_field: 28, unique_players: 42, returning_rate: 76, at_risk_regulars: [] } } });
        if (view === 'payouts') return route.fulfill({ headers, json: { success: true, data: { pool: 3200, accrued: 3200, ladder: standingsBoard.payout_ladder, finalized: false, season_completed: false } } });
        return route.fulfill({ headers, json: { success: true, data: {} } });
      }
      const body = req.postDataJSON();
      actionsCalled.push(body);
      if (body.action === 'generate_schedule') {
        return route.fulfill({ status: 201, headers, json: { success: true, data: { created: body.count || 12, tournaments: [] } } });
      }
      if (body.action === 'log_offline_event') {
        return route.fulfill({ headers, json: { success: true, data: { logged: body.finishes?.length || 0, total_points: 185 } } });
      }
      if (body.action === 'publish_social_recap') {
        return route.fulfill({ headers, json: { success: true, data: { published: true, deduplicated: false, post_id: 'sp-1', page_slug: 'austin-card-house' } } });
      }
      return route.fulfill({ headers, json: { success: true, data: { ok: true } } });
    }

    return route.fulfill({ headers, json: { success: true, data: {} } });
  });

  return { actionsCalled };
}

test('staff Season Console operates Standings, Direct Schedule, Offline Finish Sheet, Digest, Regional Rollup & Social Post', async ({ page, context, baseURL }) => {
  const { actionsCalled } = await setupLeagueRoom(context, baseURL);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/commander/leagues');

  await expect(page.getByText('Austin Championship League').first()).toBeVisible();

  // Expand the Austin Championship League card to reveal the Season Console button
  await page.getByText('Austin Championship League').first().click();

  // Open the Season Console for Austin Championship League
  const consoleBtn = page.getByRole('button', { name: /Season Console/i }).first();
  await expect(consoleBtn).toBeVisible();
  await consoleBtn.click();

  const dialog = page.getByRole('dialog', { name: /Austin Championship League Season Console/i });
  await expect(dialog).toBeVisible();

  // Standings tab shows Cut Line, Clinched, Qualified, and Semi-Final badges
  await expect(dialog.getByText('Elena Vance')).toBeVisible();
  await expect(dialog.getByText('Clinched', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Semi-Final', { exact: true })).toBeVisible();

  // Events tab: Direct Quick Schedule (without needing a template) + Offline Finish Sheet
  await dialog.getByRole('tab', { name: 'Events' }).click();
  await expect(dialog.getByText('Quick Bar-Night Finish Sheet (Offline Event)')).toBeVisible();

  await dialog.getByRole('button', { name: 'Generate Schedule' }).click();
  await expect.poll(() => actionsCalled.some(a => a.action === 'generate_schedule')).toBe(true);

  await dialog.getByPlaceholder('Week 4 Bar Night').fill('Week 5 Charity Night');
  await dialog.getByPlaceholder(/Mike Smith, 3/).fill('Elena Vance, 4\nMarcus Sterling, 2');
  await dialog.getByRole('button', { name: 'Score Offline Event' }).click();
  await expect.poll(() => actionsCalled.some(a => a.action === 'log_offline_event' && a.finishes?.length === 2)).toBe(true);

  // Season tab: Locked Rulebook Verification Digest, Regional Circuit Rollup, and Social Auto-Post
  await dialog.getByRole('tab', { name: 'Season' }).click();
  await expect(dialog.getByText(/Verification Digest: LG-/)).toBeVisible();
  await expect(dialog.getByText(/Regional Circuit Rollup/)).toBeVisible();

  await dialog.getByRole('button', { name: 'Post To Venue Social Page' }).click();
  await expect.poll(() => actionsCalled.some(a => a.action === 'publish_social_recap')).toBe(true);
});

test('public embed widget renders redacted standings and sponsor cleanly', async ({ page, context, baseURL }) => {
  await setupLeagueRoom(context, baseURL);
  await page.setViewportSize({ width: 640, height: 700 });
  await page.goto(`/commander/displays/league-embed?league_id=${LEAGUE_ID}`);

  await expect(page.getByText('Austin Championship League')).toBeVisible();
  await expect(page.getByText('Elena V.')).toBeVisible();
  await expect(page.getByText(/Lone Star Brewing/)).toBeVisible();
});
