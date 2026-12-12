/**
 * Room announcements on the kiosk and the dealer tablet (QA wave 2 A23,
 * 2026-12-07). The Announcements page publishes "Room TVs, Kiosk & Dealer
 * Tablets" to commander_club_announcements; the TVs showed them, but the
 * kiosk and the dealer tablet never read them. This banner does, from the
 * same staff-authenticated list the TVs use, refreshed on the room's
 * announcement sync and every minute.
 */
import { useState, useEffect, useCallback } from 'react';
import { Megaphone } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Live announcements worth showing: started, not expired, and (when they never expire) from the last day. */
export function liveAnnouncements(list, nowMs = Date.now(), max = 3) {
  return (Array.isArray(list) ? list : [])
    .filter((a) => a && (a.message || a.title))
    .filter((a) => !a.starts_at || Date.parse(a.starts_at) <= nowMs)
    .filter((a) => (a.expires_at ? Date.parse(a.expires_at) > nowMs : Date.parse(a.created_at || 0) > nowMs - DAY_MS))
    .slice(0, max);
}

export default function RoomAnnouncementBanner({ venueId, headers, compact = false }) {
  const [items, setItems] = useState([]);

  const load = useCallback(async () => {
    if (!venueId) return;
    try {
      const res = await commanderFetch(`/api/commander/announcements?venue_id=${encodeURIComponent(venueId)}`, headers ? { headers } : undefined);
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) setItems(liveAnnouncements(json.data));
    } catch { /* keep the last list */ }
  }, [venueId, headers]);

  useEffect(() => { load(); }, [load]);
  useCommanderSync(venueId, load, { entities: ['announcements'], poll: { fastMs: 60000, slowMs: 180000 } });

  if (items.length === 0) return null;
  return (
    <div role="status" aria-live="polite" aria-label="Room Announcements"
      style={{
        background: 'rgba(16, 84, 174,0.14)', border: '1px solid #1054AE', borderRadius: 12,
        padding: compact ? '6px 10px' : '10px 14px', margin: compact ? '6px 12px' : '0 0 12px',
        display: 'flex', flexDirection: 'column', gap: 4,
      }}>
      {items.map((a) => (
        <div key={a.id} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', color: '#F2F7FF', fontSize: compact ? 13 : 16 }}>
          <Megaphone size={compact ? 14 : 18} color={a.priority === 'urgent' ? '#EF4444' : '#1054AE'} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <span>
            {a.priority === 'urgent' && <strong style={{ color: '#EF4444' }}>Urgent: </strong>}
            {a.title && <strong>{a.title}: </strong>}
            {a.message}
          </span>
        </div>
      ))}
    </div>
  );
}
