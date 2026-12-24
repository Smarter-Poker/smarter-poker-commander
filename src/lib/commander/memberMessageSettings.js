/**
 * Member Texts settings (2026-12-14, Phase 5): pure, shared by the
 * Membership Plans page, its API and the sender (memberMessages.js).
 * Stored in commander_venue_settings.desk_customization.tc_config.member_messages.
 */
export const RELAY_PURPOSE_MEMBER_MESSAGES = 'commander-member-messages';
export const MEMBER_MESSAGE_KINDS = Object.freeze(['tier_up', 'expiry_grace', 'expiry_1', 'expiry_3', 'expiry_7', 'almost_next_tier']);

export const DEFAULT_MEMBER_MESSAGE_SETTINGS = Object.freeze({
  enabled: false,
  almost_next_tier: true,
  tier_up: true,
  expiring: true,
  near_tier_hours: 2,
  quiet_start: 21,
  quiet_end: 10,
  cooldown_hours: 24,
});


const intIn = (v, lo, hi, dflt) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : dflt;
};

/** Settings from desk_customization.tc_config.member_messages, defaults filled in. */
export function readMemberMessageSettings(deskCustomization) {
  const tc = deskCustomization && typeof deskCustomization === 'object' ? deskCustomization.tc_config : null;
  const raw = tc && typeof tc === 'object' && tc.member_messages && typeof tc.member_messages === 'object' ? tc.member_messages : {};
  return normalizeMemberMessageSettings(raw).value;
}

/**
 * Validate a settings object from the Membership Plans page.
 * @returns {{ value: object, error: string|null }}
 */
export function normalizeMemberMessageSettings(raw) {
  const d = DEFAULT_MEMBER_MESSAGE_SETTINGS;
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const bool = (k) => (typeof src[k] === 'boolean' ? src[k] : d[k]);
  const near = Number(src.near_tier_hours);
  const value = {
    enabled: src.enabled === true,
    almost_next_tier: bool('almost_next_tier'),
    tier_up: bool('tier_up'),
    expiring: bool('expiring'),
    near_tier_hours: Number.isFinite(near) && near >= 0.5 && near <= 10 ? Math.round(near * 2) / 2 : d.near_tier_hours,
    quiet_start: intIn(src.quiet_start, 0, 23, d.quiet_start),
    quiet_end: intIn(src.quiet_end, 0, 23, d.quiet_end),
    cooldown_hours: intIn(src.cooldown_hours, 1, 168, d.cooldown_hours),
  };
  let error = null;
  if (src.near_tier_hours !== undefined && value.near_tier_hours !== Math.round(near * 2) / 2) error = 'Almost Next Tier Must Be 0.5 To 10 Hours';
  else if (src.quiet_start !== undefined && value.quiet_start !== Number(src.quiet_start)) error = 'Quiet Hours Start Must Be 0 To 23';
  else if (src.quiet_end !== undefined && value.quiet_end !== Number(src.quiet_end)) error = 'Quiet Hours End Must Be 0 To 23';
  else if (src.cooldown_hours !== undefined && value.cooldown_hours !== Number(src.cooldown_hours)) error = 'Cooldown Must Be 1 To 168 Hours';
  return { value, error };
}

