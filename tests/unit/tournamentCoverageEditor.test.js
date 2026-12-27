import { beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
vi.mock('../../src/lib/commander/tournamentCoverage', () => ({ publishTournamentCoverage: vi.fn() }));
const { publishTournamentCoverage } = await import('../../src/lib/commander/tournamentCoverage');
const { default: handler } = await import('../../pages/api/sync-tournament-to-club');

const { default: mediaFeed } = await import('../../pages/api/tournaments/[id]/media-feed');
const { default: clock } = await import('../../pages/api/tournaments/[id]/clock');
const { canPublishTournamentMedia } = await import('../../src/lib/commander/tournamentRoles');
const dealer = staffRow('coverage-dealer', 12, 'dealer', { permissions: { all: true } });
const eventId = '66666666-6666-4666-8666-666666666666';
const floor = staffRow('floor', 12, 'floor');
const cage = staffRow('cage', 12, 'cashier');
const elsewhere = staffRow('other', 9, 'manager');
const send = async (fields = {}, staff = floor) => call(handler, {
    method: 'POST', headers: await staffHeader(staff),
    body: {
        venue_id: 12, mode: 'update', tournament: { id: eventId },
        request_id: 'eeeeeeee-aaaa-4444-8888-111111111111', ...fields,
    },
});
const rows = () => harness.db.tables.commander_tournament_media_updates;
const event = () => harness.db.tables.commander_tournaments[0];
const upload = vi.fn();

beforeEach(() => {
    vi.clearAllMocks();
    publishTournamentCoverage.mockResolvedValue({ synced: true });
    const db = harness.reset({
        commander_staff: [floor, cage, elsewhere, dealer],
        commander_tournaments: [{
            id: eventId, status: 'scheduled', venue_id: 12, broadcast_to_smarter: true,
            poker_venues: { id: 12, is_active: true },
        }],
        commander_tournament_media_updates: [],
    });
    upload.mockResolvedValue({ error: null });
    db.client.storage = {
        from: name => ({
            upload,
            getPublicUrl: key => ({ data: { publicUrl: 'https://example.invalid/storage/v1/object/public/' + name + '/' + key } }),
        }),
    };
});

describe('Director coverage editor', () => {
    const write = (endpoint, headers, body) => call(endpoint, {
        method: 'POST', headers, query: { id: eventId }, body,
    });
    it('blocks every hand-reporting path for dealers and devices even with broad overrides', async () => {
        const paired = { 'x-device-credential': 'paired-table' };
        const desk = await staffHeader(floor);
        const forged = { text: 'Action', author_name: 'Manager', role: 'manager', headline: 'Top pair', summary: 'Top pair' };
        for (const headers of [await staffHeader(dealer), paired, { ...paired, ...desk }]) {
            for (const [endpoint, body] of [
                [clock, { action: 'tag_feature_moment' }],
                [clock, { action: 'publish_media_update' }],
                [mediaFeed, { update_type: 'hand_update' }],
                [handler, { mode: 'update', venue_id: 12, tournament: { id: eventId } }],
            ]) {
                expect([401, 403]).toContain((await write(endpoint, headers, { ...forged, ...body })).statusCode);
            }
        }
        expect(canPublishTournamentMedia({ role: 'manager', is_api_key: true })).toBe(false);
        expect(rows()).toHaveLength(0);
        expect(event().settings).toBeUndefined();
        expect(publishTournamentCoverage).not.toHaveBeenCalled();
    });

    it('accepts dealer chip counts and keeps editorial writes scoped to the signed director venue', async () => {
        Object.assign(event(), { status: 'running', settings: {}, current_level: 0, blind_structure: [] });
        const note = { action: 'tag_feature_moment', summary: 'Double up', table_number: 2 };
        expect((await write(clock, await staffHeader(elsewhere), note)).statusCode).toBe(403);
        const chips = await write(clock, await staffHeader(dealer), {
            action: 'submit_break_chips', table_number: 2, player_name: 'Player', chip_count: 5000,
            update: { headline: 'Sneaky' }, feature_moments: [{ summary: 'Untrusted' }],
        });
        expect(chips.statusCode).toBe(200);
        expect(event().settings.wave5_break_chips).toMatchObject([{ chip_count: 5000, verified_by: dealer.id }]);
        expect(event().settings.feature_moments).toBeUndefined();
        expect((await write(clock, await staffHeader(floor), note)).statusCode).toBe(200);
        expect(event().settings.feature_moments).toMatchObject([{ summary: 'Double up', table_number: 2 }]);
    });

    it('rejects cashiers, cross-venue staff, nonpublic and QA events before writes', async () => {
        for (const staff of [cage, elsewhere]) expect((await send({ text: 'News' }, staff)).statusCode).toBe(403);
        for (const changes of [
            { broadcast_to_smarter: false }, { settings: { test_batch: 'test' } },
            { poker_venues: { is_suppressed: true } }, { status: 'cancelled' },
        ]) {
            const base = { ...event() };
            Object.assign(event(), changes);
            expect((await send({ text: 'News' })).statusCode).toBe(403);
            harness.db.tables.commander_tournaments[0] = base;
        }
        expect(rows()).toHaveLength(0);
        expect(publishTournamentCoverage).not.toHaveBeenCalled();
    });

    it.each(['scheduled', 'running', 'completed'])('sanitizes and deduplicates updates when %s', async status => {
        event().status = status;
        const post = { text: 'Call 312-555-1212', share_card_meta: { photo_url: 'forged' } };
        const [a, b] = await Promise.all([send(post), send(post)]);
        expect(a.statusCode).toBe(201);
        expect(b.body.update_id).toBe(a.body.update_id);
        expect(rows()).toHaveLength(1);
        expect(rows()[0]).toMatchObject({ body_markdown: 'Call [REDACTED-PHONE]', share_card_meta: {}, venue_id: 12 });
        expect(publishTournamentCoverage).toHaveBeenCalledWith(expect.anything(), eventId, 12);
        expect((await send({ text: 'Changed text' })).statusCode).toBe(409);
    });

    it('saves a full story with a replay-safe level snapshot, skipping breaks', async () => {
        Object.assign(event(), { status: 'running', current_level: 2,
            blind_structure: [{}, { is_break: true }, { small_blind: 100, big_blind: 200, ante: 200 }] });
        const story = { headline: 'First Pot', byline: 'Desk test@example.org',
            text: 'First paragraph\n\n' + 'a'.repeat(3000), report: { level: 99 } };
        for (const invalid of [{ headline:'ab' }, { byline: 1 }, { headline:'x'.repeat(181) }, { text:'x'.repeat(4001) }]) {
            expect((await send({ ...story, ...invalid })).statusCode).toBe(400);
        }
        expect((await send(story)).statusCode).toBe(201);
        event().current_level = 1;
        expect((await send(story)).statusCode).toBe(201);
        expect(rows()).toHaveLength(1);
        expect(rows()[0]).toMatchObject({ headline: story.headline, author_name: 'Desk [REDACTED-EMAIL]',
            body_markdown: story.text, share_card_meta: { report: { level: 2, sb: 100, bb: 200, ante: 200 } } });
        expect((await send({ ...story, headline: 'Different' })).statusCode).toBe(409);
        expect((await send({ ...story, byline: 'Different' })).statusCode).toBe(409);
    });

    it('rejects empty, oversized and disguised images without a public upload', async () => {
        for (const fields of [{}, { text: 'x'.repeat(2001) }, { upload: 'data:image/png;base64,PHN2Zy8+' }]) {
            expect((await send(fields)).statusCode).toBe(400);
        }
        expect(upload).not.toHaveBeenCalled();
        expect(rows()).toHaveLength(0);
    });

    it('re-encodes photo-only updates, distinguishing storage success from a club publication outage', async () => {
        const bytes = await sharp({ create: { width: 20, height: 20, channels: 3, background: 'white' } }).png().toBuffer();
        const photo = { upload: 'data:image/png;base64,' + bytes.toString('base64') };
        publishTournamentCoverage.mockRejectedValueOnce(new Error('Publication unavailable'));
        const first = await send(photo);
        expect(first.body).toMatchObject({ success: true, synced: false });
        expect((await send(photo)).body.synced).toBe(true);
        expect(rows()).toHaveLength(1);
        expect(upload).toHaveBeenCalledTimes(1);
        expect((await sharp(upload.mock.calls[0][1]).metadata()).format).toBe('webp');
        expect(rows()[0].share_card_meta.photo_url).toContain('/social-media/tournaments/12/' + eventId + '/');
    });
});
