/**
 * LAW: a push sent from the notification center is delivered by the room's own
 * web push when no OneSignal account is connected. It must never sit "pending"
 * forever while web push keys are present.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

const src = fs.readFileSync('pages/api/notifications/send.js', 'utf8');

describe('push channel', () => {
  it('falls back to web push before giving up', () => {
    const fn = src.slice(src.indexOf('async function sendPushNotification'));
    const web = fn.indexOf('!isOneSignalConfigured() && isWebPushConfigured() && notification.player_id');
    const giveUp = fn.indexOf("error: 'Push Provider Not Configured'");
    expect(web).toBeGreaterThan(-1);
    expect(giveUp).toBeGreaterThan(web);
    expect(fn).toMatch(/sendWebPushToPlayer\(getSupabase\(\), \{/);
  });
  it('says plainly when the player has no device signed up, instead of pending', () => {
    expect(src).toMatch(/Player Has Not Turned On Notifications On Any Device/);
  });
});
