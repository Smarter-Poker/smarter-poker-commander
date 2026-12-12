/**
 * Accounting connections on the Exports page (2026-12-11, round 3 lane 8).
 *
 * One card per provider (QuickBooks Online, Xero):
 *   - Needs App Keys: the server is missing the app keys; the card names the
 *     settings to add and its button is disabled.
 *   - Connect: an owner or manager signs in to the provider.
 *   - Connected To <organisation>: Map Accounts, Post <date>'s Journal, the
 *     last post result and (owner) Disconnect.
 *
 * The journal figures are computed on the server; this card only names the
 * provider and the date. The CSV download tiles above stay as they are.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { Link2, Loader2, Send, Unlink, X, ListTree } from 'lucide-react';
import LoadError from '../shared/LoadError';
import { SatinDialog } from '../shared/Satin';
import { useConfirmAction } from '../shared/ConfirmModal';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';
import { formatDateKey } from '../../../lib/commander/businessDate';
import styles from '../../../../styles/CommanderExports.module.css';

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const PROVIDER_ART = { quickbooks: 'reports-revenue', xero: 'reports-daily-summary' };

const CONNECT_RESULT = {
  'quickbooks-connected': { type: 'success', text: 'QuickBooks Online Connected' },
  'xero-connected': { type: 'success', text: 'Xero Connected' },
  'quickbooks-failed': { type: 'error', text: 'QuickBooks Online Did Not Connect. Try Again.' },
  'xero-failed': { type: 'error', text: 'Xero Did Not Connect. Try Again.' },
  'connect-failed': { type: 'error', text: 'The Sign-In Link Was Not Valid Or Expired. Try Again.' },
};

function shortDate(key) {
  return key ? formatDateKey(key, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
}

function usd(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : '';
}

function errorText(json, res, fallback) {
  const err = json?.error;
  if (err && typeof err === 'object') {
    const missing = Array.isArray(err.missing) && err.missing.length > 0 ? ` (${err.missing.join(', ')})` : '';
    if (typeof err.message === 'string' && err.message) return `${err.message}${missing}`;
  }
  return apiError(res, json, fallback);
}

/** The accessible Map Accounts dialog: focus trap, Escape, focus returns to the trigger. */
function MapAccountsDialog({ provider, label, venueId, onClose, onSaved }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState(null);
  const [choice, setChoice] = useState({});
  const panelRef = useRef(null);
  const titleId = `acct-map-title-${provider}`;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    (async () => {
      try {
        const res = await commanderFetch(`/api/commander/accounting/accounts?provider=${provider}&venue_id=${venueId}`, { signal });
        const json = await readJson(res);
        if (signal.aborted) return;
        if (apiFailed(res, json)) {
          setError(errorText(json, res, `${label} Accounts`));
          return;
        }
        const d = apiData(json);
        setData(d);
        const map = asObject(d.account_map);
        const next = {};
        for (const a of asArray(d.commander_accounts)) next[a.key] = map[a.key]?.id || '';
        setChoice(next);
      } catch (err) {
        if (err?.name === 'AbortError' || signal.aborted) return;
        setError(`Could Not Load ${label} Accounts`);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    })();
    return () => { controller.abort(); };
  }, [provider, venueId, label]);

  useEffect(() => {
    const panel = panelRef.current;
    const focusables = () => Array.from(panel?.querySelectorAll('button:not([disabled]), select:not([disabled])') || []);
    const first = focusables()[0];
    if (first) first.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key !== 'Tab') return;
      const list = focusables();
      if (list.length === 0) return;
      const head = list[0];
      const tail = list[list.length - 1];
      if (e.shiftKey && document.activeElement === head) { e.preventDefault(); tail.focus(); }
      else if (!e.shiftKey && document.activeElement === tail) { e.preventDefault(); head.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, loading]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/accounting/accounts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, venue_id: venueId, account_map: choice }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setError(errorText(json, res, 'Account Map'));
        return;
      }
      onSaved();
    } catch {
      setError('Network Error Saving The Account Map');
    } finally {
      setSaving(false);
    }
  };

  const needed = new Set(asArray(data?.needed_keys));
  const providerAccounts = asArray(data?.provider_accounts);

  return (
    <SatinDialog
      id="accounting-account-map"
      open
      onDismiss={() => { if (!saving) onClose(); }}
      labelledBy={titleId}
      sheetClassName="w-full max-w-2xl max-h-[90vh] overflow-y-auto"
    >
      <div ref={panelRef} data-accounting-map={provider}>
        <div className={styles.sheetHead}>
          <h2 className={styles.sheetTitle} id={titleId}>Map {label} Accounts</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="w-11 h-11 rounded-lg bg-[#132A42] border border-[#445E77] flex items-center justify-center disabled:opacity-50"
            aria-label="Close Map Accounts"
          >
            <X className="w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
          </button>
        </div>
        <div className="p-4 space-y-3">
          {loading ? (
            <p className={styles.summary}>Loading {label} Accounts...</p>
          ) : !data ? null : (
            <>
              <p className={styles.summary}>
                Choose The {label} Account Each Commander Account Posts To.
                {data.post_date ? ` Accounts Marked Needed Are Used By The ${shortDate(data.post_date)} Journal.` : ''}
              </p>
              <div className={styles.rows}>
                {asArray(data.commander_accounts).map((a) => {
                  const selectId = `acct-map-${provider}-${a.key}`;
                  return (
                    <div key={a.key} className={styles.row} style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.2fr)' }}>
                      <label htmlFor={selectId} className="min-w-0">
                        <span className={styles.rowName}>{a.name}</span>
                        <span className={styles.rowMeta} style={{ display: 'block' }}>
                          Commander {a.code}{needed.has(a.key) ? ' • Needed' : ''}
                        </span>
                      </label>
                      <select
                        id={selectId}
                        value={choice[a.key] || ''}
                        onChange={(e) => setChoice((prev) => ({ ...prev, [a.key]: e.target.value }))}
                        className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm focus:border-[#1054AE] focus:outline-none"
                      >
                        <option value="">Not Mapped</option>
                        {providerAccounts.map((p) => (
                          <option key={p.id} value={p.id}>{p.code ? `${p.code} - ${p.name}` : p.name}</option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
            </>
          )}
          {error && <p className="text-sm font-semibold text-[#FCA5A5]" role="alert">{error}</p>}
          <button
            type="button"
            onClick={save}
            disabled={saving || loading || !data}
            className="w-full min-h-[52px] py-3 rounded-xl bg-[#0C55C0] text-white font-bold text-base flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {saving ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : null}
            {saving ? 'Saving...' : 'Save Account Map'}
          </button>
        </div>
      </div>
    </SatinDialog>
  );
}

export default function AccountingConnections({ venueId, onMessage }) {
  const router = useRouter();
  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(null);
  const [mapping, setMapping] = useState(null);
  const mapTrigger = useRef(null);
  const loadSeqRef = useRef(0);
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  const load = useCallback(async (signal = undefined) => {
    if (!venueId) return;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    const seq = ++loadSeqRef.current;
    const isCurrent = () => !validSignal?.aborted && seq === loadSeqRef.current;
    try {
      const res = await commanderFetch(
        `/api/commander/accounting/status?venue_id=${venueId}`,
        validSignal ? { signal: validSignal } : {}
      );
      const json = await readJson(res);
      if (!isCurrent()) return;
      if (apiFailed(res, json)) {
        setLoadError(apiError(res, json, 'Accounting Connections'));
        return;
      }
      setLoadError('');
      setStatus(apiData(json));
    } catch (err) {
      if (err?.name === 'AbortError' || !isCurrent()) return;
      setLoadError('Could Not Load Accounting Connections');
    }
  }, [venueId]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // Back from the provider's sign-in: say how it went, then drop the query.
  const outcome = typeof router?.query?.accounting === 'string' ? router.query.accounting : '';
  useEffect(() => {
    if (!outcome) return;
    const result = CONNECT_RESULT[outcome];
    if (result && onMessage) onMessage(result);
    router.replace('/commander/exports', undefined, { shallow: true }).catch(() => {});
  }, [outcome, onMessage, router]);

  const connect = async (p) => {
    if (busy) return;
    setBusy(`connect:${p.provider}`);
    try {
      const res = await commanderFetch(`/api/commander/accounting/connect?provider=${p.provider}&venue_id=${venueId}`);
      const json = await readJson(res);
      const url = apiData(json).authorize_url;
      if (apiFailed(res, json) || typeof url !== 'string' || !/^https:\/\//.test(url)) {
        onMessage?.({ type: 'error', text: errorText(json, res, `Connect ${p.label}`) });
        return;
      }
      window.location.assign(url);
    } catch {
      onMessage?.({ type: 'error', text: `Network Error Connecting ${p.label}` });
    } finally {
      setBusy(null);
    }
  };

  const post = async (p) => {
    if (busy || !status?.post_date) return;
    const words = shortDate(status.post_date);
    const ok = await requestConfirm({
      title: `Post ${words} To ${p.label}?`,
      message: `The ${words} Journal Is Posted To ${p.org_name || p.label}. A Day Can Be Posted Once.`,
      confirmLabel: 'Post Journal',
      cancelLabel: 'Cancel',
      variant: 'info',
    });
    if (!ok) return;
    setBusy(`post:${p.provider}`);
    try {
      const res = await commanderFetch('/api/commander/accounting/post', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: p.provider, venue_id: venueId, date: status.post_date }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onMessage?.({ type: 'error', text: errorText(json, res, `Post To ${p.label}`) });
      } else {
        const d = apiData(json);
        onMessage?.({ type: 'success', text: `${words} Journal Posted To ${p.label} (Ref ${d.provider_ref})` });
      }
    } catch {
      onMessage?.({ type: 'error', text: `Network Error Posting To ${p.label}` });
    } finally {
      setBusy(null);
      load();
    }
  };

  const disconnect = async (p) => {
    if (busy) return;
    const ok = await requestConfirm({
      title: `Disconnect ${p.label}?`,
      message: `Commander Stops Posting To ${p.org_name || p.label}. Posting History Is Kept.`,
      confirmLabel: 'Disconnect',
      cancelLabel: 'Cancel',
      variant: 'danger',
    });
    if (!ok) return;
    setBusy(`disconnect:${p.provider}`);
    try {
      const res = await commanderFetch('/api/commander/accounting/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: p.provider, venue_id: venueId }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) onMessage?.({ type: 'error', text: errorText(json, res, `Disconnect ${p.label}`) });
      else onMessage?.({ type: 'success', text: `${p.label} Disconnected` });
    } catch {
      onMessage?.({ type: 'error', text: `Network Error Disconnecting ${p.label}` });
    } finally {
      setBusy(null);
      load();
    }
  };

  const openMap = (p, trigger) => {
    mapTrigger.current = trigger || null;
    setMapping(p);
  };
  const closeMap = useCallback(() => {
    setMapping(null);
    const t = mapTrigger.current;
    mapTrigger.current = null;
    if (t && typeof t.focus === 'function') t.focus();
  }, []);

  if (loadError) return <LoadError message={loadError} onRetry={load} />;
  if (!status) {
    return <p className={styles.empty} data-accounting-loading="">Loading Accounting Connections...</p>;
  }

  const providers = asArray(status.providers);
  const dateWords = status.post_date ? formatDateKey(status.post_date, { month: 'short', day: 'numeric' }) : '';
  const btn = 'min-h-[44px] px-4 py-2 rounded-lg text-sm font-semibold flex items-center gap-1.5 disabled:opacity-50';
  const primary = `${btn} bg-[#0C55C0] text-white`;
  const quiet = `${btn} bg-[#132A42] border border-[#5A7590] text-[#F2F7FF]`;

  return (
    <div className={styles.rows} data-accounting-connections="">
      {providers.map((p) => {
        const last = p.last_post;
        const state = !p.configured ? 'needs-keys' : p.connected ? 'connected' : 'not-connected';
        const pill = !p.configured
          ? { color: '#BDD0E2', text: 'Needs App Keys' }
          : p.connected ? { color: '#F2F7FF', text: 'Connected' } : { color: '#F2F7FF', text: 'Not Connected' };
        const posting = busy === `post:${p.provider}`;
        return (
          <div key={p.provider} className={styles.row} data-accounting-card={p.provider} data-accounting-state={state}>
            <span className={`${styles.artWell} ${styles.artSmall}`} aria-hidden="true">
              <img src={`${ASSET_PREFIX}/images/commander/poker-tools/${PROVIDER_ART[p.provider] || 'exports'}.webp`} width={160} height={160} alt="" draggable={false} loading="lazy" />
            </span>
            <div className="min-w-0">
              <p className={styles.rowName}>{p.connected ? `Connected To ${p.org_name || p.label}` : `Post To ${p.label}`}</p>
              <p className={styles.rowMeta}>
                {!p.configured
                  ? `Add ${asArray(p.missing_env).join(', ')} To The Commander Server Settings To Turn This On.`
                  : p.connected
                    ? `${p.label} • ${asArray(p.mapped_keys).length} Accounts Mapped`
                    : `Sign In To ${p.label} To Post Each Day's Balanced Journal Instead Of Downloading A CSV.`}
              </p>
              {last && (
                <p
                  className={`${styles.rowNote} ${last.status === 'failed' ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}`}
                  data-accounting-last={last.status}
                >
                  {last.status === 'posted'
                    ? `Last Post: ${shortDate(last.business_date)} Posted${last.provider_ref ? ` (Ref ${last.provider_ref})` : ''}${last.total_debits != null ? ` • ${usd(last.total_debits)}` : ''}`
                    : last.status === 'failed'
                      ? `Last Post: ${shortDate(last.business_date)} Failed${last.error ? ` - ${last.error}` : ''}. Post Again To Retry.`
                      : `Last Post: ${shortDate(last.business_date)} In Progress`}
                </p>
              )}
            </div>
            <div className={styles.rowActions}>
              <span className={styles.pill} style={{ color: pill.color }}>{pill.text}</span>
              {!p.configured && (
                <button type="button" disabled className={quiet} aria-label={`Connect ${p.label} (Needs App Keys)`}>
                  <Link2 className="w-4 h-4" aria-hidden="true" /> Connect
                </button>
              )}
              {p.configured && !p.connected && status.can_manage && (
                <button type="button" onClick={() => connect(p)} disabled={Boolean(busy)} className={primary} aria-label={`Connect ${p.label}`}>
                  {busy === `connect:${p.provider}` ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Link2 className="w-4 h-4" aria-hidden="true" />}
                  Connect
                </button>
              )}
              {p.connected && status.can_manage && (
                <>
                  <button type="button" onClick={(e) => openMap(p, e.currentTarget)} disabled={Boolean(busy)} className={quiet} aria-label={`Map ${p.label} Accounts`}>
                    <ListTree className="w-4 h-4" aria-hidden="true" /> Map Accounts
                  </button>
                  <button
                    type="button"
                    onClick={() => post(p)}
                    disabled={Boolean(busy) || p.post_date_posted || !status.post_date}
                    className={primary}
                    aria-label={p.post_date_posted ? `${dateWords} Already Posted To ${p.label}` : `Post ${dateWords} Journal To ${p.label}`}
                  >
                    {posting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Send className="w-4 h-4" aria-hidden="true" />}
                    {p.post_date_posted ? `${dateWords} Posted` : `Post ${dateWords}'s Journal`}
                  </button>
                </>
              )}
              {p.connected && status.can_disconnect && (
                <button type="button" onClick={() => disconnect(p)} disabled={Boolean(busy)} className={quiet} aria-label={`Disconnect ${p.label}`}>
                  {busy === `disconnect:${p.provider}` ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Unlink className="w-4 h-4" aria-hidden="true" />}
                  Disconnect
                </button>
              )}
            </div>
          </div>
        );
      })}
      {mapping && (
        <MapAccountsDialog
          provider={mapping.provider}
          label={mapping.label}
          venueId={venueId}
          onClose={closeMap}
          onSaved={() => {
            onMessage?.({ type: 'success', text: `${mapping.label} Account Map Saved` });
            closeMap();
            load();
          }}
        />
      )}
      <ConfirmDialog />
    </div>
  );
}
