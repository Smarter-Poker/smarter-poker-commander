/**
 * Station Check (2026-12-18): one minute that shows whether the cage works on
 * the device in front of you. The machine tests what it can; where only a
 * person can see the result (paper, a drawer, a second screen) it asks.
 * Rules: lib/commander/stationCheck.js. Nothing here records money.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, MinusCircle, MonitorCheck, X } from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import StaffPinModal from '../shared/StaffPinModal';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { HARDWARE_SCAN_EVENT } from '../../../lib/commander/hardwareWedgeState';
import { PIN_PAD_KEYS, usePinPadKeys } from '../../../lib/commander/usePinPadKeys';
import { classifyNetworkLatency } from '../../../lib/commander/hardwareCheckup';
import { CASHIER_ROLES } from '../../../lib/commander/roleGuard';
import { STATION_STEPS, deviceName } from '../../../lib/commander/stationCheck';
import { openDrawerNoSale } from './cashierChipActions';
import dlg from './CashierDialogs.module.css';

const NAME_KEY = 'commander_station_name';
const readName = () => { try { return localStorage.getItem(NAME_KEY) || ''; } catch { return ''; } };
const when = (iso) => { const at = new Date(iso || ''); return Number.isNaN(at.getTime()) ? '' : at.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
const PIN = '1234';

function PinStep({ onPass, onFail }) {
  const [digits, setDigits] = useState('');
  const [misses, setMisses] = useState(0);
  const check = (typed) => {
    if (typed === PIN) onPass(misses ? `Worked After ${misses} Miss(es)` : 'Every Digit Kept');
    else { setMisses((n) => n + 1); setDigits(''); }
  };
  usePinPadKeys({ active: true, digits, onDigits: setDigits, onSubmit: check, autoSubmit: true });
  const press = (digit) => { const next = `${digits}${digit}`; if (next.length >= PIN.length) check(next); else setDigits(next); };
  return (
    <>
      <p>Type 1 2 3 4 As Fast As You Would On A Busy Night.</p>
      <div className={dlg.pinDots} aria-label={`${digits.length} Of 4 Digits`}>{[0, 1, 2, 3].map((i) => <span key={i} className={`${dlg.pinDot} ${i < digits.length ? dlg.pinDotOn : ''}`} />)}</div>
      {misses > 0 && <p role="status" className={dlg.alertText}>{`That Was Not 1 2 3 4. Try Again (${misses})`}</p>}
      <div className={dlg.pinPad} {...PIN_PAD_KEYS}>
        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((d) => <SatinButton key={d} size="lg" className={`${dlg.pinKey} ${d === 0 ? 'col-start-2' : ''}`} onClick={() => press(String(d))}>{d}</SatinButton>)}
      </div>
      {misses > 1 && <SatinButton variant="danger" className={dlg.touch} onClick={() => onFail(`${misses} Misses`)}>It Keeps Losing Digits</SatinButton>}
    </>
  );
}

function ScanStep({ onPass, onFail }) {
  useEffect(() => {
    // First at the window, so the cashier behind does not open the player.
    const onScan = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      onPass(event.detail?.kind === 'member_card' ? 'Member Card Read' : 'Scanner Works');
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onScan, true);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onScan, true);
  }, [onPass]);
  return (
    <>
      <p>Scan Any Member Card With This Station&apos;s Scanner.</p>
      <div className={dlg.status} role="status"><Loader2 size={18} className="animate-spin" /> Waiting For A Scan...</div>
      <SatinButton variant="danger" className={dlg.touch} onClick={() => onFail('No Scan Arrived')}>I Scanned And Nothing Happened</SatinButton>
    </>
  );
}

/** A step a person has to judge: do it, then say what happened. */
function AskStep({ text, action, run, yes, no, onPass, onFail, passDetail }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const go = async () => {
    setBusy(true);
    try { setDone(await run()); } catch (err) { setDone({ problem: err?.message || 'It Could Not Be Started' }); } finally { setBusy(false); }
  };
  return (
    <>
      <p>{text}</p>
      <SatinButton variant="primary" className={dlg.touch} disabled={busy} onClick={go}>{busy && <Loader2 size={16} className="animate-spin" />}{done ? 'Try Again' : action}</SatinButton>
      {done?.problem && <p role="alert" className={dlg.alertText}>{done.problem}</p>}
      {done?.show && <p role="status">{done.show}</p>}
      {/* A printer that never answers must still be reportable. */}
      {(busy || done) && <div className="flex flex-wrap gap-2">
        {done && <SatinButton className={dlg.touch} onClick={() => onPass(passDetail)}>{yes}</SatinButton>}
        <SatinButton variant="danger" className={dlg.touch} onClick={() => onFail(done?.problem || '')}>{no}</SatinButton>
      </div>}
    </>
  );
}

function NetworkStep({ onPass, onFail }) {
  const [state, setState] = useState('Checking...');
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    (async () => {
      const times = [];
      for (let i = 0; i < 4; i += 1) {
        const from = performance.now();
        try { const res = await commanderFetch('/api/commander/health', { cache: 'no-store' }); if (!res.ok) throw new Error('refused'); times.push(performance.now() - from); } catch { times.push(null); }
      }
      const good = times.slice(1).filter((ms) => ms !== null).sort((a, b) => a - b); // the first one opens the connection
      const typical = good[Math.floor(good.length / 2)];
      const text = `${Math.round(typical)} Milliseconds`;
      if (good.length === 3 && classifyNetworkLatency(typical) !== 'fail') onPass(text);
      else { setState('Slow Or Failing'); onFail(good.length < 3 ? `${3 - good.length} Of 3 Requests Failed` : text); }
    })();
  }, [onPass, onFail]);
  return <div className={dlg.status} role="status"><Loader2 size={18} className="animate-spin" /> {state}</div>;
}

const ICON = { pass: CheckCircle2, fail: AlertTriangle, not_used: MinusCircle };
const WORD = { pass: 'Works', fail: 'To Fix', not_used: 'Not Used Here' };

export default function CashierStationCheckModal({ venueId, venueName, emitCustomerDisplay, onClose }) {
  const [station, setStation] = useState(readName);
  const [at, setAt] = useState(-1);
  const [results, setResults] = useState([]);
  const [stations, setStations] = useState(null);
  const [save, setSave] = useState('idle');
  const [problem, setProblem] = useState('');
  const [askPin, setAskPin] = useState(false);
  const pinAnswer = useRef(null); // who is waiting for the PIN; taken once
  const step = STATION_STEPS[at];

  const load = useCallback(async () => {
    try {
      const res = await commanderFetch(`/api/commander/cashier/station-check?venue_id=${encodeURIComponent(venueId)}`, {});
      const json = await readJson(res);
      if (apiFailed(res, json)) throw new Error('unreadable');
      setStations(asArray(apiData(json).stations));
    } catch { setStations('error'); }
  }, [venueId]);
  useEffect(() => { load(); }, [load]);

  const send = useCallback(async (all) => {
    setSave('saving'); setProblem('');
    try {
      const res = await commanderFetch('/api/commander/cashier/station-check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, station: station.trim(), device: deviceName(navigator.userAgent, navigator.maxTouchPoints), results: all }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) throw new Error(extractErrorMessage(json, 'The Station Check Was Not Saved. Try Again'));
      setSave('saved');
      load();
    } catch (err) { setSave('failed'); setProblem(err?.message && !/fetch|network|load/i.test(err.message) ? err.message : 'The Station Check Was Not Saved. Try Again'); }
  }, [venueId, station, load]);

  const answered = useRef(-1);
  const answer = useCallback((status, detail = '') => {
    if (answered.current >= at) return; // one answer per step
    answered.current = at;
    const next = [...results, { id: STATION_STEPS[at].id, status, detail }];
    setResults(next);
    setAt(at + 1);
    if (next.length === STATION_STEPS.length) send(next);
  }, [at, results, send]);
  const onPass = useCallback((detail) => answer('pass', detail), [answer]);
  const onFail = useCallback((detail) => answer('fail', detail), [answer]);

  const begin = () => {
    try { localStorage.setItem(NAME_KEY, station.trim()); } catch { /* asked again next time */ }
    answered.current = -1; setResults([]); setSave('idle'); setAt(0);
  };
  const testPrint = async () => {
    // The same way a sale prints: the station's printer when it has one, else the
    // device's own print sheet (an iPad has no other way).
    const { autoPrintReceipt } = await import('../../../lib/commander/receiptTemplates');
    const name = station.trim(); const time = new Date().toLocaleString();
    const safe = (text) => String(text).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const out = await autoPrintReceipt({
      title: 'Station Check', disableDualCopy: true, auditServer: false,
      html: `<!doctype html><html><head><title>Station Check</title></head><body style="width:72mm;margin:0;font:14px Arial,sans-serif;text-align:center"><h1 style="font-size:20px">STATION CHECK</h1><p>${safe(venueName || 'Club Commander')}</p><p>${safe(name)}</p><p>${safe(time)}</p><p>This Is Not A Receipt</p></body></html>`,
      thermalReceipts: [{ venueName: venueName || 'Club Commander', title: 'STATION CHECK', lines: [{ label: 'Station', value: name }, { label: 'Time', value: time }], footer: ['This Is Not A Receipt'] }],
    });
    return out?.printed ? { show: 'Sent To The Printer.' } : { problem: out?.error || 'The Printer Did Not Accept The Slip' };
  };
  const openDrawer = () => new Promise((resolve) => { pinAnswer.current = resolve; setAskPin(true); });
  const drawerPin = async (staff) => {
    const resolve = pinAnswer.current; pinAnswer.current = null; setAskPin(false);
    let said = null;
    await openDrawerNoSale(staff, { setMessage: (m) => { said = m; }, actionLoading: false, setActionLoading: () => {} });
    resolve?.(said?.type === 'success' ? { show: 'Open Signal Sent.' } : { problem: said?.text || 'The Open Signal Was Not Sent' });
  };
  const code = useRef('');
  const showCode = async () => {
    code.current = String(100 + Math.floor(Math.random() * 900));
    emitCustomerDisplay({ title: `Station Check ${code.current}`, playerName: station.trim(), items: [], total: '', status: 'pending' });
    return { show: `Does The Customer Screen Say Station Check ${code.current}?` };
  };
  useEffect(() => {
    if (step?.id !== 'display') return undefined;
    return () => emitCustomerDisplay({ clear: true });
  }, [step?.id, emitCustomerDisplay]);

  const body = {
    pin: <PinStep onPass={onPass} onFail={onFail} />,
    scan: <ScanStep onPass={onPass} onFail={onFail} />,
    printer: <AskStep text="Prints One Short Test Slip." action="Print Test Slip" run={testPrint} yes="It Printed" no="Nothing Came Out" onPass={onPass} onFail={onFail} passDetail="Test Slip Printed" />,
    drawer: <AskStep text="Opens The Cash Drawer. It Needs A Staff PIN And Is Logged As No Sale." action="Open The Drawer" run={openDrawer} yes="It Opened" no="It Did Not Open" onPass={onPass} onFail={onFail} passDetail="Drawer Opened" />,
    display: <AskStep text="Shows A Number On The Customer Screen." action="Show A Number" run={showCode} yes="Yes, Same Number" no="No" onPass={onPass} onFail={onFail} passDetail="Number Matched" />,
    network: <NetworkStep onPass={onPass} onFail={onFail} />,
  };
  const finished = at >= STATION_STEPS.length;
  return (
    <>
      <SatinDialog id="cashier-station-check" open onDismiss={onClose} focusSheet={step?.id === 'pin'} labelledBy="cashier-station-check-title" className={dlg.scrim} sheetClassName={dlg.sheet}>
        <header className={dlg.head}>
          <div className={dlg.headText}>
            <span className={dlg.headIcon} aria-hidden="true"><MonitorCheck size={20} /></span>
            <div><h2 id="cashier-station-check-title" className={dlg.title}>Station Check</h2><p className={dlg.subtitle}>{step ? `Step ${at + 1} Of ${STATION_STEPS.length}: ${step.title}` : 'One Minute, On The Device You Are Using'}</p></div>
          </div>
          <SatinButton variant="ghost" className={dlg.close} onClick={onClose} aria-label="Close Station Check"><X size={20} /></SatinButton>
        </header>
        <div className={dlg.body}>
          {at < 0 && (
            <form className={dlg.stack} onSubmit={(e) => { e.preventDefault(); if (station.trim()) begin(); }}>
              <label className={dlg.label} htmlFor="cashier-station-name">Station Name</label>
              <SatinInput id="cashier-station-name" maxLength={60} value={station} onChange={(e) => setStation(e.target.value)} placeholder="Front Desk iPad" className={dlg.field} />
              <SatinButton type="submit" variant="primary" size="lg" className={dlg.submit} disabled={!station.trim()}>Start</SatinButton>
            </form>
          )}
          {step && (
            <div className={dlg.stack} key={step.id} data-testid="station-step" data-step={step.id}>
              {body[step.id]}
              {!['pin', 'network'].includes(step.id) && <SatinButton variant="ghost" className={dlg.touch} onClick={() => answer('not_used')}>We Do Not Use This Here</SatinButton>}
            </div>
          )}
          {finished && (
            <div className={dlg.stack} data-testid="station-done">
              {save === 'saving' && <div className={dlg.status} role="status"><Loader2 size={18} className="animate-spin" /> Saving...</div>}
              {save === 'saved' && <p role="status">{results.some((r) => r.status === 'fail') ? 'Saved. Fix The Marked Steps, Then Check Again.' : 'Saved. This Station Is Ready.'}</p>}
              {save === 'failed' && <div role="alert" className={`${dlg.notice} ${dlg.noticeDanger} ${dlg.noticeBetween}`}><p className={dlg.alertText}>{problem}</p><SatinButton className={dlg.touch} onClick={() => send(results)}>Save Again</SatinButton></div>}
            </div>
          )}
          {results.length > 0 && (
            <ul className="grid gap-1 text-sm" aria-label="Results">
              {results.map((row) => { const Icon = ICON[row.status]; return (
                <li key={row.id} data-status={row.status} className={`flex items-start gap-2 ${row.status === 'fail' ? 'text-[#ff8d8d]' : ''}`}><Icon size={16} aria-hidden="true" className="mt-0.5 shrink-0" /><strong className="shrink-0">{STATION_STEPS.find((s) => s.id === row.id).title}</strong><span>{WORD[row.status]}{row.detail ? `, ${row.detail}` : ''}</span></li>
              ); })}
            </ul>
          )}
          {finished && <SatinButton className={dlg.touch} disabled={save === 'saving'} onClick={() => setAt(-1)}>Check Again</SatinButton>}
          {(at < 0 || finished) && stations === 'error' && <div role="alert" className={`${dlg.notice} ${dlg.noticeBetween}`}><p>Could Not Load Earlier Checks</p><SatinButton className={dlg.touch} onClick={load}>Retry</SatinButton></div>}
          {(at < 0 || finished) && Array.isArray(stations) && stations.length > 0 && (
            <section aria-label="Stations Checked" className={dlg.panelStack}>
              <h3 className={dlg.label}>Stations Checked</h3>
              {stations.map((row) => (
                <SatinPanel key={row.station} depth="inset" className="p-3 grid gap-1 text-sm" data-testid="station-row">
                  <div className="flex flex-wrap justify-between gap-2"><strong>{row.station}</strong><span>{when(row.checked_at)}</span></div>
                  <span>{row.failed.length ? row.failed.join('. ') : 'Everything Works'}{row.device ? ` (${row.device})` : ''}</span>
                </SatinPanel>
              ))}
            </section>
          )}
        </div>
      </SatinDialog>
      <StaffPinModal open={askPin} onClose={() => { pinAnswer.current?.({ problem: 'The Drawer Needs A Staff PIN' }); pinAnswer.current = null; setAskPin(false); }} venueId={venueId} title="Open Cash Drawer" subtitle="Logged As No Sale"
        requiredRoles={CASHIER_ROLES} purpose="override" onVerified={drawerPin} />
    </>
  );
}
