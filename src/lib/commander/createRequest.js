// Bind a staff form's random request key to a single row under the table's
// existing primary key. Different venues, staff or tables get different IDs.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export function createRequestId(req, venue, staff, table) {
  const key = req.headers?.['idempotency-key'];
  if (key === undefined) return null;
  if (typeof key !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(key)) {
    throw new TypeError('Invalid Save Request Key');
  }
  const bytes = createHash('sha256').update(JSON.stringify([table, String(venue), String(staff?.id ?? staff?.user_id ?? staff?.linked_user_id ?? ''), key.toLowerCase()])).digest();
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const h = bytes.subarray(0, 16).toString('hex');
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
}

export async function replayCreate(db, table, id, venueId, expected, responseName, res, { transform } = {}) {
  if (!id) return false;
  const { data, error } = await db.from(table).select('*').eq('id', id).eq('venue_id', venueId).maybeSingle();
  if (error) throw error;
  if (!data) return false;
  const matches = Object.entries(expected).every(([field, value]) => isDeepStrictEqual(data[field], value));
  if (!matches) {
    res.status(409).json({ success: false, error: 'This Save Already Created A Record With Different Details. Review The Existing Record.' });
  } else {
    const out = typeof transform === 'function' ? transform(data) : data;
    res.status(200).json({ success: true, data: { [responseName]: out } });
  }
  return true;
}
