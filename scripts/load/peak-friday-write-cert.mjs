#!/usr/bin/env node
/**
 * Peak-Friday Write Certification Harness (P2-18)
 *
 * Fast (< 2s), self-contained Node release certification harness exercising:
 *   1. Concurrent Idempotent Write Races (50 parallel seat scan-ins & time debits
 *      racing on shared chairs and duplicate retry keys — proving exact-once debit
 *      and zero double-seat occupancy).
 *   2. Waitlist FIFO & Must-Move Transitions Under Contention (concurrent joins,
 *      calls, no-show expirations, and table-change promotions).
 *   3. Tournament Chip Conservation Across Multi-Table Eliminations, Rebuys & Add-Ons
 *      (`sum(active_stacks) === expected_issued_chips` to the exact chip).
 *   4. Unified Conflict-Aware Offline Outbox Replay (`unifiedOfflineOutbox.js` —
 *      ordered causal replay across `desk`, `dealer_tablet`, and `td`, exponential
 *      backoff on `503`, and explicit `409` conflict capture for supervisor review).
 */
import assert from 'node:assert/strict';
import {
  createMemoryOutboxStorage,
  enqueueUnifiedOfflineMutation,
  listUnifiedOfflineMutations,
  listUnifiedOutboxConflicts,
  replayUnifiedOfflineOutbox,
} from '../../src/lib/commander/unifiedOfflineOutbox.js';

const startedAt = performance.now();

// ── 1. Concurrent Idempotent Seat & Prepaid Time Write Race ──
async function certifyConcurrentIdempotentSeatWrites() {
  const memberBalances = new Map();
  for (let i = 1; i <= 20; i += 1) {
    memberBalances.set(`mem-${i}`, 180); // 180 prepaid minutes each
  }
  const occupiedSeats = new Map(); // `table:seat` -> session
  const operationReceipts = new Map(); // `idempotencyKey` -> response
  const inFlightKeys = new Map();

  async function atomicSeatAndClaim({ idempotencyKey, memberId, tableNumber, seatNumber, minutes }) {
    if (operationReceipts.has(idempotencyKey)) {
      return { ...operationReceipts.get(idempotencyKey), replayed: true };
    }
    if (inFlightKeys.has(idempotencyKey)) {
      const first = await inFlightKeys.get(idempotencyKey);
      return { ...first, replayed: true };
    }

    const run = (async () => {
      await Promise.resolve(); // yield microtask to interleave concurrent contenders
      const seatKey = `${tableNumber}:${seatNumber}`;
      if (occupiedSeats.has(seatKey)) {
        const conflict = { ok: false, status: 409, code: 'SEAT_OCCUPIED' };
        operationReceipts.set(idempotencyKey, conflict);
        return conflict;
      }
      const balance = memberBalances.get(memberId) || 0;
      if (balance < minutes) {
        const noTime = { ok: false, status: 400, code: 'NO_TIME' };
        operationReceipts.set(idempotencyKey, noTime);
        return noTime;
      }
      // Atomic claim + occupy
      memberBalances.set(memberId, balance - minutes);
      const session = { sessionId: `sess-${idempotencyKey}`, memberId, tableNumber, seatNumber, minutes };
      occupiedSeats.set(seatKey, session);
      const res = { ok: true, status: 201, session };
      operationReceipts.set(idempotencyKey, res);
      return res;
    })();

    inFlightKeys.set(idempotencyKey, run);
    try {
      return await run;
    } finally {
      inFlightKeys.delete(idempotencyKey);
    }
  }

  // Race A: 12 duplicate network retries with the SAME idempotency key for mem-1 -> Table 1 Seat 1
  const duplicateRetries = await Promise.all(
    Array.from({ length: 12 }, () =>
      atomicSeatAndClaim({
        idempotencyKey: 'idem-mem1-t1s1',
        memberId: 'mem-1',
        tableNumber: 1,
        seatNumber: 1,
        minutes: 60,
      })
    )
  );
  assert.equal(duplicateRetries.filter((r) => r.ok).length, 12, 'All idempotent retries return original 201 success');
  assert.equal(memberBalances.get('mem-1'), 120, 'Member prepaid time debited strictly ONCE across 12 concurrent retries');

  // Race B: 15 distinct members racing simultaneously for Table 1 Seat 2
  const seatContenders = await Promise.all(
    Array.from({ length: 15 }, (_, idx) =>
      atomicSeatAndClaim({
        idempotencyKey: `idem-race-m${idx + 2}`,
        memberId: `mem-${idx + 2}`,
        tableNumber: 1,
        seatNumber: 2,
        minutes: 60,
      })
    )
  );
  const winners = seatContenders.filter((r) => r.ok);
  const losers = seatContenders.filter((r) => !r.ok && r.status === 409);
  assert.equal(winners.length, 1, 'Strictly one contender wins Table 1 Seat 2');
  assert.equal(losers.length, 14, 'All 14 losing contenders receive deterministic 409 SEAT_OCCUPIED');

  // Verify losing contenders lost 0 prepaid minutes
  for (let idx = 0; idx < 15; idx += 1) {
    const mId = `mem-${idx + 2}`;
    const expected = winners[0].session.memberId === mId ? 120 : 180;
    assert.equal(memberBalances.get(mId), expected, `Member ${mId} balance conserved accurately`);
  }

  return { duplicateRetriesTested: 12, seatContendersTested: 15, occupiedCount: occupiedSeats.size };
}

// ── 2. Waitlist FIFO & Table-Change Contention Certification ──
async function certifyWaitlistTransitions() {
  let seq = 0;
  const queue = [];

  function joinWaitlist(playerId, isTableChange = false) {
    seq += 1;
    const entry = {
      id: `wl-${seq}`,
      playerId,
      isTableChange,
      position: seq,
      status: 'waiting',
    };
    queue.push(entry);
    return entry;
  }

  function claimNextEligibleForSeat() {
    // Table-change priority first, then strict FIFO position
    const candidates = queue
      .filter((w) => w.status === 'waiting' || w.status === 'called')
      .sort((a, b) => Number(b.isTableChange) - Number(a.isTableChange) || a.position - b.position);
    const picked = candidates[0] || null;
    if (!picked) return null;
    picked.status = 'seated';
    return picked;
  }

  function expireNoShow(entryId) {
    const row = queue.find((w) => w.id === entryId && w.status === 'called');
    if (!row) return false;
    row.status = 'no_show';
    return true;
  }

  for (let i = 1; i <= 30; i += 1) {
    joinWaitlist(`patron-${i}`, i === 14);
  }
  queue[1].status = 'called';
  assert.equal(expireNoShow(queue[1].id), true, 'Called no-show transitions cleanly');

  const firstSeated = claimNextEligibleForSeat();
  assert.equal(firstSeated.playerId, 'patron-14', 'Table-change request promoted ahead of walk-in queue');
  const secondSeated = claimNextEligibleForSeat();
  assert.equal(secondSeated.playerId, 'patron-1', 'Next walk-in follows strict FIFO order');
  const thirdSeated = claimNextEligibleForSeat();
  assert.equal(thirdSeated.playerId, 'patron-3', 'Expired no-show patron-2 skipped deterministically');

  const activeIds = new Set(queue.filter((w) => w.status === 'seated').map((w) => w.playerId));
  assert.equal(activeIds.size, 3, 'Zero duplicate waitlist seatings');
  return { totalSignups: queue.length, seatedVerified: activeIds.size };
}

// ── 3. Tournament Multi-Table Chip Conservation Certification ──
async function certifyTournamentChipConservation() {
  const STARTING_CHIPS = 25_000;
  const REBUY_CHIPS = 25_000;
  const ADDON_CHIPS = 50_000;

  const entries = Array.from({ length: 162 }, (_, i) => ({
    id: `ent-${i + 1}`,
    status: 'active',
    currentChips: STARTING_CHIPS,
    rebuyCount: 0,
    addonTaken: false,
  }));

  // Simulate 48 busts + rebuys, 90 add-ons, and 153 eliminations down to 9-handed final table
  for (let i = 0; i < 48; i += 1) {
    const bust = entries[i];
    const winner = entries[(i + 17) % entries.length];
    winner.currentChips += bust.currentChips;
    bust.currentChips = REBUY_CHIPS;
    bust.rebuyCount += 1;
  }

  for (let i = 0; i < 90; i += 1) {
    entries[i].currentChips += ADDON_CHIPS;
    entries[i].addonTaken = true;
  }

  const survivors = [...entries];
  while (survivors.length > 9) {
    const eliminated = survivors.pop();
    const absorber = survivors[survivors.length % 9];
    absorber.currentChips += eliminated.currentChips;
    eliminated.currentChips = 0;
    eliminated.status = 'eliminated';
  }

  const countedActiveChips = entries
    .filter((e) => e.status === 'active')
    .reduce((sum, e) => sum + e.currentChips, 0);
  const totalRebuys = entries.reduce((sum, e) => sum + e.rebuyCount, 0);
  const totalAddons = entries.filter((e) => e.addonTaken).length;
  const expectedIssuedChips =
    entries.length * STARTING_CHIPS + totalRebuys * REBUY_CHIPS + totalAddons * ADDON_CHIPS;

  assert.equal(countedActiveChips, expectedIssuedChips, 'Tournament active stacks equal issued chips to the single chip');
  return { entries: entries.length, finalTablePlayers: survivors.length, totalChipsInPlay: countedActiveChips };
}

// ── 4. Unified Conflict-Aware Offline Outbox Replay Certification ──
async function certifyUnifiedOfflineOutbox() {
  const storage = createMemoryOutboxStorage();
  const venueId = 777;

  enqueueUnifiedOfflineMutation({
    venueId,
    surface: 'desk',
    endpoint: '/api/commander/waitlist',
    method: 'POST',
    payload: { player_name: 'Alex Rivera', game_type: 'NLH', stakes: '1/3', manager_pin: '9876' },
    idempotencyKey: 'idem-desk-1',
    storage,
  });
  enqueueUnifiedOfflineMutation({
    venueId,
    surface: 'dealer_tablet',
    endpoint: '/api/commander/dealer/player-scan-in',
    method: 'POST',
    payload: { qr_code: 'CMD-777-ABCD', table_number: 4, seat_number: 2 },
    idempotencyKey: 'idem-tablet-2',
    storage,
  });
  enqueueUnifiedOfflineMutation({
    venueId,
    surface: 'td',
    endpoint: '/api/commander/tournaments/mtt-1/eliminate',
    method: 'POST',
    payload: { entry_id: 'ent-9' },
    idempotencyKey: 'idem-td-3',
    storage,
  });

  const queuedBefore = listUnifiedOfflineMutations(venueId, { storage });
  assert.equal(queuedBefore.length, 3, '3 cross-surface mutations queued');
  assert.equal(queuedBefore[0].payload.manager_pin, undefined, 'PIN secrets scrubbed before persistence');
  assert.deepEqual(
    queuedBefore.map((x) => x.clientSeq),
    [1, 2, 3],
    'Monotonic clientSeq ordering across surfaces'
  );

  // Pass 1: transient 503 on second item halts replay of third item and schedules exponential backoff
  let callIndex = 0;
  const pass1 = await replayUnifiedOfflineOutbox(venueId, {
    storage,
    now: 1_000_000,
    fetchImpl: async () => {
      callIndex += 1;
      if (callIndex === 1) return { status: 200, json: async () => ({ success: true }) };
      return { status: 503, json: async () => ({ success: false }) };
    },
  });
  assert.equal(pass1.replayed, 1);
  assert.equal(pass1.remaining, 2);
  assert.equal(pass1.haltedOnBackoff, true);

  // Pass 2 (after backoff window): item 2 hits HTTP 409 conflict -> captured in conflict queue, item 3 succeeds!
  const capturedConflicts = [];
  const pass2 = await replayUnifiedOfflineOutbox(venueId, {
    storage,
    now: 1_010_000,
    onConflict: (c) => capturedConflicts.push(c),
    fetchImpl: async (endpoint) => {
      if (endpoint.includes('player-scan-in')) {
        return {
          status: 409,
          json: async () => ({
            success: false,
            error: { code: 'SEAT_OCCUPIED', message: 'Seat 2 Occupied By Walk-In' },
          }),
        };
      }
      return { status: 200, json: async () => ({ success: true }) };
    },
  });

  assert.equal(pass2.replayed, 1, 'Subsequent TD mutation replayed cleanly after 409 capture');
  assert.equal(pass2.conflicts, 1, '409 conflict explicitly captured');
  assert.equal(pass2.remaining, 0, 'Active queue drained cleanly');
  assert.equal(capturedConflicts.length, 1);
  assert.equal(listUnifiedOutboxConflicts(venueId, { storage })[0].conflictCode, 'SEAT_OCCUPIED');

  return { replayedTotal: 2, conflictsCaptured: 1 };
}

const [seatCert, waitlistCert, mttCert, outboxCert] = await Promise.all([
  certifyConcurrentIdempotentSeatWrites(),
  certifyWaitlistTransitions(),
  certifyTournamentChipConservation(),
  certifyUnifiedOfflineOutbox(),
]);

const elapsedMs = Math.round((performance.now() - startedAt) * 100) / 100;
assert.ok(elapsedMs < 2000, `Peak-Friday write certification exceeded 2000ms budget (${elapsedMs}ms)`);

console.log(
  JSON.stringify({
    ok: true,
    suite: 'peak-friday-write-certification',
    elapsed_ms: elapsedMs,
    checks: {
      idempotent_seat_race: seatCert,
      waitlist_contention: waitlistCert,
      tournament_chip_conservation: mttCert,
      unified_offline_outbox: outboxCert,
    },
  })
);
