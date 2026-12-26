/**
 * Member Check-In API Alias (hyphenated route compatibility -> /api/commander/members/check-in)
 * Delegates 100% to pages/api/members/checkin.js (guardStaff, denyCrossVenue, applyRateLimit,
 * Responsible Gaming self-exclusion, and Same-Owner Chain Security Watchlist).
 */
export { default } from './checkin';
