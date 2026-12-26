/**
 * Bounty and Progressive Knockout (PKO) accounting.
 *
 * Until now a knockout only did `bounties_collected += 1`. Nothing recorded
 * what a knockout was WORTH, so the cage had no figure to pay against, a PKO
 * head never grew, and undoing a bust could not put the money back.
 *
 * Two modes, both driven off tournament_type:
 *
 *   bounty  Every knockout pays the fixed tournament.bounty_amount in cash.
 *           Every head is worth the same all event.
 *
 *   pko     Every player carries a bounty. A knockout pays the eliminator HALF
 *           the busted player's head in cash and adds the other HALF to the
 *           eliminator's own head, so the bounty money in play is conserved
 *           exactly (see pkoSplit, which works in cents).
 *
 * Storage: commander_tournament_entries.bounty_value (what is on this
 * player's head right now) and .bounty_winnings (cash won from knockouts).
 * Those columns arrive with migration
 * 20260821130000_commander_entry_bounty_columns.sql. Everything here probes for
 * them once per process and falls back to the metadata jsonb, so the code is
 * correct both before and after the migration lands.
 *
 * All of the money maths is pure and lives in
 * pages/api/tournaments/[id]/payout.js, shared with the payout screens.
 */
import {
  bountyAwardFor,
  pkoStartingBounty
} from '../../../pages/api/tournaments/[id]/payout';

const WIDE_COLUMNS = 'id, player_id, player_name, status, bounties_collected, bounty_value, bounty_winnings, metadata';
const LEGACY_COLUMNS = 'id, player_id, player_name, status, bounties_collected, metadata';

// null = not probed yet, true/false = known. Probed once per process against
// the live schema rather than assumed, so a deploy that lands before the
// migration does not start throwing on every bust.
let _hasBountyColumns = null;

function isMissingColumnError(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const message = String(error.message || '');
  return code === '42703' ||
    code === 'PGRST204' ||
    /column .* does not exist/i.test(message) ||
    /could not find the .* column/i.test(message);
}

function toNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function metadataOf(row) {
  return (row && typeof row.metadata === 'object' && row.metadata) ? row.metadata : {};
}

/** Rounded to cents, which is what the numeric columns hold. */
function money(value) {
  return Math.round((toNumber(value, 0) + Number.EPSILON) * 100) / 100;
}

/**
 * The bounty a player starts with on their head when nothing has been
 * recorded yet.
 *   pko    : the buy-in slice that funded it (pkoStartingBounty)
 *   bounty : the flat tournament.bounty_amount
 */
export function defaultBountyValue(tournament) {
  const type = String(tournament?.tournament_type || '').trim().toLowerCase();
  if (type === 'pko') return money(pkoStartingBounty(tournament));
  if (type === 'bounty') return money(Math.max(0, toNumber(tournament?.bounty_amount, 0)));
  return 0;
}

/**
 * What is on this entry's head right now.
 * Column first, metadata fallback, then the tournament default. Never null.
 */
export function entryBountyValue(tournament, entry) {
  // 2026-12-07 wave 2: bounty_value is NOT NULL DEFAULT 0, so every entry was
  // born with a recorded head of $0 and no knockout in a bounty or PKO event
  // ever paid anything (venue 3707 PKO test: $160 of bounty money, $0 paid;
  // 1 paid entry across 96 bounty-event entries platform-wide). A 0 on the
  // column means "never set" unless this head was actually claimed, which
  // applyKnockoutBounty records in metadata.bounty_claimed_at.
  const claimed = metadataOf(entry).bounty_claimed_at != null;
  if (entry && entry.bounty_value !== null && entry.bounty_value !== undefined
      && (toNumber(entry.bounty_value, 0) > 0 || claimed)) {
    return money(Math.max(0, toNumber(entry.bounty_value, 0)));
  }
  const meta = metadataOf(entry).bounty_value;
  if (meta !== null && meta !== undefined && (toNumber(meta, 0) > 0 || claimed)) {
    return money(Math.max(0, toNumber(meta, 0)));
  }
  return defaultBountyValue(tournament);
}

/** Cash this entry has won from knockouts. Column first, metadata fallback. */
export function entryBountyWinnings(entry) {
  if (entry && entry.bounty_winnings !== null && entry.bounty_winnings !== undefined) {
    return money(Math.max(0, toNumber(entry.bounty_winnings, 0)));
  }
  return money(Math.max(0, toNumber(metadataOf(entry).bounty_winnings, 0)));
}

/** True when this tournament pays knockouts at all. */
export function hasBounties(tournament) {
  const type = String(tournament?.tournament_type || '').trim().toLowerCase();
  if (type === 'pko') return pkoStartingBounty(tournament) > 0;
  if (type === 'bounty') return toNumber(tournament?.bounty_amount, 0) > 0;
  return false;
}

/**
 * Read an entry with its bounty state, probing once for the new columns.
 * Returns { row, hasColumns } and never throws on a missing column.
 */
export async function readEntryBountyState(supabase, { entryId, tournamentId }) {
  if (!entryId) return { row: null, hasColumns: _hasBountyColumns === true };

  const query = (columns) => {
    let q = supabase
      .from('commander_tournament_entries')
      .select(columns)
      .eq('id', entryId);
    if (tournamentId) q = q.eq('tournament_id', tournamentId);
    return q.maybeSingle();
  };

  if (_hasBountyColumns !== false) {
    const { data, error } = await query(WIDE_COLUMNS);
    if (!error) {
      _hasBountyColumns = true;
      return { row: data || null, hasColumns: true };
    }
    if (!isMissingColumnError(error)) {
      console.warn('[tournamentBounty] entry read failed:', error.message || error);
      return { row: null, hasColumns: _hasBountyColumns === true };
    }
    _hasBountyColumns = false;
  }

  const { data, error } = await query(LEGACY_COLUMNS);
  if (error) {
    console.warn('[tournamentBounty] legacy entry read failed:', error.message || error);
    return { row: null, hasColumns: false };
  }
  return { row: data || null, hasColumns: false };
}

const MAX_BOUNTY_CAS_ATTEMPTS = 8;

function eqOrNull(query, col, value) {
  if (value === undefined) return query;
  if (value === null) return typeof query.is === 'function' ? query.is(col, null) : query;
  return typeof query.eq === 'function' ? query.eq(col, value) : query;
}

/**
 * Write bounty state onto an entry, using the columns when they exist and the
 * metadata jsonb when they do not. When `casGuard` is true, enforces optimistic
 * compare-and-set on the exact bounty values read from `row` so simultaneous
 * knockouts by the same eliminator retry cleanly and never overwrite a bounty.
 *
 * @param {object} patch { bounty_value?, bounty_winnings?, bounties_collected? }
 * @param {object} metaPatch extra keys merged into metadata either way.
 * @returns {Promise<{ ok: boolean, conflict: boolean }>}
 */
async function writeEntryBounty(supabase, { entryId, tournamentId, row, patch, metaPatch, casGuard = false }) {
  const baseMeta = { ...metadataOf(row), ...(metaPatch || {}) };

  const run = async (payload, applyCasFilters) => {
    let q = supabase
      .from('commander_tournament_entries')
      .update(payload)
      .eq('id', entryId);
    if (tournamentId) q = q.eq('tournament_id', tournamentId);
    if (casGuard && typeof applyCasFilters === 'function') {
      q = applyCasFilters(q);
    }
    if (casGuard && typeof q.select === 'function') {
      const { data: saved, error } = await q.select('id');
      if (error) return { ok: false, conflict: false, error };
      if (Array.isArray(saved)) {
        return { ok: saved.length > 0, conflict: saved.length === 0, error: null };
      }
      return { ok: Boolean(saved), conflict: !saved, error: null };
    }
    const { error } = await q;
    return { ok: !error, conflict: false, error: error || null };
  };

  if (_hasBountyColumns !== false) {
    const payload = { metadata: baseMeta };
    if (patch.bounties_collected !== undefined) payload.bounties_collected = patch.bounties_collected;
    if (patch.bounty_value !== undefined) payload.bounty_value = patch.bounty_value;
    if (patch.bounty_winnings !== undefined) payload.bounty_winnings = patch.bounty_winnings;

    const res = await run(payload, (q) => {
      let nextQ = q;
      if (row && Object.prototype.hasOwnProperty.call(row, 'bounties_collected')) {
        nextQ = eqOrNull(nextQ, 'bounties_collected', row.bounties_collected);
      }
      if (row && Object.prototype.hasOwnProperty.call(row, 'bounty_value')) {
        nextQ = eqOrNull(nextQ, 'bounty_value', row.bounty_value);
      }
      if (row && Object.prototype.hasOwnProperty.call(row, 'bounty_winnings')) {
        nextQ = eqOrNull(nextQ, 'bounty_winnings', row.bounty_winnings);
      }
      return nextQ;
    });
    if (res.ok || res.conflict) return { ok: res.ok, conflict: res.conflict };
    if (!isMissingColumnError(res.error)) {
      console.warn('[tournamentBounty] bounty write failed:', res.error?.message || res.error);
      return { ok: false, conflict: false };
    }
    _hasBountyColumns = false;
  }

  // Pre-migration fallback: the numbers live in metadata so no money is lost.
  // entryBountyValue/entryBountyWinnings read them back from here.
  const meta = { ...baseMeta };
  if (patch.bounty_value !== undefined) meta.bounty_value = patch.bounty_value;
  if (patch.bounty_winnings !== undefined) meta.bounty_winnings = patch.bounty_winnings;

  const payload = { metadata: meta };
  if (patch.bounties_collected !== undefined) payload.bounties_collected = patch.bounties_collected;

  const fallbackRes = await run(payload, (q) => {
    let nextQ = q;
    if (row && Object.prototype.hasOwnProperty.call(row, 'bounties_collected')) {
      nextQ = eqOrNull(nextQ, 'bounties_collected', row.bounties_collected);
    }
    if (row && Object.prototype.hasOwnProperty.call(row, 'metadata')) {
      nextQ = row.metadata == null
        ? eqOrNull(nextQ, 'metadata', null)
        : eqOrNull(nextQ, 'metadata', JSON.stringify(row.metadata));
    }
    return nextQ;
  });
  if (fallbackRes.error) {
    console.warn('[tournamentBounty] metadata bounty write failed:', fallbackRes.error.message || fallbackRes.error);
    return { ok: false, conflict: false };
  }
  return { ok: fallbackRes.ok, conflict: fallbackRes.conflict };
}

/**
 * Pay a knockout.
 *
 * MUST be called AFTER the race-guarded elimination write, exactly where the
 * old bounties_collected bump sat. Of two racing busts only one gets past the
 * guard, so only one can ever reach here and a double-tap cannot pay twice.
 *
 * @returns {Promise<null | {
 *   mode:'bounty'|'pko', awarded:boolean, cash:number, to_head:number,
 *   head_claimed:number, eliminator_bounty_value:number,
 *   eliminator_bounty_winnings:number, bounties_collected:number
 * }>}
 */
export async function applyKnockoutBounty(supabase, {
  tournament, tournamentId, bustedEntry, eliminatorEntryId
}) {
  if (!hasBounties(tournament)) return null;
  if (metadataOf(bustedEntry).bounty_claimed_at != null) return null;

  let currentBusted = bustedEntry;
  if (bustedEntry?.id && typeof supabase?.from === 'function') {
    const { row: freshBusted } = await readEntryBountyState(supabase, {
      entryId: bustedEntry.id,
      tournamentId,
    });
    if (freshBusted) {
      if (metadataOf(freshBusted).bounty_claimed_at != null) return null;
      currentBusted = freshBusted;
    }
  }

  const bustedHead = entryBountyValue(tournament, currentBusted);
  const award = bountyAwardFor(tournament, bustedHead);
  if (!award) return null;

  if (!eliminatorEntryId) {
    // Nobody was credited with the knockout. The head is deliberately left on
    // the busted entry so a TD correction can still find and award it.
    return {
      mode: award.mode, awarded: false, cash: 0, to_head: 0,
      head_claimed: bustedHead,
      eliminator_bounty_value: 0, eliminator_bounty_winnings: 0,
      bounties_collected: 0
    };
  }

  // C-08: Use atomic row-locked Postgres RPC whenever supabase.rpc is present
  if (typeof supabase?.rpc === 'function' && bustedEntry?.id && tournamentId) {
    const { data: rpcData, error: rpcErr } = await supabase.rpc('commander_apply_knockout_bounty', {
      p_tournament_id: tournamentId,
      p_busted_entry_id: bustedEntry.id,
      p_eliminator_entry_id: eliminatorEntryId,
      p_cash: award.cash,
      p_to_head: award.to_head,
      p_busted_head: bustedHead,
      p_default_eliminator_head: defaultBountyValue(tournament),
    });
    if (!rpcErr && rpcData && typeof rpcData === 'object') {
      const wasAwarded = Boolean(rpcData.awarded);
      return {
        mode: award.mode,
        awarded: wasAwarded,
        ...(rpcData.already_claimed ? { already_claimed: true } : {}),
        ...(rpcData.reason ? { reason: rpcData.reason } : {}),
        cash: wasAwarded ? award.cash : 0,
        to_head: wasAwarded ? award.to_head : 0,
        head_claimed: bustedHead,
        eliminator_bounty_value: money(toNumber(rpcData.eliminator_bounty_value, 0)),
        eliminator_bounty_winnings: money(toNumber(rpcData.eliminator_bounty_winnings, 0)),
        bounties_collected: Math.max(0, toNumber(rpcData.bounties_collected, 0)),
      };
    }
    if (rpcErr && !/could not find the function|does not exist|PGRST202|42883/i.test(String(rpcErr.message || rpcErr.code || ''))) {
      console.warn('[tournamentBounty] commander_apply_knockout_bounty RPC failed:', rpcErr.message || rpcErr);
      return {
        mode: award.mode,
        awarded: false,
        cash: 0,
        to_head: 0,
        head_claimed: bustedHead,
        eliminator_bounty_value: 0,
        eliminator_bounty_winnings: 0,
        bounties_collected: 0,
      };
    }
  }

  const now = new Date().toISOString();
  let nextWinnings = 0;
  let nextHead = 0;
  let nextCount = 0;
  let eliminatorSaved = false;

  for (let attempt = 0; attempt < MAX_BOUNTY_CAS_ATTEMPTS; attempt += 1) {
    const { row: eliminator } = await readEntryBountyState(supabase, {
      entryId: eliminatorEntryId,
      tournamentId,
    });
    if (!eliminator) {
      return {
        mode: award.mode, awarded: false, cash: 0, to_head: 0,
        head_claimed: bustedHead,
        eliminator_bounty_value: 0, eliminator_bounty_winnings: 0,
        bounties_collected: 0
      };
    }

    nextWinnings = money(entryBountyWinnings(eliminator) + award.cash);
    nextHead = money(entryBountyValue(tournament, eliminator) + award.to_head);
    nextCount = Math.max(0, toNumber(eliminator.bounties_collected, 0)) + 1;

    const writeRes = await writeEntryBounty(supabase, {
      entryId: eliminatorEntryId,
      tournamentId,
      row: eliminator,
      patch: {
        bounties_collected: nextCount,
        bounty_value: nextHead,
        bounty_winnings: nextWinnings
      },
      metaPatch: { last_bounty_at: now },
      casGuard: true,
    });

    if (writeRes.ok) {
      eliminatorSaved = true;
      break;
    }
    if (!writeRes.conflict) {
      break;
    }
  }

  if (!eliminatorSaved) {
    return {
      mode: award.mode, awarded: false, cash: 0, to_head: 0,
      head_claimed: bustedHead,
      eliminator_bounty_value: 0, eliminator_bounty_winnings: 0,
      bounties_collected: 0
    };
  }

  // The busted head has been claimed. Zero it so a later correction cannot
  // pay the same head twice, and record what it was worth so an elimination
  // undo can put it back exactly.
  if (currentBusted?.id) {
    await writeEntryBounty(supabase, {
      entryId: currentBusted.id,
      tournamentId,
      row: currentBusted,
      patch: { bounty_value: 0 },
      metaPatch: {
        bounty_claimed_value: bustedHead,
        bounty_claimed_by: eliminatorEntryId,
        bounty_claimed_at: now
      }
    });
  }

  return {
    mode: award.mode,
    awarded: true,
    cash: award.cash,
    to_head: award.to_head,
    head_claimed: bustedHead,
    eliminator_bounty_value: nextHead,
    eliminator_bounty_winnings: nextWinnings,
    bounties_collected: nextCount
  };
}

/**
 * Undo a knockout payment (elimination undo).
 *
 * Takes the cash back off the eliminator, takes the half-head back off their
 * bounty, and puts the claimed head back on the restored player. Every figure
 * is floored at 0 so a partially-recorded historic bust cannot drive a balance
 * negative.
 *
 * @returns {Promise<null | { mode:string, reversed:boolean, cash:number,
 *   to_head:number, head_restored:number }>}
 */
export async function reverseKnockoutBounty(supabase, {
  tournament, tournamentId, restoredEntry, eliminatorEntryId
}) {
  if (!hasBounties(tournament)) return null;

  const meta = metadataOf(restoredEntry);
  // What the head was worth at the moment it was claimed. Falls back to the
  // tournament default for busts recorded before this bookkeeping existed.
  const claimed = (meta.bounty_claimed_value !== null && meta.bounty_claimed_value !== undefined)
    ? money(Math.max(0, toNumber(meta.bounty_claimed_value, 0)))
    : defaultBountyValue(tournament);

  const award = bountyAwardFor(tournament, claimed);
  if (!award) return null;

  // C-08: Use atomic row-locked Postgres RPC whenever supabase.rpc is present
  if (typeof supabase?.rpc === 'function' && restoredEntry?.id && tournamentId) {
    const { data: rpcData, error: rpcErr } = await supabase.rpc('commander_reverse_knockout_bounty', {
      p_tournament_id: tournamentId,
      p_restored_entry_id: restoredEntry.id,
      p_eliminator_entry_id: eliminatorEntryId || null,
      p_cash: award.cash,
      p_to_head: award.to_head,
      p_restored_head: claimed,
      p_default_eliminator_head: defaultBountyValue(tournament),
    });
    if (!rpcErr && rpcData && typeof rpcData === 'object') {
      return {
        mode: award.mode,
        reversed: Boolean(rpcData.reversed),
        ...(rpcData.reason ? { reason: rpcData.reason } : {}),
        cash: award.cash,
        to_head: award.to_head,
        head_restored: money(toNumber(rpcData.head_restored, claimed)),
      };
    }
    if (rpcErr && !/could not find the function|does not exist|PGRST202|42883/i.test(String(rpcErr.message || rpcErr.code || ''))) {
      console.warn('[tournamentBounty] commander_reverse_knockout_bounty RPC failed:', rpcErr.message || rpcErr);
      return {
        mode: award.mode,
        reversed: false,
        cash: award.cash,
        to_head: award.to_head,
        head_restored: claimed,
      };
    }
  }

  let reversed = false;

  if (eliminatorEntryId) {
    for (let attempt = 0; attempt < MAX_BOUNTY_CAS_ATTEMPTS; attempt += 1) {
      const { row: eliminator } = await readEntryBountyState(supabase, {
        entryId: eliminatorEntryId, tournamentId
      });
      if (!eliminator) break;

      const nextWinnings = money(Math.max(0, entryBountyWinnings(eliminator) - award.cash));
      const nextHead = money(Math.max(0, entryBountyValue(tournament, eliminator) - award.to_head));
      const nextCount = Math.max(0, toNumber(eliminator.bounties_collected, 0) - 1);

      const writeRes = await writeEntryBounty(supabase, {
        entryId: eliminatorEntryId,
        tournamentId,
        row: eliminator,
        patch: {
          bounties_collected: nextCount,
          bounty_value: nextHead,
          bounty_winnings: nextWinnings
        },
        metaPatch: { last_bounty_reversed_at: new Date().toISOString() },
        casGuard: true,
      });

      if (writeRes.ok) {
        reversed = true;
        break;
      }
      if (!writeRes.conflict) break;
    }
  }

  // Put the head back on the restored player either way: they are in the
  // tournament again, so somebody can win it.
  if (restoredEntry?.id) {
    const restoreMeta = { ...meta };
    delete restoreMeta.bounty_claimed_value;
    delete restoreMeta.bounty_claimed_by;
    delete restoreMeta.bounty_claimed_at;

    await writeEntryBounty(supabase, {
      entryId: restoredEntry.id,
      tournamentId,
      row: { ...restoredEntry, metadata: restoreMeta },
      patch: { bounty_value: claimed },
      metaPatch: {}
    });
  }

  return {
    mode: award.mode,
    reversed,
    cash: award.cash,
    to_head: award.to_head,
    head_restored: claimed
  };
}

/**
 * Count a knockout, or take one back, in an event that pays no bounties.
 * Compare-and-set on the count just read, so two busts by the same player, or a
 * bust and an undo, never lose each other. Never below 0.
 * @returns {Promise<boolean>} true when the count was written
 */
export async function adjustKnockoutCount(supabase, { entryId, tournamentId, delta }) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { data: row, error: readErr } = await supabase
      .from('commander_tournament_entries')
      .select('id, bounties_collected')
      .eq('id', entryId)
      .eq('tournament_id', tournamentId)
      .maybeSingle();
    if (readErr || !row) {
      console.warn('[tournamentBounty] knockout count read failed:', readErr?.message || 'missing row');
      return false;
    }
    const next = Math.max(0, toNumber(row.bounties_collected, 0) + delta);
    if (next === toNumber(row.bounties_collected, 0)) return false;
    let write = supabase
      .from('commander_tournament_entries')
      .update({ bounties_collected: next })
      .eq('id', entryId)
      .eq('tournament_id', tournamentId);
    write = row.bounties_collected == null
      ? write.is('bounties_collected', null)
      : write.eq('bounties_collected', row.bounties_collected);
    const { data: saved, error: writeErr } = await write.select('id');
    if (writeErr) {
      console.warn('[tournamentBounty] knockout count write failed:', writeErr.message || writeErr);
      return false;
    }
    if (Array.isArray(saved) && saved.length > 0) return true;
  }
  return false;
}

/** Test seam: forget the probed column state. */
export function _resetBountyColumnProbe() {
  _hasBountyColumns = null;
}
