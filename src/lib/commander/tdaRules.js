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
      'The Best Interest Of The Game And Fairness Are Top Priorities In Decision-Making. Unusual Circumstances Occasionally Dictate That Decisions In The Interest Of Fairness Take Priority Over Technical Rules. Floor Decisions Are Final.',
    rulingGuidance:
      'Hear The Dealer First, Confirm Chip Stacks And Action Sequence, Apply The Written Rule Unless Extraordinary Fairness Dictates Otherwise, And Announce One Clear Final Ruling.',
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
      'Players Must Verify Registration And Seat Assignments, Protect Their Hands, Make Intentions Clear, Follow The Action, Act In Turn, Defend Their Right To Act, Keep Cards Visible And Chips Properly Stacked, Speak Up On Errors, And Comply With All Rules.',
    rulingGuidance:
      'If A Player Fails To Protect Their Hand Or Stays Silent Through A Clear Error Past Substantial Action, Uphold The Active Pot State Rather Than Rewinding Completed Streets.',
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
      'Official Betting Terms Are Simple, Unmistakable Declarations: Bet, Raise, Call, Fold, Check, All-In, Complete, And Pot (Pot-Limit Only). Regional Slang Or Unclear Gestures Are Made At The Player Risk And May Be Ruled Other Than Intended.',
    rulingGuidance:
      'Confirm Whether The Gesture (Such As Tapping The Table) Or Term Was Unmistakable. Ambiguous Phrases Like "I See You" Or Joking Declarations Are Ruled In The Interest Of Fairness.',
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
      'Players May Not Talk On A Phone At The Table. Solvers, GTO Charts, Coaching Apps, And Real-Time Assistance Tools Are Strictly Prohibited At The Table Or While In A Hand. Audio And Screens Must Not Disturb Play.',
    rulingGuidance:
      'Issue An Immediate Warning Or Penalty For Phone Calls At The Table. Any Suspected Solver Or RTA Usage During Play Warrants Immediate Floor Escalation And Potential Disqualification.',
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
      'In Flop And Mixed Games, To Balance Tables, The Player Who Will Be Next Big Blind Is Moved To The Worst Position At The Receiving Table, Including Taking A Single Big Blind When Available. Play Halts On Tables 3 Or More Players Short.',
    rulingGuidance:
      'Never Move A Player Directly Into The Small Blind When Balancing. Confirm The Receiving Table Worst Position (Closest To Big Blind) Before Pulling The Next-BB Player.',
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
      'Players Moved From A Broken Table Assume The Full Rights And Responsibilities Of Their Newly Drawn Seat. They May Receive The Big Blind, Small Blind, Or button; The Only Spot They Cannot Be Dealt In Is Between The Small Blind And The Button.',
    rulingGuidance:
      'Draw Seat Cards Publicly Before Moving Stacks. A Broken-Table Player Landing In The Big Blind Posts And Plays Immediately Without Waiting For The Button.',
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
      'Tournament And Satellite Seats Are Randomly Assigned. A Player Who Starts In The Wrong Seat With The Correct Starting Stack Moves To The Correct Assigned Seat With Their Current Total Chip Stack.',
    rulingGuidance:
      'Verify Seat Receipts Immediately When A Wrong Seat Is Discovered. Move The Player With Their Exact Current stack; Do Not Void Completed Hands Unless Collusion Is Suspected.',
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
      'Discarding Non-Tabled Cards Face Down Does Not Automatically Kill them; A Player May Change Their Mind And Table Cards That Remain 100% Identifiable And Retrievable. Cards Are Killed By The Dealer Once Pushed Into The Muck Or Rendered Unidentifiable.',
    rulingGuidance:
      'Ask The Dealer Immediately If The Two Discarded Cards Touched The Muck Or Stayed Clearly Separated. If 100% Identifiable, Retrieve And Table them; If Mixed Into The Muck, The Hand Is Dead.',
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
      'All Cards Must Be Turned Face Up Without Delay Once A Player Is All-In And All Betting Action By All Other Players In The Hand Is Complete. No Player Who Is All-In Or Has Called All Betting Action May Muck Without Tabling.',
    rulingGuidance:
      'Instruct The Dealer To Expose All Remaining Live Hands Before Dealing Any Further Community Cards. Even If A Player Tries To Muck An All-In Call, Retrieve And Table The Hand.',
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
      'Players Not In Possession Of Live Cards At Showdown Lose The Right To Ask To See Any Hand. If There Was A River Bet, Any Caller Who Retained Or Tabled Their Cards Has An Inalienable Right To See The Last Aggressor Hand On Request.',
    rulingGuidance:
      'Honor A Caller Request To See The River Bettor Hand ("The Hand They Paid To See"). All Other Requests By Non-Callers Or When The River Checked Through Are Strictly At Floor Discretion.',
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
      'To Claim Any Part Of A Pot By Playing The Board, A Player Must Table All Of Their Hole Cards Face Up (2 Cards In Holdem, 4 Cards In Omaha). A Player Who Mucks Without Tabling Forfeits Their Share Of The Pot.',
    rulingGuidance:
      'Remind Players Before The Dealer Sweeps The Cards That All Hole Cards Must Be Shown Face Up To Chop Or Win When Playing The Community Board.',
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
      'Odd Chips Are First Broken Down To The Smallest Denomination In Play. In Board Games, The Odd Chip Goes To The First Seat Left Of The Button. In High-Low Split Pots, The Odd Chip Goes To The High Hand.',
    rulingGuidance:
      'Confirm The Smallest Active Chip Denomination On The Table Before Breaking The Pot. Award The Indivisible Remainder To The First Winning Seat Clockwise From The Button.',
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
      'Players Are Entitled To A Pot Count In Pot-Limit Games only; Dealers Do Not Count The Pot In No-Limit Or Limit Games. Pre-Flop, A Short All-In Blind Does Not Reduce The Maximum Pot-Limit Bet. Saying "Pot" In No-Limit Is Not A Valid Bet Size.',
    rulingGuidance:
      'For PLO Pot Calculations Use 3x The Last Bet Plus Trail And Existing Pot. In No-Limit, If A Player Declares "Pot", Bind Them To At Least A Valid Minimum Bet And Warn Against Non-Standard Terms.',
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
      'Players Must Keep Their Highest Denomination Chips Clearly Visible And Identifiable At All Times In Front Or On Top Of Stacks. Floor Personnel Determine Acceptable Stack Counts And Visibility.',
    rulingGuidance:
      'Have The Player Immediately Move High-Denomination Chips To The Front Or Top Of Their Stacks In Clean Stacks Of 20 So Every Seat Can Estimate Stack Sizes Accurately.',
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
      'During A Tournament Color-Up, Odd Chips Below The Next Denomination Are Raced Off Starting From Seat 1 With A Maximum Of One Chip Won Per Player. A Player Cannot Be Eliminated From The Tournament By A Chip Race.',
    rulingGuidance:
      'Verify Exact Total Odd Chips Before Dealing One Card Per Odd Chip Starting At Seat 1. If A Player With Only Odd Chips Loses The Race, Award Them One Chip Of The Lowest Active Denomination.',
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
      'Substantial Action (SA) Is Either: (A) Any 2 Actions In Turn, At Least One Of Which Puts Chips In The Pot (Any 2 Actions Except 2 Checks Or 2 Folds), Or (B) Any Combination Of 3 Actions In Turn (Check, Bet, Raise, Call, Or Fold). Posted Blinds Do Not Count.',
    rulingGuidance:
      'Count Strictly In-Turn Actions After Blinds. Once Substantial Action Occurs, A Misdeal Cannot Be Declared And A Skipped Player Right To Act May Be Forfeited.',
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
      'Once A Reasonable Time Has Elapsed And A Clock Is Called, The Floor Grants 25 Seconds Plus A 5-Second Countdown (30 Seconds Total) To Act. If Time Expires Without Action, The Hand Is Dead If Facing A Bet Or Checked If Not Facing A Bet.',
    rulingGuidance:
      'Confirm The Player Has Had Reasonable Tank Time, Clearly Announce "You Have 25 Seconds Plus A 5-Second Countdown", And Count Down The Final 5 Seconds Aloud To Zero.',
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
      'Tournaments Use A Dead Button Rule. The Button Advances One Seat Each Hand So No Player Skips A blind; If The Small Or Big Blind Busts, The Button Or Small Blind May Occupy An Empty Seat ("Dead Button" Or "Dead Small Blind").',
    rulingGuidance:
      'Always Advance The Big Blind Forward To The Next Active Player First, Then Place The Small Blind And Button Accordingly—Even If The Button Sits On An Empty Seat.',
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
      'Bets Are Made By Verbal Declaration And/Or Pushing Out Chips. If A Player Does Both, Whichever Came First Defines The bet; If Simultaneous, A Clear And Reasonable Verbal Declaration Takes Precedence, Otherwise The Chips Play.',
    rulingGuidance:
      'Determine From The Dealer Whether Speech Or Chip Movement Happened First. If Contradictory And Unclear, Apply The Binding Action That Occurred First Without Giving A Freeroll.',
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
      'Verbal Declarations In Turn Regarding Wagers Are Binding. A Player Who Verbally Declares An Action Out Of Turn May Be Held To That Action If Intervening Action Does Not Change Before Reaching Them.',
    rulingGuidance:
      'Confirm The Dealer Clearly Heard The Verbal Declaration ("Call", "Raise", "All-In", Or A Specific Dollar Amount). Verbal In-Turn Declarations Stand Even Before Chips Cross The Line.',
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
      'A Raise Must Be At Least The Size Of The Largest Prior Full Bet Or Raise Of The Current Street. Putting In 50% Or More Of A Minimum Raise Without Verbal Declaration Requires Completing A Full Minimum raise; Under 50% Is A Call Unless All-In Or Raise Was Declared.',
    rulingGuidance:
      'Calculate The Exact Prior Full Increment (Not Total Bet). Check Whether The Chips Pushed Forward Reach 50% Of That Increment To Determine Mandatory Min-Raise Versus Call.',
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
      'Facing A Bet, Tossing A Single Oversized Chip Silently Is A Call only; Opening With A Single Oversized Chip Is A Bet Of Its Full Value. Pushing Multiple Chips Silently Is A Call If Removing One Chip Leaves Less Than The Call amount; Otherwise The 50% Raise Rule Applies.',
    rulingGuidance:
      'First Verify If The Player Declared "Raise" Before Releasing Chips. For Silent Single Oversized Chip Facing A Bet, Rule A Call. For Multiple Chips, Run The Remove-One-Chip Test.',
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
      'Dealers Must Call String Bets And Raises. Unless The Player Verbally Declares The Raise Or Full Amount Beforehand, All Chips Must Be Released In A Single Forward Motion Without Returning To The Stack For More.',
    rulingGuidance:
      'If No Prior Verbal Declaration Was Made, Keep Only The First Forward Motion (Call Or Min-Raise If 50%+) And Return The Secondary Stack To The Player.',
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
      'Action Out Of Turn (OOT) Is Subject To Penalty And Is Binding If The Action To The OOT Player Does Not Change. Checking, Calling, Or Folding Does Not Change Action. If A Skipped Player Bets Or Raises, OOT Chips Are Returned And All Options Reopen.',
    rulingGuidance:
      'Pause Play Immediately And Return Action To The Skipped Player. If They Check, Call, Or Fold, Enforce The OOT Action. If They Bet Or Raise, Return The OOT Chips And Let The Player Act Freely.',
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
      'Poker Is A Game Of Alert, Continuous Observation. Callers Are Responsible For Verifying The Exact Bet Amount Before Calling. Even If Given An Inaccurate Count By A Dealer Or Player, Pushing Chips Forward Accepts The True Wager Or All-In Amount.',
    rulingGuidance:
      'Confirm The True Counted Wager. Unless Gross Dealer Error Warrants A Rule 1 Fairness Adjustment Before Cards Are Turned, Uphold Accepted Action For The Actual Stack Or Bet Amount.',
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
      'Misdeals Include Two Or More Boxed Cards On The Initial Deal, First Card Dealt To The Wrong Seat, Cards Dealt To An Ineligible Seat, Or A Live Seat Skipped Before Substantial Action. Once Substantial Action Occurs, A Misdeal Cannot Be Called.',
    rulingGuidance:
      'Verify Immediately Whether Substantial Action Has Occurred. Before SA, Redeal The Hand From The Same button; After SA, The Hand Must Play To Completion.',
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
      'If The Flop Contains 4 Cards Instead Of 3, Whether Exposed Or Face Down, The Dealer Must Scramble All 4 Cards Face Down. A Floor Supervisor Randomly Selects One Card To Serve As The Next Burn Card, And The Remaining 3 Cards Become The Flop.',
    rulingGuidance:
      'Do Not Let The Dealer Push A Card Back Into The Stub. Scramble All 4 Flop Cards Face Down, Pick 1 Randomly As The Turn Burn Card (No Additional Burn Before Turn), And Spread The Remaining 3.',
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
      'A Player Exposing Their Own Live Cards With Action Pending May Receive A Penalty But Keeps A Live Hand. On The Initial Flop-Game Deal, Exposing The 1st Or 2nd Card Dealt (Or Any Two Cards) Is A misdeal; Any Other Single Exposed Card Is Replaced After The Deal And Becomes The Burn Card.',
    rulingGuidance:
      'For A Single Dealer-Exposed Card (3rd Card Or Later), Complete The Deal, Give That Seat The Top Card Of The Deck, And Show The Exposed Card To The Table As The Flop Burn Card.',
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
      'Players, Whether In The Hand Or Not, May Never Disclose Live Or Folded Cards, Advise Or Criticize Play During A Hand, Or Read An Untabled Hand. One Player To A Hand Is Strictly Enforced At All Times.',
    rulingGuidance:
      'Stop Table Talk Immediately During Multiway Or Heads-Up Action. Issue A Warning On First Minor Infraction And Escalate To A Missed-Hand Or Orbit Penalty For Coaching Or Card Disclosure.',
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
      'Poker Is An Individual Game. Soft Play (Intentionally Checking Down Or Avoiding Bets To Favor Another Player), Chip Dumping, Or Sharing Hole-Card Information Is Strictly Prohibited And Warrants Severe Penalties Up To Disqualification.',
    rulingGuidance:
      'Document Seats, Hand History, And Witnesses In The Incident Log. Separate Suspected Players In Cash Games Or Assess Immediate Tournament Penalties/DQ After Review.',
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
      'Floor Personnel May Issue Verbal Warnings, Missed-Hand Penalties, Missed-Orbit Penalties, Or Disqualification For Abuse, Stalling, Etiquette Breaches, Or Rule Violations. Penalized Players Must Step Away From The Table While Blinds And Antes Continue To Be Posted.',
    rulingGuidance:
      'Penalties Need Not Be Imposed In Strict Sequential Order For Severe Abuse Or Cheating. Log Any Orbit Penalty, Suspension, Or DQ In The Incident Log With Staff Witness Names.',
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
      'A Live Straddle (Standard 2x Big Blind) Is An Optional Blind Raise Posted In Turn Under The Gun (Or Button/Mississippi Where Permitted By House Stakes Rules) Before Cards Are Dealt, Granting Last Pre-Flop Action And Reopening Betting.',
    rulingGuidance:
      'Verify Straddle Chips Were Placed Before The First Card Left The Deck. Confirm House Policy On Mississippi Or Button Straddles And Whether Re-Straddles Are Capped.',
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
      'When Action Folds Around To The Small Blind In A Live Cash Game, The Small Blind And Big Blind May Mutually Agree To Chop And Take Back Their Blinds With No Flop, Subject To House Promotion And Jackpot Drop Policies.',
    rulingGuidance:
      'Both Blinds Must Agree Voluntarily Without Looking At Or Exposing Cards To Negotiate The Chop. Consistency Is Encouraged So Players Do Not Selectively Chop Only Weak Holdings.',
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
      'When Multiple Cash Tables Of The Same Game And Stakes Operate, The Newer Table Is Designated Must-Move To Keep The Main Game Full. Players Transfer In List Order When Seats Open In The Main Game.',
    rulingGuidance:
      'A Player Called To Move From A Must-Move Table Must Transfer Promptly With Their Full Stack. Declining The Mandatory Move Forfeits The Must-Move Seat And Places The Player At The Bottom Of The Waitlist.',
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
      'Cash Games Enforce Strict Table Stakes: Only Chips On The Table At The Start Of A Hand Play, And Players May Never Remove Chips From Play ("Going South" Or Ratholing) While Staying In The Game Or Returning Within The Room Lock Window.',
    rulingGuidance:
      'If A Player Pockets Chips Or Attempts To Re-Enter The Same Stake Short Within The Room Lock Period (Typically 1-2 Hours), Require Them To Put Their Full Prior Stack Back In Play.',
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
