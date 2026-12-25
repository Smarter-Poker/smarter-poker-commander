/**
 * Is the room printer on? (2026-12-24, server only.) A Print Station that prints
 * Table Break slips, or the room's CloudPRNT printer, says so by polling. Until
 * then a tablet told the dealer "Receipt Sent" with nothing there to print it.
 */
import { OLD_PRINT_JOB_MS, stationPrintsJobType } from './roomPrinter';

/** Stations poll every 15 seconds; a hidden tab is slowed to once a minute. */
export const STATION_ONLINE_MS = 150 * 1000;
/** A receipt waiting longer than this is worth telling somebody about. */
export const WAITING_AFTER_MS = 60 * 1000;
const FLOOR_SLIPS = ['addon', 'rebuy', 'table_break', 'seat_change'];
const WRITE_EVERY_MS = 30 * 1000;
const written = new Map();

/** A station polled. Never throws and never delays the queue it is reading for long. */
export async function recordPrintStation(db, { venueId, key, name = '', jobTypes = [], autoPrint = false }, now = Date.now()) {
  const stationKey = String(key || '').trim().slice(0, 80);
  if (!venueId || !stationKey) return;
  const seen = `${venueId}:${stationKey}`;
  const state = `${autoPrint}:${jobTypes.join(',')}`;
  const last = written.get(seen);
  if (last && last.state === state && now - last.at < WRITE_EVERY_MS) return;
  if (written.size > 1000) written.clear();
  written.set(seen, { at: now, state });
  try {
    const { error } = await db.from('commander_print_stations').upsert({
      venue_id: Number(venueId), station_key: stationKey, station_name: String(name || '').slice(0, 60) || null,
      job_types: jobTypes, auto_print: Boolean(autoPrint), last_seen_at: new Date(now).toISOString(),
    }, { onConflict: 'venue_id,station_key' });
    if (error) { written.delete(seen); console.error('[room-printer] station not recorded:', error.message || error); }
  } catch (err) {
    written.delete(seen);
    console.error('[room-printer] station not recorded:', err?.message || err);
  }
}

/** True, false, or null when it could not be read: nobody is warned on a guess. */
export async function roomPrinterOnline(db, venueId, now = Date.now()) {
  try {
    const { data, error } = await db.from('commander_print_stations').select('job_types, auto_print, last_seen_at')
      .eq('venue_id', Number(venueId)).gte('last_seen_at', new Date(now - STATION_ONLINE_MS).toISOString()).limit(50);
    if (error) throw error;
    return (data || []).some((s) => s.auto_print && stationPrintsJobType(s.job_types, 'table_break'));
  } catch (err) {
    console.error('[room-printer] status unknown:', err?.message || err);
    return null;
  }
}

/** Floor slips from today that have not come out, or null when unknown. */
export async function waitingSlips(db, venueId, now = Date.now()) {
  try {
    const { data, error } = await db.from('commander_print_jobs').select('id')
      .eq('venue_id', Number(venueId)).eq('status', 'queued').in('job_type', FLOOR_SLIPS)
      .gte('created_at', new Date(now - OLD_PRINT_JOB_MS).toISOString())
      .lt('created_at', new Date(now - WAITING_AFTER_MS).toISOString()).limit(200);
    if (error) throw error;
    return (data || []).length;
  } catch (err) {
    console.error('[room-printer] waiting slips unknown:', err?.message || err);
    return null;
  }
}
