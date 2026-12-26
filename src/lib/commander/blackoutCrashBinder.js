/**
 * Rolling 60-Second "ISP Fiber Blackout" Crash Binder (Phase 2 — Item #10)
 *
 * Maintains a rolling 60-second SHA-256 checksummed disaster-recovery snapshot in
 * browser IndexedDB + localStorage fallback containing:
 *   1. Active tournament stacks & seat assignments
 *   2. Open cash tables & time-billing balances
 *   3. Live waitlist queue
 *   4. Cashier cage drawer totals
 *
 * Generates a 1-click Offline Printable Blackout Floor & Cage Binder HTML sheet
 * with strict HTML entity escaping and ZERO `<script>` tags anywhere in the
 * generated print document.
 */
import { escapeHtml } from './reportExport.js';

export const BLACKOUT_BINDER_DB_NAME = 'commander_disaster_binder_db';
export const BLACKOUT_BINDER_STORE_NAME = 'snapshots';
export const BLACKOUT_BINDER_LS_PREFIX = 'commander_blackout_binder_v1_';
export const BLACKOUT_BINDER_INTERVAL_MS = 60_000;

function canonicalizeForHash(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalizeForHash).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys
    .filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalizeForHash(value[k])}`)
    .join(',')}}`;
}

/**
 * Pure SHA-256 implementation fallback when `crypto.subtle` is unavailable
 * (e.g. non-secure LAN HTTP fallback during an ISP outage) so every snapshot
 * still receives an authentic RFC 6234 SHA-256 hex digest.
 */
function sha256PureAsciiUtf8(input) {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const rotr = (n, x) => (x >>> n) | (x << (32 - n));
  const bytes = Array.from(new TextEncoder().encode(String(input)));
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while ((bytes.length % 64) !== 56) bytes.push(0);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  bytes.push((hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff);
  bytes.push((lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Array(64);

  for (let i = 0; i < bytes.length; i += 64) {
    for (let t = 0; t < 16; t += 1) {
      const j = i + t * 4;
      w[t] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
    }
    for (let t = 16; t < 64; t += 1) {
      const s0 = (rotr(7, w[t - 15]) ^ rotr(18, w[t - 15]) ^ (w[t - 15] >>> 3)) >>> 0;
      const s1 = (rotr(17, w[t - 2]) ^ rotr(19, w[t - 2]) ^ (w[t - 2] >>> 10)) >>> 0;
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let t = 0; t < 64; t += 1) {
      const S1 = (rotr(6, e) ^ rotr(11, e) ^ rotr(25, e)) >>> 0;
      const ch = ((e & f) ^ ((~e) & g)) >>> 0;
      const temp1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = (rotr(2, a) ^ rotr(13, a) ^ rotr(22, a)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, '0')).join('');
}

export async function computeBinderChecksum(payload) {
  const canonical = canonicalizeForHash(payload);
  try {
    if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto?.subtle?.digest) {
      const encoded = new TextEncoder().encode(canonical);
      const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    /* fall through to deterministic RFC 6234 SHA-256 */
  }
  return sha256PureAsciiUtf8(canonical);
}

export function normalizeBlackoutPayload(raw = {}) {
  const tournaments = Array.isArray(raw.tournaments) ? raw.tournaments : [];
  const tournamentEntries = Array.isArray(raw.tournament_entries) ? raw.tournament_entries : [];
  const cashTables = Array.isArray(raw.cash_tables) ? raw.cash_tables : [];
  const cashSessions = Array.isArray(raw.cash_sessions) ? raw.cash_sessions : [];
  const waitlist = Array.isArray(raw.waitlist) ? raw.waitlist : [];
  const drawers = Array.isArray(raw.drawers) ? raw.drawers : [];
  const cageSummary = raw.cage_summary && typeof raw.cage_summary === 'object' ? raw.cage_summary : {};

  return {
    venue_id: raw.venue_id != null ? String(raw.venue_id) : '',
    venue_name: String(raw.venue_name || 'Poker Room'),
    captured_at: String(raw.captured_at || new Date().toISOString()),
    tournaments: tournaments.map((t) => ({
      id: String(t?.id || ''),
      name: String(t?.name || 'Tournament'),
      status: String(t?.status || 'running'),
      current_level: Number(t?.current_level || 0),
      players_remaining: Number(t?.players_remaining ?? t?.active_players ?? 0),
    })),
    tournament_entries: tournamentEntries.map((e) => ({
      entry_id: String(e?.entry_id || e?.id || ''),
      tournament_id: String(e?.tournament_id || ''),
      tournament_name: String(e?.tournament_name || ''),
      player_name: String(e?.player_name || 'Player'),
      table_number: e?.table_number ?? null,
      seat_number: e?.seat_number ?? null,
      current_chips: Number(e?.current_chips ?? e?.chips ?? 0),
      status: String(e?.status || 'active'),
    })),
    cash_tables: cashTables.map((tbl) => ({
      table_number: tbl?.table_number ?? '',
      table_name: String(tbl?.table_name || `Table ${tbl?.table_number ?? ''}`),
      game_type: String(tbl?.game_type || ''),
      stakes: String(tbl?.stakes || ''),
      status: String(tbl?.status || ''),
    })),
    cash_sessions: cashSessions.map((s) => ({
      session_id: String(s?.id || s?.session_id || ''),
      player_name: String(s?.player_name || 'Player'),
      table_number: s?.table_number ?? '',
      seat_number: s?.seat_number ?? '',
      time_remaining_minutes: Number(s?.time_remaining_minutes ?? s?.time_balance_minutes ?? 0),
      current_chips: s?.current_chips != null ? Number(s.current_chips) : null,
      status: String(s?.status || 'active'),
    })),
    waitlist: waitlist.map((w, idx) => ({
      position: Number(w?.position ?? idx + 1),
      player_name: String(w?.player_name || 'Player'),
      game_type: String(w?.game_type || ''),
      stakes: String(w?.stakes || ''),
      status: String(w?.status || 'waiting'),
    })),
    drawers: drawers.map((d) => ({
      drawer_name: String(d?.station_name || d?.drawer_name || d?.staff_name || 'Cage Drawer'),
      staff_name: String(d?.staff_name || ''),
      opening_bank_usd: Number(d?.opening_float ?? d?.opening_bank_usd ?? 0),
      expected_cash_usd: Number(d?.expected_cash ?? d?.expected_cash_usd ?? 0),
      status: String(d?.status || 'open'),
    })),
    cage_summary: {
      gross_in_usd: Number(cageSummary.gross_in_usd ?? cageSummary.total_in ?? 0),
      cash_outs_usd: Number(cageSummary.cash_outs_usd ?? cageSummary.total_out ?? 0),
      net_drop_usd: Number(cageSummary.net_drop_usd ?? cageSummary.net ?? 0),
    },
  };
}

export async function createBlackoutSnapshot(raw = {}) {
  const payload = normalizeBlackoutPayload(raw);
  const sha256 = await computeBinderChecksum(payload);
  return {
    schema_version: 1,
    sha256,
    payload,
  };
}

export async function verifyBinderSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || !snapshot.payload || !snapshot.sha256) {
    return { valid: false, expected: null, actual: snapshot?.sha256 || null };
  }
  const expected = await computeBinderChecksum(snapshot.payload);
  return {
    valid: expected === snapshot.sha256,
    expected,
    actual: snapshot.sha256,
  };
}

function openBinderIdb() {
  if (typeof indexedDB === 'undefined' || !indexedDB) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(BLACKOUT_BINDER_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BLACKOUT_BINDER_STORE_NAME)) {
          db.createObjectStore(BLACKOUT_BINDER_STORE_NAME, { keyPath: 'venue_id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveBlackoutSnapshot(venueId, rawPayload, { storage = null } = {}) {
  if (!venueId) return null;
  const snapshot = await createBlackoutSnapshot({ ...rawPayload, venue_id: String(venueId) });
  const ls = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  const lsKey = `${BLACKOUT_BINDER_LS_PREFIX}${venueId}`;

  if (ls && typeof ls.setItem === 'function') {
    try {
      ls.setItem(lsKey, JSON.stringify(snapshot));
    } catch {
      /* ignore localStorage quota overflow */
    }
  }

  const db = await openBinderIdb();
  if (db) {
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(BLACKOUT_BINDER_STORE_NAME, 'readwrite');
        tx.objectStore(BLACKOUT_BINDER_STORE_NAME).put({
          venue_id: String(venueId),
          snapshot,
          updated_at: Date.now(),
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    try { db.close(); } catch { /* ignore */ }
  }

  return snapshot;
}

export async function loadBlackoutSnapshot(venueId, { storage = null } = {}) {
  if (!venueId) return null;
  const db = await openBinderIdb();
  if (db) {
    const fromIdb = await new Promise((resolve) => {
      try {
        const tx = db.transaction(BLACKOUT_BINDER_STORE_NAME, 'readonly');
        const req = tx.objectStore(BLACKOUT_BINDER_STORE_NAME).get(String(venueId));
        req.onsuccess = () => resolve(req.result?.snapshot || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    try { db.close(); } catch { /* ignore */ }
    if (fromIdb) return fromIdb;
  }

  const ls = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  if (ls && typeof ls.getItem === 'function') {
    try {
      const raw = ls.getItem(`${BLACKOUT_BINDER_LS_PREFIX}${venueId}`);
      if (raw) return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return null;
}

function fmtUsd(val) {
  const n = Number(val) || 0;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Build Offline Printable Blackout Floor & Cage Binder HTML.
 * SECURITY INVARIANT: Strict HTML entity escaping on every value and ZERO `<script>` tags!
 */
export function buildBlackoutBinderPrintHtml(snapshot) {
  const p = normalizeBlackoutPayload(snapshot?.payload || snapshot || {});
  const sha = escapeHtml(snapshot?.sha256 || 'UNVERIFIED');
  const venueName = escapeHtml(p.venue_name || 'Poker Room');
  const capturedAt = escapeHtml(p.captured_at ? new Date(p.captured_at).toLocaleString('en-US') : 'Unknown');

  const tourneyRows = p.tournament_entries.length > 0
    ? p.tournament_entries.map((e) => `
      <tr>
        <td>${escapeHtml(e.tournament_name || e.tournament_id || '--')}</td>
        <td><strong>${escapeHtml(e.player_name)}</strong></td>
        <td>${escapeHtml(e.table_number != null ? `T${e.table_number}` : '--')}</td>
        <td>${escapeHtml(e.seat_number != null ? `S${e.seat_number}` : '--')}</td>
        <td class="num">${escapeHtml(Number(e.current_chips || 0).toLocaleString('en-US'))}</td>
        <td>${escapeHtml(e.status)}</td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="empty">No Active Tournament Entries In Snapshot</td></tr>';

  const cashRows = p.cash_sessions.length > 0
    ? p.cash_sessions.map((s) => `
      <tr>
        <td>${escapeHtml(s.table_number !== '' ? `Table ${s.table_number}` : '--')}</td>
        <td>${escapeHtml(s.seat_number !== '' ? `Seat ${s.seat_number}` : '--')}</td>
        <td><strong>${escapeHtml(s.player_name)}</strong></td>
        <td class="num">${escapeHtml(`${Number(s.time_remaining_minutes || 0)}m`)}</td>
        <td class="num">${escapeHtml(s.current_chips != null ? fmtUsd(s.current_chips) : '--')}</td>
        <td>${escapeHtml(s.status)}</td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="empty">No Active Cash Table Sessions In Snapshot</td></tr>';

  const waitlistRows = p.waitlist.length > 0
    ? p.waitlist.map((w) => `
      <tr>
        <td class="num">#${escapeHtml(String(w.position))}</td>
        <td><strong>${escapeHtml(w.player_name)}</strong></td>
        <td>${escapeHtml(`${w.stakes} ${w.game_type}`.trim() || '--')}</td>
        <td>${escapeHtml(w.status)}</td>
      </tr>`).join('')
    : '<tr><td colspan="4" class="empty">No Active Waitlist Entries In Snapshot</td></tr>';

  const drawerRows = p.drawers.length > 0
    ? p.drawers.map((d) => `
      <tr>
        <td><strong>${escapeHtml(d.drawer_name)}</strong></td>
        <td>${escapeHtml(d.staff_name || '--')}</td>
        <td class="num">${escapeHtml(fmtUsd(d.opening_bank_usd))}</td>
        <td class="num">${escapeHtml(fmtUsd(d.expected_cash_usd))}</td>
        <td>${escapeHtml(d.status)}</td>
      </tr>`).join('')
    : '<tr><td colspan="5" class="empty">No Open Cage Drawers In Snapshot</td></tr>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>ISP Blackout Emergency Floor &amp; Cage Binder - ${venueName}</title>
<style>
  @page { size: letter portrait; margin: 0.5in; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif; color: #000; background: #fff; margin: 0; padding: 16px; font-size: 11px; line-height: 1.35; }
  header { border-bottom: 2px solid #000; padding-bottom: 8px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; }
  h1 { font-size: 16px; margin: 0 0 3px; text-transform: uppercase; }
  h2 { font-size: 12px; margin: 14px 0 5px; text-transform: uppercase; border-bottom: 1px solid #000; padding-bottom: 2px; }
  .meta { font-size: 10px; color: #333; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-bottom: 12px; }
  .kpi { border: 1px solid #000; padding: 6px 8px; background: #f9fafb; }
  .kpi-label { font-size: 9px; text-transform: uppercase; font-weight: 700; color: #333; }
  .kpi-val { font-size: 14px; font-weight: 800; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 10px; }
  th { text-align: left; font-size: 9px; text-transform: uppercase; background: #f3f4f6; padding: 4px 6px; border-bottom: 1.5px solid #000; }
  td { padding: 4px 6px; border-bottom: 1px solid #d1d5db; font-size: 10px; }
  th.num, td.num { text-align: right; }
  td.empty { text-align: center; color: #555; padding: 10px; }
  .signoff { margin-top: 18px; border-top: 1.5px solid #000; padding-top: 10px; display: flex; gap: 16px; font-size: 10px; }
  .signoff div { flex: 1; border-bottom: 1px solid #000; padding-bottom: 18px; }
  footer { margin-top: 12px; font-size: 9px; color: #444; display: flex; justify-content: space-between; }
  @media print { body { padding: 0; } }
</style>
</head>
<body>
  <header>
    <div>
      <h1>ISP Blackout Floor &amp; Cage Disaster Binder</h1>
      <div class="meta">Snapshot Captured: ${capturedAt}</div>
      <div class="meta">SHA-256: ${sha}</div>
    </div>
    <div style="text-align:right">
      <div style="font-size:13px;font-weight:800">${venueName}</div>
      <div class="meta">Venue #${escapeHtml(p.venue_id || '--')}</div>
    </div>
  </header>

  <div class="kpi-grid">
    <div class="kpi"><div class="kpi-label">Tournament Players</div><div class="kpi-val">${escapeHtml(String(p.tournament_entries.length))}</div></div>
    <div class="kpi"><div class="kpi-label">Seated Cash Players</div><div class="kpi-val">${escapeHtml(String(p.cash_sessions.length))}</div></div>
    <div class="kpi"><div class="kpi-label">Waitlist Queue</div><div class="kpi-val">${escapeHtml(String(p.waitlist.length))}</div></div>
    <div class="kpi"><div class="kpi-label">Cage Net Drop</div><div class="kpi-val">${escapeHtml(fmtUsd(p.cage_summary.net_drop_usd))}</div></div>
  </div>

  <section>
    <h2>1. Active Tournament Stacks &amp; Seat Assignments (${escapeHtml(String(p.tournament_entries.length))})</h2>
    <table>
      <thead><tr><th>Event</th><th>Player</th><th>Table</th><th>Seat</th><th class="num">Stack</th><th>Status</th></tr></thead>
      <tbody>${tourneyRows}</tbody>
    </table>
  </section>

  <section>
    <h2>2. Cash Game Seats &amp; Time-Billing Balances (${escapeHtml(String(p.cash_sessions.length))})</h2>
    <table>
      <thead><tr><th>Table</th><th>Seat</th><th>Player</th><th class="num">Time Left</th><th class="num">Chips</th><th>Status</th></tr></thead>
      <tbody>${cashRows}</tbody>
    </table>
  </section>

  <section>
    <h2>3. Live Waitlist Queue (${escapeHtml(String(p.waitlist.length))})</h2>
    <table>
      <thead><tr><th class="num">Pos</th><th>Player</th><th>Game / Stakes</th><th>Status</th></tr></thead>
      <tbody>${waitlistRows}</tbody>
    </table>
  </section>

  <section>
    <h2>4. Cashier Drawers &amp; Cage Custody (${escapeHtml(String(p.drawers.length))})</h2>
    <table>
      <thead><tr><th>Station / Drawer</th><th>Cashier</th><th class="num">Opening Bank</th><th class="num">Expected Cash</th><th>Status</th></tr></thead>
      <tbody>${drawerRows}</tbody>
    </table>
  </section>

  <div class="signoff">
    <div>Floor Supervisor Verification</div>
    <div>Cage Manager Verification</div>
    <div>Time / Manual Handover Notes</div>
  </div>

  <footer>
    <span>Club Commander Offline Blackout Recovery Packet</span>
    <span>Checksum ${sha.slice(0, 16)}</span>
  </footer>
</body>
</html>`;
}

export function openBlackoutBinderPrintWindow(snapshot) {
  if (typeof window === 'undefined') return false;
  const html = buildBlackoutBinderPrintHtml(snapshot);
  const win = window.open('', '_blank', 'width=880,height=980');
  if (!win || !win.document) return false;
  win.document.open();
  win.document.write(html);
  win.document.close();
  try { win.focus(); } catch { /* ignore */ }
  setTimeout(() => {
    try { win.print(); } catch { /* ignore */ }
  }, 200);
  return true;
}

/**
 * Collect live room state from Commander APIs for the rolling 60s snapshot.
 */
export async function captureLiveBlackoutSnapshot({ venueId, venueName = '', fetcher, tournamentId = null }) {
  if (!venueId || typeof fetcher !== 'function') return null;

  const safeJson = async (url) => {
    try {
      const res = await fetcher(url);
      if (!res || !res.ok) return null;
      return await res.json().catch(() => null);
    } catch {
      return null;
    }
  };

  const [tournJson, tablesJson, waitlistJson, cashierJson, drawersJson, focusedFloorJson] = await Promise.all([
    safeJson(`/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&limit=20`),
    safeJson(`/api/commander/tables?venue_id=${encodeURIComponent(venueId)}`),
    safeJson(`/api/commander/waitlist?venue_id=${encodeURIComponent(venueId)}`),
    safeJson(`/api/commander/cashier?venue_id=${encodeURIComponent(venueId)}&limit=20`),
    safeJson(`/api/commander/cashier/drawers?venue_id=${encodeURIComponent(venueId)}`),
    tournamentId
      ? safeJson(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/floor-view?include=tournament,entries&entries_limit=500`)
      : Promise.resolve(null),
  ]);

  const rawTournaments = Array.isArray(tournJson?.data)
    ? tournJson.data
    : (Array.isArray(tournJson?.data?.tournaments) ? tournJson.data.tournaments : []);
  const activeTournaments = rawTournaments.filter((t) =>
    ['registration', 'registering', 'running', 'paused', 'break', 'final_table', 'hand_for_hand'].includes(
      String(t?.status || '').toLowerCase(),
    ),
  );

  let tournamentEntries = [];
  if (Array.isArray(focusedFloorJson?.data?.entries)) {
    const tName = focusedFloorJson?.data?.tournament?.name || '';
    tournamentEntries = focusedFloorJson.data.entries
      .filter((e) => ['active', 'seated', 'bagged', 'registered'].includes(String(e?.status || '').toLowerCase()))
      .map((e) => ({ ...e, tournament_id: tournamentId, tournament_name: tName }));
  } else if (activeTournaments.length > 0) {
    const firstLive = activeTournaments[0];
    const floorJson = await safeJson(
      `/api/commander/tournaments/${encodeURIComponent(firstLive.id)}/floor-view?include=tournament,entries&entries_limit=500`,
    );
    if (Array.isArray(floorJson?.data?.entries)) {
      tournamentEntries = floorJson.data.entries
        .filter((e) => ['active', 'seated', 'bagged', 'registered'].includes(String(e?.status || '').toLowerCase()))
        .map((e) => ({ ...e, tournament_id: firstLive.id, tournament_name: firstLive.name || '' }));
    }
  }

  const rawTables = Array.isArray(tablesJson?.data)
    ? tablesJson.data
    : (Array.isArray(tablesJson?.data?.tables) ? tablesJson.data.tables : []);
  const cashSessions = [];
  for (const tbl of rawTables) {
    const seats = Array.isArray(tbl?.seats) ? tbl.seats : (Array.isArray(tbl?.commander_table_sessions) ? tbl.commander_table_sessions : []);
    for (const st of seats) {
      if (st && (st.player_name || st.member_id) && st.status !== 'empty' && st.status !== 'ended') {
        cashSessions.push({
          ...st,
          table_number: st.table_number ?? tbl.table_number,
        });
      }
    }
  }

  const rawWaitlist = Array.isArray(waitlistJson?.data)
    ? waitlistJson.data
    : (Array.isArray(waitlistJson?.data?.waitlist) ? waitlistJson.data.waitlist : []);
  const activeWaitlist = rawWaitlist.filter((w) => ['waiting', 'called'].includes(String(w?.status || '').toLowerCase()));

  const rawDrawers = Array.isArray(drawersJson?.data?.drawers)
    ? drawersJson.data.drawers
    : (Array.isArray(drawersJson?.drawers) ? drawersJson.drawers : []);
  const summaryObj = cashierJson?.data?.summary || cashierJson?.summary || {};

  return saveBlackoutSnapshot(venueId, {
    venue_id: venueId,
    venue_name: venueName || 'Poker Room',
    captured_at: new Date().toISOString(),
    tournaments: activeTournaments,
    tournament_entries: tournamentEntries,
    cash_tables: rawTables,
    cash_sessions: cashSessions,
    waitlist: activeWaitlist,
    drawers: rawDrawers,
    cage_summary: {
      gross_in_usd: Number(summaryObj.total_in ?? summaryObj.grossMoneyIn ?? 0),
      cash_outs_usd: Number(summaryObj.total_out ?? summaryObj.totalCashOuts ?? 0),
      net_drop_usd: Number(summaryObj.net ?? summaryObj.netDrop ?? 0),
    },
  });
}
