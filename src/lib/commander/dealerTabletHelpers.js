/**
 * Pure non-JSX helpers, presets, formatting, seat/penalty matching, and compact
 * bag-photo proof utilities extracted from `pages/commander/dealer/[tableNumber].js` (P2-04).
 */
import { asArray } from './apiShape';

/** Lightweight local table breaking order (avoids pulling 33 kB tournamentAnalytics into dealer First-Load JS). */
function computeTableBreakingOrderLite(tables) {
  return asArray(tables)
    .filter((t) => {
      if (!t || typeof t !== 'object') return false;
      const status = String(t.status || 'active').toLowerCase();
      if (status === 'broken' || status === 'closed' || status === 'inactive') return false;
      if (t.is_feature_table || t.is_final_table || t.is_tv_table) return false;
      return true;
    })
    .map((t) => ({
      table_number: Number(t.table_number ?? t.number ?? 0),
      player_count: Number(t.player_count ?? t.seated_count ?? t.players?.length ?? 0),
      break_priority: Number(t.break_priority ?? 0),
    }))
    .filter((t) => Number.isFinite(t.table_number) && t.table_number > 0)
    .sort((a, b) => (b.break_priority - a.break_priority) || (a.player_count - b.player_count) || (b.table_number - a.table_number));
}

export const TIER_COLORS = Object.freeze({
  standard: '#BDD0E2',
  gold: '#1054AE',
  platinum: '#A9BDD1',
  vip: '#1054AE',
});

export const SEAT_TIMER_PRESETS = Object.freeze([
  { kind: 'tmw', label: 'Away / TMW (15m)', shortLabel: 'TMW', durationSec: 900 },
  { kind: 'meal_45', label: 'Meal Lock (45m)', shortLabel: 'Meal 45m', durationSec: 2700 },
  { kind: 'meal_60', label: 'Meal Lock (60m)', shortLabel: 'Meal 60m', durationSec: 3600 },
]);

export const TABLE_HOUSE_RULE_CHIPS = Object.freeze([
  { key: 'straddle', label: 'Straddle' },
  { key: 'bomb_pots', label: 'Bomb Pots' },
  { key: 'run_it_twice', label: 'Run It Twice' },
  { key: 'kill_pot', label: 'Kill Pot' },
  { key: 'no_chop', label: 'No Chop' },
]);

export function isMysteryBounty(tournament) {
  return String(tournament?.tournament_type || '').toLowerCase() === 'mystery_bounty';
}

export function formatCountdown(seconds) {
  if (seconds === null || seconds === undefined) return '--:--';
  if (seconds <= 0) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export function apiMessage(json, fallback) {
  const e = json && json.error;
  if (!e) return (json && json.message) || fallback;
  if (typeof e === 'string') return e;
  return e.message || fallback;
}

export function isTournamentSeatPending(player) {
  if (!player) return false;
  return Boolean(player.pending_verification === true || player.verified === false);
}

export function extractGlobalTimeBankBonus(settings) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const raw = s.global_time_bank_grants ?? s.shot_clock?.global_time_bank_grants;
  if (raw == null) return 0;
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  if (Array.isArray(raw)) {
    return raw.reduce((sum, item) => {
      if (typeof item === 'number') return sum + (Number.isFinite(item) ? Math.max(0, Math.round(item)) : 0);
      const amt = Number(item?.amount ?? item?.chips ?? item?.count ?? 1);
      return sum + (Number.isFinite(amt) ? Math.max(0, Math.round(amt)) : 0);
    }, 0);
  }
  if (typeof raw === 'object') {
    if (Array.isArray(raw.grants)) {
      return extractGlobalTimeBankBonus({ global_time_bank_grants: raw.grants });
    }
    const total = Number(raw.total ?? raw.amount ?? raw.chips ?? raw.count ?? 0);
    return Number.isFinite(total) ? Math.max(0, Math.round(total)) : 0;
  }
  return 0;
}

export function normalizeDealerWave5Penalties(raw) {
  if (Array.isArray(raw)) return raw.filter((item) => item && typeof item === 'object');
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.active_penalties)) return raw.active_penalties.filter((item) => item && typeof item === 'object');
    if (Array.isArray(raw.penalties)) return raw.penalties.filter((item) => item && typeof item === 'object');
    return Object.values(raw).filter((item) => item && typeof item === 'object');
  }
  return [];
}

export function isDealerPenaltyActiveRecord(pen) {
  if (!pen || typeof pen !== 'object') return false;
  if (pen.active === false || pen.is_active === false) return false;
  const st = String(pen.status || '').trim().toLowerCase();
  if (['cleared', 'expired', 'resolved', 'completed', 'cancelled', 'canceled'].includes(st)) return false;
  return true;
}

export function matchDealerPenaltyToSeat(seatNum, player, penalties, tableNum) {
  const targetSeat = Number(seatNum);
  const playerIds = [player?.player_id, player?.entry_id, player?.id]
    .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
    .map((v) => String(v).trim());
  const playerName = String(player?.player_name || player?.name || '').trim().toLowerCase();

  for (const pen of Array.isArray(penalties) ? penalties : []) {
    if (!isDealerPenaltyActiveRecord(pen)) continue;
    const penTable = Number(pen.table_number);
    if (Number.isInteger(penTable) && penTable > 0 && Number.isInteger(tableNum) && tableNum > 0 && penTable !== tableNum) {
      continue;
    }
    const penSeat = Number(pen.seat_number);
    if (Number.isInteger(penSeat) && penSeat > 0 && Number.isInteger(targetSeat) && targetSeat > 0 && penSeat === targetSeat) {
      return pen;
    }
    const penIds = [pen.player_id, pen.entry_id]
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
      .map((v) => String(v).trim());
    if (penIds.length > 0 && playerIds.some((idVal) => penIds.includes(idVal))) {
      return pen;
    }
    const penName = String(pen.player_name || pen.name || '').trim().toLowerCase();
    if (penName && playerName && penName === playerName) {
      return pen;
    }
  }
  return null;
}

export function resolveDealerTagTeamRoster(wave5Telemetry, settings, tableNum) {
  const tNum = Number(tableNum) || 0;
  const teamKey = `table-${tNum || 1}`;
  const sources = [
    wave5Telemetry?.tag_team_rosters,
    settings?.wave5_tag_team?.rosters,
    settings?.wave5_tag_team,
    settings?.tag_team?.rosters,
    settings?.tag_team,
    settings?.wave5?.tag_team,
  ];
  for (const src of sources) {
    if (!src) continue;
    if (Array.isArray(src)) {
      const match = src.find(
        (r) => r && typeof r === 'object' && (
          String(r.team_id || '') === teamKey
          || (tNum > 0 && Number(r.table_number) === tNum)
        )
      ) || src.find((r) => r && typeof r === 'object' && Array.isArray(r.members) && r.members.length >= 2);
      if (match) return match;
    } else if (typeof src === 'object') {
      if (src[teamKey] && typeof src[teamKey] === 'object') return src[teamKey];
      if (tNum > 0 && src[String(tNum)] && typeof src[String(tNum)] === 'object') return src[String(tNum)];
      if (Array.isArray(src.teams)) {
        const match = src.teams.find(
          (r) => r && typeof r === 'object' && (
            String(r.team_id || '') === teamKey
            || (tNum > 0 && Number(r.table_number) === tNum)
          )
        ) || src.teams[0];
        if (match) return match;
      }
      if (Array.isArray(src.members) || src.active_member_id || Array.isArray(src.swap_history)) {
        return src;
      }
    }
  }
  return null;
}

export async function readCompactDealerBagPhotoProof(file, tableNum) {
  const cleanName = String(file?.name || 'bag.jpg').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 36);
  const sizeBytes = Number(file?.size) || 0;
  const modMs = Number(file?.lastModified) || 0;
  const fallbackFingerprint = async () => {
    try {
      if (typeof file?.arrayBuffer === 'function' && typeof crypto !== 'undefined' && crypto.subtle?.digest) {
        const buf = await file.arrayBuffer();
        const hashBuf = await crypto.subtle.digest('SHA-256', buf);
        const hex = Array.from(new Uint8Array(hashBuf)).slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
        return `BAGPROOF-T${tableNum || '0'}-${hex}-${sizeBytes}B-${cleanName}`;
      }
    } catch { /* fall through to metadata fingerprint */ }
    return `BAGPROOF-T${tableNum || '0'}-${sizeBytes}B-${modMs}-${cleanName}`;
  };

  if (typeof FileReader === 'undefined') {
    return fallbackFingerprint();
  }

  const rawDataUrl = await new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    } catch {
      resolve('');
    }
  });

  if (rawDataUrl && rawDataUrl.startsWith('data:image/') && typeof document !== 'undefined' && typeof Image !== 'undefined') {
    const thumb = await new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => {
          try {
            const maxDim = 320;
            const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round((img.width || maxDim) * scale));
            canvas.height = Math.max(1, Math.round((img.height || maxDim) * scale));
            const ctx = canvas.getContext('2d');
            if (!ctx) { resolve(''); return; }
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const compact = canvas.toDataURL('image/jpeg', 0.65);
            resolve(compact && compact.length <= 48000 ? compact : '');
          } catch {
            resolve('');
          }
        };
        img.onerror = () => resolve('');
        img.src = rawDataUrl;
      } catch {
        resolve('');
      }
    });
    if (thumb) return thumb;
  }

  if (rawDataUrl && rawDataUrl.length <= 48000) {
    return rawDataUrl;
  }
  return fallbackFingerprint();
}

export function computeIsNextToBreakTable(tournamentMode, tabletOps, parsedCurrentTableNum) {
  if (!tournamentMode || !Number.isFinite(parsedCurrentTableNum)) return false;
  if (Number(tournamentMode.next_to_break_table) === parsedCurrentTableNum) return true;
  if (Number(tabletOps?.next_to_break_table) === parsedCurrentTableNum) return true;
  const bOrder = asArray(tournamentMode.breaking_order);
  if (bOrder.length > 0) {
    const first = bOrder[0];
    const firstNum = typeof first === 'object' ? Number(first?.table_number ?? first?.number) : Number(first);
    if (firstNum === parsedCurrentTableNum) return true;
  }
  const tList = asArray(tournamentMode.tables);
  if (tList.length > 1) {
    const order = computeTableBreakingOrderLite(tList);
    if (order[0]?.table_number === parsedCurrentTableNum) return true;
  }
  return false;
}

export function resolveDealerSeatBountyValue(tournamentMode, player) {
  if (!tournamentMode || !player || isMysteryBounty(tournamentMode)) return 0;
  const explicit = Number(player.bounty_value || 0);
  if (explicit > 0) return explicit;
  const isPkoOrBounty = Number(tournamentMode.bounty_amount || 0) > 0
    || ['bounty', 'pko', 'progressive_knockout'].includes(String(tournamentMode.tournament_type || '').toLowerCase());
  return isPkoOrBounty ? Number(tournamentMode.bounty_amount || 0) : 0;
}

export function findActiveRunnerForSeatedPlayer(runnerRequests, player) {
  if (!player || !Array.isArray(runnerRequests)) return null;
  const eid = String(player.entry_id || player.id || '');
  return runnerRequests.find((r) => {
    const st = String(r?.status || '').toLowerCase();
    if (st === 'completed' || st === 'cancelled' || st === 'resolved') return false;
    if (eid && r?.entry_id && String(r.entry_id) === eid) return true;
    return Number(r?.seat_number) > 0 && Number(r.seat_number) === Number(player.seat_number);
  }) || null;
}

export function computeExpiredDealerSeatTimers(seatTimers, timerNowMs) {
  return Object.entries(seatTimers || {})
    .map(([seatKey, info]) => {
      const remSec = timerNowMs && info?.expiresAt
        ? Math.max(0, Math.ceil((info.expiresAt - timerNowMs) / 1000))
        : (info?.durationSec ?? 0);
      return { seatNum: parseInt(seatKey, 10), info, remSec };
    })
    .filter((item) => Number.isFinite(item.seatNum) && timerNowMs !== null && item.remSec <= 0);
}
