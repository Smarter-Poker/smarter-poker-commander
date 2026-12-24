/** Cards, search, seats and the station settings of the practice room. */
import { isIdExpired } from '../memberIdExpiry';
import { tableMembershipFields } from '../tableVenuePolicy';
import { DUAL_CUSTODY, MEMBER_ID_RE, PRACTICE_PIN, PRACTICE_ROOM_NAME, PRACTICE_VENUE_ID, nameOf, notInPractice, ok, refuse } from './answers';

const CARD_SETTINGS = ['member_card_theme', 'member_card_default_copies'];
/** What the Scan Or Enter ID window saves about an ID. */
const ID_DETAILS = ['id_type', 'id_number', 'id_state', 'id_expiry', 'date_of_birth', 'first_name', 'last_name', 'address'];
const BANNED = 'Member Is Banned From This Venue';

export function memberDesk(room) {
  const { members, cashier, tables, sessions, now, today, at, newId, findMember, finish } = room;
  const cardSettings = {};
  const seatOf = (m) => sessions.find((s) => s.member_id === m.id) || null;

  function byCode(raw) {
    const code = String(raw || '').trim().toLowerCase();
    const lost = members.find((m) => m.previous_qr_codes.some((old) => old.toLowerCase() === code));
    if (lost) return { refused: refuse(403, `Revoked / Lost Card For ${nameOf(lost)}. Ask Member For Their Replacement Card.`, 'CARD_REVOKED') };
    return { member: members.find((m) => [m.qr_code, m.member_number, m.id].some((v) => v.toLowerCase() === code)) };
  }

  function verifyPin(body) {
    const valid = body.qr_code !== undefined ? String(body.qr_code).toUpperCase() === 'STAFF-PRACTICE' : String(body.pin_code) === PRACTICE_PIN;
    return ok({ valid, staff: valid ? { ...cashier } : null, permissions: null });
  }

  function scan(body) {
    if (!String(body.qr_code || body.code || '').trim()) return refuse(400, 'QR Code Is Required');
    const { member: m, refused } = byCode(body.qr_code || body.code);
    if (refused) return refused;
    if (!m) return refuse(404, 'Member Not Found', 'NOT_FOUND');
    if (m.is_banned) return refuse(403, BANNED, 'MEMBER_BANNED');
    return ok({ member: { ...m }, active_table_number: seatOf(m)?.table_number ?? null, active_seat_number: seatOf(m)?.seat_number ?? null });
  }

  function search(query) {
    const q = String(query.q || '').trim().toLowerCase();
    return ok(members.filter((m) => !q || nameOf(m).toLowerCase().includes(q) || m.member_number.toLowerCase().includes(q)).slice(0, Number(query.limit) || 10).map((m) => ({ ...m, name: nameOf(m) })));
  }

  /** Seat In Cash Game (pages/api/dealer/player-scan-in.js, cash table). The card's time moves to the seat. */
  function seatPlayer(body) {
    const tableNumber = Number.parseInt(body.table_number, 10);
    if (!body.qr_code) return refuse(400, 'QR Code And Table Number Are Required');
    if (!(tableNumber > 0)) return refuse(400, 'Table Number Must Be A Positive Integer');
    const { member: m, refused } = byCode(body.qr_code);
    if (refused) return refused;
    if (!m) return refuse(404, 'Member Not Found. QR Code Not Recognized.');
    const player_name = nameOf(m);
    const about = { member_name: player_name };
    const table = tables.find((t) => t.table_number === tableNumber);
    if (!table) return refuse(404, 'Table Not Found At This Venue');
    if (m.is_banned) return refuse(403, BANNED, 'MEMBER_BANNED', about);
    if (table.tournament_id) return notInPractice(); // the cashier seats cash tables only
    const membership = tableMembershipFields(m, { membership_required: true }, { now: now() });
    if (membership.membership_valid !== true) return refuse(400, 'Membership Is Not Active Or Has Expired.', undefined, about);
    const held = seatOf(m);
    if (held) return refuse(400, `Already Seated At Table ${held.table_number} Seat ${held.seat_number}`, undefined, { ...about, error_code: 'ALREADY_SEATED', current_table_number: held.table_number, current_seat_number: held.seat_number, same_table: held.table_number === tableNumber });
    if (!(m.time_balance_minutes > 0)) return refuse(400, 'No Time Remaining. Player Must Purchase Time First.', undefined, { ...about, error_code: 'NO_TIME', member_id: m.id });
    const taken = new Map(sessions.filter((s) => s.table_number === tableNumber).map((s) => [s.seat_number, s.player_name]));
    let seat = body.seat_number ? Number.parseInt(body.seat_number, 10) : null;
    if (seat !== null && !(seat >= 1 && seat <= table.max_seats)) return refuse(400, `Seat Must Be Between 1 And ${table.max_seats}`);
    if (seat === null) seat = Array.from({ length: table.max_seats }, (_, i) => i + 1).find((n) => !taken.has(n)) ?? null;
    if (seat === null) return { status: 409, body: { success: false, code: 'TABLE_FULL', error: { code: 'TABLE_FULL', message: 'Table Is Full - No Seats Available.' } } };
    if (taken.has(seat)) return { status: 409, body: { success: false, code: 'SEAT_OCCUPIED', error: { code: 'SEAT_OCCUPIED', message: `Seat ${seat} Is Occupied By ${taken.get(seat)}` } } };
    const minutes = m.time_balance_minutes;
    m.time_balance_minutes = 0;
    table.status = 'in_use';
    const session = { id: newId(), member_id: m.id, table_number: tableNumber, seat_number: seat, player_name, time_allocated_minutes: minutes, started_at: at() };
    sessions.push(session);
    finish('seat');
    return ok({
      mode: 'cash', session_id: session.id, player_name, member_id: m.id, table_number: tableNumber, seat_number: seat, time_allocated_minutes: minutes, time_minutes: minutes, waitlist_cleared: false,
      venue_type: 'club', has_time_clock: true, ...membership, membership_tier: m.membership_tier || 'standard', photo_url: null, started_at: session.started_at,
    });
  }

  /** GET /members/:id, and what the member card window asks of one member. */
  function memberRoute(method, [id, action], body) {
    const m = findMember(id);
    if (!m) return MEMBER_ID_RE.test(id) ? refuse(404, 'Member Not Found') : notInPractice();
    if (method === 'GET' && !action) return ok({ member: { ...m } });
    // Capture Updated ID. A picture taken here is of a real ID: it is dropped, never kept.
    if (method === 'POST' && action === 'id-images' && (body.front || body.back)) {
      return ok({ member_id: m.id, has_front: Boolean(body.front), has_back: Boolean(body.back) });
    }
    if (method === 'PUT' && !action) {
      const keys = Object.keys(body).filter((key) => key !== 'venue_id');
      if (!keys.length || keys.some((key) => !ID_DETAILS.includes(key))) return notInPractice();
      if (body.id_expiry && isIdExpired(body.id_expiry, today)) return refuse(403, 'This ID Is Expired. An Owner Or Supervisor Must Save It.', 'ID_EXPIRED_OVERRIDE_REQUIRED');
      keys.forEach((key) => { m[key] = body[key]; });
      m.id_expired = isIdExpired(m.id_expiry, today);
      finish();
      return ok({ member: { ...m } });
    }
    if (method === 'POST' && action === 'rotate-qr') {
      if (m.is_banned) return refuse(403, `Cannot Issue Replacement Card: ${BANNED}`, 'MEMBER_BANNED');
      const revoked_qr = m.qr_code;
      m.previous_qr_codes.push(revoked_qr);
      m.card_version += 1;
      m.qr_code = `PRACTICE-${m.member_number}-V${m.card_version}`;
      finish('card');
      return ok({ member: { ...m }, revoked_qr, new_qr: m.qr_code, card_version: m.card_version });
    }
    if (method === 'POST' && action === 'card-actions') {
      if (body.action !== 'record_print') return refuse(400, 'Unsupported Card Action');
      m.card_print_count = (m.card_print_count || 0) + Math.max(1, Math.min(5, Math.round(Number(body.copies) || 1)));
      m.card_printed_at = at();
      return ok({ member: { ...m }, card_printed_at: m.card_printed_at, card_print_count: m.card_print_count, card_version: m.card_version });
    }
    return notInPractice();
  }

  function walletPass(query) {
    const m = findMember(query.memberId || query.member_id);
    if (!m) return refuse(404, 'Member Not Found');
    if (m.is_banned) return refuse(403, BANNED, 'MEMBER_BANNED');
    return ok({ pass_url: `https://commander.smarter.poker/commander/pass/practice-${m.member_number}-v${m.card_version}`, member_name: nameOf(m), card_version: m.card_version });
  }

  const settings = () => ok({
    venue_id: PRACTICE_VENUE_ID, venue_name: PRACTICE_ROOM_NAME, venue_type: 'club', room_open: true, club_logo_url: null, time_billing_rate: 12,
    bulk_time_packages: [{ name: '5 Hour Package', hours: 5, price: 50 }, { name: '20 Hour Package', hours: 20, price: 180 }],
    dual_custody_threshold: DUAL_CUSTODY, desk_customization: {}, venue_profile: { id: PRACTICE_VENUE_ID, name: PRACTICE_ROOM_NAME, venue_type: 'club' }, ...cardSettings,
  });

  /** The card window saves its style as the room's default. Nothing else of the settings can be changed here. */
  function saveSettings(body) {
    const keys = Object.keys(body).filter((key) => key !== 'venue_id');
    if (!keys.length || keys.some((key) => !CARD_SETTINGS.includes(key))) return notInPractice();
    keys.forEach((key) => { cardSettings[key] = body[key]; });
    return settings();
  }

  return { verifyPin, scan, search, seatPlayer, memberRoute, walletPass, settings, saveSettings };
}
