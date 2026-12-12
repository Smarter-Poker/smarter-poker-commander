/**
 * Notifications and Streaming page audit, 2026-12-11.
 * docs/changelog/2026-12-11-notifications-streaming-audit.md names each defect.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdi, routePath } from './helpers/cmdiHarness';
import {
  notificationSendResult,
  notificationRetryResult,
  notificationDisplayType,
  composerMemberSelection
} from '../../src/lib/commander/notificationSendResult';
import { streamDelayError, canDisableHoleCardLock, startStreamBody, pickOverlayTournament } from '../../src/lib/commander/streamSettings';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));

const { default: send, isBroadcastRequest } = await import(routePath('pages/api/notifications/send.js'));
const ROOT = join(__dirname, '..', '..');
const page = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const MANAGER = staffRow('mgr-a', 12, 'manager');
const MEMBER = '11111111-1111-4111-8111-111111111111';
const MEMBER_USER = '33333333-3333-4333-8333-333333333333';
const WAITING = '22222222-2222-4222-8222-222222222222';
const SEATED = '44444444-4444-4444-8444-444444444444';

beforeEach(() => {
  resetCmdi({
    commander_staff: [MANAGER],
    commander_members: [{ id: MEMBER, user_id: MEMBER_USER, venue_id: 12, first_name: 'Pat', last_name: 'Player', membership_status: 'active' }],
    commander_waitlist: [{ id: 'w-1', venue_id: 12, player_id: WAITING, status: 'waiting' }],
    commander_player_sessions: [{ id: 's-1', venue_id: 12, player_id: SEATED, check_out_at: null }],
    commander_table_sessions: [],
    commander_games: [],
    commander_notifications: [],
  });
});
const rows = () => harness.db.tables.commander_notifications;
const post = async (body) => call(send, { method: 'POST', headers: await staffHeader(MANAGER), body });

describe('Specific Member with the default Announcement type', () => {
  it('goes to that member only, not to every active player in the room', async () => {
    // Exactly what the composer posts for audience "Specific Member".
    const res = await post({ venue_id: 12, type: 'announcement', channels: ['in_app'], message: 'Your Comp Is Ready', player_id: MEMBER });
    expect(res.statusCode).toBe(201);
    expect(rows().map((r) => r.player_id)).toEqual([MEMBER_USER]);
    expect(rows()[0].metadata.member_id).toBe(MEMBER);
    expect(rows()[0].metadata.requested_type).toBe('announcement');
  });

  it('a room-wide announcement still reaches the audience', async () => {
    const res = await post({ venue_id: 12, type: 'announcement', target: 'all', channels: ['in_app'], message: 'New Game Opening' });
    expect(res.statusCode).toBe(200);
    expect(rows().map((r) => r.player_id).sort()).toEqual([WAITING, SEATED].sort());
  });

  it('a player or a phone is never a broadcast', () => {
    expect(isBroadcastRequest({ type: 'announcement', player_id: MEMBER })).toBe(false);
    expect(isBroadcastRequest({ type: 'announcement', phone: '555-0100' })).toBe(false);
    expect(isBroadcastRequest({ type: 'announcement', target: 'all', player_id: MEMBER })).toBe(false);
    expect(isBroadcastRequest({ type: 'announcement' })).toBe(true);
    expect(isBroadcastRequest({ type: 'promotion', target: 'waitlist' })).toBe(true);
    expect(isBroadcastRequest({ type: 'promotion' })).toBe(false);
  });
});

describe('notification result helpers', () => {
  it('Retry reports the row status, not the HTTP status', () => {
    expect(notificationRetryResult({ success: true, data: { notification: { status: 'sent' } } }))
      .toEqual({ type: 'success', text: 'Delivery Retried' });
    expect(notificationRetryResult({ success: true, data: { notification: { status: 'failed', metadata: { error: 'No Phone Number Available' } } } }))
      .toEqual({ type: 'error', text: 'Retry Failed. No Phone Number Available' });
    expect(notificationRetryResult({ success: true, data: { notification: { status: 'pending' } } }).type).toBe('error');
    expect(notificationRetryResult({ success: true, data: {} }).type).toBe('error');
  });

  it('an empty audience is named, not shown as "0 Sent."', () => {
    expect(notificationSendResult({ data: { sent_count: 0, failed_count: 0, recipient_count: 0 } }))
      .toEqual({ type: 'error', text: 'No Players In That Audience Right Now. Nothing Was Sent.' });
    expect(notificationSendResult({ data: { sent_count: 3, failed_count: 0, recipient_count: 3 } }).text).toBe('3 Sent.');
  });

  it('a row is shown and filtered as the type it was sent as', () => {
    expect(notificationDisplayType({ notification_type: 'custom', metadata: { requested_type: 'announcement' } })).toBe('announcement');
    expect(notificationDisplayType({ notification_type: 'custom', metadata: { requested_type: 'alert' } })).toBe('alert');
    expect(notificationDisplayType({ notification_type: 'called_for_seat', metadata: {} })).toBe('called_for_seat');
    expect(notificationDisplayType({ type: 'promotion' })).toBe('promotion');
    expect(notificationDisplayType({})).toBe('custom');
  });

  it('a picked member is named from the member row and never keeps the last phone', () => {
    expect(composerMemberSelection({ id: MEMBER, first_name: 'Pat', last_name: 'Player', phone: '555-0100' }))
      .toEqual({ memberId: MEMBER, memberName: 'Pat Player', phone: '555-0100' });
    expect(composerMemberSelection({ id: 'm-2', first_name: 'Sam', last_name: 'Stack' }).phone).toBe('');
  });
});

describe('notifications page wiring', () => {
  const src = page('pages/commander/notifications.js');

  it('has no surface toggles that nothing reads', () => {
    expect(src).not.toMatch(/SURFACE_TARGETS|toggleSurfaceTarget|surfaces:/);
  });

  it('asks before a room-wide send and guards the send with a ref', () => {
    expect(src).toMatch(/preview=1/);
    expect(src).toMatch(/requestConfirm\(\{[\s\S]{0,400}onConfirm: \(\) => executeSendComposer\(\)/);
    expect(src).toMatch(/if \(composerBusyRef\.current \|\| !venueId\) return;/);
  });

  it('does not carry one member\'s phone to the next member', () => {
    expect(src).not.toMatch(/phone: m\.phone \|\| prev\.phone/);
  });

  it('asks the server for channel and failed rows, and keeps the list when a background refresh fails', () => {
    expect(src).toMatch(/params\.set\('channel', channelFilter\)/);
    expect(src).toMatch(/params\.set\('status', statusFilter\)/);
    expect(src).toMatch(/if \(!silent \|\| !notificationsLoadedRef\.current\)/);
  });

  it('uses the retry result and the display type', () => {
    expect(src).toMatch(/setToast\(notificationRetryResult\(json\)\)/);
    expect(src).not.toMatch(/text: 'Delivery Retried'/);
    expect(src.match(/notificationDisplayType\(n\)/g)).toHaveLength(2);
  });
});

describe('stream settings', () => {
  it('refuses a delay the server would refuse, before Save', () => {
    expect(streamDelayError('15')).toBe('');
    expect(streamDelayError('0')).toBe('');
    expect(streamDelayError('120', true)).toBe('');
    expect(streamDelayError('')).not.toBe('');
    expect(streamDelayError('-5')).not.toBe('');
    expect(streamDelayError('2.5')).not.toBe('');
    expect(streamDelayError('121')).toBe('Stream Delay Must Be Between 0 And 120 Minutes.');
    expect(streamDelayError('10', true)).toBe('Hole-Card Security Lock Requires At Least 15 Minutes Delay.');
    expect(streamDelayError('10', false)).toBe('');
  });

  it('only owner, manager and admin may turn the lock off, as the route enforces', () => {
    expect(['owner', 'manager', 'admin'].every(canDisableHoleCardLock)).toBe(true);
    expect(['floor', 'dualrate', '', undefined].some(canDisableHoleCardLock)).toBe(false);
    expect(page('src/lib/commander/roleGuard.js')).toMatch(/MANAGER_ROLES = \['owner', 'manager', 'admin'\]/);
  });

  it('Start Stream sends what the card shows, not a platform nobody chose', () => {
    expect(startStreamBody(12, { platforms: [], delay_minutes: 15, overlay_config: {} }))
      .toEqual({ venue_id: 12, platforms: [], delay_minutes: 15, overlay_config: {} });
    expect(startStreamBody(12, { platforms: ['twitch'], delay_minutes: 0, overlay_config: { streamTitle: 'A' } }))
      .toEqual({ venue_id: 12, platforms: ['twitch'], delay_minutes: 0, overlay_config: { streamTitle: 'A' } });
    expect(startStreamBody(12, null).platforms).toEqual([]);
  });
});

describe('streaming page wiring', () => {
  const src = page('pages/commander/streaming.js');

  it('a failed background poll keeps the tables on screen', () => {
    expect(src).toMatch(/if \(!silent \|\| !streamsLoadedRef\.current\)/);
  });

  it('start and stop are guarded by a ref and refresh after a refusal', () => {
    expect(src.match(/if \(busyRef\.current\) return;/g).length).toBeGreaterThanOrEqual(3);
    expect(src).toMatch(/JSON\.stringify\(startStreamBody\(venueId, stream\)\)/);
    expect(src.match(/await fetchStreams\(null, true\);\s+return;/g)).toHaveLength(2);
  });

  it('success is a confirmed success answer', () => {
    expect(src).not.toMatch(/json\?\.success === false/);
  });
});

describe('tournament overlay auto-detect', () => {
  it('prefers a live event, then an upcoming one', () => {
    expect(pickOverlayTournament([{ id: 1, status: 'scheduled' }, { id: 2, status: 'Running' }]).id).toBe(2);
    expect(pickOverlayTournament([{ id: 3, status: 'completed' }, { id: 4, status: 'registering' }]).id).toBe(4);
    expect(pickOverlayTournament([])).toBe(null);
    expect(pickOverlayTournament(null)).toBe(null);
  });

  it('keeps looking while nothing is found', () => {
    const src = page('pages/commander/displays/stream-overlay.js');
    expect(src).toMatch(/setInterval\(\(\) => setDetectAttempt\(\(n\) => n \+ 1\), AUTO_DETECT_RETRY_MS\)/);
    expect(src).toMatch(/\[router\.isReady, queryTournamentId, queryVenueId, detectAttempt\]/);
  });
});
