/**
 * Likely duplicate member records within one venue (2026-12-18).
 *
 * WHY THIS EXISTS
 * Member identity is the root of most cashier defects: one person on two
 * member cards splits their cage history, Title 31 totals, comps and time
 * balance across two records, and two people under one name get each other's
 * history. Nothing in Club Commander looked for the first case. The enrol
 * route refuses an exact ID number match at sign-up time
 * (pages/api/members/index.js), but every record created before that check,
 * imported from CSV, or typed with a different ID format, a missing state, an
 * accent or a swapped first and last name slipped through.
 *
 * Pure. Read only. It never decides a merge: it lists groups for a manager to
 * review (pages/api/members/duplicates.js) and the merge plan
 * (pages/api/members/merge-plan.js) shows what a merge would move.
 *
 * RULES (a pair is a likely duplicate when either holds)
 *  1. same_id_number: the same normalized ID number (letters and digits only,
 *     upper case, at least 4 characters) and compatible states (equal, or one
 *     of them not recorded).
 *  2. same_dob_similar_name: the same date of birth and a similar name: the
 *     full names (case, accents, spacing and punctuation ignored) differ by at
 *     most one character (insert, delete, replace or swap of two neighbours),
 *     or the first and last names are swapped.
 * Pairs are joined transitively into groups.
 */

import { memberRowFor, maskIdNumber } from './memberPrivacy';

export const DUPLICATE_REASONS = Object.freeze({
  same_id_number: 'Same ID Number',
  same_dob_similar_name: 'Same Date Of Birth And Similar Name',
});

export const MIN_ID_NUMBER_LENGTH = 4;
// A date-of-birth bucket bigger than this is a placeholder date (1900-01-01
// typed for everyone), not a duplicate signal; comparing it pairwise would be
// quadratic for no useful answer.
export const MAX_DOB_BUCKET = 400;

const ERASURE_TAG = '[LAWFUL-ERASURE-TOMBSTONE:';

/** Lower case, accents removed, everything but letters and digits removed. */
export function normalizeNamePart(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Upper case letters and digits only; '' when shorter than MIN_ID_NUMBER_LENGTH. */
export function normalizeIdNumber(value) {
  const out = String(value ?? '').normalize('NFKD').toUpperCase().replace(/[^A-Z0-9]+/g, '');
  return out.length >= MIN_ID_NUMBER_LENGTH ? out : '';
}

export function normalizeIdState(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z]+/g, '');
}

/** YYYY-MM-DD or '' */
export function normalizeDob(value) {
  const s = String(value ?? '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

/**
 * True when a and b are within one edit: one insert, delete, replace, or a
 * swap of two neighbouring characters. Empty strings never match.
 */
export function withinOneEdit(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  if (la === lb) {
    const diffs = [];
    for (let i = 0; i < la; i += 1) {
      if (a[i] !== b[i]) {
        diffs.push(i);
        if (diffs.length > 2) return false;
      }
    }
    if (diffs.length === 1) return true;
    return diffs.length === 2
      && diffs[1] === diffs[0] + 1
      && a[diffs[0]] === b[diffs[1]]
      && a[diffs[1]] === b[diffs[0]];
  }
  const [shorter, longer] = la < lb ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i += 1;
      j += 1;
    } else {
      if (skipped) return false;
      skipped = true;
      j += 1;
    }
  }
  return true;
}

function nameKeys(member) {
  const first = normalizeNamePart(member?.first_name);
  const last = normalizeNamePart(member?.last_name);
  return { first, last, full: `${first}${last}` };
}

/** The name rule of DUPLICATE rule 2. */
export function namesSimilar(a, b) {
  const x = nameKeys(a);
  const y = nameKeys(b);
  if (!x.full || !y.full) return false;
  if (withinOneEdit(x.full, y.full)) return true;
  return Boolean(x.first && x.last && x.first === y.last && x.last === y.first);
}

export function isErasedMember(member) {
  return String(member?.notes || '').includes(ERASURE_TAG)
    || (String(member?.first_name || '') === 'REDACTED' && String(member?.last_name || '') === 'ERASURE');
}

function statesCompatible(a, b) {
  const sa = normalizeIdState(a?.id_state);
  const sb = normalizeIdState(b?.id_state);
  return !sa || !sb || sa === sb;
}

function createdMs(member) {
  const t = Date.parse(member?.created_at || '');
  return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER;
}

/**
 * Group likely duplicates. Returns groups sorted largest first, then by the
 * oldest record in the group; members inside a group oldest first (the oldest
 * record is usually the one to keep, but the manager decides).
 *
 * @param {Array<object>} members rows with id, first_name, last_name,
 *   date_of_birth, id_number, id_state, created_at (notes optional)
 * @returns {{ groups: Array<{ key: string, member_ids: string[], reasons: string[] }>, skipped_dob_buckets: number }}
 */
export function findDuplicateGroups(members) {
  const rows = (Array.isArray(members) ? members : [])
    .filter((m) => m && m.id && !isErasedMember(m));
  const byId = new Map(rows.map((m) => [String(m.id), m]));
  const parent = new Map();
  const find = (x) => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root);
    let cur = x;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur);
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const edgeReasons = new Map();
  const link = (a, b, reason) => {
    const ia = String(a.id);
    const ib = String(b.id);
    if (ia === ib) return;
    if (!parent.has(ia)) parent.set(ia, ia);
    if (!parent.has(ib)) parent.set(ib, ib);
    const ra = find(ia);
    const rb = find(ib);
    if (ra !== rb) parent.set(ra, rb);
    for (const id of [ia, ib]) {
      if (!edgeReasons.has(id)) edgeReasons.set(id, new Set());
      edgeReasons.get(id).add(reason);
    }
  };

  // Rule 1: same normalized ID number, compatible state.
  const byNumber = new Map();
  for (const m of rows) {
    const n = normalizeIdNumber(m.id_number);
    if (!n) continue;
    if (!byNumber.has(n)) byNumber.set(n, []);
    byNumber.get(n).push(m);
  }
  for (const bucket of byNumber.values()) {
    for (let i = 0; i < bucket.length; i += 1) {
      for (let j = i + 1; j < bucket.length; j += 1) {
        if (statesCompatible(bucket[i], bucket[j])) link(bucket[i], bucket[j], 'same_id_number');
      }
    }
  }

  // Rule 2: same date of birth and similar name.
  const byDob = new Map();
  for (const m of rows) {
    const d = normalizeDob(m.date_of_birth);
    if (!d) continue;
    if (!byDob.has(d)) byDob.set(d, []);
    byDob.get(d).push(m);
  }
  let skippedDobBuckets = 0;
  for (const bucket of byDob.values()) {
    if (bucket.length < 2) continue;
    if (bucket.length > MAX_DOB_BUCKET) {
      skippedDobBuckets += 1;
      continue;
    }
    for (let i = 0; i < bucket.length; i += 1) {
      for (let j = i + 1; j < bucket.length; j += 1) {
        if (namesSimilar(bucket[i], bucket[j])) link(bucket[i], bucket[j], 'same_dob_similar_name');
      }
    }
  }

  const grouped = new Map();
  for (const id of parent.keys()) {
    const root = find(id);
    if (!grouped.has(root)) grouped.set(root, []);
    grouped.get(root).push(id);
  }
  const groups = [];
  for (const ids of grouped.values()) {
    if (ids.length < 2) continue;
    ids.sort((a, b) => (createdMs(byId.get(a)) - createdMs(byId.get(b))) || a.localeCompare(b));
    const reasons = new Set();
    for (const id of ids) for (const r of edgeReasons.get(id) || []) reasons.add(r);
    groups.push({
      key: ids.join(':'),
      member_ids: ids,
      reasons: Object.keys(DUPLICATE_REASONS).filter((r) => reasons.has(r)),
    });
  }
  groups.sort((a, b) => (b.member_ids.length - a.member_ids.length)
    || (createdMs(byId.get(a.member_ids[0])) - createdMs(byId.get(b.member_ids[0])))
    || a.key.localeCompare(b.key));
  return { groups, skipped_dob_buckets: skippedDobBuckets };
}

/** limit 1..100 (default 25), offset >= 0. truncated: more groups exist after this page. */
export function pageGroups(groups, { limit, offset } = {}) {
  const list = Array.isArray(groups) ? groups : [];
  const lim = Math.min(Math.max(parseInt(limit, 10) || 25, 1), 100);
  const off = Math.max(parseInt(offset, 10) || 0, 0);
  const page = list.slice(off, off + lim);
  return { groups: page, total: list.length, limit: lim, offset: off, truncated: off + page.length < list.length };
}

/** The fields a duplicate group shows, after the caller's role filter. */
export function duplicateMemberView(staff, row) {
  const safe = memberRowFor(staff, row) || {};
  return {
    id: row.id,
    first_name: safe.first_name || '',
    last_name: safe.last_name || '',
    member_number: safe.member_number || null,
    created_at: safe.created_at || null,
    date_of_birth: Object.prototype.hasOwnProperty.call(safe, 'date_of_birth') ? safe.date_of_birth || null : undefined,
    id_state: Object.prototype.hasOwnProperty.call(safe, 'id_state') ? safe.id_state || null : undefined,
    id_number_masked: Object.prototype.hasOwnProperty.call(safe, 'id_number_masked') ? safe.id_number_masked : (
      Object.prototype.hasOwnProperty.call(safe, 'id_number') ? maskIdNumber(safe.id_number) : undefined
    ),
    linked: Boolean(row.user_id),
    membership_status: safe.membership_status || null,
  };
}

export default {
  duplicateMemberView,
  DUPLICATE_REASONS,
  normalizeNamePart,
  normalizeIdNumber,
  normalizeIdState,
  normalizeDob,
  withinOneEdit,
  namesSimilar,
  isErasedMember,
  findDuplicateGroups,
  pageGroups,
};
