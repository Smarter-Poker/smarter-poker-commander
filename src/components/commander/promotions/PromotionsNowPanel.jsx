/**
 * Promotions Now (2026-12-11, lane 3). Tablet first.
 *
 * Top of the Promotions page: what is running right now (promotions whose
 * hours are open, the high hand leader and its period countdown, live
 * jackpot amounts) and what needs a person, each with one tap. Every money
 * action asks first (the same confirm wording the High Hands and awards
 * screens use), locks while its request runs, and the routes refuse a second
 * payout (compare-and-set), so a double tap pays once. A button is enabled
 * only for a role the route accepts (promotionRoles.js, sent back by the
 * route as `permissions`).
 */
import { useCallback, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { Zap, Trophy, Flame, AlertCircle, Loader2, CheckCircle, Tv, Clock } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { useConfirmAction } from '../shared/ConfirmModal';
import useClientNow from '../../../hooks/useClientNow';
import { reasonFor } from '../../../lib/commander/promotionRoles';
import {
  extractDualCustodyThreshold,
  isDualCustodyRequired,
  makeIdempotencyKey,
} from '../../../lib/commander/promoPayoutSlip';
import {
  isConcurrentModificationResponse,
  concurrentModificationMessage,
} from '../../../lib/commander/optimisticConcurrencyClient';
import usePromoIdExpiredStop, { idOverridePayload } from './usePromoIdExpiredStop';
import { isIdExpiredStop } from '../cashier/expiredIdStopClient';
import usePromoW9TinGate, { isW9TinRequiredStop, w9GatePayload } from '../../../lib/commander/usePromoW9TinGate';

const PromoDualCustodyModal = dynamic(
  () => import('./PromoDualCustodyModal'),
  { ssr: false }
);

const POLL_MS = 20000;

function money(n) {
  const v = Number(n) || 0;
  return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

function errText(json, fallback) {
  const e = json?.error;
  if (typeof e === 'string' && e.trim()) return e;
  return e?.message || json?.message || fallback;
}

function clock(iso, timeZone) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: timeZone || undefined });
  } catch {
    return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
}

export function countdownText(endsAt, nowMs) {
  if (!endsAt || !Number.isFinite(nowMs)) return '';
  const left = Math.max(0, Math.round((new Date(endsAt).getTime() - nowMs) / 1000));
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const panelStyle = {
  background: 'var(--sd-navy)',
  boxShadow: 'var(--sd-panel-depth)',
  border: '1px solid var(--sd-line)',
  borderRadius: 12,
  padding: 14,
  marginBottom: 18,
  color: 'var(--sd-text)',
  minWidth: 0,
};

const rowStyle = {
  boxShadow: 'var(--sd-row-depth)',
  background: '#0A182999',
  borderRadius: 10,
  padding: '10px 12px',
};

export default function PromotionsNowPanel({ venueId, promotions = [], onOpenTab, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [message, setMessage] = useState(null);
  const [dualCustodyChallenge, setDualCustodyChallenge] = useState(null);
  const idStop = usePromoIdExpiredStop();
  const w9Gate = usePromoW9TinGate();
  const [dualCustodyError, setDualCustodyError] = useState('');
  const [now] = useClientNow({ asNumber: true, intervalMs: 1000 });
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  const load = useCallback(async () => {
    if (!venueId) return;
    try {
      const res = await commanderFetch(`/api/commander/promotions/now?venue_id=${encodeURIComponent(venueId)}`);
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setError(errText(json, `Could Not Load Promotions Now (${res.status})`));
        return;
      }
      setData(json?.data || null);
      setError(null);
    } catch (err) {
      setError(err?.message || 'Could Not Load Promotions Now');
    }
  }, [venueId]);

  useEffect(() => {
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (!message) return undefined;
    const t = setTimeout(() => setMessage(null), 5000);
    return () => clearTimeout(t);
  }, [message]);

  const perms = data?.permissions || {};
  const tz = data?.time_zone;

  const promoById = (id) => promotions.find((p) => p.id === id) || null;

  async function send(url, method, body, { idempotencyKey } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const res = await commanderFetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await readJson(res);
    if (isIdExpiredStop(json)) {
      const err = new Error(errText(json, 'ID Expired'));
      err.idExpired = json;
      throw err;
    }
    if (isW9TinRequiredStop(json)) {
      const err = new Error(errText(json, 'W-9 Taxpayer ID Required'));
      err.w9Required = json;
      throw err;
    }
    if (isDualCustodyRequired(res, json)) {
      const err = new Error(errText(json, 'Second Staff Approval Required'));
      err.dualCustody = true;
      err.threshold = extractDualCustodyThreshold(json);
      throw err;
    }
    if (isConcurrentModificationResponse(res, json)) {
      const err = new Error(concurrentModificationMessage('Promotion'));
      err.concurrentModification = true;
      throw err;
    }
    if (!res.ok || json?.success === false) throw new Error(errText(json, `Request Failed (${res.status})`));
    return json;
  }

  async function closePeriod(item, extra = {}) {
    const promo = promoById(item.promotion_id);
    const settings = promo?.settings && typeof promo.settings === 'object' ? promo.settings : {};
    // The next period starts at the boundary that ended this one, so a hand
    // recorded after the boundary stays in the new period.
    const startedAt = item.ended_at || new Date().toISOString();
    await send(`/api/commander/promotions/${item.promotion_id}`, 'PATCH', {
      ...(promo?.updated_at ? { expected_updated_at: promo.updated_at } : {}),
      settings: { ...settings, current_rollover: 0, last_period_closed_at: startedAt, period_started_at: startedAt, ...extra },
    });
  }

  async function executeItem(item, { idempotencyKey, approverPin, idOverride, w9Resolution } = {}) {
    const key = idempotencyKey || makeIdempotencyKey();
    const withPin = (body) => ({
      ...(approverPin ? { ...body, approver_pin: approverPin } : body),
      ...idOverridePayload(idOverride),
      ...w9GatePayload(w9Resolution),
    });
    setBusyId(item.id);
    setDualCustodyError('');
    try {
      if (item.kind === 'verify_hand') {
        await send(`/api/commander/high-hands/${item.hand_id}`, 'PUT', { action: 'verify' }, { idempotencyKey: key });
        setMessage({ ok: true, text: 'High Hand Verified' });
      } else if (item.kind === 'pay_hand') {
        await send(`/api/commander/high-hands/${item.hand_id}`, 'PUT', withPin({ action: 'pay' }), { idempotencyKey: key });
        setMessage({ ok: true, text: 'High Hand Marked Paid' });
      } else if (item.kind === 'approve_award' || item.kind === 'pay_award') {
        const action = item.kind === 'approve_award' ? 'approve' : 'pay';
        const json = await send(
          `/api/commander/promotions/${item.promotion_id}/awards/${item.award_id}`,
          'PUT',
          withPin({ action }),
          { idempotencyKey: key }
        );
        setMessage({ ok: true, text: json?.message || 'Award Updated' });
      } else if (item.kind === 'ready_to_award') {
        await send(`/api/commander/high-hands/${item.hand_id}`, 'PUT', withPin({
          action: 'pay',
          prize_amount: item.amount > 0 ? item.amount : undefined,
          promotion_id: item.promotion_id,
          close_period: true,
        }), { idempotencyKey: key });
        try {
          await closePeriod(item);
          setMessage({ ok: true, text: `Period Closed. Awarded ${money(item.amount)}.` });
        } catch (err) {
          setMessage({ ok: false, text: `Winner Paid, But The Period Did Not Reset: ${err.message}` });
        }
      } else if (item.kind === 'ready_to_close') {
        await closePeriod(item);
        setMessage({ ok: true, text: 'Period Closed. No Second Payout Was Made.' });
      } else if (item.kind === 'ended_no_hand') {
        const promo = promoById(item.promotion_id);
        const settings = promo?.settings || {};
        const step = Number(settings.rollover_amount || promo?.prize_value || 100);
        await closePeriod(item, { current_rollover: Number(settings.current_rollover || 0) + step, last_rollover_at: new Date().toISOString() });
        setMessage({ ok: true, text: `Prize Rolled Over By ${money(step)}` });
      }
      setDualCustodyChallenge(null);
      setDualCustodyError('');
      idStop.close();
      w9Gate.close();
      broadcastChange('settings');
      onChanged?.();
      await load();
    } catch (err) {
      if (err?.idExpired) {
        idStop.ask(err.idExpired, {
          detail: item.detail || item.title || '',
          retry: (ov) => executeItem(item, { idempotencyKey: key, approverPin, idOverride: ov, w9Resolution }),
        });
      } else if (err?.w9Required) {
        w9Gate.ask(err.w9Required, {
          detail: item.detail || item.title || '',
          recipientName: item.player_name || '',
          retry: (w9) => executeItem(item, { idempotencyKey: key, approverPin, idOverride, w9Resolution: w9 }),
        });
      } else if (err?.dualCustody) {
        idStop.close();
        setDualCustodyChallenge({
          item,
          idempotencyKey: key,
          idOverride,
          w9Resolution,
          threshold: err.threshold || 600,
        });
      } else if (err?.concurrentModification) {
        setMessage({ ok: false, text: err.message });
        onChanged?.();
        await load();
      } else if (approverPin) {
        setDualCustodyError(err?.message || 'Second Staff PIN Or Badge QR Rejected');
      } else if (w9Gate.active && w9Resolution) {
        w9Gate.fail(err?.message || 'W-9 Submission Failed');
      } else if (idOverride) {
        idStop.fail(err?.message || 'Override Failed');
      } else {
        setMessage({ ok: false, text: err?.message || 'Action Failed' });
        await load();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function run(item) {
    if (busyId) return;
    let confirmOpts = null;
    if (item.kind === 'ready_to_award') {
      confirmOpts = { title: 'Close Period And Award Winner', message: `Award ${money(item.amount)} To ${item.player_name || 'The Leader'} And Start The Next Period? This Records A Cage Payout.`, confirmLabel: 'Award Winner' };
    } else if (item.kind === 'ready_to_close') {
      confirmOpts = { title: 'Close Period', message: 'The Winner Was Already Paid For This Period. Close It And Start The Next Interval?', confirmLabel: 'Close Period' };
    } else if (item.kind === 'ended_no_hand') {
      const promo = promoById(item.promotion_id);
      const step = Number(promo?.settings?.rollover_amount || promo?.prize_value || 100);
      confirmOpts = { title: 'Rollover High Hand Prize', message: `No Qualifying Hand This Interval? Add ${money(step)} To Next Period.`, confirmLabel: 'Rollover Prize' };
    } else if (item.kind === 'pay_hand') {
      confirmOpts = { title: 'Mark High Hand Paid', message: `Pay ${money(item.amount)} For ${item.player_name || 'The Player'}? This Records A Cage Payout.`, confirmLabel: 'Mark Paid' };
    } else if (item.kind === 'pay_award') {
      confirmOpts = { title: 'Mark Award Paid', message: `Pay ${money(item.amount)} To ${item.player_name || 'The Player'}? This Records A Cage Payout.`, confirmLabel: 'Mark Paid' };
    } else if (item.kind === 'drawing_due') {
      onOpenTab?.('drawings');
      return;
    } else if (item.kind === 'period_ending') {
      onOpenTab?.('high-hands');
      return;
    }
    if (confirmOpts) {
      const ok = await requestConfirm(confirmOpts);
      if (!ok) return;
    }
    await executeItem(item, { idempotencyKey: makeIdempotencyKey() });
  }

  async function toggleBigWins() {
    if (busyId) return;
    const next = !data?.tv_big_wins;
    setBusyId('tv-big-wins');
    try {
      const json = await send('/api/commander/promotions', 'POST', { resource: 'settings', venue_id: venueId, tv_big_wins: next });
      setMessage({ ok: true, text: json?.message || 'Saved' });
      await load();
    } catch (err) {
      setMessage({ ok: false, text: err?.message || 'Could Not Save' });
    } finally {
      setBusyId(null);
    }
  }

  const hh = data?.high_hand;
  const attention = data?.attention || [];

  return (
    <section aria-label="Promotions Now" data-testid="promotions-now" style={panelStyle}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
        <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Zap size={18} color="#F2F7FF" aria-hidden="true" /> Promotions Now
        </h2>
        {data && (
          <button
            type="button"
            onClick={toggleBigWins}
            disabled={!perms['promotion.settings'] || busyId === 'tv-big-wins'}
            title={perms['promotion.settings'] ? undefined : reasonFor('promotion.settings')}
            aria-pressed={Boolean(data.tv_big_wins)}
            className="cmd-btn cmd-btn-secondary"
            style={{ minHeight: 44, padding: '6px 12px', fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6, opacity: perms['promotion.settings'] ? 1 : 0.6 }}
          >
            <Tv size={15} aria-hidden="true" />
            {data.tv_big_wins ? 'Big Wins On TVs: On' : 'Big Wins On TVs: Off'}
          </button>
        )}
      </div>

      {message && (
        <p role={message.ok ? 'status' : 'alert'} style={{ margin: '0 0 10px', fontSize: 13, fontWeight: 600, color: message.ok ? '#F2F7FF' : '#FCA5A5' }}>{message.text}</p>
      )}
      {error && !data && (
        <p role="alert" style={{ margin: 0, fontSize: 13, color: '#FCA5A5', display: 'flex', alignItems: 'center', gap: 8 }}>
          <AlertCircle size={15} aria-hidden="true" /> {error}
          <button type="button" onClick={load} className="cmd-btn" style={{ minHeight: 44, padding: '4px 12px', fontSize: 13 }}>Try Again</button>
        </p>
      )}
      {!data && !error && (
        <p style={{ margin: 0, fontSize: 13, color: 'var(--sd-silver)', display: 'flex', alignItems: 'center', gap: 8 }}>
          <Loader2 size={15} className="animate-spin" aria-hidden="true" /> Loading
        </p>
      )}

      {data && (
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(min(280px, 100%), 1fr))' }}>
          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: 13, letterSpacing: '.04em', color: 'var(--sd-silver)' }}>Running Now</h3>
            <div style={{ display: 'grid', gap: 8 }}>
              {hh && (
                <div style={rowStyle} data-testid="now-high-hand">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                    <Trophy size={16} color="#F2F7FF" aria-hidden="true" /> High Hand {hh.prize_pool > 0 ? money(hh.prize_pool) : ''}
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--sd-silver)', marginTop: 4 }}>
                    {hh.leader ? `${hh.state === 'running' ? 'Leader: ' : 'Winner: '}${hh.leader.player_name}${hh.leader.hand ? ` - ${hh.leader.hand}` : ''}` : 'No Verified Hand Yet'}
                  </div>
                  {hh.state === 'running' && hh.ends_at && (
                    <div style={{ fontSize: 13, marginTop: 4, display: 'flex', alignItems: 'center', gap: 6, color: hh.minutes_left <= 10 ? '#FCA5A5' : '#F2F7FF' }}>
                      <Clock size={14} aria-hidden="true" />
                      <span className="tabular-nums">{`Period Ends In ${countdownText(hh.ends_at, now)} (${clock(hh.ends_at, tz)})`}</span>
                    </div>
                  )}
                  {hh.state !== 'running' && <div style={{ fontSize: 13, marginTop: 4, color: '#FCA5A5' }}>Period Ended</div>}
                </div>
              )}
              {(data.jackpots || []).map((j) => (
                <div key={j.id} style={{ ...rowStyle, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}><Flame size={16} color="#EF4444" aria-hidden="true" /> {j.name}</span>
                  <span className="tabular-nums" style={{ fontWeight: 700, fontSize: 16 }}>{money(j.current_amount)}</span>
                </div>
              ))}
              {(data.running || []).filter((p) => p.promotion_type !== 'high_hand' && p.promotion_type !== 'bad_beat').map((p) => (
                <div key={p.id} style={{ ...rowStyle, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 600 }}>{p.name}</span>
                  <span style={{ fontSize: 13, color: 'var(--sd-silver)', whiteSpace: 'nowrap' }}>{p.ends_at ? `Until ${clock(p.ends_at, tz)}` : 'All Day'}</span>
                </div>
              ))}
              {(data.later_today || []).map((p) => (
                <div key={p.id} style={{ ...rowStyle, display: 'flex', justifyContent: 'space-between', gap: 8, opacity: 0.8 }}>
                  <span>{p.name}</span>
                  <span style={{ fontSize: 13, color: 'var(--sd-silver)', whiteSpace: 'nowrap' }}>{`Starts ${clock(p.starts_at, tz)}`}</span>
                </div>
              ))}
              {!hh && (data.jackpots || []).length === 0 && (data.running || []).length === 0 && (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--sd-silver)' }}>No Promotion Is Running Right Now</p>
              )}
            </div>
          </div>

          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: 13, letterSpacing: '.04em', color: 'var(--sd-silver)' }}>Needs Attention</h3>
            {attention.length === 0 ? (
              <p data-testid="now-empty" style={{ ...rowStyle, margin: 0, fontSize: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
                <CheckCircle size={16} color="#F2F7FF" aria-hidden="true" /> Nothing Needs Attention
              </p>
            ) : (
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
                {attention.map((item) => {
                  const allowed = Boolean(perms[item.action]);
                  const navOnly = item.kind === 'drawing_due' || item.kind === 'period_ending';
                  const busy = busyId === item.id;
                  return (
                    <li key={item.id} data-kind={item.kind} style={{ ...rowStyle, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, borderLeft: item.kind.startsWith('ready') || item.kind === 'period_ending' ? '3px solid #EF4444' : '3px solid #1054AE' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 14 }}>{item.title}</div>
                        {item.detail && <div style={{ fontSize: 12, color: 'var(--sd-silver)', marginTop: 2 }}>{item.detail}</div>}
                        {!allowed && !navOnly && <div style={{ fontSize: 12, color: 'var(--sd-silver)', marginTop: 2 }}>{reasonFor(item.action)}</div>}
                      </div>
                      <button
                        type="button"
                        onClick={() => run(item)}
                        disabled={Boolean(busyId) || (!navOnly && !allowed)}
                        title={!navOnly && !allowed ? reasonFor(item.action) : undefined}
                        className="cmd-btn cmd-btn-primary"
                        style={{ minHeight: 44, minWidth: 96, padding: '6px 14px', fontSize: 13, fontWeight: 700, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, opacity: (!navOnly && !allowed) ? 0.5 : 1 }}
                      >
                        {busy ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : null}
                        {item.button}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
      {idStop.modal}
      {w9Gate.modal}
      {dualCustodyChallenge && (
        <PromoDualCustodyModal
          open={Boolean(dualCustodyChallenge)}
          title={dualCustodyChallenge.item?.title || 'Approve Promotion Payout'}
          detail={dualCustodyChallenge.item?.detail || ''}
          amount={dualCustodyChallenge.item?.amount || 0}
          threshold={dualCustodyChallenge.threshold}
          busy={Boolean(busyId)}
          error={dualCustodyError}
          onSubmitPin={(pin) => executeItem(dualCustodyChallenge.item, {
            idempotencyKey: dualCustodyChallenge.idempotencyKey,
            approverPin: pin,
            idOverride: dualCustodyChallenge.idOverride,
            w9Resolution: dualCustodyChallenge.w9Resolution,
          })}
          onCancel={() => { setDualCustodyChallenge(null); setDualCustodyError(''); }}
        />
      )}
      <ConfirmDialog />
    </section>
  );
}
