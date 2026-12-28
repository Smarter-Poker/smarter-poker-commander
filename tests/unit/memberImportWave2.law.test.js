/**
 * Member Import Wave 2 law suite (2026-12-28).
 *
 * Locks down every wave-2 build and fix of /commander/member-import and its
 * routes, with the reason each one exists:
 *
 *  W2-01 Error report keeps every original column (it used to keep 6, so a
 *        fixed file lost tier, status, balances, ID and notes on re-import).
 *  W2-02 Members export and Member Import share one column list and round-trip.
 *  W2-03 Household / referral links resolve, including across chunks.
 *  W2-04 Owner-only opening balances and the owner alert threshold.
 *  W2-05 The replay / history log never stores player identity.
 *  W2-06 Unknown tier words are reported, never silently turned into 'standard'.
 *  W2-07 Legacy card codes become the active qr_code (never previous_qr_codes,
 *        which the desk refuses as "Card Replaced").
 *  W2-08 Play history carries over and an update never lowers a counter.
 *  W2-09 Payment holds import; a CSV never releases a hold.
 *  W2-10 Compliance screening (OFAC / sister-club BOLO) must be acknowledged.
 *  W2-11 Generated member numbers retry on a race instead of being dropped as "skipped".
 *  W2-12 Undo removes only untouched members and keeps compliance records;
 *        every member_id table is covered by the activity check.
 *  W2-13 Saved column mappings and safety settings go through the atomic desk writer.
 *  W2-14 'Last Visit' / 'First Visit' columns no longer map to names.
 *  W2-15 The dual-custody approver id reaches the audit record (it read a field that never existed).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import {
  resolveImportTier,
  resolveImportLocale,
  resolveImportMemberType,
  resolveImportPaymentHold,
  resolveImportHistory,
  mergeHistoryForUpdate,
  resolveLegacyCardCode,
  sanitizeImportResponseForLog,
} from '../../src/lib/commander/memberImportFields';
import {
  COMMANDER_EXPORT_COLUMNS,
  COMMANDER_EXPORT_REWARD_COLUMNS,
  MEMBER_IMPORT_FIELD_KEYS,
  buildMemberExportRows,
  buildErrorReportCsv,
  headerSignature,
  applySavedMapping,
  mappingToSaved,
  applyTierRemap,
} from '../../src/lib/commander/memberImportClient';
import {
  IMPORT_ROLLBACK_ACTIVITY_TABLES,
  IMPORT_ROLLBACK_OWN_ROWS,
  memberRowBlocksRollback,
  groupImportHistory,
} from '../../src/lib/commander/memberImportRollback';
import { MIGRATION_VENDOR_PRESETS, applyVendorPresetMapping, detectVendorPreset } from '../../src/lib/commander/sandboxMode';
import { escapeCsvCell } from '../../src/lib/commander/reportExport';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {}, default: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async (entry) => {
    harness.db.tables.commander_audit_logs = harness.db.tables.commander_audit_logs || [];
    harness.db.tables.commander_audit_logs.push(entry);
    return null;
  }),
  logAction: vi.fn(async () => null),
  AuditActions: {},
}));
vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: vi.fn(async () => null) }));

const { default: importHandler, planRelationshipLinks, readImportSafetySettings } = await import('../../pages/api/members/import.js');
const { default: historyHandler } = await import('../../pages/api/members/import-history.js');
const { default: settingsHandler, validateMappingTemplate } = await import('../../pages/api/members/import-settings.js');

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const VENUE_ID = 4242;
const OWNER = { ...staffRow('11111111-1111-4111-8111-111111111111', VENUE_ID, 'owner'), user_id: '99999999-9999-4999-8999-999999999999', display_name: 'Owner One', pin: '1111' };
const MANAGER = { ...staffRow('22222222-2222-4222-8222-222222222222', VENUE_ID, 'manager'), display_name: 'Manager One', pin: '2222' };
const MANAGER_TWO = { ...staffRow('33333333-3333-4333-8333-333333333333', VENUE_ID, 'manager'), display_name: 'Manager Two', pin: '3333' };

/** Real ids for members, as production has (the memory DB would hand out numbers). */
function withUuidMembers(db) {
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const builder = baseFrom(name);
    if (name === 'commander_system_log') {
      // Production fills created_at by default; the memory DB does not.
      const baseLogInsert = builder.insert;
      builder.insert = (payload) => baseLogInsert(Array.isArray(payload)
        ? payload.map((p) => ({ created_at: new Date().toISOString(), ...p }))
        : { created_at: new Date().toISOString(), ...payload });
      return builder;
    }
    if (name !== 'commander_members') return builder;
    const baseInsert = builder.insert;
    builder.insert = (payload) => {
      const add = (p) => ({ id: p.id || crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...p });
      return baseInsert(Array.isArray(payload) ? payload.map(add) : add(payload));
    };
    return builder;
  };
}

function reset({ staff = [OWNER], members = [], desk = {} } = {}) {
  harness.reset({
    poker_venues: [{ id: VENUE_ID, name: 'Wave Two Club', is_active: true }],
    commander_venue_settings: [{ venue_id: VENUE_ID, desk_customization: desk, updated_at: '2026-12-28T00:00:00.000Z' }],
    commander_staff: staff,
    commander_members: members,
    commander_member_comp_log: [],
    commander_self_exclusions: [],
    commander_reward_point_adjustments: [],
    commander_system_log: [],
    commander_notifications: [],
    commander_audit_logs: [],
  });
  installPinLimiter(harness.db);
  withUuidMembers(harness.db);
}

async function post(staff, body, headers = {}) {
  return call(importHandler, { method: 'POST', headers: { ...(await staffHeader(staff)), ...headers }, body: { venue_id: VENUE_ID, ...body } });
}

beforeEach(() => reset());

describe('W2-06 / W2-08 / W2-09 / W2-07 field rules', () => {
  it('maps tier aliases and reports unknown tier words', () => {
    expect(resolveImportTier('Annual').value).toBe('yearly');
    expect(resolveImportTier('Monthly Membership').value).toBe('monthly');
    expect(resolveImportTier('No Plan').value).toBe('standard');
    expect(resolveImportTier('').value).toBe(null);
    const bad = resolveImportTier('Founders Club');
    expect(bad.ok).toBe(false);
    expect(bad.key).toBe('founders club');
  });

  it('normalizes language, member type and payment hold, refusing what it cannot read', () => {
    expect(resolveImportLocale('Spanish').value).toBe('es');
    expect(resolveImportLocale('es-MX').value).toBe('es');
    expect(resolveImportLocale('Klingon').ok).toBe(false);
    expect(resolveImportMemberType('Staff').value).toBe('employee');
    expect(resolveImportMemberType('VIP').ok).toBe(false);
    expect(resolveImportPaymentHold('', 'Bounced Check')).toEqual({ ok: true, hold: true, reason: 'Bounced Check' });
    expect(resolveImportPaymentHold('No', '').hold).toBe(false);
    expect(resolveImportPaymentHold('maybe', '').ok).toBe(false);
  });

  it('carries play history and never lowers a counter on update', () => {
    const date = (raw) => ({ ok: /^\d{4}-\d{2}-\d{2}$/.test(raw), value: raw });
    const h = resolveImportHistory({ total_visits: '1,204', total_hours_played: '1500.5', last_visit: '2026-11-02', comp_lifetime_earned: '$2,500.00' }, date);
    expect(h.value).toEqual({ total_visits: 1204, total_hours_played: 1500.5, comp_lifetime_earned: 2500, last_visit: '2026-11-02T12:00:00.000Z' });
    expect(resolveImportHistory({ total_visits: '-3' }, date).ok).toBe(false);
    const patch = mergeHistoryForUpdate({ total_visits: 2000, total_hours_played: 10, last_visit: '2026-12-01T00:00:00Z' }, h.value);
    expect(patch).toEqual({ total_hours_played: 1500.5, comp_lifetime_earned: 2500 });
  });

  it('accepts safe legacy card codes only', () => {
    expect(resolveLegacyCardCode('PA-0001234').value).toBe('PA-0001234');
    expect(resolveLegacyCardCode('bad code!').ok).toBe(false);
  });

  it('the importer never writes previous_qr_codes (that column means a retired card)', () => {
    const src = read('pages/api/members/import.js');
    expect(src).not.toMatch(/previous_qr_codes\s*:/);
    expect(src).toContain("qr_code: legacyRes.value || generateImportMemberQrCode(venueId)");
  });
});

describe('W2-05 history log carries no player identity', () => {
  it('sanitizeImportResponseForLog keeps counts, rows and ids only', () => {
    const out = sanitizeImportResponseForLog({
      imported: 2,
      created_member_ids: ['a3f0c2b8-1111-4111-8111-111111111111'],
      created_members: [{ id: 'x', first_name: 'Jordan', qr_code: 'CMD-1-SECRET' }],
      errors: [{ row: 3, name: 'Jordan Taylor', reason: 'Invalid Email Address', raw: { email: 'jt@x.com', id_number: 'D123' } }],
      duplicates: [{ row: 4, name: 'Morgan Reed', matched_by: 'Phone', action: 'skip' }],
      pending_links: [{ row: 5, member_id: 'm', household_primary: '512-555-0100' }],
    });
    const text = JSON.stringify(out);
    for (const secret of ['Jordan', 'Morgan', 'jt@x.com', 'D123', 'CMD-1-SECRET', '512-555-0100']) expect(text).not.toContain(secret);
    expect(out.errors).toEqual([{ row: 3, reason: 'Invalid Email Address' }]);
    expect(out.created_member_ids).toHaveLength(1);
  });
});

describe('W2-01 / W2-02 / W2-14 client helpers', () => {
  it('error report keeps every original column plus the reason', () => {
    const headers = ['First Name', 'Last Name', 'Tier', 'Comp Balance', 'Notes'];
    const rows = [['Ann', 'Lee', 'gold', '12.50', 'VIP, Regular'], ['Bo', '', 'monthly', '', 'No last name']];
    const csv = buildErrorReportCsv(headers, rows, [{ row: 2, name: 'Bo', reason: 'Last Name Is Missing' }], escapeCsvCell);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('First Name,Last Name,Tier,Comp Balance,Notes,Error Reason');
    expect(lines[1]).toBe('Bo,,monthly,,No last name,Last Name Is Missing');
    expect(lines).toHaveLength(2);
  });

  it('every export column round-trips through the Commander Export preset', () => {
    const native = MIGRATION_VENDOR_PRESETS.commander_native;
    const all = [...COMMANDER_EXPORT_COLUMNS, ...COMMANDER_EXPORT_REWARD_COLUMNS];
    expect(native.sampleHeaders).toEqual(all.map((c) => c.header));
    for (const c of all) {
      if (c.field) expect(MEMBER_IMPORT_FIELD_KEYS).toContain(c.field);
    }
    const [headers] = buildMemberExportRows([{ id: 'a', member_number: 'C-1' }], { rewardCells: () => ['', 0] });
    expect(detectVendorPreset(headers)).toBe('commander_native');
    const mapped = applyVendorPresetMapping(headers, 'commander_native');
    headers.forEach((h, idx) => {
      const col = all.find((c) => c.header === h);
      expect(mapped[idx] || null).toBe(col.field);
    });
  });

  it('a plain roster is not mistaken for a Commander export', () => {
    expect(detectVendorPreset(['First Name', 'Last Name', 'Phone', 'Email', 'Notes'])).not.toBe('commander_native');
    expect(detectVendorPreset(['First Name', 'Last Name', 'Phone'])).toBeNull();
  });

  it('exports household and referral as member numbers', () => {
    const rows = buildMemberExportRows([
      { id: 'p1', member_number: 'C-1', first_name: 'Pat' },
      { id: 'p2', member_number: 'C-2', first_name: 'Sam', household_primary_member_id: 'p1', referred_by_member_id: 'p1' },
    ]);
    const h = rows[0];
    expect(rows[2][h.indexOf('Household Primary')]).toBe('C-1');
    expect(rows[2][h.indexOf('Referred By')]).toBe('C-1');
  });

  it('saved mappings re-apply by header signature and tier remap rewrites rows', () => {
    const headers = ['Attendee', 'Cell', 'Mail'];
    const saved = mappingToSaved(headers, { 0: 'full_name', 1: 'phone', 2: 'email' });
    expect(applySavedMapping(['Attendee', 'Cell', 'Mail'], saved)).toEqual({ 0: 'full_name', 1: 'phone', 2: 'email' });
    expect(headerSignature(headers)).toBe('attendee|cell|mail');
    expect(applyTierRemap([{ membership_tier: 'Founders Club' }], { 'founders club': 'yearly' })[0].membership_tier).toBe('yearly');
  });

  it('Last Visit and First Visit never map to a name column', () => {
    const src = read('pages/commander/member-import.js');
    const body = src.match(/export (function guessMapping[\s\S]*?\n\})/)[1];
    // eslint-disable-next-line no-new-func
    const guessMapping = new Function(`${body}; return guessMapping;`)();
    expect(guessMapping('Last Visit')).toBe('last_visit');
    expect(guessMapping('Last Name')).toBe('last_name');
    expect(guessMapping('First Visit')).not.toBe('first_name');
    expect(guessMapping('Lifetime Comps Earned')).toBe('comp_lifetime_earned');
    expect(guessMapping('Comp Balance')).toBe('comp_balance');
    expect(applyVendorPresetMapping(['Last Visit', 'Last Name', 'First Name'], 'generic_csv')).toEqual({ 0: 'last_visit', 1: 'last_name', 2: 'first_name' });
  });
});

describe('W2-12 undo coverage', () => {
  it('every member_id table in the schema manifest is checked by undo', () => {
    const manifest = JSON.parse(read('scripts/ci/commander-schema-manifest.json'));
    const tables = manifest.tables || manifest;
    const memberIdTables = Object.entries(tables)
      .filter(([, def]) => def && typeof (def.columns || def) === 'object' && Object.prototype.hasOwnProperty.call(def.columns || def, 'member_id'))
      .map(([name]) => name);
    const covered = new Set([...IMPORT_ROLLBACK_ACTIVITY_TABLES, ...Object.keys(IMPORT_ROLLBACK_OWN_ROWS)]);
    const missing = memberIdTables.filter((t) => !covered.has(t));
    expect(missing).toEqual([]);
  });

  it('keeps compliance, linked and edited members', () => {
    expect(memberRowBlocksRollback({ membership_status: 'self_excluded' })).toMatch(/Compliance/);
    expect(memberRowBlocksRollback({ membership_status: 'active', user_id: 'u' })).toMatch(/Linked/);
    expect(memberRowBlocksRollback({ membership_status: 'active', created_at: '2026-12-28T10:00:00Z', updated_at: '2026-12-28T11:00:00Z' })).toMatch(/Edited/);
    expect(memberRowBlocksRollback({ membership_status: 'active', created_at: '2026-12-28T10:00:00Z', updated_at: '2026-12-28T10:00:30Z' })).toBeNull();
  });

  it('groups chunks of one import session', () => {
    const now = new Date().toISOString();
    const groups = groupImportHistory([
      { id: 1, created_at: now, details: { import_session_id: 's1', response_data: { imported: 2, created_member_ids: ['a', 'b'] } } },
      { id: 2, created_at: now, details: { import_session_id: 's1', response_data: { imported: 1, created_member_ids: ['c'] } } },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ imported: 3, created_count: 3, chunks: 2, can_undo: true });
  });
});

describe('W2-03 relationship planning', () => {
  it('links to a household primary root and refuses self links', () => {
    const roster = [
      { id: 'p', member_number: 'H-1', phone: '512-555-0100', email: 'p@x.com' },
      { id: 's', member_number: 'H-2', household_primary_member_id: 'p' },
      { id: 'k', member_number: 'H-3' },
    ];
    const plan = planRelationshipLinks([
      { row: 3, member_id: 'k', household_primary: 'H-2', referred_by: '(512) 555-0100' },
      { row: 4, member_id: 'k', household_primary: 'H-3' },
      { row: 5, member_id: 'k', household_primary: 'NOPE-9' },
    ], roster);
    expect(plan.patches[0]).toEqual({ id: 'k', row: 3, patch: { household_primary_member_id: 'p', referred_by_member_id: 'p' } });
    expect(plan.notices.some((n) => /Itself/.test(n.reason))).toBe(true);
    expect(plan.pending).toEqual([{ row: 5, member_id: 'k' }]);
  });
});

describe('Import API wave 2 end to end', () => {
  it('W2-06: unknown tiers become errors and are listed in the preview; aliases import', async () => {
    const dry = await post(OWNER, { dry_run: true, rows: [
      { first_name: 'Ann', last_name: 'Lee', membership_tier: 'Founders Club' },
      { first_name: 'Bo', last_name: 'Ray', membership_tier: 'Annual', membership_expires: '2027-12-31' },
    ] });
    expect(dry.statusCode).toBe(200);
    expect(dry.body.data.unknown_tiers).toEqual([{ key: 'founders club', label: 'Founders Club', count: 1 }]);
    expect(dry.body.data.would_import).toBe(1);
    const res = await post(OWNER, { rows: [{ first_name: 'Bo', last_name: 'Ray', membership_tier: 'Annual', membership_expires: '2027-12-31' }] });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_members.find((m) => m.first_name === 'Bo').membership_tier).toBe('yearly');
  });

  it('W2-07 / W2-08 / W2-09: legacy card, history, hold, type and language land on the member', async () => {
    const res = await post(OWNER, { rows: [{
      first_name: 'Cy', last_name: 'Doe', legacy_card_code: 'PA-777', total_visits: '40', total_hours_played: '120',
      last_visit: '2026-10-01', payment_hold: 'NSF', payment_hold_reason: 'Bounced Check', member_type: 'Employee', preferred_locale: 'Spanish',
    }] });
    expect(res.statusCode).toBe(200);
    const m = harness.db.tables.commander_members.find((x) => x.first_name === 'Cy');
    expect(m).toMatchObject({ qr_code: 'PA-777', total_visits: 40, total_hours_played: 120, payment_hold: true, payment_hold_reason: 'Bounced Check', member_type: 'employee', preferred_locale: 'es' });
    expect(m.previous_qr_codes).toBeUndefined();
    expect(res.body.data.created_members[0]).toMatchObject({ id: m.id, qr_code: 'PA-777' });

    const dup = await post(OWNER, { rows: [{ first_name: 'Di', last_name: 'Fox', legacy_card_code: 'pa-777' }] });
    expect(dup.body.data.errors[0].reason).toBe('Legacy Card Code Already Belongs To Another Member');
  });

  it('W2-08 / W2-09: an update never lowers visits and never releases a hold', async () => {
    reset({ members: [{ id: 'e1e1e1e1-0000-4000-8000-000000000001', venue_id: VENUE_ID, first_name: 'Ed', last_name: 'Gale', member_number: 'M-1', qr_code: 'CMD-1', total_visits: 500, payment_hold: true, payment_hold_reason: 'Marker', membership_status: 'active' }] });
    const res = await post(OWNER, { on_duplicate: 'update', rows: [{ first_name: 'Ed', last_name: 'Gale', member_number: 'M-1', total_visits: '20', payment_hold: 'No' }] });
    expect(res.statusCode).toBe(200);
    const m = harness.db.tables.commander_members[0];
    expect(m.total_visits).toBe(500);
    expect(m.payment_hold).toBe(true);
  });

  it('W2-05: the history record holds no names or contact details', async () => {
    await post(OWNER, { import_session_id: 'csvimp-4242-wave2-a', rows: [{ first_name: 'Zed', last_name: 'Quill', email: 'zed@quill.test', phone: '512-555-0177' }] }, { 'Idempotency-Key': 'csvimp-4242-wave2-a-chunk-0' });
    const log = harness.db.tables.commander_system_log.find((r) => r.action === 'members_csv_import_batch');
    expect(log).toBeTruthy();
    const text = JSON.stringify(log.details);
    for (const s of ['Zed', 'Quill', 'zed@quill.test', '512-555-0177']) expect(text).not.toContain(s);
    expect(log.details.import_session_id).toBe('csvimp-4242-wave2-a');
    expect(log.details.response_data.created_member_ids).toHaveLength(1);
  });

  it('W2-03: household links resolve inside a batch and later ones link at the end', async () => {
    const res = await post(OWNER, { rows: [
      { first_name: 'Pat', last_name: 'Home', member_number: 'H-1' },
      { first_name: 'Sam', last_name: 'Home', member_number: 'H-2', household_primary: 'H-1', referred_by: 'H-9' },
    ] });
    expect(res.statusCode).toBe(200);
    const pat = harness.db.tables.commander_members.find((m) => m.member_number === 'H-1');
    const sam = harness.db.tables.commander_members.find((m) => m.member_number === 'H-2');
    expect(sam.household_primary_member_id).toBe(pat.id);
    expect(res.body.data.pending_links).toEqual([{ row: 2, member_id: sam.id }]);
    await post(OWNER, { rows: [{ first_name: 'Ref', last_name: 'Erer', member_number: 'H-9' }] });
    const linkRes = await post(OWNER, { action: 'link_relationships', links: [{ row: 2, member_id: sam.id, referred_by: 'H-9' }] });
    expect(linkRes.statusCode).toBe(200);
    expect(linkRes.body.data.relationships_linked).toBe(1);
    const ref = harness.db.tables.commander_members.find((m) => m.member_number === 'H-9');
    expect(harness.db.tables.commander_members.find((m) => m.id === sam.id).referred_by_member_id).toBe(ref.id);
  });

  it('W2-04 / W2-15: owner-only opening balances refuse a manager approver and the owner approval is audited with its id', async () => {
    reset({ staff: [OWNER, MANAGER, MANAGER_TWO], desk: { member_import: { safety: { owner_only_opening_balances: true, opening_comp_alert_threshold: 10 } } } });
    expect(readImportSafetySettings({ member_import: { safety: { owner_only_opening_balances: true, opening_comp_alert_threshold: 10 } } })).toEqual({ owner_only_opening_balances: true, opening_comp_alert_threshold: 10 });
    const rows = [{ first_name: 'Bal', last_name: 'Ance', comp_balance: '25.00' }];
    const dry = await post(MANAGER, { dry_run: true, rows });
    expect(dry.body.data.owner_approval_required).toBe(true);
    expect(dry.body.data.requires_dual_custody).toBe(true);
    const refused = await post(MANAGER, { rows, approver_pin: '3333' });
    expect(refused.statusCode).toBe(403);
    expect(refused.body.code).toBe('OWNER_APPROVAL_REQUIRED');
    expect(harness.db.tables.commander_members).toHaveLength(0);
    const ok = await post(MANAGER, { rows, approver_pin: '1111' });
    expect(ok.statusCode).toBe(200);
    const audit = harness.db.tables.commander_audit_logs.find((a) => a.action === 'member_import_opening_balances');
    expect(audit.metadata.dual_custody_approver_id).toBe(OWNER.id);
    const alert = harness.db.tables.commander_notifications.find((n) => n.metadata?.alert_kind === 'owner_member_import_opening_comps');
    expect(alert).toBeTruthy();
    expect(alert.metadata.restricted_to_roles).toEqual(['owner']);
  });

  it('W2-10: an OFAC watchlist match must be acknowledged before importing', async () => {
    const rows = [{ first_name: 'Viktor Anatolyevich', last_name: 'Bout', date_of_birth: '1967-01-13' }];
    const dry = await post(OWNER, { dry_run: true, rows });
    expect(dry.body.data.screening_flags[0]).toMatchObject({ row: 1, kind: 'ofac' });
    const blocked = await post(OWNER, { rows });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.body.code).toBe('SCREENING_REVIEW_REQUIRED');
    expect(harness.db.tables.commander_members).toHaveLength(0);
    const ok = await post(OWNER, { rows, acknowledge_screening: true });
    expect(ok.statusCode).toBe(200);
  });

  it('W2-11: a generated member number that collides is retried, not dropped as skipped', async () => {
    harness.db.uniqueKeys = { commander_members: ['venue_id', 'member_number'] };
    // Another desk takes the number this import generated between its roster
    // read and its insert (the race a real room has).
    const db = harness.db;
    const wrappedFrom = db.client.from;
    let raced = false;
    db.client.from = (name) => {
      const builder = wrappedFrom(name);
      if (name !== 'commander_members' || raced) return builder;
      const baseInsert = builder.insert;
      builder.insert = (payload) => {
        raced = true;
        const first = Array.isArray(payload) ? payload[0] : payload;
        db.tables.commander_members.push({ id: crypto.randomUUID(), venue_id: VENUE_ID, first_name: 'Late', last_name: 'Desk', member_number: first.member_number });
        return baseInsert(payload);
      };
      return builder;
    };
    const res = await call(importHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { venue_id: VENUE_ID, rows: [{ first_name: 'Gen', last_name: 'Erated' }] },
    });
    expect(raced).toBe(true);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.imported).toBe(1);
    expect(res.body.data.skipped).toBe(0);
    const gen = harness.db.tables.commander_members.find((m) => m.first_name === 'Gen');
    const late = harness.db.tables.commander_members.find((m) => m.first_name === 'Late');
    expect(gen.member_number).not.toBe(late.member_number);
  });
});

describe('W2-12 undo route', () => {
  it('removes untouched members, keeps used and self-excluded ones, needs approval, and cannot run twice', async () => {
    const res = await post(OWNER, { import_session_id: 'csvimp-4242-undo-1', rows: [
      { first_name: 'Un', last_name: 'Touched' },
      { first_name: 'Us', last_name: 'Ed' },
      { first_name: 'Se', last_name: 'Lf', membership_status: 'Self-Excluded' },
    ] }, { 'Idempotency-Key': 'csvimp-4242-undo-1-chunk-0' });
    expect(res.body.data.imported).toBe(3);
    const used = harness.db.tables.commander_members.find((m) => m.first_name === 'Us');
    harness.db.tables.commander_checkins = [{ id: 1, member_id: used.id, venue_id: VENUE_ID }];

    const list = await call(historyHandler, { method: 'GET', headers: await staffHeader(OWNER), query: { venue_id: VENUE_ID } });
    expect(list.statusCode).toBe(200);
    expect(list.body.data.imports[0]).toMatchObject({ import_session_id: 'csvimp-4242-undo-1', created_count: 3, can_undo: true });

    const undo = await call(historyHandler, { method: 'POST', headers: await staffHeader(OWNER), body: { venue_id: VENUE_ID, action: 'rollback', import_session_id: 'csvimp-4242-undo-1' } });
    expect(undo.statusCode).toBe(200);
    expect(undo.body.data.removed_count).toBe(1);
    expect(undo.body.data.kept_count).toBe(2);
    const names = harness.db.tables.commander_members.map((m) => m.first_name).sort();
    expect(names).toEqual(['Se', 'Us']);

    const again = await call(historyHandler, { method: 'POST', headers: await staffHeader(OWNER), body: { venue_id: VENUE_ID, action: 'rollback', import_session_id: 'csvimp-4242-undo-1' } });
    expect(again.statusCode).toBe(409);
  });

  it('a manager needs a second PIN to undo', async () => {
    reset({ staff: [OWNER, MANAGER] });
    await post(OWNER, { import_session_id: 'csvimp-4242-undo-2', rows: [{ first_name: 'Pin', last_name: 'Needed' }] }, { 'Idempotency-Key': 'csvimp-4242-undo-2-chunk-0' });
    const refused = await call(historyHandler, { method: 'POST', headers: await staffHeader(MANAGER), body: { venue_id: VENUE_ID, action: 'rollback', import_session_id: 'csvimp-4242-undo-2' } });
    expect(refused.statusCode).toBe(403);
    expect(harness.db.tables.commander_members).toHaveLength(1);
  });
});

describe('W2-13 import settings route', () => {
  it('owner saves safety settings through the atomic desk writer; a manager cannot', async () => {
    reset({ staff: [OWNER, MANAGER], desk: { tc_config: { keep: 1 } } });
    const denied = await call(settingsHandler, { method: 'PUT', headers: await staffHeader(MANAGER), body: { venue_id: VENUE_ID, safety: { owner_only_opening_balances: true } } });
    expect(denied.statusCode).toBe(403);
    const ok = await call(settingsHandler, { method: 'PUT', headers: await staffHeader(OWNER), body: { venue_id: VENUE_ID, safety: { owner_only_opening_balances: true, opening_comp_alert_threshold: 250 } } });
    expect(ok.statusCode).toBe(200);
    const desk = harness.db.tables.commander_venue_settings[0].desk_customization;
    expect(desk.member_import.safety).toEqual({ owner_only_opening_balances: true, opening_comp_alert_threshold: 250 });
    expect(desk.tc_config).toEqual({ keep: 1 });
  });

  it('managers save and delete column mappings; bad fields are refused', async () => {
    reset({ staff: [OWNER, MANAGER] });
    expect(validateMappingTemplate({ name: 'X', signature: 'a', mapping: { a: 'not_a_field' } }).ok).toBe(false);
    const saved = await call(settingsHandler, { method: 'PUT', headers: await staffHeader(MANAGER), body: { venue_id: VENUE_ID, template_action: 'save', template: { name: 'Weekly Eventbrite', signature: 'attendee|cell', mapping: { attendee: 'full_name', cell: 'phone' }, preset: 'home_charity_roster' } } });
    expect(saved.statusCode).toBe(200);
    expect(saved.body.data.mapping_templates[0]).toMatchObject({ name: 'Weekly Eventbrite', mapping: { attendee: 'full_name', cell: 'phone' } });
    const removed = await call(settingsHandler, { method: 'PUT', headers: await staffHeader(MANAGER), body: { venue_id: VENUE_ID, template_action: 'delete', name: 'Weekly Eventbrite' } });
    expect(removed.body.data.mapping_templates).toEqual([]);
  });
});

describe('Wiring', () => {
  it('the page sends the wave-2 options and uses the shared helpers', () => {
    const src = read('pages/commander/member-import.js');
    for (const needle of [
      'buildErrorReportCsv(csvData.headers, csvData.rows, results.errors, escapeCsvCell)',
      "action: 'link_relationships'",
      'acknowledge_screening: screeningAck',
      'require_fresh_waiver: requireFreshWaiver',
      'import_session_id: sessionId',
      "chunkIdempotencyKey(sessionId, c)",
      'readXlsxWorkbook(buffer)',
      'parseVcf(text)',
      'parseRosterText(pasteText)',
      '<ImportLaunchpad',
      '<ImportHistoryPanel',
      '<ImportSafetyPanel',
      '<TierRemapPanel',
      '<NearDuplicatePanel',
      '<ScreeningPanel',
      '<FixRowsPanel',
    ]) expect(src).toContain(needle);
  });

  it('the Members export is built from the shared column list', () => {
    const src = read('pages/commander/members.js');
    expect(src).toContain('buildMemberExportRows(');
  });

  it('the new member import panels are held to the Spanish coverage law', () => {
    expect(read('scripts/staff-spanish-coverage.mjs')).toContain("everyFileIn('src/components/commander/memberImport')");
  });
});
