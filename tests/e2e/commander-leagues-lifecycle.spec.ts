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
    if (path === '/public/league-sponsor-track') {
      return route.fulfill({ headers, json: { success: true, data: { tracked: true } } });
    }
    if (path === '/public/league-career') {
      return route.fulfill({
        headers,
        json: {
          success: true,
          data: {
            venue_id: VENUE_ID,
            seasons_counted: 4,
            leaders: [
              {
                rank: 1,
                player_name: 'Elena Vance',
                titles: 2,
                lifetime_points: 1840,
                career_wins: 9,
                career_final_tables: 16,
                best_season_points: 540,
              },
              {
                rank: 2,
                player_name: 'Marcus Sterling',
                titles: 1,
                lifetime_points: 1520,
                career_wins: 6,
                career_final_tables: 12,
                best_season_points: 465,
              },
            ],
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
        if (view === 'integrity') {
          const merged = actionsCalled.some(a => a.action === 'merge_duplicate_alias');
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: {
                issues: merged
                  ? []
                  : [
                      {
                        id: 'iss-dup-1',
                        type: 'duplicate_player',
                        severity: 'high',
                        summary: 'Possible duplicate alias: Elena V. -> Elena Vance',
                        source_key: 'm:dup-elena',
                        target_key: 'p:u1',
                      },
                    ],
                checked_at: '2026-12-15T06:00:00.000Z',
              },
            },
          });
        }
        if (view === 'sponsor_roi') {
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: {
                sponsor_name: 'Lone Star Brewing',
                totals: { impressions: 1420, clicks: 89, ctr_pct: 6.27 },
                surfaces: [
                  { surface: 'embed', impressions: 820, clicks: 64, ctr_pct: 7.8 },
                  { surface: 'tv', impressions: 600, clicks: 25, ctr_pct: 4.17 },
                ],
              },
            },
          });
        }
        if (view === 'roster_requests') {
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: {
                requests: [
                  {
                    id: 'req-1',
                    team_name: 'Aces High',
                    captain_name: 'Elena Vance',
                    request_type: 'sub_request',
                    target_player_name: 'Jordan Patel',
                    replacing_player_name: 'Devon Brooks',
                    notes: 'Travel week sub',
                    status: 'pending',
                    created_at: '2026-12-14T20:00:00.000Z',
                  },
                ],
              },
            },
          });
        }
        if (view === 'health') {
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: {
                race_competitiveness: 'Tight Race',
                leader_gap: 65,
                dues_collection_pct: 82,
                dues_paid_count: 34,
                enrolled_count: 42,
                repeat_retention_pct: 76,
                one_and_done_count: 6,
              },
            },
          });
        }
        if (view === 'bubble_watch') {
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: {
                leader: { player_name: 'Elena Vance', points: 420 },
                top_climbers: [{ player_name: 'Elena Vance', rank: 1, rank_delta: 3 }],
                newly_clinched: [{ player_name: 'Elena Vance', rank: 1 }],
                bubble_players: [
                  { player_name: 'Marcus Sterling', rank: 2, points_from_cut: 0, qualified: true },
                  { player_name: 'Devon Brooks', rank: 3, points_from_cut: 65, qualified: false },
                ],
              },
            },
          });
        }
        if (view === 'readiness') {
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: {
                ready: false,
                checks: [
                  { id: 'rules_locked', label: 'Scoring Rules Locked', passed: true, detail: 'Rulebook Locked With Digest' },
                  { id: 'open_disputes', label: 'Zero Open Player Disputes', passed: true, detail: 'No Open Questions' },
                  { id: 'cut_line_ties', label: 'No Unresolved Cut-Line Ties', passed: true, detail: 'Clean Cut Line' },
                  { id: 'dues_settled', label: 'Qualifier Dues Settled', passed: true, detail: 'All Qualifiers Paid' },
                  { id: 'standings_finalized', label: 'Final Standings Published', passed: false, detail: 'Publish Standings Before Finale' },
                ],
                w2g_alerts: [
                  { place: 1, player_name: 'Elena Vance', amount: 5200 },
                ],
              },
            },
          });
        }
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
      if (body.action === 'launch_toc_finale') {
        return route.fulfill({ headers, json: { success: true, data: { tournament_id: 'toc-1', registered_count: 18, print_jobs_queued: 18 } } });
      }
      if (body.action === 'rollover_season') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              new_league_id: 'c0000000-0000-4000-8000-000000000909',
              name: body.name || 'Austin Championship League',
              season: body.season || 'Q1 2027',
              carried_members: 42,
              defending_champion: 'Elena Vance',
            },
          },
        });
      }
      if (body.action === 'import_csv') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              preview_rows: [{ player_name: 'Elena Vance', points: 420, events_played: 4, wins: 2, cashes: 3 }],
              matched_count: 1,
              new_count: 0,
              imported_count: body.dry_run ? 0 : 1,
            },
          },
        });
      }
      if (body.action === 'merge_duplicate_alias') {
        return route.fulfill({ headers, json: { success: true, data: { merged: true } } });
      }
      if (body.action === 'review_roster_request') {
        return route.fulfill({ headers, json: { success: true, data: { request_id: body.request_id, status: body.decision } } });
      }
      if (body.action === 'send_segmented_broadcast') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              sent: 14,
              skipped_quiet_hours: 1,
              skipped_rg: 1,
              segment: body.segment || 'all_active',
            },
          },
        });
      }
      if (body.action === 'push_circuit_rules') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              updated_feeders: 1,
              feeder_names: ['Dallas Feeder'],
            },
          },
        });
      }
      if (body.action === 'pay_dues_comp') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              paid: true,
              amount: 50,
              remaining_comp_balance: 125,
            },
          },
        });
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

  // Standings tab shows Owner Season Health, Bubble Watch, Integrity Check banner, Cut Line, Clinched, Qualified, and Semi-Final badges
  const seasonHealth = dialog.getByTestId('league-season-health');
  await expect(seasonHealth).toBeVisible();
  await expect(seasonHealth.getByText('Tight Race')).toBeVisible();
  await expect(seasonHealth.getByText('82%')).toBeVisible();
  await expect(seasonHealth.getByText('76%')).toBeVisible();

  const bubbleWatch = dialog.getByTestId('league-bubble-watch');
  await expect(bubbleWatch).toBeVisible();
  await expect(bubbleWatch.getByText('Top Climbers')).toBeVisible();
  await expect(bubbleWatch.getByText('Bubble Players')).toBeVisible();
  await expect(bubbleWatch.getByText(/Devon Brooks/)).toBeVisible();

  const integrityBanner = dialog.getByTestId('league-integrity-banner');
  await expect(integrityBanner).toBeVisible();
  await expect(integrityBanner.getByText(/Possible duplicate alias/)).toBeVisible();
  await integrityBanner.getByRole('button', { name: 'Merge Alias' }).click();
  await expect.poll(() => actionsCalled.some(a => a.action === 'merge_duplicate_alias' && a.source_key === 'm:dup-elena')).toBe(true);

  await expect(dialog.getByText('Elena Vance', { exact: true })).toBeVisible();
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

  // Season tab: Phase 7 Pre-Finale Readiness Gate & Segmented Broadcast + Phase 6 TOC Finale, Roll Over Season, Sponsor ROI, Locked Rulebook Digest, Regional Circuit Rollup, and Social Auto-Post
  await dialog.getByRole('tab', { name: 'Season' }).click();
  const readinessGate = dialog.getByTestId('league-readiness-gate');
  await expect(readinessGate).toBeVisible();
  await expect(readinessGate.getByText('Scoring Rules Locked')).toBeVisible();
  await expect(readinessGate.getByText('Final Standings Published')).toBeVisible();
  await expect(readinessGate.getByTestId('league-w2g-alert')).toBeVisible();
  await expect(readinessGate.getByText(/5,200/)).toBeVisible();

  const broadcastCard = dialog.getByTestId('league-segmented-broadcast');
  await expect(broadcastCard).toBeVisible();
  await broadcastCard.locator('select').selectOption('bubble');
  await broadcastCard.getByPlaceholder('Double Points Night Starts At 7 PM').fill('Final Week Bubble Push Starts Friday');
  await broadcastCard.getByRole('button', { name: 'Send Segment Broadcast' }).click();
  await expect.poll(() => actionsCalled.some(a => a.action === 'send_segmented_broadcast' && a.segment === 'bubble' && a.message === 'Final Week Bubble Push Starts Friday')).toBe(true);
  await expect(broadcastCard.getByText(/Sent To 14 Players/)).toBeVisible();

  await expect(dialog.getByTestId('sponsor-roi-card')).toBeVisible();
  await expect(dialog.getByText(/1,420 Impressions/)).toBeVisible();
  await expect(dialog.getByText(/6\.27% CTR/)).toBeVisible();

  await dialog.getByRole('button', { name: 'Launch TOC Finale' }).click();
  await expect.poll(() => actionsCalled.some(a => a.action === 'launch_toc_finale')).toBe(true);
  await expect(dialog.getByText(/18 Registered · 18 Print Jobs Queued/)).toBeVisible();

  await dialog.getByRole('button', { name: 'Roll Over To Next Season' }).click();
  await expect.poll(() => actionsCalled.some(a => a.action === 'rollover_season' && a.carry_roster === true && a.tag_defending_champion === true)).toBe(true);
  await expect(dialog.getByText(/42 Carried/)).toBeVisible();

  await expect(dialog.getByText(/Verification Digest: LG-/)).toBeVisible();
  await expect(dialog.getByText(/Regional Circuit Rollup/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Push Rules & Sponsor To Feeders' }).click();
  await expect.poll(() => actionsCalled.some(a => a.action === 'push_circuit_rules' && a.include_sponsor === true)).toBe(true);
  await expect(dialog.getByText(/Updated 1 Feeders/)).toBeVisible();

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
