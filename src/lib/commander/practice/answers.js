/** How the practice room answers: the same shapes the real routes use, and the limits it shares with them. */
export const PRACTICE_VENUE_ID = 'practice';
export const PRACTICE_ROOM_NAME = 'Practice Room';
export const PRACTICE_PIN = '1234';
export const PRACTICE_REFUSAL = 'Not Available In Practice';
/** The manager the practice PIN belongs to: never the cashier who asked, so two people sign. */
export const PRACTICE_MANAGER = 'Practice Manager';

export const DAY_MS = 86400000;
export const DUAL_CUSTODY = 500;
export const MAX_AMOUNT = 1000000;
export const MEMBER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ok = (data, extra = {}, status = 200) => ({ status, body: { success: true, data, ...extra } });
export const refuse = (status, error, code, extra = {}) => ({ status, body: { success: false, ...(code ? { code } : {}), error, ...extra } });
// The tournament, drawer and pre-order routes answer with { error: { code, message } }.
export const refuseCoded = (status, code, message, extra = {}) => ({ status, body: { success: false, error: { code, message }, ...extra } });
export const notInPractice = () => refuseCoded(403, 'PRACTICE_ONLY', PRACTICE_REFUSAL);
export const amountOf = (value) => (value === null || value === undefined || value === '' || typeof value === 'boolean' ? NaN : Number(value));
export const nameOf = (m) => `${m.first_name} ${m.last_name}`;
export const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
