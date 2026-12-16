import { describe, expect, it } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';
import {
  receiverPlatform, mergeReceiver, receiverReport, impressionBatch, acknowledgeImpressions,
} from '../../src/lib/commander/tvReceiver';
import { recordHeartbeatImpressions } from '../../src/lib/commander/tvHeartbeatImpressions';

const now = (seconds) => new Date(1760000000000 + seconds * 1000).toISOString();
const kiosk = receiverPlatform('Android 11 AFTMM CommanderTvKiosk/1.2.3');
const silk = receiverPlatform('Android 11 AFTMM Silk/120.2');
const session = '1'.repeat(16);

describe('TV receiver evidence', () => {
  it('uses kiosk UA when older sticks lack a bridge, clears native-only observations in Silk', () => {
    expect(kiosk).toMatchObject({ kind: 'kiosk', os: 'Android 11', model: 'AFTMM', version: '1.2.3' });
    const telemetry = { hdmi_connected: false, wifi_rssi: -40, lan_ip: '192.168.1.2' };
    mergeReceiver(telemetry, { ...kiosk, session, profile: session }, now(0));
    expect(telemetry.native_app_version).toBe('1.2.3');
    mergeReceiver(telemetry, { ...silk, profile: 'b'.repeat(16), model: '<unsafe>', available: -10 }, now(15));
    expect(telemetry).toEqual({ receiver: expect.objectContaining({ kind: 'silk', model: '', changed: now(15) }) });
    expect(telemetry.receiver.available).toBeUndefined();
  });
  it('separates a reload from two alternating sessions and retains just three recent gaps', () => {
    const t = {};
    const receive = (at, id = session, previousAt) => mergeReceiver(t, { ...silk, session: id }, now(at), previousAt);
    receive(0);
    receive(15, 'b'.repeat(16));
    expect(t.receiver.conflict).toBeUndefined();
    receive(30, 'b'.repeat(16));
    receive(45);
    expect(t.receiver.conflict).toEqual(now(45));
    for (let i = 1; i <= 4; i++) receive(45 + i * 130, session, now(45 + (i - 1) * 130));
    expect(t.receiver.conflict).toBeUndefined();
    expect(t.gaps).toEqual([[now(175), now(305)], [now(305), now(435)], [now(435), now(565)]]);
  });
  it('only includes support fields in the copyable report', () => {
    const report = receiverReport({
      device_name: 'PRIVATE', config: { token: 'PRIVATE', telemetry: {
        lan_ip: '192.168.2.1', receiver: { ...silk, session, profile: 'PRIVATE' },
      } },
    }, { status: 'offline', warnings: [] });
    expect(report).toContain('Amazon Silk');
    expect(report).toContain('Check power');
    expect(report).not.toMatch(/PRIVATE|192\.168|11111111/);
  });
});

describe('TV impression handoff', () => {
  it('keeps mid-flight counts and retries the same receipt after a lost reply', async () => {
    const counts = { promo: 2 };
    const batch = impressionBatch('tv-test', counts);
    counts.promo++;
    expect(impressionBatch('tv-test', counts)).toBe(batch);
    const row = { id: 1, venue_id: 12, device_id: 'tv-test', last_heartbeat: now(0), updated_at: now(0), config: {} };
    const db = createMemoryDb({ commander_table_displays: [row] });
    const write = () => recordHeartbeatImpressions(db.client, db.tables.commander_table_displays[0], batch.delta, batch.id, now(1));
    expect(await write()).toBe(true);
    expect(await write()).toBe(true);
    expect(db.tables.commander_table_displays[0].config.slide_impressions).toEqual({ promo: 2 });
    acknowledgeImpressions(batch, counts);
    acknowledgeImpressions(batch, counts);
    expect(counts.promo).toEqual(1);
  });
  it('refuses to overwrite newer settings even when both timestamps are unchanged', async () => {
    const row = { id: 1, venue_id: 12, device_id: 'tv-test', last_heartbeat: now(0), updated_at: now(0), config: {} };
    const latest = { ...row, config: { rotation_deg: 90 } };
    const db = createMemoryDb({ commander_table_displays: [latest] });
    expect(await recordHeartbeatImpressions(db.client, row, { promo: 1 }, 'a'.repeat(32), now(2))).toBe(false);
    expect(db.tables.commander_table_displays[0].config).toEqual({ rotation_deg: 90 });
  });
});
