/**
 * What the Tournament Director clock page shows and sends (2026-12-23).
 *
 * The panels on that page used to read fields nobody writes, so the floor plan,
 * the seat meter and the hardware badge showed zeros all night. Everything here
 * is worked out from what the page really has: the floor view (tables, entries,
 * alerts) and the room readiness check.
 */
import { asArray, asObject } from './apiShape';
import { buildRoomFloorplanTableState } from './tournamentOperationsWave8';
import { computeLiveSeatAvailabilityMeter } from './tournamentOperationsWave6';

const HOUR_MS = 60 * 60 * 1000;

/** Open floor calls by table, from the floor-walk queue the clock feed sends. */
function tablesWithFloorCalls(floorWalkQueue) {
  return new Set(asArray(asObject(floorWalkQueue).items)
    .filter((i) => i?.kind === 'floor_dispatch')
    .map((i) => Number(i.table_number)));
}

export function buildFloorplan(floor, floorWalkQueue) {
  const tables = asArray(asObject(floor).tables);
  const calls = tablesWithFloorCalls(floorWalkQueue);
  const seats = new Map(tables.map((t) => [Number(t.table_number), Number(t.max_seats) || 9]));
  const plan = buildRoomFloorplanTableState(
    tables.map((t) => ({
      table_number: Number(t.table_number),
      seated_count: Number(t.player_count) || 0,
      has_floor_call: calls.has(Number(t.table_number)),
    })),
    { table_max: Math.max(2, ...seats.values()) }
  );
  return {
    ...plan,
    tables: plan.tables.map((t) => {
      const max = seats.get(t.table_number) || plan.table_max;
      return { ...t, max_seats: max, open_seats: Math.max(0, max - t.seated_count) };
    }),
  };
}

export function buildSeatMeter(floor, nowMs) {
  const safe = asObject(floor);
  const tables = asArray(safe.tables);
  const busts = asArray(safe.entries).filter((e) => {
    const at = e?.status === 'eliminated' ? Date.parse(e.eliminated_at || '') : NaN;
    return Number.isFinite(at) && nowMs - at >= 0 && nowMs - at <= HOUR_MS;
  }).length;
  const meter = computeLiveSeatAvailabilityMeter({
    totalSeatsConfigured: tables.reduce((n, t) => n + (Number(t.max_seats) || 9), 0),
    seatedPlayers: tables.reduce((n, t) => n + (Number(t.player_count) || 0), 0),
    alternatesWaiting: Number(asObject(safe.stats).players_alternate) || 0,
    avgBustsPerHour: busts,
  });
  // No bust in the last hour means no honest wait estimate.
  const waitKnown = busts > 0 && meter.open_seats_now === 0 && meter.alternates_waiting > 0;
  const label = tables.length === 0
    ? 'No Tables In Play'
    : meter.open_seats_now > 0
      ? meter.label
      : meter.alternates_waiting > 0 ? `Alternates Waiting: ${meter.alternates_waiting}` : 'At Capacity';
  return { ...meter, label, est_wait_minutes: waitKnown ? meter.est_wait_minutes : null };
}

/** Two players in one chair, or one player in two chairs. */
export function buildSeatingCheck(floor) {
  const safe = asObject(floor);
  const alerts = asArray(asObject(safe.alerts).seat_conflicts).map((c) => ({
    code: 'SEAT_CONFLICT',
    title: 'Two Players In One Seat',
    detail: `Table ${c.table_number}, Seat ${c.seat_number}: ${asArray(c.players).join(', ')}`,
  }));
  const seated = new Map();
  for (const e of asArray(safe.entries)) {
    // A name is not an identity: two people may share one. Only a linked account or member counts.
    const id = e?.user_id || e?.member_id;
    if (!id || !e.table_number || !e.seat_number || !['registered', 'seated', 'active'].includes(e.status)) continue;
    seated.set(id, [...(seated.get(id) || []), e]);
  }
  for (const rows of seated.values()) {
    if (rows.length < 2) continue;
    alerts.push({
      code: 'PLAYER_SEATED_TWICE',
      title: 'One Player In Two Seats',
      detail: `${rows[0].player_name || 'Player'}: ${rows.map((r) => `Table ${r.table_number}, Seat ${r.seat_number}`).join(' And ')}`,
    });
  }
  return alerts;
}

const START_BLOCKERS = new Set(['blind_structure', 'payout_template']);

/** The room readiness check as the pre-flight gate shows it; null until it has been read. */
export function buildPreflight(readiness) {
  const checks = asArray(asObject(readiness).checks);
  if (checks.length === 0) return null;
  const passed = checks.filter((c) => c.passed).length;
  const blockers = checks.filter((c) => !c.passed && START_BLOCKERS.has(c.id)).length;
  return {
    checks,
    passed_count: passed,
    total_checks: checks.length,
    all_green: passed === checks.length,
    blocker_count: blockers,
    ready_to_start: blockers === 0,
  };
}

/** Paired tablets and room TVs, from the same check; null until it has been read. */
export function buildHardwareSummary(readiness) {
  const d = asObject(readiness).devices;
  if (!d || typeof d !== 'object') return null;
  const total = (Number(d.tablets_paired) || 0) + (Number(d.room_tvs) || 0);
  const online = (Number(d.tablets_online) || 0) + (Number(d.room_tvs_online) || 0);
  return {
    total_devices: total,
    online_devices: online,
    all_online: total > 0 && online === total,
    offline_tablets: Math.max(0, (Number(d.tablets_paired) || 0) - (Number(d.tablets_online) || 0)),
    offline_tvs: Math.max(0, (Number(d.room_tvs) || 0) - (Number(d.room_tvs_online) || 0)),
    label: total === 0 ? 'No Paired Devices' : `Devices ${online}/${total} Online`,
  };
}
