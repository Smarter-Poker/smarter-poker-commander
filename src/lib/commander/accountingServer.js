/**
 * Server side of posting the day's journal to QuickBooks Online / Xero
 * (2026-12-11, round 3 lane 8). Shared by pages/api/accounting/*.
 *
 * - The day's figures are computed HERE, from the database
 *   (dayMoneySummary.js + the Close Day variance recorded for that date).
 *   Nothing the browser sends is used as a figure.
 * - Tokens are decrypted only inside this module and the provider calls; no
 *   function here returns a token to a route's response.
 */
import crypto from 'node:crypto';
import { createClient } from '../supabaseServerClient';
import { requireServiceRoleKey } from './serviceRoleKey';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { addDaysToKey, businessDateKey, isDateKey } from './businessDate';
import { computeDayMoneySummary } from './dayMoneySummary';
import { summarizeDayCloseAdjustments } from './accountingPeriodLock';
import { roundMoney } from './cageReport';
import { buildAccountingJournalLines, journalSummaryFromDayMoney, journalTotalsCents, DEFAULT_ACCOUNTS } from './accountingExport';
import { decryptToken, encryptToken } from './accountingTokens';
import { createAccountingProviders, PROVIDER_IDS } from './accountingProviders';

export const CONNECTIONS_TABLE = 'commander_accounting_connections';
export const POSTS_TABLE = 'commander_accounting_posts';
/** A pending post older than this was interrupted (the request died). */
export const PENDING_STALE_MS = 5 * 60 * 1000;
/** Refresh a little before the provider's expiry. */
export const TOKEN_SKEW_MS = 60 * 1000;

let _supabase = null;
export function getAccountingSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('accounting'));
  }
  return _supabase;
}

/** The providers, built from the current env. Tests replace global fetch. */
export function accountingProviders() {
  return createAccountingProviders({ env: process.env });
}

export function isProviderId(value) {
  return PROVIDER_IDS.includes(String(value || ''));
}

export function sendError(res, status, code, message, extra = {}) {
  return res.status(status).json({ success: false, error: { code, message, ...extra } });
}

export function venueIdFrom(value, staff) {
  const id = parseInt(value ?? staff?.venue_id, 10);
  return Number.isInteger(id) ? id : null;
}

export async function readConnection(supabase, venueId, provider) {
  const { data, error } = await supabase
    .from(CONNECTIONS_TABLE)
    .select('venue_id, provider, external_org_id, org_name, access_token_enc, refresh_token_enc, token_expires_at, account_map, connected_by, connected_at, disconnected_at')
    .eq('venue_id', venueId)
    .eq('provider', provider)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

export function isConnected(row) {
  return Boolean(row && !row.disconnected_at && row.access_token_enc && row.external_org_id);
}

/** Decrypt a stored connection into the shape the provider calls use. */
export function openConnection(row) {
  const binding = (kind) => ({ venueId: row.venue_id, provider: row.provider, kind });
  return {
    venue_id: row.venue_id,
    provider: row.provider,
    external_org_id: row.external_org_id,
    org_name: row.org_name,
    access_token: decryptToken(row.access_token_enc, binding('access')),
    refresh_token: decryptToken(row.refresh_token_enc, binding('refresh')),
    token_expires_at: row.token_expires_at,
  };
}

export function sealTokens(venueId, provider, { access_token, refresh_token }) {
  return {
    access_token_enc: encryptToken(access_token, { venueId, provider, kind: 'access' }),
    refresh_token_enc: refresh_token ? encryptToken(refresh_token, { venueId, provider, kind: 'refresh' }) : null,
  };
}

/**
 * Refresh the access token when it has expired (or is about to), store the
 * new pair encrypted, and return the usable connection. Both providers rotate
 * the refresh token, so the new one is saved before anything else happens.
 */
export async function freshConnection(supabase, providerImpl, row, now = Date.now()) {
  const conn = openConnection(row);
  const expires = conn.token_expires_at ? new Date(conn.token_expires_at).getTime() : 0;
  if (Number.isFinite(expires) && expires - TOKEN_SKEW_MS > now) return conn;
  const next = await providerImpl.refresh(conn);
  const sealed = sealTokens(row.venue_id, row.provider, next);
  const { error } = await supabase
    .from(CONNECTIONS_TABLE)
    .update({ ...sealed, token_expires_at: next.token_expires_at })
    .eq('venue_id', row.venue_id)
    .eq('provider', row.provider);
  if (error) throw error;
  return { ...conn, access_token: next.access_token, refresh_token: next.refresh_token, token_expires_at: next.token_expires_at };
}

export async function readVenueName(supabase, venueId) {
  const { data, error } = await supabase.from('poker_venues').select('name').eq('id', venueId).maybeSingle();
  if (error) {
    console.warn('[accountingServer] Venue name lookup failed:', error.message || error);
    return 'Poker Room';
  }
  return data?.name ? String(data.name) : 'Poker Room';
}

/** The venue's business-day facts: today's key and whether `dateKey` is over. */
export async function businessDayFacts(supabase, venueId, dateKey) {
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
  const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
  const { data: closes, error } = await supabase
    .from('commander_day_closes')
    .select('close_date, totals')
    .eq('venue_id', venueId)
    .eq('close_date', dateKey)
    .order('close_date', { ascending: false })
    .limit(1);
  if (error) throw error;
  const close = Array.isArray(closes) && closes[0] ? closes[0] : null;
  return { timeZone, rolloverHour, todayKey, close, closed: Boolean(close), over: dateKey < todayKey || Boolean(close) };
}

/** The date the card offers: today once it is closed, else the previous business day. */
export async function suggestedPostDate(supabase, venueId) {
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
  const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
  const { data, error } = await supabase
    .from('commander_day_closes')
    .select('close_date')
    .eq('venue_id', venueId)
    .eq('close_date', todayKey)
    .limit(1);
  if (error) throw error;
  return Array.isArray(data) && data.length > 0 ? todayKey : addDaysToKey(todayKey, -1);
}

/**
 * The balanced journal for one business day, computed from the database.
 * Same figures as Close Day (dayMoneySummary.js) and the same mapping as the
 * CSV downloads (journalSummaryFromDayMoney).
 */
export async function buildDayJournal(
  supabase,
  venueId,
  dateKey,
  { venueName, facts, includePromotions = true } = {}
) {
  const day = facts || await businessDayFacts(supabase, venueId, dateKey);
  const money = await computeDayMoneySummary(supabase, venueId, dateKey, {
    timeZone: day.timeZone,
    rolloverHour: day.rolloverHour,
    includePromotions: Boolean(includePromotions),
  });
  const name = venueName || await readVenueName(supabase, venueId);
  const cashVariance = Number(day.close?.totals?.cash_variance) || 0;
  const managerAdjustments = money.manager_adjustments || summarizeDayCloseAdjustments(day.close ? [day.close] : []);
  const adjustmentsNetDelta = managerAdjustments.adjustments_net_delta || 0;
  const baseSummary = journalSummaryFromDayMoney(money, {
    dateKey,
    venueName: name,
    cashVariance,
    adjustmentsNetDelta,
  });
  const baseRevenue = roundMoney(
    (Number(baseSummary.time_revenue) || 0)
    + (Number(baseSummary.membership_revenue) || 0)
    + (Number(baseSummary.tournament_fees) || 0)
  );
  const summary = {
    ...baseSummary,
    ...(includePromotions && money.promotions ? { promotions: money.promotions } : {}),
    adjustments_net_delta: adjustmentsNetDelta,
    adjusted_total_revenue: roundMoney(baseRevenue + adjustmentsNetDelta),
  };
  const lines = buildAccountingJournalLines(summary, { date: dateKey, venueName: name });
  const { debitCents, creditCents } = journalTotalsCents(lines);
  return {
    lines,
    summary,
    promotions: money.promotions || null,
    adjustments_net_delta: adjustmentsNetDelta,
    manager_adjustments: managerAdjustments,
    debitCents,
    creditCents,
    venueName: name,
    facts: day,
  };
}

/** DEFAULT_ACCOUNTS keys used by these lines that the map does not cover. */
export function unmappedKeys(lines, accountMap, refField) {
  const map = accountMap && typeof accountMap === 'object' ? accountMap : {};
  const needed = [...new Set((lines || []).map((l) => l.account_key).filter(Boolean))];
  return needed.filter((key) => !map[key] || !map[key][refField]);
}

export function commanderAccountList() {
  return Object.entries(DEFAULT_ACCOUNTS).map(([key, def]) => ({ key, code: def.code, name: def.name }));
}

export function newPostId() {
  return crypto.randomUUID();
}

export function newIdempotencyKey(provider, venueId, dateKey) {
  return `cc-${provider}-${venueId}-${dateKey}-${crypto.randomBytes(6).toString('hex')}`;
}

export function validDateKey(value) {
  return typeof value === 'string' && isDateKey(value);
}

export function auditStaffId(staff) {
  return staff?.id || null;
}
