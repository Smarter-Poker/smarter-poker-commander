/**
 * Searchable 2024/2026 Poker TDA Rulebook & Live Cash House Rules
 *
 * Pure, zero-dependency reference library for Floor Supervisors, Tournament
 * Directors, and Brush staff. Supports instant lookup by rule number, keyword,
 * category, and 1-tap standardized ruling citations for Floor Calls & Incidents.
 */

export const TDA_RULE_CATEGORIES = [
  'All',
  'Floor And Ethics',
  'Seating And Breaking',
  'Pots And Showdown',
  'Betting And Action',
  'Color-Up And Chips',
  'Penalties And Etiquette',
];

export const TDA_RULES = [
  {
    id: 'tda-1',
    number: '1',
    source: 'TDA',
    title: 'Floor Decisions',
    category: 'Floor And Ethics',
    edition: '2024/2026 TDA',
    summary:
      'The best interest of the game and fairness are top priorities in decision-making. Unusual circumstances occasionally dictate that decisions in the interest of fairness take priority over technical rules. Floor decisions are final.',
    rulingGuidance:
      'Hear the dealer first, confirm chip stacks and action sequence, apply the written rule unless extraordinary fairness dictates otherwise, and announce one clear final ruling.',
    searchIndex: 'floor decisions fairness discretion best interest final ruling supervisor authority',
  },
  {
    id: 'tda-2',
    number: '2',
    source: 'TDA',
    title: 'Player Responsibilities',
    category: 'Floor And Ethics',
    edition: '2024/2026 TDA',
    summary:
      'Players must verify registration and seat assignments, protect their hands, make intentions clear, follow the action, act in turn, defend their right to act, keep cards visible and chips properly stacked, speak up on errors, and comply with all rules.',
    rulingGuidance:
      'If a player fails to protect their hand or stays silent through a clear error past substantial action, uphold the active pot state rather than rewinding completed streets.',
    searchIndex: 'player responsibilities protect hand act in turn speak up errors registration seat',
  },
  {
    id: 'tda-3',
    number: '3',
    source: 'TDA',
    title: 'Official Terminology And Gestures',
    category: 'Floor And Ethics',
    edition: '2024/2026 TDA',
    summary:
      'Official betting terms are simple, unmistakable declarations: bet, raise, call, fold, check, all-in, complete, and pot (pot-limit only). Regional slang or unclear gestures are made at the player risk and may be ruled other than intended.',
    rulingGuidance:
      'Confirm whether the gesture (such as tapping the table) or term was unmistakable. Ambiguous phrases like "I see you" or joking declarations are ruled in the interest of fairness.',
    searchIndex: 'terminology gestures tap check bet raise call fold all-in complete slang',
  },
  {
    id: 'tda-5',
    number: '5',
    source: 'TDA',
    title: 'Electronic Devices And Communication',
    category: 'Penalties And Etiquette',
    edition: '2024/2026 TDA',
    summary:
      'Players may not talk on a phone at the table. Solvers, GTO charts, coaching apps, and real-time assistance tools are strictly prohibited at the table or while in a hand. Audio and screens must not disturb play.',
    rulingGuidance:
      'Issue an immediate warning or penalty for phone calls at the table. Any suspected solver or RTA usage during play warrants immediate floor escalation and potential disqualification.',
    searchIndex: 'electronic devices phone cell solver rta chart coaching app headphones communication',
  },
  {
    id: 'tda-10',
    number: '10',
    source: 'TDA',
    title: 'Table Balancing',
    category: 'Seating And Breaking',
    edition: '2024/2026 TDA',
    summary:
      'In flop and mixed games, to balance tables, the player who will be next big blind is moved to the worst position at the receiving table, including taking a single big blind when available. Play halts on tables 3 or more players short.',
    rulingGuidance:
      'Never move a player directly into the small blind when balancing. Confirm the receiving table worst position (closest to big blind) before pulling the next-BB player.',
    searchIndex: 'table balancing move player next big blind worst position short handed halt play',
  },
  {
    id: 'tda-11',
    number: '11',
    source: 'TDA',
    title: 'Breaking Tables',
    category: 'Seating And Breaking',
    edition: '2024/2026 TDA',
    summary:
      'Players moved from a broken table assume the full rights and responsibilities of their newly drawn seat. They may receive the big blind, small blind, or button; the only spot they cannot be dealt in is between the small blind and the button.',
    rulingGuidance:
      'Draw seat cards publicly before moving stacks. A broken-table player landing in the big blind posts and plays immediately without waiting for the button.',
    searchIndex: 'breaking tables broken table seat draw new seat blinds button between sb button',
  },
  {
    id: 'tda-12',
    number: '12',
    source: 'TDA',
    title: 'Random Correct Seating',
    category: 'Seating And Breaking',
    edition: '2024/2026 TDA',
    summary:
      'Tournament and satellite seats are randomly assigned. A player who starts in the wrong seat with the correct starting stack moves to the correct assigned seat with their current total chip stack.',
    rulingGuidance:
      'Verify seat receipts immediately when a wrong seat is discovered. Move the player with their exact current stack; do not void completed hands unless collusion is suspected.',
    searchIndex: 'random seating wrong seat assigned seat tournament ticket stack transfer',
  },
  {
    id: 'tda-14',
    number: '14',
    source: 'TDA',
    title: 'Live Cards At Showdown',
    category: 'Pots And Showdown',
    edition: '2024/2026 TDA',
    summary:
      'Discarding non-tabled cards face down does not automatically kill them; a player may change their mind and table cards that remain 100% identifiable and retrievable. Cards are killed by the dealer once pushed into the muck or rendered unidentifiable.',
    rulingGuidance:
      'Ask the dealer immediately if the two discarded cards touched the muck or stayed clearly separated. If 100% identifiable, retrieve and table them; if mixed into the muck, the hand is dead.',
    searchIndex: 'live cards showdown muck discarded identifiable retrievable dead hand killed',
  },
  {
    id: 'tda-16',
    number: '16',
    source: 'TDA',
    title: 'Face Up For All-Ins',
    category: 'Pots And Showdown',
    edition: '2024/2026 TDA',
    summary:
      'All cards must be turned face up without delay once a player is all-in and all betting action by all other players in the hand is complete. No player who is all-in or has called all betting action may muck without tabling.',
    rulingGuidance:
      'Instruct the dealer to expose all remaining live hands before dealing any further community cards. Even if a player tries to muck an all-in call, retrieve and table the hand.',
    searchIndex: 'face up all-ins showdown expose cards table hand mandatory reveal',
  },
  {
    id: 'tda-18',
    number: '18',
    source: 'TDA',
    title: 'Asking To See A Hand',
    category: 'Pots And Showdown',
    edition: '2024/2026 TDA',
    summary:
      'Players not in possession of live cards at showdown lose the right to ask to see any hand. If there was a river bet, any caller who retained or tabled their cards has an inalienable right to see the last aggressor hand on request.',
    rulingGuidance:
      'Honor a caller request to see the river bettor hand ("the hand they paid to see"). All other requests by non-callers or when the river checked through are strictly at floor discretion.',
    searchIndex: 'asking to see a hand iwtsthl showdown river bettor caller muck request',
  },
  {
    id: 'tda-19',
    number: '19',
    source: 'TDA',
    title: 'Playing The Board At Showdown',
    category: 'Pots And Showdown',
    edition: '2024/2026 TDA',
    summary:
      'To claim any part of a pot by playing the board, a player must table all of their hole cards face up (2 cards in Holdem, 4 cards in Omaha). A player who mucks without tabling forfeits their share of the pot.',
    rulingGuidance:
      'Remind players before the dealer sweeps the cards that all hole cards must be shown face up to chop or win when playing the community board.',
    searchIndex: 'playing the board showdown table hole cards chop pot forfeit muck',
  },
  {
    id: 'tda-20',
    number: '20',
    source: 'TDA',
    title: 'Awarding Odd Chips',
    category: 'Pots And Showdown',
    edition: '2024/2026 TDA',
    summary:
      'Odd chips are first broken down to the smallest denomination in play. In board games, the odd chip goes to the first seat left of the button. In high-low split pots, the odd chip goes to the high hand.',
    rulingGuidance:
      'Confirm the smallest active chip denomination on the table before breaking the pot. Award the indivisible remainder to the first winning seat clockwise from the button.',
    searchIndex: 'awarding odd chips split pot tie left of button high low smallest denomination',
  },
  {
    id: 'tda-21',
    number: '21',
    source: 'TDA',
    title: 'Pot Size And Pot-Limit Bets',
    category: 'Pots And Showdown',
    edition: '2024/2026 TDA',
    summary:
      'Players are entitled to a pot count in pot-limit games only; dealers do not count the pot in no-limit or limit games. Pre-flop, a short all-in blind does not reduce the maximum pot-limit bet. Saying "pot" in no-limit is not a valid bet size.',
    rulingGuidance:
      'For PLO pot calculations use 3x the last bet plus trail and existing pot. In no-limit, if a player declares "pot", bind them to at least a valid minimum bet and warn against non-standard terms.',
    searchIndex: 'pot size pot-limit bets plo count pot no-limit declaration maximum raise',
  },
  {
    id: 'tda-25',
    number: '25',
    source: 'TDA',
    title: 'Chip Visibility And Denomination Order',
    category: 'Color-Up And Chips',
    edition: '2024/2026 TDA',
    summary:
      'Players must keep their highest denomination chips clearly visible and identifiable at all times in front or on top of stacks. Floor personnel determine acceptable stack counts and visibility.',
    rulingGuidance:
      'Have the player immediately move high-denomination chips to the front or top of their stacks in clean stacks of 20 so every seat can estimate stack sizes accurately.',
    searchIndex: 'chip visibility denomination order big chips front stack hiding chips dirty stack',
  },
  {
    id: 'tda-27',
    number: '27',
    source: 'TDA',
    title: 'Odd Chip Color-Up Race',
    category: 'Color-Up And Chips',
    edition: '2024/2026 TDA',
    summary:
      'During a tournament color-up, odd chips below the next denomination are raced off starting from Seat 1 with a maximum of one chip won per player. A player cannot be eliminated from the tournament by a chip race.',
    rulingGuidance:
      'Verify exact total odd chips before dealing one card per odd chip starting at Seat 1. If a player with only odd chips loses the race, award them one chip of the lowest active denomination.',
    searchIndex: 'odd chip color-up race off tournament break seat 1 elimination lowest denomination',
  },
  {
    id: 'tda-35',
    number: '35',
    source: 'TDA',
    title: 'Substantial Action',
    category: 'Betting And Action',
    edition: '2024/2026 TDA',
    summary:
      'Substantial Action (SA) is either: (A) any 2 actions in turn, at least one of which puts chips in the pot (any 2 actions except 2 checks or 2 folds), or (B) any combination of 3 actions in turn (check, bet, raise, call, or fold). Posted blinds do not count.',
    rulingGuidance:
      'Count strictly in-turn actions after blinds. Once Substantial Action occurs, a misdeal cannot be declared and a skipped player right to act may be forfeited.',
    searchIndex: 'substantial action sa two actions three actions misdeal cutoff blinds skipped',
  },
  {
    id: 'tda-36',
    number: '36',
    source: 'TDA',
    title: 'Clock And Time Called',
    category: 'Betting And Action',
    edition: '2024/2026 TDA',
    summary:
      'Once a reasonable time has elapsed and a clock is called, the floor grants 25 seconds plus a 5-second countdown (30 seconds total) to act. If time expires without action, the hand is dead if facing a bet or checked if not facing a bet.',
    rulingGuidance:
      'Confirm the player has had reasonable tank time, clearly announce "You have 25 seconds plus a 5-second countdown", and count down the final 5 seconds aloud to zero.',
    searchIndex: 'clock time called tanking countdown 25 seconds 30 seconds dead hand stall',
  },
  {
    id: 'tda-37',
    number: '37',
    source: 'TDA',
    title: 'Dead Button',
    category: 'Seating And Breaking',
    edition: '2024/2026 TDA',
    summary:
      'Tournaments use a dead button rule. The button advances one seat each hand so no player skips a blind; if the small or big blind busts, the button or small blind may occupy an empty seat ("dead button" or "dead small blind").',
    rulingGuidance:
      'Always advance the big blind forward to the next active player first, then place the small blind and button accordingly—even if the button sits on an empty seat.',
    searchIndex: 'dead button dead small blind busted player button rotation tournament blinds',
  },
  {
    id: 'tda-40',
    number: '40',
    source: 'TDA',
    title: 'Methods Of Betting',
    category: 'Betting And Action',
    edition: '2024/2026 TDA',
    summary:
      'Bets are made by verbal declaration and/or pushing out chips. If a player does both, whichever came first defines the bet; if simultaneous, a clear and reasonable verbal declaration takes precedence, otherwise the chips play.',
    rulingGuidance:
      'Determine from the dealer whether speech or chip movement happened first. If contradictory and unclear, apply the binding action that occurred first without giving a freeroll.',
    searchIndex: 'methods of betting verbal chips first simultaneous contradictory wager',
  },
  {
    id: 'tda-42',
    number: '42',
    source: 'TDA',
    title: 'Verbal Declarations',
    category: 'Betting And Action',
    edition: '2024/2026 TDA',
    summary:
      'Verbal declarations in turn regarding wagers are binding. A player who verbally declares an action out of turn may be held to that action if intervening action does not change before reaching them.',
    rulingGuidance:
      'Confirm the dealer clearly heard the verbal declaration ("call", "raise", "all-in", or a specific dollar amount). Verbal in-turn declarations stand even before chips cross the line.',
    searchIndex: 'verbal declarations binding in turn spoke announced amount all-in call raise',
  },
  {
    id: 'tda-43',
    number: '43',
    source: 'TDA',
    title: 'Raise Sizes And Half-Bet Rule',
    category: 'Betting And Action',
    edition: '2024/2026 TDA',
    summary:
      'A raise must be at least the size of the largest prior full bet or raise of the current street. Putting in 50% or more of a minimum raise without verbal declaration requires completing a full minimum raise; under 50% is a call unless all-in or raise was declared.',
    rulingGuidance:
      'Calculate the exact prior full increment (not total bet). Check whether the chips pushed forward reach 50% of that increment to determine mandatory min-raise versus call.',
    searchIndex: 'raise sizes half-bet rule 50 percent minimum raise increment under-raise re-open',
  },
  {
    id: 'tda-45',
    number: '45',
    source: 'TDA',
    title: 'Multiple Chip Betting And Oversized Chip',
    category: 'Betting And Action',
    edition: '2024/2026 TDA',
    summary:
      'Facing a bet, tossing a single oversized chip silently is a call only; opening with a single oversized chip is a bet of its full value. Pushing multiple chips silently is a call if removing one chip leaves less than the call amount; otherwise the 50% raise rule applies.',
    rulingGuidance:
      'First verify if the player declared "raise" before releasing chips. For silent single oversized chip facing a bet, rule a call. For multiple chips, run the remove-one-chip test.',
    searchIndex: 'multiple chip betting oversized chip single chip silent call raise one chip rule',
  },
  {
    id: 'tda-47',
    number: '47',
    source: 'TDA',
    title: 'String Bets And Motions',
    category: 'Betting And Action',
    edition: '2024/2026 TDA',
    summary:
      'Dealers must call string bets and raises. Unless the player verbally declares the raise or full amount beforehand, all chips must be released in a single forward motion without returning to the stack for more.',
    rulingGuidance:
      'If no prior verbal declaration was made, keep only the first forward motion (call or min-raise if 50%+) and return the secondary stack to the player.',
    searchIndex: 'string bets motions forward motion multiple trips stack verbal first',
  },
  {
    id: 'tda-50',
    number: '50',
    source: 'TDA',
    title: 'Action Out Of Turn',
    category: 'Betting And Action',
    edition: '2024/2026 TDA',
    summary:
      'Action out of turn (OOT) is subject to penalty and is binding if the action to the OOT player does not change. Checking, calling, or folding does not change action. If a skipped player bets or raises, OOT chips are returned and all options reopen.',
    rulingGuidance:
      'Pause play immediately and return action to the skipped player. If they check, call, or fold, enforce the OOT action. If they bet or raise, return the OOT chips and let the player act freely.',
    searchIndex: 'action out of turn oot skipped player binding action changed return chips',
  },
  {
    id: 'tda-53',
    number: '53',
    source: 'TDA',
    title: 'Accepted Action',
    category: 'Betting And Action',
    edition: '2024/2026 TDA',
    summary:
      'Poker is a game of alert, continuous observation. Callers are responsible for verifying the exact bet amount before calling. Even if given an inaccurate count by a dealer or player, pushing chips forward accepts the true wager or all-in amount.',
    rulingGuidance:
      'Confirm the true counted wager. Unless gross dealer error warrants a Rule 1 fairness adjustment before cards are turned, uphold accepted action for the actual stack or bet amount.',
    searchIndex: 'accepted action wrong count miscounted all-in caller responsibility gross misunderstanding',
  },
  {
    id: 'tda-54',
    number: '54',
    source: 'TDA',
    title: 'Misdeals',
    category: 'Floor And Ethics',
    edition: '2024/2026 TDA',
    summary:
      'Misdeals include two or more boxed cards on the initial deal, first card dealt to the wrong seat, cards dealt to an ineligible seat, or a live seat skipped before Substantial Action. Once Substantial Action occurs, a misdeal cannot be called.',
    rulingGuidance:
      'Verify immediately whether Substantial Action has occurred. Before SA, redeal the hand from the same button; after SA, the hand must play to completion.',
    searchIndex: 'misdeals boxed cards wrong seat initial deal redeal substantial action',
  },
  {
    id: 'tda-55',
    number: '55',
    source: 'TDA',
    title: 'Four-Card Flop',
    category: 'Floor And Ethics',
    edition: '2024/2026 TDA',
    summary:
      'If the flop contains 4 cards instead of 3, whether exposed or face down, the dealer must scramble all 4 cards face down. A floor supervisor randomly selects one card to serve as the next burn card, and the remaining 3 cards become the flop.',
    rulingGuidance:
      'Do not let the dealer push a card back into the stub. Scramble all 4 flop cards face down, pick 1 randomly as the turn burn card (no additional burn before turn), and spread the remaining 3.',
    searchIndex: 'four-card flop 4 card flop extra card scramble burn card community cards',
  },
  {
    id: 'tda-58',
    number: '58',
    source: 'TDA',
    title: 'Exposed Cards',
    category: 'Floor And Ethics',
    edition: '2024/2026 TDA',
    summary:
      'A player exposing their own live cards with action pending may receive a penalty but keeps a live hand. On the initial flop-game deal, exposing the 1st or 2nd card dealt (or any two cards) is a misdeal; any other single exposed card is replaced after the deal and becomes the burn card.',
    rulingGuidance:
      'For a single dealer-exposed card (3rd card or later), complete the deal, give that seat the top card of the deck, and show the exposed card to the table as the flop burn card.',
    searchIndex: 'exposed cards flashed card dealer error burn card replacement misdeal',
  },
  {
    id: 'tda-64',
    number: '64',
    source: 'TDA',
    title: 'No Disclosure And One Player To A Hand',
    category: 'Penalties And Etiquette',
    edition: '2024/2026 TDA',
    summary:
      'Players, whether in the hand or not, may never disclose live or folded cards, advise or criticize play during a hand, or read an untabled hand. One player to a hand is strictly enforced at all times.',
    rulingGuidance:
      'Stop table talk immediately during multiway or heads-up action. Issue a warning on first minor infraction and escalate to a missed-hand or orbit penalty for coaching or card disclosure.',
    searchIndex: 'no disclosure one player to a hand optah coaching table talk folded cards advice',
  },
  {
    id: 'tda-66',
    number: '66',
    source: 'TDA',
    title: 'Soft Play And Collusion',
    category: 'Penalties And Etiquette',
    edition: '2024/2026 TDA',
    summary:
      'Poker is an individual game. Soft play (intentionally checking down or avoiding bets to favor another player), chip dumping, or sharing hole-card information is strictly prohibited and warrants severe penalties up to disqualification.',
    rulingGuidance:
      'Document seats, hand history, and witnesses in the Incident Log. Separate suspected players in cash games or assess immediate tournament penalties/DQ after review.',
    searchIndex: 'soft play collusion chip dumping cheating team play friends checking down',
  },
  {
    id: 'tda-70',
    number: '70',
    source: 'TDA',
    title: 'Penalties And Disqualification',
    category: 'Penalties And Etiquette',
    edition: '2024/2026 TDA',
    summary:
      'Floor personnel may issue verbal warnings, missed-hand penalties, missed-orbit penalties, or disqualification for abuse, stalling, etiquette breaches, or rule violations. Penalized players must step away from the table while blinds and antes continue to be posted.',
    rulingGuidance:
      'Penalties need not be imposed in strict sequential order for severe abuse or cheating. Log any orbit penalty, suspension, or DQ in the Incident Log with staff witness names.',
    searchIndex: 'penalties disqualification warning missed hand orbit suspension abuse ban',
  },
  {
    id: 'house-c1',
    number: 'C1',
    source: 'House',
    title: 'Live Straddles',
    category: 'Betting And Action',
    edition: 'Live Cash House',
    summary:
      'A live straddle (standard 2x Big Blind) is an optional blind raise posted in turn Under The Gun (or Button/Mississippi where permitted by house stakes rules) before cards are dealt, granting last pre-flop action and reopening betting.',
    rulingGuidance:
      'Verify straddle chips were placed before the first card left the deck. Confirm house policy on Mississippi or Button straddles and whether re-straddles are capped.',
    searchIndex: 'straddle live straddle utg button mississippi cash game blind raise re-straddle',
  },
  {
    id: 'house-c2',
    number: 'C2',
    source: 'House',
    title: 'Chopping Blinds',
    category: 'Pots And Showdown',
    edition: 'Live Cash House',
    summary:
      'When action folds around to the Small Blind in a live cash game, the Small Blind and Big Blind may mutually agree to chop and take back their blinds with no flop, subject to house promotion and jackpot drop policies.',
    rulingGuidance:
      'Both blinds must agree voluntarily without looking at or exposing cards to negotiate the chop. Consistency is encouraged so players do not selectively chop only weak holdings.',
    searchIndex: 'chopping blinds chop sb bb walk cash game jackpot drop promotion',
  },
  {
    id: 'house-c3',
    number: 'C3',
    source: 'House',
    title: 'Must-Move Tables',
    category: 'Seating And Breaking',
    edition: 'Live Cash House',
    summary:
      'When multiple cash tables of the same game and stakes operate, the newer table is designated Must-Move to keep the Main Game full. Players transfer in list order when seats open in the Main Game.',
    rulingGuidance:
      'A player called to move from a Must-Move table must transfer promptly with their full stack. Declining the mandatory move forfeits the Must-Move seat and places the player at the bottom of the waitlist.',
    searchIndex: 'must-move tables feeder table main game cash transfer list order mandatory move',
  },
  {
    id: 'house-c4',
    number: 'C4',
    source: 'House',
    title: 'Table Stakes And Going South',
    category: 'Color-Up And Chips',
    edition: 'Live Cash House',
    summary:
      'Cash games enforce strict table stakes: only chips on the table at the start of a hand play, and players may never remove chips from play ("going south" or ratholing) while staying in the game or returning within the room lock window.',
    rulingGuidance:
      'If a player pockets chips or attempts to re-enter the same stake short within the room lock period (typically 1-2 hours), require them to put their full prior stack back in play.',
    searchIndex: 'table stakes going south ratholing pocket chips cash game lock window add on',
  },
];

/**
 * Standardized citation string for Floor Call resolution notes and Incident Logs.
 * Example: "[TDA Rule 27 — Odd Chip Color-Up Race]"
 */
export function formatRuleCitation(rule) {
  if (!rule || typeof rule !== 'object') return '';
  const num = String(rule.number ?? '').trim();
  const title = String(rule.title ?? '').trim();
  if (!num && !title) return '';
  const prefix = rule.source === 'House' ? 'House Rule' : 'TDA Rule';
  if (num && title) return `[${prefix} ${num} — ${title}]`;
  return `[${prefix} ${num || title}]`;
}

/**
 * Fast client-side search across rule numbers, titles, summaries, ruling
 * guidance, and keywords, with exact rule-number and title matches ranked first.
 */
export function searchTdaRules(query = '', category = 'All') {
  const cat = String(category || 'All').trim();
  const q = String(query || '').trim().toLowerCase();

  const byCategory =
    !cat || cat.toLowerCase() === 'all'
      ? TDA_RULES
      : TDA_RULES.filter((r) => r.category.toLowerCase() === cat.toLowerCase());

  if (!q) return byCategory;

  const tokens = q.split(/\s+/).filter(Boolean);
  const scored = [];

  for (const rule of byCategory) {
    const numLower = String(rule.number || '').toLowerCase();
    const titleLower = String(rule.title || '').toLowerCase();
    const hay = [
      `rule ${numLower}`,
      `tda ${numLower}`,
      numLower,
      rule.source,
      titleLower,
      rule.category,
      rule.edition,
      rule.summary,
      rule.rulingGuidance,
      rule.searchIndex,
    ]
      .join(' ')
      .toLowerCase();

    if (!tokens.every((tok) => hay.includes(tok))) continue;

    let score = 0;
    if (q === numLower || q === `rule ${numLower}` || q === `tda ${numLower}` || q === `tda rule ${numLower}`) {
      score += 100;
    } else if (tokens.includes(numLower)) {
      score += 60;
    }
    if (titleLower.includes(q)) {
      score += 40;
    } else if (tokens.every((tok) => titleLower.includes(tok))) {
      score += 25;
    }
    scored.push({ rule, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((entry) => entry.rule);
}
