import {
    TOURNAMENT_TEMPLATES, TOURNAMENT_TYPES, GAME_VARIANTS, filterTournamentTemplates,
} from './tournamentTemplates';

// Keep the shared structure IDs stable for scheduling, analytics and saved copies.
// Artwork keys are independent of the IDs and contain no tournament data.
const titles = {
    'daily-deepstack': ['Summit Deepstack', 'summit-deepstack'],
    'nightly-turbo': ['Midnight Turbo', 'midnight-turbo'],
    'bounty-hunter': ['Bullseye Bounty', 'bullseye-bounty'],
    'plo-deepstack': ['Tidal PLO Deepstack', 'tidal-plo-deepstack'],
    'weekend-major': ['Crown Weekend Major', 'crown-weekend-major'],
    'rebuy-madness': ['Second Break Rebuy', 'second-break-rebuy'],
    'satellite-qualifier': ['Orbit Satellite', 'orbit-satellite'],
    'progressive-knockout': ['Escalator PKO', 'escalator-pko'],
    'mystery-bounty': ['Vault Mystery Bounty', 'vault-mystery-bounty'],
    'hyper-turbo-shootout': ['Night Shift Hyper Turbo', 'night-shift-hyper-turbo'],
    'monster-stack-championship': ['Altitude 400 BB Deepstack', 'altitude-400-bb-deepstack'],
    'club-freeroll-qualifier': ['Open Door Freeroll', 'open-door-freeroll'],
    'wsop-main-event': ['Endurance Freezeout', 'endurance-freezeout'],
    'wsop-monster-stack': ['Ridgeline 50K Deepstack', 'ridgeline-50k-deepstack'],
    'wsop-mystery-millions': ['Four Keys Mystery Bounty', 'four-keys-mystery-bounty'],
    'wsop-colossus': ['Skyline Four-Flight Major', 'skyline-four-flight-major'],
    'wsop-millionaire-maker': ['Meridian 60-Minute Major', 'meridian-60-minute-major'],
    'wsop-freezeout-1500': ['One Chance Freezeout', 'one-chance-freezeout'],
    'wsop-super-turbo-bounty': ['Flashpoint Bounty', 'flashpoint-bounty'],
    'wsopc-main-event': ['Trident 40K Championship', 'trident-40k-championship'],
    'wsopc-monster-stack-400': ['Double Flight 40K', 'double-flight-40k'],
    'wsop-high-roller-shot-clock': ['Timebank High Roller', 'timebank-high-roller'],
    'wsop-seniors-championship': ['Silver 50+ Championship', 'silver-50-championship'],
    'wpt-main-tour-championship': ['Horizon 90-Minute Major', 'horizon-90-minute-major'],
    'wpt-prime-championship': ['Top 12.5% Championship', 'top-12-5-championship'],
    'wpt-prime-mystery-bounty': ['Day Two Mystery Bounty', 'day-two-mystery-bounty'],
    'wpt-milestone-satellite': ['Target 150K Satellite', 'target-150k-satellite'],
    'wpt-pko-super-turbo': ['Lightning Turbo PKO', 'lightning-turbo-pko'],
    'wpt-survivor-1-in-10': ['Final Tenth Survivor', 'final-tenth-survivor'],
    'mspt-main-event': ['Eleven Percent Open', 'eleven-percent-open'],
    'mspt-regional-400': ['Daybreak 30K Classic', 'daybreak-30k-classic'],
    'mspt-tag-team': ['Tandem Tag Team', 'tandem-tag-team'],
    'mspt-mega-satellite': ['One-In-Five Satellite', 'one-in-five-satellite'],
    'rungood-main-event': ['Crosswinds 300 BB Open', 'crosswinds-300-bb-open'],
    'rungood-deepstack-ring': ['First Light 25K Deepstack', 'first-light-25k-deepstack'],
    'rungood-pro-bounty': ['Spotlight Pro Bounty', 'spotlight-pro-bounty'],
    'rungood-plo-ring': ['Harbor PLO Classic', 'harbor-plo-classic'],
    'wsop-plo-championship': ['High Tide PLO Championship', 'high-tide-plo-championship'],
    'wsop-big-o-5card': ['Five Rivers Big O', 'five-rivers-big-o'],
    'wsop-plo8-hi-lo': ['Split Current PLO8', 'split-current-plo8'],
    'wsop-mixed-nlh-plo': ['Switchback NLH / PLO', 'switchback-nlh-plo'],
    'wsop-horse-championship': ['Carousel H.O.R.S.E.', 'carousel-h-o-r-s-e'],
    'wsop-limit-holdem': ['Fixed Gear Limit Hold’em', 'fixed-gear-limit-holdem'],
    'club-short-deck-6plus': ['Six Plus Short Deck', 'six-plus-short-deck'],
    'wsop-ladies-championship': ['Sapphire Ladies’ Championship', 'sapphire-ladies-championship'],
    'club-plo-bounty-turbo': ['Riptide PLO Bounty Turbo', 'riptide-plo-bounty-turbo'],
    'club-double-board-bomb-pot': ['Twin Board Bomb Pot PLO', 'twin-board-bomb-pot-plo'],
    'club-multi-flight-turbo-day1': ['Last Call Turbo Flight', 'last-call-turbo-flight'],
    'club-deepstack-rebuy-addon': ['Double Lift Rebuy', 'double-lift-rebuy'],
    'wsop-shootout-championship': ['Table Crown Shootout', 'table-crown-shootout'],
};

const games = Object.fromEntries(GAME_VARIANTS.map(g => [g.value, g.short]));
const types = Object.fromEntries(TOURNAMENT_TYPES.map(t => [t.value, t.label]));
const coverKeys = new Set(Object.values(titles).map(([, key]) => key));
const byType = {
    bounty: 'bullseye-bounty', mystery_bounty: 'vault-mystery-bounty', pko: 'escalator-pko',
    turbo: 'midnight-turbo', hyper: 'night-shift-hyper-turbo', satellite: 'orbit-satellite',
    survivor: 'final-tenth-survivor', high_roller: 'timebank-high-roller', rebuy: 'second-break-rebuy',
    shootout: 'table-crown-shootout', freeroll: 'open-door-freeroll', deepstack: 'summit-deepstack',
    reentry: 'double-flight-40k', freezeout: 'one-chance-freezeout',
};
const byGame = {
    plo: 'tidal-plo-deepstack', plo8: 'split-current-plo8', big_o: 'five-rivers-big-o',
    horse: 'carousel-h-o-r-s-e', mixed_nlh_plo: 'switchback-nlh-plo', lhe: 'fixed-gear-limit-holdem',
    short_deck: 'six-plus-short-deck', bomb_pot_plo: 'twin-board-bomb-pot-plo',
};

export function cardArt(template) {
    const key = template.cover || template.settings?.gallery_cover;
    if (coverKeys.has(key)) return key;
    return byGame[template.game_variant || template.variant] || byType[template.tournament_type] || 'champion';
}

export function cardGame(template) {
    const variant = template.game_variant || template.variant || 'nlh';
    return ({ nlh: 'NL Hold’em', plo: 'Pot-Limit Omaha', lhe: 'Limit Hold’em' })[variant]
        || games[variant] || template.game_label || 'Poker';
}

export function cardFormat(t) {
    const type = t.tournament_type;
    if (type === 'bounty') return 'Knockout';
    if (type === 'pko') return 'Progressive Knockout';
    if (type === 'rebuy') return t.allows_addon ? 'Rebuy + Add-On' : 'Rebuy';
    if (['plo', 'turbo', 'hyper', 'freezeout', 'deepstack'].includes(type)
        && /re-entr(?:y|ies)/i.test(t.reentry_policy || t.settings?.reentry_policy || '')) return 'Re-Entry';
    return types[type] || 'Tournament';
}

// A venue can put a price or count in a custom name. Keep that original intact
// in Edit/Launch, but never turn it into a price or level badge on the artwork.
export function cardTitle(t) {
    if (t.cover) return t.name;
    const title = String(t.name || '')
        .replace(/\b(?:buy[ -]?in|entry fee)\b\s*[:=]?\s*(?:[$£€¥]\s*)?[\d,.]*[km]?(?:\s*\+\s*[$£€¥]?\s*[\d,.]+)?/gi, ' ')
        .replace(/(?:[$£€¥]\s*[\d,.]+[km]?|\b(?:USD|GBP|EUR|CAD|AUD)\s*[\d,.]+[km]?|\b[\d,.]+[km]?\s*(?:USD|GBP|EUR|CAD|AUD|buy[ -]?in|entry fee)\b)(?:\s*\+\s*[$£€¥]?\s*[\d,.]+)?/gi, ' ')
        .replace(/\b(?:\d+\s*[- ]?levels?|levels?\s*[:=]?\s*\d+)\b/gi, ' ')
        .replace(/\(\s*\)|\[\s*\]/g, '').replace(/^[\s+|•·:-]+|[\s+|•·:-]+$/g, '')
        .replace(/\s+/g, ' ').replace(/(^|[\s/(-])([a-z])/g, v => v.toUpperCase());
    const prices = [t.buyin_amount, Number(t.buyin_amount) + Number(t.buyin_fee || 0)].map(Number);
    if (/[$£€¥]/.test(title) || title.match(/\b\d[\d,]*(?:\.\d+)?\b/g)?.some(n => {
        const amount = Number(n.replaceAll(',', ''));
        return amount > 0 && prices.includes(amount);
    })) return cardGame(t);
    return title || cardGame(t);
}

const source = new Map(TOURNAMENT_TEMPLATES.map(t => [t.id, t]));
export const library = Object.entries(titles).map(([id, [name, cover]]) => {
    const { tour, tour_label, description, ...template } = source.get(id);
    // Retain operational details including flight cutoffs, payout rules and breaks.
    const notes = (template.structure_notes || '').replace(/(?:Authentic )?(?:WSOP|WPT|MSPT|RunGood(?: Poker Series)?) /g, '');
    return { ...template, name, cover, structure_notes: notes, description: cardFormat(template) };
});

export function matchingTemplates(templates, query, game, format) {
    const list = filterTournamentTemplates(templates, { gameVariant: game, multiDayOnly: format === 'multiday' });
    const words = s => s.toLowerCase().replace(/[’']/g, '').replace(/[-_]/g, ' ');
    const terms = words(query).split(/\s+/).filter(Boolean);
    return list.filter(t => {
        if (format !== 'all' && format !== 'multiday' && t.category !== format && t.tournament_type !== format) return false;
        const label = words([t.name, cardGame(t), cardFormat(t), t.game_variant, t.game_label, t.tournament_type,
            types[t.tournament_type], t.reentry_policy, t.structure_notes].filter(Boolean).join(' '));
        return terms.every(term => label.includes(term));
    });
}
