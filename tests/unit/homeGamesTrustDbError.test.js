/**
 * Home Game trust refusals from the database become client errors
 * (2026-12-17). One helper, src/lib/home-games/trustDbError.js, maps them
 * for every route; respondToMembershipRpcError delegates to it, so every
 * membership and RSVP path answers the same way. The routes threw these as
 * HTTP 500 "Internal Server Error". The end-to-end route cases are in
 * homeGamesHubContract.test.js.
 */
import { describe, it, expect } from 'vitest';
import { mapTrustDbError, respondToTrustDbError, TRUST_DB_ERRORS } from '../../src/lib/home-games/trustDbError';
import { respondToMembershipRpcError, mapMembershipRpcError } from '../../src/lib/home-games/membershipRpcError';

// The exact RAISE format of 20261217152914_home_game_trust_safety.sql, as PostgREST relays it.
const raised = {
  HOST_TERMS_REQUIRED: { code: 'P0001', message: 'HOST_TERMS_REQUIRED', details: null, hint: 'Accept The Home Game Host Terms Before Creating A Group' },
  LISTING_TEXT_NOT_ALLOWED: { code: 'P0001', message: 'LISTING_TEXT_NOT_ALLOWED', details: 'rake', hint: 'Hosts Cannot Take A Rake, House Cut Or Any Fee For Hosting' },
  AGE_CONFIRMATION_REQUIRED: { code: 'P0001', message: 'AGE_CONFIRMATION_REQUIRED', details: null, hint: 'Confirm You Are At Least 21, Or The Legal Age For Poker Where You Live, Before Requesting A Seat' },
  RATE_LIMITED: { code: 'P0001', message: 'RATE_LIMITED', details: 'join', hint: 'Daily limit of 10 reached. Try again tomorrow.' },
  ONBOARDING_REQUIRED: { code: 'P0001', message: 'ONBOARDING_REQUIRED', details: null, hint: 'Complete the Home Games welcome flow (age, jurisdiction, policy acceptance) before using Home Games.' },
};
const res = () => ({ headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(d) { this.body = d; return this; } });

describe('mapTrustDbError', () => {
  it.each([
    ['HOST_TERMS_REQUIRED', 403],
    ['LISTING_TEXT_NOT_ALLOWED', 400],
    ['AGE_CONFIRMATION_REQUIRED', 403],
    ['RATE_LIMITED', 429],
    ['ONBOARDING_REQUIRED', 403],
  ])('%s is %i with the code, the DETAIL and the HINT', (code, status) => {
    const e = raised[code];
    expect(mapTrustDbError(e)).toEqual({ status, body: { success: false, error: code, details: e.details, message: e.hint } });
    expect(TRUST_DB_ERRORS[code]).toBe(status);
  });

  it('passes the listing problem and the allowance kind through as details', () => {
    expect(mapTrustDbError(raised.LISTING_TEXT_NOT_ALLOWED).body.details).toBe('rake');
    expect(mapTrustDbError(raised.RATE_LIMITED).body.details).toBe('join');
  });

  it('ignores everything that is not exactly one of the four codes', () => {
    for (const e of [null, undefined, 'RATE_LIMITED', {}, { message: 'duplicate key value' },
      { message: 'error: RATE_LIMITED somewhere' }, { message: 'rate_limited' }, { message: 'toString' }, { message: 'HOST_TERMS_REQUIRED_X' }]) {
      expect(mapTrustDbError(e)).toBeNull();
    }
    const r = res();
    expect(respondToTrustDbError(r, { message: 'boom' })).toBe(false);
    expect(r.code).toBeUndefined();
  });

  it('bounds the text it echoes', () => {
    expect(mapTrustDbError({ ...raised.LISTING_TEXT_NOT_ALLOWED, details: 'x'.repeat(2000) }).body.details).toHaveLength(500);
    expect(mapTrustDbError({ ...raised.RATE_LIMITED, details: '  ', hint: 7 }).body).toMatchObject({ details: null, message: null });
  });
});

describe('every membership path answers through the same mapping', () => {
  it.each(Object.keys(raised))('respondToMembershipRpcError answers %s like the helper, with or without success', (code) => {
    for (const includeSuccess of [true, false]) {
      const r = res();
      expect(respondToMembershipRpcError(r, raised[code], { includeSuccess })).toBe(true);
      expect(r.code).toBe(mapTrustDbError(raised[code]).status);
      expect(r.body).toEqual(mapTrustDbError(raised[code]).body);
    }
  });
  it('membership codes keep their own mapping', () => {
    expect(mapMembershipRpcError({ message: 'GROUP_NOT_FOUND' })).toMatchObject({ status: 404 });
    const r = res();
    expect(respondToMembershipRpcError(r, { message: 'GROUP_NOT_FOUND' })).toBe(true);
    expect(r.body).toEqual({ success: false, code: 'GROUP_NOT_FOUND', error: 'Group Not Found' });
  });
});
