// Lookup only. No money, player data, or payment authorization travels on paper.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function payoutCode(tournamentId, entryId) {
  if (!uuid.test(tournamentId) || !uuid.test(entryId)) return '';
  return ('CAGE1-' + tournamentId + '-' + entryId).toUpperCase();
}

export function readPayoutCode(raw) {
  const text = String(raw || '').trim().toUpperCase();
  if (text.length !== 79) return null;
  const tournamentId = text.slice(6, 42).toLowerCase();
  const entryId = text.slice(43).toLowerCase();
  return payoutCode(tournamentId, entryId) === text ? { tournamentId, entryId } : null;
}

export function payoutQr(receipt) {
  const ref = readPayoutCode(receipt?.payout_lookup);
  return ref ? { qrCode: payoutCode(ref.tournamentId, ref.entryId), qrCaption: 'Scan At Cage To Review Payout' } : {};
}
