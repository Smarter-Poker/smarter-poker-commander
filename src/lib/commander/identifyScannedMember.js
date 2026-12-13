import { commanderFetch } from './commanderFetch';
import { extractErrorMessage, readJson } from './apiShape';

export const ID_LOOKUP_FAILED = 'Member Lookup Failed. Search The Directory Or Scan Again.';

export async function identifyScannedMember(venueId, fields) {
  const { id_number, id_state, date_of_birth, first_name, last_name } = fields;
  const res = await commanderFetch('/api/commander/members/identify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ venue_id: venueId, id_number, id_state, date_of_birth, first_name, last_name }),
  });
  const result = await readJson(res);
  if (!res.ok || result?.success !== true) throw new Error(extractErrorMessage(result, ID_LOOKUP_FAILED));
  const member = result.data?.member;
  if (member === null || member?.id) return member;
  throw new Error(ID_LOOKUP_FAILED);
}
