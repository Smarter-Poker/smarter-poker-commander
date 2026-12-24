/** Display boards 2026-12-23: player pictures, one-tap schedules, and the layout rules that keep blocks apart. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { attachPlayerPhotos, playerPhotoIds } from '../../src/lib/commander/playerPhotos';
import { distinctPlayerAvatars, ILLUSTRATED_PLAYER_AVATARS } from '../../src/lib/commander/playerAvatar';
import { announcementScheduleError, resolveAnnouncementSchedule, scheduleChoiceFor } from '../../src/lib/commander/announcementForm';

const read = (p) => readFileSync(resolve(__dirname, '../..', p), 'utf8');
const U1 = '11111111-1111-4111-8111-111111111111';
const db = (tables) => ({ from: (t) => ({ select: () => ({ in: async (_c, ids) => {
  if (tables[t] instanceof Error) return { data: null, error: tables[t] };
  return { data: (tables[t] || []).filter((r) => ids.includes(String(r.id))), error: null };
} }) }) });

describe('player pictures', () => {
  it('reads ids from the row or its player key', () => {
    expect(playerPhotoIds({ player_key: 'm:42' })).toEqual({ memberId: '42', userId: null });
    expect(playerPhotoIds({ player_key: `p:${U1}` })).toEqual({ memberId: null, userId: U1 });
    expect(playerPhotoIds({ player_id: 'not-a-uuid' }).userId).toBe(null);
  });
  it('uses the linked profile photo, then the club photo, then null', async () => {
    const rows = await attachPlayerPhotos(db({
      commander_members: [
        { id: '1', user_id: U1, photo_url: 'https://cdn.example.com/club1.jpg' },
        { id: '2', user_id: null, photo_url: 'https://cdn.example.com/club2.jpg' },
        { id: '3', user_id: null, photo_url: null },
      ],
      profiles: [{ id: U1, avatar_url: 'https://cdn.example.com/profile.jpg' }],
    }), [{ player_key: 'm:1' }, { player_key: 'm:2' }, { player_key: 'm:3' }]);
    expect(rows.map((r) => r.avatar_url)).toEqual(['https://cdn.example.com/profile.jpg', 'https://cdn.example.com/club2.jpg', null]);
  });
  it('a failed photo read never takes the standings down', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rows = [{ player_key: 'm:1', points: 9 }];
    expect(await attachPlayerPhotos(db({ commander_members: new Error('down') }), rows)).toBe(rows);
    warn.mockRestore();
  });
  it('gives every row its own illustrated avatar until the art runs out', () => {
    const names = ILLUSTRATED_PLAYER_AVATARS.map((_, i) => `Player ${i}`);
    expect(new Set(distinctPlayerAvatars(names)).size).toBe(names.length);
  });
  it('career pictures come from the staff route; the public one stays picture-free', () => {
    const pub = read('pages/api/public/league-career.js');
    expect(pub).not.toContain('avatar');
    expect(pub).not.toContain('attachPlayerPhotos');
    const staff = read('pages/api/leagues/career.js');
    expect(staff).toContain('await guardStaffOrTvRead(req, res, getSupabase)');
    expect(staff).toContain('denyCrossVenue(');
    expect(staff).toContain("'private, no-store'");
  });
  it('no leaderboard row draws a letter', () => {
    const src = read('pages/commander/displays/leaderboard.js');
    expect(src).toContain('<PlayerPhoto');
    expect(src).not.toMatch(/charAt\(0\)\?*\.toUpperCase/);
  });
});

describe('announcement schedule choices', () => {
  const now = Date.parse('2026-12-23T06:00:00Z');
  it('counts the length from the start, or from now', () => {
    expect(resolveAnnouncementSchedule({}, { start: 'now', show: '30' }, now).expires_at).toBe('2026-12-23T06:30:00.000Z');
    const later = resolveAnnouncementSchedule({ starts_at: '2026-12-23T08:00:00Z' }, { start: 'later', show: '60' }, now);
    expect(later.expires_at).toBe('2026-12-23T09:00:00.000Z');
    expect(announcementScheduleError(later, now)).toBe(null);
  });
  it('Now and Until Removed clear any old dates', () => {
    expect(resolveAnnouncementSchedule({ starts_at: 'x', expires_at: 'y' }, { start: 'now', show: 'none' }, now)).toMatchObject({ starts_at: '', expires_at: '' });
  });
  it('editing keeps the stored dates', () => {
    expect(scheduleChoiceFor({ starts_at: 'a', expires_at: 'b' })).toEqual({ start: 'later', show: 'custom' });
  });
});

describe('layout', () => {
  it('all three boards keep staff keys in their own bar and use the one-line ticker', () => {
    for (const f of ['announcements', 'promotions', 'leaderboard']) {
      const src = read(`pages/commander/displays/${f}.js`);
      expect(src, f).toContain('data-display-staff-bar');
      expect(src, f).toContain('<BoardTicker');
      expect(src, f).not.toContain('<DealerTicker');
    }
  });
  it('the manager replaces the stage on narrow screens', () => {
    expect(read('src/components/commander/displays/AnnouncementsBoard.module.css')).toMatch(/data-managing='true'\] \.stage \{ display: none; \}/);
  });
});
