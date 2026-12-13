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
  'MEMBER_BANNED',
  'SELF_EXCLUDED',
]);

const DEDUPE_WINDOW_MS = 60_000;

function formatReasonLabel(code) {
  switch (code) {
    case 'CARD_REVOKED':
    case 'CARD_REPLACED':
      return 'Revoked / Lost Card Scan';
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

  // Revoked cards use 'high' (floating Floor pill without waking off-shift SMS);
  // banned / self-excluded scans use 'urgent' for immediate security escalation.
  const priority = (normalizedCode === 'CARD_REVOKED' || normalizedCode === 'CARD_REPLACED') ? 'high' : 'urgent';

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

export { ALERTABLE_BLOCK_CODES, DEDUPE_WINDOW_MS };
