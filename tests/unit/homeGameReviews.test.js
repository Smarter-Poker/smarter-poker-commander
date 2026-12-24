// @vitest-environment jsdom
/**
 * Home game reviews (2026-12-22).
 *  - The World Hub form sends `review_text`; the route read only `comment`, so
 *    the review was answered 201 and its text was thrown away.
 *  - The form said "Thanks For Your Review" whatever the save returned.
 *  - The public read returned reviews staff had hidden, with who hid them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdh, routePath } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: reviews, CATEGORY_COLUMNS } = await import(routePath('pages/api/home-games/events/[id]/reviews.js'));
const { default: PlayerRating, REVIEW_CATEGORIES } = await import(routePath('vendor/commander-shared/src/components/commander/home-games/PlayerRating.jsx'));
const GAME = '22222222-2222-4222-8222-222222222222';
const headers = { authorization: 'Bearer tok' };

beforeEach(() => {
  resetCmdh({
    commander_home_games: [{ id: GAME, host_id: 'host', status: 'completed' }],
    commander_home_rsvps: [{ id: 'r', game_id: GAME, user_id: 'p1', response: 'yes', is_confirmed: true }],
    commander_home_game_reviews: [],
  }, { tok: { id: 'p1', email: 'p1@example.invalid' } });
});
afterEach(cleanup);

describe('POST and GET reviews', () => {
  const post = (body) => call(reviews, { method: 'POST', query: { id: GAME }, headers, body });
  const stored = () => harness.db.tables.commander_home_game_reviews[0];

  it('stores the written review the form sends', async () => {
    const res = await post({ rating: 4, review_text: '  Great Game  ', game_quality: 5 });
    expect(res.statusCode).toBe(201);
    expect(stored()).toMatchObject({ rating: 4, review_text: 'Great Game', reviewer_id: 'p1' });
  });
  it('writes only columns the live table has', async () => {
    await post({ rating: 4, review_text: 'x', game_quality: 5, host_rating: 5, location_rating: 5 });
    const live = JSON.parse(readFileSync('scripts/ci/commander-schema-manifest.json', 'utf8'));
    const tables = live.tables || live;
    const columns = Object.keys(tables.commander_home_game_reviews);
    for (const key of Object.keys(harness.db.writes[0].payload)) expect(columns, key).toContain(key);
  });
  it('stores every star the form can send, and nothing for one left out', async () => {
    expect(CATEGORY_COLUMNS).toEqual(REVIEW_CATEGORIES.map((c) => c.key));
    await post({ rating: 4, game_quality: 5, location_rating: 2 });
    expect(stored()).toMatchObject({ rating: 4, game_quality: 5, location_rating: 2 });
    expect(stored()).not.toHaveProperty('host_rating');
  });
  it.each([0, 6, 2.5, '5', true])('refuses a category rating of %j', async (stars) => {
    expect((await post({ rating: 4, host_rating: stars })).statusCode).toBe(400);
    expect(harness.db.tables.commander_home_game_reviews).toHaveLength(0);
  });
  it('waits for the game to finish, and never lets a host review their own', async () => {
    const [game] = harness.db.tables.commander_home_games;
    game.status = 'scheduled';
    expect((await post({ rating: 5 })).body.error.code).toBe('GAME_NOT_FINISHED');
    Object.assign(game, { status: 'completed', host_id: 'p1' });
    expect((await post({ rating: 5 })).body.error.code).toBe('HOST_CANNOT_REVIEW');
    harness.db.tables.commander_home_games.length = 0;
    expect((await post({ rating: 5 })).statusCode).toBe(404);
    expect(harness.db.tables.commander_home_game_reviews).toHaveLength(0);
  });
  it('goes by the host\'s check-ins when there are any', async () => {
    const rsvps = harness.db.tables.commander_home_rsvps;
    rsvps.push({ id: 'r2', game_id: GAME, user_id: 'p2', response: 'yes', checked_in_at: '2026-12-20T02:00:00Z' });
    expect((await post({ rating: 5 })).body.error.code).toBe('NOT_ATTENDED');
    rsvps[0].checked_in_at = '2026-12-20T02:05:00Z';
    expect((await post({ rating: 5 })).statusCode).toBe(201);
  });
  it('still accepts the old name', async () => {
    await post({ rating: 4, comment: 'Old Client' });
    expect(stored().review_text).toBe('Old Client');
  });
  it.each([[{ rating: 6 }], [{ rating: 4.5 }], [{ rating: 4, review_text: 'x'.repeat(2001) }], [{ rating: 4, review_text: { a: 1 } }]])('refuses %j', async (body) => {
    expect((await post(body)).statusCode).toBe(400);
    expect(harness.db.tables.commander_home_game_reviews).toHaveLength(0);
  });
  it('reads back the text and leaves hidden reviews out of the list and the average', async () => {
    harness.db.tables.commander_home_game_reviews.push(
      { id: 'a', game_id: GAME, reviewer_id: 'p1', rating: 5, review_text: 'Great', is_hidden: false, created_at: '2026-12-02' },
      { id: 'b', game_id: GAME, reviewer_id: 'p2', rating: 1, review_text: 'Abuse', is_hidden: true, hidden_by: 'staff', created_at: '2026-12-01' },
      { id: 'c', game_id: GAME, reviewer_id: 'p3', rating: 5, review_text: 'Before The Column', is_hidden: null, created_at: '2026-11-01' });
    const res = await call(reviews, { method: 'GET', query: { id: GAME } });
    expect(res.body.data.reviews.map((r) => r.review_text)).toEqual(['Great', 'Before The Column']);
    expect(res.body.data).toMatchObject({ average_rating: 5, total_reviews: 2 });
  });
});

describe('the review form', () => {
  const submit = async (onSubmit) => {
    render(createElement(PlayerRating, { event: { title: 'Friday' }, onSubmit }));
    fireEvent.click(screen.getAllByRole('button')[4]);
    fireEvent.change(screen.getByPlaceholderText('How Was The Game?'), { target: { value: 'Great Game' } });
    fireEvent.click(screen.getByText('Submit Review'));
  };
  it.each([['a false result', () => false], ['a rejection', async () => { throw new Error('You Already Reviewed This Game'); }]])('%s keeps the form and what was written', async (_name, onSubmit) => {
    await submit(onSubmit);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Not Saved|Already Reviewed/);
    expect(screen.getByPlaceholderText('How Was The Game?').value).toBe('Great Game');
    expect(screen.queryByText('Thanks For Your Review')).toBeNull();
  });
  it('a saved review is thanked, and two presses send one', async () => {
    let finish;
    const onSubmit = vi.fn(() => new Promise((ok) => { finish = ok; }));
    await submit(onSubmit);
    fireEvent.click(screen.getByText(/Submit/));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({ rating: 5, review_text: 'Great Game' });
    finish(true);
    await waitFor(() => expect(screen.getByText('Thanks For Your Review')).toBeTruthy());
  });
  it('sends the category stars that were set; pressing one twice takes it back', async () => {
    const onSubmit = vi.fn(() => true);
    render(createElement(PlayerRating, { event: { title: 'Friday' }, onSubmit }));
    fireEvent.click(screen.getByLabelText('Overall 4 Stars'));
    fireEvent.click(screen.getByLabelText('Host 5 Stars'));
    fireEvent.click(screen.getByLabelText('Location 1 Star'));
    fireEvent.click(screen.getByLabelText('Location 1 Star'));
    fireEvent.click(screen.getByText('Submit Review'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ rating: 4, host_rating: 5, review_text: undefined }));
  });
});
