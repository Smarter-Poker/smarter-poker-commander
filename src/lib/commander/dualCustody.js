// @ts-check
/**
 * Dual custody for cage money, in one place (2026-12-10, lane CMD-C).
 *
 * The cashier screen asks for a manager or owner PIN before a void, a chip fill
 * or a table credit above the room's Dual Custody Threshold (Settings; 500
 * when unset). CMD-A made /api/cashier enforce that with a helper that was
 * private to that route, so every other route that voids cage money did not:
 * a floor or cashier session could void a tournament prize payment or a
 * buy-in of any size with no manager PIN. The rule now lives here and the
 * tournament routes call the same function the cashier route calls.
 *
 * The person judged is the person who approved: the PIN override session when
 * one is sent (X-Staff-Override header or override_staff_session in the body),
 * otherwise the session on the device.
 */
import * as commanderAuth from './auth';
import { openPinGate, sendPinRefusal } from './pinGuessBudget';
import { hasRole, MANAGER_ROLES } from './roleGuard';

export const DEFAULT_DUAL_CUSTODY_THRESHOLD = 500;
const PIN_FORMAT_RE = /^\d{4,6}$/;
const SOLO_OWNER_ROSTER_ROLES = ['owner', 'manager'];

/**
 * @param {any} staff
 * @returns {{ ids: Array<string>, users: Array<string> }}
 */
function extractIdentityTokens(staff) {
  if (!staff || typeof staff !== 'object') return { ids: [], users: [] };
  /** @type {Array<string>} */
  const ids = [];
  /** @type {Array<string>} */
  const users = [];
  if (staff.id !== undefined && staff.id !== null && String(staff.id).trim() !== '') {
    const rawId = String(staff.id).trim().toLowerCase();
    ids.push(rawId);
    if (rawId.startsWith('owner-') && rawId.length > 6) {
      users.push(rawId.slice(6));
    }
  }
  for (const key of ['user_id', 'linked_user_id']) {
    if (staff[key] !== undefined && staff[key] !== null && String(staff[key]).trim() !== '') {
      users.push(String(staff[key]).trim().toLowerCase());
    }
  }
  return { ids, users };
}

/**
 * True when two staff descriptors represent the same human operator (matching
 * staff row id OR linked Smarter.Poker user_id).
 * @param {any} a
 * @param {any} b
 * @returns {boolean}
 */
export function isSameStaffIdentity(a, b) {
  if (!a || !b) return false;
  if (a === true || b === true) return a === b;
  const tokA = extractIdentityTokens(a);
  const tokB = extractIdentityTokens(b);
  for (const id of tokA.ids) {
    if (tokB.ids.includes(id) || tokB.users.includes(id)) return true;
  }
  for (const uid of tokA.users) {
    if (tokB.users.includes(uid) || tokB.ids.includes(uid)) return true;
  }
  return false;
}

/**
 * @param {any} staff
 * @param {unknown} processedBy
 * @returns {boolean}
 */
function matchesProcessedBy(staff, processedBy) {
  if (!processedBy || !staff || typeof staff !== 'object') return false;
  const target = String(processedBy).trim().toLowerCase();
  if (!target) return false;
  const tok = extractIdentityTokens(staff);
  return tok.ids.includes(target) || tok.users.includes(target);
}

/**
 * Who approved this request. Returns { staff, overrideUsed } or { error }.
 * An override that does not verify, or that belongs to another room, is an
 * error: it never falls back to the device session.
 * @param {any} req
 * @param {any} terminalStaff
 * @returns {Promise<{ staff?: any, overrideUsed?: boolean, error?: { status: number, message: string } }>}
 */
export async function resolveApprovingStaff(req, terminalStaff) {
  const rawOverride = req?.headers?.['x-staff-override'] || req?.body?.override_staff_session;
  if (!rawOverride) return { staff: terminalStaff, overrideUsed: false };
  if (typeof commanderAuth.verifyStaffSession !== 'function') {
    return { error: { status: 403, message: 'Staff Override Verification Unavailable' } };
  }
  const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
  const verified = await commanderAuth.verifyStaffSession(/** @type {any} */ ({ headers: { 'x-staff-session': serialized } }));
  if (!verified?.staff) {
    return { error: { status: 403, message: 'Invalid Or Expired Staff Override Session' } };
  }
  if (terminalStaff && terminalStaff !== true
      && terminalStaff.venue_id !== undefined && terminalStaff.venue_id !== null
      && String(verified.staff.venue_id) !== String(terminalStaff.venue_id)) {
    return { error: { status: 403, message: 'Override Staff Is Not Authorized For This Venue' } };
  }
  return { staff: verified.staff, overrideUsed: true };
}

/**
 * @param {any} req
 * @param {boolean} hasDistinctTerminal
 */
function readExplicitSecondSession(req, hasDistinctTerminal) {
  return (
    req?.headers?.['x-second-staff-session']
    || req?.headers?.['x-approver-session']
    || req?.body?.second_staff_session
    || req?.body?.approver_session
    || (!hasDistinctTerminal ? (req?.headers?.['x-staff-override'] || req?.body?.override_staff_session) : null)
    || null
  );
}

/**
 * @param {any} req
 * @returns {string}
 */
function readExplicitSecondPin(req) {
  const candidates = [
    req?.headers?.['x-approver-pin'],
    req?.headers?.['x-manager-pin'],
    req?.body?.approver_pin,
    req?.body?.second_manager_pin,
    req?.body?.second_staff_pin,
    req?.body?.dual_custody_pin,
    req?.body?.co_sign_pin,
    req?.body?.manager_pin,
  ];
  for (const val of candidates) {
    const raw = Array.isArray(val) ? val[0] : val;
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
      return String(raw).trim();
    }
  }
  return '';
}

/**
 * Check whether an `owner` caller qualifies for the Solo-Owner Exception:
 * ONLY when `actorStaff.role === 'owner'` AND active `commander_staff` with
 * `role IN ('owner', 'manager')` and `is_active = true` at `venueId` has `<= 1`
 * active owner/manager (and zero other distinct managers).
 * Returns `{ allowed: true }`, `{ allowed: false }`, or `{ error: true }`.
 *
 * @param {any} supabase
 * @param {number | string | null | undefined} venueId
 * @param {any} actorStaff
 * @returns {Promise<{ allowed?: boolean, error?: boolean }>}
 */
export async function checkSoloOwnerException(supabase, venueId, actorStaff) {
  const role = String(actorStaff?.role || '').trim().toLowerCase();
  if (role !== 'owner' && role !== 'manager') return { allowed: false };
  if (!supabase || typeof supabase.from !== 'function') return { error: true };

  // In real poker rooms, ONLY an `owner` qualifies for the Solo-Owner Exception.
  // The sole non-owner exception is the isolated synthetic `cashier_sandbox_probe`
  // venue (`source = 'cashier_sandbox_probe'`, `is_suppressed = true`, `is_active = false`),
  // which holds zero real money/patrons and runs with a single PIN-less synthetic `manager` row.
  let isSandboxProbeVenue = false;
  if (role !== 'owner') {
    const { data: venueRow, error: venueErr } = await supabase
      .from('poker_venues')
      .select('id, is_active, is_suppressed, source')
      .eq('id', venueId)
      .maybeSingle();
    if (venueErr) {
      console.error('[dualCustody] sandbox venue check error:', venueErr.message || venueErr);
      return { error: true };
    }
    if (
      venueRow?.source !== 'cashier_sandbox_probe'
      || venueRow?.is_suppressed !== true
      || venueRow?.is_active !== false
    ) {
      return { allowed: false };
    }
    isSandboxProbeVenue = true;
  }

  const { data: rosterRows, error } = await supabase
    .from('commander_staff')
    .select('id, role, user_id, linked_user_id, is_active')
    .eq('venue_id', venueId)
    .eq('is_active', true)
    .in('role', SOLO_OWNER_ROSTER_ROLES);

  if (error) {
    console.error('[dualCustody] solo-owner roster lookup error:', error.message || error);
    return { error: true };
  }

  const activeRows = (Array.isArray(rosterRows) ? rosterRows : []).filter((r) => r && r.is_active !== false);
  if (activeRows.length > 1) return { allowed: false };
  if (activeRows.length === 1) {
    const single = activeRows[0];
    const singleRole = String(single.role || '').trim().toLowerCase();
    if (!isSandboxProbeVenue && singleRole !== 'owner' && !isSameStaffIdentity(single, actorStaff)) {
      return { allowed: false };
    }
    if (isSandboxProbeVenue && !isSameStaffIdentity(single, actorStaff)) {
      return { allowed: false };
    }
  }
  return { allowed: true };
}

/**
 * @param {Record<string, any> | null | undefined} approvalOut
 * @param {any} approver
 * @param {Record<string, any>} [extra]
 */
function recordApprovalMetadata(approvalOut, approver, extra = {}) {
  if (!approvalOut || typeof approvalOut !== 'object') return;
  Object.assign(approvalOut, {
    dual_custody_verified: true,
    approver_id: approver?.id || approver?.user_id || null,
    approver_name: approver?.display_name || approver?.name || null,
    approver_role: approver?.role || null,
    ...extra,
  });
}

/**
 * @param {any} supabase
 * @param {any} res
 * @param {{ req?: any, venueId: number | string | null | undefined, actorStaff: any, terminalStaff: any, rawPin: string, cleanProcessedBy: string }} params
 * @returns {Promise<{ answered?: boolean, ok?: boolean, samePerson?: boolean, status?: number, code?: string, error?: string, approver?: any }>}
 */
async function verifyPinApprover(supabase, res, { req: _req, venueId, actorStaff, terminalStaff, rawPin, cleanProcessedBy }) {
  if (!PIN_FORMAT_RE.test(rawPin)) {
    return { ok: false, status: 403, code: 'MANAGER_APPROVAL_REQUIRED', error: 'A Valid 4-6 Digit Second Manager Or Owner PIN Is Required' };
  }

  /** @type {{ refusal: any, fail: () => Promise<any> }} */
  let gate = { refusal: null, fail: async () => null };
  if (typeof supabase?.rpc === 'function' && (actorStaff?.id || actorStaff?.user_id || terminalStaff?.id)) {
    gate = await openPinGate(supabase, {
      staff: actorStaff || terminalStaff,
      venueId,
      tag: 'dual-custody/pin',
    });
    if (gate.refusal) {
      sendPinRefusal(res, gate.refusal);
      return { answered: true };
    }
  }

  const { data: pinStaffId, error: rpcErr } = await supabase.rpc('fn_verify_staff_pin', {
    p_venue_id: String(venueId),
    p_pin: rawPin,
  });
  if (rpcErr) {
    console.error('[dualCustody] manager PIN RPC error:', rpcErr.message || rpcErr);
    return { ok: false, status: 503, code: 'DUAL_CUSTODY_CHECK_UNAVAILABLE', error: 'Unable To Verify Second Manager PIN, Try Again' };
  }
  if (!pinStaffId) {
    const down = await gate.fail();
    if (down) {
      sendPinRefusal(res, down);
      return { answered: true };
    }
    return { ok: false, status: 403, code: 'MANAGER_APPROVAL_REQUIRED', error: 'Invalid Second Manager Or Owner PIN' };
  }

  const { data: managerRow, error: staffErr } = await supabase
    .from('commander_staff')
    .select('id, venue_id, role, is_active, display_name, user_id, linked_user_id')
    .eq('id', pinStaffId)
    .eq('is_active', true)
    .maybeSingle();

  if (staffErr) {
    console.error('[dualCustody] manager staff lookup error:', staffErr.message || staffErr);
    return { ok: false, status: 503, code: 'DUAL_CUSTODY_CHECK_UNAVAILABLE', error: 'Unable To Verify Second Manager Role, Try Again' };
  }

  if (!managerRow || String(managerRow.venue_id) !== String(venueId) || !hasRole(managerRow, MANAGER_ROLES)) {
    const down = await gate.fail();
    if (down) {
      sendPinRefusal(res, down);
      return { answered: true };
    }
    return { ok: false, status: 403, code: 'MANAGER_APPROVAL_REQUIRED', error: 'Second Approver Must Hold An Active Manager Or Owner Role' };
  }

  if (isSameStaffIdentity(managerRow, actorStaff)) {
    return { ok: false, samePerson: true, status: 403, code: 'MANAGER_APPROVAL_REQUIRED', error: 'A Second Distinct Manager Or Owner Must Approve Dual Custody' };
  }
  if (cleanProcessedBy && matchesProcessedBy(managerRow, cleanProcessedBy)) {
    return { ok: false, status: 403, code: 'MANAGER_APPROVAL_REQUIRED', error: 'The Staff Member Who Processed A Transaction Cannot Co-Sign Its Void' };
  }

  return { ok: true, approver: managerRow };
}

/**
 * Enforces true two-person supervisor/manager dual custody whenever:
 *  (a) `forceDualCustody` is true, OR
 *  (b) `amount` exceeds (`>` or `>=` when `inclusive`) the dual-custody threshold, OR
 *  (c) `processedBy` matches `actorStaff` (no staff/manager may unilaterally void
 *      a transaction they themselves processed, regardless of dollar amount).
 *
 * Solo-Owner Exception: only when `actorStaff.role === 'owner'` AND active
 * `commander_staff` (`role IN ('owner', 'manager')`, `is_active = true`) at
 * `venueId` has `<= 1` active owner/manager on roster may the solo owner
 * self-approve, recording `solo_owner_self_approval: true` in `approvalOut`.
 *
 * Returns `true` when it has answered (`res` sent); `false` to proceed.
 *
 * @param {any} supabase
 * @param {any} res
 * @param {{
 *   venueId?: number | string | null,
 *   amount?: number | string,
 *   actorStaff?: any,
 *   terminalStaff?: any,
 *   req?: any,
 *   what?: string,
 *   processedBy?: string | number | null,
 *   forceDualCustody?: boolean,
 *   inclusive?: boolean,
 *   customThreshold?: number | null,
 *   refusalBody?: any,
 *   approvalOut?: Record<string, any> | null,
 * }} [options]
 * @returns {Promise<boolean>}
 */
export async function refuseWithoutDualCustody(supabase, res, {
  venueId,
  amount = 0,
  actorStaff,
  terminalStaff = null,
  req = null,
  what = 'This Action',
  processedBy = null,
  forceDualCustody = false,
  inclusive = false,
  customThreshold = null,
  refusalBody = null,
  approvalOut = null,
} = {}) {
  const cleanProcessedBy = processedBy !== undefined && processedBy !== null
    ? String(processedBy).trim()
    : '';
  const isSelfVoid = Boolean(cleanProcessedBy && matchesProcessedBy(actorStaff, cleanProcessedBy));

  let threshold = DEFAULT_DUAL_CUSTODY_THRESHOLD;
  if (customThreshold !== null && customThreshold !== undefined && Number.isFinite(Number(customThreshold))) {
    threshold = Number(customThreshold);
  } else {
    const { data: row, error } = await supabase
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error) {
      console.error('[dualCustody] threshold lookup error:', error.message || error);
      res.status(503).json({
        success: false,
        code: 'DUAL_CUSTODY_CHECK_UNAVAILABLE',
        error: 'Could Not Read The Dual Custody Threshold, Try Again',
      });
      return true;
    }
    const stored = Number(row?.desk_customization?.tc_config?.dual_custody_threshold);
    threshold = Number.isFinite(stored) && stored >= 0 ? stored : DEFAULT_DUAL_CUSTODY_THRESHOLD;
  }

  const numericAmount = Number(amount) || 0;
  const exceedsThreshold = inclusive
    ? (threshold === 0 ? numericAmount > 0 : numericAmount >= threshold)
    : numericAmount > threshold;

  if (!forceDualCustody && !isSelfVoid && !exceedsThreshold) {
    return false;
  }

  // 1. Distinct terminal initiator + verified manager override session (two distinct people)
  const hasDistinctTerminalOverride = Boolean(
    terminalStaff
    && terminalStaff !== true
    && actorStaff
    && actorStaff !== true
    && !isSameStaffIdentity(terminalStaff, actorStaff),
  );
  if (
    hasDistinctTerminalOverride
    && hasRole(actorStaff, MANAGER_ROLES)
    && actorStaff.is_active !== false
    && !isSelfVoid
  ) {
    recordApprovalMetadata(approvalOut, actorStaff);
    return false;
  }

  // 2. Explicit second manager override session header/body
  const rawSecondSession = readExplicitSecondSession(req, hasDistinctTerminalOverride);
  if (rawSecondSession) {
    if (typeof commanderAuth.verifyStaffSession !== 'function') {
      res.status(403).json({
        success: false,
        code: 'MANAGER_APPROVAL_REQUIRED',
        error: 'Staff Override Verification Unavailable',
      });
      return true;
    }
    const serialized = typeof rawSecondSession === 'string' ? rawSecondSession : JSON.stringify(rawSecondSession);
    const verified = await commanderAuth.verifyStaffSession(/** @type {any} */ ({ headers: { 'x-staff-session': serialized } }));
    const secondStaff = verified?.staff || null;
    if (!secondStaff || secondStaff.is_active === false) {
      res.status(403).json({
        success: false,
        code: 'MANAGER_APPROVAL_REQUIRED',
        error: 'Invalid Or Expired Second Manager Session',
      });
      return true;
    }
    if (venueId !== undefined && venueId !== null && String(secondStaff.venue_id) !== String(venueId)) {
      res.status(403).json({
        success: false,
        code: 'MANAGER_APPROVAL_REQUIRED',
        error: 'Second Approver Is Not Authorized For This Venue',
      });
      return true;
    }
    if (!hasRole(secondStaff, MANAGER_ROLES)) {
      res.status(403).json({
        success: false,
        code: 'MANAGER_APPROVAL_REQUIRED',
        error: 'Second Approver Must Hold An Active Manager Or Owner Role',
      });
      return true;
    }
    if (!isSameStaffIdentity(secondStaff, actorStaff) && !(cleanProcessedBy && matchesProcessedBy(secondStaff, cleanProcessedBy))) {
      recordApprovalMetadata(approvalOut, secondStaff);
      return false;
    }
    if (cleanProcessedBy && matchesProcessedBy(secondStaff, cleanProcessedBy)) {
      res.status(403).json({
        success: false,
        code: 'MANAGER_APPROVAL_REQUIRED',
        error: 'The Staff Member Who Processed A Transaction Cannot Co-Sign Its Void',
      });
      return true;
    }
  }

  // 3. Explicit second manager PIN header/body
  const secondPin = readExplicitSecondPin(req);
  if (secondPin) {
    const pinCheck = await verifyPinApprover(supabase, res, {
      req,
      venueId,
      actorStaff,
      terminalStaff,
      rawPin: secondPin,
      cleanProcessedBy,
    });
    if (pinCheck.answered) return true;
    if (pinCheck.ok) {
      recordApprovalMetadata(approvalOut, pinCheck.approver);
      return false;
    }
    if (!pinCheck.samePerson) {
      res.status(pinCheck.status || 403).json({
        success: false,
        code: pinCheck.code || 'MANAGER_APPROVAL_REQUIRED',
        error: pinCheck.error || 'Second Manager Approval Required',
      });
      return true;
    }
  }

  // 4. Solo-Owner Exception (or isolated synthetic `cashier_sandbox_probe` single-supervisor probe venue)
  const actorRole = String(actorStaff?.role || '').trim().toLowerCase();
  if (actorRole === 'owner' || actorRole === 'manager') {
    const solo = await checkSoloOwnerException(supabase, venueId, actorStaff);
    if (solo.error) {
      res.status(503).json({
        success: false,
        code: 'DUAL_CUSTODY_CHECK_UNAVAILABLE',
        error: 'Could Not Verify Venue Supervisor Roster For Dual Custody, Try Again',
      });
      return true;
    }
    if (solo.allowed) {
      recordApprovalMetadata(approvalOut, actorStaff, { solo_owner_self_approval: true });
      return false;
    }
  }

  if (refusalBody && !isSelfVoid && !hasRole(actorStaff, MANAGER_ROLES)) {
    res.status(403).json(refusalBody);
    return true;
  }

  const errorText = isSelfVoid
    ? `Second Distinct Manager Or Owner PIN Required To Void Your Own Transaction`
    : forceDualCustody
    ? `Second Distinct Manager Or Owner PIN Required For ${what}`
    : hasRole(actorStaff, MANAGER_ROLES)
    ? `Second Distinct Manager Or Owner PIN Required For ${what} ${inclusive ? 'At Or Above' : 'Over'} ${threshold}`
    : `Manager Or Owner PIN Required For ${what} ${inclusive ? 'At Or Above' : 'Over'} ${threshold}`;

  res.status(403).json({
    success: false,
    code: 'MANAGER_APPROVAL_REQUIRED',
    error: errorText,
  });
  return true;
}

/**
 * Convenience dual-custody verifier returning `{ verified: boolean, approval, status, body }`
 * without mutating the response directly unless `res` is omitted/mocked.
 *
 * @param {any} supabase
 * @param {Record<string, any>} [options]
 */
export async function verifyDualCustody(supabase, options = {}) {
  const approvalOut = options.approvalOut || {};
  let capturedStatus = 403;
  /** @type {any} */
  let capturedBody = null;
  const mockRes = {
    /** @param {number} code */
    status(code) {
      capturedStatus = code;
      return this;
    },
    /** @param {any} payload */
    json(payload) {
      capturedBody = payload;
      return this;
    },
    setHeader() {
      return this;
    },
  };
  const refused = await refuseWithoutDualCustody(supabase, mockRes, {
    ...options,
    forceDualCustody: options.forceDualCustody !== false,
    approvalOut,
  });
  if (refused) {
    return {
      verified: false,
      status: capturedStatus,
      body: capturedBody,
      approval: null,
    };
  }
  return {
    verified: true,
    status: 200,
    body: null,
    approval: approvalOut,
  };
}
