/**
 * Pending tournament registration attempts, kept in browser storage so a
 * reload cannot turn one buy-in into two.
 *
 * The register route de-duplicates on the client idempotency_key: the same key
 * twice answers `replayed: true` and charges once. That key used to live only
 * in component state, so a cashier whose network dropped mid-request and who
 * reloaded the page got a NEW key on the next press, and the server, seeing a
 * new key, could charge the player a second time.
 *
 * Now the attempt is written here BEFORE the request is sent, and removed only
 * when the server gives an answer that settles it (success, a replay, or a
 * definitive refusal). An attempt with no answer (network error, 5xx, timeout)
 * stays, and the next press for the same tournament and entrant reuses its key
 * so the server replays the first request instead of charging again.
 *
 * Storage is scoped to venue and staff member, and every access is guarded:
 * storage can be missing, full, blocked (private mode) or hold junk. A storage
 * failure never blocks a registration; it only loses the reload protection,
 * exactly the behaviour before this module existed.
 *
 * Pure: storage and clock are injected, so the rules are unit tested.
 */

export const PENDING_REGISTRATION_PREFIX = 'commander_pending_tournament_registration_v1';
/** How long an unanswered attempt is offered for completion. */
export const PENDING_REGISTRATION_TTL_MS = 15 * 60 * 1000;
/** A bound on what one scope keeps, so junk can never grow without limit. */
export const PENDING_REGISTRATION_MAX = 20;

function cleanPart(value) {
  return String(value ?? '').trim();
}

/** The storage key for one venue and one staff member, or '' when either is unknown. */
export function pendingRegistrationStorageKey({ venueId, staffId } = {}) {
  const venue = cleanPart(venueId);
  const staff = cleanPart(staffId);
  if (!venue || !staff) return '';
  return `${PENDING_REGISTRATION_PREFIX}:${venue}:${staff}`;
}

/** The staff id a parsed staff session carries, or ''. */
export function staffIdFromSession(staff) {
  if (!staff || typeof staff !== 'object') return '';
  return cleanPart(staff.staff_id || staff.id || staff.user_id || staff.email || '');
}

/** The browser's localStorage, or null when it cannot be reached. */
export function browserStorage() {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage || null;
  } catch {
    return null;
  }
}

function isAttempt(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && typeof value.key === 'string' && value.key
    && typeof value.signature === 'string' && value.signature
    && Number.isFinite(Number(value.startedAt)),
  );
}

function isLive(attempt, now) {
  const age = now - Number(attempt.startedAt);
  return age >= 0 && age <= PENDING_REGISTRATION_TTL_MS;
}

function readRaw(storage, storageKey) {
  if (!storage || !storageKey) return [];
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isAttempt) : [];
  } catch {
    return [];
  }
}

function writeRaw(storage, storageKey, attempts) {
  if (!storage || !storageKey) return false;
  try {
    if (attempts.length === 0) storage.removeItem(storageKey);
    else storage.setItem(storageKey, JSON.stringify(attempts));
    return true;
  } catch {
    return false;
  }
}

/**
 * Every unexpired attempt in this scope. Expired or malformed entries are
 * dropped from storage as a side effect of the read.
 */
export function readPendingRegistrations(storage, scope, now = Date.now()) {
  const storageKey = pendingRegistrationStorageKey(scope);
  const all = readRaw(storage, storageKey);
  const live = all.filter((attempt) => isLive(attempt, now));
  if (live.length !== all.length) writeRaw(storage, storageKey, live);
  return live;
}

/** The unexpired attempt for this signature (tournament, entrant, re-entry), or null. */
export function findPendingRegistration(storage, scope, signature, now = Date.now()) {
  if (!signature) return null;
  return readPendingRegistrations(storage, scope, now).find((attempt) => attempt.signature === signature) || null;
}

/**
 * Record an attempt before its request is sent. One entry per signature: a
 * second save for the same signature replaces the first (it carries the same
 * key whenever the caller reused it). Returns true when it was stored.
 */
export function savePendingRegistration(storage, scope, attempt, now = Date.now()) {
  const storageKey = pendingRegistrationStorageKey(scope);
  if (!storageKey || !attempt || !attempt.key || !attempt.signature) return false;
  const entry = {
    key: String(attempt.key),
    signature: String(attempt.signature),
    tournamentId: cleanPart(attempt.tournamentId),
    tournamentName: cleanPart(attempt.tournamentName),
    entrant: cleanPart(attempt.entrant),
    playerName: cleanPart(attempt.playerName),
    amount: Number.isFinite(Number(attempt.amount)) ? Number(attempt.amount) : null,
    startedAt: Number.isFinite(Number(attempt.startedAt)) ? Number(attempt.startedAt) : now,
  };
  const others = readPendingRegistrations(storage, scope, now).filter((a) => a.signature !== entry.signature);
  const next = [...others, entry].slice(-PENDING_REGISTRATION_MAX);
  return writeRaw(storage, storageKey, next);
}

/** Remove the attempt that used this key. Returns true when storage now holds no such attempt. */
export function clearPendingRegistration(storage, scope, key) {
  const storageKey = pendingRegistrationStorageKey(scope);
  if (!storageKey || !key) return false;
  const all = readRaw(storage, storageKey);
  const kept = all.filter((attempt) => attempt.key !== key);
  if (kept.length === all.length) return true;
  return writeRaw(storage, storageKey, kept);
}

/**
 * The key to send for an attempt: the in-memory key when this dialog already
 * made one for the same signature, else a stored unanswered attempt's key (a
 * reload happened in between), else a new one. `reused` says the stored key
 * was taken, so the cashier can be told a previous attempt is being completed.
 */
export function resolveRegistrationKey({ memoryAttempt, stored, signature, makeKey }) {
  if (memoryAttempt && memoryAttempt.signature === signature && memoryAttempt.key) {
    return { key: memoryAttempt.key, reused: false };
  }
  if (stored && stored.signature === signature && stored.key) {
    return { key: stored.key, reused: true };
  }
  return { key: makeKey(), reused: false };
}

/**
 * Whether an answer from the register route settles the attempt, so its
 * stored key can go. Success (including a replay) settles it. So does a
 * refusal the server made deliberately (4xx), because a refusal records no
 * entry and charges nothing. A 5xx, a timeout-class 4xx (408, 425, 429) or no
 * answer at all does not: the first request may still have been recorded.
 */
export function registrationAnswerSettles({ ok, status, success } = {}) {
  if (ok && success) return true;
  const code = Number(status);
  if (!Number.isInteger(code)) return false;
  if (code === 408 || code === 425 || code === 429) return false;
  return code >= 400 && code < 500;
}
