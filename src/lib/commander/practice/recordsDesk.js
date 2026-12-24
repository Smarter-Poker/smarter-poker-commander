/** Read-only records of the practice room: Title 31, receipts and leagues. */
import { roundMoney } from '../cageReport';
import { TITLE31_WATCH_THRESHOLD, aggregateAsOnePlayer, cageRow, ledgerNameKey, memberNamesToMatch } from '../cageTitle31';
import { memberTagOf } from '../cashMemberTag';
import { TITLE31_CTR_THRESHOLD, TITLE31_MTL_THRESHOLD, evaluateTitle31DailyCash } from '../complianceGuard';
import { isDateKey } from '../businessDate';
import { DAY_MS, MEMBER_ID_RE, PRACTICE_ROOM_NAME, PRACTICE_VENUE_ID, nameOf, ok, refuse, refuseCoded } from './answers';

export function recordsDesk(room) {
  const { ledger, today, at, newId, findMember, present } = room;

  /** Cash in and cash out of one business day, by player: the shared Title 31 aggregation. */
  function title31Day(date = today) {
    const rows = date === today ? ledger.filter((r) => !r.voided_at) : [];
    const day = evaluateTitle31DailyCash(rows);
    const players = day.players.map((p) => cageRow(p)).sort((a, b) => b.total_cash - a.total_cash);
    const count = (tier) => players.filter((p) => p.tier === tier).length;
    return { rows, players, counts: { ctr_count: count('ctr'), mtl_count: count('mtl'), watch_count: count('watch'), structuring_count: day.structuring_alert_count } };
  }
  const reachedTitle31 = () => { const { counts } = title31Day(); return counts.ctr_count + counts.mtl_count > 0; };

  function readTitle31(query) {
    const asked = String(query.date || 'today');
    if (asked !== 'today' && !isDateKey(asked)) return refuse(400, 'Invalid Business Date');
    const m = query.member_id === undefined ? null : findMember(query.member_id);
    if (query.member_id !== undefined && !MEMBER_ID_RE.test(String(query.member_id))) return refuse(400, 'Invalid Member ID');
    if (query.member_id !== undefined && !m) return refuse(404, 'Member Not Found For This Room');
    const business_date = asked === 'today' ? today : asked;
    const { rows, players, counts } = title31Day(business_date);
    const base = { business_date, timezone: null, watch_threshold: TITLE31_WATCH_THRESHOLD, mtl_threshold: TITLE31_MTL_THRESHOLD, ctr_threshold: TITLE31_CTR_THRESHOLD, ...counts };
    if (!m) return ok({ ...base, players });
    // By member id. Same-name cash tied to no member is counted beside it, never a namesake's.
    const mine = rows.filter((r) => memberTagOf(r.notes) === m.id);
    const member = aggregateAsOnePlayer(mine, m.id, nameOf(m), 'member');
    const data = { ...base, member_id: m.id, member, players: member ? [member] : [] };
    if (query.include_name_matches === '1') {
      const names = memberNamesToMatch(m).keys;
      const alike = rows.filter((r) => !memberTagOf(r.notes) && names.has(ledgerNameKey(r.player_name)));
      data.name_match = aggregateAsOnePlayer(alike, null, nameOf(m), 'name');
      data.combined = aggregateAsOnePlayer([...mine, ...alike], m.id, nameOf(m), alike.length ? 'member+name' : 'member');
    }
    return ok(data);
  }

  function readReceipt(query) {
    const row = ledger.find((r) => r.id === query.transaction_id);
    return row ? ok({ type: 'single', venue_name: PRACTICE_ROOM_NAME, transaction: { ...present(row), timestamp: row.created_at } }) : refuse(404, 'Transaction Not Found');
  }

  /** The verify link of a practice receipt: the real page answers that it is not a real receipt. */
  function signReceipt(body) {
    if (!MEMBER_ID_RE.test(String(body.transaction_id || ''))) return refuse(400, 'Valid Transaction ID And Venue ID Are Required');
    const row = ledger.find((r) => r.id === body.transaction_id);
    if (!row) return refuse(404, 'Transaction Not Found');
    if (row.voided_at || row.type === 'void') return refuse(409, 'Cannot Sign Receipt For Voided Transaction');
    const token = `practice.${row.id}`;
    const url = `https://commander.smarter.poker/commander/verify-receipt?t=${token}`;
    return ok({ token, url, qr_payload: url, verification_qr_data_url: '' });
  }

  const season = (name, status, scoring_system, prize_pool, player_count, events_count, accrued_prize_pool) => ({
    id: newId(), name, description: '', season: 'Practice Season', organizer_id: null, venue_id: PRACTICE_VENUE_ID, venues: [], season_start: at(-40 * DAY_MS).slice(0, 10), season_end: at(50 * DAY_MS).slice(0, 10),
    scoring_system, prize_pool, status, created_at: at(-41 * DAY_MS), player_count, events_count, accrued_prize_pool,
  });
  // What the panel adds up: $10 of each of 64 entries, and $50 dues from 12 players.
  const leagues = [
    season('Practice Thursday League', 'active', { version: 2, funding_source: 'withholding', withholding_flat: 10, withholding_pct: 0 }, 2000, 18, 6, roundMoney(64 * 10)),
    season('Practice Dues League', 'active', { version: 2, funding_source: 'dues', season_dues: 50 }, 1000, 12, 3, roundMoney(12 * 50)),
  ];
  function readLeagues(parts, query) {
    if (!parts.length) return ok({ leagues: leagues.slice(0, Number(query.limit) || 20) });
    const league = leagues.find((l) => l.id === parts[0]);
    if (!league) return refuseCoded(404, 'NOT_FOUND', 'League Not Found');
    return ok({ league, standings: [], summary: { total_events: league.events_count, total_players: league.player_count, accrued_prize_pool: league.accrued_prize_pool, prize_pool: league.prize_pool } });
  }

  return { readTitle31, reachedTitle31, readReceipt, signReceipt, readLeagues };
}
