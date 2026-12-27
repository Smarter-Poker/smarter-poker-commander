/**
 * Synchronized Dealer-Push Bomb-Pot & Provably Fair Splash-Pot Cadence Engine
 * Phase 3 Wave 2 - Item #12
 *
 * Evaluates room-wide or per-table bomb-pot triggers on dealer string advances
 * (`every_push`, `every_nth_push`, `top_of_hour`) and selects provably fair
 * splash-pot seats via deterministic HMAC-SHA256 commitments.
 */
import crypto from 'node:crypto';

export const VALID_BOMB_POT_MODES = Object.freeze([
  'disabled',
  'every_push',
  'every_nth_push',
  'top_of_hour',
]);

export function normalizeBombPotConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawMode = String(src.cadence_mode || src.mode || '').trim().toLowerCase();
  const cadenceMode = VALID_BOMB_POT_MODES.includes(rawMode)
    ? rawMode
    : src.enabled === true
      ? 'every_push'
      : 'disabled';
  const enabled = src.enabled !== undefined ? Boolean(src.enabled) && cadenceMode !== 'disabled' : cadenceMode !== 'disabled';
  const nthPush = Math.max(1, Math.min(24, Math.round(Number(src.nth_push) || 2)));
  const boardCount = Number(src.board_count) === 1 ? 1 : 2;
  const anteDollars = Math.max(1, Math.min(1000, Math.round((Number(src.ante_dollars) || 5) * 100) / 100));
  const anteCents = Math.round(anteDollars * 100);
  const variantRaw = String(src.game_variant || 'double_board_plo').trim().toLowerCase();
  const gameVariant = ['nlh', 'plo', 'double_board_plo', 'table_game'].includes(variantRaw)
    ? variantRaw
    : 'double_board_plo';
  const pushCounter = Math.max(0, Math.trunc(Number(src.push_counter) || 0));
  const excludedTables = Array.isArray(src.excluded_tables)
    ? src.excluded_tables.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  const eligibleGames = Array.isArray(src.eligible_games)
    ? src.eligible_games.map((g) => String(g || '').trim().toLowerCase()).filter(Boolean)
    : [];
  const lastTopOfHourKey = typeof src.last_top_of_hour_key === 'string' ? src.last_top_of_hour_key : null;

  return {
    enabled,
    cadence_mode: enabled ? cadenceMode : 'disabled',
    nth_push: nthPush,
    board_count: boardCount,
    is_double_board: boardCount === 2,
    ante_dollars: anteDollars,
    ante_cents: anteCents,
    game_variant: gameVariant,
    push_counter: pushCounter,
    excluded_tables: excludedTables,
    eligible_games: eligibleGames,
    last_top_of_hour_key: lastTopOfHourKey,
  };
}

function formatHourBucketKey(nowMs) {
  const d = new Date(Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now());
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const h = String(d.getUTCHours()).padStart(2, '0');
  return `${y}-${m}-${day}T${h}`;
}

/**
 * Evaluate whether a dealer string push triggers a synchronized bomb pot.
 */
export function evaluateBombPotOnDealerPush({
  bombPotConfig = {},
  pushIndex = 1,
  tableNumber = null,
  gameType = null,
  nowMs = Date.now(),
} = {}) {
  const cfg = normalizeBombPotConfig(bombPotConfig);
  const currentPush = Math.max(1, Math.trunc(Number(pushIndex) || (cfg.push_counter + 1)));
  const hourBucketKey = formatHourBucketKey(nowMs);

  if (!cfg.enabled || cfg.cadence_mode === 'disabled') {
    return {
      triggered: false,
      reason: 'DISABLED',
      cadence_mode: 'disabled',
      push_index: currentPush,
      next_trigger_push_index: null,
      board_count: cfg.board_count,
      is_double_board: cfg.is_double_board,
      ante_dollars: cfg.ante_dollars,
      ante_cents: cfg.ante_cents,
      game_variant: cfg.game_variant,
      hour_bucket_key: hourBucketKey,
      announcement: null,
    };
  }

  if (tableNumber !== null && tableNumber !== undefined && cfg.excluded_tables.includes(Number(tableNumber))) {
    return {
      triggered: false,
      reason: 'TABLE_EXCLUDED',
      cadence_mode: cfg.cadence_mode,
      push_index: currentPush,
      next_trigger_push_index: null,
      board_count: cfg.board_count,
      is_double_board: cfg.is_double_board,
      ante_dollars: cfg.ante_dollars,
      ante_cents: cfg.ante_cents,
      game_variant: cfg.game_variant,
      hour_bucket_key: hourBucketKey,
      announcement: null,
    };
  }

  if (gameType && cfg.eligible_games.length > 0) {
    const normGame = String(gameType).trim().toLowerCase();
    if (!cfg.eligible_games.includes(normGame)) {
      return {
        triggered: false,
        reason: 'GAME_INELIGIBLE',
        cadence_mode: cfg.cadence_mode,
        push_index: currentPush,
        next_trigger_push_index: null,
        board_count: cfg.board_count,
        is_double_board: cfg.is_double_board,
        ante_dollars: cfg.ante_dollars,
        ante_cents: cfg.ante_cents,
        game_variant: cfg.game_variant,
        hour_bucket_key: hourBucketKey,
        announcement: null,
      };
    }
  }

  let triggered = false;
  let nextTriggerPushIndex = null;

  if (cfg.cadence_mode === 'every_push') {
    triggered = true;
    nextTriggerPushIndex = currentPush + 1;
  } else if (cfg.cadence_mode === 'every_nth_push') {
    triggered = currentPush % cfg.nth_push === 0;
    const remainder = currentPush % cfg.nth_push;
    nextTriggerPushIndex = triggered ? currentPush + cfg.nth_push : currentPush + (cfg.nth_push - remainder);
  } else if (cfg.cadence_mode === 'top_of_hour') {
    const minutesIntoHour = new Date(Number(nowMs) || Date.now()).getUTCMinutes();
    const freshHour = cfg.last_top_of_hour_key !== hourBucketKey;
    triggered = freshHour && (minutesIntoHour <= 15 || cfg.last_top_of_hour_key === null);
  }

  const boardLabel = cfg.is_double_board ? 'Double-Board' : 'Single-Board';
  const variantLabel = cfg.game_variant === 'nlh' ? 'NLH' : 'PLO';
  const announcement = triggered
    ? `Dealer Change Bomb Pot: $${cfg.ante_dollars} Ante ${boardLabel} ${variantLabel}`
    : null;

  return {
    triggered,
    reason: triggered ? 'CADENCE_MATCH' : 'CADENCE_WAIT',
    cadence_mode: cfg.cadence_mode,
    push_index: currentPush,
    next_trigger_push_index: nextTriggerPushIndex,
    board_count: cfg.board_count,
    is_double_board: cfg.is_double_board,
    ante_dollars: cfg.ante_dollars,
    ante_cents: cfg.ante_cents,
    game_variant: cfg.game_variant,
    hour_bucket_key: hourBucketKey,
    announcement,
  };
}

/**
 * Deterministic HMAC-SHA256 provably fair splash-pot table & seat selector.
 */
export function selectProvablyFairSplashPotSeat({
  activeTables = [],
  seedSecret = '',
  roundKey = '',
} = {}) {
  const secret = String(seedSecret || '').trim();
  const round = String(roundKey || '').trim();
  if (!secret || !round) {
    throw new Error('Provably Fair Splash-Pot Selection Requires seedSecret And roundKey');
  }

  const candidates = [];
  for (const tbl of Array.isArray(activeTables) ? activeTables : []) {
    if (!tbl || typeof tbl !== 'object') continue;
    const tableNum = Number(tbl.table_number);
    if (!Number.isInteger(tableNum) || tableNum <= 0) continue;

    if (Array.isArray(tbl.occupied_seats)) {
      for (const s of tbl.occupied_seats) {
        const seatNum = typeof s === 'object' ? Number(s?.seat_number) : Number(s);
        if (Number.isInteger(seatNum) && seatNum > 0) {
          candidates.push({
            table_id: tbl.id || tbl.table_id || null,
            table_number: tableNum,
            seat_number: seatNum,
            player_name: typeof s === 'object' ? (s?.player_name || null) : null,
            game_type: tbl.game_type || null,
            stakes: tbl.stakes || null,
          });
        }
      }
    } else if (Array.isArray(tbl.seats)) {
      for (const seat of tbl.seats) {
        const st = String(seat?.status || seat?.session_status || 'occupied').toLowerCase();
        if (['empty', 'open', 'closed'].includes(st)) continue;
        const seatNum = Number(seat?.seat_number);
        if (Number.isInteger(seatNum) && seatNum > 0) {
          candidates.push({
            table_id: tbl.id || tbl.table_id || null,
            table_number: tableNum,
            seat_number: seatNum,
            player_name: seat?.player_name || null,
            game_type: tbl.game_type || null,
            stakes: tbl.stakes || null,
          });
        }
      }
    }
  }

  candidates.sort((a, b) => (a.table_number - b.table_number) || (a.seat_number - b.seat_number));

  const seedCommitmentSha256 = crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
  const hmacDigest = crypto
    .createHmac('sha256', secret)
    .update(`commander-splash-pot:v1:${round}`, 'utf8')
    .digest('hex');

  if (candidates.length === 0) {
    return {
      selected: null,
      candidate_count: 0,
      winner_index: -1,
      round_key: round,
      hmac_digest: hmacDigest,
      seed_commitment_sha256: seedCommitmentSha256,
    };
  }

  // Rejection-sampled 48-bit slice over 64-bit chunks so modulo bias is zero
  const poolSize = BigInt(candidates.length);
  const maxUnbiased = (1n << 64n) - ((1n << 64n) % poolSize);
  let sample = BigInt(`0x${hmacDigest.slice(0, 16)}`);
  if (sample >= maxUnbiased) {
    sample = BigInt(`0x${hmacDigest.slice(16, 32)}`);
  }
  const winnerIndex = Number(sample % poolSize);

  return {
    selected: candidates[winnerIndex],
    candidate_count: candidates.length,
    winner_index: winnerIndex,
    round_key: round,
    hmac_digest: hmacDigest,
    seed_commitment_sha256: seedCommitmentSha256,
  };
}
