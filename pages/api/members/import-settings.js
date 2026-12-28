/**
 * Member Import Settings
 * GET /api/commander/members/import-settings
 * PUT /api/commander/members/import-settings
 *   { safety: { owner_only_opening_balances, opening_comp_alert_threshold } }   owner only
 *   { template_action: 'save', template: { name, signature, mapping, preset } } manager
 *   { template_action: 'delete', name }                                        manager
 *
 * Stored in commander_venue_settings.desk_customization.member_import through
 * the one atomic desk writer (fn_commander_desk_patch), so saving these never
 * rewrites the rest of the room's settings. Template saves are applied only to
 * the version that was read; a save that raced another answers 409.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DESK_VERSION_COLUMNS,
  DESK_CONFLICT_BODY,
  setDeskKey,
  patchDeskKeyIfUnchanged,
} from '../../../src/lib/commander/deskCustomizationWrite';
import { logAudit } from '../../../src/lib/commander/audit';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { MEMBER_IMPORT_FIELD_KEYS } from '../../../src/lib/commander/memberImportClient';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('members/import-settings'));
  }
  return _supabase;
}

export const MAX_MAPPING_TEMPLATES = 20;
const FIELD_SET = new Set(MEMBER_IMPORT_FIELD_KEYS);

function cleanName(raw) {
  return String(raw || '').replace(/[\u0000-\u001F\u007F<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

/** Validate one saved column mapping. Returns { ok, value } or { ok: false, error }. */
export function validateMappingTemplate(t) {
  if (!t || typeof t !== 'object') return { ok: false, error: 'Template Is Required' };
  const name = cleanName(t.name);
  if (!name) return { ok: false, error: 'Template Name Is Required' };
  const signature = String(t.signature || '').slice(0, 4000);
  if (!signature) return { ok: false, error: 'Template Header Signature Is Required' };
  if (!t.mapping || typeof t.mapping !== 'object' || Array.isArray(t.mapping)) return { ok: false, error: 'Template Mapping Is Required' };
  const mapping = {};
  for (const [header, field] of Object.entries(t.mapping)) {
    const h = String(header).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 80);
    if (!h) continue;
    if (field === '' || field === null) continue;
    if (!FIELD_SET.has(field)) return { ok: false, error: `Unknown Field "${String(field).slice(0, 40)}" In Template` };
    mapping[h] = field;
  }
  if (Object.keys(mapping).length === 0) return { ok: false, error: 'Template Must Map At Least One Column' };
  const preset = /^[a-z_]{1,40}$/.test(String(t.preset || '')) ? String(t.preset) : 'generic_csv';
  return { ok: true, value: { name, signature, mapping, preset, saved_at: new Date().toISOString() } };
}

/** Validate the owner's safety settings. */
export function validateSafetySettings(s) {
  if (!s || typeof s !== 'object') return { ok: false, error: 'Safety Settings Are Required' };
  const threshold = s.opening_comp_alert_threshold === '' || s.opening_comp_alert_threshold === null || s.opening_comp_alert_threshold === undefined
    ? 0
    : Number(s.opening_comp_alert_threshold);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 10000000) {
    return { ok: false, error: 'Alert Threshold Must Be Between $0 And $10,000,000' };
  }
  return {
    ok: true,
    value: {
      owner_only_opening_balances: s.owner_only_opening_balances === true,
      opening_comp_alert_threshold: Math.round(threshold * 100) / 100,
    },
  };
}

function readMemberImport(desk) {
  const mi = desk && typeof desk === 'object' && desk.member_import && typeof desk.member_import === 'object' ? desk.member_import : {};
  const safety = mi.safety && typeof mi.safety === 'object' ? mi.safety : {};
  return {
    safety: {
      owner_only_opening_balances: safety.owner_only_opening_balances === true,
      opening_comp_alert_threshold: Number(safety.opening_comp_alert_threshold) > 0 ? Number(safety.opening_comp_alert_threshold) : 0,
    },
    mapping_templates: Array.isArray(mi.mapping_templates) ? mi.mapping_templates.slice(0, MAX_MAPPING_TEMPLATES) : [],
  };
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'GET' && req.method !== 'PUT') {
      res.setHeader('Allow', ['GET', 'PUT']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
    const input = (req.method === 'GET' ? req.query : req.body) || {};
    const staff = await guardManager(req, res, input.venue_id || null);
    if (!staff) return;
    res.setHeader('Cache-Control', 'private, no-store');
    if (input.venue_id && denyCrossVenue(res, staff, { venue_id: input.venue_id }, 'Venue')) return;
    const venueId = staff.venue_id ?? input.venue_id;
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Is Required' });

    const { data: row, error: readErr } = await getSupabase()
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venueId)
      .maybeSingle();
    if (readErr) {
      console.warn('[members/import-settings] read failed:', readErr.message || readErr);
      return res.status(503).json({ success: false, error: 'Import Settings Are Unavailable Right Now' });
    }
    const current = readMemberImport(row?.desk_customization || null);
    const isOwner = String(staff.role || '').toLowerCase() === 'owner';

    if (req.method === 'GET') {
      return res.status(200).json({ success: true, data: { ...current, can_edit_safety: isOwner } });
    }

    if (input.safety !== undefined) {
      if (!isOwner) return res.status(403).json({ success: false, code: 'OWNER_REQUIRED', error: 'Only The Club Owner Can Change Import Safety Settings' });
      const v = validateSafetySettings(input.safety);
      if (!v.ok) return res.status(400).json({ success: false, error: v.error });
      const saved = await setDeskKey(getSupabase(), { venueId, path: ['member_import', 'safety'], value: v.value, updatedBy: staff.id || null });
      if (saved.error) {
        console.warn('[members/import-settings] safety save failed:', saved.error.message || saved.error);
        return res.status(503).json({ success: false, error: 'Could Not Save Import Safety Settings' });
      }
      await logAudit({
        venueId,
        staffId: staff.id || null,
        actorType: 'staff',
        action: 'member_import_safety_settings_changed',
        actionCategory: normalizeAuditCategory('settings'),
        targetType: 'venue',
        targetId: String(venueId),
        changes: { before: current.safety, after: v.value },
        req,
      }).catch(() => {});
      return res.status(200).json({ success: true, data: { ...current, safety: v.value, can_edit_safety: true } });
    }

    if (input.template_action === 'save' || input.template_action === 'delete') {
      let next = current.mapping_templates.filter((t) => t && typeof t === 'object');
      if (input.template_action === 'save') {
        const v = validateMappingTemplate(input.template);
        if (!v.ok) return res.status(400).json({ success: false, error: v.error });
        next = next.filter((t) => cleanName(t.name).toLowerCase() !== v.value.name.toLowerCase());
        if (next.length >= MAX_MAPPING_TEMPLATES) {
          return res.status(409).json({ success: false, error: `A Club Can Keep Up To ${MAX_MAPPING_TEMPLATES} Saved Mappings. Delete One First.` });
        }
        next = [v.value, ...next];
      } else {
        const name = cleanName(input.name).toLowerCase();
        next = next.filter((t) => cleanName(t.name).toLowerCase() !== name);
      }
      const saved = await patchDeskKeyIfUnchanged(getSupabase(), {
        venueId,
        readRow: row || null,
        path: ['member_import', 'mapping_templates'],
        value: next,
        updatedBy: staff.id || null,
      });
      if (saved.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
      if (saved.error) {
        console.warn('[members/import-settings] template save failed:', saved.error.message || saved.error);
        return res.status(503).json({ success: false, error: 'Could Not Save The Column Mapping' });
      }
      return res.status(200).json({ success: true, data: { ...current, mapping_templates: next, can_edit_safety: isOwner } });
    }

    return res.status(400).json({ success: false, error: 'Nothing To Save' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[pages/api/members/import-settings.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
