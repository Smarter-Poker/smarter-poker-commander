/**
 * Unit & Source-Contract Suite: Member Card Time UX, Manager-Gated Deduction,
 * UUID Actor Guard, Replay Detection, Seated Table Sync & Zero-Popup Slip Printing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

const broadcastTableSyncMock = vi.hoisted(() => vi.fn());
const escposMock = vi.hoisted(() => ({
  getConnectedPrinterInfo: vi.fn(() => ({ connected: false })),
  isSilentAutoPrintEnabled: vi.fn(() => false),
  getSavedLanPrinter: vi.fn(() => null),
  PRINTER_INFO_KEY: 'commander_printer_info',
  printReceiptsDirect: vi.fn(async () => ({ printed: false })),
  isDesktopSilentPrintAvailable: vi.fn(() => false),
  printHtmlSilentlyViaDesktop: vi.fn(async () => ({ printed: false })),
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/tableTabletAuth', () => ({
  broadcastTableSync: broadcastTableSyncMock,
}));
vi.mock('../../src/lib/commander/escposPrinter', () => escposMock);

const { default: memberHandler } = await import('../../pages/api/members/[id].js');
const {
  formatHoursMinutes,
  formatDeltaMinutes,
  buildCardTimeReceiptHtml,
  buildCardTimeThermalPayload,
  printCardTimeSlip,
} = await import('../../src/lib/commander/cardTimeSlip.js');

const ROOT = join(__dirname, '..', '..');
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const VENUE_ID = 1996;
const MEMBER_ID = '91fcef16-fb23-4b12-a771-4f1e9b769e03';
const OWNER = staffRow('3e4aad30-66a3-485e-a8b0-674e825084df', VENUE_ID, 'owner', { display_name: 'Dan Owner' });
const MANAGER = staffRow('6f14a5b2-4e78-43b5-9713-7a5bc918d221', VENUE_ID, 'manager', { display_name: 'Morgan Manager' });
const ADMIN = staffRow('9b3120fa-a8ff-4c77-9976-3ea93d8b24f2', VENUE_ID, 'admin', { display_name: 'Alex Admin' });
const CASHIER = staffRow('a8fca6c0-aaa2-478c-a739-5e56af5d013f', VENUE_ID, 'cashier', { display_name: 'Pat Cashier' });
const FLOOR = staffRow('d2a3c740-41cf-4c0f-9e94-419c5d582e18', VENUE_ID, 'floor', { display_name: 'Sam Floor' });
const NON_UUID_MANAGER = staffRow('legacy-manager-1', VENUE_ID, 'manager', { display_name: 'Legacy Manager' });

const OP_1 = '11111111-1111-4111-8111-111111111111';
const OP_2 = '22222222-2222-4222-8222-222222222222';
const OP_3 = '33333333-3333-4333-8333-333333333333';
const OP_4 = '44444444-4444-4444-8444-444444444444';
const RECEIPT_1 = '42525916-e87a-4bd1-a437-844c1fcf4b28';
const RECEIPT_2 = '52525916-e87a-4bd1-a437-844c1fcf4b29';

describe('1. PUT /api/members/[id] manual_deduct, replay detection, UUID guard & table sync', () => {
  let rpcArgs;
  let storedReceiptsByOp;

  beforeEach(() => {
    rpcArgs = [];
    storedReceiptsByOp = new Map();
    broadcastTableSyncMock.mockClear();

    harness.reset({
      commander_staff: [OWNER, MANAGER, ADMIN, CASHIER, FLOOR, NON_UUID_MANAGER],
      commander_members: [{
        id: MEMBER_ID,
        venue_id: VENUE_ID,
        member_number: 'CLUB-0042',
        first_name: 'Jane',
        last_name: 'Player',
        time_balance_minutes: 300,
        membership_status: 'active',
        notes: null,
      }],
      commander_table_sessions: [],
    });

    harness.db.rpcHandlers.commander_adjust_card_minutes = (args) => {
      rpcArgs.push(args);
      const row = harness.db.tables.commander_members.find(
        (m) => m.id === args.p_member && m.venue_id === args.p_venue,
      );
      if (storedReceiptsByOp.has(args.p_operation)) {
        return {
          data: {
            member: { ...row },
            receipt: { ...storedReceiptsByOp.get(args.p_operation) },
          },
          error: null,
        };
      }
      const before = row.time_balance_minutes;
      const next = args.p_kind === 'reversal' ? before + 60 : before + args.p_delta;
      if (next < 0) {
        return { data: null, error: { code: '22023', message: 'Insufficient card time' } };
      }
      row.time_balance_minutes = next;
      const receipt = {
        id: storedReceiptsByOp.size === 0 ? RECEIPT_1 : RECEIPT_2,
        member_number: row.member_number,
        before_minutes: before,
        after_minutes: next,
        reason: args.p_reason,
        kind: args.p_kind,
        actor_id: args.p_actor,
        actor_name: args.p_actor_name,
        reverses_id: args.p_reverses || null,
        created_at: '2026-12-13T08:00:00.000Z',
      };
      storedReceiptsByOp.set(args.p_operation, receipt);
      return {
        data: { member: { ...row }, receipt },
        error: null,
      };
    };
  });

  const put = async (staff, body) => call(memberHandler, {
    method: 'PUT',
    query: { id: MEMBER_ID },
    headers: await staffHeader(staff),
    body,
  });

  it('allows owner, manager, and admin to deduct card time with default and custom reasons', async () => {
    const resMgr = await put(MANAGER, {
      time_balance_delta: -60,
      card_action: 'manual_deduct',
      card_operation_id: OP_1,
    });
    expect(resMgr.statusCode).toBe(200);
    expect(resMgr.body.success).toBe(true);
    expect(resMgr.body.data.member.time_balance_minutes).toBe(240);
    expect(resMgr.body.data.replayed).toBe(false);
    expect(rpcArgs[0]).toMatchObject({
      p_delta: -60,
      p_kind: 'manual',
      p_reason: 'Manual time deduction',
      p_actor: MANAGER.id,
    });

    const resOwner = await put(OWNER, {
      time_balance_delta: -30,
      card_action: 'manual_deduct',
      card_reason: '  Session Correction  ',
      card_operation_id: OP_2,
    });
    expect(resOwner.statusCode).toBe(200);
    expect(resOwner.body.data.member.time_balance_minutes).toBe(210);
    expect(rpcArgs[1]).toMatchObject({
      p_delta: -30,
      p_kind: 'manual',
      p_reason: 'Session Correction',
      p_actor: OWNER.id,
    });

    const resAdmin = await put(ADMIN, {
      time_balance_delta: -15,
      card_action: 'manual_deduct',
      card_operation_id: OP_3,
    });
    expect(resAdmin.statusCode).toBe(200);
    expect(resAdmin.body.data.member.time_balance_minutes).toBe(195);
    expect(rpcArgs[2].p_actor).toBe(ADMIN.id);
  });

  it('denies cashier and floor from manual_deduct with HTTP 403 FORBIDDEN', async () => {
    const resCashier = await put(CASHIER, {
      time_balance_delta: -30,
      card_action: 'manual_deduct',
      card_operation_id: OP_1,
    });
    expect(resCashier.statusCode).toBe(403);
    expect(resCashier.body.code).toBe('FORBIDDEN');
    expect(resCashier.body.error).toBe('Manager Role Required To Deduct Card Time');

    const resFloor = await put(FLOOR, {
      time_balance_delta: -30,
      card_action: 'manual_deduct',
      card_operation_id: OP_2,
    });
    expect(resFloor.statusCode).toBe(403);
    expect(resFloor.body.code).toBe('FORBIDDEN');

    // Negative time_balance_delta without card_action cannot bypass manager RBAC
    const resCashierBypass = await put(CASHIER, { time_balance_delta: -30 });
    expect(resCashierBypass.statusCode).toBe(403);
    expect(resCashierBypass.body.code).toBe('FORBIDDEN');
    expect(resCashierBypass.body.error).toBe('Manager Role Required To Deduct Card Time');

    const resFloorBypass = await put(FLOOR, { time_balance_delta: -60 });
    expect(resFloorBypass.statusCode).toBe(403);
    expect(resFloorBypass.body.code).toBe('FORBIDDEN');

    // Unknown card_action values are rejected with HTTP 400 (even for managers)
    const resCashierUnknown = await put(CASHIER, { time_balance_delta: -30, card_action: 'adjustment' });
    expect(resCashierUnknown.statusCode).toBe(400);

    const resManagerUnknown = await put(MANAGER, { time_balance_delta: -30, card_action: 'adjustment' });
    expect(resManagerUnknown.statusCode).toBe(400);

    expect(rpcArgs).toHaveLength(0);
  });

  it('rejects positive, zero, oversized, missing-op, and mixed-update manual_deduct payloads with 400 and surfaces 409 on insufficient balance', async () => {
    expect((await put(MANAGER, { time_balance_delta: 30, card_action: 'manual_deduct', card_operation_id: OP_1 })).statusCode).toBe(400);
    expect((await put(MANAGER, { time_balance_delta: 0, card_action: 'manual_deduct', card_operation_id: OP_1 })).statusCode).toBe(400);
    expect((await put(MANAGER, { time_balance_delta: -100001, card_action: 'manual_deduct', card_operation_id: OP_1 })).statusCode).toBe(400);
    expect((await put(MANAGER, { time_balance_delta: -30, card_action: 'manual_deduct' })).statusCode).toBe(400);
    expect((await put(MANAGER, { time_balance_delta: -30, card_action: 'manual_deduct', card_operation_id: OP_1, notes: 'mixed' })).statusCode).toBe(400);
    expect(rpcArgs).toHaveLength(0);

    const overdraw = await put(MANAGER, {
      time_balance_delta: -500,
      card_action: 'manual_deduct',
      card_operation_id: OP_1,
    });
    expect(overdraw.statusCode).toBe(409);
    expect(overdraw.body.error).toBe('Insufficient card time');
  });

  it('detects idempotent replays (replayed: true) without duplicating balance changes or re-broadcasting table sync', async () => {
    harness.db.tables.commander_table_sessions.push({
      id: 'sess-1',
      venue_id: VENUE_ID,
      member_id: MEMBER_ID,
      table_number: 7,
      status: 'active',
    });

    const first = await put(MANAGER, {
      time_balance_delta: -60,
      card_action: 'manual_deduct',
      card_operation_id: OP_1,
    });
    expect(first.statusCode).toBe(200);
    expect(first.body.data.replayed).toBe(false);
    expect(first.body.data.member.time_balance_minutes).toBe(240);
    expect(broadcastTableSyncMock).toHaveBeenCalledTimes(1);
    expect(broadcastTableSyncMock).toHaveBeenCalledWith({
      venueId: VENUE_ID,
      tableNumber: 7,
      reason: 'member_card_time_updated',
    });

    const replay = await put(MANAGER, {
      time_balance_delta: -60,
      card_action: 'manual_deduct',
      card_operation_id: OP_1,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.data.replayed).toBe(true);
    expect(replay.body.data.member.time_balance_minutes).toBe(240);
    expect(broadcastTableSyncMock).toHaveBeenCalledTimes(1);

    const revFirst = await put(MANAGER, {
      reverse_receipt_id: RECEIPT_1,
      card_operation_id: OP_4,
    });
    expect(revFirst.statusCode).toBe(200);
    expect(revFirst.body.data.replayed).toBe(false);
    expect(broadcastTableSyncMock).toHaveBeenCalledTimes(2);

    const revReplay = await put(MANAGER, {
      reverse_receipt_id: RECEIPT_1,
      card_operation_id: OP_4,
    });
    expect(revReplay.statusCode).toBe(200);
    expect(revReplay.body.data.replayed).toBe(true);
    expect(broadcastTableSyncMock).toHaveBeenCalledTimes(2);
  });

  it('guards non-UUID actor staff IDs to null on both card adjustments and profile updates', async () => {
    const adj = await put(NON_UUID_MANAGER, {
      time_balance_delta: 60,
      card_action: 'manual',
      card_operation_id: OP_1,
    });
    expect(adj.statusCode).toBe(200);
    expect(rpcArgs[0].p_actor).toBeNull();
    expect(rpcArgs[0].p_actor_name).toBe('Legacy Manager');

    const noteRes = await put(NON_UUID_MANAGER, { notes: 'Table preference noted' });
    expect(noteRes.statusCode).toBe(200);
    expect(harness.db.tables.commander_members[0].last_edited_by_staff_id).toBeNull();
    expect(harness.db.tables.commander_members[0].last_edited_by).toBe('Legacy Manager');
  });

  it('notifies seated table tablets across paused/meal_break sessions and never fails when session lookup errors', async () => {
    harness.db.tables.commander_table_sessions.push(
      { id: 's-1', venue_id: VENUE_ID, member_id: MEMBER_ID, table_number: 4, status: 'paused' },
      { id: 's-2', venue_id: VENUE_ID, member_id: MEMBER_ID, table_number: 9, status: 'meal_break' },
      { id: 's-3', venue_id: VENUE_ID, member_id: MEMBER_ID, table_number: 12, status: 'completed' },
    );

    const ok = await put(OWNER, {
      time_balance_delta: 120,
      card_action: 'manual',
      card_operation_id: OP_1,
    });
    expect(ok.statusCode).toBe(200);
    expect(broadcastTableSyncMock).toHaveBeenCalledTimes(2);
    expect(broadcastTableSyncMock).toHaveBeenCalledWith({
      venueId: VENUE_ID,
      tableNumber: 4,
      reason: 'member_card_time_updated',
    });
    expect(broadcastTableSyncMock).toHaveBeenCalledWith({
      venueId: VENUE_ID,
      tableNumber: 9,
      reason: 'member_card_time_updated',
    });

    harness.db.failTables.commander_table_sessions = true;
    const resilient = await put(OWNER, {
      time_balance_delta: 30,
      card_action: 'manual',
      card_operation_id: OP_2,
    });
    expect(resilient.statusCode).toBe(200);
    expect(resilient.body.success).toBe(true);
  });
});

describe('2. src/lib/commander/cardTimeSlip.js formatting, escaping & zero-popup printing', () => {
  beforeEach(() => {
    escposMock.getConnectedPrinterInfo.mockReturnValue({ connected: false });
    escposMock.isSilentAutoPrintEnabled.mockReturnValue(false);
    escposMock.getSavedLanPrinter.mockReturnValue(null);
    escposMock.printReceiptsDirect.mockResolvedValue({ printed: false });
    escposMock.isDesktopSilentPrintAvailable.mockReturnValue(false);
    escposMock.printHtmlSilentlyViaDesktop.mockResolvedValue({ printed: false });
  });

  it('formats hours/minutes and signed minute deltas cleanly', () => {
    expect(formatHoursMinutes(0)).toBe('0h 0m');
    expect(formatHoursMinutes(45)).toBe('0h 45m');
    expect(formatHoursMinutes(17071)).toBe('284h 31m');
    expect(formatHoursMinutes(17251)).toBe('287h 31m');
    expect(formatDeltaMinutes(17071, 17251)).toBe('+180m');
    expect(formatDeltaMinutes(300, 240)).toBe('-60m');
    expect(formatDeltaMinutes(120, 120)).toBe('0m');
  });

  it('escapes all HTML-sensitive fields and renders required receipt details in plain black on white', () => {
    const html = buildCardTimeReceiptHtml(
      {
        id: 'rcpt-<123>',
        member_number: 'CARD-"99"',
        before_minutes: 17071,
        after_minutes: 17251,
        reason: '<script>alert("xss")</script> & Comp',
        actor_name: "O'Connor <Mgr>",
        created_at: '2026-12-13T08:15:00.000Z',
      },
      { first_name: '<b>Jane</b>', last_name: 'Doe' },
      'Club <JAQK> & Lounge',
    );

    expect(html).toContain('Card Time Adjustment Receipt');
    expect(html).toContain('Club &lt;JAQK&gt; &amp; Lounge');
    expect(html).toContain('&lt;b&gt;Jane&lt;/b&gt; Doe');
    expect(html).toContain('CARD-&quot;99&quot;');
    expect(html).toContain('284h 31m -&gt; 287h 31m');
    expect(html).toContain('+180m');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; Comp');
    expect(html).toContain('O&#39;Connor &lt;Mgr&gt;');
    expect(html).toContain('rcpt-&lt;123&gt;');
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<b>Jane</b>');
    expect(html).toContain('background: #fff; color: #000');

    const thermal = buildCardTimeThermalPayload(
      { id: 'rcpt-1', member_number: 'CLUB-0042', before_minutes: 120, after_minutes: 60, reason: 'Manual time deduction', actor_name: 'Morgan' },
      { first_name: 'Jane', last_name: 'Doe' },
      'Club JAQK',
    );
    expect(thermal.venueName).toBe('Club JAQK');
    expect(thermal.title).toBe('CARD TIME ADJUSTMENT RECEIPT');
    expect(thermal.lines).toEqual(expect.arrayContaining([
      { label: 'Old Balance', value: '2h 0m' },
      { label: 'New Balance', value: '1h 0m' },
      { label: 'Change', value: '-60m' },
      { label: 'Authorized By', value: 'Morgan' },
    ]));
  });

  it('prints directly to connected thermal printer when available and uses zero window.open calls', async () => {
    escposMock.getConnectedPrinterInfo.mockReturnValue({ connected: true, name: 'Star TSP100III' });
    escposMock.printReceiptsDirect.mockResolvedValue({ printed: true, printer: { name: 'Star TSP100III' } });

    const res = await printCardTimeSlip(
      { id: RECEIPT_1, before_minutes: 120, after_minutes: 180, reason: 'Manual time addition', actor_name: 'Dan' },
      { first_name: 'Jane', last_name: 'Doe', member_number: 'CLUB-0042' },
      'Club JAQK',
    );
    expect(res.printed).toBe(true);
    expect(res.method).toBe('direct');
    expect(escposMock.printReceiptsDirect).toHaveBeenCalledTimes(1);

    const slipSrc = readRepo('src/lib/commander/cardTimeSlip.js');
    expect(slipSrc).not.toContain('window.open(');
    expect(slipSrc).not.toMatch(/[\u2013\u2014]/);
  });

  it('falls back to hidden-iframe printing when no thermal printer is connected', async () => {
    vi.useFakeTimers();
    const origDoc = globalThis.document;
    let writtenHtml = '';
    const listeners = {};
    const printSpy = vi.fn();
    const focusSpy = vi.fn();
    const removeSpy = vi.fn();
    const fakeIframe = {
      style: {},
      isConnected: true,
      setAttribute: vi.fn(),
      remove: removeSpy,
      contentWindow: {
        focus: focusSpy,
        print: printSpy,
        addEventListener: vi.fn((evt, fn) => { listeners[evt] = fn; }),
      },
      contentDocument: {
        open: vi.fn(),
        write: vi.fn((chunk) => { writtenHtml += chunk; }),
        close: vi.fn(),
      },
    };
    globalThis.document = {
      createElement: vi.fn(() => fakeIframe),
      body: { appendChild: vi.fn() },
    };
    try {
      const printPromise = printCardTimeSlip(
        { id: RECEIPT_1, before_minutes: 180, after_minutes: 120, reason: 'Manual time deduction', actor_name: 'Morgan' },
        { first_name: 'Jane', last_name: 'Doe', member_number: 'CLUB-0042' },
        'Club JAQK',
      );
      await vi.advanceTimersByTimeAsync(200);
      const res = await printPromise;
      expect(res).toEqual({ printed: true, method: 'iframe' });
      expect(writtenHtml).toContain('Card Time Adjustment Receipt');
      expect(writtenHtml).toContain('3h 0m -&gt; 2h 0m');
      expect(writtenHtml).toContain('-60m');
      expect(focusSpy).toHaveBeenCalledTimes(1);
      expect(printSpy).toHaveBeenCalledTimes(1);
      listeners.afterprint?.();
      expect(removeSpy).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.document = origDoc;
      vi.useRealTimers();
    }
  });
});

describe('3. pages/commander/members/[id].js source contracts', () => {
  const src = readRepo('pages/commander/members/[id].js');

  it('provides Add Time / Deduct Time toggle and puts quick presets above Reason (Optional)', () => {
    expect(src).toContain('Add Time');
    expect(src).toContain('Deduct Time');
    expect(src).toContain('manual_deduct');
    expect(src).toContain('Deduct With Manager PIN');
    expect(src).toContain('Add With PIN');

    const panelStart = src.indexOf('{showAddTime && (');
    const panelEnd = src.indexOf('Latest Confirmed Receipt Quick Print Bar');
    expect(panelStart).toBeGreaterThan(-1);
    expect(panelEnd).toBeGreaterThan(panelStart);
    const panelSlice = src.slice(panelStart, panelEnd);

    const presetsIdx = panelSlice.indexOf('[30, 60, 120, 180]');
    const inputIdx = panelSlice.indexOf('placeholder="Custom Minutes"');
    const submitIdx = panelSlice.indexOf('requestTimeAdjustment');
    const reasonIdx = panelSlice.indexOf('Reason (Optional)');
    expect(presetsIdx).toBeGreaterThan(-1);
    expect(inputIdx).toBeGreaterThan(presetsIdx);
    expect(submitIdx).toBeGreaterThan(inputIdx);
    expect(reasonIdx).toBeGreaterThan(submitIdx);
  });

  it('persists card_operation_id in sessionStorage with replay toast and instant state updates', () => {
    expect(src).toContain('commander.card_adj.${JSON.stringify([venueId, id, action, value, reason])}');
    expect(src).toContain('window.sessionStorage.getItem(slot)');
    expect(src).toContain('window.sessionStorage.setItem(slot, fresh)');
    expect(src).toContain('window.sessionStorage.removeItem(slot)');
    expect(src).toContain('Adjustment Already Applied - Balance Confirmed');
    expect(src).toContain('setMember((prev) => (prev ? { ...prev, ...updatedMember } : updatedMember))');
    expect(src).toContain('setReceipts((prev) => [returnedReceipt, ...prev.filter((r) => r.id !== returnedReceipt.id)])');
    expect(src).toContain("new CustomEvent('commander:member-balance-updated'");
    expect(src).toContain('void fetchMember(undefined, { silent: true })');
    expect(src).toContain('/api/commander/members/loyalty-sync');
  });

  it('enforces MANAGER_ROLES on Deduct Time, Reverse Adjustment, and Ban/Reinstate while keeping CASHIER_VIEW_ROLES on Add Time, Suspend, and Notes via unified StaffPinModal + scoped override cache', () => {
    expect(src).toContain('{ requiredRoles = CASHIER_VIEW_ROLES } = {}');
    expect(src).toContain('if (submittingAction) return;');
    expect(src).toContain('<StaffPinModal');
    expect(src).toContain('purpose="override"');
    expect(src).toContain('const allowCache = hasRole(staffSession, roles)');
    expect(src).toContain('getCachedVerifiedStaffPin(venueId, roles)');
    expect(src).toContain('clearCachedVerifiedStaffPin(venueId)');
    expect(src).toContain('cacheVerifiedStaffPin(venueId, verifiedStaff)');
    expect(src).toContain('requiredRoles={pinModal?.requiredRoles || CASHIER_VIEW_ROLES}');
    expect(src).toContain('cachePin={false}');
    expect(src).toContain('Manager PIN Required For This Action');
    expect(src).toContain('{ requiredRoles: (isDeduct || isHighValueAdd) ? MANAGER_ROLES : CASHIER_VIEW_ROLES }');
    expect(src).toContain('{ requiredRoles: MANAGER_ROLES }');
    expect(src).toContain('{ requiredRoles: needsManagerRole ? MANAGER_ROLES : CASHIER_VIEW_ROLES }');
  });

  it('upgrades Card Time History to a collapsible Satin card with Print Slip and Reverse SatinButtons and zero window.open', () => {
    expect(src).not.toContain('<details');
    expect(src).not.toContain('<summary');
    expect(src).toContain('Card Time History');
    expect(src).toContain('Print Slip');
    expect(src).toContain('Reason For Reversal (Optional)');
    expect(src).toContain('Reverse With Manager PIN');
    expect(src).toContain('handleReplaceLostCard');
    expect(src).not.toContain('handleRotateLostCard');
    expect(src).toContain('/rotate-qr');
    expect(src).not.toContain('window.open(');
    expect(src).not.toMatch(/[\u2013\u2014]/);
  });
});
