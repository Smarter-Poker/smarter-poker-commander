/** Calendar actions always resolve the signed room and its official, two-way page link. */
import { randomUUID } from 'node:crypto';
import { createClient } from '../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { guardStaff } from '../../src/lib/commander/auth';
import { denyNonDirector } from '../../src/lib/commander/tournamentRoles';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { fetchVenueTimeZone } from '../../src/lib/commander/venueTimeZone';
import { businessDayRange, isDateKey } from '../../src/lib/commander/businessDate';
import { logAction } from '../../src/lib/commander/audit';
import { clubSchedule, COVER_KEYS, eventCover, eventsForDay, shareCaption } from '../../src/lib/commander/calendarEvents';
import {
  buildFlyerSpec,
  buildFreerollSocialCaption,
  buildFreerollSocialStorySvg,
} from '../../src/lib/commander/freerollExports';

export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const fail = (res, code, message) => res.status(code).json({ success: false, error: { message } });
const ok = (res, data) => res.status(200).json({ success: true, data });
function checked(result) {
  if (result.error) throw result.error;
  return result.data;
}

export async function officialPage(db, venue) {
  const id = String(venue?.social_hub_page_id || '');
  if (!uuid.test(id)) return null;
  return checked(await db.from('social_pages').select('id,slug,name,owner_id')
    .eq('id', id).eq('linked_venue_id', String(venue.id)).eq('is_public', true).maybeSingle());
}

async function setCover(db, staff, body, res) {
  if (!uuid.test(body.id)) return fail(res, 400, 'Select A Saved Event');
  const venue = staff.venue_id;
  const event = checked(await db.from('commander_tournaments').select('id,settings,updated_at')
    .eq('venue_id', venue).eq('id', body.id).maybeSingle());
  if (!event) return fail(res, 404, 'Event Not Found');
  if (body.version !== event.updated_at) return fail(res, 409, 'Event Changed. Refresh And Try Again.');
  let cover = body.cover;
  if (body.upload) {
    if (typeof body.upload !== 'string' || body.upload.length > 4000000 ||
        !/^data:image\/(png|jpeg|webp);base64,/.test(body.upload)) return fail(res, 400, 'Choose A JPG, PNG Or WebP Image Up To 2.8 MB');
    const sharp = (await import('sharp')).default;
    let bytes;
    try {
      const file = sharp(Buffer.from(body.upload.split(',')[1], 'base64'), { limitInputPixels: 25000000 });
      const meta = await file.metadata();
      if (!['png', 'jpeg', 'webp'].includes(meta.format)) return fail(res, 400, 'Invalid Image Format');
      bytes = await file.rotate().resize(1500, 900, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 88 }).toBuffer();
    } catch {
      return fail(res, 400, 'Choose A Valid JPG, PNG Or WebP Image');
    }
    const key = 'tournaments/' + venue + '/' + randomUUID() + '.webp';
    const bucket = db.storage.from('social-media');
    checked(await bucket.upload(key, bytes, { contentType: 'image/webp', upsert: false }));
    cover = bucket.getPublicUrl(key).data.publicUrl;
  } else if (cover !== null && !COVER_KEYS.includes(cover)) {
    return fail(res, 400, 'Choose A Tournament Cover');
  }
  // Settings also holds the live clock. Refuse a concurrent writer, even when
  // that writer did not bump updated_at. Never accept a settings blob from the browser.
  const settings = { ...event.settings };
  if (cover === null) delete settings.calendar_cover;
  else settings.calendar_cover = cover;
  let write = db.from('commander_tournaments').update({ settings, updated_at: new Date().toISOString() })
    .eq('venue_id', venue).eq('id', event.id);
  write = event.settings === null ? write.is('settings', null) : write.eq('settings', JSON.stringify(event.settings));
  const saved = checked(await write.select('id').maybeSingle());
  if (!saved) return fail(res, 409, 'Event Changed. Reload Before Changing The Image.');
  await logAction({ action: 'update_tournament_cover', category: 'tournament' }, {
    venueId: venue, staffId: staff.id, targetType: 'commander_tournaments', targetId: event.id
  });
  return ok(res, { id: event.id, cover });
}

async function share(db, staff, page, body, res) {
  const venue = staff.venue_id;
  const day = body.day;
  if (!page?.owner_id || page.id !== body.pageId) return fail(res, 409, 'Check The Linked Club Page');
  if (!isDateKey(day) || (body.id != null && !uuid.test(body.id))) return fail(res, 400, 'Invalid Event Or Date');
  const zone = await fetchVenueTimeZone(db, venue);
  const range = businessDayRange(day, zone, 0);
  if (!range) return fail(res, 400, 'Invalid Event Date');
  let query = db.from('commander_tournaments')
    .select('id,venue_id,name,status,broadcast_to_smarter,scheduled_start,tournament_type,buyin_amount,buyin_fee,starting_chips,settings')
    .eq('venue_id', venue).eq('broadcast_to_smarter', true).is('settings->>test_batch', null)
    .gte('scheduled_start', range.start).lt('scheduled_start', range.end);
  if (body.id) query = query.eq('id', body.id);
  const rows = eventsForDay(checked(await query) || [], day, zone);
  if (!rows.length) return fail(res, 409, 'No Public Events Available');
  const caption = shareCaption(rows, page.name, zone);
  if (body.caption !== caption) return fail(res, 409, 'Schedule Changed. Review It Before Sharing.');
  const link = clubSchedule(page, body.id);
  const key = 'commander:calendar:' + page.id + ':' + (body.id || day);
  const payload = {
    content: caption + '\n' + link,
    media_urls: body.id ? [eventCover(rows[0], true)] : [],
    metadata: { publication_key: key, post_kind: body.id ? 'schedule' : 'day_schedule',
      tournament_id: body.id || null, scheduled_day: day, auto_synced: true },
    updated_at: new Date().toISOString()
  };
  // Keep the existing post and its reactions when staff share an edited event.
  let previous = db.from('social_page_posts').select('id').eq('page_id', page.id)
    .eq('content_type', 'event').eq('author_id', page.owner_id);
  previous = body.id ? previous.eq('metadata->>tournament_id', body.id).eq('metadata->>post_kind', 'schedule')
    : previous.eq('metadata->>publication_key', key);
  const post = checked(await previous.order('created_at', { ascending: false }).limit(1).maybeSingle());
  const result = post
    ? await db.from('social_page_posts').update(payload).eq('id', post.id).eq('page_id', page.id).select('id').maybeSingle()
    : await db.from('social_page_posts').insert({ ...payload, author_id: page.owner_id, page_id: page.id,
      content_type: 'event', visibility: 'public', is_approved: true, is_pinned: false }).select('id').maybeSingle();
  if (result.error?.code === '23505') return fail(res, 409, 'Already Shared. Refresh The Club Page.');
  const saved = checked(result);
  if (!saved?.id) return fail(res, 409, 'Could Not Confirm Club Post');
  await logAction({ action: 'share_tournament_schedule', category: 'tournament' }, {
    venueId: venue, staffId: staff.id, targetType: 'social_page_posts', targetId: saved.id
  });
  return ok(res, { postId: saved.id });
}

async function readFreerollQualificationsSafe(db, freerollId) {
  try {
    let q = db
      .from('commander_freeroll_qualifications')
      .select('id, freeroll_id, hours_logged, points_earned, is_qualified, is_alternate')
      .eq('freeroll_id', freerollId);
    if (typeof q?.limit === 'function') q = q.limit(1000);
    const res = await q;
    if (res?.error || !Array.isArray(res?.data)) return [];
    return res.data;
  } catch {
    return [];
  }
}

function buildFreerollSocialPack(freeroll, quals, venueName) {
  return {
    freeroll: {
      id: freeroll.id,
      name: freeroll.name,
      scheduled_date: freeroll.scheduled_date || null,
      status: freeroll.status || 'qualifying',
      prize_pool: Number(freeroll.prize_pool) || 0,
      qualification_type: freeroll.qualification_type || 'cash_hours',
      qualification_threshold: Number(freeroll.qualification_threshold) || 0,
    },
    caption: buildFreerollSocialCaption(freeroll, quals, { venueName }),
    story_svg: buildFreerollSocialStorySvg(freeroll, quals, { venueName }),
    flyer_spec: buildFlyerSpec(freeroll, venueName),
  };
}

async function getFreerollSocial(db, staff, venueRow, page, req, res) {
  const venueId = staff.venue_id;
  const venueName = page?.name || venueRow?.name || 'Poker Room';
  const freerollId = req.query.freeroll_id ? String(req.query.freeroll_id).trim() : '';
  const pageSummary = page ? { id: page.id, name: page.name, slug: page.slug } : null;

  if (freerollId) {
    if (!uuid.test(freerollId)) return fail(res, 400, 'Valid Freeroll ID Required');
    const freeroll = checked(
      await db
        .from('commander_freerolls')
        .select('*')
        .eq('venue_id', venueId)
        .eq('id', freerollId)
        .maybeSingle()
    );
    if (!freeroll) return fail(res, 404, 'Freeroll Not Found');
    const quals = await readFreerollQualificationsSafe(db, freeroll.id);
    return ok(res, {
      page: pageSummary,
      ...buildFreerollSocialPack(freeroll, quals, venueName),
    });
  }

  let listQuery = db
    .from('commander_freerolls')
    .select('*')
    .eq('venue_id', venueId);
  if (typeof listQuery?.order === 'function') {
    listQuery = listQuery.order('scheduled_date', { ascending: true });
  }
  if (typeof listQuery?.limit === 'function') {
    listQuery = listQuery.limit(25);
  }
  const allRows = (checked(await listQuery) || []).filter(
    (fr) => fr && !['cancelled', 'completed'].includes(String(fr.status || '').toLowerCase())
  );

  const items = await Promise.all(
    allRows.map(async (fr) => {
      const quals = await readFreerollQualificationsSafe(db, fr.id);
      return buildFreerollSocialPack(fr, quals, venueName);
    })
  );

  return ok(res, {
    page: pageSummary,
    freerolls: items,
  });
}

async function handleFreerollPost(db, staff, venueRow, page, body, res) {
  const venueId = staff.venue_id;
  const venueName = page?.name || venueRow?.name || 'Poker Room';

  if (body.action === 'preview_freeroll') {
    if (body.freeroll && typeof body.freeroll === 'object') {
      const inlineQuals = Array.isArray(body.qualifications) ? body.qualifications : [];
      return ok(res, buildFreerollSocialPack(body.freeroll, inlineQuals, venueName));
    }
    const targetId = String(body.freeroll_id || body.id || '').trim();
    if (!uuid.test(targetId)) return fail(res, 400, 'Valid Freeroll ID Required');
    const freeroll = checked(
      await db.from('commander_freerolls').select('*').eq('venue_id', venueId).eq('id', targetId).maybeSingle()
    );
    if (!freeroll) return fail(res, 404, 'Freeroll Not Found');
    const quals = await readFreerollQualificationsSafe(db, freeroll.id);
    return ok(res, buildFreerollSocialPack(freeroll, quals, venueName));
  }

  if (!page?.owner_id || (body.pageId && page.id !== body.pageId)) {
    return fail(res, 409, 'Check The Linked Club Page');
  }

  const freerollId = String(body.freeroll_id || body.id || '').trim();
  if (!uuid.test(freerollId)) return fail(res, 400, 'Valid Freeroll ID Required');
  const freeroll = checked(
    await db
      .from('commander_freerolls')
      .select('*')
      .eq('venue_id', venueId)
      .eq('id', freerollId)
      .maybeSingle()
  );
  if (!freeroll) return fail(res, 404, 'Freeroll Not Found');
  if (String(freeroll.status || '').toLowerCase() === 'cancelled') {
    return fail(res, 409, 'Cancelled Freerolls Cannot Be Shared');
  }

  const quals = await readFreerollQualificationsSafe(db, freeroll.id);
  const generatedCaption = buildFreerollSocialCaption(freeroll, quals, { venueName: page.name });
  const finalCaption =
    typeof body.caption === 'string' && body.caption.trim()
      ? body.caption.trim().slice(0, 2200)
      : generatedCaption;
  const publicLink = `https://commander.smarter.poker/commander/freerolls/public/${encodeURIComponent(freeroll.id)}`;
  const key = `commander:freeroll:${page.id}:${freeroll.id}`;
  const payload = {
    content: `${finalCaption}\n${publicLink}`,
    media_urls: [eventCover({ name: freeroll.name, tournament_type: 'freeroll', venue_id: venueId }, true)],
    metadata: {
      publication_key: key,
      post_kind: 'freeroll_schedule',
      freeroll_id: freeroll.id,
      auto_synced: true,
    },
    updated_at: new Date().toISOString(),
  };

  let previous = db
    .from('social_page_posts')
    .select('id')
    .eq('page_id', page.id)
    .eq('content_type', 'event')
    .eq('author_id', page.owner_id)
    .eq('metadata->>publication_key', key);
  const post = checked(await previous.order('created_at', { ascending: false }).limit(1).maybeSingle());
  const result = post
    ? await db
        .from('social_page_posts')
        .update(payload)
        .eq('id', post.id)
        .eq('page_id', page.id)
        .select('id')
        .maybeSingle()
    : await db
        .from('social_page_posts')
        .insert({
          ...payload,
          author_id: page.owner_id,
          page_id: page.id,
          content_type: 'event',
          visibility: 'public',
          is_approved: true,
          is_pinned: false,
        })
        .select('id')
        .maybeSingle();

  if (result.error?.code === '23505') return fail(res, 409, 'Already Shared. Refresh The Club Page.');
  const saved = checked(result);
  if (!saved?.id) return fail(res, 409, 'Could Not Confirm Club Post');
  await logAction(
    { action: 'share_freeroll_social', category: 'promotion' },
    { venueId, staffId: staff.id, targetType: 'social_page_posts', targetId: saved.id }
  );
  return ok(res, {
    postId: saved.id,
    caption: finalCaption,
    story_svg: buildFreerollSocialStorySvg(freeroll, quals, { venueName: page.name }),
  });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['GET', 'POST'].includes(req.method)) return fail(res, 405, 'Method Not Allowed');
  if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
  try {
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (!staff.venue_id || String(staff.venue_id) !== String(req.query.venue_id)) return fail(res, 403, 'Venue Access Required');
    if (req.method === 'POST' && denyNonDirector(res, staff)) return;
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co',
      requireServiceRoleKey('calendar-social'));
    const body = req.body || {};
    if (req.method === 'POST' && body.action === 'cover') return await setCover(db, staff, body, res);
    const venue = checked(await db.from('poker_venues').select('id,name,social_hub_page_id').eq('id', staff.venue_id).maybeSingle());
    const page = await officialPage(db, venue);
    if (req.method === 'GET') {
      if (req.query.source === 'freeroll' || req.query.freeroll_id) {
        return await getFreerollSocial(db, staff, venue, page, req, res);
      }
      return ok(res, { page: page ? { id: page.id, name: page.name, slug: page.slug } : null });
    }
    if (
      body.action === 'preview_freeroll' ||
      body.action === 'share_freeroll' ||
      (body.action === 'share' && (body.source === 'freeroll' || Boolean(body.freeroll_id)))
    ) {
      return await handleFreerollPost(db, staff, venue, page, body, res);
    }
    if (body.action === 'share') return await share(db, staff, page, body, res);
    return fail(res, 400, 'Unknown Action');
  } catch (error) {
    reportApiError(error, req);
    if (!res.headersSent) return fail(res, 500, 'Unable To Confirm Calendar Update. Check The Club Page Before Retrying.');
  }
}
