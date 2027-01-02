/**
 * Staff FIDO2 / WebAuthn Hardware Passkeys API (#18)
 * GET  /api/commander/staff/webauthn?venue_id=...[&staff_id=...]
 *      Lists registered passkey credentials for staff
 * POST /api/commander/staff/webauthn
 *      Actions:
 *        - challenge: Mints single-use 120s base64url challenge in commander_webauthn_challenges
 *        - register:  Registers SPKI public key (ES256 / RS256) in commander_staff_webauthn_credentials
 *        - verify:    Verifies WebAuthn authenticatorData + clientDataJSON + cryptographic signature
 *        - revoke:    Deactivates a passkey credential (is_active = false)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { hasRole, MANAGER_ROLES, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { isClubJaqkDemoStaff } from '../../../src/lib/commander/clubJaqkDemo24x7';
import {
  WEBAUTHN_PURPOSES,
  mintWebAuthnChallenge,
  registerStaffWebAuthnCredential,
  verifyStaffWebAuthnAssertion,
  resolveExpectedWebAuthnContext,
} from '../../../src/lib/commander/webauthnPasskey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('staff/webauthn');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const rawVenueId = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Staff Passkeys')) return;

    const sb = getSupabase();
    const callerStaffId = staff.id || staff.user_id || staff.linked_user_id || null;
    const callerIsManager = hasRole(staff, MANAGER_ROLES);

    if (req.method === 'GET') {
      const targetStaffId = req.query?.staff_id ? String(req.query.staff_id).trim() : null;
      if (targetStaffId && String(targetStaffId) !== String(callerStaffId) && !callerIsManager) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Manager Role Required To Inspect Another Staff Member\'s Passkeys' },
        });
      }

      let q = sb
        .from('commander_staff_webauthn_credentials')
        .select('id, venue_id, staff_id, credential_id, algorithm, sign_count, transports, device_label, is_active, last_used_at, created_at')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(200);

      if (targetStaffId) {
        q = q.eq('staff_id', targetStaffId);
      } else if (!callerIsManager && callerStaffId) {
        q = q.eq('staff_id', callerStaffId);
      }

      if (req.query?.include_revoked !== 'true') {
        q = q.eq('is_active', true);
      }

      const { data: credentials, error } = await q;
      if (error) throw error;

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          credentials: credentials || [],
        },
      });
    }

    // POST actions: challenge | register | verify | revoke
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    if (isClubJaqkDemoStaff(staff) && (action === 'register' || action === 'revoke' || (action === 'challenge' && String(body.purpose || '').trim().toLowerCase() === 'register'))) {
      return res.status(403).json({
        success: false,
        demo_protected: true,
        error: {
          code: 'DEMO_PROTECTED',
          message: 'Hardware Passkey Enrollment Is Disabled On The Shared Club JAQK Sample Account',
        },
      });
    }
    const { rpId, allowedOrigins } = resolveExpectedWebAuthnContext(req, {
      expectedRpId: body.rp_id,
      expectedOrigin: body.expected_origin,
    });

    if (action === 'challenge') {
      const purpose = String(body.purpose || 'override').trim().toLowerCase();
      if (!WEBAUTHN_PURPOSES.includes(purpose)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_PURPOSE',
            message: `purpose Must Be One Of: ${WEBAUTHN_PURPOSES.join(', ')}`,
          },
        });
      }

      const targetStaffId = body.staff_id ? String(body.staff_id).trim() : (purpose === 'register' ? callerStaffId : null);
      if (purpose === 'register' && targetStaffId && String(targetStaffId) !== String(callerStaffId) && !callerIsManager) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Manager Role Required To Mint Registration Challenge For Another Staff Member' },
        });
      }

      const challengeRecord = await mintWebAuthnChallenge(sb, {
        venueId,
        staffId: targetStaffId,
        purpose,
        actionScope: body.action_scope || null,
      });

      return res.status(200).json({
        success: true,
        data: {
          ...challengeRecord,
          rp_id: rpId,
        },
      });
    }

    if (action === 'register') {
      const targetStaffId = body.staff_id ? String(body.staff_id).trim() : callerStaffId;
      if (!targetStaffId) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_STAFF_ID', message: 'Staff ID Required For Passkey Registration' },
        });
      }
      if (String(targetStaffId) !== String(callerStaffId) && !callerIsManager) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Manager Role Required To Register Passkey For Another Staff Member' },
        });
      }

      // Verify target staff belongs to this venue and is active
      const { data: staffRow, error: staffErr } = await sb
        .from('commander_staff')
        .select('id, venue_id, display_name, role, is_active')
        .eq('id', targetStaffId)
        .eq('venue_id', venueId)
        .maybeSingle();
      if (staffErr) throw staffErr;
      if (!staffRow || staffRow.is_active === false) {
        return res.status(404).json({
          success: false,
          error: { code: 'STAFF_NOT_FOUND', message: 'Active Staff Member Not Found At This Venue' },
        });
      }

      const regResult = await registerStaffWebAuthnCredential(sb, {
        venueId,
        staffId: targetStaffId,
        credentialId: body.credential_id,
        publicKeySpki: body.public_key_spki,
        algorithm: body.algorithm || 'ES256',
        signCount: body.sign_count ?? 0,
        transports: body.transports || [],
        deviceLabel: body.device_label || 'Supervisor Passkey',
        challenge: body.challenge || null,
        clientDataJSON: body.clientDataJSON || body.client_data_json || null,
        expectedOrigin: allowedOrigins,
      });

      if (!regResult.ok) {
        return res.status(regResult.status || 400).json({
          success: false,
          error: { code: regResult.code, message: regResult.message },
        });
      }

      await recordStaffAction({
        staff,
        req,
        category: 'security_passkey',
        action: 'register_webauthn_passkey',
        targetType: 'commander_staff_webauthn_credentials',
        targetId: regResult.credential?.id,
        targetName: staffRow.display_name || 'Staff',
        changes: {
          staff_id: targetStaffId,
          device_label: regResult.credential?.device_label,
          algorithm: regResult.credential?.algorithm,
        },
        message: `Registered FIDO2/WebAuthn Passkey (${regResult.credential?.device_label}) For ${staffRow.display_name || 'Staff'}`,
      });

      return res.status(201).json({
        success: true,
        data: { credential: regResult.credential },
      });
    }

    if (action === 'verify') {
      const purpose = body.purpose ? String(body.purpose).trim().toLowerCase() : null;
      const requiredRoles = body.require_manager === true ? MANAGER_ROLES : SUPERVISOR_ROLES;
      const verified = await verifyStaffWebAuthnAssertion(sb, {
        venueId,
        assertion: body.assertion || body,
        purpose,
        expectedRpId: rpId,
        expectedOrigin: allowedOrigins,
        requiredRoles,
      });

      if (!verified.valid) {
        return res.status(verified.status || 401).json({
          success: false,
          error: { code: verified.code, message: verified.message },
        });
      }

      await recordStaffAction({
        staff,
        req,
        category: 'security_passkey',
        action: 'verify_webauthn_passkey',
        targetType: 'commander_staff_webauthn_credentials',
        targetId: verified.credential_id,
        targetName: verified.staff?.display_name || 'Supervisor',
        changes: {
          purpose: verified.purpose,
          sign_count: verified.sign_count,
          action_scope: verified.action_scope,
        },
        message: `Hardware Passkey Verified For ${verified.staff?.display_name || 'Supervisor'} (${verified.purpose})`,
      });

      return res.status(200).json({
        success: true,
        data: {
          verified: true,
          staff: {
            id: verified.staff.id,
            venue_id: verified.staff.venue_id,
            display_name: verified.staff.display_name,
            role: verified.staff.role,
          },
          credential_id: verified.credential_id,
          device_label: verified.device_label,
          sign_count: verified.sign_count,
          purpose: verified.purpose,
          action_scope: verified.action_scope,
          verified_at: verified.verified_at,
        },
      });
    }

    if (action === 'revoke') {
      const id = body.id ? String(body.id).trim() : null;
      const credentialId = body.credential_id ? String(body.credential_id).trim() : null;
      if (!id && !credentialId) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_CREDENTIAL', message: 'Credential ID Is Required To Revoke Passkey' },
        });
      }

      let lookup = sb
        .from('commander_staff_webauthn_credentials')
        .select('id, venue_id, staff_id, credential_id, device_label, is_active')
        .eq('venue_id', venueId);
      lookup = id ? lookup.eq('id', id) : lookup.eq('credential_id', credentialId);
      const { data: target, error: findErr } = await lookup.maybeSingle();
      if (findErr) throw findErr;
      if (!target) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Passkey Credential Not Found' },
        });
      }

      if (String(target.staff_id) !== String(callerStaffId) && !callerIsManager) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Manager Role Required To Revoke Another Staff Member\'s Passkey' },
        });
      }

      const { data: revoked, error: revErr } = await sb
        .from('commander_staff_webauthn_credentials')
        .update({ is_active: false })
        .eq('id', target.id)
        .eq('venue_id', venueId)
        .select('id, staff_id, credential_id, device_label, is_active')
        .maybeSingle();
      if (revErr) throw revErr;

      await recordStaffAction({
        staff,
        req,
        category: 'security_passkey',
        action: 'revoke_webauthn_passkey',
        targetType: 'commander_staff_webauthn_credentials',
        targetId: target.id,
        targetName: target.device_label || 'Passkey',
        changes: { is_active: false },
        message: `Revoked FIDO2/WebAuthn Passkey (${target.device_label})`,
      });

      const revokedPayload = {
        success: true,
        data: { credential: revoked },
      };
      return res.status(200).json(revokedPayload);
    }

    return res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_ACTION',
        message: "Supported Actions Are 'Challenge', 'Register', 'Verify', And 'Revoke'",
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[staff/webauthn] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
