/**
 * 2-Scan Table Fill / Drop-Box Custody & RS-232 WebSerial Bill-Counter Panel (#15 & #19)
 *
 * Expandable SatinPanel (zero raw <button>, zero native dialog tags) wired to:
 *  - POST /api/commander/custody/sign-ticket (action: 'sign' & action: 'verify_handoff')
 *  - WebSerial RS-232 currency counter ingestion via src/lib/commander/billCounterSerial.js
 */
import { useState, useRef, useEffect } from 'react';
import { QrCode, Cpu, ChevronDown, ChevronUp, ShieldCheck, AlertTriangle } from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import {
  SUPPORTED_BILL_DENOMINATIONS,
  parseBillCounterFrame,
  createBillCounterStreamAccumulator,
} from '../../../lib/commander/billCounterSerial';

export default function FloorCustodyAndBillCounterPanel({ venueId, onNotify }) {
  const [expanded, setExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState('custody'); // 'custody' | 'bill_counter'
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);

  // Custody 2-Scan state
  const [ticketType, setTicketType] = useState('table_fill');
  const [ticketId, setTicketId] = useState(() => `FILL-${Date.now().toString(36).toUpperCase()}`);
  const [tableNumber, setTableNumber] = useState('1');
  const [amountUsd, setAmountUsd] = useState('');
  const [signedTicket, setSignedTicket] = useState(null);

  // Handoff verification state
  const [scanToken, setScanToken] = useState('');
  const [badgeCode, setBadgeCode] = useState('');
  const [handoffStage, setHandoffStage] = useState('runner_pickup');
  const [verifiedResult, setVerifiedResult] = useState(null);

  // Bill counter WebSerial + manual RS-232 test state
  const [serialConnected, setSerialConnected] = useState(false);
  const [rawSerialFrame, setRawSerialFrame] = useState('');
  const [parsedCounter, setParsedCounter] = useState(null);
  const serialPortRef = useRef(null);
  const serialReaderRef = useRef(null);

  const report = (type, text) => {
    setNotice({ type, text });
    if (typeof onNotify === 'function') onNotify({ type, text });
  };

  useEffect(() => {
    return () => {
      try { serialReaderRef.current?.cancel?.(); } catch { /* ignore */ }
      try { serialPortRef.current?.close?.(); } catch { /* ignore */ }
    };
  }, []);

  const handleSignCustodyTicket = async (e) => {
    e.preventDefault();
    if (!venueId || busy || !ticketId.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await commanderFetch('/api/commander/custody/sign-ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'sign',
          ticket_id: ticketId.trim(),
          ticket_type: ticketType,
          table_number: Number(tableNumber) || 0,
          amount: Number(amountUsd) || 0,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || 'Could Not Sign Custody Ticket');
        return;
      }
      const d = apiData(json);
      setSignedTicket(d);
      setScanToken(d.token || '');
      report('success', `Minted Signed CUST1 Custody QR For ${ticketId.trim()}`);
    } catch {
      report('error', 'Network Error Signing Custody Ticket');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyHandoff = async (e) => {
    e.preventDefault();
    if (!venueId || busy || !scanToken.trim() || !badgeCode.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await commanderFetch('/api/commander/custody/sign-ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'verify_handoff',
          token: scanToken.trim(),
          badge_code: badgeCode.trim(),
          stage: handoffStage,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || json?.error || '2-Scan Custody Verification Refused');
        return;
      }
      const d = apiData(json);
      setVerifiedResult(d);
      report('success', `2-Scan Custody Handoff Confirmed (${d.badge_code})`);
    } catch {
      report('error', 'Network Error Verifying Custody Handoff');
    } finally {
      setBusy(false);
    }
  };

  const applyParsedBillFrame = (result) => {
    setParsedCounter(result);
    if (result?.valid) {
      setAmountUsd(String(result.total_dollars));
      report('success', `Ingested ${result.total_bills} Bills ($${result.total_dollars.toFixed(2)}) From ${result.vendor.toUpperCase()}`);
    } else {
      report('error', result?.error || 'Unrecognized Bill Counter Frame');
    }
  };

  const handleConnectWebSerial = async () => {
    if (typeof navigator === 'undefined' || !navigator.serial) {
      report('error', 'WebSerial Not Supported In This Browser. Use Chrome/Edge Or Paste RS-232 Frame Below.');
      return;
    }
    try {
      const port = await navigator.serial.requestPort();
      await port.open({ baudRate: 9600 });
      serialPortRef.current = port;
      setSerialConnected(true);
      report('success', 'Connected To RS-232 Currency Counter (9600 Baud)');

      const acc = createBillCounterStreamAccumulator((parsed) => {
        applyParsedBillFrame(parsed);
      });
      const reader = port.readable.getReader();
      serialReaderRef.current = reader;
      const pump = async () => {
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) acc.pushChunk(value);
          }
        } catch {
          /* port closed */
        } finally {
          setSerialConnected(false);
        }
      };
      pump();
    } catch {
      setSerialConnected(false);
      report('error', 'Could Not Open RS-232 Serial Port');
    }
  };

  const handleDisconnectWebSerial = async () => {
    try { await serialReaderRef.current?.cancel?.(); } catch { /* ignore */ }
    try { await serialPortRef.current?.close?.(); } catch { /* ignore */ }
    serialReaderRef.current = null;
    serialPortRef.current = null;
    setSerialConnected(false);
  };

  return (
    <SatinPanel depth="raised" data-testid="floor-custody-bill-counter-panel" className="rounded-xl p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
            <QrCode className="w-4 h-4 text-[#F2F7FF]" />
          </div>
          <div>
            <div className="text-xs font-bold text-[#F2F7FF]">2-Scan Table Fill / Drop-Box Custody &amp; Bill Counter</div>
            <div className="text-[11px] text-[#9FB3C8]">
              Mint Signed CUST1 Custody Slips, Verify Runner/Dealer Badges, And Ingest JetScan / Cassida / Ribao RS-232 Counts.
            </div>
          </div>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
        >
          {expanded ? 'Hide Custody Desk' : '2-Scan Custody & Counter'}
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </SatinButton>
      </div>

      {expanded && (
        <div className="pt-3 border-t border-[#1E3A5F] space-y-3">
          <div className="flex flex-wrap gap-2">
            <SatinChip selected={activeTab === 'custody'} onClick={() => setActiveTab('custody')} className="px-3 py-1.5 text-xs font-semibold">
              2-Scan Custody QR &amp; Handoff
            </SatinChip>
            <SatinChip selected={activeTab === 'bill_counter'} onClick={() => setActiveTab('bill_counter')} className="px-3 py-1.5 text-xs font-semibold">
              RS-232 WebSerial Bill Counter
            </SatinChip>
          </div>

          {notice && (
            <div
              className={`px-3 py-2 rounded-lg text-xs font-semibold border ${
                notice.type === 'error'
                  ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                  : 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              }`}
            >
              {notice.text}
            </div>
          )}

          {activeTab === 'custody' ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <SatinPanel depth="inset" className="rounded-lg p-3 space-y-2.5">
                <div className="text-xs font-bold text-[#F2F7FF]">Step 1: Mint Signed CUST1 Custody Ticket</div>
                <form onSubmit={handleSignCustodyTicket} className="space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={ticketType}
                      onChange={(e) => setTicketType(e.target.value)}
                      className="h-9 px-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                    >
                      <option value="table_fill">Table Fill</option>
                      <option value="table_credit">Table Credit</option>
                      <option value="chip_runner">Chip Runner</option>
                      <option value="drop_box">Drop-Box Seal</option>
                    </select>
                    <input
                      type="text"
                      value={ticketId}
                      onChange={(e) => setTicketId(e.target.value)}
                      placeholder="Ticket / Seal ID"
                      className="h-9 px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      min="0"
                      value={tableNumber}
                      onChange={(e) => setTableNumber(e.target.value)}
                      placeholder="Table #"
                      className="h-9 px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                    />
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={amountUsd}
                      onChange={(e) => setAmountUsd(e.target.value)}
                      placeholder="Amount ($)"
                      className="h-9 px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                    />
                  </div>
                  <SatinButton type="submit" variant="primary" size="sm" disabled={busy} className="w-full min-h-[44px] text-xs font-bold justify-center">
                    {busy ? 'Signing...' : 'Generate Signed CUST1 QR'}
                  </SatinButton>
                </form>
                {signedTicket?.qr_data_url && (
                  <div className="flex items-center gap-3 pt-1">
                    <img src={signedTicket.qr_data_url} alt="Custody Ticket QR" width="72" height="72" className="rounded bg-white p-1 shrink-0" />
                    <div className="text-[11px] text-[#BDD0E2] font-mono break-all line-clamp-3">{signedTicket.token}</div>
                  </div>
                )}
              </SatinPanel>

              <SatinPanel depth="inset" className="rounded-lg p-3 space-y-2.5">
                <div className="text-xs font-bold text-[#F2F7FF]">Step 2: Runner / Dealer Badge Handoff Scan</div>
                <form onSubmit={handleVerifyHandoff} className="space-y-2">
                  <input
                    type="text"
                    value={scanToken}
                    onChange={(e) => setScanToken(e.target.value)}
                    placeholder="Scan Or Paste CUST1. Custody Token"
                    className="w-full h-9 px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={badgeCode}
                      onChange={(e) => setBadgeCode(e.target.value)}
                      placeholder="STAFF- / DLR- Badge"
                      className="h-9 px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                    />
                    <select
                      value={handoffStage}
                      onChange={(e) => setHandoffStage(e.target.value)}
                      className="h-9 px-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                    >
                      <option value="runner_pickup">Runner Pickup</option>
                      <option value="table_delivery">Table Delivery</option>
                      <option value="vault_drop_seal">Vault Drop Seal</option>
                    </select>
                  </div>
                  <SatinButton
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={busy || !scanToken.trim() || !badgeCode.trim()}
                    className="w-full min-h-[44px] text-xs font-bold justify-center flex items-center gap-1.5"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" /> Verify 2-Scan Custody Handoff
                  </SatinButton>
                </form>
                {verifiedResult?.verified && (
                  <div className="text-[11px] text-[#F2F7FF] bg-[#1054AE]/20 border border-[#1054AE]/40 rounded px-2.5 py-1.5">
                    Verified #{verifiedResult.ticket?.id} · Table {verifiedResult.ticket?.tb} · Badge {verifiedResult.badge_code}
                  </div>
                )}
              </SatinPanel>
            </div>
          ) : (
            <SatinPanel depth="inset" className="rounded-lg p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
                  <Cpu className="w-4 h-4" /> Cummins JetScan / Cassida / Ribao RS-232 Ingestion
                </div>
                {serialConnected ? (
                  <SatinButton variant="danger" size="sm" onClick={handleDisconnectWebSerial} className="min-h-[44px] px-3 text-xs font-semibold">
                    Disconnect RS-232
                  </SatinButton>
                ) : (
                  <SatinButton variant="primary" size="sm" onClick={handleConnectWebSerial} className="min-h-[44px] px-3 text-xs font-semibold">
                    Connect WebSerial Counter
                  </SatinButton>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={rawSerialFrame}
                  onChange={(e) => setRawSerialFrame(e.target.value)}
                  placeholder="Paste RS-232 Frame (E.g. JS,100:12,50:4,20:25,10:5,5:10,1:15,TOT:2015)"
                  className="flex-1 min-w-[240px] h-9 px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF] font-mono"
                />
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => applyParsedBillFrame(parseBillCounterFrame(rawSerialFrame))}
                  disabled={!rawSerialFrame.trim()}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Parse Frame &amp; Fill Amount
                </SatinButton>
              </div>

              {parsedCounter?.valid && (
                <div className="space-y-2">
                  <div className="grid grid-cols-3 sm:grid-cols-7 gap-1.5 text-center">
                    {SUPPORTED_BILL_DENOMINATIONS.map((d) => (
                      <div key={d} className="p-2 rounded bg-[#040D18] border border-[#1E3A5F]">
                        <div className="text-[10px] text-[#9FB3C8]">${d} Bills</div>
                        <div className="text-sm font-bold text-[#F2F7FF] font-mono">{parsedCounter.counts[d] || 0}</div>
                      </div>
                    ))}
                    <div className="p-2 rounded bg-[#1054AE]/20 border border-[#1054AE]">
                      <div className="text-[10px] text-[#BDD0E2]">Total USD</div>
                      <div className="text-sm font-extrabold text-[#F2F7FF] font-mono">${parsedCounter.total_dollars.toFixed(2)}</div>
                    </div>
                  </div>
                  {parsedCounter.strap_warnings?.map((w, idx) => (
                    <div key={idx} className="flex items-center gap-2 text-xs text-[#F2F7FF] bg-[#0D192E] border border-[#1E3A5F] rounded px-2.5 py-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
                      <span>{w.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </SatinPanel>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
