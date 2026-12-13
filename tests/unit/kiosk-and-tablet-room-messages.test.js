import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { liveAnnouncements } from '../../src/components/commander/shared/RoomAnnouncementBanner.jsx';
import { validateKioskSignup } from '../../pages/api/kiosk/member-signup.js';

const NOW = Date.parse('2026-12-07T20:00:00Z');

describe('A23: kiosk and dealer tablet show room announcements', () => {
  it('keeps started, unexpired, recent announcements', () => {
    const list = [
      { id: 1, message: 'Live', created_at: '2026-12-07T19:00:00Z' },
      { id: 2, message: 'Expired', expires_at: '2026-12-07T19:00:00Z' },
      { id: 3, message: 'Later', starts_at: '2026-12-07T21:00:00Z' },
      { id: 4, message: 'Old, never expires', created_at: '2026-12-05T19:00:00Z' },
      { id: 5, message: 'Until tonight', created_at: '2026-12-01T19:00:00Z', expires_at: '2026-12-08T05:00:00Z' },
    ];
    expect(liveAnnouncements(list, NOW).map((a) => a.id)).toEqual([1, 5]);
  });
  it('is mounted on both screens', () => {
    expect(fs.readFileSync('pages/commander/kiosk.js', 'utf8')).toMatch(/<RoomAnnouncementBanner/);
    expect(fs.readFileSync('pages/commander/dealer/[tableNumber].js', 'utf8')).toMatch(/<RoomAnnouncementBanner/);
  });
});

describe('A20: kiosk only promises texts the room sends, kiosk sign-ups say Kiosk', () => {
  it('reads sms_alerts from the server', () => {
    const kiosk = fs.readFileSync('pages/commander/kiosk.js', 'utf8');
    expect(kiosk).toMatch(/smsSent: firstCreated\?\.smsAlerts === true/);
    expect(fs.readFileSync('pages/api/waitlist/index.js', 'utf8')).toMatch(/sms_alerts: venue\.auto_text_enabled !== false/);
  });
  it('desk badge', () => {
    const desk = fs.readFileSync('pages/commander/waitlist/desk.js', 'utf8');
    expect(desk).not.toMatch(/raw === 'kiosk'\) return 'walk_in'/);
    expect(desk).toMatch(/case 'kiosk':\s*\n\s*return \{ label: 'Kiosk'/);
  });
});

describe('A21: kiosk self sign-up', () => {
  it('requires name, a 10-digit phone and consent', () => {
    expect(validateKioskSignup({ first_name: 'A', last_name: 'B', phone: '(708) 555-0100', consent: true }).value)
      .toEqual({ first: 'A', last: 'B', phone: '7085550100', email: null });
    expect(validateKioskSignup({ first_name: 'A', last_name: 'B', phone: '555', consent: true }).error).toMatch(/10-Digit/);
    expect(validateKioskSignup({ first_name: 'A', last_name: 'B', phone: '7085550100' }).error).toMatch(/Terms/);
    expect(validateKioskSignup({ first_name: 'A', last_name: 'B', phone: '7085550100', email: 'x', consent: true }).error).toMatch(/Email/);
  });
  it('defers paid club activation to the desk', () => {
    const src = fs.readFileSync('pages/api/kiosk/member-signup.js', 'utf8');
    expect(src).toMatch(/membership_active: !paymentRequired/);
    expect(src).toMatch(/kioskMembershipNeedsPayment\(venue.venue_type\)/);
    expect(src).toMatch(/membership_tier: 'standard'/);
    expect(src).toMatch(/time_balance_minutes: 0/);
  });
});

describe('A26: stream overlay takes ?venue= like every other display', () => {
  it('reads venue, venue_id and venueId', () => {
    expect(fs.readFileSync('pages/commander/displays/stream-overlay.js', 'utf8'))
      .toMatch(/router\.query\.venueId \|\| router\.query\.venue_id \|\| router\.query\.venue\)/);
  });
});
