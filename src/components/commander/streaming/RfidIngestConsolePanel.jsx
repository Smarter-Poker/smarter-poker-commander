/**
 * PokerGFX / RFID Hand Ingest Setup & Embargo Dry-Run Console (P6-09)
 *
 * Interactive companion console for POST /api/commander/public/rfid-hand-ingest
 * mounted via next/dynamic({ ssr: false }) on pages/commander/streaming.js.
 *
 * Displays:
 *  - Canonical webhook ingest URL + 1-click Copy
 *  - Auth header reference (`X-RFID-Ingest-Key` SHA-256 constant-time key or
 *    `Authorization: Bearer` scoped venue API key; zero hardcoded secrets)
 *  - Mandatory 15-to-120 minute anti-cheating hole-card broadcast embargo guide
 *  - Interactive local schema check + live `POST /api/commander/public/rfid-hand-ingest`
 *    "Validate RFID Payload" probe with embargo timestamp & heartbeat feedback.
 */
import { useState, useMemo } from 'react';
import {
  Radio,
  ShieldCheck,
  Copy,
  CheckCircle2,
  AlertTriangle,
  Play,
  Loader2,
  Clock,
} from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { SatinInput, SatinTextarea } from '../shared/SatinForms';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { copyText } from '../../../lib/commander/copyText';

const CARD_RE = /^(?:10|[2-9TJQKA])[cdhs]$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function buildSamplePayload(venueId, selectedTableId) {
  return JSON.stringify(
    {
      venue_id: Number(venueId) || 1,
      ...(selectedTableId && UUID_RE.test(String(selectedTableId)) ? { table_id: String(selectedTableId) } : {}),
      source: 'pokergfx_rfid',
      hand_number: 101,
      pot_size: 450,
      delay_minutes: 15,
      board: ['Ah', 'Kd', 'Qs', 'Jc', '10h'],
      players: [
        { seat: 1, name: 'Seat 1', cards: ['As', 'Ad'] },
        { seat: 2, name: 'Seat 2', cards: ['Kh', 'Kc'] },
      ],
      actions: [
        { street: 'preflop', seat: 1, action: 'raise', amount: 75 },
        { street: 'preflop', seat: 2, action: 'call', amount: 75 },
      ],
      winners: [{ seat: 1, amount: 450 }],
    },
    null,
    2
  );
}

export function validateRfidPayloadSchema(rawText, expectedVenueId) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { valid: false, parsed: null, errors: ['Payload Must Be Valid JSON'] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, parsed: null, errors: ['Payload Root Must Be A JSON Object'] };
  }

  const errors = [];
  if (
    parsed.venue_id !== undefined
    && parsed.venue_id !== null
    && expectedVenueId
    && Number(parsed.venue_id) !== Number(expectedVenueId)
  ) {
    errors.push(`venue_id (${parsed.venue_id}) Does Not Match Active Venue (${expectedVenueId})`);
  }

  if (parsed.hand_number !== undefined && parsed.hand_number !== null) {
    const hn = Number(parsed.hand_number);
    if (!Number.isInteger(hn) || hn < 0) {
      errors.push('hand_number Must Be A Non-Negative Integer');
    }
  }

  if (parsed.table_id !== undefined && parsed.table_id !== null && String(parsed.table_id).trim() !== '') {
    if (!UUID_RE.test(String(parsed.table_id).trim())) {
      errors.push('table_id Must Be A Valid UUID When Provided');
    }
  }

  const rawBoard = parsed.board ?? parsed.board_cards;
  if (rawBoard !== undefined && rawBoard !== null) {
    const cards = Array.isArray(rawBoard)
      ? rawBoard
      : typeof rawBoard === 'string'
        ? rawBoard.trim().split(/[\s,]+/).filter(Boolean)
        : null;
    if (!cards) {
      errors.push('board Must Be An Array Or Space/Comma-Separated Card String');
    } else if (cards.length > 7) {
      errors.push('board Cannot Contain More Than 7 Community Cards');
    } else {
      const bad = cards.filter((c) => !CARD_RE.test(String(c || '').trim()));
      if (bad.length > 0) {
        errors.push(`Invalid Card Notation On Board: ${bad.join(', ')}`);
      }
    }
  }

  const delayNum = parsed.delay_minutes !== undefined ? Number(parsed.delay_minutes) : 15;
  const clampedDelay = Number.isFinite(delayNum) ? Math.max(15, Math.min(120, Math.round(delayNum))) : 15;

  return {
    valid: errors.length === 0,
    parsed,
    clampedDelay,
    errors,
  };
}

export default function RfidIngestConsolePanel({
  venueId,
  origin = '',
  selectedTableId = null,
  onNotify,
}) {
  const [payloadText, setPayloadText] = useState(() => buildSamplePayload(venueId, selectedTableId));
  const [testIngestKey, setTestIngestKey] = useState('');
  const [schemaReport, setSchemaReport] = useState(null);
  const [liveResult, setLiveResult] = useState(null);
  const [liveError, setLiveError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const endpointUrl = useMemo(() => {
    const base = origin || (typeof window !== 'undefined' ? window.location.origin : '');
    return `${base}/api/commander/public/rfid-hand-ingest`;
  }, [origin]);

  if (!venueId) return null;

  const handleLocalCheck = () => {
    setLiveError('');
    setLiveResult(null);
    const check = validateRfidPayloadSchema(payloadText, venueId);
    setSchemaReport(check);
  };

  const handleValidateLive = async () => {
    if (submitting) return;
    const check = validateRfidPayloadSchema(payloadText, venueId);
    setSchemaReport(check);
    setLiveResult(null);
    setLiveError('');
    if (!check.valid || !check.parsed) {
      return;
    }

    setSubmitting(true);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (testIngestKey.trim()) {
        headers['x-rfid-ingest-key'] = testIngestKey.trim();
      }
      const res = await commanderFetch('/api/commander/public/rfid-hand-ingest', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...check.parsed,
          venue_id: Number(venueId),
        }),
      });
      const json = await readJson(res);
      setTestIngestKey('');
      if (apiFailed(res, json)) {
        setLiveError(apiError(res, json, 'RFID Hand Ingest Validation'));
        return;
      }
      const data = apiData(json);
      setLiveResult(data);
      onNotify?.({
        type: 'success',
        text: `RFID Payload Ingested Under ${data.delay_minutes || 15}m Hole-Card Embargo`,
      });
    } catch {
      setTestIngestKey('');
      setLiveError('Network Error Contacting RFID Hand Ingest Endpoint');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SatinPanel
      as="section"
      depth="raised"
      data-testid="rfid-ingest-console-panel"
      className="p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <Radio className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
            PokerGFX / RFID Hand Ingest Setup &amp; Embargo Console
          </h2>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            Verify PokerGFX Reader Webhooks, Constant-Time Key Headers, And Server-Enforced 15-To-120 Minute Hole-Card Broadcast Embargo.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[#102238] border border-[#1E3A5F] text-[#F2F7FF]">
          <Clock className="w-3.5 h-3.5 text-[#0C55C0]" aria-hidden="true" />
          Minimum 15m Anti-Cheating Embargo
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        <SatinPanel depth="inset" className="p-3.5 space-y-2">
          <div className="font-bold text-[#F2F7FF]">Webhook Endpoint URL (POST)</div>
          <code className="block font-mono text-[#F2F7FF] break-all">{endpointUrl}</code>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={async () => {
              const ok = await copyText(endpointUrl);
              onNotify?.({
                type: ok ? 'success' : 'error',
                text: ok ? 'RFID Ingest URL Copied' : 'Could Not Copy URL',
              });
            }}
            className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
            Copy Ingest Endpoint
          </SatinButton>
        </SatinPanel>

        <SatinPanel depth="inset" className="p-3.5 space-y-1.5">
          <div className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
            Authentication &amp; Embargo Contract
          </div>
          <p className="text-[#BDD0E2]">
            Header 1: <code className="font-mono text-[#F2F7FF]">X-RFID-Ingest-Key: [minted-venue-rfid-key]</code> (SHA-256 Timing-Safe Match)
          </p>
          <p className="text-[#BDD0E2]">
            Header 2: <code className="font-mono text-[#F2F7FF]">Authorization: Bearer [games:write-api-key]</code>
          </p>
          <p className="text-[#BDD0E2]">
            Hole Cards Stay Locked Behind <code className="font-mono text-[#F2F7FF]">embargo_until</code> For At Least 15 Minutes (Up To 120 Minutes).
          </p>
        </SatinPanel>
      </div>

      <div className="space-y-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="rfid-test-payload" className="font-bold text-[#F2F7FF]">
            Interactive PokerGFX / RFID Hand JSON Payload
          </label>
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={() => {
              setPayloadText(buildSamplePayload(venueId, selectedTableId));
              setSchemaReport(null);
              setLiveResult(null);
              setLiveError('');
            }}
            className="min-h-[44px] px-3 text-xs font-semibold"
          >
            Reset Sample JSON
          </SatinButton>
        </div>

        <SatinTextarea
          id="rfid-test-payload"
          rows={8}
          value={payloadText}
          onChange={(e) => setPayloadText(e.target.value)}
          data-testid="rfid-payload-textarea"
          className="w-full px-3 py-2 text-xs font-mono"
        />

        <div className="flex flex-wrap items-center gap-2">
          <SatinInput
            type="password"
            autoComplete="off"
            value={testIngestKey}
            onChange={(e) => setTestIngestKey(e.target.value)}
            placeholder="Optional X-RFID-Ingest-Key To Verify Reader Auth (Leave Blank To Use Staff Session)"
            aria-label="Optional X-RFID-Ingest-Key Header"
            className="flex-1 min-w-[240px] min-h-[44px] px-3 py-2 text-xs font-mono"
          />
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={submitting}
            onClick={handleLocalCheck}
            data-testid="rfid-local-schema-btn"
            className="min-h-[44px] px-3.5 text-xs font-semibold"
          >
            Check Schema Locally
          </SatinButton>
          <SatinButton
            variant="primary"
            size="sm"
            disabled={submitting}
            onClick={handleValidateLive}
            data-testid="rfid-validate-live-btn"
            className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Play className="w-4 h-4" aria-hidden="true" />}
            Validate RFID Payload
          </SatinButton>
        </div>
      </div>

      {schemaReport && !schemaReport.valid && (
        <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-xs text-[#F2F7FF] space-y-1">
          <div className="font-bold text-[#EF4444] flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4" aria-hidden="true" />
            Payload Schema Validation Failed
          </div>
          <ul className="list-disc pl-4 text-[#BDD0E2]">
            {schemaReport.errors.map((err) => <li key={err}>{err}</li>)}
          </ul>
        </SatinPanel>
      )}

      {schemaReport && schemaReport.valid && !liveResult && !liveError && (
        <SatinPanel depth="inset" role="status" className="p-3 border border-[#1054AE] text-xs text-[#F2F7FF] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-[#0C55C0] shrink-0" aria-hidden="true" />
          <span>
            Schema Valid. Effective Hole-Card Broadcast Embargo Will Clamp To At Least {schemaReport.clampedDelay} Minutes.
          </span>
        </SatinPanel>
      )}

      {liveError && (
        <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-xs text-[#F2F7FF] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
          <span>{liveError}</span>
        </SatinPanel>
      )}

      {liveResult && (
        <SatinPanel depth="inset" role="status" data-testid="rfid-live-result" className="p-3.5 border border-[#1054AE] text-xs space-y-1.5">
          <div className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
            RFID Hand Ingest Verified &amp; Time-Locked
          </div>
          <div className="text-[#BDD0E2]">
            Hand Record ID: <code className="font-mono text-[#F2F7FF]">{liveResult.hand?.id || 'Recorded'}</code>
            {' | '}Embargo Delay: <strong className="text-[#F2F7FF]">{liveResult.delay_minutes}m</strong>
          </div>
          <div className="text-[#BDD0E2]">
            Hole-Card Embargo Until:{' '}
            <span className="font-mono text-[#F2F7FF]">
              {liveResult.embargo_until ? new Date(liveResult.embargo_until).toLocaleString('en-US') : 'Active'}
            </span>
          </div>
        </SatinPanel>
      )}
    </SatinPanel>
  );
}
