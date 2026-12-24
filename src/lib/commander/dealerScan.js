/**
 * What `dealer/scan-in` and `tables/dealer-scan` share around a scan: the
 * refusal wording, the audit record, and the follow-up after a good scan.
 * One owner, so the two screens cannot drift apart.
 */
import { logAction } from './audit';
import { resolveAuditActor } from './auditActor';
import { parseScanPayload } from './memberQrLookup';
import { linkStaffMemberFromScan } from './staffQrResolver';
import { ensureOpenShift } from './staffShift';

export const DEALER_SCAN_ACCEPTED = { action: 'dealer_scan_in', category: 'staff' };
export const DEALER_SCAN_REFUSED = { action: 'dealer_scan_refused', category: 'staff' };
const AUDIT_WAIT_MS = 1000;

function personName(member) {
  return `${member?.first_name || ''} ${member?.last_name || ''}`.trim();
}

/**
 * The refusal a dealer or floor reads, saying what to do next. The person is
 * named only to a signed-in staff session, which can already look members up;
 * a paired table tablet gets the same instruction without the name.
 */
export function dealerScanRefusalMessage(resolved, { mayNamePerson = false } = {}) {
  const name = mayNamePerson ? personName(resolved?.member) : '';
  switch (resolved?.code) {
    case 'NOT_STAFF_MEMBER':
      return name
        ? `${name} Has A Player Card But No Staff Account. Add Them Under Staff.`
        : 'This Is A Player Card With No Staff Account. Add Them Under Staff.';
    case 'STAFF_INACTIVE':
      return name
        ? `${name}'s Staff Account Is Turned Off. Reactivate It Under Staff.`
        : 'This Staff Account Is Turned Off. Reactivate It Under Staff.';
    case 'MEMBER_BANNED':
    case 'MEMBER_SUSPENDED':
      return 'Employee Account Is Suspended Or Banned. A Manager Can Review It In Player Management.';
    default:
      break;
  }
  if (resolved?.status === 404) {
    return 'This Code Is Not A Staff Badge Or Club Card Here. Print Their Current Badge From Staff.';
  }
  return resolved?.error || 'This Badge Could Not Be Checked. Please Try Again.';
}

/** Last four characters only, and nothing at all for a short code. */
export function badgeSuffix(rawCode) {
  const code = parseScanPayload(rawCode);
  return code.length >= 8 ? code.slice(-4) : null;
}

function refusalCode(body, status) {
  return body?.code || body?.error?.code || `HTTP_${status}`;
}

async function writeScanAudit(req, { status, body, ctx }) {
  const accepted = status < 400 && body?.success === true;
  const data = body?.data || {};
  // A repeat tap or a replayed request changed nothing, so it is not a scan.
  if (accepted && (data.already_active || data.replayed)) return;
  const actor = await resolveAuditActor(ctx.supabase, ctx.caller.access === 'staff' ? ctx.caller.staff : { isDevice: true });
  await logAction(accepted ? DEALER_SCAN_ACCEPTED : DEALER_SCAN_REFUSED, {
    venueId: ctx.venueId ?? ctx.caller.venueId,
    userId: actor.userId,
    staffId: actor.staffId,
    actorType: actor.actorType,
    targetType: ctx.staff?.id ? 'commander_staff' : 'commander_dealers',
    targetId: ctx.staff?.id || ctx.dealerId || null,
    metadata: {
      dealer_name: ctx.staff?.display_name || personName(ctx.member) || null,
      table_number: ctx.tableNumber ?? null,
      scan_source: ctx.scanSource || null,
      scanned_by: ctx.caller.access === 'staff' ? 'staff_session' : 'paired_tablet',
      badge_suffix: badgeSuffix(req.body?.qr_code),
      ...(accepted
        ? {
            previous_dealer: ctx.previousDealer || null,
            auto_clocked_in: data.auto_clocked_in === true,
            ...(ctx.linkedMember ? { linked_member_card: true } : {}),
          }
        : { reason: refusalCode(body, status) }),
    },
    req,
  });
}

/**
 * Run a dealer scan and record its outcome, whichever of its many exits it
 * took. The answer is held until the record is written, for one second at
 * most: work started after the response can be frozen by the host. A failed or
 * slow record never changes the answer. Nothing is recorded until the handler
 * sets `ctx.caller` (so an unauthenticated request cannot fill the log), and a
 * dry run never sets it.
 */
export async function runAuditedDealerScan(req, res, handler) {
  const ctx = {};
  const sendJson = res.json;
  let answer = null;
  res.json = (body) => {
    if (!answer) answer = { body };
    return res;
  };
  try {
    await handler(req, res, ctx);
  } finally {
    res.json = sendJson;
  }
  if (!answer) return undefined;
  if (ctx.caller) {
    let timer;
    await Promise.race([
      writeScanAudit(req, { status: Number(res.statusCode) || 200, body: answer.body, ctx })
        .catch((err) => console.warn('[dealer-scan] audit record failed:', err?.message || err)),
      new Promise((resolve) => { timer = setTimeout(resolve, AUDIT_WAIT_MS); }),
    ]);
    clearTimeout(timer);
  }
  return sendJson.call(res, answer.body);
}

/**
 * After the rotation is written: tie the club card to the staff account when it
 * matched only by name, email or phone, and put the dealer on the clock. An
 * offline scan sent later says nothing about now, so it does not clock in.
 * Never throws.
 */
export async function finishDealerScan(sb, { venueId, staff, member, matchSource, scanSource, nowIso }) {
  if (!staff?.id) return { clockedIn: true, autoClockedIn: false, linkedMember: false };
  const [linkedMember, shift] = await Promise.all([
    linkStaffMemberFromScan(sb, { venueId, staff, member, matchSource }),
    scanSource === 'offline_replay'
      ? Promise.resolve({ clockedIn: true, autoClockedIn: false })
      : ensureOpenShift(sb, { venueId, staffId: staff.id, nowIso }),
  ]);
  return { ...shift, linkedMember };
}
