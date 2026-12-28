/**
 * RFID / PokerGFX Smart-Table Pairing & Broadcast Security Delay Panel (Phase 2 - Item #5)
 *
 * Mounted via `next/dynamic(..., { ssr: false })` inside `pages/commander/streaming.js`.
 * Built exclusively with `SatinPanel`, `SatinButton`, and `SatinChip`.
 */
import { useState, useEffect, useCallback } from 'react';
import { Radio, KeyRound, Copy, RefreshCw, ShieldCheck, Clock, Loader2 } from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { copyText } from '../../../lib/commander/copyText';

export const DELAY_PRESETS = [15, 30, 45, 60];

export default function RfidSmartTablePanel({ venueId, onNotify }) {
  const [config, setConfig] = useState(null);
  const [delayMinutes, setDelayMinutes] = useState(15);
  const [mintedKey, setMintedKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState('');
  const [error, setError] = useState('');

  const loadConfig = useCallback(async (signal) => {
    if (!venueId) return;
    setLoading(true);
    setError('');
    try {
      const res = await commanderFetch(
        `/api/commander/streaming/rfid-config?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {},
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        if (res.status !== 403) {
          setError(apiError(res, json, 'RFID Smart-Table Config'));
        }
        return;
      }
      const d = apiData(json);
      setConfig(d);
      if (Number.isFinite(Number(d.rfid_delay_minutes))) {
        setDelayMinutes(Number(d.rfid_delay_minutes));
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setError('Could Not Load RFID Smart-Table Configuration');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadConfig(ctrl.signal);
    return () => ctrl.abort();
  }, [loadConfig]);

  const handleSaveDelay = async (nextDelay = delayMinutes) => {
    if (!venueId || busyAction) return;
    setBusyAction('delay');
    setError('');
    try {
      const res = await commanderFetch('/api/commander/streaming/rfid-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'update_delay',
          rfid_delay_minutes: Number(nextDelay),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setError(apiError(res, json, 'RFID Delay Update'));
        return;
      }
      const d = apiData(json);
      setConfig(d);
      setDelayMinutes(Number(d.rfid_delay_minutes || nextDelay));
      onNotify?.({ type: 'success', text: `RFID Broadcast Delay Saved (${d.rfid_delay_minutes}m)` });
    } catch {
      setError('Network Error Saving RFID Delay');
    } finally {
      setBusyAction('');
    }
  };

  const handleRotateKey = async () => {
    if (!venueId || busyAction) return;
    setBusyAction('rotate');
    setError('');
    try {
      const res = await commanderFetch('/api/commander/streaming/rfid-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'rotate_key',
          rfid_delay_minutes: Number(delayMinutes),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setError(apiError(res, json, 'RFID Key Rotation'));
        return;
      }
      const d = apiData(json);
      setConfig(d);
      setMintedKey(d.ingest_key || '');
      onNotify?.({ type: 'success', text: 'New RFID Ingest Key Minted - Copy It Now' });
    } catch {
      setError('Network Error Minting RFID Ingest Key');
    } finally {
      setBusyAction('');
    }
  };

  if (!venueId || (!loading && !config && !error)) return null;

  const heartbeatText = config?.rfid_last_heartbeat_at
    ? `Last Hand Heartbeat: ${new Date(config.rfid_last_heartbeat_at).toLocaleString('en-US')}`
    : 'Awaiting First PokerGFX / RFID Table Hand';

  return (
    <SatinPanel
      as="section"
      depth="raised"
      data-testid="rfid-smart-table-panel"
      className="p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <Radio className="w-4 h-4 text-[#0C55C0]" />
            PokerGFX / RFID Smart-Table Pairing &amp; Hole-Card Delay
          </h2>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            Pair Live RFID Reader Tables Via Constant-Time SHA-256 Key Auth (X-RFID-Ingest-Key) And Enforce Anti-Cheating Hand Analysis Embargo (15 To 60 Minutes).
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[#102238] border border-[#1E3A5F] text-[#F2F7FF]">
          <ShieldCheck className="w-3.5 h-3.5 text-[#0C55C0]" />
          {heartbeatText}
        </span>
      </div>

      {loading ? (
        <div className="py-4 flex items-center gap-2 text-xs text-[#BDD0E2]">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading RFID Pairing Settings...</span>
        </div>
      ) : (
        <>
          {config?.webhook_url && (
            <SatinPanel depth="inset" className="p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-semibold text-[#BDD0E2]">PokerGFX Webhook Ingest Endpoint</div>
                <code className="text-xs text-[#F2F7FF] font-mono break-all">{config.webhook_url}</code>
              </div>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={async () => {
                  const ok = await copyText(config.webhook_url);
                  onNotify?.({
                    type: ok ? 'success' : 'error',
                    text: ok ? 'RFID Webhook URL Copied' : 'Could Not Copy Webhook URL',
                  });
                }}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy Webhook URL
              </SatinButton>
            </SatinPanel>
          )}

          {mintedKey && (
            <SatinPanel depth="inset" className="p-3.5 border border-[#0C55C0] space-y-2">
              <div className="text-xs font-bold text-[#F2F7FF]">
                One-Time RFID Ingest Key (X-RFID-Ingest-Key) - Copy Now; Only Its SHA-256 Digest Is Stored:
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <code className="text-xs text-[#F2F7FF] font-mono break-all">{mintedKey}</code>
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={async () => {
                    const ok = await copyText(mintedKey);
                    onNotify?.({
                      type: ok ? 'success' : 'error',
                      text: ok ? 'RFID Ingest Key Copied' : 'Could Not Copy RFID Key',
                    });
                  }}
                  className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Copy Key
                </SatinButton>
              </div>
            </SatinPanel>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[#BDD0E2] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" />
                Broadcast Hole-Card Security Delay (15 To 60 Minutes)
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {DELAY_PRESETS.map((m) => (
                  <SatinChip
                    key={m}
                    selected={Number(delayMinutes) === m}
                    onClick={() => {
                      setDelayMinutes(m);
                      handleSaveDelay(m);
                    }}
                    className="min-h-[44px] px-3 text-xs font-semibold"
                  >
                    {m}m
                  </SatinChip>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={Boolean(busyAction)}
                onClick={handleRotateKey}
                data-testid="rfid-mint-rotate-btn"
                className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
              >
                {busyAction === 'rotate' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
                {config?.has_ingest_key ? 'Rotate RFID Ingest Key' : 'Mint RFID Ingest Key'}
              </SatinButton>
            </div>
          </div>

          {error && (
            <p role="alert" className="text-xs font-semibold text-[#EF4444]">
              {error}
            </p>
          )}
        </>
      )}
    </SatinPanel>
  );
}
