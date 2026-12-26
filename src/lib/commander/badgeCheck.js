/**
 * "Check Every Badge": would each employee's staff badge and club card scan in
 * at a table right now?
 *
 * The answer comes from `resolveStaffByQrScan` and `isDealerEligibleRole`, the
 * same code a real scan runs, so this list cannot say "fine" about a card the
 * table refuses. To avoid several reads per person, the room's staff and the
 * cards that matter are read once and the resolver runs against that copy. The
 * copy has no write methods, so a check cannot change anything.
 */
import { getMemberCardQrPayload } from './memberCardQr';
import { dealerScanRefusalMessage } from './dealerScan';
import { DEFAULT_STAFF_SELECT, isDealerEligibleRole, resolveStaffByQrScan } from './staffQrResolver';

const MEMBER_COLUMNS =
  'id, venue_id, user_id, first_name, last_name, email, phone, member_type, membership_status, member_number, qr_code, card_version, previous_qr_codes, notes';
const STAFF_CARD_TYPES = ['staff', 'employee', 'admin', 'dealer', 'floor', 'manager', 'owner', 'dual'];
const CHUNK = 150;

function likeToRegExp(pattern) {
  let out = '';
  const src = String(pattern ?? '');
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (c === '\\' && i + 1 < src.length) {
      i += 1;
      out += src[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    } else if (c === '%') out += '[\\s\\S]*';
    else if (c === '_') out += '[\\s\\S]';
    else out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`, 'i');
}

const same = (a, b) => a !== null && a !== undefined && String(a) === String(b);

/** Read-only stand-in for the database client, over rows already loaded. */
export function snapshotClient(tables) {
  return {
    from(table) {
      if (!Object.prototype.hasOwnProperty.call(tables, table)) {
        throw new Error(`[badgeCheck] ${table} was not loaded for this check`);
      }
      const tests = [];
      let max = Infinity;
      const rows = () => tables[table].filter((r) => tests.every((t) => t(r))).slice(0, max);
      const add = (t) => { tests.push(t); return q; };
      const q = {
        select: () => q,
        order: () => q,
        eq: (c, v) => add((r) => same(r[c], v)),
        neq: (c, v) => add((r) => r[c] !== null && r[c] !== undefined && !same(r[c], v)),
        in: (c, vs) => add((r) => (vs || []).some((v) => same(r[c], v))),
        is: (c, v) => add((r) => (v === null ? r[c] === null || r[c] === undefined : r[c] === v)),
        not: (c, op, v) => add((r) => !(op === 'is' && v === null && (r[c] === null || r[c] === undefined))),
        ilike: (c, p) => { const re = likeToRegExp(p); return add((r) => r[c] !== null && r[c] !== undefined && re.test(String(r[c]))); },
        overlaps: (c, vs) => add((r) => Array.isArray(r[c]) && r[c].some((x) => vs.includes(x))),
        limit: (n) => { max = n; return q; },
        maybeSingle: async () => ({ data: rows()[0] || null, error: null }),
        then: (ok, bad) => Promise.resolve({ data: rows(), error: null }).then(ok, bad),
      };
      return q;
    },
  };
}

const nameKey = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
const memberName = (m) => `${m.first_name || ''} ${m.last_name || ''}`.trim();

async function loadMembers(sb, venueId, staff) {
  const byId = new Map();
  const collect = async (build) => {
    const { data, error } = await build(
      sb.from('commander_members').select(MEMBER_COLUMNS).eq('venue_id', venueId)
    ).limit(1000);
    if (error) throw error;
    for (const m of data || []) byId.set(String(m.id), m);
  };
  const collectIn = async (column, values) => {
    const unique = [...new Set(values.filter(Boolean).map(String))];
    for (let i = 0; i < unique.length; i += CHUNK) {
      const chunk = unique.slice(i, i + CHUNK);
      await collect((q) => q.in(column, chunk));
    }
  };

  const lastNames = staff.filter((s) => !s.member_id).flatMap((s) => {
    const raw = String(s.display_name || '').trim().split(/\s+/).slice(1).join(' ');
    const lower = raw.toLowerCase();
    return raw ? [raw, lower, raw.toUpperCase(), lower.replace(/(^|[\s'-])\p{L}/gu, (c) => c.toUpperCase())] : [];
  });
  await Promise.all([
    collectIn('id', staff.map((s) => s.member_id)),
    collectIn('user_id', staff.flatMap((s) => [s.user_id, s.linked_user_id])),
    collectIn('last_name', lastNames),
    collect((q) => q.ilike('member_number', 'STAFF-%')),
    collect((q) => q.in('member_type', STAFF_CARD_TYPES)),
  ]);
  // A second card with the same code makes the scan ambiguous, so load it too.
  await collectIn('qr_code', [...byId.values()].map((m) => m.qr_code));
  return [...byId.values()];
}

function fixFor(code) {
  switch (code) {
    case 'MEMBER_BANNED':
    case 'MEMBER_SUSPENDED': return 'Review Their Account In Player Management';
    case 'AMBIGUOUS_CARD': return 'Replace One Of The Two Cards In Player Management';
    case 'NOT_STAFF_MEMBER': return 'Add Them Under Staff';
    case 'STAFF_INACTIVE': return 'Reactivate Them Under Staff';
    default: return 'Print A New Badge From Staff';
  }
}

async function checkCode(client, venueId, code, expectedStaffId) {
  if (!code) return { ok: false, reason: 'No Badge Code On File', fix: 'Print A New Badge From Staff' };
  const resolved = await resolveStaffByQrScan(client, {
    venueId,
    rawInput: code,
    allowLegacyEmployeeMember: true,
    allowMemberNumber: true,
  });
  if (!resolved.ok) {
    return {
      ok: false,
      code: resolved.code || null,
      reason: dealerScanRefusalMessage(resolved, { mayNamePerson: true }),
      fix: fixFor(resolved.code),
    };
  }
  if (expectedStaffId && String(resolved.staff?.id || '') !== String(expectedStaffId)) {
    const other = resolved.staff?.display_name || memberName(resolved.member || {}) || 'Someone Else';
    return { ok: false, code: 'OPENS_AS_ANOTHER_PERSON', reason: `This Code Scans In As ${other}`, fix: 'Print A New Badge From Staff' };
  }
  if (resolved.staff && !isDealerEligibleRole(resolved.staff.role)) {
    return { ok: false, code: 'NON_DEALER_ROLE', reason: 'Their Role Cannot Deal', fix: 'Change Their Role Under Staff' };
  }
  return { ok: true };
}

/** Read-only. Throws on a failed read, so a partial list is never shown as complete. */
export async function checkEveryBadge(sb, venueId) {
  const { data: staffRows, error } = await sb
    .from('commander_staff')
    .select(DEFAULT_STAFF_SELECT)
    .eq('venue_id', venueId)
    .order('display_name', { ascending: true })
    .limit(1000);
  if (error) throw error;
  const allStaff = Array.isArray(staffRows) ? staffRows : [];
  const active = allStaff.filter((s) => s.is_active === true);
  const members = await loadMembers(sb, venueId, active);
  const client = snapshotClient({ commander_staff: allStaff, commander_members: members });

  const employees = [];
  const claimed = new Set();
  for (const s of active) {
    const badge = await checkCode(client, venueId, s.qr_code, s.id);
    const cards = s.member_id
      ? members.filter((m) => same(m.id, s.member_id))
      : members.filter((m) => nameKey(memberName(m)) === nameKey(s.display_name)
        || (m.user_id && (same(s.user_id, m.user_id) || same(s.linked_user_id, m.user_id))));
    let card = { ok: null, reason: 'No Club Card On File' };
    if (s.member_id && cards.length === 0) {
      card = { ok: false, reason: 'Their Linked Club Card No Longer Exists', fix: 'Open Them Under Staff And Save Again' };
    }
    for (const m of cards) {
      claimed.add(String(m.id));
      card = await checkCode(client, venueId, getMemberCardQrPayload(m), s.id);
      if (!card.ok) break;
      if (!s.member_id) card.note = 'Matched By Name Or Account. Links On Their Next Scan.';
    }
    employees.push({
      staff_id: s.id,
      name: s.display_name || 'Staff',
      role: s.role,
      ok: badge.ok && card.ok !== false,
      badge,
      card,
    });
  }

  // Cards that look like staff cards but have no staff account behind them.
  const cardsWithoutStaff = [];
  for (const m of members) {
    const looksLikeStaff = /^STAFF-/i.test(String(m.member_number || ''))
      || STAFF_CARD_TYPES.includes(String(m.member_type || '').toLowerCase());
    if (!looksLikeStaff || claimed.has(String(m.id))) continue;
    const result = await checkCode(client, venueId, getMemberCardQrPayload(m), null);
    if (!result.ok) {
      cardsWithoutStaff.push({ member_id: m.id, name: memberName(m) || 'Card Holder', reason: result.reason, fix: result.fix });
    }
  }

  const failed = employees.filter((e) => !e.ok).length;
  return {
    checked: employees.length,
    passed: employees.length - failed,
    failed,
    employees,
    cards_without_staff: cardsWithoutStaff,
  };
}
