/**
 * Cashier Drawers (2026-12-18): open your own drawer, take cash from the bank
 * or drop it, and close with a blind count. The PIN says whose drawer it is.
 * The server owns every figure; this window never computes money.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Calculator, ChevronDown, Loader2, RefreshCw, Vault, X } from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import StaffPinModal from '../shared/StaffPinModal';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { apiData, apiFailed, asArray, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { createMoneyAttempts, ATTEMPT_UNKNOWN_TEXT } from '../../../lib/commander/moneyAttempt';
import { CASHIER_ROLES } from '../../../lib/commander/roleGuard';
import dlg from './CashierDialogs.module.css';

const DENOM_BILLS = [
  { key: 'b100', label: '$100 Bills', face: 100 },
  { key: 'b50', label: '$50 Bills', face: 50 },
  { key: 'b20', label: '$20 Bills', face: 20 },
  { key: 'b10', label: '$10 Bills', face: 10 },
  { key: 'b5', label: '$5 Bills', face: 5 },
  { key: 'b1', label: '$1 Bills', face: 1 },
];
const EMPTY_DENOMS = {
  b100: '', b50: '', b20: '', b10: '', b5: '', b1: '', coins: '', chips: '',
};
function computeDenomBreakdown(denoms) {
  let cents = 0;
  let hasAny = false;
  const payload = {};
  for (const b of DENOM_BILLS) {
    const raw = String(denoms[b.key] ?? '').trim();
    if (raw !== '') hasAny = true;
    const count = Math.max(0, Math.floor(Number(raw) || 0));
    payload[b.key] = count;
    cents += count * b.face * 100;
  }
  for (const extra of ['coins', 'chips']) {
    const raw = String(denoms[extra] ?? '').trim();
    if (raw !== '') hasAny = true;
    const val = Math.max(0, Math.round((Number(raw) || 0) * 100));
    payload[extra] = val / 100;
    cents += val;
  }
  const computedTotal = Math.round(cents) / 100;
  return { hasAny, computedTotal, payload };
}

const money = (n) => (Number.isFinite(Number(n)) && n !== null ? Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : '-');
const signed = (n) => `${Number(n) > 0 ? '+' : ''}${money(n)}`;
const clock = (iso) => { const at = new Date(iso || ''); return Number.isNaN(at.getTime()) ? '' : at.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
const FORMS = {
  open: { title: 'Open My Drawer', field: 'Opening Cash', submit: 'Open Drawer', pin: 'Enter Your Own PIN. The Drawer Is Opened In Your Name' },
  add: { title: 'Add Cash From The Bank', field: 'Amount', submit: 'Add Cash', pin: 'PIN Of This Cashier Or A Manager', note: true },
  drop: { title: 'Drop Cash To The Bank', field: 'Amount', submit: 'Drop Cash', pin: 'PIN Of This Cashier Or A Manager', note: true },
  close: { title: 'Count And Close', field: 'Cash Counted', submit: 'Close Drawer', pin: 'PIN Of This Cashier Or A Manager', note: true },
};

export default function CashierDrawersModal({ venueId, onClose, onNotify, onChanged }) {
  const [data, setData] = useState(null);
  const [state, setState] = useState('loading');
  const [form, setForm] = useState(null);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [showDenoms, setShowDenoms] = useState(false);
  const [denoms, setDenoms] = useState(EMPTY_DENOMS);
  const [refusal, setRefusal] = useState('');
  const [busy, setBusy] = useState(false);
  const [askPin, setAskPin] = useState(false);
  const busyRef = useRef(false);
  const request = useRef(0);
  const attempts = useRef(null);
  if (!attempts.current) attempts.current = createMoneyAttempts(() => `drawer_${crypto.randomUUID()}`);

  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const res = await commanderFetch(`/api/commander/cashier/drawers?venue_id=${encodeURIComponent(venueId)}`, {});
      const json = await readJson(res);
      if (mine !== request.current) return;
      if (apiFailed(res, json) || !Array.isArray(apiData(json).drawers)) throw new Error('unreadable');
      setData(apiData(json));
      setState('ready');
    } catch {
      if (mine === request.current) setState('error');
    }
  }, [venueId]);
  useEffect(() => { load(); return () => { request.current += 1; }; }, [load]);

  const start = (kind, drawer = null) => {
    setForm({ kind, drawer });
    setAmount('');
    setNote('');
    setShowDenoms(false);
    setDenoms(EMPTY_DENOMS);
    setRefusal('');
  };
  const updateDenom = (key, val) => {
    setDenoms((prev) => {
      const next = { ...prev, [key]: val };
      const { hasAny, computedTotal } = computeDenomBreakdown(next);
      if (hasAny) setAmount(String(computedTotal));
      return next;
    });
  };
  const denomState = computeDenomBreakdown(denoms);
  const value = amount.trim() === '' ? NaN : Number(amount);
  const ready = Number.isFinite(value) && value >= 0 && (form?.kind === 'open' || form?.kind === 'close' || value > 0);

  const send = async (staff) => {
    if (busyRef.current || !form || !ready) return;
    busyRef.current = true; setBusy(true); setRefusal('');
    const { kind, drawer } = form;
    const includeDenoms = (kind === 'open' || kind === 'close') && denomState.hasAny;
    const body = {
      venue_id: venueId,
      action: kind === 'add' || kind === 'drop' ? 'move' : kind,
      ...(drawer ? { drawer_id: drawer.id } : {}),
      ...(includeDenoms ? { denominations: denomState.payload } : {}),
      ...(kind === 'open' ? { opening_cash: value } : kind === 'close' ? { counted_cash: value, note } : { amount: value, direction: kind, note }),
    };
    try {
      const res = await commanderFetch('/api/commander/cashier/drawers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': attempts.current.key([kind, drawer?.id || null, staff?.id, value]), ...(staff?.sig ? { 'x-staff-override': JSON.stringify(staff) } : {}) },
        body: JSON.stringify(body),
      });
      const json = await readJson(res);
      const known = attempts.current.settle(res.status, res.ok && json?.success);
      if (apiFailed(res, json)) { setRefusal(known ? extractErrorMessage(json, 'The Drawer Could Not Be Updated. Try Again') : ATTEMPT_UNKNOWN_TEXT); await load(); return; }
      const answer = apiData(json);
      if (kind === 'close') {
        const off = Number(answer.variance);
        onNotify?.({ type: off === 0 ? 'success' : 'warning', text: off === 0 ? `${answer.staff_name}'s Drawer Closed. ${money(answer.counted_cash)} Counted, Exact` : `${answer.staff_name}'s Drawer Closed. ${money(Math.abs(off))} ${off > 0 ? 'Over' : 'Short'}` });
      } else onNotify?.({ type: 'success', text: kind === 'open' ? `Drawer Open For ${staff?.display_name || 'Cashier'} With ${money(value)}` : kind === 'add' ? `${money(value)} Added To The Drawer` : `${money(value)} Dropped To The Bank` });
      setForm(null);
      broadcastChange('cashier');
      onChanged?.();
      await load();
    } catch {
      setRefusal(ATTEMPT_UNKNOWN_TEXT);
    } finally {
      busyRef.current = false; setBusy(false);
    }
  };
  const reopen = async (drawer) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setRefusal('');
    try {
      const res = await commanderFetch('/api/commander/cashier/drawers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ venue_id: venueId, action: 'reopen', drawer_id: drawer.id }) });
      const json = await readJson(res);
      if (apiFailed(res, json)) setRefusal(extractErrorMessage(json, 'The Drawer Could Not Be Updated. Try Again'));
      else {
        broadcastChange('cashier');
        onChanged?.();
      }
      await load();
    } catch { setRefusal('The Drawer Could Not Be Updated. Try Again'); } finally { busyRef.current = false; setBusy(false); }
  };

  const drawers = asArray(data?.drawers);
  const copy = form ? FORMS[form.kind] : null;
  return (
    <>
      <SatinDialog id="cashier-drawers" open onDismiss={() => { if (!busy) onClose(); }} labelledBy="cashier-drawers-title" className={dlg.scrim} sheetClassName={dlg.sheet} pauseFocusTrap={askPin} disableEscape={askPin}>
        <header className={dlg.head}>
          <div className={dlg.headText}>
            <span className={dlg.headIcon} aria-hidden="true"><Vault size={20} /></span>
            <div><h2 id="cashier-drawers-title" className={dlg.title}>Cashier Drawers</h2><p className={dlg.subtitle}>Every Sale Counts Toward The Drawer Of The PIN That Took It</p></div>
          </div>
          <SatinButton variant="ghost" className={dlg.close} onClick={onClose} disabled={busy} aria-label="Close Cashier Drawers"><X size={20} /></SatinButton>
        </header>
        <div className={dlg.body}>
          {refusal && <p role="alert" className={dlg.alertText}>{refusal}</p>}
          {form ? (
            <form className={dlg.stack} onSubmit={(e) => { e.preventDefault(); if (ready) setAskPin(true); }}>
              <h3 className={dlg.label}>{copy.title}{form.drawer ? `: ${form.drawer.staff_name}` : ''}</h3>
              <label className={dlg.label} htmlFor="cashier-drawer-amount">{copy.field}</label>
              <SatinInput id="cashier-drawer-amount" inputMode="decimal" type="number" min="0" step="0.01" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} className={`${dlg.field} ${dlg.fieldLarge}`} />
              {(form.kind === 'open' || form.kind === 'close') && (
                <div className={dlg.group}>
                  <SatinButton
                    type="button"
                    variant="ghost"
                    onClick={() => setShowDenoms((v) => !v)}
                    data-testid="cashier-drawer-denom-toggle"
                    className={`${dlg.disclosure} ${showDenoms ? dlg.disclosureOpen : ''}`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Calculator size={15} aria-hidden="true" />
                      <span>{denomState.hasAny ? `Count Bills & Chips (${money(denomState.computedTotal)})` : 'Count Bills & Chips'}</span>
                    </span>
                    <ChevronDown size={16} aria-hidden="true" />
                  </SatinButton>
                  {showDenoms && (
                    <SatinPanel depth="inset" className="p-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5" data-testid="cashier-drawer-denom-grid">
                      {DENOM_BILLS.map((b) => (
                        <label key={b.key} className="grid gap-1 text-xs">
                          <span>{b.label}</span>
                          <SatinInput
                            type="number"
                            min="0"
                            step="1"
                            inputMode="numeric"
                            aria-label={b.label}
                            placeholder="0"
                            value={denoms[b.key]}
                            onChange={(e) => updateDenom(b.key, e.target.value)}
                            className={dlg.field}
                          />
                        </label>
                      ))}
                      <label className="grid gap-1 text-xs">
                        <span>Coins ($)</span>
                        <SatinInput
                          type="number"
                          min="0"
                          step="0.01"
                          inputMode="decimal"
                          aria-label="Coins ($)"
                          placeholder="0.00"
                          value={denoms.coins}
                          onChange={(e) => updateDenom('coins', e.target.value)}
                          className={dlg.field}
                        />
                      </label>
                      <label className="grid gap-1 text-xs">
                        <span>Chips ($)</span>
                        <SatinInput
                          type="number"
                          min="0"
                          step="0.01"
                          inputMode="decimal"
                          aria-label="Chips ($)"
                          placeholder="0.00"
                          value={denoms.chips}
                          onChange={(e) => updateDenom('chips', e.target.value)}
                          className={dlg.field}
                        />
                      </label>
                    </SatinPanel>
                  )}
                </div>
              )}
              {copy.note && <>
                <label className={dlg.label} htmlFor="cashier-drawer-note">Note (Optional)</label>
                <SatinInput id="cashier-drawer-note" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} className={dlg.field} />
              </>}
              <div className={dlg.footRow}>
                <SatinButton type="button" className={dlg.touch} disabled={busy} onClick={() => setForm(null)}>Back</SatinButton>
                <SatinButton type="submit" variant="primary" className={dlg.touch} disabled={busy || !ready}>{busy && <Loader2 size={16} className="animate-spin" />}{copy.submit}</SatinButton>
              </div>
            </form>
          ) : <>
            {state === 'loading' && <div className={dlg.status} role="status"><Loader2 size={18} className="animate-spin" /> Loading Drawers...</div>}
            {state === 'error' && <div role="alert" className={`${dlg.notice} ${dlg.noticeDanger} ${dlg.noticeBetween}`}><p className={dlg.alertText}>Could Not Load Cashier Drawers</p><SatinButton className={dlg.touch} onClick={load}><RefreshCw size={16} /> Retry</SatinButton></div>}
            {state === 'ready' && <div className={dlg.panelStack}>
              {drawers.length === 0 && <SatinPanel depth="inset" className={dlg.empty}>No Drawers Are Open. The Whole Room Uses One Drawer Until A Cashier Opens Their Own.</SatinPanel>}
              {drawers.map((drawer) => (
                <SatinPanel key={drawer.id} depth="inset" className="p-3 grid gap-2" data-testid="cashier-drawer" data-status={drawer.status}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <strong>{drawer.staff_name}</strong>
                    <span className="text-xs">{drawer.status === 'open' ? `Open Since ${clock(drawer.opened_at)}` : drawer.status === 'counting' ? 'Being Counted. New Sales Go To The Main Bank' : `Closed ${clock(drawer.closed_at)}`}</span>
                  </div>
                  {drawer.opening_cash !== undefined && <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                    <div><dt className="inline">Opening: </dt><dd className="inline font-semibold">{money(drawer.opening_cash)}</dd></div>
                    {Number(drawer.moves) !== 0 && drawer.moves !== null && <div><dt className="inline">Bank Moves: </dt><dd className="inline font-semibold">{signed(drawer.moves)}</dd></div>}
                    {drawer.expected_cash !== null && <div><dt className="inline">Expected: </dt><dd className="inline font-semibold">{money(drawer.expected_cash)}</dd></div>}
                    {drawer.counted_cash !== null && <div><dt className="inline">Counted: </dt><dd className="inline font-semibold">{money(drawer.counted_cash)}</dd></div>}
                    {drawer.variance !== null && <div><dt className="inline">Difference: </dt><dd className="inline font-semibold">{signed(drawer.variance)}</dd></div>}
                  </dl>}
                  {drawer.variance_note && <p className="text-xs">{drawer.variance_note}</p>}
                  {drawer.status !== 'closed' && <div className="flex flex-wrap gap-2">
                    {drawer.status === 'open' && <>
                      <SatinButton className={dlg.touch} aria-label={`Add Cash For ${drawer.staff_name}`} onClick={() => start('add', drawer)}>Add Cash</SatinButton>
                      <SatinButton className={dlg.touch} aria-label={`Drop Cash For ${drawer.staff_name}`} onClick={() => start('drop', drawer)}>Drop Cash</SatinButton>
                    </>}
                    {drawer.status === 'counting' && <SatinButton className={dlg.touch} disabled={busy} aria-label={`Keep ${drawer.staff_name}'s Drawer Open`} onClick={() => reopen(drawer)}>Keep Open</SatinButton>}
                    <SatinButton variant="primary" className={dlg.touch} aria-label={`Count And Close For ${drawer.staff_name}`} onClick={() => start('close', drawer)}>Count And Close</SatinButton>
                  </div>}
                </SatinPanel>
              ))}
              {data?.room && <SatinPanel depth="inset" className="p-3 text-sm flex flex-wrap gap-x-5 gap-y-1" data-testid="cashier-main-bank">
                <span>Room Expected: <strong>{money(data.room.expected_cash)}</strong></span>
                <span>Main Bank: <strong>{data.room.main_bank === null ? 'Close The Earlier Day\'s Drawer First' : money(data.room.main_bank)}</strong></span>
              </SatinPanel>}
              <SatinButton variant="primary" size="lg" className={dlg.submit} onClick={() => start('open')}>Open My Drawer</SatinButton>
            </div>}
          </>}
        </div>
      </SatinDialog>
      <StaffPinModal open={askPin} onClose={() => setAskPin(false)} venueId={venueId} title={copy?.title || 'Cashier Drawers'} subtitle={copy?.pin || ''}
        requiredRoles={CASHIER_ROLES} purpose="override" onVerified={async (staff) => { setAskPin(false); await send(staff); }} />
    </>
  );
}
