/**
 * Emergency Offline / Paper-Backup Pit Sheet Snapshot Utility
 *
 * Persists a bounded venue-scoped room snapshot in `localStorage` on every
 * successful floor refresh (`commander_pit_sheet_v1_<venueId>`), reads it back
 * 100% offline, and builds an XSS-safe, high-contrast black-on-white printable
 * Pit Sheet document for emergency floor continuity during network outages.
 */

export const PIT_SHEET_STORAGE_PREFIX = 'commander_pit_sheet_v1_';
const MAX_TABLES = 100;
const MAX_SEATS_PER_TABLE = 10;
const MAX_CALLS = 50;
const MAX_CHAINS = 30;
const MAX_WAITLIST = 60;

function trimText(val, maxLen = 80) {
  if (val === null || val === undefined) return '';
  return String(val).replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function pitSheetStorageKey(venueId) {
  const clean = String(venueId ?? '').trim();
  if (!clean) return null;
  return `${PIT_SHEET_STORAGE_PREFIX}${clean}`;
}

export function escapePitSheetHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;');
}

export function buildPitSheetSnapshot({
  venueId = null,
  venueName = '',
  tables = [],
  games = [],
  sessions = {},
  dealerMap = {},
  floorCalls = [],
  mustMoveChains = [],
  waitlist = [],
  capturedAt = null,
} = {}) {
  const gamesByTableId = new Map();
  for (const g of Array.isArray(games) ? games : []) {
    if (!g || g.status === 'closed') continue;
    if (g.table_id !== undefined && g.table_id !== null) {
      gamesByTableId.set(String(g.table_id), g);
    }
  }

  const normalizedTables = (Array.isArray(tables) ? tables : [])
    .slice(0, MAX_TABLES)
    .map((t) => {
      const tNum = Number(t?.table_number ?? t?.number ?? 0);
      const game = gamesByTableId.get(String(t?.id))
        || (Array.isArray(t?.commander_games) ? t.commander_games.find((g) => g && g.status !== 'closed') : null);
      const maxSeats = Math.max(2, Math.min(MAX_SEATS_PER_TABLE, Number(t?.max_seats || game?.max_players || 9) || 9));
      const rawSess = sessions && typeof sessions === 'object' ? (sessions[tNum] || sessions[String(tNum)] || []) : [];
      const heldMap = t?.features && typeof t.features.held_seats === 'object' && t.features.held_seats ? t.features.held_seats : {};
      const seatRows = [];

      for (let seatNum = 1; seatNum <= maxSeats; seatNum += 1) {
        const sess = Array.isArray(rawSess) ? rawSess.find((s) => Number(s?.seat_number) === seatNum) : null;
        const fallbackSeat = Array.isArray(t?.seats)
          ? t.seats.find((s) => Number(s?.seat_number) === seatNum && String(s?.status || '').toLowerCase() === 'occupied')
          : null;
        const held = heldMap[String(seatNum)] || null;
        if (sess) {
          seatRows.push({
            seat_number: seatNum,
            player_name: trimText(sess.player_name || 'Player', 48),
            status: trimText(sess.session_status || sess.status || 'active', 24),
          });
        } else if (fallbackSeat) {
          seatRows.push({
            seat_number: seatNum,
            player_name: trimText(fallbackSeat.player_name || 'Player', 48),
            status: 'seated',
          });
        } else if (held) {
          seatRows.push({
            seat_number: seatNum,
            player_name: trimText(typeof held === 'object' ? (held.player_name || 'Held') : 'Held', 48),
            status: 'held',
          });
        }
      }

      const activeDealer = (dealerMap && (dealerMap[tNum] || dealerMap[String(tNum)])) || game?.dealer_name || '';
      const activeGameType = trimText((game?.game_type || t?.game_type || '').toUpperCase(), 20);
      const activeStakes = trimText(game?.stakes || t?.stakes || '', 24);
      const occupiedCount = Math.max(
        seatRows.filter((s) => s.status !== 'held').length,
        Number(game?.current_players ?? t?.current_players ?? t?.seated_count ?? 0) || 0,
      );

      return {
        table_number: Number.isFinite(tNum) && tNum > 0 ? tNum : 0,
        table_name: trimText(t?.table_name || (tNum ? `Table ${tNum}` : 'Table'), 48),
        status: trimText(game ? 'in_use' : (t?.status || 'available'), 24),
        mode: trimText(t?.mode || t?.table_purpose || 'cash', 20),
        game_type: activeGameType,
        stakes: activeStakes,
        max_seats: maxSeats,
        current_players: Math.min(maxSeats, occupiedCount),
        dealer_name: trimText(activeDealer, 48),
        is_must_move: Boolean(game?.is_must_move),
        seats: seatRows,
      };
    })
    .sort((a, b) => a.table_number - b.table_number);

  // Normalize open floor calls (supports either flat array or table_number -> calls[] map)
  const rawCallsList = [];
  if (Array.isArray(floorCalls)) {
    rawCallsList.push(...floorCalls);
  } else if (floorCalls && typeof floorCalls === 'object') {
    for (const [k, v] of Object.entries(floorCalls)) {
      if (Array.isArray(v)) {
        v.forEach((c) => rawCallsList.push(c));
      } else if (typeof v === 'number' && v > 0) {
        rawCallsList.push({ table_number: Number(k), reason: 'floor_call', priority: 'normal', status: 'pending', count: v });
      }
    }
  }
  const normalizedCalls = rawCallsList
    .filter((c) => c && typeof c === 'object')
    .slice(0, MAX_CALLS)
    .map((c) => ({
      table_number: Number(c.table_number) || 0,
      reason: trimText(c.reason || 'floor_call', 32),
      priority: trimText(c.priority || 'normal', 20),
      status: trimText(c.status || 'pending', 20),
      description: trimText(c.description || '', 80),
      created_at: trimText(c.created_at || '', 40),
    }));

  // Derive must-move chains from explicit input or games parent_game_id links
  const derivedChains = [];
  if (Array.isArray(mustMoveChains) && mustMoveChains.length > 0) {
    for (const ch of mustMoveChains.slice(0, MAX_CHAINS)) {
      if (!ch || typeof ch !== 'object') continue;
      derivedChains.push({
        from_table: Number(ch.from_table ?? ch.feeder_table ?? 0) || 0,
        to_table: Number(ch.to_table ?? ch.main_table ?? 0) || 0,
        game_label: trimText(ch.game_label || `${ch.stakes || ''} ${ch.game_type || ''}`.trim(), 40),
        next_player: trimText(ch.next_player || ch.player_name || '', 48),
      });
    }
  } else if (Array.isArray(games) && games.length > 0) {
    const gameById = new Map(games.filter((g) => g?.id).map((g) => [String(g.id), g]));
    const tableNumById = new Map((Array.isArray(tables) ? tables : []).filter((t) => t?.id).map((t) => [String(t.id), Number(t.table_number ?? t.number ?? 0)]));
    for (const g of games) {
      if (!g || g.status === 'closed' || !g.is_must_move) continue;
      const parent = g.parent_game_id ? gameById.get(String(g.parent_game_id)) : null;
      const fromNum = Number(g.table_number || tableNumById.get(String(g.table_id)) || 0);
      const toNum = parent ? Number(parent.table_number || tableNumById.get(String(parent.table_id)) || 0) : 0;
      if (fromNum > 0) {
        derivedChains.push({
          from_table: fromNum,
          to_table: toNum,
          game_label: trimText(`${String(g.game_type || '').toUpperCase()} ${g.stakes || ''}`.trim(), 40),
          next_player: '',
        });
      }
      if (derivedChains.length >= MAX_CHAINS) break;
    }
  }

  // Normalize waitlist (supports array of entries OR grouped counts object)
  const normalizedWaitlist = [];
  if (Array.isArray(waitlist)) {
    waitlist
      .filter((w) => w && typeof w === 'object' && ['waiting', 'called'].includes(String(w.status || 'waiting').toLowerCase()))
      .slice(0, MAX_WAITLIST)
      .forEach((w, idx) => {
        normalizedWaitlist.push({
          position: Number(w.position) || idx + 1,
          player_name: trimText(w.player_name || w.name || 'Player', 48),
          game_type: trimText(String(w.game_type || '').toUpperCase(), 20),
          stakes: trimText(w.stakes || '', 24),
          status: trimText(w.status || 'waiting', 20),
        });
      });
  } else if (waitlist && typeof waitlist === 'object') {
    let idx = 1;
    for (const [gameKey, count] of Object.entries(waitlist)) {
      const n = Number(count) || 0;
      if (n <= 0) continue;
      normalizedWaitlist.push({
        position: idx++,
        player_name: `${n} Waiting`,
        game_type: trimText(gameKey.toUpperCase(), 20),
        stakes: '',
        status: 'waiting',
      });
      if (normalizedWaitlist.length >= MAX_WAITLIST) break;
    }
  }

  return {
    version: 1,
    venue_id: venueId !== null && venueId !== undefined ? String(venueId) : null,
    venue_name: trimText(venueName, 80),
    capturedAt: typeof capturedAt === 'string' && capturedAt.trim() ? capturedAt.trim() : new Date().toISOString(),
    tables: normalizedTables,
    open_calls: normalizedCalls,
    must_move_chains: derivedChains,
    waitlist: normalizedWaitlist,
  };
}

export function savePitSheetSnapshot(venueId, snapshot) {
  const key = pitSheetStorageKey(venueId);
  if (!key || !snapshot || typeof snapshot !== 'object') return { ok: false, key: null };
  if (typeof window === 'undefined' || !window.localStorage) return { ok: false, key };
  try {
    const normalized = snapshot.version === 1 && Array.isArray(snapshot.tables)
      ? {
          ...snapshot,
          venue_id: String(venueId),
          capturedAt: snapshot.capturedAt || new Date().toISOString(),
          tables: snapshot.tables.slice(0, MAX_TABLES),
          open_calls: (Array.isArray(snapshot.open_calls) ? snapshot.open_calls : []).slice(0, MAX_CALLS),
          must_move_chains: (Array.isArray(snapshot.must_move_chains) ? snapshot.must_move_chains : []).slice(0, MAX_CHAINS),
          waitlist: (Array.isArray(snapshot.waitlist) ? snapshot.waitlist : []).slice(0, MAX_WAITLIST),
        }
      : buildPitSheetSnapshot({ ...snapshot, venueId });
    window.localStorage.setItem(key, JSON.stringify(normalized));
    return { ok: true, key, capturedAt: normalized.capturedAt };
  } catch {
    return { ok: false, key };
  }
}

export function loadPitSheetSnapshot(venueId) {
  const key = pitSheetStorageKey(venueId);
  if (!key || typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.tables)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function formatPrintableTimestamp(iso) {
  if (!iso) return 'Unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return trimText(iso, 40);
  try {
    return d.toLocaleString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return d.toISOString();
  }
}

function formatStatusLabel(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'in_use') return 'Active';
  if (s === 'available') return 'Open';
  if (s === 'maintenance') return 'Maintenance';
  if (s === 'reserved') return 'Reserved';
  if (s === 'breaking') return 'Breaking';
  return trimText(status || 'Open', 24) || 'Open';
}

export function buildPrintablePitSheetHtml(snapshot, { venueName = '', offline = false, printedAt = '' } = {}) {
  const snap = snapshot && typeof snapshot === 'object' ? snapshot : { tables: [], open_calls: [], must_move_chains: [], waitlist: [] };
  const tables = Array.isArray(snap.tables) ? snap.tables : [];
  const openCalls = Array.isArray(snap.open_calls) ? snap.open_calls : [];
  const chains = Array.isArray(snap.must_move_chains) ? snap.must_move_chains : [];
  const waitlist = Array.isArray(snap.waitlist) ? snap.waitlist : [];

  const resolvedVenue = escapePitSheetHtml(venueName || snap.venue_name || 'Club Commander Poker Room');
  const capturedLabel = escapePitSheetHtml(formatPrintableTimestamp(snap.capturedAt));
  const printedLabel = escapePitSheetHtml(formatPrintableTimestamp(printedAt || new Date().toISOString()));
  const isOffline = Boolean(offline || (typeof navigator !== 'undefined' && navigator.onLine === false));

  const activeTablesCount = tables.filter((t) => String(t?.status || '').toLowerCase() === 'in_use').length;
  const totalSeated = tables.reduce((sum, t) => sum + (Number(t?.current_players) || 0), 0);

  const tableRowsHtml = tables.length === 0
    ? '<tr><td colspan="6" class="empty">No Table Data Recorded In Snapshot</td></tr>'
    : tables.map((t) => {
        const gameText = [t.game_type, t.stakes].filter(Boolean).join(' ') || (t.mode === 'tournament' ? 'Tournament' : 'Idle');
        const seatsList = Array.isArray(t.seats) && t.seats.length > 0
          ? t.seats.map((s) => {
              const tag = s.status && !['active', 'seated', 'occupied'].includes(String(s.status).toLowerCase())
                ? ` [${formatStatusLabel(s.status)}]`
                : '';
              return `S${Number(s.seat_number) || '?'}: ${escapePitSheetHtml(s.player_name || 'Player')}${escapePitSheetHtml(tag)}`;
            }).join(' | ')
          : 'No Seated Players Listed';
        return `<tr>
          <td><strong>T${escapePitSheetHtml(t.table_number)}</strong>${t.table_name && t.table_name !== `Table ${t.table_number}` ? `<div class="sub">${escapePitSheetHtml(t.table_name)}</div>` : ''}</td>
          <td>${escapePitSheetHtml(gameText)}${t.is_must_move ? ' <span class="tag">Must-Move</span>' : ''}</td>
          <td>${escapePitSheetHtml(formatStatusLabel(t.status))}</td>
          <td>${escapePitSheetHtml(`${Number(t.current_players) || 0}/${Number(t.max_seats) || 9}`)}</td>
          <td>${escapePitSheetHtml(t.dealer_name || 'Unassigned')}</td>
          <td class="seats-cell">${seatsList}</td>
        </tr>`;
      }).join('');

  const callsHtml = openCalls.length === 0
    ? '<p class="empty-line">No Open Floor Calls Recorded.</p>'
    : `<table>
        <thead><tr><th>Table</th><th>Reason</th><th>Priority</th><th>Status</th><th>Notes</th></tr></thead>
        <tbody>${openCalls.map((c) => `<tr>
          <td><strong>Table ${escapePitSheetHtml(c.table_number)}</strong></td>
          <td>${escapePitSheetHtml(c.reason)}</td>
          <td>${escapePitSheetHtml(c.priority)}</td>
          <td>${escapePitSheetHtml(c.status)}</td>
          <td>${escapePitSheetHtml(c.description || '')}</td>
        </tr>`).join('')}</tbody>
      </table>`;

  const chainsHtml = chains.length === 0
    ? '<p class="empty-line">No Active Must-Move Chains Recorded.</p>'
    : `<table>
        <thead><tr><th>Feeder Table</th><th>Main Table</th><th>Game</th><th>Next Player</th></tr></thead>
        <tbody>${chains.map((ch) => `<tr>
          <td><strong>Table ${escapePitSheetHtml(ch.from_table)}</strong></td>
          <td>${ch.to_table ? `<strong>Table ${escapePitSheetHtml(ch.to_table)}</strong>` : 'Main Table'}</td>
          <td>${escapePitSheetHtml(ch.game_label || '')}</td>
          <td>${escapePitSheetHtml(ch.next_player || 'Next Eligible')}</td>
        </tr>`).join('')}</tbody>
      </table>`;

  const waitlistHtml = waitlist.length === 0
    ? '<p class="empty-line">No Active Waitlist Entries Recorded.</p>'
    : `<table>
        <thead><tr><th>#</th><th>Player</th><th>Game</th><th>Stakes</th><th>Status</th></tr></thead>
        <tbody>${waitlist.map((w, i) => `<tr>
          <td>${escapePitSheetHtml(w.position || i + 1)}</td>
          <td><strong>${escapePitSheetHtml(w.player_name)}</strong></td>
          <td>${escapePitSheetHtml(w.game_type)}</td>
          <td>${escapePitSheetHtml(w.stakes)}</td>
          <td>${escapePitSheetHtml(w.status)}</td>
        </tr>`).join('')}</tbody>
      </table>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Emergency Floor Pit Sheet - ${resolvedVenue}</title>
<style>
  @page { size: letter landscape; margin: 0.45in; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', Arial, sans-serif; background: #FFFFFF; color: #000000; margin: 0; padding: 16px; font-size: 11px; line-height: 1.35; }
  header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #000000; padding-bottom: 8px; margin-bottom: 12px; gap: 12px; }
  h1 { font-size: 18px; margin: 0 0 3px; letter-spacing: 0.02em; }
  .venue { font-size: 14px; font-weight: 700; }
  .meta { font-size: 10px; color: #111111; text-align: right; }
  .offline-banner { border: 2px solid #000000; background: #F2F2F2; padding: 6px 10px; margin-bottom: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.04em; }
  .summary { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-bottom: 12px; }
  .stat { border: 1px solid #000000; padding: 6px 8px; }
  .stat-label { font-size: 9px; text-transform: uppercase; font-weight: 700; }
  .stat-val { font-size: 15px; font-weight: 800; }
  h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; margin: 14px 0 5px; border-bottom: 1px solid #000000; padding-bottom: 3px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 10px; }
  th, td { border: 1px solid #000000; padding: 4px 6px; text-align: left; vertical-align: top; }
  th { background: #E8E8E8; font-size: 10px; text-transform: uppercase; font-weight: 800; }
  .sub { font-size: 9px; color: #222222; }
  .seats-cell { font-size: 10px; }
  .tag { display: inline-block; border: 1px solid #000000; padding: 0 4px; font-size: 9px; font-weight: 700; margin-left: 4px; }
  .empty, .empty-line { text-align: left; font-style: italic; color: #222222; padding: 6px; }
  .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  footer { margin-top: 12px; border-top: 1px solid #000000; padding-top: 6px; font-size: 9px; display: flex; justify-content: space-between; }
  @media print { body { padding: 0; } }
</style>
</head>
<body>
  <header>
    <div>
      <h1>Emergency Floor Pit Sheet</h1>
      <div class="venue">${resolvedVenue}</div>
    </div>
    <div class="meta">
      <div><strong>Snapshot Captured:</strong> ${capturedLabel}</div>
      <div><strong>Printed:</strong> ${printedLabel}</div>
    </div>
  </header>
  ${isOffline ? `<div class="offline-banner">Offline Cached Snapshot - Captured ${capturedLabel}</div>` : ''}
  <div class="summary">
    <div class="stat"><div class="stat-label">Active Tables</div><div class="stat-val">${activeTablesCount} / ${tables.length}</div></div>
    <div class="stat"><div class="stat-label">Seated Players</div><div class="stat-val">${totalSeated}</div></div>
    <div class="stat"><div class="stat-label">Open Floor Calls</div><div class="stat-val">${openCalls.length}</div></div>
    <div class="stat"><div class="stat-label">Waitlist Entries</div><div class="stat-val">${waitlist.length}</div></div>
  </div>
  <h2>Tables, Seated Players &amp; Active Dealers</h2>
  <table>
    <thead>
      <tr>
        <th style="width:9%">Table</th>
        <th style="width:14%">Game &amp; Stakes</th>
        <th style="width:9%">Status</th>
        <th style="width:7%">Seats</th>
        <th style="width:13%">Active Dealer</th>
        <th>Seated &amp; Held Seats</th>
      </tr>
    </thead>
    <tbody>${tableRowsHtml}</tbody>
  </table>
  <div class="two-col">
    <div>
      <h2>Open Floor Calls</h2>
      ${callsHtml}
      <h2>Active Must-Move Chains</h2>
      ${chainsHtml}
    </div>
    <div>
      <h2>Top Waitlist</h2>
      ${waitlistHtml}
    </div>
  </div>
  <footer>
    <span>Club Commander Emergency Pit Sheet Backup</span>
    <span>Verify Live Seat Assignments Upon Network Recovery</span>
  </footer>
</body>
</html>`;
}

export function openPrintablePitSheet(snapshot, opts = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  const html = buildPrintablePitSheetHtml(snapshot, opts);
  try {
    const printWin = window.open('', '_blank', 'width=1024,height=840');
    if (printWin && printWin.document) {
      printWin.document.open();
      printWin.document.write(html);
      printWin.document.close();
      printWin.focus();
      setTimeout(() => {
        try { printWin.print(); } catch { /* ignore */ }
      }, 200);
      return true;
    }
  } catch {
    // Fall through to hidden iframe print trigger
  }

  try {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow?.document;
    if (!doc) {
      document.body.removeChild(iframe);
      return false;
    }
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch { /* ignore */ }
      setTimeout(() => {
        try {
          if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        } catch { /* ignore */ }
      }, 1500);
    }, 200);
    return true;
  } catch {
    return false;
  }
}

export default {
  PIT_SHEET_STORAGE_PREFIX,
  pitSheetStorageKey,
  escapePitSheetHtml,
  buildPitSheetSnapshot,
  savePitSheetSnapshot,
  loadPitSheetSnapshot,
  buildPrintablePitSheetHtml,
  openPrintablePitSheet,
};
