/**
 * 1-Click Competitor Switchover Wizard (Phase 3 - Item #1)
 * /commander/switchover
 *
 * Full-room migration console for PokerAtlas / TableCaptain, Bravo Poker Live,
 * CasinoTrack, and Commander CSV/JSON exports with deterministic vendor auto-detection,
 * dry-run preview metrics, mandatory active ban / self-exclusion safety carry-over,
 * opening comp/time balances, blind-structure template import, and idempotent 1-click Commit.
 */
import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import {
  Upload,
  ShieldAlert,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  FileSpreadsheet,
  RefreshCw,
  Loader2,
  ArrowRight,
  Layers,
} from 'lucide-react';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace from '../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../src/components/commander/shared/PageBar';
import { SatinPanel, SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffData, getStaffSession, getToken } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../src/lib/commander/apiShape';
import { detectCompetitorExportFormat } from '../../src/lib/commander/competitorSwitchover';

const FORMAT_LABELS = {
  pokeratlas: 'PokerAtlas / TableCaptain',
  bravo: 'Bravo Poker Live / Genesis',
  casinotrack: 'CasinoTrack Room Export',
  commander_csv: 'Commander Standard CSV / JSON',
};

function fmtUsd(val) {
  const n = asNumber(val, 0);
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function makeBatchIdempotencyKey(venueId) {
  const rand = Math.random().toString(36).slice(2, 12);
  return `switchover-${venueId || 'v'}-${Date.now()}-${rand}`;
}

export default function CompetitorSwitchoverPage() {
  useEffect(() => { busEmit.sessionStart('commander-competitor-switchover'); }, []);
  const router = useRouter();
  const fileInputRef = useRef(null);

  const [venueId, setVenueId] = useState(null);
  const [authorized, setAuthorized] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);

  const [rawPayloadText, setRawPayloadText] = useState('');
  const [fileName, setFileName] = useState('');
  const [detectedFormat, setDetectedFormat] = useState('commander_csv');
  const [onDuplicate, setOnDuplicate] = useState('skip');

  const [previewLoading, setPreviewLoading] = useState(false);
  const [commitLoading, setCommitLoading] = useState(false);
  const [previewResult, setPreviewResult] = useState(null);
  const [commitReceipt, setCommitReceipt] = useState(null);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    try {
      if (!getToken() && !getStaffSession()) {
        router.replace('/commander/login');
        return;
      }
      const staff = getStaffData();
      const role = String(staff?.role || '').toLowerCase();
      if (staff?.venue_id) setVenueId(staff.venue_id);
      setAuthorized(['owner', 'manager', 'admin'].includes(role));
      setAuthChecked(true);
    } catch {
      router.replace('/commander/login');
    }
  }, [router]);

  const handlePayloadTextChange = (nextText) => {
    setRawPayloadText(nextText);
    setPreviewResult(null);
    setCommitReceipt(null);
    setErrorMsg('');
    if (nextText.trim()) {
      setDetectedFormat(detectCompetitorExportFormat(nextText));
    } else {
      setDetectedFormat('commander_csv');
    }
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = (evt) => {
      const text = String(evt.target?.result || '');
      handlePayloadTextChange(text);
    };
    reader.onerror = () => {
      setErrorMsg('Could Not Read Selected Switchover File');
    };
    reader.readAsText(file);
  };

  const buildRequestBody = (mode) => {
    const trimmed = rawPayloadText.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return {
          venue_id: venueId,
          mode,
          on_duplicate: onDuplicate,
          rows: parsed,
        };
      }
      return {
        ...parsed,
        venue_id: venueId,
        mode,
        on_duplicate: onDuplicate,
      };
    }
    return {
      venue_id: venueId,
      mode,
      on_duplicate: onDuplicate,
      csv: trimmed,
    };
  };

  const handleRunDryRun = async () => {
    if (!rawPayloadText.trim() || previewLoading) return;
    setPreviewLoading(true);
    setErrorMsg('');
    setCommitReceipt(null);
    try {
      let body;
      try {
        body = buildRequestBody('dry_run');
      } catch {
        setErrorMsg('Invalid JSON Syntax In Switchover Payload');
        setPreviewLoading(false);
        return;
      }

      const res = await commanderFetch('/api/commander/switchover/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setPreviewResult(null);
        setErrorMsg(apiError(res, json, 'Switchover Dry-Run Preview'));
        return;
      }
      const data = asObject(apiData(json));
      setPreviewResult(data);
      if (data.detected_format) setDetectedFormat(data.detected_format);
      setIdempotencyKey(makeBatchIdempotencyKey(venueId));
    } catch {
      setErrorMsg('Network Error Running Switchover Dry-Run Preview');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleCommitSwitchover = async () => {
    if (!previewResult || commitLoading) return;
    setCommitLoading(true);
    setErrorMsg('');
    try {
      const body = buildRequestBody('commit');
      const activeIdemKey = idempotencyKey || makeBatchIdempotencyKey(venueId);
      const res = await commanderFetch('/api/commander/switchover/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': activeIdemKey,
        },
        body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Switchover Commit'));
        return;
      }
      setCommitReceipt(asObject(apiData(json)));
    } catch {
      setErrorMsg('Network Error Committing Switchover Batch');
    } finally {
      setCommitLoading(false);
    }
  };

  const loadSamplePokerAtlasExport = () => {
    const sample = [
      'pa_player_id,first_name,last_name,phone,email,pa_status,comp_dollars,prepaid_time_minutes,club_expire_date,notes',
      'PA-9001,Jordan,Taylor,512-555-0141,jordan@example.com,Active,42.50,180,2027-06-30,Regular 2/5 NLH',
      'PA-9002,Casey,Morgan,512-555-0188,casey@example.com,Self-Excluded,0.00,0,2026-12-31,Voluntary Responsible Gaming Exclusion',
      'PA-9003,Devon,Brooks,512-555-0199,devon@example.com,86d,10.00,0,2026-10-01,House Ban Carried Over',
    ].join('\n');
    setFileName('pokeratlas-sample-export.csv');
    handlePayloadTextChange(sample);
  };

  const summary = asObject(previewResult?.summary);
  const previewMembers = asArray(previewResult?.preview_members);
  const exclusionsPreview = asArray(previewResult?.self_exclusions_preview);
  const templatesPreview = asArray(previewResult?.blind_templates_preview);

  return (
    <CommanderLayout title="1-Click Switchover Wizard | Commander" backHref="/commander/member-import">
      <CobaltWorkspace section="reports">
        <SEOHead
          title="Commander - 1-Click Competitor Switchover"
          description="1-Click PokerAtlas, Bravo Poker Live, And CasinoTrack Room Switchover Wizard."
          noindex={true}
        />
        <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
          <PageBar
            title="1-Click Competitor Switchover Wizard"
            summary="Migrate Full Member Rosters, Comp &amp; Card-Time Opening Balances, Tournament Blind Structures, And Mandatory Active Bans / Self-Exclusions From PokerAtlas, Bravo, Or CasinoTrack."
            status={FORMAT_LABELS[detectedFormat] || 'Auto-Detect Ready'}
            className="bg-[#0D192E] border-b border-[#1E3A5F] px-4 py-2"
          >
            <div className="flex flex-wrap items-center gap-2 ml-auto">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={loadSamplePokerAtlasExport}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <FileSpreadsheet className="w-4 h-4" />
                Load Sample Export
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => router.push('/commander/member-import')}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                Column-Map CSV Importer
              </SatinButton>
            </div>
          </PageBar>

          <div className="max-w-6xl mx-auto px-4 py-5 space-y-5">
            {!authChecked ? (
              <SatinPanel depth="raised" className="py-16 flex items-center justify-center gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
                <span className="text-sm text-[#BDD0E2]">Verifying Switchover Authority...</span>
              </SatinPanel>
            ) : !authorized ? (
              <SatinPanel depth="inset" className="p-8 text-center space-y-2 border border-[#EF4444]">
                <ShieldAlert className="w-10 h-10 text-[#EF4444] mx-auto" />
                <h2 className="text-base font-bold text-[#F2F7FF]">Manager Or Owner Authority Required</h2>
                <p className="text-xs text-[#BDD0E2]">
                  Full-Room Competitor Switchover Modifies Member Balances And Compliance Exclusions.
                </p>
              </SatinPanel>
            ) : (
              <>
                {errorMsg && (
                  <SatinPanel depth="inset" className="p-3.5 border border-[#EF4444] flex items-center justify-between gap-3">
                    <span className="text-xs text-[#F2F7FF] flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
                      {errorMsg}
                    </span>
                    <SatinButton
                      variant="ghost"
                      size="sm"
                      onClick={() => setErrorMsg('')}
                      className="min-h-[44px] px-3 text-xs"
                    >
                      Dismiss
                    </SatinButton>
                  </SatinPanel>
                )}

                {/* Step 1: Load or Paste Competitor Export */}
                <SatinPanel depth="raised" className="p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-[#F2F7FF]">1. Load Competitor CSV Or JSON Bundle</h2>
                      <p className="text-xs text-[#BDD0E2]">
                        Auto-Detects PokerAtlas, TableCaptain, Bravo Poker Live, CasinoTrack, Or Standard Commander CSV/JSON.
                      </p>
                    </div>
                    <span
                      data-testid="switchover-detected-badge"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold bg-[#102238] border border-[#0C55C0] text-[#F2F7FF]"
                    >
                      <Layers className="w-3.5 h-3.5 text-[#0C55C0]" />
                      Detected: {FORMAT_LABELS[detectedFormat] || detectedFormat}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv,.json,.txt,text/csv,application/json"
                      className="hidden"
                      onChange={handleFileChange}
                    />
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-2"
                    >
                      <Upload className="w-4 h-4" />
                      {fileName ? `Loaded: ${fileName}` : 'Upload CSV / JSON Export File'}
                    </SatinButton>

                    <div className="flex items-center gap-2 ml-auto">
                      <span className="text-xs text-[#BDD0E2] font-semibold">Duplicate Policy:</span>
                      <SatinChip
                        selected={onDuplicate === 'skip'}
                        onClick={() => { setOnDuplicate('skip'); setPreviewResult(null); }}
                        className="min-h-[44px] px-3 text-xs font-semibold"
                      >
                        Skip Existing (Preserve Bans)
                      </SatinChip>
                      <SatinChip
                        selected={onDuplicate === 'update'}
                        onClick={() => { setOnDuplicate('update'); setPreviewResult(null); }}
                        className="min-h-[44px] px-3 text-xs font-semibold"
                      >
                        Update Balances &amp; Tiers
                      </SatinChip>
                    </div>
                  </div>

                  <textarea
                    value={rawPayloadText}
                    onChange={(e) => handlePayloadTextChange(e.target.value)}
                    rows={7}
                    aria-label="Competitor Switchover CSV Or JSON Payload"
                    placeholder="Paste PokerAtlas, Bravo Poker Live, Or CasinoTrack CSV Rows Or JSON Export Bundle Here..."
                    className="w-full p-3 rounded-xl bg-[#040D18] border border-[#1E3A5F] text-xs font-mono text-[#F2F7FF] placeholder-[#BDD0E2]/60 focus:outline-none focus:border-[#0C55C0]"
                  />

                  <div className="flex flex-wrap items-center justify-end gap-3">
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      disabled={!rawPayloadText.trim() || previewLoading}
                      onClick={() => {
                        setRawPayloadText('');
                        setFileName('');
                        setPreviewResult(null);
                        setCommitReceipt(null);
                        setErrorMsg('');
                      }}
                      className="min-h-[44px] px-4 text-xs font-semibold"
                    >
                      Clear Payload
                    </SatinButton>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={!rawPayloadText.trim() || previewLoading}
                      onClick={handleRunDryRun}
                      data-testid="switchover-dry-run-btn"
                      className="min-h-[44px] px-5 text-xs font-semibold flex items-center gap-2"
                    >
                      {previewLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                      {previewLoading ? 'Analyzing Export...' : 'Run Dry-Run Safety Preview'}
                    </SatinButton>
                  </div>
                </SatinPanel>

                {/* Step 2: Dry-Run Preview Metrics & Excluded-Patron Safety Count */}
                {previewResult && (
                  <SatinPanel depth="raised" className="p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-base font-bold text-[#F2F7FF]">2. Dry-Run Reconciliation &amp; Compliance Safety Preview</h2>
                        <p className="text-xs text-[#BDD0E2]">
                          Verify Opening Balances And Mandatory Self-Exclusion / House-Ban Carry-Overs Before Committing.
                        </p>
                      </div>
                      <span
                        data-testid="switchover-excluded-safety-badge"
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border ${
                          asNumber(summary.restricted_patrons_total, 0) > 0
                            ? 'bg-[#0D192E] border-[#EF4444] text-[#EF4444]'
                            : 'bg-[#102238] border-[#0C55C0] text-[#F2F7FF]'
                        }`}
                      >
                        <ShieldCheck className="w-4 h-4" />
                        {asNumber(summary.restricted_patrons_total, 0)} Restricted Patron(s) Locked From Active Play
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                      <SwitchoverMetric label="Valid Members" value={String(asNumber(summary.valid_members, 0))} sub={`${asNumber(summary.new_members, 0)} New`} />
                      <SwitchoverMetric label="Active Patrons" value={String(asNumber(summary.active_patrons, 0))} sub={`${asNumber(summary.duplicate_rows_reconciled, 0)} Duplicates`} />
                      <SwitchoverMetric
                        label="Self-Excluded Locked"
                        value={String(asNumber(summary.self_excluded_patrons_preserved, 0))}
                        sub="Never Imported Active"
                        alert={asNumber(summary.self_excluded_patrons_preserved, 0) > 0}
                      />
                      <SwitchoverMetric
                        label="House Bans Locked"
                        value={String(asNumber(summary.banned_patrons_preserved, 0))}
                        sub="86d / Trespassed"
                        alert={asNumber(summary.banned_patrons_preserved, 0) > 0}
                      />
                      <SwitchoverMetric label="Opening Comps" value={fmtUsd(summary.opening_comp_total_dollars)} sub="Carried Balance" />
                      <SwitchoverMetric
                        label="Opening Time / Blinds"
                        value={`${asNumber(summary.opening_time_total_minutes, 0)}m`}
                        sub={`${asNumber(summary.blind_templates_detected, 0)} Blind Template(s)`}
                      />
                    </div>

                    {exclusionsPreview.length > 0 && (
                      <SatinPanel depth="inset" className="p-3.5 space-y-2 border border-[#EF4444]">
                        <div className="text-xs font-bold text-[#EF4444] flex items-center gap-1.5">
                          <ShieldAlert className="w-4 h-4" />
                          Mandatory Self-Exclusion Carry-Over Records ({exclusionsPreview.length})
                        </div>
                        <div className="space-y-1.5">
                          {exclusionsPreview.map((ex, idx) => (
                            <div key={`${ex.member_number}-${idx}`} className="flex flex-wrap items-center justify-between text-xs py-1 border-b border-[#1E3A5F] last:border-b-0">
                              <span className="font-semibold text-[#F2F7FF]">{ex.patron_name} ({ex.member_number})</span>
                              <span className="text-[#BDD0E2]">{ex.reason}</span>
                            </div>
                          ))}
                        </div>
                      </SatinPanel>
                    )}

                    {previewMembers.length > 0 && (
                      <div className="space-y-2">
                        <div className="text-xs font-bold text-[#BDD0E2]">Patron Roster Sample (First {previewMembers.length})</div>
                        <div className="space-y-1.5">
                          {previewMembers.slice(0, 8).map((m) => (
                            <SatinPanel key={m.member_number} depth="row" className="p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div>
                                <span className="font-bold text-[#F2F7FF]">{m.first_name} {m.last_name}</span>
                                <span className="text-[#BDD0E2] ml-2">#{m.member_number} · Tier: {m.membership_tier}</span>
                              </div>
                              <div className="flex items-center gap-3">
                                <span className="text-[#BDD0E2]">Comps {fmtUsd(m.comp_balance)} · Time {asNumber(m.time_balance_minutes, 0)}m</span>
                                <span
                                  className={`px-2 py-0.5 rounded font-bold uppercase ${
                                    m.membership_status === 'self_excluded' || m.membership_status === 'banned'
                                      ? 'bg-[#0D192E] border border-[#EF4444] text-[#EF4444]'
                                      : 'bg-[#102238] border border-[#0C55C0] text-[#F2F7FF]'
                                  }`}
                                >
                                  {m.membership_status}
                                </span>
                              </div>
                            </SatinPanel>
                          ))}
                        </div>
                      </div>
                    )}

                    {templatesPreview.length > 0 && (
                      <div className="text-xs text-[#BDD0E2]">
                        Tournament Blind Templates Ready: {templatesPreview.map((t) => t.name).join(', ')}
                      </div>
                    )}

                    {!commitReceipt ? (
                      <div className="flex justify-end pt-2">
                        <SatinButton
                          variant="primary"
                          size="sm"
                          disabled={commitLoading}
                          onClick={handleCommitSwitchover}
                          data-testid="switchover-commit-btn"
                          className="min-h-[44px] px-6 text-xs font-bold flex items-center gap-2"
                        >
                          {commitLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                          {commitLoading ? 'Committing Room Switchover...' : '1-Click Commit Room Switchover'}
                        </SatinButton>
                      </div>
                    ) : (
                      <SatinPanel depth="inset" className="p-4 border border-[#0C55C0] flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="text-sm font-bold text-[#F2F7FF] flex items-center gap-2">
                            <CheckCircle2 className="w-5 h-5 text-[#0C55C0]" />
                            Room Switchover Committed ({commitReceipt.imported_members} Imported, {commitReceipt.updated_members} Updated)
                          </div>
                          <p className="text-xs text-[#BDD0E2]">
                            Preserved {asNumber(commitReceipt.self_excluded_patrons_preserved, 0)} Self-Exclusions And {asNumber(commitReceipt.banned_patrons_preserved, 0)} House Bans · {asNumber(commitReceipt.templates_created, 0)} Tournament Template(s) Saved.
                          </p>
                        </div>
                        <SatinButton
                          variant="primary"
                          size="sm"
                          onClick={() => router.push('/commander/members')}
                          className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
                        >
                          Open Member Roster
                          <ArrowRight className="w-4 h-4" />
                        </SatinButton>
                      </SatinPanel>
                    )}
                  </SatinPanel>
                )}
              </>
            )}
          </div>
        </main>
      </CobaltWorkspace>
    </CommanderLayout>
  );
}

function SwitchoverMetric({ label, value, sub, alert = false }) {
  return (
    <SatinPanel depth="inset" className="p-3 space-y-1">
      <div className="text-[11px] font-semibold text-[#BDD0E2]">{label}</div>
      <div className={`text-xl font-extrabold ${alert ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>{value}</div>
      <div className="text-[11px] text-[#BDD0E2] truncate">{sub}</div>
    </SatinPanel>
  );
}
