/**
 * What the Cashier needs to know about the floor right now (2026-12-24, server
 * only): who just busted and can buy back, how long rebuys stay open, add-on cash
 * still at the tables, and the room printer. Each part is read on its own: one
 * that fails is left out (null) and never takes the live tournaments with it.
 */
import { parseBlindStructure } from '../parseBlindStructure';
import { lateRegistrationFeed } from './clockExtras';
import { noteBody } from './cashMemberTag';
import { buyBack, buyBackWindows } from './liveTournaments';
import { levelRemainingSeconds } from './tournamentAlerts';
import { roomPrinterOnline, waitingSlips } from './roomPrinterStatus';

/** A player who has been out longer than this has left the rail. */
export const JUST_BUSTED_MS = 30 * 60 * 1000;
export const JUST_BUSTED_MAX = 6;
const TABLE_CASH_MS = 36 * 60 * 60 * 1000;
const ADDON_NOTE = /^Tournament Add-?on:/i;

/** When the way back in closes: { level, closes_at (null while the clock is stopped) }, or null when nothing is open or it never closes. */
export function buyBackCloses(t, nowMs = Date.now()) {
  const open = buyBackWindows(t);
  const level = open.rebuy_open ? t.rebuy_end_level : open.reentry_open ? t.late_registration_levels : null;
  if (level == null || Number(level) <= 0) return null;
  const rows = parseBlindStructure(t.blind_structure) || [];
  const feed = lateRegistrationFeed({
    tournament: { ...t, late_registration_levels: level }, blindStructure: rows, currentLevelIndex: Number(t.current_level) || 0,
    remainingSeconds: levelRemainingSeconds(t, nowMs), clockState: t.settings?.clock_state || null, nowMs,
  });
  const counting = feed?.open && feed.counting && feed.seconds_left != null;
  return { level: Number(level), closes_at: counting ? new Date(nowMs + feed.seconds_left * 1000).toISOString() : null };
}

/** Players out in the last half hour who can still buy back and have not, newest first, by event id. */
export function justBusted(tournaments, entries, nowMs = Date.now()) {
  const back = new Set((entries || []).filter((e) => e.status !== 'cancelled').map((e) => String(e.reentry_of || e.metadata?.reentry_of || '')));
  const found = {};
  for (const t of tournaments || []) {
    const rows = (entries || [])
      .filter((e) => String(e.tournament_id) === String(t.id) && e.status === 'eliminated' && nowMs - Date.parse(e.eliminated_at || '') < JUST_BUSTED_MS)
      .filter((e) => !back.has(String(e.id)) && !(Number(e.payout_amount) > 0) && buyBack(t, e))
      .sort((a, b) => Date.parse(b.eliminated_at) - Date.parse(a.eliminated_at))
      .slice(0, JUST_BUSTED_MAX);
    if (rows.length) {
      found[t.id] = rows.map((e) => ({
        id: e.id, tournament_id: e.tournament_id, player_name: e.player_name, player_id: e.player_id, player_phone: e.player_phone || null,
        status: e.status, rebuy_count: Number(e.rebuy_count) || 0, metadata: { member_id: e.metadata?.member_id || null },
      }));
    }
  }
  return found;
}

/** Cash add-ons no cashier has received yet, by table: { total, ids, tables: [{ table, amount }] }. */
export function tableCash(rows, received, entries) {
  const got = new Set((received || []).map((r) => String(r.transaction_id)));
  const tableOf = new Map((entries || []).map((e) => [String(e.id), e.metadata?.addon_table ?? null]));
  const tables = new Map();
  const ids = [];
  let total = 0;
  for (const row of rows || []) {
    if (row.voided_at || row.payment_method !== 'cash' || got.has(String(row.id)) || !ADDON_NOTE.test(noteBody(row.notes))) continue;
    const table = tableOf.get(String(row.notes).match(/\(ID: ([0-9a-f-]+)\)\s*$/i)?.[1] || '') ?? null;
    const amount = Number(row.amount) || 0;
    ids.push(row.id);
    total += amount;
    tables.set(table, (tables.get(table) || 0) + amount);
  }
  const money = (n) => Math.round(n * 100) / 100;
  return { total: money(total), ids, tables: [...tables].sort((a, b) => (a[0] ?? 1e9) - (b[0] ?? 1e9)).map(([table, amount]) => ({ table, amount: money(amount) })) };
}

/** The add-on cash still at the tables of one room. Throws when it cannot be read. */
export async function readTableCash(db, venueId, now = Date.now()) {
  const { data, error } = await db.from('commander_cash_transactions')
    .select('id, amount, payment_method, notes, voided_at').eq('venue_id', Number(venueId)).eq('payment_method', 'cash').is('voided_at', null)
    .ilike('notes', '%Tournament Add-on:%').gte('created_at', new Date(now - TABLE_CASH_MS).toISOString()).limit(1000);
  if (error) throw error;
  const rows = data || [];
  if (!rows.length) return tableCash([], [], []);
  const entryIds = [...new Set(rows.map((r) => String(r.notes).match(/\(ID: ([0-9a-f-]+)\)\s*$/i)?.[1]).filter(Boolean))];
  const received = await db.from('commander_table_cash_received').select('transaction_id').eq('venue_id', Number(venueId))
    .gte('received_at', new Date(now - TABLE_CASH_MS).toISOString()).limit(1000);
  if (received.error) throw received.error;
  // A table number is a courtesy; which rows are received is not. A hundred ids at a time: a longer address is refused.
  const entries = [];
  for (let i = 0; i < entryIds.length; i += 100) {
    const part = await db.from('commander_tournament_entries').select('id, metadata').in('id', entryIds.slice(i, i + 100));
    if (part.error) { console.error('[cashier-floor] add-on tables not read:', part.error.message || part.error); break; }
    entries.push(...(part.data || []));
  }
  return tableCash(rows, received.data, entries);
}

const soft = async (what, read) => {
  try { return await read(); } catch (err) {
    console.error(`[cashier-floor] ${what} not read:`, err?.message || err);
    return null;
  }
};

/** Everything above for the live board. `rows` are the full tournament rows in play today. */
export async function readCashierFloor(db, venueId, rows, now = Date.now()) {
  const open = rows.filter((t) => { const w = buyBackWindows(t); return w.rebuy_open || w.reentry_open; }).map((t) => ({ ...t, ...buyBackWindows(t) }));
  const [busted, cash, online, waiting] = await Promise.all([
    soft('busts', async () => {
      if (!open.length) return {};
      const ids = open.map((t) => t.id);
      const columns = 'id, tournament_id, player_id, player_name, player_phone, status, rebuy_count, payout_amount, eliminated_at, reentry_of, metadata';
      const { data, error } = await db.from('commander_tournament_entries').select(columns)
        .in('tournament_id', ids).eq('status', 'eliminated').gte('eliminated_at', new Date(now - JUST_BUSTED_MS).toISOString())
        .order('eliminated_at', { ascending: false }).limit(100);
      if (error) throw error;
      if (!data?.length) return {};
      const again = await db.from('commander_tournament_entries').select('id, tournament_id, status, reentry_of, metadata')
        .in('reentry_of', data.map((e) => e.id)).limit(400);
      if (again.error) throw again.error;
      return justBusted(open, [...data, ...(again.data || []).filter((e) => !data.some((d) => d.id === e.id))], now);
    }),
    soft('table cash', () => readTableCash(db, venueId, now)),
    roomPrinterOnline(db, venueId, now),
    waitingSlips(db, venueId, now),
  ]);
  return {
    busted: busted || {},
    closes: Object.fromEntries(rows.map((t) => [t.id, buyBackCloses(t, now)]).filter(([, c]) => c)),
    table_cash: cash,
    room_printer: { online, waiting },
  };
}
