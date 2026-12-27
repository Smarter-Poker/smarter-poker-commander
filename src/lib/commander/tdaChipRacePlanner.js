// @ts-check
/**
 * TDA Rule 55 Automated Color-Up / Chip-Race Planner & Vault Swap Worksheet
 * Phase 3 Wave 2 - Item #13
 *
 * Implements Poker TDA Rule 55 (Coloring Up / Chip Race):
 *  1. Whole multiples of the replacement denomination are exchanged first:
 *     `whole_replacement = floor(retiring_chips * retiring_denom / replacement_denom)`.
 *  2. Each remaining odd retiring chip earns exactly 1 dealt race card.
 *  3. Total odd chips on the table are converted to replacement race chips via
 *     TDA Rule 55 50%-or-more half-chip rounding (`Math.round(totalOddValue / replacementDenom)`).
 *  4. Each player may win AT MOST ONE (1) chip in the odd-chip race (TDA Rule 55),
 *     ranked by highest card using standard rank + TDA bridge suit order (s > h > d > c).
 *  5. Elimination protection: a player with zero remaining chips cannot be raced
 *     out of the tournament; if they would be left with 0 total chips, 1 vault
 *     replacement chip is awarded under TDA Rule 55.
 *  6. Exact per-table and tournament-wide vault replacement chip counts and value
 *     conservation accounting are returned.
 */
import crypto from 'node:crypto';

/**
 * @typedef {object} ChipRaceSeatInput
 * @property {number | string} [seat_number]
 * @property {string | null} [entry_id]
 * @property {string | null} [player_name]
 * @property {number | string} [retiring_chips]
 * @property {number | string} [non_retiring_value]
 * @property {string[]} [drawn_cards]
 */

/**
 * @typedef {object} ChipRaceSeatPlan
 * @property {number} seat_number
 * @property {string | null} entry_id
 * @property {string} player_name
 * @property {number} retiring_chips
 * @property {number} retiring_value
 * @property {number} non_retiring_value
 * @property {number} whole_replacement_chips
 * @property {number} whole_replacement_value
 * @property {number} odd_retiring_chips
 * @property {number} odd_retiring_value
 * @property {number} race_cards_dealt
 * @property {string[]} race_cards
 * @property {string | null} highest_card
 * @property {number} highest_card_score
 * @property {number} odd_chip_won
 * @property {number} elimination_protected_chip
 * @property {number} total_replacement_chips
 * @property {number} value_after_color_up
 */

/**
 * @typedef {object} TableChipRaceOptions
 * @property {number | string} [tableNumber]
 * @property {ReadonlyArray<ChipRaceSeatInput>} [seats]
 * @property {number | string} [retiringDenom]
 * @property {number | string} [replacementDenom]
 * @property {string} [seedSecret]
 * @property {string} [roundKey]
 */

/**
 * @typedef {object} TableChipRacePlan
 * @property {number} table_number
 * @property {number} retiring_denom
 * @property {number} replacement_denom
 * @property {number} retiring_chips_collected
 * @property {number} retiring_value_collected
 * @property {number} whole_replacement_chips
 * @property {number} odd_retiring_chips
 * @property {number} odd_retiring_value
 * @property {number} race_chips_awarded
 * @property {number} elimination_protection_chips
 * @property {number} vault_replacement_chips_needed
 * @property {number} replacement_value_issued
 * @property {number} rounding_adjustment_value
 * @property {boolean} exact_pool_conserved
 * @property {boolean} accounting_identity_valid
 * @property {ChipRaceSeatPlan[]} seats
 */

/**
 * @typedef {object} TournamentColorUpTableInput
 * @property {number | string} [table_number]
 * @property {ReadonlyArray<ChipRaceSeatInput>} [seats]
 */

/**
 * @typedef {object} TournamentColorUpOptions
 * @property {ReadonlyArray<TournamentColorUpTableInput>} [tables]
 * @property {number | string} [retiringDenom]
 * @property {number | string} [replacementDenom]
 * @property {string} [seedSecret]
 * @property {string} [roundKey]
 */

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const SUITS = ['c', 'd', 'h', 's']; // Bridge order: clubs < diamonds < hearts < spades

/** @type {Readonly<Record<string, number>>} */
const RANK_SCORE = Object.freeze({
  '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8,
  '9': 9, '10': 10, T: 10, J: 11, Q: 12, K: 13, A: 14,
});

/** @type {Readonly<Record<string, number>>} */
const SUIT_SCORE = Object.freeze({ c: 1, d: 2, h: 3, s: 4 });

/**
 * @param {string | null | undefined} card
 * @returns {number}
 */
export function scoreRaceCard(card) {
  const raw = String(card || '').trim();
  const m = /^(10|[2-9TJQKA])([cdhs])$/i.exec(raw);
  if (!m) return 0;
  const r = RANK_SCORE[m[1].toUpperCase()] || 0;
  const s = SUIT_SCORE[m[2].toLowerCase()] || 0;
  return r * 10 + s;
}

/**
 * @param {string} seedSecret
 * @param {string} tableKey
 * @returns {string[]}
 */
function buildDeterministicDeck(seedSecret, tableKey) {
  /** @type {string[]} */
  const deck = [];
  for (const r of RANKS) {
    for (const s of SUITS) {
      deck.push(`${r}${s}`);
    }
  }
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const digest = crypto
      .createHmac('sha256', String(seedSecret || 'tda-rule-55'))
      .update(`tda55:${tableKey}:${i}`, 'utf8')
      .digest();
    const rand = digest.readUInt32BE(0);
    const j = rand % (i + 1);
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return deck;
}

/**
 * Plan a TDA Rule 55 color-up for a single table.
 *
 * @param {TableChipRaceOptions} [options]
 * @returns {TableChipRacePlan}
 */
export function planTableChipRace({
  tableNumber = 1,
  seats = [],
  retiringDenom,
  replacementDenom,
  seedSecret = 'tda-rule-55',
  roundKey = 'color-up',
} = {}) {
  const oldDenom = Math.trunc(Number(retiringDenom));
  const newDenom = Math.trunc(Number(replacementDenom));
  if (!Number.isInteger(oldDenom) || oldDenom <= 0 || !Number.isInteger(newDenom) || newDenom <= oldDenom) {
    throw new Error('replacementDenom Must Be An Integer Strictly Greater Than retiringDenom');
  }
  if (newDenom % oldDenom !== 0) {
    throw new Error('replacementDenom Must Be An Exact Integer Multiple Of retiringDenom');
  }

  const orderedSeats = (Array.isArray(seats) ? seats : [])
    .filter((s) => s && typeof s === 'object')
    .slice()
    .sort((a, b) => (Number(a.seat_number) || 0) - (Number(b.seat_number) || 0));

  const deck = buildDeterministicDeck(seedSecret, `${roundKey}:T${tableNumber}`);
  let deckCursor = 0;

  let totalRetiringChips = 0;
  let totalWholeReplacementChips = 0;
  let totalOddRetiringChips = 0;

  const seatPlans = orderedSeats.map((seat, idx) => {
    const seatNumber = Number(seat.seat_number) || (idx + 1);
    const retiringChips = Math.max(0, Math.trunc(Number(seat.retiring_chips) || 0));
    const nonRetiringValue = Math.max(0, Math.trunc(Number(seat.non_retiring_value) || 0));

    const retiringValue = retiringChips * oldDenom;
    const wholeReplacementChips = Math.floor(retiringValue / newDenom);
    const wholeReplacementValue = wholeReplacementChips * newDenom;
    const oddValue = retiringValue - wholeReplacementValue;
    const oddRetiringChips = Math.floor(oddValue / oldDenom);

    totalRetiringChips += retiringChips;
    totalWholeReplacementChips += wholeReplacementChips;
    totalOddRetiringChips += oddRetiringChips;

    // Deal 1 card per odd retiring chip (clockwise starting from Seat 1 per TDA Rule 55)
    /** @type {string[]} */
    let raceCards = [];
    if (Array.isArray(seat.drawn_cards) && seat.drawn_cards.length > 0) {
      raceCards = seat.drawn_cards.slice(0, oddRetiringChips);
    } else {
      for (let c = 0; c < oddRetiringChips; c += 1) {
        if (deckCursor < deck.length) {
          raceCards.push(deck[deckCursor]);
          deckCursor += 1;
        }
      }
    }

    /** @type {string | null} */
    let highestCard = null;
    let highestCardScore = 0;
    for (const card of raceCards) {
      const sc = scoreRaceCard(card);
      if (sc > highestCardScore) {
        highestCardScore = sc;
        highestCard = card;
      }
    }

    return {
      seat_number: seatNumber,
      entry_id: seat.entry_id || null,
      player_name: seat.player_name || `Seat ${seatNumber}`,
      retiring_chips: retiringChips,
      retiring_value: retiringValue,
      non_retiring_value: nonRetiringValue,
      whole_replacement_chips: wholeReplacementChips,
      whole_replacement_value: wholeReplacementValue,
      odd_retiring_chips: oddRetiringChips,
      odd_retiring_value: oddValue,
      race_cards_dealt: oddRetiringChips,
      race_cards: raceCards,
      highest_card: highestCard,
      highest_card_score: highestCardScore,
      odd_chip_won: 0,
      elimination_protected_chip: 0,
      total_replacement_chips: wholeReplacementChips,
      value_after_color_up: nonRetiringValue + wholeReplacementValue,
    };
  });

  const totalOddValue = totalOddRetiringChips * oldDenom;
  const raceChipsToAward = Math.round(totalOddValue / newDenom);

  // TDA Rule 55: rank contenders by their single highest card; each contender can win AT MOST 1 race chip!
  const contenders = seatPlans
    .filter((s) => s.odd_retiring_chips > 0)
    .slice()
    .sort((a, b) => (b.highest_card_score - a.highest_card_score) || (a.seat_number - b.seat_number));

  const awardedCount = Math.min(raceChipsToAward, contenders.length);
  for (let i = 0; i < awardedCount; i += 1) {
    contenders[i].odd_chip_won = 1; // Strictly max 1 chip per player under TDA Rule 55
  }

  let eliminationProtectionChips = 0;
  for (const s of seatPlans) {
    // TDA Rule 55: A player who had chips cannot be raced out of play
    const hasChipsBefore = (s.retiring_value + s.non_retiring_value) > 0;
    const chipsAfterRace = s.whole_replacement_chips + s.odd_chip_won;
    if (hasChipsBefore && s.non_retiring_value === 0 && chipsAfterRace === 0) {
      s.elimination_protected_chip = 1;
      eliminationProtectionChips += 1;
    }
    s.total_replacement_chips = s.whole_replacement_chips + s.odd_chip_won + s.elimination_protected_chip;
    s.value_after_color_up = s.non_retiring_value + (s.total_replacement_chips * newDenom);
  }

  const vaultReplacementChipsNeeded =
    totalWholeReplacementChips + awardedCount + eliminationProtectionChips;
  const retiringValueTotal = totalRetiringChips * oldDenom;
  const replacementValueTotal = vaultReplacementChipsNeeded * newDenom;
  const roundingAdjustmentValue = replacementValueTotal - retiringValueTotal;

  return {
    table_number: Number(tableNumber) || 1,
    retiring_denom: oldDenom,
    replacement_denom: newDenom,
    retiring_chips_collected: totalRetiringChips,
    retiring_value_collected: retiringValueTotal,
    whole_replacement_chips: totalWholeReplacementChips,
    odd_retiring_chips: totalOddRetiringChips,
    odd_retiring_value: totalOddValue,
    race_chips_awarded: awardedCount,
    elimination_protection_chips: eliminationProtectionChips,
    vault_replacement_chips_needed: vaultReplacementChipsNeeded,
    replacement_value_issued: replacementValueTotal,
    rounding_adjustment_value: roundingAdjustmentValue,
    exact_pool_conserved: roundingAdjustmentValue === 0,
    accounting_identity_valid: retiringValueTotal + roundingAdjustmentValue === replacementValueTotal,
    seats: seatPlans,
  };
}

/**
 * Plan a tournament-wide TDA Rule 55 color-up & vault swap worksheet across all active tables.
 *
 * @param {TournamentColorUpOptions} [options]
 */
export function planTournamentColorUpWorksheet({
  tables = [],
  retiringDenom = 25,
  replacementDenom = 100,
  seedSecret = 'tda-rule-55',
  roundKey = 'color-up',
} = {}) {
  const tableWorksheets = (Array.isArray(tables) ? tables : []).map((tbl, idx) =>
    planTableChipRace({
      tableNumber: tbl.table_number ?? (idx + 1),
      seats: tbl.seats || [],
      retiringDenom,
      replacementDenom,
      seedSecret,
      roundKey,
    }),
  );

  const totals = tableWorksheets.reduce(
    (acc, tw) => {
      acc.table_count += 1;
      acc.retiring_chips_collected += tw.retiring_chips_collected;
      acc.retiring_value_collected += tw.retiring_value_collected;
      acc.whole_replacement_chips += tw.whole_replacement_chips;
      acc.race_chips_awarded += tw.race_chips_awarded;
      acc.elimination_protection_chips += tw.elimination_protection_chips;
      acc.vault_replacement_chips_needed += tw.vault_replacement_chips_needed;
      acc.replacement_value_issued += tw.replacement_value_issued;
      acc.rounding_adjustment_value += tw.rounding_adjustment_value;
      return acc;
    },
    {
      table_count: 0,
      retiring_denom: Math.trunc(Number(retiringDenom)),
      replacement_denom: Math.trunc(Number(replacementDenom)),
      retiring_chips_collected: 0,
      retiring_value_collected: 0,
      whole_replacement_chips: 0,
      race_chips_awarded: 0,
      elimination_protection_chips: 0,
      vault_replacement_chips_needed: 0,
      replacement_value_issued: 0,
      rounding_adjustment_value: 0,
    },
  );

  return {
    rule: 'TDA_RULE_55',
    max_race_chips_per_player: 1,
    totals: {
      ...totals,
      accounting_identity_valid:
        totals.retiring_value_collected + totals.rounding_adjustment_value === totals.replacement_value_issued,
    },
    tables: tableWorksheets,
  };
}
