/**
 * One answer to "is the Mystery Bounty vault open?" (2026-12-23).
 *
 * The clock feed and the mystery-bounty route each worked this out on their
 * own, and the director's clock page guessed a third time in the browser. This
 * is the server's one copy. The rule matches commander_claim_mystery_finish:
 * a director unlock opens the vault early; otherwise the event's own gate
 * (in the money, Day 2, a level, or always) decides.
 */
import { summarizeMysteryBountyVault } from './tournamentAnalytics';

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

export function isVaultUnlockedByDirector(settings) {
  const s = obj(settings);
  return Boolean(s.mystery_bounty_unlocked || obj(s.mystery_bounty).unlocked);
}

/**
 * @param {object} tournament row with paying_places, players_remaining, current_day
 * @param {{ currentLevel: number, defaultMode?: string }} opts currentLevel is the playing level number
 */
export function buildMysteryVaultState(tournament, { currentLevel, defaultMode = 'itm' } = {}) {
  const settings = obj(tournament?.settings);
  const config = obj(settings.mystery_bounty);
  const source = Array.isArray(config.tiers) && config.tiers.length > 0
    ? config.tiers
    : (Array.isArray(settings.mystery_bounty_envelopes) ? settings.mystery_bounty_envelopes : []);
  const tiers = source.map((t) => ({
    label: t?.label,
    amount: t?.amount ?? t?.value ?? 0,
    total: t?.total_count ?? t?.count ?? t?.total ?? 0,
    drawn: t?.drawn_count ?? t?.drawn ?? t?.claimed ?? 0,
  }));
  const payingPlaces = Number(tournament?.paying_places) || 0;
  const playersRemaining = Number(tournament?.players_remaining) || 0;
  const vault = summarizeMysteryBountyVault(tiers, config.draws || settings.mystery_bounty_draws || [], {
    activationMode: String(
      config.activation_mode
      || settings.mystery_bounty_activation_mode
      || settings.mystery_bounty_activation_gate
      || settings.mystery_bounty_activation
      || defaultMode
    ).trim().toLowerCase(),
    activationLevel: Math.max(1, Math.floor(Number(config.active_from_level ?? settings.mystery_bounty_activation_level) || 1)),
    currentLevel: Number(currentLevel) || 1,
    isItm: payingPlaces > 0 && playersRemaining > 0 && playersRemaining <= payingPlaces,
    currentDay: Math.max(1, Number(tournament?.current_day) || 1),
  });
  const unlocked = isVaultUnlockedByDirector(settings);
  return {
    ...vault,
    // Open by its own gate, whatever the director did. A lock cannot close this.
    openByRule: vault.isActivated,
    unlockedByDirector: unlocked,
    ...(unlocked ? { isActivated: true, activationLabel: 'Active (Unlocked By Tournament Director)' } : {}),
  };
}
