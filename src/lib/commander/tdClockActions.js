/**
 * The Tournament Director clock page's own actions (2026-12-23), kept small
 * because the page loads this up front. Each answers what really happened:
 * the page used to say Done whatever the server said.
 */
import { apiFailed, asArray, asObject, readJson } from './apiShape';

const errorText = (json, fallback) => {
  const message = typeof json?.error === 'string' ? json.error : json?.error?.message;
  return typeof message === 'string' && message.trim() ? message.trim() : fallback;
};

async function post(request, url, body, failText) {
  try {
    const res = await request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await readJson(res);
    return apiFailed(res, json) ? { ok: false, text: errorText(json, failText) } : { ok: true };
  } catch {
    return { ok: false, text: `${failText} Check The Connection.` };
  }
}

/** @returns {Promise<{ ok: boolean, text: string }>} */
export async function setMysteryVault(request, tournamentId, unlock) {
  const result = await post(
    request,
    `/api/commander/tournaments/${tournamentId}/mystery-bounty`,
    { action: unlock ? 'unlock_vault' : 'lock_vault' },
    unlock ? 'The Vault Could Not Be Unlocked.' : 'The Vault Could Not Be Locked.'
  );
  return result.ok ? { ok: true, text: unlock ? 'Mystery Bounty Vault Unlocked.' : 'Mystery Bounty Vault Locked.' } : result;
}

/** @returns {Promise<{ ok: boolean, text: string }>} */
export async function advanceMixedGame(request, tournamentId, advance) {
  const result = await post(request, `/api/commander/tournaments/${tournamentId}/clock`, advance, 'The Game Was Not Changed.');
  return result.ok ? { ok: true, text: 'Moved To The Next Game.' } : result;
}

/**
 * The mixed-game banner and what Advance Game sends.
 * @param base getActiveMixedGame(...) for the event, or null when it is not a mixed event
 * @param saved settings.wave5_mixed_game, once a director or dealer has moved the rotation
 * @param rotation the server's own reading of `saved` (wave5_telemetry.mixed_game_rotation)
 */
export function buildMixedGameBanner(base, saved, rotation) {
  if (!base) return null;
  const config = asObject(saved);
  const state = asObject(rotation);
  const hands = Math.max(1, Number(config.hands_per_game) || 8);
  if (!config.current_hand_number || !state.active_game) {
    return {
      nowCode: base.current?.code || '',
      nowLabel: base.current?.label || '',
      nextLabel: base.next?.label || '',
      advance: {
        action: 'advance_mixed_game',
        mode: 'hands',
        // Used only when the server has no rotation of this name.
        custom_games: asArray(base.rotation).map((g) => g.label),
        current_hand_number: ((Number(base.index) || 0) + 1) * hands + 1,
      },
    };
  }
  const code = asArray(base.rotation).find((g) => g.label === state.active_game)?.code || '';
  return {
    nowCode: code,
    nowLabel: state.active_game,
    nextLabel: state.next_game || '',
    // Timed rotations move by themselves and dealer's choice has no next game.
    advance: state.mode === 'hands'
      ? { action: 'advance_mixed_game', current_hand_number: Math.floor((Number(config.current_hand_number) - 1) / hands) * hands + hands + 1 }
      : null,
  };
}
