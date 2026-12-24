/**
 * Shift Handoff formatting, snapshot extraction, and print report helpers.
 * Zero emojis, zero em/en dashes.
 */
import { asArray, asNumber, asObject } from '../../../lib/commander/apiShape';

export function outstandingItems(incidents, calls) {
  return [
    ...asArray(incidents).map(
      (inc) => `[${String(inc.severity || 'medium').toUpperCase()} Incident] ${inc.description || inc.incident_type || 'Incident'}`
    ),
    ...asArray(calls).map(
      (fc) => `[Floor Call T${fc.table_number || '?'}] ${fc.reason || 'Assistance'} (${fc.status || 'pending'})`
    ),
  ];
}

export function savedItems(handoff) {
  return outstandingItems(handoff?.open_incidents_snapshot, handoff?.pending_floor_calls_snapshot);
}

export function describePausedTournamentStatus(pt) {
  if (!pt || typeof pt !== 'object') return 'Paused';
  if (pt.final_hands?.active) {
    if (pt.final_hands.completed) return 'Final Hands Complete';
    return `Final Hands (${asNumber(pt.final_hands.current, 1)}/${asNumber(pt.final_hands.total, 5)})`;
  }
  if (pt.hand_for_hand) return 'Hand-For-Hand';
  if (pt.on_break) return 'On Break';
  return 'Paused';
}

export function extractErrorMessage(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error === 'object' && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

export function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatMoney(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '$0.00';
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Whose cash it is. An open drawer says only what it opened with: its count is still to come, blind. */
export function drawerLine(d) {
  return d.status === 'closed'
    ? `Drawer Closed, ${formatMoney(d.counted_cash)} Counted, ${formatMoney(d.variance)} Difference`
    : `Drawer Open, ${formatMoney(d.opening_cash)} Opening Cash`;
}

export function formatSignedMoney(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '$0.00';
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n > 0) return `+$${abs}`;
  if (n < 0) return `-$${abs}`;
  return '$0.00';
}

export function formatSignedMinutes(val) {
  const n = Math.round(Number(val) || 0);
  if (n > 0) return `+${n}m`;
  if (n < 0) return `${n}m`;
  return '0m';
}

export function formatHandoffTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export function buildShiftHandoffPrintHtml(h) {
  const cage = asObject(h.cage_snapshot);
  const tables = asArray(h.table_snapshot);
  const promos = asArray(h.active_promotions);
  const pausedTourneys = asArray(h.paused_tournaments_snapshot);
  const outstanding = savedItems(h);
  return `<!DOCTYPE html>
<html>
<head>
  <title>Shift Handoff Report</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #111; max-width: 720px; margin: 24px auto; padding: 0 16px; }
    h1 { font-size: 20px; margin: 0 0 6px; }
    .meta { border-bottom: 2px solid #111; padding-bottom: 10px; margin-bottom: 16px; font-size: 13px; }
    h2 { font-size: 14px; text-transform: uppercase; border-bottom: 1px solid #ccc; padding-bottom: 4px; margin: 16px 0 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 12px; }
    td { padding: 6px 4px; border-bottom: 1px solid #eee; }
    td.val { text-align: right; font-weight: 600; }
    .box { background: #f5f5f5; padding: 10px; border-radius: 6px; white-space: pre-wrap; font-size: 13px; }
  </style>
</head>
<body>
  <h1>Shift Handoff Report</h1>
  <div class="meta">
    <div><strong>Outgoing Floor:</strong> ${escapeHtml(h.outgoing_staff_name || 'Floor Staff')}</div>
    <div><strong>Incoming Floor:</strong> ${escapeHtml(h.incoming_staff_name || 'Pending')}</div>
    <div><strong>Status:</strong> ${escapeHtml(h.status === 'acknowledged' ? 'Acknowledged' : 'Pending')}</div>
    <div><strong>Submitted:</strong> ${escapeHtml(formatHandoffTime(h.handoff_time || h.created_at))}</div>
    ${h.acknowledged_at ? `<div><strong>Acknowledged At:</strong> ${escapeHtml(formatHandoffTime(h.acknowledged_at))}</div>` : ''}
  </div>
  <h2>Floor &amp; Cage Snapshot</h2>
  <table>
    <tr><td>Open Tables / Seated Players / Waitlist / Open Incidents</td><td class="val">${escapeHtml(h.open_tables_count)} / ${escapeHtml(h.active_players_count)} / ${escapeHtml(h.waitlist_count)} / ${escapeHtml(h.open_incidents_count)}</td></tr>
    ${h.cage_snapshot ? `
    <tr><td>Cage Buy-Ins / Cash-Outs / Net Drop</td><td class="val">${escapeHtml(formatMoney(cage.total_buy_ins))} / ${escapeHtml(formatMoney(cage.total_cash_outs))} / ${escapeHtml(formatMoney(cage.net_drop))}</td></tr>
    <tr><td>Cash Drawer Count / Expected / Variance</td><td class="val">${cage.cash_drawer_count != null ? escapeHtml(formatMoney(cage.cash_drawer_count)) : 'N/A'} / ${escapeHtml(formatMoney(cage.expected_cash_drawer))} / ${cage.cash_variance != null ? escapeHtml(formatMoney(cage.cash_variance)) : 'N/A'}</td></tr>
    <tr><td>Opening Bank</td><td class="val">${cage.opening_bank_recorded ? escapeHtml(formatMoney(cage.opening_bank)) : 'Unrecorded'}</td></tr>
    <tr><td>Outstanding Card Minutes / Reported Pending Device Actions</td><td class="val">${escapeHtml(cage.outstanding_card_minutes ?? 'Unknown')} / ${escapeHtml(cage.device_pending_count ?? 'Unknown')}</td></tr>
    <tr><td>Chip Rack Count</td><td class="val">${cage.chip_rack_count != null ? escapeHtml(formatMoney(cage.chip_rack_count)) : 'N/A'}</td></tr>
    ` : ''}
    ${h.tv_fleet_snapshot && Number(h.tv_fleet_snapshot.total) > 0 ? `
    <tr><td>TV Fleet Health (Online / Offline / Degraded / HDMI Off)</td><td class="val">${escapeHtml(h.tv_fleet_snapshot.online)} / ${escapeHtml(h.tv_fleet_snapshot.offline)} / ${escapeHtml(h.tv_fleet_snapshot.degraded)} / ${escapeHtml(h.tv_fleet_snapshot.hdmi_off ?? 0)}</td></tr>
    ` : ''}
    ${h.card_time_adjustments_snapshot ? `
    <tr><td>Manual Card Time Adjustments (Count / Added / Deducted / Reversed / Net)</td><td class="val">${escapeHtml(h.card_time_adjustments_snapshot.count ?? 0)} / +${escapeHtml(h.card_time_adjustments_snapshot.added_minutes ?? 0)}m / -${escapeHtml(h.card_time_adjustments_snapshot.deducted_minutes ?? 0)}m / ${escapeHtml(h.card_time_adjustments_snapshot.reversed_minutes ?? 0)}m / ${escapeHtml(formatSignedMinutes(h.card_time_adjustments_snapshot.net_minutes))}</td></tr>
    ` : ''}
  </table>
  ${asArray(cage.drawers).length > 0 ? `<h2>Cashier Drawers</h2><table>${asArray(cage.drawers).map((d) => `<tr><td>${escapeHtml(d.staff_name)}</td><td class="val">${escapeHtml(drawerLine(d))}</td></tr>`).join('')}</table>` : ''}
  ${tables.length > 0 ? `<h2>Tables (${tables.length})</h2><table>${tables.map((t) => `<tr><td>T${escapeHtml(t.table_number)} - ${escapeHtml(t.game)}</td><td class="val">${escapeHtml(t.players)}/${escapeHtml(t.max_seats)}</td></tr>`).join('')}</table>` : ''}
  ${pausedTourneys.length > 0 ? `<h2>Paused Tournaments (${pausedTourneys.length})</h2><table>${pausedTourneys.map((pt) => `<tr><td>${escapeHtml(pt.name)} (${escapeHtml(describePausedTournamentStatus(pt))}) - ${escapeHtml(pt.pause_reason || 'No Reason Recorded')}</td><td class="val">${escapeHtml(asNumber(pt.paused_minutes, 0))}m</td></tr>`).join('')}</table>` : ''}
  ${promos.length > 0 ? `<h2>Active Promotions</h2><div class="box">${escapeHtml(promos.map((p) => p.name).join(', '))}</div>` : ''}
  ${outstanding.length ? `<h2>Open Items At Handoff</h2><ul>${outstanding.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : ''}
  ${h.notes ? `<h2>Floor Notes</h2><div class="box">${escapeHtml(h.notes)}</div>` : ''}
  ${h.issues ? `<h2>Active Issues</h2><div class="box">${escapeHtml(h.issues)}</div>` : ''}
  ${h.vip_alerts ? `<h2>VIP / Player Alerts</h2><div class="box">${escapeHtml(h.vip_alerts)}</div>` : ''}
  ${h.pending_actions ? `<h2>Pending Actions</h2><div class="box">${escapeHtml(h.pending_actions)}</div>` : ''}
</body>
</html>`;
}
