/**
 * Saving a member's ID from the Scan Or Enter ID window (2026-12-22).
 * Pictures go to the private ID image route, details to the member record.
 * Shared by the member page and the Members desk, so both save the same way.
 */
import { commanderFetch } from './commanderFetch';
import { apiData, extractErrorMessage, readJson } from './apiShape';

/** What a member record gains from the ID image route's answer. */
export function idImageMemberPatch(source) {
  const src = source && typeof source === 'object' ? source : {};
  const patch = {};
  for (const key of [
    'id_front_storage_path', 'id_back_storage_path', 'waiver_signature_storage_path', 'id_images_captured_at',
  ]) {
    if (src[key] !== undefined) patch[key] = src[key];
  }
  if (src.has_front !== undefined) patch.has_id_front = Boolean(src.has_front);
  if (src.has_back !== undefined) patch.has_id_back = Boolean(src.has_back);
  if (src.has_waiver !== undefined) patch.has_waiver_signature = Boolean(src.has_waiver);
  if (src.has_front || src.has_back) patch.has_id_on_file = true;
  return patch;
}

/**
 * Pictures first, then details. Always answers:
 *   { ok, error?, memberPatch, imagesSaved }
 * `memberPatch` holds whatever really was saved, even when ok is false, so the
 * page never shows less (or more) than the database has.
 */
export async function saveMemberIdEntry(memberId, patch = {}, { idImages = null, photoUrl = null } = {}) {
  const base = `/api/commander/members/${encodeURIComponent(memberId)}`;
  let memberPatch = {};
  let imagesSaved = false;
  const fail = (error) => ({
    ok: false,
    error: imagesSaved ? `ID Pictures Saved, But The Details Were Not: ${error}` : error,
    memberPatch,
    imagesSaved,
  });
  try {
    if (idImages && (idImages.front || idImages.back)) {
      const res = await commanderFetch(`${base}/id-images`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(idImages),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) return fail(extractErrorMessage(json, `ID Pictures Could Not Be Saved (${res.status})`));
      const payload = apiData(json);
      memberPatch = idImageMemberPatch(payload.member && typeof payload.member === 'object' ? payload.member : payload);
      imagesSaved = true;
    }
    const details = { ...patch, ...(photoUrl ? { photo_url: photoUrl } : {}) };
    if (Object.keys(details).length > 0) {
      const res = await commanderFetch(base, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(details),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) return fail(extractErrorMessage(json, `ID Details Could Not Be Saved (${res.status})`));
      const saved = apiData(json).member;
      memberPatch = { ...(saved && typeof saved === 'object' ? saved : details), ...memberPatch };
    }
    return { ok: true, memberPatch, imagesSaved };
  } catch (err) {
    return fail(err?.message || 'Network Error. The ID Was Not Saved.');
  }
}
