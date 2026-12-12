/**
 * Tournament Templates — 12 Industry-Standard Modern Live Poker Structures
 * Built on Big Blind Ante (BBA, ante === big_blind), authentic TDA blind escalations
 * through 20–26 levels, and explicit Color-Up break checkpoints.
 * Used by Tournament Settings, TD Control Center, and CreateTournamentModal.
 */

export const TDA_BLIND_PROGRESSION = [
    [50, 100],
    [100, 100],
    [100, 200],
    [150, 300],
    [200, 400],
    [250, 500],
    [300, 600],
    [400, 800],
    [500, 1000],
    [600, 1200],
    [800, 1600],
    [1000, 2000],
    [1500, 3000],
    [2000, 4000],
    [2500, 5000],
    [3000, 6000],
    [4000, 8000],
    [5000, 10000],
    [6000, 12000],
    [8000, 16000],
    [10000, 20000],
    [15000, 30000],
    [20000, 40000],
    [25000, 50000],
    [30000, 60000],
    [40000, 80000],
    [50000, 100000],
    [75000, 150000],
    [100000, 200000],
    [150000, 300000],
    [200000, 400000],
    [250000, 500000],
    [300000, 600000],
    [400000, 800000],
    [500000, 1000000],
];

/**
 * Helper to construct a clean Big Blind Ante (BBA) blind structure array.
 * Each entry in `rows` is either:
 *   [sb, bb, duration]                 -> play level with ante = bb (or 0 when before bbaStartLevel)
 *   [sb, bb, duration, explicitAnte]   -> play level with explicit ante
 *   { is_break: true, duration, label, color_up? }
 */
function buildBbaStructure(rows, bbaStartLevel = 1) {
    let levelNum = 0;
    return rows.map((row) => {
        if (!Array.isArray(row)) {
            return {
                is_break: true,
                duration: row.duration || 10,
                label: row.label || 'Break',
                ...(row.color_up ? { color_up: row.color_up } : {}),
            };
        }
        levelNum += 1;
        const [sb, bb, duration, explicitAnte] = row;
        const ante = explicitAnte !== undefined
            ? explicitAnte
            : (levelNum >= bbaStartLevel ? bb : 0);
        return {
            level: levelNum,
            small_blind: sb,
            big_blind: bb,
            ante,
            duration,
        };
    });
}

// ═══════════════════════════════════════════════
// TEMPLATE 1: Daily Deepstack (24 Levels, BBA)
// $150+$30 | 25,000 chips (250 BB) | 20-min levels
// ═══════════════════════════════════════════════
const DAILY_DEEPSTACK_BLINDS = buildBbaStructure([
    [100, 100, 20],
    [100, 200, 20],
    [200, 400, 20],
    { is_break: true, duration: 10, label: 'Break' },
    [300, 600, 20],
    [400, 800, 20],
    [500, 1000, 20],
    { is_break: true, duration: 15, label: 'Break + Color Up 100s', color_up: 100 },
    [600, 1200, 20],
    [800, 1600, 20],
    [1000, 2000, 20],
    [1500, 3000, 20],
    { is_break: true, duration: 15, label: 'Break + Color Up 500s', color_up: 500 },
    [2000, 4000, 20],
    [2500, 5000, 20],
    [3000, 6000, 20],
    [4000, 8000, 15],
    { is_break: true, duration: 10, label: 'Break + Color Up 1Ks', color_up: 1000 },
    [5000, 10000, 15],
    [6000, 12000, 15],
    [8000, 16000, 15],
    [10000, 20000, 15],
    { is_break: true, duration: 10, label: 'Break' },
    [15000, 30000, 15],
    [20000, 40000, 15],
    [25000, 50000, 15],
    [50000, 100000, 15],
    [75000, 150000, 15],
    [100000, 200000, 15],
]);

// ═══════════════════════════════════════════════
// TEMPLATE 2: Nightly Turbo (22 Levels, BBA)
// $80+$15 | 15,000 chips (150 BB) | 12-min levels
// ═══════════════════════════════════════════════
const NIGHTLY_TURBO_BLINDS = buildBbaStructure([
    [100, 100, 12],
    [100, 200, 12],
    [200, 400, 12],
    [300, 600, 12],
    { is_break: true, duration: 10, label: 'Break' },
    [400, 800, 12],
    [500, 1000, 12],
    [600, 1200, 12],
    [800, 1600, 12],
    { is_break: true, duration: 10, label: 'Break + Color Up 100s', color_up: 100 },
    [1000, 2000, 12],
    [1500, 3000, 12],
    [2000, 4000, 10],
    [2500, 5000, 10],
    { is_break: true, duration: 10, label: 'Break + Color Up 500s', color_up: 500 },
    [3000, 6000, 10],
    [4000, 8000, 10],
    [5000, 10000, 10],
    [6000, 12000, 10],
    { is_break: true, duration: 10, label: 'Break + Color Up 1Ks', color_up: 1000 },
    [8000, 16000, 10],
    [10000, 20000, 10],
    [15000, 30000, 10],
    [20000, 40000, 10],
    [30000, 60000, 10],
    [40000, 80000, 10],
]);

// ═══════════════════════════════════════════════
// TEMPLATE 3: Weekend Major (26 Levels, BBA)
// $300+$50 | 30,000 chips (300 BB) | 30-min levels
// ═══════════════════════════════════════════════
const WEEKEND_MAJOR_BLINDS = buildBbaStructure([
    [100, 100, 30],
    [100, 200, 30],
    [200, 400, 30],
    { is_break: true, duration: 15, label: 'Break' },
    [300, 600, 30],
    [400, 800, 30],
    [500, 1000, 30],
    { is_break: true, duration: 20, label: 'Dinner Break + Color Up 100s', color_up: 100 },
    [600, 1200, 30],
    [800, 1600, 30],
    [1000, 2000, 25],
    [1500, 3000, 25],
    { is_break: true, duration: 15, label: 'Break + Color Up 500s', color_up: 500 },
    [2000, 4000, 25],
    [2500, 5000, 25],
    [3000, 6000, 25],
    [4000, 8000, 25],
    { is_break: true, duration: 15, label: 'Break + Color Up 1Ks', color_up: 1000 },
    [5000, 10000, 20],
    [6000, 12000, 20],
    [8000, 16000, 20],
    [10000, 20000, 20],
    { is_break: true, duration: 10, label: 'Break' },
    [15000, 30000, 20],
    [20000, 40000, 20],
    [25000, 50000, 20],
    [40000, 80000, 20],
    [50000, 100000, 20],
    [100000, 200000, 20],
    [150000, 300000, 20],
    [200000, 400000, 20],
]);

// ═══════════════════════════════════════════════
// TEMPLATE 4: Bounty Hunter (22 Levels, BBA)
// $100+$20 + $50 bounty | 20,000 chips | 15-min levels
// ═══════════════════════════════════════════════
const BOUNTY_HUNTER_BLINDS = buildBbaStructure([
    [100, 100, 15],
    [100, 200, 15],
    [200, 400, 15],
    { is_break: true, duration: 10, label: 'Break' },
    [300, 600, 15],
    [400, 800, 15],
    [500, 1000, 15],
    [600, 1200, 15],
    { is_break: true, duration: 15, label: 'Break + Color Up 100s', color_up: 100 },
    [800, 1600, 15],
    [1000, 2000, 15],
    [1500, 3000, 15],
    [2000, 4000, 15],
    { is_break: true, duration: 10, label: 'Break + Color Up 500s', color_up: 500 },
    [2500, 5000, 12],
    [3000, 6000, 12],
    [4000, 8000, 12],
    [5000, 10000, 12],
    { is_break: true, duration: 10, label: 'Break + Color Up 1Ks', color_up: 1000 },
    [8000, 16000, 12],
    [10000, 20000, 12],
    [15000, 30000, 12],
    [20000, 40000, 12],
    [30000, 60000, 12],
    [40000, 80000, 12],
    [50000, 100000, 12],
]);

// ═══════════════════════════════════════════════
// TEMPLATE 5: Rebuy Madness (22 Levels, BBA)
// $60+$10 | 10,000 chips | Rebuys L1-6 + Add-On
// ═══════════════════════════════════════════════
const REBUY_MADNESS_BLINDS = buildBbaStructure([
    [100, 100, 15],
    [100, 200, 15],
    [200, 400, 15],
    { is_break: true, duration: 10, label: 'Break' },
    [300, 600, 15],
    { is_break: true, duration: 15, label: 'Add-On Break + Color Up 100s', color_up: 100 },
    [400, 800, 15],
    [500, 1000, 15],
    [600, 1200, 15],
    [800, 1600, 15],
    { is_break: true, duration: 10, label: 'Break + Color Up 500s', color_up: 500 },
    [1000, 2000, 12],
    [1500, 3000, 12],
    [2000, 4000, 12],
    [2500, 5000, 12],
    { is_break: true, duration: 10, label: 'Break + Color Up 1Ks', color_up: 1000 },
    [3000, 6000, 12],
    [4000, 8000, 12],
    [5000, 10000, 12],
    [8000, 16000, 10],
    [10000, 20000, 10],
    [15000, 30000, 10],
    [20000, 40000, 10],
    [40000, 80000, 10],
    [50000, 100000, 10],
    [75000, 150000, 10],
]);

// ═══════════════════════════════════════════════
// TEMPLATE 6: Satellite Qualifier (20 Levels, BBA)
// $60+$15 | 10,000 chips | 10-min levels
// ═══════════════════════════════════════════════
const SATELLITE_QUALIFIER_BLINDS = buildBbaStructure([
    [100, 100, 10],
    [100, 200, 10],
    [200, 400, 10],
    [300, 600, 10],
    { is_break: true, duration: 10, label: 'Break' },
    [400, 800, 10],
    [500, 1000, 10],
    [600, 1200, 10],
    [800, 1600, 10],
    { is_break: true, duration: 10, label: 'Break + Color Up 100s', color_up: 100 },
    [1000, 2000, 10],
    [1500, 3000, 10],
    [2000, 4000, 10],
    [2500, 5000, 10],
    { is_break: true, duration: 10, label: 'Break + Color Up 500s', color_up: 500 },
    [3000, 6000, 8],
    [4000, 8000, 8],
    [5000, 10000, 8],
    [8000, 16000, 8],
    [10000, 20000, 8],
    [15000, 30000, 8],
    [20000, 40000, 8],
    [25000, 50000, 8],
]);

// ═══════════════════════════════════════════════
// TEMPLATE 7: Progressive Knockout (PKO) (24 Levels, BBA)
// $200+$30 ($100 PKO) | 20,000 chips | 20-min levels
// ═══════════════════════════════════════════════
const PKO_BLINDS = buildBbaStructure([
    [100, 100, 20],
    [100, 200, 20],
    [200, 400, 20],
    { is_break: true, duration: 10, label: 'Break' },
    [300, 600, 20],
    [400, 800, 20],
    [500, 1000, 20],
    { is_break: true, duration: 15, label: 'Break + Color Up 100s', color_up: 100 },
    [600, 1200, 20],
    [800, 1600, 20],
    [1000, 2000, 20],
    [1500, 3000, 20],
    { is_break: true, duration: 15, label: 'Break + Color Up 500s', color_up: 500 },
    [2000, 4000, 15],
    [2500, 5000, 15],
    [3000, 6000, 15],
    [4000, 8000, 15],
    { is_break: true, duration: 10, label: 'Break + Color Up 1Ks', color_up: 1000 },
    [5000, 10000, 15],
    [6000, 12000, 15],
    [8000, 16000, 15],
    [10000, 20000, 15],
    { is_break: true, duration: 10, label: 'Break' },
    [15000, 30000, 15],
    [20000, 40000, 15],
    [25000, 50000, 15],
    [50000, 100000, 15],
    [75000, 150000, 15],
    [100000, 200000, 15],
]);

// ═══════════════════════════════════════════════
// TEMPLATE 8: Mystery Bounty (24 Levels, BBA)
// $250+$50 ($100 Mystery Pool) | 25,000 chips | 20-min levels
// ═══════════════════════════════════════════════
const MYSTERY_BOUNTY_BLINDS = buildBbaStructure([
    [100, 100, 20],
    [100, 200, 20],
    [200, 400, 20],
    { is_break: true, duration: 10, label: 'Break' },
    [300, 600, 20],
    [400, 800, 20],
    [500, 1000, 20],
    { is_break: true, duration: 15, label: 'Break + Color Up 100s (Late Reg Ends)', color_up: 100 },
    [600, 1200, 20],
    [800, 1600, 20],
    [1000, 2000, 20],
    [1500, 3000, 20],
    { is_break: true, duration: 15, label: 'Break + Color Up 500s (Mystery Envelopes Active)', color_up: 500 },
    [2000, 4000, 20],
    [2500, 5000, 20],
    [3000, 6000, 20],
    [4000, 8000, 15],
    { is_break: true, duration: 10, label: 'Break + Color Up 1Ks', color_up: 1000 },
    [5000, 10000, 15],
    [6000, 12000, 15],
    [8000, 16000, 15],
    [10000, 20000, 15],
    { is_break: true, duration: 10, label: 'Break' },
    [15000, 30000, 15],
    [20000, 40000, 15],
    [25000, 50000, 15],
    [50000, 100000, 15],
    [75000, 150000, 15],
    [100000, 200000, 15],
]);

// ═══════════════════════════════════════════════
// TEMPLATE 9: Hyper-Turbo Shootout (20 Levels, BBA)
// $60+$15 | 15,000 chips | 8-min levels
// ═══════════════════════════════════════════════
const HYPER_TURBO_BLINDS = buildBbaStructure([
    [100, 200, 8],
    [200, 400, 8],
    [300, 600, 8],
    [400, 800, 8],
    [500, 1000, 8],
    { is_break: true, duration: 5, label: 'Break + Color Up 100s', color_up: 100 },
    [600, 1200, 8],
    [800, 1600, 8],
    [1000, 2000, 8],
    [1500, 3000, 8],
    [2000, 4000, 8],
    { is_break: true, duration: 5, label: 'Break + Color Up 500s', color_up: 500 },
    [3000, 6000, 8],
    [4000, 8000, 8],
    [5000, 10000, 8],
    [6000, 12000, 8],
    [8000, 16000, 8],
    { is_break: true, duration: 5, label: 'Break + Color Up 1Ks', color_up: 1000 },
    [10000, 20000, 8],
    [15000, 30000, 8],
    [20000, 40000, 8],
    [25000, 50000, 8],
    [30000, 60000, 8],
]);

// ═══════════════════════════════════════════════
// TEMPLATE 10: PLO Deepstack (24 Levels, BBA)
// $200+$40 | Pot-Limit Omaha | 25,000 chips | 20-min levels
// ═══════════════════════════════════════════════
const PLO_DEEPSTACK_BLINDS = buildBbaStructure([
    [100, 100, 20],
    [100, 200, 20],
    [200, 400, 20],
    { is_break: true, duration: 10, label: 'Break' },
    [300, 600, 20],
    [400, 800, 20],
    [500, 1000, 20],
    { is_break: true, duration: 15, label: 'Break + Color Up 100s', color_up: 100 },
    [600, 1200, 20],
    [800, 1600, 20],
    [1000, 2000, 20],
    [1500, 3000, 20],
    { is_break: true, duration: 15, label: 'Break + Color Up 500s', color_up: 500 },
    [2000, 4000, 20],
    [2500, 5000, 20],
    [3000, 6000, 20],
    [4000, 8000, 20],
    { is_break: true, duration: 10, label: 'Break + Color Up 1Ks', color_up: 1000 },
    [5000, 10000, 20],
    [6000, 12000, 20],
    [8000, 16000, 15],
    [10000, 20000, 15],
    { is_break: true, duration: 10, label: 'Break' },
    [15000, 30000, 15],
    [20000, 40000, 15],
    [25000, 50000, 15],
    [50000, 100000, 15],
    [75000, 150000, 15],
    [100000, 200000, 15],
]);

// ═══════════════════════════════════════════════
// TEMPLATE 11: Multi-Day Monster Stack Championship (26 Levels, BBA)
// $500+$75 | 40,000 chips (400 BB) | 30-min levels | Day 1 Bag at L15
// ═══════════════════════════════════════════════
const MONSTER_STACK_BLINDS = buildBbaStructure([
    [100, 100, 30],
    [100, 200, 30],
    [200, 400, 30],
    { is_break: true, duration: 15, label: 'Break' },
    [300, 600, 30],
    [400, 800, 30],
    [500, 1000, 30],
    { is_break: true, duration: 15, label: 'Break + Color Up 100s', color_up: 100 },
    [600, 1200, 30],
    [800, 1600, 30],
    [1000, 2000, 30],
    [1500, 3000, 30],
    { is_break: true, duration: 45, label: 'Dinner Break + Color Up 500s', color_up: 500 },
    [2000, 4000, 30],
    [2500, 5000, 30],
    [3000, 6000, 30],
    { is_break: true, duration: 15, label: 'End Of Day 1 — Bag & Tag + Color Up 1Ks', color_up: 1000 },
    [4000, 8000, 40],
    [5000, 10000, 40],
    [6000, 12000, 40],
    [8000, 16000, 40],
    { is_break: true, duration: 15, label: 'Day 2 Break' },
    [10000, 20000, 40],
    [15000, 30000, 40],
    [20000, 40000, 40],
    { is_break: true, duration: 15, label: 'Break + Color Up 5Ks', color_up: 5000 },
    [25000, 50000, 40],
    [40000, 80000, 40],
    [50000, 100000, 40],
    [100000, 200000, 40],
    [150000, 300000, 40],
    [200000, 400000, 40],
]);

// ═══════════════════════════════════════════════
// TEMPLATE 12: Club Freeroll / League Qualifier (20 Levels, BBA)
// $0+$0 | 10,000 chips | 15-min levels
// ═══════════════════════════════════════════════
const CLUB_FREEROLL_BLINDS = buildBbaStructure([
    [100, 100, 15],
    [100, 200, 15],
    [200, 400, 15],
    { is_break: true, duration: 10, label: 'Break' },
    [300, 600, 15],
    [400, 800, 15],
    [500, 1000, 15],
    [600, 1200, 15],
    { is_break: true, duration: 10, label: 'Break + Color Up 100s', color_up: 100 },
    [800, 1600, 15],
    [1000, 2000, 15],
    [1500, 3000, 12],
    [2000, 4000, 12],
    { is_break: true, duration: 10, label: 'Break + Color Up 500s', color_up: 500 },
    [3000, 6000, 12],
    [4000, 8000, 12],
    [5000, 10000, 12],
    [8000, 16000, 10],
    [10000, 20000, 10],
    [15000, 30000, 10],
    [20000, 40000, 10],
    [25000, 50000, 10],
    [30000, 60000, 10],
]);

export const TEMPLATE_CATEGORIES = [
    { id: 'all', label: 'All Templates' },
    { id: 'daily', label: 'Daily' },
    { id: 'bounty', label: 'Bounty / KO' },
    { id: 'major', label: 'Major / Multi-Day' },
    { id: 'turbo', label: 'Turbo / Sat' },
    { id: 'specialty', label: 'PLO / Freeroll' },
];

// ═══════════════════════════════════════════════
// TOURNAMENT TEMPLATES ARRAY (12 Industry Standards)
// ═══════════════════════════════════════════════
export const TOURNAMENT_TEMPLATES = [
    {
        id: 'daily-deepstack',
        name: 'Daily Deepstack',
        category: 'daily',
        description: 'Modern Daily Tournament With 250 BB Starting Stack, 20-Minute Levels, And Big Blind Ante Through Level 24.',
        tournament_type: 'freezeout',
        ante_type: 'big_blind_ante',
        buyin_amount: 150,
        buyin_fee: 30,
        starting_chips: 25000,
        blind_structure: DAILY_DEEPSTACK_BLINDS,
        late_registration_levels: 8,
        estimated_duration: '~5.5 hours',
        allows_rebuys: false,
        allows_addon: false,
        bounty_amount: 0,
        icon: 'Trophy',
        color: '#F2F7FF',
    },
    {
        id: 'nightly-turbo',
        name: 'Nightly Turbo',
        category: 'turbo',
        description: 'Fast-Paced Weeknight Action With 12-Minute Big Blind Ante Levels And Scheduled Color-Up Breaks.',
        tournament_type: 'turbo',
        ante_type: 'big_blind_ante',
        buyin_amount: 80,
        buyin_fee: 15,
        starting_chips: 15000,
        blind_structure: NIGHTLY_TURBO_BLINDS,
        late_registration_levels: 6,
        estimated_duration: '~3.5 hours',
        allows_rebuys: false,
        allows_addon: false,
        bounty_amount: 0,
        icon: 'Zap',
        color: '#F2F7FF',
    },
    {
        id: 'weekend-major',
        name: 'Weekend Major',
        category: 'major',
        description: 'Flagship Weekend Championship With 300 BB Deep Stack, 30-Minute Levels, Dinner Break, And 26 Full BBA Levels.',
        tournament_type: 'freezeout',
        ante_type: 'big_blind_ante',
        buyin_amount: 300,
        buyin_fee: 50,
        starting_chips: 30000,
        blind_structure: WEEKEND_MAJOR_BLINDS,
        late_registration_levels: 8,
        estimated_duration: '~8 hours',
        allows_rebuys: false,
        allows_addon: false,
        bounty_amount: 0,
        icon: 'Crown',
        color: '#F2F7FF',
    },
    {
        id: 'bounty-hunter',
        name: 'Bounty Hunter',
        category: 'bounty',
        description: 'Knockout Format With $50 Instant Bounty Per Elimination And Smooth 15-Minute BBA Progression.',
        tournament_type: 'bounty',
        ante_type: 'big_blind_ante',
        buyin_amount: 100,
        buyin_fee: 20,
        starting_chips: 20000,
        blind_structure: BOUNTY_HUNTER_BLINDS,
        late_registration_levels: 8,
        estimated_duration: '~4.5 hours',
        allows_rebuys: false,
        allows_addon: false,
        bounty_amount: 50,
        icon: 'Target',
        color: '#EF4444',
    },
    {
        id: 'rebuy-madness',
        name: 'Rebuy Madness',
        category: 'daily',
        description: 'Unlimited Rebuys Through Level 6 Plus A 15K Chip Add-On At Break 2 With Big Blind Ante.',
        tournament_type: 'rebuy',
        ante_type: 'big_blind_ante',
        buyin_amount: 60,
        buyin_fee: 10,
        starting_chips: 10000,
        blind_structure: REBUY_MADNESS_BLINDS,
        late_registration_levels: 6,
        estimated_duration: '~4.5 hours',
        allows_rebuys: true,
        rebuy_amount: 60,
        rebuy_chips: 10000,
        max_rebuys: 99,
        rebuy_end_level: 6,
        allows_addon: true,
        addon_amount: 60,
        addon_chips: 15000,
        addon_at_break: 2,
        bounty_amount: 0,
        icon: 'RefreshCw',
        color: '#F2F7FF',
    },
    {
        id: 'satellite-qualifier',
        name: 'Satellite Qualifier',
        category: 'turbo',
        description: 'Fast 10-Minute BBA Qualifier Awarding Target Seats Into Main And Major Events.',
        tournament_type: 'satellite',
        ante_type: 'big_blind_ante',
        buyin_amount: 60,
        buyin_fee: 15,
        starting_chips: 10000,
        blind_structure: SATELLITE_QUALIFIER_BLINDS,
        late_registration_levels: 6,
        estimated_duration: '~2.5 hours',
        allows_rebuys: false,
        allows_addon: false,
        bounty_amount: 0,
        icon: 'Rocket',
        color: '#F2F7FF',
    },
    {
        id: 'progressive-knockout',
        name: 'Progressive Knockout',
        category: 'bounty',
        description: 'Half The Buy-In Starts As Your Bounty. Eliminate A Player To Collect Half Immediately While The Other Half Builds Your Own Head.',
        tournament_type: 'pko',
        ante_type: 'big_blind_ante',
        buyin_amount: 200,
        buyin_fee: 30,
        starting_chips: 20000,
        blind_structure: PKO_BLINDS,
        late_registration_levels: 8,
        estimated_duration: '~5.5 hours',
        allows_rebuys: false,
        allows_addon: false,
        bounty_amount: 100,
        is_progressive_knockout: true,
        icon: 'Crosshair',
        color: '#F2F7FF',
    },
    {
        id: 'mystery-bounty',
        name: 'Mystery Bounty',
        category: 'bounty',
        description: 'Modern Mystery Envelope Event With $100 Bounty Pool Activating Once Late Registration Closes And Players Reach The Money.',
        tournament_type: 'mystery_bounty',
        ante_type: 'big_blind_ante',
        buyin_amount: 250,
        buyin_fee: 50,
        starting_chips: 25000,
        blind_structure: MYSTERY_BOUNTY_BLINDS,
        late_registration_levels: 8,
        estimated_duration: '~6 hours',
        allows_rebuys: false,
        allows_addon: false,
        bounty_amount: 100,
        mystery_bounty_phase: 'itm',
        icon: 'Gift',
        color: '#F2F7FF',
    },
    {
        id: 'hyper-turbo-shootout',
        name: 'Hyper-Turbo Shootout',
        category: 'turbo',
        description: 'High-Energy 8-Minute BBA Levels Designed For Late-Night Action And Rapid Single-Session Finishes.',
        tournament_type: 'hyper',
        ante_type: 'big_blind_ante',
        buyin_amount: 60,
        buyin_fee: 15,
        starting_chips: 15000,
        blind_structure: HYPER_TURBO_BLINDS,
        late_registration_levels: 5,
        estimated_duration: '~2 hours',
        allows_rebuys: false,
        allows_addon: false,
        bounty_amount: 0,
        icon: 'Flame',
        color: '#F2F7FF',
    },
    {
        id: 'plo-deepstack',
        name: 'PLO Deepstack',
        category: 'specialty',
        description: 'Four-Card Pot-Limit Omaha Deepstack With 250 BB Starting Chips, 20-Minute Levels, And Full BBA Escalation.',
        tournament_type: 'plo',
        ante_type: 'big_blind_ante',
        buyin_amount: 200,
        buyin_fee: 40,
        starting_chips: 25000,
        blind_structure: PLO_DEEPSTACK_BLINDS,
        late_registration_levels: 8,
        estimated_duration: '~5.5 hours',
        allows_rebuys: false,
        allows_addon: false,
        bounty_amount: 0,
        icon: 'Layers',
        color: '#F2F7FF',
    },
    {
        id: 'monster-stack-championship',
        name: 'Multi-Day Monster Stack',
        category: 'major',
        description: 'Premier Multi-Flight Championship With 400 BB Starting Stack, 30-Min Day 1 Levels, Bag & Tag After Level 15, And 40-Min Day 2 Levels.',
        tournament_type: 'freezeout',
        ante_type: 'big_blind_ante',
        buyin_amount: 500,
        buyin_fee: 75,
        starting_chips: 40000,
        blind_structure: MONSTER_STACK_BLINDS,
        late_registration_levels: 12,
        estimated_duration: '2 Days (~14 hrs)',
        allows_rebuys: false,
        allows_addon: false,
        bounty_amount: 0,
        is_multi_day: true,
        total_days: 2,
        flight_label: 'Day 1A',
        icon: 'Award',
        color: '#F2F7FF',
    },
    {
        id: 'club-freeroll-qualifier',
        name: 'Club Freeroll Qualifier',
        category: 'specialty',
        description: 'Zero Buy-In Member Appreciation Or League Qualifier With 100 BB Stacks And Smooth 15-Minute BBA Structure.',
        tournament_type: 'freeroll',
        ante_type: 'big_blind_ante',
        buyin_amount: 0,
        buyin_fee: 0,
        starting_chips: 10000,
        blind_structure: CLUB_FREEROLL_BLINDS,
        late_registration_levels: 6,
        estimated_duration: '~3.5 hours',
        allows_rebuys: false,
        allows_addon: false,
        bounty_amount: 0,
        icon: 'Trophy',
        color: '#F2F7FF',
    },
];

// All supported tournament types
export const TOURNAMENT_TYPES = [
    { value: 'freezeout', label: 'Freezeout', description: 'One Buy-In, No Rebuys' },
    { value: 'rebuy', label: 'Rebuy', description: 'Rebuys Allowed During Rebuy Period' },
    { value: 'bounty', label: 'Bounty', description: 'Fixed Cash Bounty For Each Elimination' },
    { value: 'pko', label: 'Progressive KO', description: 'Bounty Grows — Half On Knockout, Half Added To Yours' },
    { value: 'mystery_bounty', label: 'Mystery Bounty', description: 'Mystery Prize Envelopes Unlock At ITM' },
    { value: 'satellite', label: 'Satellite', description: 'Win A Seat To A Larger Event' },
    { value: 'plo', label: 'PLO', description: 'Four-Card Pot-Limit Omaha Tournament' },
    { value: 'shootout', label: 'Shootout', description: 'Win Your Table To Advance' },
    { value: 'turbo', label: 'Turbo', description: 'Shorter Blind Levels (10–12 Min)' },
    { value: 'hyper', label: 'Hyper-Turbo', description: 'Very Short Levels (5–8 Min)' },
    { value: 'freeroll', label: 'Freeroll', description: 'Zero Buy-In Promotional Or League Event' },
];

// Common starting chip options
export const COMMON_CHIP_STACKS = [5000, 10000, 15000, 20000, 25000, 30000, 40000, 50000];

// Common buy-in amounts
export const COMMON_BUYINS = [0, 50, 60, 80, 100, 150, 200, 250, 300, 500, 1000];

/**
 * Convert a structure to Big Blind Ante (ante === big_blind) starting at `startAtLevel`.
 */
export function applyBigBlindAnte(structure = [], startAtLevel = 1) {
    let playIdx = 0;
    return (Array.isArray(structure) ? structure : []).map((item) => {
        if (item.is_break) return { ...item };
        playIdx += 1;
        return {
            ...item,
            level: playIdx,
            ante: playIdx >= startAtLevel ? Number(item.big_blind || 0) : 0,
        };
    });
}

/**
 * Append `count` standard TDA blind levels to the end of a structure.
 * Automatically matches BBA mode when existing levels use Big Blind Ante.
 */
export function extendBlindStructure(structure = [], count = 5) {
    const list = Array.isArray(structure) ? [...structure] : [];
    const playLevels = list.filter((l) => !l.is_break);
    const lastPlay = playLevels[playLevels.length - 1];
    const lastBb = Number(lastPlay?.big_blind || 0);
    const defaultDuration = Number(lastPlay?.duration || 15);
    const usesBba = playLevels.length === 0
        || playLevels.slice(-3).some((l) => Number(l.ante) > 0 && Number(l.ante) === Number(l.big_blind));

    // Find next TDA steps strictly above lastBb
    let nextSteps = TDA_BLIND_PROGRESSION.filter(([, bb]) => bb > lastBb);
    let nextLevelNum = playLevels.length;

    for (let i = 0; i < count; i += 1) {
        let sb;
        let bb;
        if (i < nextSteps.length) {
            [sb, bb] = nextSteps[i];
        } else {
            const prev = list.filter((l) => !l.is_break).slice(-1)[0];
            bb = prev ? Math.round((Number(prev.big_blind) * 1.5) / 1000) * 1000 : 200;
            if (prev && bb <= Number(prev.big_blind)) bb = Number(prev.big_blind) * 2;
            sb = Math.round(bb / 2);
        }
        nextLevelNum += 1;
        list.push({
            level: nextLevelNum,
            small_blind: sb,
            big_blind: bb,
            ante: usesBba ? bb : Math.round(bb * 0.2),
            duration: defaultDuration,
        });
    }
    return list;
}

/**
 * Bulk-scale duration (minutes) on all play levels while keeping break durations intact.
 */
export function scaleBlindDurations(structure = [], minutes = 20) {
    const safeMin = Math.max(1, Math.min(180, Math.round(Number(minutes) || 20)));
    return (Array.isArray(structure) ? structure : []).map((item) => (
        item.is_break ? { ...item } : { ...item, duration: safeMin }
    ));
}

/**
 * Compute live tournament structure analytics (Starting BB, Late-Reg close time & BB,
 * play vs break time, BBA compliance, average blind jump ratio, color-up checkpoints).
 */
export function analyzeBlindStructure(structure = [], startingChips = 20000, lateRegLevels = 8) {
    const items = Array.isArray(structure) ? structure : [];
    const playLevels = items.filter((l) => !l.is_break);
    const breaks = items.filter((l) => l.is_break);
    const playMinutes = playLevels.reduce((sum, l) => sum + (Number(l.duration) || 0), 0);
    const breakMinutes = breaks.reduce((sum, l) => sum + (Number(l.duration) || 0), 0);
    const totalMinutes = playMinutes + breakMinutes;

    const firstBb = Number(playLevels[0]?.big_blind || 0);
    const startingBB = firstBb > 0 && startingChips > 0
        ? Math.round(Number(startingChips) / firstBb)
        : 0;

    // Calculate cumulative minutes until late registration closes (after `lateRegLevels` play levels)
    let seenPlay = 0;
    let lateRegMinutes = 0;
    let lateRegLevelObj = null;
    for (const item of items) {
        if (lateRegLevels > 0 && seenPlay >= lateRegLevels) break;
        lateRegMinutes += Number(item.duration) || 0;
        if (!item.is_break) {
            seenPlay += 1;
            lateRegLevelObj = item;
        }
    }
    const lateRegBbVal = Number(lateRegLevelObj?.big_blind || 0);
    const lateRegBB = lateRegBbVal > 0 && startingChips > 0
        ? Math.round(Number(startingChips) / lateRegBbVal)
        : 0;

    // Average blind escalation %
    let ratioSum = 0;
    let ratioCount = 0;
    for (let i = 1; i < playLevels.length; i += 1) {
        const prev = Number(playLevels[i - 1].big_blind || 0);
        const curr = Number(playLevels[i].big_blind || 0);
        if (prev > 0 && curr > prev) {
            ratioSum += ((curr - prev) / prev) * 100;
            ratioCount += 1;
        }
    }
    const avgEscalationPct = ratioCount > 0 ? Math.round(ratioSum / ratioCount) : 0;

    const levelsWithAnte = playLevels.filter((l) => Number(l.ante) > 0);
    const isBba = levelsWithAnte.length > 0
        && levelsWithAnte.every((l) => Number(l.ante) === Number(l.big_blind));

    const colorUpCount = breaks.filter(
        (b) => b.color_up || /color[\s-]*up/i.test(String(b.label || ''))
    ).length;

    return {
        playLevels: playLevels.length,
        breakCount: breaks.length,
        playMinutes,
        breakMinutes,
        totalMinutes,
        startingBB,
        lateRegMinutes,
        lateRegBB,
        avgEscalationPct,
        isBba,
        colorUpCount,
    };
}

// Estimate tournament duration from blind structure
export function estimateDuration(blindStructure) {
    if (!blindStructure?.length) return 'Unknown';
    const totalMinutes = blindStructure.reduce((sum, level) => sum + (Number(level.duration) || 0), 0);
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    if (hours === 0) return `~${mins}m`;
    if (mins === 0) return `~${hours}h`;
    return `~${hours}h ${mins}m`;
}

// Format buy-in display
export function formatBuyin(buyin, fee, bounty) {
    if (!buyin && !fee && !bounty) return 'Freeroll';
    let str = `$${buyin}`;
    if (fee) str += `+$${fee}`;
    if (bounty) str += ` (+$${bounty} Bounty)`;
    return str;
}

// Format chip count
export function formatChips(chips) {
    const n = Number(chips || 0);
    if (n >= 1000000) return `${(n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)}K`;
    return n.toString();
}
