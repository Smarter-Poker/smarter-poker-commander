/** Tells a player where they sit now: the app when their account is linked, a text when the entry has a phone. Never throws. */
import { isOneSignalConfigured, sendPushNotification } from './pushNotifications';
import { sendSeatNotification } from './twilio';

export async function tellPlayerTheirSeat(db, { tournament, entry, table, seat }) {
  if (!table || !seat) return;
  try {
    if (entry.player_id && isOneSignalConfigured()) {
      sendPushNotification({
        externalUserIds: [entry.player_id],
        title: 'Your Seat Is Ready',
        message: `You Are In! Table ${table}, Seat ${seat}, ${tournament.name}.`,
        url: `/hub/commander/tournament/${tournament.id}/my-status`,
        data: { type: 'tournament_seated', tournament_id: tournament.id },
      }).catch((err) => console.warn('[player-seat] push failed:', err?.message || err));
    }
    if (entry.player_phone) {
      const { data: venue, error } = await db.from('poker_venues').select('name').eq('id', tournament.venue_id).maybeSingle();
      if (error) console.warn('[player-seat] room name not read:', error.message || error);
      // Awaited, so the function is not frozen before the text leaves; five seconds at most.
      await sendSeatNotification(entry.player_phone, venue?.name || 'Your Poker Room', `${tournament.name} (Table ${table}, Seat ${seat})`, { timeout: 5 });
    }
  } catch (err) {
    console.warn('[player-seat] not told:', err?.message || err);
  }
}
