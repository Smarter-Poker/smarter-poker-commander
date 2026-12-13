import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { SUPERVISOR_ROLES, hasRole } from '../../../lib/commander/roleGuard';
import { playScanTone, recordScanTelemetry } from '../../../lib/commander/scanFeedback';

/**
 * Verify a Supervisor STAFF- badge scan for High Hand sign-off and attach
 * the verified supervisor line to the High Hand form notes.
 */
export async function verifyHighHandSupervisorBadge({ venueId, badgeCode, setForm, setShowForm, setMessage }) {
  try {
    const vRes = await commanderFetch('/api/commander/staff/verify-pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venue_id: venueId, qr_code: badgeCode, purpose: 'override' }),
    });
    const vJson = await readJson(vRes);
    const payload = apiData(vJson);
    const staffObj = payload.staff || vJson?.staff || null;
    if (!vRes.ok || !vJson?.success || payload.valid === false || !staffObj) {
      playScanTone('error');
      setMessage({ type: 'error', text: 'Supervisor Badge Not Recognized' });
      return;
    }
    if (!hasRole(staffObj, SUPERVISOR_ROLES)) {
      playScanTone('error');
      setMessage({ type: 'error', text: 'Supervisor Or Manager Badge Required' });
      return;
    }
    const supName = staffObj.display_name || staffObj.name || 'Supervisor';
    playScanTone('staff_override');
    setForm((prev) => ({
      ...prev,
      notes: [prev.notes, `Supervisor Badge Verified: ${supName}`].filter(Boolean).join(' | ').slice(0, 280),
    }));
    setShowForm(true);
    recordScanTelemetry({
      venueId,
      eventType: 'staff_badge_override',
      message: `High Hand Supervisor Badge Verified: ${supName}`,
      metadata: { staff_id: staffObj.id || null },
    });
    setMessage({ type: 'success', text: `Supervisor Sign-Off Attached: ${supName}` });
  } catch {
    playScanTone('error');
    setMessage({ type: 'error', text: 'Could Not Verify Supervisor Badge' });
  }
}
