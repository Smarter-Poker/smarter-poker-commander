/**
 * Best-Effort Security Alert Broadcaster for Blocked QR Scans.
 *
 * When a CARD_REVOKED, MEMBER_BANNED, or SELF_EXCLUDED card is scanned at a
 * self-service Kiosk, Table Tablet, or Front Desk, logs a deduped security
 * floor call in `commander_floor_calls` so Floor & Security terminals alert
 * immediately without ever turning the caller's HTTP response into a 500/503.
 */

const ALERTABLE_BLOCK_CODES = new Set([
  'CARD_REVOKED',
  'CARD_REPLACED',
  'CARD_SHARING_SUSPECTED',
  'MEMBER_BANNED',
  'SELF_EXCLUDED',
]);

const DEDUPE_WINDOW_MS = 60_000;
const DUAL_STATION_WINDOW_MS = 20_000;
const recentStationScans = new Map();

function formatReasonLabel(code) {
  switch (code) {
    case 'CARD_REVOKED':
    case 'CARD_REPLACED':
      return 'Revoked / Lost Card Scan';
    case 'CARD_SHARING_SUSPECTED':
      return 'Suspected Card Sharing / Dual-Station Scan';
    case 'MEMBER_BANNED':
      return 'Banned Member Scan';
    case 'SELF_EXCLUDED':
      return 'Self-Excluded Player Scan';
    default:
      return 'Restricted Card Scan';
  }
}

/**
 * Emit a non-blocking, 60s-deduped security alert row into `commander_floor_calls`.
 *
 * @param {object} sb - Supabase service-role client
 * @param {object} opts
 * @param {number|string} opts.venueId
 * @param {string} opts.code - 'CARD_REVOKED' | 'MEMBER_BANNED' | 'SELF_EXCLUDED'
 * @param {string} [opts.memberName]
 * @param {string} [opts.memberId]
 * @param {number|null} [opts.tableNumber]
 * @param {string} [opts.doorLabel] - e.g. 'Player Kiosk', 'Table 4 Tablet', 'Front Desk'
 */
export async function emitBlockedScanSecurityAlert(
  sb,
  { venueId, code, memberName = '', memberId = '', tableNumber = null, doorLabel = 'Scanner' } = {},
) {
  const normalizedCode = String(code || '').toUpperCase();
  if (!sb || !venueId || !ALERTABLE_BLOCK_CODES.has(normalizedCode)) {
    return { emitted: false, reason: 'not_alertable' };
  }

  const parsedTable = Number.isInteger(Number(tableNumber)) && Number(tableNumber) > 0
    ? Number(tableNumber)
    : 0;
  const safeDoor = String(doorLabel || 'Scanner').trim().slice(0, 80) || 'Scanner';
  const safeName = String(memberName || '').trim().slice(0, 80);
  const tag = `[BLOCKED_SCAN:${normalizedCode}${memberId ? `:${String(memberId).slice(0, 36)}` : ''}]`;
  const description = [
    formatReasonLabel(normalizedCode),
    safeName ? `- ${safeName}` : '',
    `at ${safeDoor}`,
    tag,
  ].filter(Boolean).join(' ').slice(0, 1000);

  // Revoked cards and dual-station sharing anomalies use 'high' (floating Floor pill without waking off-shift SMS);
  // banned / self-excluded scans use 'urgent' for immediate security escalation.
  const priority = (
    normalizedCode === 'CARD_REVOKED'
    || normalizedCode === 'CARD_REPLACED'
    || normalizedCode === 'CARD_SHARING_SUSPECTED'
  ) ? 'high' : 'urgent';

  try {
    const sinceIso = new Date(Date.now() - DEDUPE_WINDOW_MS).toISOString();
    const { data: recent, error: recentErr } = await sb
      .from('commander_floor_calls')
      .select('id, description')
      .eq('venue_id', venueId)
      .eq('reason', 'security')
      .eq('table_number', parsedTable)
      .in('status', ['pending', 'acknowledged'])
      .gte('created_at', sinceIso)
      .limit(10);

    if (recentErr) {
      console.warn('[blockedScanAlert] dedupe lookup warning:', recentErr.message || recentErr);
    } else if (Array.isArray(recent) && recent.some((r) => String(r?.description || '').includes(tag))) {
      return { emitted: false, reason: 'deduped' };
    }

    const { error: insertErr } = await sb
      .from('commander_floor_calls')
      .insert({
        venue_id: venueId,
        table_number: parsedTable,
        reason: 'security',
        description,
        priority,
        status: 'pending',
        called_by: safeDoor,
      });

    if (insertErr) {
      console.warn('[blockedScanAlert] insert warning:', insertErr.message || insertErr);
      return { emitted: false, reason: 'insert_error' };
    }
    return { emitted: true, priority, table_number: parsedTable };
  } catch (err) {
    console.warn('[blockedScanAlert] non-fatal exception:', err?.message || err);
    return { emitted: false, reason: 'exception' };
  }
}

/**
 * Detect impossible-travel / dual-station card-sharing anomalies:
 *  1. Same member card scanned across two distinct stations within <= 20s
 *     (checked via fast in-memory window + cross-instance `commander_activity_log`).
 *  2. Member card scanned at Table X while actively seated (not paused/meal_break) at Table Y.
 *
 * Non-blocking: emits a 60s-deduped `CARD_SHARING_SUSPECTED` floor security alert
 * and returns a structured warning badge without failing legitimate desk lookups.
 */
export async function evaluateCardSharingAnomaly(
  sb,
  {
    venueId,
    member,
    stationId = '',
    doorLabel = '',
    source = '',
    tableNumber = null,
    activeTableNumber = null,
    activeSeatState = 'active',
    nowMs = Date.now(),
  } = {},
) {
  if (!venueId || !member?.id) return null;
  const parsedReqTable = Number.isInteger(Number(tableNumber)) && Number(tableNumber) > 0
    ? Number(tableNumber)
    : null;
  const parsedActiveTable = Number.isInteger(Number(activeTableNumber)) && Number(activeTableNumber) > 0
    ? Number(activeTableNumber)
    : null;
  const currentStation = String(
    stationId
    || (parsedReqTable ? `table_${parsedReqTable}` : '')
    || doorLabel
    || source
    || ''
  ).trim().toLowerCase().slice(0, 80);

  const memberName = [member.first_name, member.last_name].filter(Boolean).join(' ').trim() || 'Member';
  let anomalyDetail = '';

  // Prune stale in-memory entries opportunistically
  if (recentStationScans.size > 500) {
    for (const [k, v] of recentStationScans.entries()) {
      if (!v || nowMs - v.atMs > DUAL_STATION_WINDOW_MS * 2) recentStationScans.delete(k);
    }
  }

  const cacheKey = `${venueId}:${member.id}`;
  if (currentStation) {
    const prev = recentStationScans.get(cacheKey);
    if (prev && prev.station !== currentStation && nowMs - prev.atMs >= 0 && nowMs - prev.atMs <= DUAL_STATION_WINDOW_MS) {
      const secs = Math.max(1, Math.round((nowMs - prev.atMs) / 1000));
      anomalyDetail = `Card Scanned At ${doorLabel || currentStation} Only ${secs}s After ${prev.label || prev.station}`;
    }
    recentStationScans.set(cacheKey, {
      station: currentStation,
      label: doorLabel || currentStation,
      atMs: nowMs,
    });
  }

  if (!anomalyDetail && parsedReqTable && parsedActiveTable && parsedReqTable !== parsedActiveTable && activeSeatState === 'active') {
    anomalyDetail = `Card Scanned At Table ${parsedReqTable} While Actively Seated At Table ${parsedActiveTable}`;
  }

  // Cross-instance check via commander_activity_log when station context is supplied
  if (!anomalyDetail && currentStation && sb && typeof sb.from === 'function') {
    try {
      const sinceIso = new Date(nowMs - DUAL_STATION_WINDOW_MS).toISOString();
      const { data: rows, error: logErr } = await sb
        .from('commander_activity_log')
        .select('id, event_type, detail, table_number, metadata, created_at')
        .eq('venue_id', venueId)
        .eq('member_id', member.id)
        .gte('created_at', sinceIso)
        .limit(5);
      if (logErr) {
        // Non-fatal in environments or test mocks without activity log rows
      } else if (Array.isArray(rows)) {
        const conflict = rows.find((r) => {
          const loggedStation = String(
            r?.metadata?.station_id
            || (r?.table_number ? `table_${r.table_number}` : '')
            || r?.detail
            || ''
          ).trim().toLowerCase();
          return loggedStation && loggedStation !== currentStation;
        });
        if (conflict) {
          const otherLabel = conflict?.metadata?.station_id
            || (conflict?.table_number ? `Table ${conflict.table_number}` : conflict?.detail || 'Another Station');
          anomalyDetail = `Card Scanned Across Two Stations Within 20s (${otherLabel} And ${doorLabel || currentStation})`;
        }
      }
    } catch {
      /* non-fatal */
    }
  }

  if (!anomalyDetail) return null;

  await emitBlockedScanSecurityAlert(sb, {
    venueId,
    code: 'CARD_SHARING_SUSPECTED',
    memberName,
    memberId: member.id,
    tableNumber: parsedReqTable ?? parsedActiveTable ?? null,
    doorLabel: `${doorLabel || currentStation || 'Scanner'} (${anomalyDetail})`,
  });

  return {
    code: 'CARD_SHARING_SUSPECTED',
    severity: 'warn',
    label: 'Dual-Station / Card Sharing Alert',
    detail: anomalyDetail,
  };
}

export function resetCardSharingTrackerForTests() {
  recentStationScans.clear();
}

export { ALERTABLE_BLOCK_CODES, DEDUPE_WINDOW_MS, DUAL_STATION_WINDOW_MS };
