import { openPinGate, sendPinRefusal } from './pinGuessBudget';
import { hasAnyPermission, WAITLIST_FLOOR_KEYS } from './roleGuard';
import { isEnterableStaffPin, STAFF_PIN_ENTRY_MESSAGE } from './staffPinRules';

// The terminal authenticates separately. The PIN identifies the active staff
// member signing this particular game action; no session token is minted.
export async function requireDeskGameSigner({ supabase, res, staff, venueId, pin }) {
  if (!staff || String(staff.venue_id) !== String(venueId)) {
    res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Staff Access Required' } });
    return null;
  }
  if (typeof pin !== 'string' || !isEnterableStaffPin(pin)) {
    res.status(400).json({ success: false, error: { code: 'STAFF_PIN_REQUIRED', message: STAFF_PIN_ENTRY_MESSAGE } });
    return null;
  }
  const gate = await openPinGate(supabase, { staff, venueId, tag: 'waitlist/game' });
  if (gate.refusal) {
    sendPinRefusal(res, gate.refusal);
    return null;
  }
  const verification = await supabase.rpc('fn_verify_staff_pin', { p_venue_id: String(venueId), p_pin: pin.trim() });
  if (verification.error) throw new Error('Staff PIN Verification Unavailable');
  let signer = null;
  if (verification.data) {
    const { data, error } = await supabase.from('commander_staff')
      .select('id, role, display_name, venue_id, permissions, is_active')
      .eq('venue_id', venueId).eq('id', verification.data).eq('is_active', true).maybeSingle();
    if (error) throw new Error('Staff PIN Verification Unavailable');
    signer = data;
  }
  if (signer && hasAnyPermission(signer, WAITLIST_FLOOR_KEYS)) return signer;
  const refusal = await gate.fail();
  if (refusal) sendPinRefusal(res, refusal);
  else res.status(403).json({ success: false, error: { code: 'INVALID_STAFF_PIN', message: 'An Authorized Staff PIN Is Required' } });
  return null;
}
