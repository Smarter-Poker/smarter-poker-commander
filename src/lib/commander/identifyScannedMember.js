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
  if (!res.ok || result?.success !== true) {
    const error = new Error(extractErrorMessage(result, ID_LOOKUP_FAILED));
    // More than one record could be this person: staff choose, the code never does.
    if (res.status === 409 && Array.isArray(result?.data?.candidates)) error.candidates = result.data.candidates;
    throw error;
  }
  const member = result.data?.member;
  if (member === null || member?.id) return member;
  throw new Error(ID_LOOKUP_FAILED);
}
