/**
 * State & Regulatory Jurisdiction Presets for Club Commander (P2-20).
 *
 * Enforces hard legal/operational boundaries on the server rather than advisory UI toggles:
 *   - `standard`: Default flexible cardroom configuration (age >= 18 or state rule).
 *   - `texas_social_club`: Texas Penal Code Ch. 47 social club model - ZERO pot rake
 *     (`rake_percent = 0`, `rake_cap = 0`); revenue strictly limited to membership fees
 *     and seat/time rentals.
 *   - `california_cardroom`: B&P Code 19800+ - percentage pot rake prohibited; fixed
 *     per-hand collection tiers + player-dealer button tracking + age >= 21.
 *   - `charity_poker`: Charitable gaming - enforces hard `charity_max_buyin` ceiling on
 *     cash buy-ins and tournament entries.
 *   - `title31_casino`: Bank Secrecy Act / FinCEN 31 CFR 1021 - $10,000 24h CTR threshold,
 *     $3,000-$9,999.99 structuring anomaly alerts, $5,000+ net tournament W-2G TIN gate,
 *     and age >= 21.
 */

export const JURISDICTION_PRESETS = Object.freeze({
  standard: {
    id: 'standard',
    label: 'Standard Cardroom',
    minAge: 18,
    allowPercentagePotRake: true,
    allowFixedHandCollection: true,
    allowTimeDrop: true,
    requirePlayerDealerRotation: false,
    requireMaxBuyinCap: false,
    ctrThresholdDollars: 10000,
    structuringAlertFloorDollars: 3000,
    w2gNetThresholdDollars: 5000,
  },
  texas_social_club: {
    id: 'texas_social_club',
    label: 'Texas Social Poker Club (Zero Pot Rake)',
    minAge: 18,
    allowPercentagePotRake: false,
    allowFixedHandCollection: false,
    allowTimeDrop: true,
    requirePlayerDealerRotation: false,
    requireMaxBuyinCap: false,
    ctrThresholdDollars: 10000,
    structuringAlertFloorDollars: 3000,
    w2gNetThresholdDollars: 5000,
  },
  california_cardroom: {
    id: 'california_cardroom',
    label: 'California Licensed Cardroom (Fixed Collection)',
    minAge: 21,
    allowPercentagePotRake: false,
    allowFixedHandCollection: true,
    allowTimeDrop: true,
    requirePlayerDealerRotation: true,
    requireMaxBuyinCap: false,
    ctrThresholdDollars: 10000,
    structuringAlertFloorDollars: 3000,
    w2gNetThresholdDollars: 5000,
  },
  charity_poker: {
    id: 'charity_poker',
    label: 'Charitable Gaming Room (Hard Buy-In Cap)',
    minAge: 18,
    allowPercentagePotRake: true,
    allowFixedHandCollection: true,
    allowTimeDrop: true,
    requirePlayerDealerRotation: false,
    requireMaxBuyinCap: true,
    ctrThresholdDollars: 10000,
    structuringAlertFloorDollars: 3000,
    w2gNetThresholdDollars: 5000,
  },
  title31_casino: {
    id: 'title31_casino',
    label: 'Title 31 Commercial / Tribal Casino',
    minAge: 21,
    allowPercentagePotRake: true,
    allowFixedHandCollection: true,
    allowTimeDrop: true,
    requirePlayerDealerRotation: false,
    requireMaxBuyinCap: false,
    ctrThresholdDollars: 10000,
    structuringAlertFloorDollars: 3000,
    w2gNetThresholdDollars: 5000,
  },
});

export function resolveJurisdictionPreset(venueSettings = {}) {
  const explicit = String(venueSettings?.jurisdiction_preset || '').trim().toLowerCase();
  if (explicit && JURISDICTION_PRESETS[explicit]) return explicit;
  if (venueSettings?.texas_compliance_mode === true) return 'texas_social_club';
  if (Number(venueSettings?.charity_max_buyin) > 0) return 'charity_poker';
  return 'standard';
}

export function getJurisdictionRules(presetOrSettings) {
  const id = typeof presetOrSettings === 'string'
    ? (JURISDICTION_PRESETS[presetOrSettings] ? presetOrSettings : 'standard')
    : resolveJurisdictionPreset(presetOrSettings);
  return JURISDICTION_PRESETS[id];
}

export function validateVenueSettingsForJurisdiction(patch = {}, existing = {}) {
  const merged = { ...existing, ...patch };
  const presetId = resolveJurisdictionPreset(merged);
  const rules = JURISDICTION_PRESETS[presetId];
  const violations = [];

  if (!JURISDICTION_PRESETS[String(merged.jurisdiction_preset || presetId)]) {
    violations.push('Unknown jurisdiction_preset.');
  }

  const rakePct = Number(merged.default_rake_percent ?? merged.rake_percent ?? 0);
  const rakeCap = Number(merged.default_rake_cap ?? merged.rake_cap ?? 0);

  if (!rules.allowPercentagePotRake && rakePct > 0) {
    violations.push(`${rules.label} prohibits percentage pot rake (rake_percent must be 0).`);
  }
  if (presetId === 'texas_social_club' && (rakePct > 0 || rakeCap > 0)) {
    violations.push('Texas Social Poker Club preset prohibits any per-pot rake or rake cap; use membership and time-billing only.');
  }
  if (rules.requireMaxBuyinCap) {
    const cap = Number(merged.charity_max_buyin || 0);
    if (!Number.isFinite(cap) || cap <= 0) {
      violations.push('Charitable Gaming Preset Requires A Positive charity_max_buyin Ceiling.');
    }
  }

  return {
    valid: violations.length === 0,
    preset: presetId,
    rules,
    violations,
  };
}

export function validateGameConfigForJurisdiction(gameConfig = {}, venueSettings = {}) {
  const presetId = resolveJurisdictionPreset(venueSettings);
  const rules = JURISDICTION_PRESETS[presetId];
  const violations = [];

  const rakePct = Number(gameConfig.rake_percent ?? 0);
  const rakeCap = Number(gameConfig.rake_cap ?? 0);
  const collectionFee = Number(gameConfig.collection_per_hand ?? gameConfig.hand_collection ?? 0);
  const maxBuyin = Number(gameConfig.max_buyin ?? 0);
  const charityCap = Number(venueSettings?.charity_max_buyin ?? 0);

  if (!rules.allowPercentagePotRake && rakePct > 0) {
    violations.push(`${rules.label} prohibits percentage pot rake.`);
  }
  if (!rules.allowFixedHandCollection && (rakeCap > 0 || collectionFee > 0)) {
    violations.push(`${rules.label} prohibits per-hand pot collection.`);
  }
  if (rules.requireMaxBuyinCap && charityCap > 0 && (maxBuyin <= 0 || maxBuyin > charityCap)) {
    violations.push(`Charitable Gaming Max Buy-In Cannot Exceed $${charityCap}.`);
  }

  return {
    valid: violations.length === 0,
    preset: presetId,
    rules,
    violations,
  };
}

export default {
  JURISDICTION_PRESETS,
  resolveJurisdictionPreset,
  getJurisdictionRules,
  validateVenueSettingsForJurisdiction,
  validateGameConfigForJurisdiction,
};
