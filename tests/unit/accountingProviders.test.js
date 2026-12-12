/**
 * Round 3 lane 8 (2026-12-11): the QuickBooks Online and Xero connectors,
 * driven by a fetch double. Proves the documented request shapes (endpoints,
 * auth headers, form bodies, JournalEntry / ManualJournal payloads), token
 * refresh, the Needs App Keys switch, and that error text never carries a
 * token. Nothing here reaches the real APIs.
 */
import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import { createAccountingProviders, checkJournalLines, DEFAULT_XERO_SCOPES } from '../../src/lib/commander/accountingProviders';
import { fetchDouble, fakeJwt } from './helpers/fetchDouble';

const NOW = Date.parse('2026-12-11T18:00:00Z');
const env = {
  QBO_CLIENT_ID: 'qbo-id', QBO_CLIENT_SECRET: 'qbo-secret',
  XERO_CLIENT_ID: 'xero-id', XERO_CLIENT_SECRET: 'xero-secret',
  ACCOUNTING_TOKEN_KEY: crypto.randomBytes(32).toString('base64'),
  COMMANDER_PUBLIC_ORIGIN: 'https://commander.smarter.poker/',
};
const REDIRECT = 'https://commander.smarter.poker/api/commander/accounting/callback';
const basic = (id, secret) => `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;

const LINES = [
  { account_key: 'cashClearing', debit: 208, credit: 0, memo: 'Daily House Revenue Receipts', provider_account: { id: '35', code: '1000', name: 'Clearing' } },
  { account_key: 'timeBillingRevenue', debit: 0, credit: 48, memo: 'Time', provider_account: { id: '79', code: '4000', name: 'Time Revenue' } },
  { account_key: 'membershipRevenue', debit: 0, credit: 120, memo: 'Members', provider_account: { id: '80', code: '4010', name: 'Membership' } },
  { account_key: 'tournamentFeeRevenue', debit: 0, credit: 40, memo: 'Fees', provider_account: { id: '81', code: '4020', name: 'Fees' } },
];

describe('configuration switch', () => {
  it('Needs App Keys until every value is set, naming only env names', () => {
    const p = createAccountingProviders({ env: {} });
    expect(p.quickbooks.isConfigured()).toBe(false);
    expect(p.quickbooks.missingEnv()).toEqual(['QBO_CLIENT_ID', 'QBO_CLIENT_SECRET', 'ACCOUNTING_TOKEN_KEY', 'COMMANDER_PUBLIC_ORIGIN']);
    expect(p.xero.missingEnv()).toEqual(['XERO_CLIENT_ID', 'XERO_CLIENT_SECRET', 'ACCOUNTING_TOKEN_KEY', 'COMMANDER_PUBLIC_ORIGIN']);
    const half = createAccountingProviders({ env: { ...env, XERO_CLIENT_SECRET: '' } });
    expect(half.quickbooks.isConfigured()).toBe(true);
    expect(half.xero.missingEnv()).toEqual(['XERO_CLIENT_SECRET']);
    // An http origin is not a usable redirect URI.
    expect(createAccountingProviders({ env: { ...env, COMMANDER_PUBLIC_ORIGIN: 'http://commander.smarter.poker' } }).quickbooks.missingEnv()).toEqual(['COMMANDER_PUBLIC_ORIGIN']);
    expect(createAccountingProviders({ env: { ...env, ACCOUNTING_TOKEN_KEY: 'short' } }).xero.missingEnv()).toEqual(['ACCOUNTING_TOKEN_KEY']);
  });
});

describe('QuickBooks Online', () => {
  it('authorize URL: Intuit endpoint, accounting scope, registered redirect, state', () => {
    const { quickbooks } = createAccountingProviders({ env });
    const u = new URL(quickbooks.authorizeUrl('STATE-1'));
    expect(`${u.origin}${u.pathname}`).toBe('https://appcenter.intuit.com/connect/oauth2');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: 'qbo-id', response_type: 'code', scope: 'com.intuit.quickbooks.accounting', redirect_uri: REDIRECT, state: 'STATE-1',
    });
  });

  it('exchangeCode posts the code to the bearer endpoint with Basic auth and reads the company name', async () => {
    const f = fetchDouble([
      ['POST https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', () => ({ json: { access_token: 'AT-1', refresh_token: 'RT-1', expires_in: 3600, x_refresh_token_expires_in: 8726400 } })],
      ['GET https://quickbooks.api.intuit.com/v3/company/9130/companyinfo/9130', () => ({ json: { CompanyInfo: { CompanyName: 'Club Twelve LLC' } } })],
    ]);
    const { quickbooks } = createAccountingProviders({ env, fetchImpl: f, now: () => NOW });
    const got = await quickbooks.exchangeCode('CODE-1', { realmId: '9130' });
    expect(got).toEqual({
      access_token: 'AT-1', refresh_token: 'RT-1', token_expires_at: new Date(NOW + 3600e3).toISOString(),
      external_org_id: '9130', org_name: 'Club Twelve LLC',
    });
    const [tok, info] = f.calls;
    expect(tok.headers.Authorization).toBe(basic('qbo-id', 'qbo-secret'));
    expect(tok.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(tok.body))).toEqual({ grant_type: 'authorization_code', code: 'CODE-1', redirect_uri: REDIRECT });
    expect(info.url).toBe('https://quickbooks.api.intuit.com/v3/company/9130/companyinfo/9130?minorversion=75');
    expect(info.headers.Authorization).toBe('Bearer AT-1');
  });

  it('refuses a callback without a company (realmId)', async () => {
    const { quickbooks } = createAccountingProviders({ env, fetchImpl: fetchDouble([]) });
    await expect(quickbooks.exchangeCode('CODE-1', {})).rejects.toMatchObject({ code: 'NO_ORGANIZATION' });
  });

  it('refresh posts grant_type=refresh_token and keeps the rotated token', async () => {
    const f = fetchDouble([['POST https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', () => ({ json: { access_token: 'AT-2', refresh_token: 'RT-2', expires_in: 3600 } })]]);
    const { quickbooks } = createAccountingProviders({ env, fetchImpl: f, now: () => NOW });
    const next = await quickbooks.refresh({ refresh_token: 'RT-1' });
    expect(next).toEqual({ access_token: 'AT-2', refresh_token: 'RT-2', token_expires_at: new Date(NOW + 3600e3).toISOString() });
    expect(Object.fromEntries(new URLSearchParams(f.calls[0].body))).toEqual({ grant_type: 'refresh_token', refresh_token: 'RT-1' });
  });

  it('a refused refresh token means Connect Again, and the message has no token in it', async () => {
    const f = fetchDouble([['POST https://oauth.platform.intuit.com', () => ({ status: 400, json: { error: 'invalid_grant' } })]]);
    const { quickbooks } = createAccountingProviders({ env, fetchImpl: f });
    const err = await quickbooks.refresh({ refresh_token: 'RT-SECRET-VALUE' }).catch((e) => e);
    expect(err.code).toBe('TOKEN_REVOKED');
    expect(err.message).not.toContain('RT-SECRET-VALUE');
  });

  it('listAccounts runs the Account query', async () => {
    const f = fetchDouble([['GET https://quickbooks.api.intuit.com/v3/company/9130/query', () => ({ json: { QueryResponse: { Account: [
      { Id: '79', Name: 'Time Revenue', AcctNum: '4000', AccountType: 'Income', FullyQualifiedName: 'Time Revenue' },
      { Id: '35', Name: 'Clearing', AccountType: 'Other Current Asset' },
    ] } } })]]);
    const { quickbooks } = createAccountingProviders({ env, fetchImpl: f });
    const list = await quickbooks.listAccounts({ access_token: 'AT', external_org_id: '9130' });
    expect(list).toEqual([
      { id: '35', code: '', name: 'Clearing', type: 'Other Current Asset' },
      { id: '79', code: '4000', name: 'Time Revenue', type: 'Income' },
    ]);
    const u = new URL(f.calls[0].url);
    expect(u.searchParams.get('query')).toBe('select * from Account where Active = true maxresults 1000');
    expect(u.searchParams.get('minorversion')).toBe('75');
  });

  it('postJournal sends a JournalEntry with Debit/Credit posting types and AccountRef ids', async () => {
    const f = fetchDouble([['POST https://quickbooks.api.intuit.com/v3/company/9130/journalentry', () => ({ json: { JournalEntry: { Id: '148', SyncToken: '0' } } })]]);
    const { quickbooks } = createAccountingProviders({ env, fetchImpl: f });
    const out = await quickbooks.postJournal({ access_token: 'AT', external_org_id: '9130' }, LINES, {
      dateKey: '2026-12-10', venueName: 'Club Twelve', docNumber: 'CD-20261210', idempotencyKey: 'cc-quickbooks-12-2026-12-10-abc',
    });
    expect(out).toEqual({ provider_ref: '148' });
    const call = f.calls[0];
    const u = new URL(call.url);
    expect(u.searchParams.get('requestid')).toBe('cc-quickbooks-12-2026-12-10-abc');
    expect(call.headers.Authorization).toBe('Bearer AT');
    const body = JSON.parse(call.body);
    expect(body.TxnDate).toBe('2026-12-10');
    expect(body.DocNumber).toBe('CD-20261210');
    expect(body.Line).toHaveLength(4);
    expect(body.Line[0]).toEqual({
      Id: '0', Description: 'Daily House Revenue Receipts', Amount: 208, DetailType: 'JournalEntryLineDetail',
      JournalEntryLineDetail: { PostingType: 'Debit', AccountRef: { value: '35', name: 'Clearing' } },
    });
    expect(body.Line[1].JournalEntryLineDetail).toEqual({ PostingType: 'Credit', AccountRef: { value: '79', name: 'Time Revenue' } });
    const sum = (t) => body.Line.filter((l) => l.JournalEntryLineDetail.PostingType === t).reduce((s, l) => s + Math.round(l.Amount * 100), 0);
    expect(sum('Debit')).toBe(sum('Credit'));
  });

  it('a provider validation error is a definite rejection; a 503 or lost connection is ambiguous', async () => {
    const reject = fetchDouble([['POST https://quickbooks', () => ({ status: 400, json: { Fault: { Error: [{ Message: 'Invalid Reference Id', Detail: 'Account 35 is inactive' }] } } })]]);
    const e1 = await createAccountingProviders({ env, fetchImpl: reject }).quickbooks.postJournal({ access_token: 'AT-HIDDEN', external_org_id: '9130' }, LINES, { dateKey: '2026-12-10' }).catch((e) => e);
    expect(e1).toMatchObject({ code: 'PROVIDER_REJECTED', status: 400, ambiguous: false });
    expect(e1.message).toContain('Invalid Reference Id');
    expect(e1.message).not.toContain('AT-HIDDEN');
    const down = fetchDouble([['POST https://quickbooks', () => ({ status: 503, json: {} })]]);
    const e2 = await createAccountingProviders({ env, fetchImpl: down }).quickbooks.postJournal({ access_token: 'AT', external_org_id: '9130' }, LINES, { dateKey: '2026-12-10' }).catch((e) => e);
    expect(e2).toMatchObject({ ambiguous: true, status: 503 });
    const lost = fetchDouble([['POST https://quickbooks', () => { throw new Error('socket hang up'); }]]);
    const e3 = await createAccountingProviders({ env, fetchImpl: lost }).quickbooks.postJournal({ access_token: 'AT', external_org_id: '9130' }, LINES, { dateKey: '2026-12-10' }).catch((e) => e);
    expect(e3).toMatchObject({ code: 'PROVIDER_UNREACHABLE', ambiguous: true });
  });

  it('uses the sandbox host when QBO_ENVIRONMENT=sandbox', async () => {
    const f = fetchDouble([['GET https://sandbox-quickbooks.api.intuit.com/', () => ({ json: { QueryResponse: {} } })]]);
    await createAccountingProviders({ env: { ...env, QBO_ENVIRONMENT: 'sandbox' }, fetchImpl: f }).quickbooks.listAccounts({ access_token: 'AT', external_org_id: '1' });
    expect(f.calls[0].url.startsWith('https://sandbox-quickbooks.api.intuit.com/v3/company/1/query')).toBe(true);
  });

  it('revoke posts the refresh token to the revocation endpoint', async () => {
    const f = fetchDouble([['POST https://developer.api.intuit.com/v2/oauth2/tokens/revoke', () => ({ status: 200 })]]);
    expect(await createAccountingProviders({ env, fetchImpl: f }).quickbooks.revoke({ refresh_token: 'RT-1' })).toBe(true);
    expect(JSON.parse(f.calls[0].body)).toEqual({ token: 'RT-1' });
    expect(f.calls[0].headers.Authorization).toBe(basic('qbo-id', 'qbo-secret'));
  });
});

describe('Xero', () => {
  it('authorize URL: Xero login, granular scopes with offline_access, redirect, state', () => {
    const { xero } = createAccountingProviders({ env });
    const u = new URL(xero.authorizeUrl('STATE-2'));
    expect(`${u.origin}${u.pathname}`).toBe('https://login.xero.com/identity/connect/authorize');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      response_type: 'code', client_id: 'xero-id', redirect_uri: REDIRECT, scope: DEFAULT_XERO_SCOPES, state: 'STATE-2',
    });
    expect(DEFAULT_XERO_SCOPES.split(' ')).toEqual(expect.arrayContaining(['offline_access', 'accounting.manualjournals', 'accounting.settings.read']));
    const legacy = createAccountingProviders({ env: { ...env, XERO_SCOPES: 'offline_access accounting.transactions accounting.settings' } }).xero;
    expect(new URL(legacy.authorizeUrl('s')).searchParams.get('scope')).toBe('offline_access accounting.transactions accounting.settings');
  });

  it('exchangeCode gets tokens, then the tenant authorised in this sign-in from /connections', async () => {
    const at = fakeJwt({ authentication_event_id: 'evt-2' });
    const f = fetchDouble([
      ['POST https://identity.xero.com/connect/token', () => ({ json: { access_token: at, refresh_token: 'XRT-1', expires_in: 1800 } })],
      ['GET https://api.xero.com/connections', () => ({ json: [
        { id: 'c1', authEventId: 'evt-1', tenantId: 'tenant-old', tenantType: 'ORGANISATION', tenantName: 'Old Org', createdDateUtc: '2026-12-11T17:59:00' },
        { id: 'c2', authEventId: 'evt-2', tenantId: 'tenant-new', tenantType: 'ORGANISATION', tenantName: 'Club Twelve Ltd', createdDateUtc: '2026-12-01T00:00:00' },
      ] })],
    ]);
    const { xero } = createAccountingProviders({ env, fetchImpl: f, now: () => NOW });
    const got = await xero.exchangeCode('XCODE');
    expect(got).toEqual({
      access_token: at, refresh_token: 'XRT-1', token_expires_at: new Date(NOW + 1800e3).toISOString(),
      external_org_id: 'tenant-new', org_name: 'Club Twelve Ltd',
    });
    expect(f.calls[0].headers.Authorization).toBe(basic('xero-id', 'xero-secret'));
    expect(Object.fromEntries(new URLSearchParams(f.calls[0].body))).toEqual({ grant_type: 'authorization_code', code: 'XCODE', redirect_uri: REDIRECT });
    expect(f.calls[1].headers.Authorization).toBe(`Bearer ${at}`);
  });

  it('refresh rotates the refresh token', async () => {
    const f = fetchDouble([['POST https://identity.xero.com/connect/token', () => ({ json: { access_token: 'XAT-2', refresh_token: 'XRT-2', expires_in: 1800 } })]]);
    const next = await createAccountingProviders({ env, fetchImpl: f, now: () => NOW }).xero.refresh({ refresh_token: 'XRT-1' });
    expect(next.refresh_token).toBe('XRT-2');
    expect(Object.fromEntries(new URLSearchParams(f.calls[0].body))).toEqual({ grant_type: 'refresh_token', refresh_token: 'XRT-1' });
  });

  it('listAccounts sends the tenant header and keeps only active accounts with a code', async () => {
    const f = fetchDouble([['GET https://api.xero.com/api.xro/2.0/Accounts', () => ({ json: { Accounts: [
      { AccountID: 'a2', Code: '4000', Name: 'Sales', Type: 'REVENUE', Status: 'ACTIVE' },
      { AccountID: 'a1', Code: '090', Name: 'Bank', Type: 'BANK', Status: 'ACTIVE' },
      { AccountID: 'a3', Name: 'No Code Bank', Type: 'BANK', Status: 'ACTIVE' },
      { AccountID: 'a4', Code: '999', Name: 'Old', Type: 'EXPENSE', Status: 'ARCHIVED' },
    ] } })]]);
    const list = await createAccountingProviders({ env, fetchImpl: f }).xero.listAccounts({ access_token: 'XAT', external_org_id: 'tenant-new' });
    expect(list.map((a) => a.code)).toEqual(['090', '4000']);
    expect(f.calls[0].headers['xero-tenant-id']).toBe('tenant-new');
  });

  it('postJournal sends a POSTED ManualJournal with signed LineAmount and AccountCode', async () => {
    const f = fetchDouble([['POST https://api.xero.com/api.xro/2.0/ManualJournals', () => ({ json: { ManualJournals: [{ ManualJournalID: 'mj-1', Status: 'POSTED' }] } })]]);
    const out = await createAccountingProviders({ env, fetchImpl: f }).xero.postJournal({ access_token: 'XAT', external_org_id: 'tenant-new' }, LINES, {
      dateKey: '2026-12-10', venueName: 'Club Twelve', idempotencyKey: 'cc-xero-12-2026-12-10-abc',
    });
    expect(out).toEqual({ provider_ref: 'mj-1' });
    const call = f.calls[0];
    expect(call.headers['Idempotency-Key']).toBe('cc-xero-12-2026-12-10-abc');
    expect(call.headers['xero-tenant-id']).toBe('tenant-new');
    const mj = JSON.parse(call.body).ManualJournals[0];
    expect(mj).toMatchObject({ Date: '2026-12-10', Status: 'POSTED', LineAmountTypes: 'NoTax' });
    expect(mj.Narration).toContain('Club Twelve');
    expect(mj.JournalLines).toEqual([
      { LineAmount: 208, AccountCode: '1000', Description: 'Daily House Revenue Receipts' },
      { LineAmount: -48, AccountCode: '4000', Description: 'Time' },
      { LineAmount: -120, AccountCode: '4010', Description: 'Members' },
      { LineAmount: -40, AccountCode: '4020', Description: 'Fees' },
    ]);
    expect(mj.JournalLines.reduce((s, l) => s + Math.round(l.LineAmount * 100), 0)).toBe(0);
  });

  it('a Xero validation error is reported by its message', async () => {
    const f = fetchDouble([['POST https://api.xero.com', () => ({ status: 400, json: { Elements: [{ ValidationErrors: [{ Message: 'Account code 4020 is not a valid code' }] }] } })]]);
    const err = await createAccountingProviders({ env, fetchImpl: f }).xero.postJournal({ access_token: 'XAT', external_org_id: 't' }, LINES, { dateKey: '2026-12-10' }).catch((e) => e);
    expect(err).toMatchObject({ code: 'PROVIDER_REJECTED', ambiguous: false });
    expect(err.message).toContain('Account code 4020 is not a valid code');
  });

  it('revoke posts the refresh token to the revocation endpoint', async () => {
    const f = fetchDouble([['POST https://identity.xero.com/connect/revocation', () => ({ status: 200 })]]);
    await createAccountingProviders({ env, fetchImpl: f }).xero.revoke({ refresh_token: 'XRT-1' });
    expect(Object.fromEntries(new URLSearchParams(f.calls[0].body))).toEqual({ token: 'XRT-1' });
  });
});

describe('journal checks before anything is sent', () => {
  it('refuses unbalanced, one-sided-twice and empty journals without a network call', async () => {
    expect(() => checkJournalLines([])).toThrow(/No Money Lines/);
    expect(() => checkJournalLines([{ debit: 10, credit: 0 }, { debit: 0, credit: 9.99 }])).toThrow(/Debits Do Not Equal Credits/);
    expect(() => checkJournalLines([{ debit: 10, credit: 10 }, { debit: 0, credit: 0 }])).toThrow(/One Debit Or One Credit/);
    expect(checkJournalLines([{ debit: 0.1, credit: 0 }, { debit: 0.2, credit: 0 }, { debit: 0, credit: 0.3 }])).toEqual({ debitCents: 30, creditCents: 30 });
    const f = fetchDouble([]);
    await expect(createAccountingProviders({ env, fetchImpl: f }).xero.postJournal({ access_token: 'x', external_org_id: 't' }, [LINES[0], LINES[1]], { dateKey: '2026-12-10' })).rejects.toMatchObject({ code: 'UNBALANCED' });
    expect(f.calls).toHaveLength(0);
  });
});
