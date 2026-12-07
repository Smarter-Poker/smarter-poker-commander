import { describe, it, expect } from 'vitest';
import { storedNotificationType } from '../../pages/api/notifications/send.js';
import { readFileSync } from 'fs';
import { join } from 'path';

// QA sweep 2026-12-07: an Announcements broadcast sent type 'announcement',
// which commander_notifications_notification_type_check refuses, so every
// player row failed (sent_count 0).
const DB_TYPES = new Set(['seat_available', 'called_for_seat', 'promotion', 'custom', 'tournament_starting', 'seat_assignment', 'level_up', 'break', 'break_ending', 'final_table', 'elimination', 'itm', 'winner']);

describe('notifications/send writes only storable notification types', () => {
  it('every type the route accepts maps onto a database type', () => {
    const src = readFileSync(join(process.cwd(), 'pages/api/notifications/send.js'), 'utf8');
    const list = src.match(/const VALID_TYPES = \[([^\]]+)\]/)[1].split(',').map((x) => x.trim().replace(/'/g, ''));
    for (const t of list) expect(DB_TYPES.has(storedNotificationType(t))).toBe(true);
    expect(src).not.toMatch(/notification_type: type,/);
  });
});
