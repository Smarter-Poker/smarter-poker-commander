import { useState, useRef, useEffect } from 'react';
import { ShieldCheck, FileSignature, Download, Loader2, Eraser, Lock } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiError, apiFailed, asArray, asNumber, readJson } from '../../../lib/commander/apiShape';

async function sha256HexBrowser(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await window.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function parseAddressParts(rawAddress) {
  const clean = String(rawAddress || '').trim();
  if (!clean) return { address: '', city: '', state: '', zip: '' };
  const parts = clean.split(',').map((s) => s.trim()).filter(Boolean);
  const street = parts[0] || clean;
  const city = parts[1] || '';
  const stateZip = (parts[2] || '').split(/\s+/).filter(Boolean);
  const state = (stateZip[0] || '').slice(0, 2).toUpperCase();
  const zip = (stateZip[1] || '').replace(/\D/g, '').slice(0, 9);
  return { address: street, city, state, zip };
}

export default function PaperlessW2gFirePanel({
  venueId,
  year,
  events,
  payerName,
  payerEin,
  payerAddress,
  onRefresh,
  onToast,
}) {
  const eventList = asArray(events);
  const [selectedEventId, setSelectedEventId] = useState('');
  const [padOpen, setPadOpen] = useState(false);
  const [tinDigits, setTinDigits] = useState('');
  const [signerName, setSignerName] = useState('');
  const [captureDualPin, setCaptureDualPin] = useState('');
  const [hasStrokes, setHasStrokes] = useState(false);
  const [savingSignature, setSavingSignature] = useState(false);

  const [tcc, setTcc] = useState('CMD01');
  const [fireDualPin, setFireDualPin] = useState('');
  const [exportingFire, setExportingFire] = useState(false);

  const canvasRef = useRef(null);
  const drawingRef = useRef(false);
  const strokePointsRef = useRef([]);

  useEffect(() => {
    if (!selectedEventId && eventList.length > 0) {
      const firstUnsigned = eventList.find((e) => !e.signature_sha256 || !e.tin_last4) || eventList[0];
      if (firstUnsigned?.id) {
        setSelectedEventId(String(firstUnsigned.id));
        setSignerName(firstUnsigned.player_name || '');
      }
    }
  }, [eventList, selectedEventId]);

  const clearSignaturePad = () => {
    strokePointsRef.current = [];
    setHasStrokes(false);
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  const getCanvasPoint = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const clientX = e.touches?.[0]?.clientX ?? e.clientX ?? 0;
    const clientY = e.touches?.[0]?.clientY ?? e.clientY ?? 0;
    return {
      x: Math.round(((clientX - rect.left) / Math.max(rect.width, 1)) * canvas.width),
      y: Math.round(((clientY - rect.top) / Math.max(rect.height, 1)) * canvas.height),
    };
  };

  const handlePointerDown = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawingRef.current = true;
    const pt = getCanvasPoint(e);
    strokePointsRef.current.push(`M${pt.x},${pt.y}`);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.strokeStyle = '#F2F7FF';
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(pt.x, pt.y);
    }
  };

  const handlePointerMove = (e) => {
    if (!drawingRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const pt = getCanvasPoint(e);
    strokePointsRef.current.push(`L${pt.x},${pt.y}`);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
    }
    if (!hasStrokes) setHasStrokes(true);
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
  };

  const handleCaptureEncryptedW9 = async () => {
    if (!venueId || !selectedEventId || savingSignature) return;
    const cleanTin = tinDigits.replace(/\D/g, '');
    if (cleanTin.length !== 9) {
      const msg = 'Enter A Valid 9-Digit SSN Or EIN Before Signing';
      onToast?.({ type: 'error', msg, text: msg });
      return;
    }
    if (!hasStrokes || strokePointsRef.current.length < 4) {
      const msg = 'Patron Tablet Signature Is Required On The Signature Pad';
      onToast?.({ type: 'error', msg, text: msg });
      return;
    }

    setSavingSignature(true);
    try {
      const signedAt = new Date().toISOString();
      const canonicalPayload = JSON.stringify({
        event_id: selectedEventId,
        venue_id: Number(venueId),
        signer_name: signerName.trim(),
        signed_at: signedAt,
        strokes: strokePointsRef.current.join(';'),
      });
      const signatureSha256 = await sha256HexBrowser(canonicalPayload);

      const res = await commanderFetch('/api/commander/tax/w2g', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: selectedEventId,
          venue_id: Number(venueId),
          tin: cleanTin,
          signature_sha256: signatureSha256,
          signed_at: signedAt,
          player_acknowledged: true,
          ...(captureDualPin.trim() ? { dual_custody_pin: captureDualPin.trim() } : {}),
        }),
      });
      const json = await readJson(res);
      setTinDigits('');
      setCaptureDualPin('');

      if (apiFailed(res, json)) {
        const errMsg = apiError(res, json, 'Paperless W-9 / W-2G Encryption');
        onToast?.({
          type: 'error',
          msg: errMsg,
          text: errMsg,
        });
        return;
      }

      clearSignaturePad();
      const okMsg = 'Encrypted W-9 / W-2G TIN & SHA-256 Signature Recorded';
      onToast?.({
        type: 'success',
        msg: okMsg,
        text: okMsg,
      });
      onRefresh?.();
    } catch {
      setTinDigits('');
      const errMsg = 'Could Not Save Paperless W-9 / W-2G Signature';
      onToast?.({
        type: 'error',
        msg: errMsg,
        text: errMsg,
      });
    } finally {
      setSavingSignature(false);
    }
  };

  const handleDualCustodyFireExport = async () => {
    if (!venueId || exportingFire) return;
    const pinClean = fireDualPin.replace(/\D/g, '');
    if (pinClean.length < 4) {
      const msg = 'Second Manager Or Owner Dual-Custody PIN Is Required For Decrypted IRS FIRE Export';
      onToast?.({
        type: 'error',
        msg,
        text: msg,
      });
      return;
    }
    const einClean = String(payerEin || '').replace(/\D/g, '');
    if (einClean.length !== 9) {
      const msg = 'Configure A Valid 9-Digit Federal Payer EIN Above Before Exporting IRS FIRE';
      onToast?.({
        type: 'error',
        msg,
        text: msg,
      });
      return;
    }

    setExportingFire(true);
    try {
      const addrParts = parseAddressParts(payerAddress);
      const res = await commanderFetch('/api/commander/tax/fire-export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(venueId),
          tax_year: Number(year),
          tcc: String(tcc || 'CMD01').trim().toUpperCase().slice(0, 5),
          dual_custody_pin: pinClean,
          format: 'fire-txt',
          payer: {
            ein: einClean,
            name: payerName || 'Poker Room',
            address: addrParts.address,
            city: addrParts.city,
            state: addrParts.state,
            zip: addrParts.zip,
          },
        }),
      });
      setFireDualPin('');

      if (!res.ok) {
        const json = await readJson(res);
        const errMsg = apiError(res, json, 'IRS Pub 1220 FIRE Export');
        onToast?.({
          type: 'error',
          msg: errMsg,
          text: errMsg,
        });
        return;
      }

      const fireTxt = await res.text();
      const blob = new Blob([fireTxt], { type: 'text/plain;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `commander-w2g-fire-${venueId}-${year}.txt`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      }, 1000);

      const okMsg = 'IRS Pub 1220 750-Character FIRE Batch File Downloaded';
      onToast?.({
        type: 'success',
        msg: okMsg,
        text: okMsg,
      });
    } catch {
      setFireDualPin('');
      const errMsg = 'Could Not Export Decrypted IRS FIRE Batch File';
      onToast?.({
        type: 'error',
        msg: errMsg,
        text: errMsg,
      });
    } finally {
      setExportingFire(false);
    }
  };

  const encryptedCount = eventList.filter((e) => Boolean(e.tin_last4)).length;
  const signedCount = eventList.filter((e) => Boolean(e.signature_sha256)).length;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4" data-testid="paperless-w2g-fire-panel">
      <SatinPanel depth="raised" className="p-4 rounded-xl space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-2">
              <FileSignature className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
              Paperless Tablet E-Signature W-9 / W-2G TIN Capture
            </h2>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              AES-256-GCM Encrypted TIN Storage (Last 4 Visible Only) With Tamper-Evident SHA-256 Signature Digest.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-[#132A42] text-[#F2F7FF]">
              Encrypted: {encryptedCount} · Signed: {signedCount}
            </span>
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              aria-expanded={padOpen}
              data-testid="toggle-paperless-w9-pad"
              onClick={() => setPadOpen((prev) => !prev)}
              className="min-h-[44px] px-3 text-xs font-semibold"
            >
              {padOpen ? 'Close Signature Pad' : 'Open Signature Pad'}
            </SatinButton>
          </div>
        </div>

        {padOpen && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
              <label className="space-y-1 text-[#BDD0E2] sm:col-span-2">
                <span>Reportable Tax Event</span>
                <select
                  value={selectedEventId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedEventId(nextId);
                    const found = eventList.find((ev) => String(ev.id) === nextId);
                    if (found?.player_name) setSignerName(found.player_name);
                  }}
                  aria-label="Select Reportable Tax Event"
                  className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-[#F2F7FF]"
                >
                  {eventList.length === 0 && <option value="">No Tax Events In Selected Year</option>}
                  {eventList.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.player_name || 'Patron'} - ${asNumber(ev.net_amount, 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                      {ev.tin_last4 ? ` (TIN ****${ev.tin_last4})` : ' (TIN Pending)'}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 text-[#BDD0E2]">
                <span>9-Digit SSN Or EIN (Encrypted At Rest)</span>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={11}
                  value={tinDigits}
                  onChange={(e) => setTinDigits(e.target.value)}
                  placeholder="XXX-XX-XXXX"
                  className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-[#F2F7FF]"
                />
              </label>

              <label className="space-y-1 text-[#BDD0E2]">
                <span>Patron Legal Signer Name</span>
                <input
                  type="text"
                  value={signerName}
                  onChange={(e) => setSignerName(e.target.value)}
                  placeholder="Patron Full Legal Name"
                  className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-[#F2F7FF]"
                />
              </label>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-[#BDD0E2]">
                <span>Tablet W-9 / W-2G Certification Signature Pad</span>
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={clearSignaturePad}
                  className="min-h-[44px] px-2.5 text-xs flex items-center gap-1"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  Clear Signature
                </SatinButton>
              </div>
              <canvas
                ref={canvasRef}
                width={440}
                height={110}
                onMouseDown={handlePointerDown}
                onMouseMove={handlePointerMove}
                onMouseUp={handlePointerUp}
                onMouseLeave={handlePointerUp}
                onTouchStart={handlePointerDown}
                onTouchMove={handlePointerMove}
                onTouchEnd={handlePointerUp}
                data-testid="w2g-signature-canvas"
                className="w-full h-[110px] rounded-lg bg-[#040D18] border border-[#445E77] cursor-crosshair touch-none"
              />
            </div>

            <div className="flex flex-wrap items-end justify-between gap-2.5">
              <label className="space-y-1 text-xs text-[#BDD0E2] flex-1 min-w-[160px]">
                <span>Witness Supervisor PIN (Optional Co-Sign)</span>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={6}
                  value={captureDualPin}
                  onChange={(e) => setCaptureDualPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="4-6 Digit PIN"
                  className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-[#F2F7FF]"
                />
              </label>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={savingSignature || eventList.length === 0}
                onClick={handleCaptureEncryptedW9}
                data-testid="save-encrypted-w9-btn"
                className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
              >
                {savingSignature ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                {savingSignature ? 'Encrypting TIN...' : 'Encrypt TIN & Sign W-2G'}
              </SatinButton>
            </div>
          </>
        )}
      </SatinPanel>

      <SatinPanel depth="raised" className="p-4 rounded-xl space-y-3">
        <div>
          <h2 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-2">
            <Lock className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            Dual-Custody IRS Pub 1220 FIRE Batch Export (750-Character Fixed Width)
          </h2>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            Requires Two-Person Manager / Owner Dual-Custody PIN Verification To Decrypt Payee TINs Into Official IRS T / A / B / C / F Records.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          <label className="space-y-1 text-[#BDD0E2]">
            <span>IRS Transmitter Control Code (5-Char TCC)</span>
            <input
              type="text"
              maxLength={5}
              value={tcc}
              onChange={(e) => setTcc(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5))}
              placeholder="CMD01"
              className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-[#F2F7FF] font-mono"
            />
          </label>
          <label className="space-y-1 text-[#BDD0E2]">
            <span>Second Manager / Owner Dual-Custody PIN</span>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              value={fireDualPin}
              onChange={(e) => setFireDualPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="Required Second Manager PIN"
              data-testid="irs-fire-dual-pin-input"
              className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-[#F2F7FF]"
            />
          </label>
        </div>

        <div className="p-3 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#BDD0E2] space-y-1">
          <div>
            Payer Legal Entity: <strong className="text-[#F2F7FF]">{payerName || 'Configure Above'}</strong>
            {' · '}EIN: <strong className="text-[#F2F7FF] font-mono">{payerEin || 'Not Configured'}</strong>
          </div>
          <div>
            Encrypted Events Ready For Tax Year {year}:{' '}
            <strong className="text-[#F2F7FF]">{encryptedCount}</strong> Of {eventList.length}
          </div>
        </div>

        <div className="flex justify-end">
          <SatinButton
            variant="primary"
            size="sm"
            disabled={exportingFire || encryptedCount === 0}
            onClick={handleDualCustodyFireExport}
            data-testid="authorize-irs-fire-export-btn"
            className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
          >
            {exportingFire ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            {exportingFire ? 'Decrypting & Generating FIRE...' : 'Authorize & Export IRS FIRE Batch'}
          </SatinButton>
        </div>
      </SatinPanel>
    </div>
  );
}
