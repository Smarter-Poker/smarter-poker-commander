/**
 * Replace a lost or stolen member card from the Members page (2026-12-18).
 *
 * WHY: the shared Member Detail panel (vendor MemberDetailPanel.jsx) shows a
 * "Lost / Stolen Card" key only when its page passes `onReplaceLostCard`, and
 * pages/commander/members.js never passed it, so the key was missing where
 * staff open members most. The route already existed:
 * POST /api/commander/members/[id]/rotate-qr revokes the old QR (a later scan
 * flashes CARD_REVOKED) and issues a new one atomically.
 *
 * One call, one result. The caller confirms first (reissuing invalidates the
 * old card) and shows `error` as is; nothing is retried here, because a
 * second rotation would revoke the card just issued.
 */
import { apiData, apiFailed, extractErrorMessage, readJson } from './apiShape';

export const LOST_CARD_REASON = 'lost_card';

/**
 * @param {Function} fetcher commanderFetch
 * @param {string} memberId
 * @returns {Promise<{ ok: true, member: object|null, newQr: string, revokedQr: string|null, cardVersion: number|null }
 *   | { ok: false, error: string, code: string|null, status: number|null }>}
 */
export async function replaceLostMemberCard(fetcher, memberId) {
  const id = String(memberId || '').trim();
  if (!id) return { ok: false, error: 'Choose A Member First', code: null, status: null };
  let res;
  try {
    res = await fetcher(`/api/commander/members/${encodeURIComponent(id)}/rotate-qr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: LOST_CARD_REASON }),
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    // The request may or may not have reached the server: say so instead of
    // claiming failure, so staff check the card before trying again.
    return {
      ok: false,
      error: 'Could Not Confirm The Card Replacement. Reload The Member Before Trying Again.',
      code: 'NETWORK',
      status: null,
    };
  }
  const json = await readJson(res);
  if (apiFailed(res, json)) {
    return {
      ok: false,
      error: extractErrorMessage(json, 'Could Not Replace The Lost Card'),
      code: (json && typeof json.code === 'string') ? json.code : null,
      status: res?.status ?? null,
    };
  }
  const data = apiData(json);
  return {
    ok: true,
    member: data.member && typeof data.member === 'object' ? data.member : null,
    newQr: String(data.new_qr || data.member?.qr_code || ''),
    revokedQr: data.revoked_qr || null,
    cardVersion: Number.isFinite(Number(data.card_version)) ? Number(data.card_version) : null,
  };
}

export default { LOST_CARD_REASON, replaceLostMemberCard };
