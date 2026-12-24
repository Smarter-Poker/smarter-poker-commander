/**
 * The Tournament Director clock page's own actions (2026-12-23), kept small
 * because the page loads this up front. Each answers what really happened:
 * the page used to say Done whatever the server said.
 */
import { apiData, apiFailed, asArray, asObject, readJson } from './apiShape';

const errorText = (json, fallback) => {
  const message = typeof json?.error === 'string' ? json.error : json?.error?.message;
  return typeof message === 'string' && message.trim() ? message.trim() : fallback;
};

async function post(request, url, body, failText, method = 'POST') {
  try {
    const res = await request(url, {
      method,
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
 * Ring the test chime on every online room TV and say which ones took it.
 * The TVs, and whether each can make a sound, come from the readiness check.
 * @returns {Promise<{ ok: boolean, text: string, reached: { device_id, device_name }[] }>}
 */
export async function runPaSoundcheck(request, tournamentId) {
  let tvs;
  try {
    const res = await request(`/api/commander/tournaments/${tournamentId}/readiness`);
    const json = await readJson(res);
    if (apiFailed(res, json)) return { ok: false, reached: [], text: errorText(json, 'The Room TVs Could Not Be Read.') };
    tvs = asArray(asObject(asObject(apiData(json)).paHealth).tvList).filter((tv) => tv.is_online);
  } catch {
    return { ok: false, reached: [], text: 'The Room TVs Could Not Be Read. Check The Connection.' };
  }
  if (tvs.length === 0) return { ok: false, reached: [], text: 'No Room TV Is Online.' };

  const results = await Promise.all(tvs.map((tv) => post(
    request, `/api/commander/displays/${encodeURIComponent(tv.device_id)}/config`, { action: 'test_audio' }, 'Refused', 'PATCH'
  )));
  const reached = tvs.filter((_, i) => results[i].ok).map((tv) => ({ device_id: tv.device_id, device_name: tv.device_name }));
  const failed = tvs.filter((_, i) => !results[i].ok);
  const silent = tvs.filter((tv, i) => results[i].ok && (tv.audio_blocked || tv.pa_muted));
  const names = (list) => list.map((tv) => tv.device_name).join(', ');
  if (failed.length > 0) return { ok: false, reached, text: `Test Chime Not Sent To: ${names(failed)}.` };
  if (silent.length > 0) return { ok: false, reached, text: `Test Chime Sent, But Muted Or Blocked On: ${names(silent)}.` };
  return { ok: true, reached, text: `Test Chime Sent To ${reached.length} Room TV${reached.length === 1 ? '' : 's'}.` };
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
