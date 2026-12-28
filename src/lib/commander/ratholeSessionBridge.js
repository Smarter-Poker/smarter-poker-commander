// @ts-check
/**
 * End-to-End Rathole Session Bridge (Phase 4 - P4-08)
 *
 * Bridges cash-game session departures (`time-billing/sessions/[id]/stop`,
 * `dealer/player-unseat`) and cash-game seat re-entries (`waitlist/seat`,
 * `dealer/player-scan-in`) to `commander_rathole_locks` + `ratholeGuard.js`.
 *
 * Schema columns verified against `scripts/ci/commander-schema-manifest.json`:
 *   commander_rathole_locks:
 *     id, venue_id, member_id, player_id, player_name, game_type, stakes,
 *     departing_stack_cents, table_number, departed_at, expires_at,
 *     override_by_staff_id, override_reason, consumed_at, created_at
 *
 * Rule 0: Zero em-dashes or en-dashes anywhere.
 */
import {
  DEFAULT_RATHOLE_LOCK_MINUTES,
  RATHOLE_OVERRIDE_ROLES,
  clampRatholeLockMinutes,
  computeRatholeLockWindow,
  evaluateRatholeBuyinAttempt,
} from './ratholeGuard';

/**
 * @typedef {object} RecordDepartureRatholeInput
 * @property {number | string | null} [venueId]
 * @property {string | null} [playerId]
 * @property {string | null} [memberId]
 * @property {string} [playerName]
 * @property {string} [gameType]
 * @property {string} [stakes]
 * @property {number | string} [departedChipsCents]
 * @property {number | string | null} [tableNumber]
 * @property {number | string | null} [lockMinutes]
 * @property {number} [nowMs]
 */

/**
 * @typedef {object} EnforceReentryRatholeInput
 * @property {number | string | null} [venueId]
 * @property {string | null} [playerId]
 * @property {string | null} [memberId]
 * @property {string} [gameType]
 * @property {string} [stakes]
 * @property {number | string | null} [requestedBuyinCents]
 * @property {string | null} [overrideByStaffId]
 * @property {string | null} [overrideReason]
 * @property {string | null} [overrideStaffRole]
 * @property {number | null} [tableMaxBuyinCents]
 * @property {boolean} [capAtTableMax]
 * @property {number} [nowMs]
 */

/**
 * @typedef {{
 *   ok: true,
 *   allowed: true,
 *   skipped?: boolean,
 *   overridden?: boolean,
 *   reason?: string,
 *   code?: string,
 *   message?: string,
 *   required_min_buyin_cents?: number,
 *   lock_id?: string | null,
 *   expires_at?: string | null,
 *   evaluation?: Record<string, any>,
 * } | {
 *   ok: false,
 *   allowed: false,
 *   overridden: false,
 *   code: string,
 *   message: string,
 *   required_min_buyin_cents: number,
 *   departing_stack_cents?: number,
 *   shortfall_cents: number,
 *   lock_id: string | null,
 *   expires_at: string | null,
 *   evaluation: Record<string, any>,
 * }} EnforceReentryRatholeResult
 */

/**
 * Normalize a requested buy-in from either integer cents (`requested_buyin_cents`)
 * or dollar buy-in (`buyin_amount`). Returns `null` when neither is supplied.
 *
 * @param {Record<string, any> | null} [input]
 * @returns {number | null}
 */
export function extractRequestedBuyinCents(input = {}) {
  if (!input || typeof input !== 'object') return null;
  if (
    input.requested_buyin_cents !== undefined
    && input.requested_buyin_cents !== null
    && input.requested_buyin_cents !== ''
  ) {
    const cents = Math.round(Number(input.requested_buyin_cents));
    return Number.isFinite(cents) && cents > 0 ? cents : null;
  }
  if (
    input.buyin_amount !== undefined
    && input.buyin_amount !== null
    && input.buyin_amount !== ''
  ) {
    const dollars = Number(input.buyin_amount);
    if (!Number.isFinite(dollars) || dollars <= 0) return null;
    return Math.round(dollars * 100);
  }
  return null;
}

/**
 * @param {any} sb
 * @param {number} venueId
 * @param {number | string | null | undefined} explicitLockMinutes
 * @returns {Promise<number>}
 */
async function resolveVenueRatholeLockMinutes(sb, venueId, explicitLockMinutes) {
  if (explicitLockMinutes !== undefined && explicitLockMinutes !== null && explicitLockMinutes !== '') {
    const raw = Number(explicitLockMinutes);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return clampRatholeLockMinutes(raw);
  }
  try {
    const { data, error } = await sb
      .from('commander_venue_settings')
      .select('rathole_lock_minutes')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error) {
      console.warn('[ratholeSessionBridge] venue settings lookup warning:', error.message || error);
      return DEFAULT_RATHOLE_LOCK_MINUTES;
    }
    if (data && data.rathole_lock_minutes !== undefined && data.rathole_lock_minutes !== null) {
      const configured = Number(data.rathole_lock_minutes);
      if (Number.isFinite(configured) && configured <= 0) return 0;
      return clampRatholeLockMinutes(configured);
    }
    return DEFAULT_RATHOLE_LOCK_MINUTES;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[ratholeSessionBridge] venue settings lookup exception:', msg);
      return DEFAULT_RATHOLE_LOCK_MINUTES;
    }
}

/**
 * @param {any} sb
 * @param {number} venueId
 * @param {number | string | null | undefined} tableNumber
 * @param {string} gameType
 * @param {string} stakes
 * @returns {Promise<{ gameType: string, stakes: string, isTournament?: boolean }>}
 */
async function resolveTableGameAndStakes(sb, venueId, tableNumber, gameType, stakes) {
  let resolvedGame = String(gameType || '').trim();
  let resolvedStakes = String(stakes || '').trim();
  if (resolvedGame && resolvedStakes) {
    return { gameType: resolvedGame, stakes: resolvedStakes };
  }
  const tNum = Number(tableNumber);
  if (!sb || !venueId || !Number.isInteger(tNum) || tNum <= 0) {
    return { gameType: resolvedGame, stakes: resolvedStakes };
  }

  try {
    const { data: tableRow, error: tableErr } = await sb
      .from('commander_tables')
      .select('id, game_type, stakes, current_game_id, mode, table_purpose, tournament_id')
      .eq('venue_id', venueId)
      .eq('table_number', tNum)
      .maybeSingle();
    if (tableErr) {
      console.warn('[ratholeSessionBridge] table lookup warning:', tableErr.message || tableErr);
      return { gameType: resolvedGame, stakes: resolvedStakes };
    }
    if (
      tableRow
      && (
        String(tableRow.mode || '').toLowerCase() === 'tournament'
        || String(tableRow.table_purpose || '').toLowerCase() === 'tournament'
        || Boolean(tableRow.tournament_id)
      )
    ) {
      return { gameType: '', stakes: '', isTournament: true };
    }
    if (!resolvedGame && tableRow?.game_type) resolvedGame = String(tableRow.game_type).trim();
    if (!resolvedStakes && tableRow?.stakes) resolvedStakes = String(tableRow.stakes).trim();

    if ((!resolvedGame || !resolvedStakes) && tableRow?.id) {
      const { data: gameRows, error: gameErr } = await sb
        .from('commander_games')
        .select('game_type, stakes')
        .eq('venue_id', venueId)
        .eq('table_id', tableRow.id)
        .in('status', ['running', 'waiting'])
        .limit(1);
      if (gameErr) {
        console.warn('[ratholeSessionBridge] game lookup warning:', gameErr.message || gameErr);
      } else if (Array.isArray(gameRows) && gameRows[0]) {
        if (!resolvedGame && gameRows[0].game_type) resolvedGame = String(gameRows[0].game_type).trim();
        if (!resolvedStakes && gameRows[0].stakes) resolvedStakes = String(gameRows[0].stakes).trim();
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[ratholeSessionBridge] table/game lookup exception:', msg);
  }

  return { gameType: resolvedGame, stakes: resolvedStakes };
}

/**
 * Record an active 2-hour rathole departure lock when a cash player leaves a
 * table with chips (`departedChipsCents > 0`).
 *
 * @param {any} sb
 * @param {RecordDepartureRatholeInput} [options]
 */
export async function recordDepartureRatholeLock(
  sb,
  {
    venueId,
    playerId = null,
    memberId = null,
    playerName = '',
    gameType = '',
    stakes = '',
    departedChipsCents = 0,
    tableNumber = null,
    lockMinutes = undefined,
    nowMs = Date.now(),
  } = {},
) {
  const vId = Number(venueId);
  const stackCents = Math.round(Number(departedChipsCents) || 0);
  const cleanMemberId = memberId ? String(memberId).trim() : null;
  const cleanPlayerId = playerId ? String(playerId).trim() : null;
  const cleanName = String(playerName || '').trim() || 'Player';

  if (!sb || !Number.isInteger(vId) || vId <= 0) {
    return { ok: true, skipped: true, reason: 'INVALID_VENUE' };
  }
  if (stackCents <= 0) {
    return { ok: true, skipped: true, reason: 'NON_POSITIVE_DEPARTING_STACK' };
  }
  if (!cleanMemberId && !cleanPlayerId) {
    return { ok: true, skipped: true, reason: 'MISSING_IDENTITY' };
  }

  const resolvedMinutes = await resolveVenueRatholeLockMinutes(sb, vId, lockMinutes);
  if (resolvedMinutes <= 0) {
    return { ok: true, skipped: true, reason: 'RATHOLE_LOCK_DISABLED' };
  }

  const gameContext = await resolveTableGameAndStakes(sb, vId, tableNumber, gameType, stakes);
  if (gameContext.isTournament) {
    return { ok: true, skipped: true, reason: 'TOURNAMENT_TABLE' };
  }
  if (!gameContext.gameType || !gameContext.stakes) {
    return { ok: true, skipped: true, reason: 'MISSING_GAME_STAKES' };
  }

  const windowInfo = computeRatholeLockWindow({
    lockMinutes: resolvedMinutes,
    nowMs,
  });

  const parsedTableNum = Number(tableNumber);
  const insertRow = {
    venue_id: vId,
    member_id: cleanMemberId,
    player_id: cleanPlayerId,
    player_name: cleanName.slice(0, 120),
    game_type: gameContext.gameType.slice(0, 40),
    stakes: gameContext.stakes.slice(0, 40),
    departing_stack_cents: stackCents,
    table_number: Number.isInteger(parsedTableNum) && parsedTableNum > 0 ? parsedTableNum : null,
    departed_at: windowInfo.departed_at,
    expires_at: windowInfo.expires_at,
  };

  try {
    const { data: created, error: insertErr } = await sb
      .from('commander_rathole_locks')
      .insert(insertRow)
      .select('id, venue_id, member_id, player_id, player_name, game_type, stakes, departing_stack_cents, table_number, departed_at, expires_at, created_at')
      .maybeSingle();

    if (insertErr) {
      console.warn('[ratholeSessionBridge] insert warning:', insertErr.message || insertErr);
      return { ok: false, skipped: false, error: insertErr.message || 'Failed To Record Rathole Lock' };
    }

    return {
      ok: true,
      skipped: false,
      lock: created || insertRow,
      lock_minutes: windowInfo.lock_minutes,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[ratholeSessionBridge] insert exception:', msg || 'Failed To Record Rathole Lock');
    return { ok: false, skipped: false, error: msg || 'Failed To Record Rathole Lock' };
  }
}

/**
 * Evaluate and enforce active non-expired, non-consumed rathole locks on cash re-entry.
 * Consumes or marks override fields on the governing lock row when compliant or overridden.
 *
 * @param {any} sb
 * @param {EnforceReentryRatholeInput} [options]
 * @returns {Promise<EnforceReentryRatholeResult>}
 */
export async function enforceReentryRatholeLock(
  sb,
  {
    venueId,
    playerId = null,
    memberId = null,
    gameType = '',
    stakes = '',
    requestedBuyinCents = null,
    overrideByStaffId = null,
    overrideReason = null,
    overrideStaffRole = null,
    tableMaxBuyinCents = null,
    capAtTableMax = false,
    nowMs = Date.now(),
  } = {},
) {
  const vId = Number(venueId);
  const cleanMemberId = memberId ? String(memberId).trim() : null;
  const cleanPlayerId = playerId ? String(playerId).trim() : null;
  const buyinCents = Number(requestedBuyinCents);

  if (!sb || !Number.isInteger(vId) || vId <= 0) {
    return { ok: true, allowed: true, skipped: true, reason: 'INVALID_VENUE' };
  }
  if (!cleanMemberId && !cleanPlayerId) {
    return { ok: true, allowed: true, skipped: true, reason: 'MISSING_IDENTITY' };
  }
  if (!Number.isFinite(buyinCents) || buyinCents <= 0) {
    return { ok: true, allowed: true, skipped: true, reason: 'NO_BUYIN_SUPPLIED' };
  }

  const evalNowMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const nowIso = new Date(evalNowMs).toISOString();

  /** @type {Record<string, any>[]} */
  let activeLocks = [];
  try {
    /** @type {Promise<any>[]} */
    const queries = [];
    if (cleanMemberId) {
      queries.push(
        sb
          .from('commander_rathole_locks')
          .select('id, venue_id, member_id, player_id, player_name, game_type, stakes, departing_stack_cents, table_number, departed_at, expires_at, override_by_staff_id, override_reason, consumed_at')
          .eq('venue_id', vId)
          .eq('member_id', cleanMemberId)
          .gt('expires_at', nowIso)
          .limit(50),
      );
    }
    if (cleanPlayerId && cleanPlayerId !== cleanMemberId) {
      queries.push(
        sb
          .from('commander_rathole_locks')
          .select('id, venue_id, member_id, player_id, player_name, game_type, stakes, departing_stack_cents, table_number, departed_at, expires_at, override_by_staff_id, override_reason, consumed_at')
          .eq('venue_id', vId)
          .eq('player_id', cleanPlayerId)
          .gt('expires_at', nowIso)
          .limit(50),
      );
    }

    const results = await Promise.all(queries);
    const dedup = new Map();
    for (const res of results) {
      if (res?.error) {
        console.warn('[ratholeSessionBridge] active locks query warning:', res.error.message || res.error);
        continue;
      }
      for (const row of Array.isArray(res?.data) ? res.data : []) {
        if (row && !row.consumed_at && !row.override_by_staff_id) {
          dedup.set(String(row.id || `${row.game_type}:${row.stakes}:${row.departed_at}`), row);
        }
      }
    }
    activeLocks = Array.from(dedup.values());
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[ratholeSessionBridge] active locks query exception:', msg);
    return { ok: true, allowed: true, skipped: true, reason: 'LOCK_LOOKUP_UNAVAILABLE' };
  }

  if (activeLocks.length === 0) {
    return {
      ok: true,
      allowed: true,
      overridden: false,
      code: 'NO_ACTIVE_RATHOLE_LOCK',
      required_min_buyin_cents: 0,
      lock_id: null,
    };
  }

  /** @type {{ staffId: string, role: string, reason: string } | null} */
  let managerOverride = null;
  const cleanStaffId = overrideByStaffId ? String(overrideByStaffId).trim() : '';
  const cleanReason = overrideReason ? String(overrideReason).trim() : '';
  if (cleanStaffId && cleanReason.length >= 3) {
    let resolvedRole = overrideStaffRole ? String(overrideStaffRole).trim().toLowerCase() : '';
    if (!resolvedRole) {
      try {
        const { data: staffRow, error: staffErr } = await sb
          .from('commander_staff')
          .select('id, role, is_active')
          .eq('venue_id', vId)
          .eq('id', cleanStaffId)
          .maybeSingle();
        if (staffErr) {
          console.warn('[ratholeSessionBridge] override staff lookup warning:', staffErr.message || staffErr);
        } else if (staffRow && staffRow.is_active !== false) {
          resolvedRole = String(staffRow.role || '').trim().toLowerCase();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[ratholeSessionBridge] override staff lookup exception:', msg);
      }
    }
    if (RATHOLE_OVERRIDE_ROLES.includes(resolvedRole)) {
      managerOverride = {
        staffId: cleanStaffId,
        role: resolvedRole,
        reason: cleanReason,
      };
    }
  }

  const evaluation = evaluateRatholeBuyinAttempt(
    /** @type {any} */ ({
      activeLocks,
      gameType,
      stakes,
      requestedBuyinCents: buyinCents,
      tableMaxBuyinCents,
      capAtTableMax,
      managerOverride,
      nowMs: evalNowMs,
    }),
  );

  if (!evaluation.allowed) {
    const minDollars = (evaluation.required_min_buyin_cents / 100).toFixed(2);
    const reqDollars = (Math.round(buyinCents) / 100).toFixed(2);
    return {
      ok: false,
      allowed: false,
      overridden: false,
      code: 'RATHOLE_MINIMUM_BUYIN_REQUIRED',
      message: `Rathole Lock Active: Minimum Re-Entry Buy-In Is $${minDollars} (Requested $${reqDollars})`,
      required_min_buyin_cents: evaluation.required_min_buyin_cents,
      departing_stack_cents: evaluation.departing_stack_cents,
      shortfall_cents: evaluation.shortfall_cents,
      lock_id: evaluation.lock_id,
      expires_at: evaluation.expires_at,
      evaluation,
    };
  }

  if (evaluation.lock_id) {
    const patch = {
      consumed_at: nowIso,
      ...(evaluation.overridden
        ? {
            override_by_staff_id: evaluation.override_by_staff_id,
            override_reason: String(evaluation.override_reason || '').slice(0, 300),
          }
        : {}),
    };
    try {
      const { error: consumeErr } = await sb
        .from('commander_rathole_locks')
        .update(patch)
        .eq('id', evaluation.lock_id)
        .eq('venue_id', vId);
      if (consumeErr) {
        console.warn('[ratholeSessionBridge] consume update warning:', consumeErr.message || consumeErr);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[ratholeSessionBridge] consume update exception:', msg);
    }
  }

  return {
    ok: true,
    allowed: true,
    overridden: Boolean(evaluation.overridden),
    code: evaluation.reason,
    required_min_buyin_cents: evaluation.required_min_buyin_cents,
    lock_id: evaluation.lock_id,
    expires_at: evaluation.expires_at,
    evaluation,
  };
}

export default {
  extractRequestedBuyinCents,
  recordDepartureRatholeLock,
  enforceReentryRatholeLock,
};
