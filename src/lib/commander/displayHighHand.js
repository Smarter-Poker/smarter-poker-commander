import { apiData, asArray, asObject } from './apiShape';

// The API's live interval and payout state decide which hand can appear as
// current. The list is a history feed and can contain old or unverified hands.
export function readDisplayHighHand(json) {
  if (!json?.success) return null;
  const payload = { ...asObject(json), ...apiData(json) };
  return {
    current: payload.period_awarded ? null : payload.current_high ?? null,
    recent: asArray(payload.high_hands).filter(hand =>
      hand?.verified_at && hand.id !== payload.current_high?.id &&
      Date.parse(hand.created_at) >= Date.parse(payload.interval_start)
    ).slice(0, 3),
  };
}
