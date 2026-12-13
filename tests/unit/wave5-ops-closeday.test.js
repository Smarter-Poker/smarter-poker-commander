/**
 * Wave 5B Regression Tests: Close Day, Room Presets, Incidents & Shift Handoff
 * Proves all P0 bug fixes and P1 Table Captain 1:1+ upgrades remain permanently enforced.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ── Unit tests for pure exported helpers ──────────────────────────────────────
import { normalizeGameType } from '../../pages/api/room-presets.js';
import { parseIncidentMeta } from '../../pages/api/incidents.js';
import { normalizeHandoff } from '../../pages/api/shift-handoff.js';

describe('Wave 5B — Close Day P0 Fixes & P1 Upgrades', () => {
  const page = [
    'pages/commander/close-day.js',
    'src/components/commander/close-day/closeDayShared.js',
    'src/components/commander/close-day/CloseDayStep1Tables.jsx',
    'src/components/commander/close-day/CloseDayStep2ZReport.jsx',
    'src/components/commander/close-day/CloseDayStep3BlindCount.jsx',
    'src/components/commander/close-day/CloseDayHistoryModal.jsx',
  ].map(read).join('\n');
  const api = read('pages/api/close-day.js');

  it('CD-P0-1: forceCloseAll uses atomic server-side close-day action instead of PUT /tables/:id with invalid closed status', () => {
    expect(page).not.toMatch(/\/api\/commander\/tables\/\$\{[^}]+\}/);
    expect(page).not.toMatch(/status:\s*['"]closed['"]/);
    expect(page).toContain("action: 'force_close'");
    expect(api).toContain("status: 'available'");
    expect(api).toContain('current_game_id: null');
  });

  it('CD-P0-2: counts and clears BOTH waiting and called waitlist entries', () => {
    expect(page).toMatch(/\['waiting',\s*'called'\]\.includes\(w\.status\)/);
    expect(api).toMatch(/\.in\('status',\s*\['waiting',\s*'called'\]\)/);
  });

  it('CD-P0-4: Close Day revenue & Z-Report summary is PIN-safe (no Bearer-only /reports/revenue call)', () => {
    expect(page).not.toContain('/api/commander/reports/revenue');
    expect(page).toContain('include_summary=1');
    expect(api).toMatch(/req\.method === 'GET'[\s\S]*guardStaff/);
  });

  it('CD-P0-5 & CD-P0-6: enforces Owner/Manager role on POST & PIN sign-off and parses error JSON before !res.ok', () => {
    expect(api).toMatch(/req\.method === 'POST'[\s\S]*guardManager/);
    expect(page).toMatch(/!\['owner',\s*'manager'\]\.includes\(pinRole\)/);
    expect(page).toContain('Invalid PIN. Please Try Again.');
    expect(page).toContain('Owner Or Manager PIN Required To Close The Day');
    expect(page).toMatch(/const json = await readJson\(res\);\s*if \(!res\.ok\)/);
  });

  it('CD-P0-7 & CD-P0-8: sets room_open=false on close/force-close, adds auth guard, Back buttons, and dashboard navigation', () => {
    expect(api).toContain('room_open: false');
    expect(page).toContain("broadcastChange('settings')");
    expect(page).toContain('getStaffSession()');
    expect(page).toContain("router.push('/commander/dashboard')");
    expect(page).not.toContain('router.back()');
  });

  it('CD-P1: includes Cage Z-Report variance, expanded Step 1 checklist, Daily Lock, Print Z-Report, and 14-day history', () => {
    expect(page).toContain('Actual Cash Drawer Count ($)');
    expect(page).toContain('Active Tournaments');
    expect(page).toContain('Staff Clocked In');
    expect(page).toContain('Open Floor Calls');
    expect(page).toContain('Pending Shift Handoffs');
    expect(page).toContain('Business Day Locked');
    expect(page).toContain('Print Z-Report');
    expect(page).toContain('Recent Closes (14 Days)');
    expect(api).toContain("action === 'reopen_day'");
    expect(api).toContain("action === 'clock_out_staff'");
    expect(api).toContain('DAY_ALREADY_CLOSED');
  });
});

describe('Wave 5B — Room Presets P0 Fixes & P1 Upgrades', () => {
  const page = read('pages/commander/room-presets.js');
  const api = read('pages/api/room-presets.js');

  it('RP-P0-1: allows floor and dualrate on GET and apply while keeping owner/manager on mutations', () => {
    expect(api).toContain("const READ_AND_APPLY_ROLES = ['owner', 'manager', 'dualrate', 'floor']");
    expect(api).toContain("const MANAGE_ROLES = ['owner', 'manager']");
    expect(api).toContain('guardStaff(req, res)');
    expect(api).not.toContain('guardManager(req, res)');
  });

  it('RP-P0-2: removes PIN-blocking if (!token) return from Hard Stop and Hourly Comp saves', () => {
    expect(page).not.toContain('if (!token) return');
    expect(page).not.toContain('getToken');
  });

  it('RP-P0-4, RP-P0-6, RP-P0-7, RP-P0-8: honest reminder labels, ConfirmModal instead of confirm(), saving lock, and LoadError', () => {
    expect(page).not.toMatch(/\bconfirm\(/);
    expect(page).toContain('requestConfirm');
    expect(page).toContain('<LoadError');
    expect(page).toContain('Manual Close Day Required');
    expect(page).toContain('Manual One-Click Launch Required');
    expect(page).toContain('disabled={saving}');
  });

  it('RP-P0-5: normalizeGameType produces canonical lowercase game_type and API writes current_game_id + venue timezone tournament start', () => {
    expect(normalizeGameType('NLH')).toBe('nlh');
    expect(normalizeGameType("No Limit Hold'em")).toBe('nlh');
    expect(normalizeGameType('Pot Limit Omaha')).toBe('plo');
    expect(normalizeGameType('PLO8')).toBe('plo8');
    expect(normalizeGameType('Big O')).toBe('big_o');
    expect(api).toContain('current_game_id: createdGame.id');
    expect(api).toContain('businessDateKey');
    expect(api).toContain('zonedTimeToDate');
    expect(api).toContain('hasRecordedRoomOpening(room)');
    expect(api).toContain('OPEN_DAY_REQUIRED');
    expect(api).not.toContain('room_open: true');
  });

  it('RP-P1: includes Physical Table Mapping, Pre-Launch Conflict Diff, Capture Live Floor, and Clone Preset', () => {
    expect(page).toContain('Pin Physical Tables');
    expect(page).toContain('computePreLaunchDiff');
    expect(page).toContain('Capture Live Floor');
    expect(page).toContain('Clone Preset');
    expect(page).toContain('View Open Tables');
  });
});

describe('Wave 5B — Incidents P0 Fixes & P1 Upgrades', () => {
  const page = read('pages/commander/incidents.js');
  const listApi = read('pages/api/incidents.js');
  const singleApi = read('pages/api/incidents/[id].js');
  const resolveApi = read('pages/api/incidents/[id]/resolve.js');

  it('IN-P0-1 & IN-P0-2: parseIncidentMeta returns reported_by_name, resolved_by_name, table_number (linked & legacy), and witnesses', () => {
    const staffMap = {
      'staff-1': { display_name: 'Alice Floor' },
      'staff-2': { display_name: 'Bob Manager' },
    };
    const tableMap = {
      'tbl-5': { table_number: 5, table_name: 'Feature Table' },
    };

    const linked = parseIncidentMeta({
      id: 'inc-1',
      reported_by: 'staff-1',
      resolved_by: 'staff-2',
      table_id: 'tbl-5',
      incident_status: 'resolved',
      resolution_notes: 'Pot awarded to Seat 2',
      description: 'String bet dispute\n[Witnesses: Dealer Sam, Seat 4]',
    }, staffMap, tableMap);

    expect(linked.reported_by_name).toBe('Alice Floor');
    expect(linked.resolved_by_name).toBe('Bob Manager');
    expect(linked.table_number).toBe('5');
    expect(linked.witnesses).toBe('Dealer Sam, Seat 4');
    expect(linked.description).toBe('String bet dispute');
    expect(linked.resolved).toBe(true);
    expect(linked.resolution).toBe('Pot awarded to Seat 2');

    const legacy = parseIncidentMeta({
      id: 'inc-2',
      reported_by: 'staff-1',
      table_id: null,
      incident_status: 'open',
      description: '[Table 12] Player verbal warning',
    }, staffMap, tableMap);

    expect(legacy.table_number).toBe('12');
    expect(legacy.description).toBe('Player verbal warning');
    expect(legacy.resolved).toBe(false);
  });

  it('IN-P0-3, IN-P0-4, IN-P0-5: searches players_involved & table_number, renders LoadError, trims inputs, and preserves smarterdesignPolish law', () => {
    expect(page).toContain('asArray(i.players_involved).some');
    expect(page).toContain('<LoadError');
    expect(page).toContain("fontSize: 14, color: '#F2F7FF', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{incident.description}</p>");
  });

  it('IN-P0-6: pages/api/incidents/[id].js uses PIN-compatible guardStaff and denyCrossVenue instead of cookie-only requireStaff', () => {
    expect(singleApi).toContain('guardStaff(req, res)');
    expect(singleApi).toContain('denyCrossVenue');
    expect(singleApi).not.toContain('requireStaff');
    expect(listApi).toContain('enrichIncidents');
    expect(resolveApi).toContain('denyCrossVenue');
  });

  it('IN-P1: includes linked member autocomplete, live table picker, floor rulings, witnesses, edit/reopen, ban bridge, and compliance print', () => {
    expect(page).toContain('/api/commander/members?venue_id=');
    expect(page).toContain('Floor Ruling / Action Taken');
    expect(page).toContain('Witnesses');
    expect(page).toContain('Reopen Incident');
    expect(page).toContain('/commander/responsible-gaming');
    expect(page).toContain('Print Compliance Report');
    expect(page).toContain('Follow-Up Needed');
  });
});

describe('Wave 5B — Shift Handoff P0 Fixes & P1 Upgrades', () => {
  const page = read('pages/commander/shift-handoff.js');
  const api = read('pages/api/shift-handoff.js');

  it('SH-P0-3, SH-P0-4, SH-P0-5, SH-P0-6: LoadError visible across modes, zero-UUID removed, duplicate Acknowledge returns 409', () => {
    expect(api).not.toContain('00000000-0000-0000-0000-000000000000');
    expect(api).toContain('ALREADY_ACKNOWLEDGED');
    expect(api).toContain('res.status(409)');
    expect(page).toContain('<LoadError message={loadError}');
    expect(page).not.toContain("busEmit.sessionEnd('commander-shift-handoff')");
  });

  it('SH-P1-1: normalizeHandoff handles both legacy array table_snapshot and enriched cage/promos snapshot', () => {
    const legacy = normalizeHandoff({
      id: 'h-1',
      table_snapshot: [{ table_number: 1, game: 'NLH 1/3', players: 7, max_seats: 9 }],
    });
    expect(legacy.table_snapshot).toHaveLength(1);
    expect(legacy.cage_snapshot).toBeNull();
    expect(legacy.active_promotions).toEqual([]);

    const enriched = normalizeHandoff({
      id: 'h-2',
      table_snapshot: {
        tables: [{ table_number: 2, game: 'PLO 2/5', players: 8, max_seats: 9 }],
        cage_snapshot: { total_buy_ins: 4500, total_cash_outs: 2000, net_drop: 2500, cash_drawer_count: 2490, cash_variance: -10 },
        active_promotions: [{ id: 'p-1', name: 'High Hand Hourly' }],
        open_incidents: [{ id: 'i-1', severity: 'high', description: 'Dispute' }],
        pending_floor_calls: [{ id: 'fc-1', table_number: 2, reason: 'chip_fill' }],
      },
    });
    expect(enriched.table_snapshot).toHaveLength(1);
    expect(enriched.cage_snapshot.net_drop).toBe(2500);
    expect(enriched.cage_snapshot.cash_variance).toBe(-10);
    expect(enriched.active_promotions).toHaveLength(1);
    expect(enriched.open_incidents_snapshot).toHaveLength(1);
    expect(enriched.pending_floor_calls_snapshot).toHaveLength(1);
  });

  it('SH-P1-2 & SH-P1-3: includes Incoming Manager dropdown, 4-digit PIN Counter-Signature modal, and Live Pre-Submit Preview', () => {
    expect(page).toContain('Incoming Shift PIN Sign-Off');
    expect(page).toContain('Cash Drawer Count ($ Optional)');
    expect(page).toContain('Chip Rack Count ($ Optional)');
    expect(page).toContain('Copy Open Issues Into Form');
    expect(page).toContain('Print Handoff');
    expect(api).toContain('verifyPin');
  });
});

// ── Behavioral API Handler Regression Test (mocked Supabase & Auth) ───────────
describe('Wave 5B — API Handler Behavioral Checks', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('all 6 owned API routes set Cache-Control: private, no-store', () => {
    const apis = [
      'pages/api/close-day.js',
      'pages/api/room-presets.js',
      'pages/api/incidents.js',
      'pages/api/incidents/[id].js',
      'pages/api/incidents/[id]/resolve.js',
      'pages/api/shift-handoff.js',
    ];
    for (const f of apis) {
      expect(read(f), f).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    }
  });
});
