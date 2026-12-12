/**
 * Commander Member Private ID Images API
 * GET    /api/members/[id]/id-images?side=front|back     - Stream private ID image inline
 * POST   /api/members/[id]/id-images                     - Store front/back ID image(s) privately
 * DELETE /api/members/[id]/id-images?side=front|back|all - Remove stored ID image(s)
 *
 * ID photographs never touch the client device camera roll or public URLs.
 * Every access requires verified staff auth, CASHIER_VIEW_ROLES, and same-venue
 * ownership, and every response carries `Cache-Control: private, no-store` and
 * `X-Content-Type-Options: nosniff`.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { recordStaffAction } from '../../../../src/lib/commander/staffAudit';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  VALID_ID_SIDES,
  normalizeIdImageInput,
  isMemberIdObjectPathForVenue,
  idImageContentTypeForPath,
  uploadMemberIdImage,
  downloadMemberIdImage,
  removeMemberIdImages,
} from '../../../../src/lib/commander/memberIdStorage';

export const config = {
  api: { bodyParser: { sizeLimit: '14mb' } },
};

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/[id]/id-images');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function isLawfullyErasedMember(member) {
  if (!member || typeof member !== 'object') return false;
  return (
    String(member.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:') ||
    (String(member.first_name || '') === 'REDACTED' && String(member.last_name || '') === 'ERASURE')
  );
}

async function binaryToBuffer(raw) {
  if (Buffer.isBuffer(raw)) return raw;
  if (raw instanceof Uint8Array) return Buffer.from(raw);
  if (raw instanceof ArrayBuffer) return Buffer.from(raw);
  if (raw && typeof raw.arrayBuffer === 'function') {
    return Buffer.from(await raw.arrayBuffer());
  }
  throw new Error('Member ID Image Payload Could Not Be Decoded');
}

function memberDisplayName(member) {
  return [member?.first_name, member?.last_name].filter(Boolean).join(' ').trim() || String(member?.id || 'Member');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
      res.setHeader('Allow', ['GET', 'POST', 'DELETE']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Member ID Images')) return;

    const id = typeof req.query?.id === 'string' ? req.query.id.trim() : String(req.query?.id || '').trim();
    if (!id) {
      return res.status(400).json({ success: false, error: 'Member ID Is Required' });
    }

    const sb = getSupabase();
    const { data: member, error: memberErr } = await sb
      .from('commander_members')
      .select('id, venue_id, first_name, last_name, notes, id_front_storage_path, id_back_storage_path, id_images_captured_at')
      .eq('id', id)
      .maybeSingle();

    if (memberErr) {
      console.warn('[members/[id]/id-images] member lookup error:', memberErr.message || memberErr);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
    if (!member) {
      return res.status(404).json({ success: false, error: 'Member Not Found' });
    }

    if (denyCrossVenue(res, staff, member, 'Member')) return;

    if (req.method === 'GET') {
      return handleGet(req, res, sb, member);
    }
    if (req.method === 'POST') {
      return handlePost(req, res, sb, staff, member);
    }
    return handleDelete(req, res, sb, staff, member);
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] members/[id]/id-images:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}

async function handleGet(req, res, sb, member) {
  const side = String(req.query?.side || '').trim().toLowerCase();
  if (!VALID_ID_SIDES.includes(side)) {
    return res.status(400).json({ success: false, error: 'Side Must Be Front Or Back' });
  }

  const storagePath = side === 'front' ? member.id_front_storage_path : member.id_back_storage_path;
  if (!storagePath) {
    return res.status(404).json({ success: false, error: 'Member ID Image Not Found' });
  }

  if (!isMemberIdObjectPathForVenue(storagePath, member.venue_id, member.id)) {
    console.warn('[members/[id]/id-images] storage path outside member venue refused:', member.id);
    return res.status(409).json({ success: false, error: 'Member ID Image Path Is Invalid' });
  }

  const contentType = idImageContentTypeForPath(storagePath);
  if (!contentType) {
    return res.status(409).json({ success: false, error: 'Member ID Image Path Is Invalid' });
  }

  const blob = await downloadMemberIdImage(sb, storagePath);
  const buffer = await binaryToBuffer(blob);

  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Content-Length', buffer.length);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.status(200).send(buffer);
}

async function handlePost(req, res, sb, staff, member) {
  if (isLawfullyErasedMember(member)) {
    return res.status(409).json({
      success: false,
      code: 'ALREADY_ERASED',
      error: 'Cannot Modify A Lawfully Erased Member Record',
    });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const rawSides = {};

  if (body.side !== undefined && body.side !== null && String(body.side).trim() !== '') {
    const singleSide = String(body.side).trim().toLowerCase();
    if (!VALID_ID_SIDES.includes(singleSide)) {
      return res.status(400).json({ success: false, error: 'Side Must Be Front Or Back' });
    }
    rawSides[singleSide] = { data: body.data, contentType: body.contentType };
  } else {
    if (body.front !== undefined && body.front !== null) rawSides.front = body.front;
    if (body.back !== undefined && body.back !== null) rawSides.back = body.back;
  }

  const requestedSides = Object.keys(rawSides);
  if (requestedSides.length === 0) {
    return res.status(400).json({ success: false, error: 'At Least One Member ID Image Side Is Required' });
  }

  const validated = {};
  for (const side of requestedSides) {
    const parsed = normalizeIdImageInput(rawSides[side]);
    if (!parsed.ok) {
      return res.status(400).json({ success: false, error: parsed.error });
    }
    validated[side] = parsed;
  }

  const uploaded = {};
  const uploadedPaths = [];
  try {
    for (const side of requestedSides) {
      const normalized = validated[side];
      const objectPath = await uploadMemberIdImage(sb, {
        venueId: member.venue_id,
        memberId: member.id,
        side,
        buffer: normalized.buffer,
        contentType: normalized.contentType,
        ext: normalized.ext,
      });
      uploaded[side] = objectPath;
      uploadedPaths.push(objectPath);
    }
  } catch (uploadErr) {
    if (uploadedPaths.length > 0) {
      const cleanup = await removeMemberIdImages(sb, uploadedPaths);
      if (cleanup.error) {
        console.warn('[members/[id]/id-images] upload rollback cleanup warning:', cleanup.error.message || cleanup.error);
      }
    }
    console.warn('[members/[id]/id-images] upload error:', uploadErr?.message || uploadErr);
    return res.status(500).json({ success: false, error: 'Failed To Store Member ID Image' });
  }

  const nowIso = new Date().toISOString();
  const updates = {
    id_images_captured_at: nowIso,
    updated_at: nowIso,
  };
  if (uploaded.front) updates.id_front_storage_path = uploaded.front;
  if (uploaded.back) updates.id_back_storage_path = uploaded.back;

  const { data: updated, error: updateErr } = await sb
    .from('commander_members')
    .update(updates)
    .eq('id', member.id)
    .eq('venue_id', member.venue_id)
    .select('id, id_front_storage_path, id_back_storage_path, id_images_captured_at')
    .maybeSingle();

  if (updateErr || !updated) {
    const cleanup = await removeMemberIdImages(sb, uploadedPaths);
    if (cleanup.error) {
      console.warn('[members/[id]/id-images] rollback cleanup warning:', cleanup.error.message || cleanup.error);
    }
    console.warn('[members/[id]/id-images] db update error:', updateErr?.message || 'No Row Updated');
    return res.status(500).json({ success: false, error: 'Failed To Save Member ID Image Record' });
  }

  const replacedPaths = [];
  if (
    uploaded.front &&
    member.id_front_storage_path &&
    member.id_front_storage_path !== uploaded.front &&
    isMemberIdObjectPathForVenue(member.id_front_storage_path, member.venue_id, member.id)
  ) {
    replacedPaths.push(member.id_front_storage_path);
  }
  if (
    uploaded.back &&
    member.id_back_storage_path &&
    member.id_back_storage_path !== uploaded.back &&
    isMemberIdObjectPathForVenue(member.id_back_storage_path, member.venue_id, member.id)
  ) {
    replacedPaths.push(member.id_back_storage_path);
  }
  if (replacedPaths.length > 0) {
    const rmRes = await removeMemberIdImages(sb, replacedPaths);
    if (rmRes.error) {
      console.warn('[members/[id]/id-images] old object cleanup warning:', rmRes.error.message || rmRes.error);
    }
  }

  const frontPath = updated.id_front_storage_path || null;
  const backPath = updated.id_back_storage_path || null;
  const capturedAt = updated.id_images_captured_at || null;
  const hasFront = Boolean(frontPath);
  const hasBack = Boolean(backPath);

  await recordStaffAction({
    staff,
    req,
    category: 'members',
    action: 'member_id_images_saved',
    targetType: 'member',
    targetId: member.id,
    targetName: memberDisplayName(member),
    changes: { sides: requestedSides, has_front: hasFront, has_back: hasBack },
    metadata: { sides: requestedSides, has_front: hasFront, has_back: hasBack },
    message: 'Member ID Images Saved',
  });

  return res.status(200).json({
    success: true,
    data: {
      id_front_storage_path: frontPath,
      id_back_storage_path: backPath,
      id_images_captured_at: capturedAt,
      has_front: hasFront,
      has_back: hasBack,
    },
  });
}

async function handleDelete(req, res, sb, staff, member) {
  if (isLawfullyErasedMember(member)) {
    return res.status(409).json({
      success: false,
      code: 'ALREADY_ERASED',
      error: 'Cannot Modify A Lawfully Erased Member Record',
    });
  }

  const rawSide = req.query?.side === undefined || req.query?.side === ''
    ? 'all'
    : String(req.query.side).trim().toLowerCase();

  if (!['front', 'back', 'all'].includes(rawSide)) {
    return res.status(400).json({ success: false, error: 'Side Must Be Front, Back, Or All' });
  }

  const removeFront = rawSide === 'front' || rawSide === 'all';
  const removeBack = rawSide === 'back' || rawSide === 'all';

  const pathsToRemove = [];
  if (
    removeFront &&
    member.id_front_storage_path &&
    isMemberIdObjectPathForVenue(member.id_front_storage_path, member.venue_id, member.id)
  ) {
    pathsToRemove.push(member.id_front_storage_path);
  }
  if (
    removeBack &&
    member.id_back_storage_path &&
    isMemberIdObjectPathForVenue(member.id_back_storage_path, member.venue_id, member.id)
  ) {
    pathsToRemove.push(member.id_back_storage_path);
  }

  if (pathsToRemove.length > 0) {
    const rmRes = await removeMemberIdImages(sb, pathsToRemove);
    if (rmRes.error) {
      console.warn('[members/[id]/id-images] storage delete error:', rmRes.error.message || rmRes.error);
      return res.status(500).json({ success: false, error: 'Failed To Remove Member ID Image' });
    }
  }

  const nextFront = removeFront ? null : (member.id_front_storage_path || null);
  const nextBack = removeBack ? null : (member.id_back_storage_path || null);
  const nextCapturedAt = !nextFront && !nextBack ? null : (member.id_images_captured_at || null);

  const { data: updated, error: updateErr } = await sb
    .from('commander_members')
    .update({
      id_front_storage_path: nextFront,
      id_back_storage_path: nextBack,
      id_images_captured_at: nextCapturedAt,
      updated_at: new Date().toISOString(),
    })
    .eq('id', member.id)
    .eq('venue_id', member.venue_id)
    .select('id, id_front_storage_path, id_back_storage_path, id_images_captured_at')
    .maybeSingle();

  if (updateErr || !updated) {
    console.warn('[members/[id]/id-images] delete db update error:', updateErr?.message || 'No Row Updated');
    return res.status(500).json({ success: false, error: 'Failed To Clear Member ID Image Record' });
  }

  const frontPath = updated.id_front_storage_path || null;
  const backPath = updated.id_back_storage_path || null;
  const capturedAt = updated.id_images_captured_at || null;
  const hasFront = Boolean(frontPath);
  const hasBack = Boolean(backPath);

  await recordStaffAction({
    staff,
    req,
    category: 'members',
    action: 'member_id_images_removed',
    targetType: 'member',
    targetId: member.id,
    targetName: memberDisplayName(member),
    changes: { side: rawSide, has_front: hasFront, has_back: hasBack },
    metadata: { side: rawSide, has_front: hasFront, has_back: hasBack },
    message: 'Member ID Images Removed',
  });

  return res.status(200).json({
    success: true,
    data: {
      id_front_storage_path: frontPath,
      id_back_storage_path: backPath,
      id_images_captured_at: capturedAt,
      has_front: hasFront,
      has_back: hasBack,
    },
  });
}
