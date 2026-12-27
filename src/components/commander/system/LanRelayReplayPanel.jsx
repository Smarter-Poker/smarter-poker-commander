/**
 * LAN Contingency Edge Relay Outage Batch Replay Console (P4-06)
 * Mounted dynamically (`ssr: false`) inside `SystemInfoDetails.jsx`.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Wifi,
  Upload,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Loader2,
} from 'lucide-react';
import { CobaltSection } from '../shared/CobaltWorkspace';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

function fmtDateTime(raw) {
  if (!raw) return 'Unavailable';
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? 'Unavailable' : d.toLocaleString('en-US');
}

export default function LanRelayReplayPanel({ venueId }) {
  const fileInputRef = useRef(null);

  const [batches, setBatches] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [rawJsonText, setRawJsonText] = useState('');
  const [fileName, setFileName] = useState('');
  const [replaying, setReplaying] = useState(false);
  const [replayResult, setReplayResult] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  const loadHistory = useCallback(async (signal = undefined) => {
    if (!venueId) return;
    setLoadingHistory(true);
    try {
      const res = await commanderFetch(
        `/api/commander/system/lan-relay-sync?venue_id=${encodeURIComponent(String(venueId))}&limit=20`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!apiFailed(res, json)) {
        setBatches(asArray(apiData(json).batches));
      }
    } catch {
      // Non-fatal history refresh
    } finally {
      if (!signal?.aborted) setLoadingHistory(false);
    }
  }, [venueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadHistory(ctrl.signal);
    return () => ctrl.abort();
  }, [loadHistory]);

  const handleFileSelect = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFileName(file.name);
    setErrorMsg('');
    setReplayResult(null);
    const reader = new FileReader();
    reader.onload = (evt) => {
      setRawJsonText(String(evt.target?.result || ''));
    };
    reader.onerror = () => {
      setErrorMsg('Could Not Read Selected LAN Relay Batch JSON File');
    };
    reader.readAsText(file);
  };

  const handleReplayBatch = async () => {
    if (!rawJsonText.trim() || replaying) return;
    setErrorMsg('');
    setReplayResult(null);

    let parsedBatch;
    try {
      parsedBatch = JSON.parse(rawJsonText.trim());
    } catch {
      setErrorMsg('Invalid JSON Syntax In LAN Outage Batch Payload');
      return;
    }

    setReplaying(true);
    try {
      const res = await commanderFetch('/api/commander/system/lan-relay-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          batch: parsedBatch.batch && typeof parsedBatch.batch === 'object' ? parsedBatch.batch : parsedBatch,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'LAN Relay Batch Replay'));
        return;
      }
      setReplayResult({
        idempotent_replay: Boolean(json?.idempotent_replay),
        ...asObject(apiData(json)),
      });
      await loadHistory();
    } catch {
      setErrorMsg('Network Error Replaying Signed LAN Contingency Batch');
    } finally {
      setReplaying(false);
    }
  };

  const batchRec = asObject(replayResult?.batch_record);
  const conflicts = asArray(replayResult?.quarantined_conflicts);

  return (
    <CobaltSection title="LAN Contingency Outage Batch Replay Console" icon={Wifi}>
      <div data-testid="lan-relay-replay-panel" className="space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[#BDD0E2]">
            Paste Or Upload A Signed Local LAN Relay Journal JSON After An ISP Outage To Verify HMAC-SHA256 Signatures, Replay Causal Events, And Quarantine Double-Seat Conflicts.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={handleFileSelect}
            />
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <Upload className="w-4 h-4" />
              {fileName ? `Loaded: ${fileName}` : 'Upload Signed Batch JSON'}
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => loadHistory()}
              disabled={loadingHistory}
              aria-label="Refresh LAN Relay History"
              className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loadingHistory ? 'animate-spin' : ''}`} />
            </SatinButton>
          </div>
        </div>

        <textarea
          value={rawJsonText}
          onChange={(e) => {
            setRawJsonText(e.target.value);
            setErrorMsg('');
          }}
          rows={5}
          aria-label="Signed LAN Outage Batch JSON"
          placeholder="Paste Signed LAN Contingency Batch JSON (venue_id, batch_id, relay_node_id, Events, manifest_sha256)..."
          className="w-full p-3 rounded-xl bg-[#040D18] border border-[#1E3A5F] font-mono text-[#F2F7FF] placeholder-[#BDD0E2]"
        />

        <div className="flex flex-wrap items-center justify-end gap-2">
          {rawJsonText && (
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => {
                setRawJsonText('');
                setFileName('');
                setReplayResult(null);
                setErrorMsg('');
              }}
              className="min-h-[44px] px-3 text-xs"
            >
              Clear Batch
            </SatinButton>
          )}
          <SatinButton
            variant="primary"
            size="sm"
            disabled={!rawJsonText.trim() || replaying}
            onClick={handleReplayBatch}
            data-testid="lan-relay-submit-btn"
            className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
          >
            {replaying ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
            {replaying ? 'Verifying HMAC & Replaying...' : 'Verify HMAC & Replay Outage Batch'}
          </SatinButton>
        </div>

        {errorMsg && (
          <SatinPanel depth="inset" className="p-3 border border-[#EF4444] text-[#F2F7FF] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
            <span>{errorMsg}</span>
          </SatinPanel>
        )}

        {replayResult && (
          <SatinPanel depth="inset" data-testid="lan-relay-replay-receipt" className="p-3.5 border border-[#0C55C0] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-[#0C55C0]" />
                {replayResult.idempotent_replay
                  ? `Idempotent Replay Verified (${batchRec.batch_id || 'Batch'})`
                  : `HMAC-SHA256 Verified & Replayed (${batchRec.batch_id || 'Batch'})`}
              </span>
              {batchRec.manifest_sha256 && (
                <span className="font-mono text-[#BDD0E2]">
                  HMAC SHA-256: <strong className="text-[#F2F7FF]">{String(batchRec.manifest_sha256).slice(0, 16)}...</strong>
                </span>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <SatinPanel depth="row" className="p-2">
                <div className="text-[#BDD0E2]">Applied Events</div>
                <div className="text-base font-bold text-[#F2F7FF]">{asNumber(replayResult.applied_count, 0)}</div>
              </SatinPanel>
              <SatinPanel depth="row" className="p-2">
                <div className="text-[#BDD0E2]">Quarantined Conflicts</div>
                <div className={`text-base font-bold ${asNumber(replayResult.conflict_count, 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                  {asNumber(replayResult.conflict_count, 0)}
                </div>
              </SatinPanel>
              <SatinPanel depth="row" className="p-2">
                <div className="text-[#BDD0E2]">Duplicates Dropped</div>
                <div className="text-base font-bold text-[#F2F7FF]">{asNumber(replayResult.duplicates_dropped, 0)}</div>
              </SatinPanel>
            </div>

            {conflicts.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <div className="font-bold text-[#EF4444]">Quarantined Double-Seat &amp; State Conflicts ({conflicts.length})</div>
                {conflicts.map((c, idx) => (
                  <SatinPanel key={`${c.event_id || idx}`} depth="row" className="p-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-[#F2F7FF]">{c.event_type || 'Event'}</span>
                      {c.seat_key && <span className="text-[#BDD0E2] ml-2">Seat {c.seat_key}</span>}
                      {c.attempted_occupant && (
                        <span className="text-[#BDD0E2] ml-2">
                          Attempted: {c.attempted_occupant} (Held By {c.existing_occupant || 'Active Session'})
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[#EF4444]">{c.reason || 'CONFLICT'}</span>
                  </SatinPanel>
                ))}
              </div>
            )}
          </SatinPanel>
        )}

        <div className="space-y-2 pt-2">
          <div className="font-bold text-[#F2F7FF]">Historical Replayed LAN Outage Batches ({batches.length})</div>
          {batches.length === 0 ? (
            <SatinPanel depth="inset" className="p-3 text-[#BDD0E2]">
              Zero Replayed LAN Outage Batches Recorded For This Venue.
            </SatinPanel>
          ) : (
            <div className="space-y-1.5">
              {batches.map((b) => (
                <SatinPanel key={b.id || b.batch_id} depth="row" className="p-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-[#F2F7FF] font-mono">{b.batch_id}</div>
                    <div className="text-[#BDD0E2]">
                      Node: {b.relay_node_id} · Replayed {fmtDateTime(b.replayed_at)}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-semibold text-[#F2F7FF]">
                      Applied {asNumber(b.applied_count, 0)} / {asNumber(b.event_count, 0)}
                      {asNumber(b.conflict_count, 0) > 0 && (
                        <span className="text-[#EF4444] ml-2">({b.conflict_count} Conflict(s))</span>
                      )}
                    </div>
                    {b.manifest_sha256 && (
                      <div className="font-mono text-[#BDD0E2]">SHA-256: {String(b.manifest_sha256).slice(0, 12)}...</div>
                    )}
                  </div>
                </SatinPanel>
              ))}
            </div>
          )}
        </div>
      </div>
    </CobaltSection>
  );
}
