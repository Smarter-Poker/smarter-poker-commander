/**
 * Marketplace demo rows (wave-2 QA D-12). Six listings were inserted together
 * on 2026-02-16 (three "verified" dealers with star ratings, three equipment
 * listings), each pointing at an unrelated real account as its "owner". Every
 * room saw them, and Book / Rent sent that real person a request. They were
 * set inactive on 2026-12-07; this list keeps them out even if a row is ever
 * switched back on, and stops a request from notifying anyone through them.
 */
export const SEED_DEALER_LISTING_IDS = Object.freeze([
  'c6917251-d277-42ef-ac18-6d079d5a1080',
  '4a12cf16-8eff-4163-890b-0c2baf374f23',
  '6303307b-ddfc-48a3-9fa7-3a796886cc25',
]);

export const SEED_EQUIPMENT_LISTING_IDS = Object.freeze([
  'f1e655d7-2b28-4b45-80c8-de5febebc88b',
  '858d0a58-a37c-418c-9eef-eb7fde20a184',
  '324aa6ac-8fd9-44fc-aa72-46353a9c6306',
]);

export function isSeedListing(id) {
  const s = String(id || '');
  return SEED_DEALER_LISTING_IDS.includes(s) || SEED_EQUIPMENT_LISTING_IDS.includes(s);
}

/** PostgREST "not in" list for a listing query. */
export function notInList(ids) {
  return `(${ids.join(',')})`;
}
