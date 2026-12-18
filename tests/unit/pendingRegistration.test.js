/**
 * pendingRegistration.js: the tournament registration retry key survives a
 * reload, so a dropped answer can never become a second buy-in.
 */
import { describe, expect, it } from 'vitest';
import {
  PENDING_REGISTRATION_MAX,
  PENDING_REGISTRATION_TTL_MS,
  clearPendingRegistration,
  findPendingRegistration,
  pendingRegistrationStorageKey,
  readPendingRegistrations,
  registrationAnswerSettles,
  resolveRegistrationKey,
  savePendingRegistration,
  staffIdFromSession,
} from '../../src/lib/commander/pendingRegistration';

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

const throwing = {
  getItem: () => { throw new Error('SecurityError'); },
  setItem: () => { throw new Error('QuotaExceededError'); },
  removeItem: () => { throw new Error('SecurityError'); },
};

const SCOPE = { venueId: 'venue-1', staffId: 'staff-1' };
const T0 = 1_800_000_000_000;
const attempt = (extra = {}) => ({
  key: 'key-1', signature: 'tr-1|member:m-1|entry', tournamentId: 'tr-1', tournamentName: 'Nightly',
  entrant: 'member:m-1', playerName: 'Ada Lovelace', amount: 110, ...extra,
});

describe('save and reuse', () => {
  it('saves before the request and finds the same attempt after a reload', () => {
    const storage = memoryStorage();
    expect(savePendingRegistration(storage, SCOPE, attempt(), T0)).toBe(true);
    const found = findPendingRegistration(storage, SCOPE, 'tr-1|member:m-1|entry', T0 + 60_000);
    expect(found).toMatchObject({ key: 'key-1', tournamentId: 'tr-1', playerName: 'Ada Lovelace', amount: 110, startedAt: T0 });
  });

  it('the stored key wins over a new one, and memory wins over storage for the same signature', () => {
    const stored = { key: 'stored', signature: 's' };
    const makeKey = () => 'fresh';
    expect(resolveRegistrationKey({ memoryAttempt: { signature: '', key: '' }, stored, signature: 's', makeKey })).toEqual({ key: 'stored', reused: true });
    expect(resolveRegistrationKey({ memoryAttempt: { signature: 's', key: 'mem' }, stored, signature: 's', makeKey })).toEqual({ key: 'mem', reused: false });
    expect(resolveRegistrationKey({ memoryAttempt: { signature: 'other', key: 'mem' }, stored: null, signature: 's', makeKey })).toEqual({ key: 'fresh', reused: false });
  });

  it('one entry per signature; a second save replaces the first', () => {
    const storage = memoryStorage();
    savePendingRegistration(storage, SCOPE, attempt(), T0);
    savePendingRegistration(storage, SCOPE, attempt({ startedAt: T0 + 5 }), T0 + 5);
    expect(readPendingRegistrations(storage, SCOPE, T0 + 10)).toHaveLength(1);
  });

  it('keeps at most a bounded number of attempts', () => {
    const storage = memoryStorage();
    for (let i = 0; i < PENDING_REGISTRATION_MAX + 5; i += 1) {
      savePendingRegistration(storage, SCOPE, attempt({ key: `k${i}`, signature: `s${i}` }), T0 + i);
    }
    const all = readPendingRegistrations(storage, SCOPE, T0 + 100);
    expect(all).toHaveLength(PENDING_REGISTRATION_MAX);
    expect(all[all.length - 1].key).toBe(`k${PENDING_REGISTRATION_MAX + 4}`);
  });

  it('clears only the attempt with that key', () => {
    const storage = memoryStorage();
    savePendingRegistration(storage, SCOPE, attempt(), T0);
    savePendingRegistration(storage, SCOPE, attempt({ key: 'key-2', signature: 'tr-2|member:m-1|entry' }), T0);
    expect(clearPendingRegistration(storage, SCOPE, 'key-1')).toBe(true);
    expect(readPendingRegistrations(storage, SCOPE, T0).map((a) => a.key)).toEqual(['key-2']);
    clearPendingRegistration(storage, SCOPE, 'key-2');
    expect(storage.map.size).toBe(0);
  });
});

describe('expiry', () => {
  it('an attempt older than the window is discarded and removed from storage', () => {
    const storage = memoryStorage();
    savePendingRegistration(storage, SCOPE, attempt(), T0);
    expect(findPendingRegistration(storage, SCOPE, attempt().signature, T0 + PENDING_REGISTRATION_TTL_MS)).not.toBeNull();
    expect(findPendingRegistration(storage, SCOPE, attempt().signature, T0 + PENDING_REGISTRATION_TTL_MS + 1)).toBeNull();
    expect(storage.map.size).toBe(0);
  });

  it('an entry dated in the future (clock moved) is not trusted', () => {
    const storage = memoryStorage();
    savePendingRegistration(storage, SCOPE, attempt({ startedAt: T0 + 60_000 }), T0);
    expect(readPendingRegistrations(storage, SCOPE, T0)).toEqual([]);
  });
});

describe('mismatch', () => {
  it('another tournament, entrant or re-entry is a different attempt', () => {
    const storage = memoryStorage();
    savePendingRegistration(storage, SCOPE, attempt(), T0);
    expect(findPendingRegistration(storage, SCOPE, 'tr-2|member:m-1|entry', T0)).toBeNull();
    expect(findPendingRegistration(storage, SCOPE, 'tr-1|member:m-2|entry', T0)).toBeNull();
    expect(findPendingRegistration(storage, SCOPE, 'tr-1|member:m-1|reentry:e-1', T0)).toBeNull();
    expect(findPendingRegistration(storage, SCOPE, '', T0)).toBeNull();
  });

  it('another venue or staff member sees nothing', () => {
    const storage = memoryStorage();
    savePendingRegistration(storage, SCOPE, attempt(), T0);
    expect(readPendingRegistrations(storage, { venueId: 'venue-2', staffId: 'staff-1' }, T0)).toEqual([]);
    expect(readPendingRegistrations(storage, { venueId: 'venue-1', staffId: 'staff-2' }, T0)).toEqual([]);
  });

  it('no venue or staff means no scope and nothing is stored', () => {
    const storage = memoryStorage();
    expect(pendingRegistrationStorageKey({ venueId: '', staffId: 's' })).toBe('');
    expect(savePendingRegistration(storage, { venueId: 'v' }, attempt(), T0)).toBe(false);
    expect(storage.map.size).toBe(0);
  });

  it('staff id comes from the parsed session', () => {
    expect(staffIdFromSession({ id: 'abc' })).toBe('abc');
    expect(staffIdFromSession({ staff_id: 's1', id: 'abc' })).toBe('s1');
    expect(staffIdFromSession(null)).toBe('');
  });
});

describe('storage that throws or holds junk', () => {
  it('never throws, and a registration simply loses reload protection', () => {
    expect(savePendingRegistration(throwing, SCOPE, attempt(), T0)).toBe(false);
    expect(readPendingRegistrations(throwing, SCOPE, T0)).toEqual([]);
    expect(findPendingRegistration(throwing, SCOPE, attempt().signature, T0)).toBeNull();
    expect(() => clearPendingRegistration(throwing, SCOPE, 'key-1')).not.toThrow();
    expect(readPendingRegistrations(null, SCOPE, T0)).toEqual([]);
  });

  it('ignores malformed JSON and malformed entries', () => {
    const storage = memoryStorage();
    const key = pendingRegistrationStorageKey(SCOPE);
    storage.setItem(key, '{not json');
    expect(readPendingRegistrations(storage, SCOPE, T0)).toEqual([]);
    storage.setItem(key, JSON.stringify([{ key: '' }, 'x', null, { ...attempt(), startedAt: T0 }]));
    expect(readPendingRegistrations(storage, SCOPE, T0).map((a) => a.key)).toEqual(['key-1']);
  });
});

describe('which answers settle an attempt', () => {
  it('success and replays settle; refusals settle; no answer, 5xx and timeouts do not', () => {
    expect(registrationAnswerSettles({ ok: true, status: 200, success: true })).toBe(true);
    expect(registrationAnswerSettles({ ok: true, status: 201, success: true })).toBe(true);
    expect(registrationAnswerSettles({ ok: false, status: 400, success: false })).toBe(true);
    expect(registrationAnswerSettles({ ok: false, status: 403, success: false })).toBe(true);
    expect(registrationAnswerSettles({ ok: false, status: 409, success: false })).toBe(true);
    expect(registrationAnswerSettles({ ok: false, status: 500, success: false })).toBe(false);
    expect(registrationAnswerSettles({ ok: false, status: 504, success: false })).toBe(false);
    expect(registrationAnswerSettles({ ok: false, status: 408 })).toBe(false);
    expect(registrationAnswerSettles({ ok: false, status: 429 })).toBe(false);
    expect(registrationAnswerSettles({ ok: true, status: 200, success: false })).toBe(false);
    expect(registrationAnswerSettles({})).toBe(false);
  });
});
