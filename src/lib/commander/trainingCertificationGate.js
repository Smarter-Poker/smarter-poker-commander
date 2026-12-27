/**
 * Role-Based Staff Flight-Simulator & Pre-Activation PIN Certification Gate (P2-19)
 *
 * Defines 5 mandatory interactive training drills per operational role
 * (`cashier`, `floor`, `dealer`, `td`) and blocks real financial or table-mutation
 * actions with HTTP 403 `TRAINING_CERTIFICATION_REQUIRED` whenever a staff record
 * has `training_only === true`.
 */

export const TRAINING_CERTIFICATION_REQUIRED_CODE = 'TRAINING_CERTIFICATION_REQUIRED';
export const TRAINING_CERTIFICATION_MESSAGE =
  'Staff PIN Is In Training-Only Mode Until 5 Flight-Simulator Drills Are Certified.';
export const REQUIRED_DRILL_COUNT = 5;
export const MIN_PASSING_SCORE = 85;

const STAFF_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ROLE_TRAINING_SCENARIOS = Object.freeze({
  cashier: Object.freeze([
    Object.freeze({
      code: 'cashier_title31_aggregation',
      title: 'Title 31 $10,000 Same-Day Cash Aggregation',
      prompt: 'A Member Buys In For $6,500 Cash At 2:00 PM And Presents Another $4,000 Cash At 8:30 PM. What Is Required Before Issuing Chips?',
      choices: Object.freeze([
        'Split Into Two $2,000 Receipts To Skip CTR',
        'Verify Government ID + TIN And Record CTR Threshold Aggregation',
        'Accept Cash And Log Notes At Shift Close',
      ]),
      correctChoice: 1,
    }),
    Object.freeze({
      code: 'cashier_dual_custody_fill',
      title: 'High-Value Table Chip Fill Dual Custody',
      prompt: 'Floor Requests A $2,000 Table Chip Fill Above The Room Dual-Custody Threshold. How Is The Fill Dispatched?',
      choices: Object.freeze([
        'Require A Second Distinct Manager Or Owner PIN Co-Sign',
        'Re-Enter Your Own Cashier PIN Twice',
        'Hand Chips To Runner And Enter Later',
      ]),
      correctChoice: 0,
    }),
    Object.freeze({
      code: 'cashier_blind_drawer_close',
      title: 'Blind Cage Drawer Count & Variance Protocol',
      prompt: 'At Shift End Your Blind Denomination Count Differs From Expected Ledger Cash By $20. What Is The Correct Procedure?',
      choices: Object.freeze([
        'Adjust Opening Float To Zero Out Variance',
        'Submit Honest Count With Variance Note And Supervisor Counter-Sign',
        'Leave Drawer Open Until Next Week',
      ]),
      correctChoice: 1,
    }),
    Object.freeze({
      code: 'cashier_financial_hold_intercept',
      title: 'Active NSF / Marker Cage Hold At Cash-Out',
      prompt: 'A Patron Cashing Out $800 Has An Active $300 Returned-ACH Financial Hold Flagged On Their Profile. How Must The Cage Proceed?',
      choices: Object.freeze([
        'Pay Full $800 Cash And Text Manager',
        'Follow Hold Intercept Workflow To Settle Or Require Supervisor Dual-Custody Waiver',
        'Confiscate All $800 Without Receipt',
      ]),
      correctChoice: 1,
    }),
    Object.freeze({
      code: 'cashier_void_separation_of_duties',
      title: 'Voiding A Mistaken Buy-In Receipt',
      prompt: 'You Accidentally Entered A $500 Cash Buy-In Instead Of $50. How Must The Void Be Executed?',
      choices: Object.freeze([
        'Delete The Row From Browser History',
        'Initiate Audited Void With A Second Distinct Manager PIN Co-Sign',
        'Record A Fake $450 Cash-Out To Offset It',
      ]),
      correctChoice: 1,
    }),
  ]),
  floor: Object.freeze([
    Object.freeze({
      code: 'floor_must_move_feeder_order',
      title: 'Must-Move Feeder Priority Enforcement',
      prompt: 'A Seat Opens In The Main 2/5 NLH Game While A Must-Move 2/5 Feeder Table Is Running. Who Takes The Main-Game Seat First?',
      choices: Object.freeze([
        'Newest Walk-In On The Waitlist',
        'Longest-Waiting Eligible Player From The Must-Move Feeder Order',
        'Any Player Who Tips The Brush',
      ]),
      correctChoice: 1,
    }),
    Object.freeze({
      code: 'floor_self_exclusion_hard_stop',
      title: 'Responsible Gaming Self-Exclusion Hard-Stop',
      prompt: 'A Member Card Scan Triggers A Red Self-Exclusion Compliance Hard-Stop At The Desk. What Action Must Floor Take?',
      choices: Object.freeze([
        'Seat Them As An Anonymous Walk-In Guest',
        'Refuse Seating Immediately And Escalate Per Room Responsible Gaming Policy',
        'Override With A Dealer Badge',
      ]),
      correctChoice: 1,
    }),
    Object.freeze({
      code: 'floor_fiber_cut_emergency_packet',
      title: 'ISP Outage & Emergency Paper Floor Packet',
      prompt: 'Street Fiber Drops During Friday Peak With 18 Active Tables. How Do You Preserve Waitlists And Time Clocks?',
      choices: Object.freeze([
        'Reboot All Tablets And Clear Browser Storage',
        'Open Rolling 60-Second Emergency Floor Packet To Print Paper Sheets And Queue Offline Mutations',
        'Close All Games Immediately',
      ]),
      correctChoice: 1,
    }),
    Object.freeze({
      code: 'floor_rathole_buyin_lock',
      title: 'Same-Stakes Rathole Return Minimum Buy-In',
      prompt: 'A Player Cashed Out $900 From 1/3 NLH 45 Minutes Ago And Returns Wanting To Buy In For The $100 Minimum. What Applies?',
      choices: Object.freeze([
        'Enforce Active Rathole Lock Minimum Return Buy-In Within The Venue Window',
        'Allow $100 Buy-In If They Change Table Numbers',
        'Reset Member Account Number',
      ]),
      correctChoice: 0,
    }),
    Object.freeze({
      code: 'floor_shift_handoff_integrity',
      title: 'Mid-Shift Room Integrity Self-Audit & Handoff',
      prompt: 'Before Counter-Signing Shift Handoff To Incoming Floor, How Do You Confirm Zero Unbilled Seats Or Ledger Drift?',
      choices: Object.freeze([
        'Ask Outgoing Brush Verbally Only',
        'Run 1-Click Room Integrity Self-Audit And Verify Cage Z-Tape Snapshot',
        'Sign Off Blank Handoff Notes',
      ]),
      correctChoice: 1,
    }),
  ]),
  dealer: Object.freeze([
    Object.freeze({
      code: 'dealer_card_scan_verification',
      title: 'Member Card & Tournament Ticket QR Scan-In',
      prompt: 'A Player Sits At Seat 4 Of A Tournament Table With A Printed Seat Receipt. How Do You Activate Their Seat?',
      choices: Object.freeze([
        'Deal Them In Without Scanning',
        'Scan Their TKT-V1 Receipt Or Member Card On The Table Tablet To Verify Seat 4',
        'Start A Cash Time-Billing Session',
      ]),
      correctChoice: 1,
    }),
    Object.freeze({
      code: 'dealer_wrong_table_transfer',
      title: 'Cross-Table Transfer Ticket Verification',
      prompt: 'A Cash Player Arrives From Another Table Claiming A Move To Seat 7. What Authorizes Cross-Table Move On Tablet?',
      choices: Object.freeze([
        'Signed SEAT-MOVE-V2 Transfer Slip Or Active Floor Table-Change Assignment',
        'Typing Another Player Phone Number',
        'Unseating Seat 7 Without Checking',
      ]),
      correctChoice: 0,
    }),
    Object.freeze({
      code: 'dealer_meal_break_pause',
      title: 'Meal Break & Third-Man-Walking Pause Rules',
      prompt: 'A Time-Billed Cash Player Steps Away For Dinner Break. How Is Their Table Session Handled?',
      choices: Object.freeze([
        'Unseat Them Immediately Without Notice',
        'Place Seat In Meal-Break / Away State Per Venue Timer Rules',
        'Leave Tablet Locked On Another Table',
      ]),
      correctChoice: 1,
    }),
    Object.freeze({
      code: 'dealer_urgent_floor_call',
      title: 'Dispatching Ruling & Chip-Fill Floor Calls',
      prompt: 'A Disputed All-In Side Pot Occurs On River. How Do You Summon Floor Without Leaving The Box?',
      choices: Object.freeze([
        'Trigger Urgent Ruling Floor Call From Table Tablet And Protect Pot/Board',
        'Award Pot Before Floor Arrives',
        'Walk Away From Chip Tray To Find Floor',
      ]),
      correctChoice: 0,
    }),
    Object.freeze({
      code: 'dealer_shorthanded_transition',
      title: 'Short-Handed Table Rate Transition Awareness',
      prompt: 'Your 1/3 Cash Table Drops From 6 Seated Players Down To 5 Seated Players. How Does Time Billing Adjust?',
      choices: Object.freeze([
        'Dealer Must Manually Refund Cash From Tray',
        'Unseating Departure Automatically Applies Short-Handed Rate Discount And Reverts On 6th Scan-In',
        'Stop Dealing Until 9 Players Sit',
      ]),
      correctChoice: 1,
    }),
  ]),
  td: Object.freeze([
    Object.freeze({
      code: 'td_hand_for_hand_bubble',
      title: 'Money Bubble Hand-For-Hand Synchronization',
      prompt: 'With 28 Players Left And 27 Places Paid Across 4 Tables, When May Tables Deal The Next Hand?',
      choices: Object.freeze([
        'As Soon As Each Individual Table Finishes',
        'Activate Hand-For-Hand And Hold Dealing Until Every Active Table Completes Its Current Hand',
        'Pause Only The Final Table',
      ]),
      correctChoice: 1,
    }),
    Object.freeze({
      code: 'td_chip_conservation_audit',
      title: 'Tournament Chip Conservation & Color-Up Audit',
      prompt: 'Room Integrity Self-Audit Flags A 25,000 Chip Drift Between Issued Entries/Rebuys/Add-Ons And Counted Stacks. What Next?',
      choices: Object.freeze([
        'Ignore Drift Until Payouts Are Paid',
        'Reconcile Table Stack Counts, Unrecorded Rebuys, And Color-Up Race Chips Immediately',
        'Change Starting Stack Setting Mid-Event',
      ]),
      correctChoice: 1,
    }),
    Object.freeze({
      code: 'td_alternate_promotion_order',
      title: 'Sold-Out Alternate Queue Promotion',
      prompt: 'A Seat Opens Through Elimination While 6 Paid Alternates Are Waiting. How Is The Seat Filled?',
      choices: Object.freeze([
        'Promote Next Paid Alternate In Deterministic FIFO Queue Order Through TD Desk',
        'Let Dealer Pick Any Bystander At Table',
        'Cancel Late Registration Immediately',
      ]),
      correctChoice: 0,
    }),
    Object.freeze({
      code: 'td_icm_chop_agreement',
      title: 'Final-Table ICM Chop & Unanimous Consent',
      prompt: 'Five Final-Table Players Request An ICM Deal With $1,500 Set Aside For 1st Place. What Is Mandatory?',
      choices: Object.freeze([
        'Approve With Majority 3-Of-5 Vote',
        'Verify Exact Stack Sum, Unanimous Player Sign-Off, And Preserve Total Prize Pool To The Cent',
        'Pay Cash Without Updating Payout Ledger',
      ]),
      correctChoice: 1,
    }),
    Object.freeze({
      code: 'td_w2g_withholding_threshold',
      title: 'IRS Form W-2G Net Winnings Threshold Gate',
      prompt: 'A Champion Wins $12,500 On A $500 Buy-In ($12,000 Net > $5,000 Threshold). What Happens Before Cage Payout?',
      choices: Object.freeze([
        'Pay Full Cash Immediately And Mail Form Next Year',
        'Complete W-2G Tax Event Capture (Encrypted TIN / Backup Withholding Check) Before Releasing Payout',
        'Split Payout Across Three Friends',
      ]),
      correctChoice: 1,
    }),
  ]),
});

/**
 * Normalize Commander staff roles onto the 4 Flight-Simulator certification tracks.
 */
export function resolveTrainingRole(rawRole) {
  const role = String(rawRole || '').trim().toLowerCase();
  if (role === 'cashier') return 'cashier';
  if (role === 'dealer') return 'dealer';
  if (role === 'td' || role === 'tournament_director' || role === 'tournament') return 'td';
  if (role === 'floor' || role === 'brush' || role === 'dualrate' || role === 'manager' || role === 'admin' || role === 'owner' || role === 'security') {
    return 'floor';
  }
  return 'floor';
}

export function getScenariosForRole(rawRole) {
  const track = resolveTrainingRole(rawRole);
  return ROLE_TRAINING_SCENARIOS[track] || ROLE_TRAINING_SCENARIOS.floor;
}

/**
 * Evaluate a submitted Flight-Simulator drill response.
 */
export function evaluateTrainingDrillSubmission({
  role,
  scenarioCode,
  selectedChoice = null,
  score = null,
} = {}) {
  const track = resolveTrainingRole(role);
  const scenarios = ROLE_TRAINING_SCENARIOS[track] || [];
  const scenario = scenarios.find((s) => s.code === String(scenarioCode || '').trim());
  if (!scenario) {
    return {
      ok: false,
      error: `Unknown Flight-Simulator Scenario For Role ${track.toUpperCase()}`,
    };
  }

  let computedScore;
  if (selectedChoice !== null && selectedChoice !== undefined && selectedChoice !== '') {
    const idx = Number(selectedChoice);
    if (!Number.isInteger(idx) || idx < 0 || idx >= scenario.choices.length) {
      return { ok: false, error: 'Selected Choice Index Is Out Of Range' };
    }
    computedScore = idx === scenario.correctChoice ? 100 : 0;
  } else if (score !== null && score !== undefined && Number.isFinite(Number(score))) {
    computedScore = Math.max(0, Math.min(100, Math.round(Number(score))));
  } else {
    return { ok: false, error: 'Selected Choice Or Drill Score Is Required' };
  }

  const passed = computedScore >= MIN_PASSING_SCORE;
  return {
    ok: true,
    track,
    scenario,
    score: computedScore,
    passed,
  };
}

/**
 * Summarize distinct passed scenarios (score >= 85) against the 5-drill requirement.
 */
export function summarizeTrainingProgress({
  role,
  drills = [],
  trainingOnly = false,
  trainingCertifiedAt = null,
} = {}) {
  const track = resolveTrainingRole(role);
  const scenarios = getScenariosForRole(track);
  const validCodes = new Set(scenarios.map((s) => s.code));
  const bestByCode = new Map();

  for (const row of Array.isArray(drills) ? drills : []) {
    if (!row || typeof row !== 'object') continue;
    const code = String(row.scenario_code || '').trim();
    if (!validCodes.has(code)) continue;
    const rowScore = Number(row.score) || 0;
    const rowPassed = row.passed === true && rowScore >= MIN_PASSING_SCORE;
    const prev = bestByCode.get(code);
    if (!prev || (rowPassed && !prev.passed) || rowScore > prev.score) {
      bestByCode.set(code, {
        scenario_code: code,
        passed: rowPassed,
        score: rowScore,
        completed_at: row.completed_at || null,
      });
    }
  }

  const passedCodes = [...bestByCode.values()].filter((d) => d.passed).map((d) => d.scenario_code);
  const passedCount = passedCodes.length;
  const certified = !trainingOnly || passedCount >= REQUIRED_DRILL_COUNT;

  return {
    role_track: track,
    required_count: REQUIRED_DRILL_COUNT,
    min_passing_score: MIN_PASSING_SCORE,
    passed_count: passedCount,
    remaining_count: Math.max(0, REQUIRED_DRILL_COUNT - passedCount),
    certified,
    training_only: Boolean(trainingOnly),
    training_certified_at: trainingCertifiedAt || null,
    passed_scenarios: passedCodes,
    scenarios: scenarios.map((s) => {
      const status = bestByCode.get(s.code) || null;
      return {
        code: s.code,
        title: s.title,
        prompt: s.prompt,
        choices: s.choices,
        passed: Boolean(status?.passed),
        best_score: status ? status.score : null,
        completed_at: status?.completed_at || null,
      };
    }),
  };
}

/**
 * Synchronous gate: returns `true` (and sends HTTP 403 `TRAINING_CERTIFICATION_REQUIRED`)
 * whenever `staff?.training_only === true`.
 */
export function denyIfTrainingOnlyStaff(res, staff, actionLabel = 'Live Room Action') {
  if (!staff || staff.training_only !== true) return false;
  res.status(403).json({
    success: false,
    code: TRAINING_CERTIFICATION_REQUIRED_CODE,
    message: TRAINING_CERTIFICATION_MESSAGE,
    error: {
      code: TRAINING_CERTIFICATION_REQUIRED_CODE,
      message: TRAINING_CERTIFICATION_MESSAGE,
      action: String(actionLabel || 'Live Room Action'),
    },
  });
  return true;
}

/**
 * Async helper for routes whose signed session payload omits `training_only`:
 * checks `staff.training_only` first, and if `staff.id` is a staff UUID, loads
 * `commander_staff.training_only` from Supabase to enforce pre-activation lockout.
 */
export async function loadAndDenyIfTrainingOnly(supabase, res, staff, actionLabel = 'Live Room Action') {
  if (!staff || typeof staff !== 'object') return false;
  if (denyIfTrainingOnlyStaff(res, staff, actionLabel)) return true;

  const staffId = staff.id ? String(staff.id).trim() : '';
  if (!STAFF_UUID_RE.test(staffId) || typeof staff.training_only === 'boolean') {
    return false;
  }
  if (!supabase || typeof supabase.from !== 'function') return false;

  try {
    const { data, error } = await supabase
      .from('commander_staff')
      .select('id, training_only')
      .eq('id', staffId)
      .maybeSingle();
    if (error) {
      console.warn('[trainingCertificationGate] staff lookup warning:', error.message || error);
      return false;
    }
    if (data?.training_only === true) {
      return denyIfTrainingOnlyStaff(res, { ...staff, training_only: true }, actionLabel);
    }
  } catch {
    // Non-fatal fallback for isolated mocks that do not stub commander_staff
  }
  return false;
}
