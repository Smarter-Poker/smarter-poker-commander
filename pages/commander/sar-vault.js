/**
 * Confidential FinCEN SAR (Form 111) 30-Day Case Vault & OFAC $10,000+ Screener
 * (Phase 3 - Item #23)
 * /commander/sar-vault
 *
 * Statutory Isolation (31 U.S.C. 5318(g)(2) & 31 CFR 1021.320):
 *  - Strictly restricted to `owner`, `manager`, and `admin` roles ("No-Tipping-Off").
 *  - 30-calendar-day statutory filing countdown tracker (`due_soon` <= 5d, `overdue` < 0).
 *  - Live $10,000+ OFAC SDN Watchlist payout screener.
 *  - Surveillance NVR bookmark linker, confidential SAR narrative dossier, and FinCEN BSA Tracking ID recorder.
 */
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import {
  ShieldAlert,
  ShieldCheck,
  Lock,
  Search,
  Clock,
  FileText,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Loader2,
  Video,
} from 'lucide-react';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace from '../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinPanel, SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffData, getStaffSession, getToken } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../src/lib/commander/apiShape';
import {
  SAR_ACTIVITY_CATEGORIES,
  isSarAuthorizedStaff,
} from '../../src/lib/commander/fincenSarAndOfac';

const CATEGORY_LABELS = {
  structuring: 'Structuring / Split Under $10K',
  chip_dumping: 'Chip Dumping / Collusion Transfer',
  counterfeit_currency: 'Counterfeit Currency At Cage',
  identity_fraud: 'Synthetic / Altered ID Or Tax Fraud',
  minimal_play_cashout: 'Minimal-Play Buy-In & Cash-Out Wash',
  third_party_funding: 'Unverified Third-Party Funding',
  ofac_match: 'OFAC SDN Watchlist Match',
  other_suspicious: 'Other Suspicious Gaming Activity',
};

function fmtCentsUsd(cents) {
  const dollars = asNumber(cents, 0) / 100;
  return `$${dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function ConfidentialSarVaultPage() {
  useEffect(() => { busEmit.sessionStart('commander-confidential-sar-vault'); }, []);
  const router = useRouter();

  const [venueId, setVenueId] = useState(null);
  const [authorized, setAuthorized] = useState(false);
  const [authReady, setAuthReady] = useState(false);

  const [vaultData, setVaultData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [filterStatus, setFilterStatus] = useState('all');

  // OFAC $10,000+ High-Payout Screener State
  const [ofacName, setOfacName] = useState('');
  const [ofacDob, setOfacDob] = useState('');
  const [ofacAmountUsd, setOfacAmountUsd] = useState('10000');
  const [ofacLoading, setOfacLoading] = useState(false);
  const [ofacResult, setOfacResult] = useState(null);

  // Confidential SAR Dossier Builder State
  const [subjectName, setSubjectName] = useState('');
  const [activityCategory, setActivityCategory] = useState('structuring');
  const [suspiciousAmountUsd, setSuspiciousAmountUsd] = useState('');
  const [nvrBookmarksText, setNvrBookmarksText] = useState('');
  const [narrative, setNarrative] = useState('');
  const [creatingCase, setCreatingCase] = useState(false);

  // Inline BSA Tracking ID Recorder
  const [bsaDraftByCaseId, setBsaDraftByCaseId] = useState({});
  const [updatingCaseId, setUpdatingCaseId] = useState(null);

  useEffect(() => {
    try {
      if (!getToken() && !getStaffSession()) {
        router.replace('/commander/login');
        return;
      }
      const staff = getStaffData();
      const ok = isSarAuthorizedStaff(staff);
      if (staff?.venue_id) setVenueId(staff.venue_id);
      setAuthorized(ok);
      setAuthReady(true);
      if (!ok) setLoading(false);
    } catch {
      router.replace('/commander/login');
    }
  }, [router]);

  const fetchVault = useCallback(async (signal = undefined) => {
    if (!authorized) return;
    setLoading(true);
    setActionError('');
    try {
      const qs = venueId ? `?venue_id=${encodeURIComponent(venueId)}` : '';
      const res = await commanderFetch(`/api/commander/compliance/sar-vault${qs}`, signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setVaultData(null);
        setLoadError(apiError(res, json, 'Confidential FinCEN SAR Vault'));
        return;
      }
      setVaultData(asObject(apiData(json)));
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setVaultData(null);
      setLoadError('Could Not Load Confidential FinCEN SAR Case Vault');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [authorized, venueId]);

  useEffect(() => {
    if (!authReady || !authorized) return undefined;
    const ctrl = new AbortController();
    fetchVault(ctrl.signal);
    return () => ctrl.abort();
  }, [authReady, authorized, fetchVault]);

  const handleRunOfacScreen = async (e) => {
    e.preventDefault();
    if (!ofacName.trim() || ofacLoading) return;
    setOfacLoading(true);
    setActionError('');
    try {
      const res = await commanderFetch('/api/commander/compliance/sar-vault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'ofac_screen',
          full_name: ofacName.trim(),
          date_of_birth: ofacDob.trim() || null,
          amount_dollars: Number(ofacAmountUsd) || 0,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setActionError(apiError(res, json, 'OFAC Payout Screening'));
        return;
      }
      setOfacResult(asObject(apiData(json)));
    } catch {
      setActionError('Network Error Running OFAC SDN Watchlist Check');
    } finally {
      setOfacLoading(false);
    }
  };

  const handleCreateSarCase = async (e) => {
    e.preventDefault();
    if (!subjectName.trim() || creatingCase) return;
    setCreatingCase(true);
    setActionError('');
    try {
      const bookmarks = nvrBookmarksText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await commanderFetch('/api/commander/compliance/sar-vault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'create_case',
          subject_name: subjectName.trim(),
          activity_category: activityCategory,
          suspicious_amount_dollars: Number(suspiciousAmountUsd) || 0,
          nvr_bookmark_ids: bookmarks,
          narrative: narrative.trim(),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setActionError(apiError(res, json, 'Create SAR Case'));
        return;
      }
      setSubjectName('');
      setSuspiciousAmountUsd('');
      setNvrBookmarksText('');
      setNarrative('');
      await fetchVault();
    } catch {
      setActionError('Network Error Creating Confidential SAR Case');
    } finally {
      setCreatingCase(false);
    }
  };

  const handleRecordBsaTracking = async (caseRow) => {
    const bsaId = String(bsaDraftByCaseId[caseRow.id] || '').trim();
    if (!bsaId || updatingCaseId) return;
    setUpdatingCaseId(caseRow.id);
    setActionError('');
    try {
      const res = await commanderFetch('/api/commander/compliance/sar-vault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'record_bsa_tracking',
          case_id: caseRow.id,
          bsa_tracking_id: bsaId,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setActionError(apiError(res, json, 'Record BSA Tracking ID'));
        return;
      }
      setBsaDraftByCaseId((prev) => ({ ...prev, [caseRow.id]: '' }));
      await fetchVault();
    } catch {
      setActionError('Network Error Recording FinCEN BSA Tracking ID');
    } finally {
      setUpdatingCaseId(null);
    }
  };

  const handleTransitionStatus = async (caseRow, nextStatus) => {
    if (updatingCaseId) return;
    setUpdatingCaseId(caseRow.id);
    setActionError('');
    try {
      const res = await commanderFetch('/api/commander/compliance/sar-vault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'update_case',
          case_id: caseRow.id,
          status: nextStatus,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setActionError(apiError(res, json, 'Update SAR Case Status'));
        return;
      }
      await fetchVault();
    } catch {
      setActionError('Network Error Updating SAR Case Status');
    } finally {
      setUpdatingCaseId(null);
    }
  };

  const summary = asObject(vaultData?.summary);
  const allCases = asArray(vaultData?.cases);
  const filteredCases = allCases.filter((c) => {
    if (filterStatus === 'open') return c.status === 'investigating' || c.status === 'ready_to_file';
    if (filterStatus === 'urgent') return Boolean(c.due_soon || c.overdue);
    if (filterStatus === 'filed') return c.status === 'filed';
    return true;
  });

  return (
    <CommanderLayout title="Confidential SAR Vault | Commander" backHref="/commander/reports/loss-prevention">
      <CobaltWorkspace section="reports">
        <SEOHead
          title="Commander - Confidential FinCEN SAR Vault"
          description="Federal 31 U.S.C. 5318(g)(2) Confidential FinCEN Form 111 SAR 30-Day Case Vault & OFAC Screener."
          noindex={true}
        />
        <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
          <PageBar
            title="Confidential FinCEN SAR (Form 111) Vault &amp; OFAC Screener"
            summary="31 U.S.C. 5318(g)(2) No-Tipping-Off Isolated Dossier Vault, 31 CFR 1021.320 30-Day Statutory Filing Countdown, And $10,000+ OFAC Sanctions Screening."
            status="Strict Owner / Compliance Isolation"
            className="bg-[#0D192E] border-b border-[#1E3A5F] px-4 py-2"
          >
            <div className="flex flex-wrap items-center gap-2 ml-auto">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => router.push('/commander/reports/loss-prevention')}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                Title 31 Loss-Prevention Radar
              </SatinButton>
              {authorized && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => fetchVault()}
                  disabled={loading}
                  aria-label="Refresh Confidential SAR Vault"
                  className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
                >
                  <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
                </SatinButton>
              )}
            </div>
          </PageBar>

          <div className="max-w-7xl mx-auto px-4 py-5 space-y-5">
            {!authReady ? (
              <SatinPanel depth="raised" className="py-16 flex items-center justify-center gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
                <span className="text-sm text-[#BDD0E2]">Verifying Federal SAR Clearance...</span>
              </SatinPanel>
            ) : !authorized ? (
              <SatinPanel
                depth="inset"
                data-testid="sar-vault-denied-panel"
                className="p-8 text-center space-y-2 border border-[#EF4444]"
              >
                <Lock className="w-10 h-10 text-[#EF4444] mx-auto" />
                <h2 className="text-base font-bold text-[#F2F7FF]">
                  Restricted Under 31 U.S.C. 5318(g)(2) - Compliance &amp; Club Owner Only
                </h2>
                <p className="text-xs text-[#BDD0E2]">
                  Frontline Cage, Floor, Brush, Dealer, And Security Sessions Are Strictly Isolated From SAR Records.
                </p>
              </SatinPanel>
            ) : (
              <>
                {/* Statutory No-Tipping-Off Banner */}
                <SatinPanel depth="inset" className="p-3.5 border border-[#0C55C0] flex items-center gap-3 text-xs">
                  <Lock className="w-4 h-4 text-[#0C55C0] shrink-0" />
                  <span className="text-[#BDD0E2]">
                    <strong className="text-[#F2F7FF]">Federal Confidentiality Notice (31 U.S.C. 5318(g)(2)):</strong>
                    {' '}Never Disclose A SAR Investigation Or Filing To Any Patron Or Frontline Employee. Cases Remain Invisible On Floor Activity Feeds.
                  </span>
                </SatinPanel>

                {actionError && (
                  <SatinPanel depth="inset" className="p-3.5 border border-[#EF4444] flex items-center justify-between gap-3">
                    <span className="text-xs text-[#F2F7FF] flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
                      {actionError}
                    </span>
                    <SatinButton
                      variant="ghost"
                      size="sm"
                      onClick={() => setActionError('')}
                      className="min-h-[44px] px-3 text-xs"
                    >
                      Dismiss
                    </SatinButton>
                  </SatinPanel>
                )}

                {loading ? (
                  <SatinPanel depth="raised" className="py-14 flex items-center justify-center gap-2">
                    <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
                    <span className="text-sm text-[#BDD0E2]">Loading Confidential 30-Day SAR Case Vault...</span>
                  </SatinPanel>
                ) : loadError ? (
                  <LoadError message={loadError} onRetry={() => fetchVault()} />
                ) : (
                  <>
                    {/* 30-Day Statutory Countdown KPI Cards */}
                    <section aria-label="SAR Vault Summary" className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                      <SarMetric label="Total SAR Cases" value={String(asNumber(summary.total_cases, 0))} sub="Form 111 Dossiers" />
                      <SarMetric label="Open Investigating" value={String(asNumber(summary.open_investigating, 0))} sub="Active 30-Day Clock" />
                      <SarMetric
                        label="Due Soon (<= 5d)"
                        value={String(asNumber(summary.due_soon_count, 0))}
                        sub="31 CFR 1021.320"
                        alert={asNumber(summary.due_soon_count, 0) > 0}
                      />
                      <SarMetric
                        label="Overdue (> 30d)"
                        value={String(asNumber(summary.overdue_count, 0))}
                        sub="Immediate BSA E-File"
                        alert={asNumber(summary.overdue_count, 0) > 0}
                      />
                      <SarMetric label="Filed With FinCEN" value={String(asNumber(summary.filed_count, 0))} sub="BSA Tracking Logged" />
                    </section>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {/* 1. OFAC $10,000+ High-Payout Sanctions Screener */}
                      <SatinPanel depth="raised" className="p-4 space-y-3">
                        <div>
                          <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
                            <Search className="w-4 h-4 text-[#0C55C0]" />
                            OFAC SDN $10,000+ High-Payout Screener
                          </h2>
                          <p className="text-xs text-[#BDD0E2]">
                            Token-Sort, Phonetic Soundex, And Edit-Distance Similarity Check Before Releasing $10,000+ Payouts.
                          </p>
                        </div>

                        <form onSubmit={handleRunOfacScreen} className="space-y-3">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <input
                              type="text"
                              value={ofacName}
                              onChange={(e) => setOfacName(e.target.value)}
                              placeholder="Payee Legal Full Name"
                              aria-label="Payee Legal Full Name"
                              className="sm:col-span-2 px-3 py-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF] placeholder-[#BDD0E2]/60 focus:outline-none focus:border-[#0C55C0]"
                            />
                            <input
                              type="number"
                              min="0"
                              step="100"
                              value={ofacAmountUsd}
                              onChange={(e) => setOfacAmountUsd(e.target.value)}
                              placeholder="Amount ($)"
                              aria-label="Payout Amount Dollars"
                              className="px-3 py-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF] placeholder-[#BDD0E2]/60 focus:outline-none focus:border-[#0C55C0]"
                            />
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <input
                              type="text"
                              value={ofacDob}
                              onChange={(e) => setOfacDob(e.target.value)}
                              placeholder="DOB Optional (YYYY-MM-DD)"
                              aria-label="Payee Date Of Birth"
                              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF] placeholder-[#BDD0E2]/60 focus:outline-none focus:border-[#0C55C0]"
                            />
                            <SatinButton
                              type="submit"
                              variant="primary"
                              size="sm"
                              disabled={!ofacName.trim() || ofacLoading}
                              data-testid="sar-ofac-screen-btn"
                              className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
                            >
                              {ofacLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                              Screen Payee Against OFAC
                            </SatinButton>
                          </div>
                        </form>

                        {ofacResult && (
                          <SatinPanel
                            depth="inset"
                            data-testid="sar-ofac-result"
                            className={`p-3 text-xs space-y-1 border ${
                              ofacResult.clear ? 'border-[#0C55C0]' : 'border-[#EF4444]'
                            }`}
                          >
                            <div className={`font-bold flex items-center gap-1.5 ${ofacResult.clear ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                              {ofacResult.clear ? <CheckCircle2 className="w-4 h-4 text-[#0C55C0]" /> : <ShieldAlert className="w-4 h-4 text-[#EF4444]" />}
                              {ofacResult.clear
                                ? `OFAC Clear (Score ${ofacResult.score || 0})`
                                : `Compliance Hold Required - Potential SDN Match (Score ${ofacResult.score})`}
                            </div>
                            {ofacResult.matched_entry && (
                              <div className="text-[#BDD0E2]">
                                Matched SDN Entry: <strong className="text-[#F2F7FF]">{ofacResult.matched_entry.full_name}</strong> ({ofacResult.matched_entry.sdn_id} · {ofacResult.matched_entry.program})
                              </div>
                            )}
                          </SatinPanel>
                        )}
                      </SatinPanel>

                      {/* 2. Confidential SAR Case Builder */}
                      <SatinPanel depth="raised" className="p-4 space-y-3">
                        <div>
                          <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
                            <FileText className="w-4 h-4 text-[#0C55C0]" />
                            Open Confidential SAR (Form 111) Case
                          </h2>
                          <p className="text-xs text-[#BDD0E2]">
                            Automatically Stamps Exact +30 Calendar-Day FinCEN BSA E-Filing Deadline And Links Surveillance NVR Clips.
                          </p>
                        </div>

                        <form onSubmit={handleCreateSarCase} className="space-y-2.5">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              type="text"
                              value={subjectName}
                              onChange={(e) => setSubjectName(e.target.value)}
                              placeholder="Subject Patron Name Or Alias"
                              aria-label="SAR Subject Name"
                              className="px-3 py-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF] placeholder-[#BDD0E2]/60 focus:outline-none focus:border-[#0C55C0]"
                            />
                            <select
                              value={activityCategory}
                              onChange={(e) => setActivityCategory(e.target.value)}
                              aria-label="Suspicious Activity Category"
                              className="px-3 py-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF] focus:outline-none focus:border-[#0C55C0]"
                            >
                              {SAR_ACTIVITY_CATEGORIES.map((cat) => (
                                <option key={cat} value={cat}>
                                  {CATEGORY_LABELS[cat] || cat}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              type="number"
                              min="0"
                              step="1"
                              value={suspiciousAmountUsd}
                              onChange={(e) => setSuspiciousAmountUsd(e.target.value)}
                              placeholder="Suspicious Amount ($)"
                              aria-label="Suspicious Amount Dollars"
                              className="px-3 py-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF] placeholder-[#BDD0E2]/60 focus:outline-none focus:border-[#0C55C0]"
                            />
                            <input
                              type="text"
                              value={nvrBookmarksText}
                              onChange={(e) => setNvrBookmarksText(e.target.value)}
                              placeholder="NVR Bookmark IDs (Comma-Separated)"
                              aria-label="Surveillance NVR Bookmark IDs"
                              className="px-3 py-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF] placeholder-[#BDD0E2]/60 focus:outline-none focus:border-[#0C55C0]"
                            />
                          </div>

                          <textarea
                            rows={3}
                            value={narrative}
                            onChange={(e) => setNarrative(e.target.value)}
                            placeholder="Confidential Form 111 Part V Narrative (Who, What, When, Where, How, Why)..."
                            aria-label="Confidential SAR Narrative"
                            className="w-full p-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF] placeholder-[#BDD0E2]/60 focus:outline-none focus:border-[#0C55C0]"
                          />

                          <div className="flex justify-end">
                            <SatinButton
                              type="submit"
                              variant="primary"
                              size="sm"
                              disabled={!subjectName.trim() || creatingCase}
                              data-testid="sar-create-case-btn"
                              className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
                            >
                              {creatingCase ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
                              Open 30-Day Confidential SAR Dossier
                            </SatinButton>
                          </div>
                        </form>
                      </SatinPanel>
                    </div>

                    {/* 3. Confidential SAR Case Registry */}
                    <SatinPanel depth="raised" className="p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
                          <Clock className="w-4 h-4 text-[#0C55C0]" />
                          30-Day Statutory SAR Dossier Queue ({filteredCases.length})
                        </h2>
                        <div className="flex flex-wrap items-center gap-2">
                          {[
                            { id: 'all', label: `All (${allCases.length})` },
                            { id: 'open', label: 'Open' },
                            { id: 'urgent', label: 'Due <= 5d / Overdue' },
                            { id: 'filed', label: 'Filed' },
                          ].map((f) => (
                            <SatinChip
                              key={f.id}
                              selected={filterStatus === f.id}
                              onClick={() => setFilterStatus(f.id)}
                              className="min-h-[44px] px-3 text-xs font-semibold"
                            >
                              {f.label}
                            </SatinChip>
                          ))}
                        </div>
                      </div>

                      {filteredCases.length === 0 ? (
                        <SatinPanel depth="inset" className="p-6 text-center text-xs text-[#BDD0E2]">
                          No Confidential SAR Dossiers Match The Current Filter.
                        </SatinPanel>
                      ) : (
                        <div className="space-y-3">
                          {filteredCases.map((c) => {
                            const bookmarks = asArray(c.nvr_bookmark_ids);
                            const urgent = Boolean(c.overdue || c.due_soon);
                            return (
                              <SatinPanel key={c.id} depth="row" className="p-3.5 space-y-2.5 text-xs">
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <div>
                                    <div className="text-sm font-bold text-[#F2F7FF]">
                                      {c.case_number} · {c.subject_name}
                                    </div>
                                    <div className="text-[#BDD0E2]">
                                      {CATEGORY_LABELS[c.activity_category] || c.activity_category}
                                      {' · '}Amount: <strong className="text-[#F2F7FF]">{fmtCentsUsd(c.suspicious_amount_cents)}</strong>
                                      {' · '}Opened By {c.created_by_name}
                                    </div>
                                  </div>
                                  <span
                                    className={`px-2.5 py-1 rounded-full font-bold border ${
                                      c.status === 'filed'
                                        ? 'bg-[#102238] border-[#0C55C0] text-[#F2F7FF]'
                                        : urgent
                                          ? 'bg-[#0D192E] border-[#EF4444] text-[#EF4444]'
                                          : 'bg-[#0D192E] border-[#1E3A5F] text-[#BDD0E2]'
                                    }`}
                                  >
                                    {c.status === 'filed'
                                      ? `Filed (BSA ${c.bsa_tracking_id || 'Logged'})`
                                      : c.overdue
                                        ? `OVERDUE (${Math.abs(asNumber(c.days_remaining, 0))}d Past 30-Day Limit)`
                                        : `${asNumber(c.days_remaining, 30)}d Remaining`}
                                  </span>
                                </div>

                                {c.narrative && (
                                  <p className="text-[#BDD0E2] bg-[#040D18] p-2.5 rounded-lg border border-[#1E3A5F]">
                                    {c.narrative}
                                  </p>
                                )}

                                {bookmarks.length > 0 && (
                                  <div className="flex flex-wrap items-center gap-1.5 text-[#BDD0E2]">
                                    <Video className="w-3.5 h-3.5 text-[#0C55C0]" />
                                    <span>NVR Clips:</span>
                                    {bookmarks.map((bm) => (
                                      <span key={bm} className="px-2 py-0.5 rounded bg-[#102238] border border-[#1E3A5F] font-mono text-[#F2F7FF]">
                                        {bm}
                                      </span>
                                    ))}
                                  </div>
                                )}

                                {c.status !== 'filed' && c.status !== 'closed_no_sar' && (
                                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      {c.status === 'investigating' && (
                                        <SatinButton
                                          variant="secondary"
                                          size="sm"
                                          disabled={updatingCaseId === c.id}
                                          onClick={() => handleTransitionStatus(c, 'ready_to_file')}
                                          className="min-h-[44px] px-3 text-xs font-semibold"
                                        >
                                          Mark Ready To E-File
                                        </SatinButton>
                                      )}
                                      <SatinButton
                                        variant="ghost"
                                        size="sm"
                                        disabled={updatingCaseId === c.id}
                                        onClick={() => handleTransitionStatus(c, 'closed_no_sar')}
                                        className="min-h-[44px] px-3 text-xs font-semibold"
                                      >
                                        Close (No SAR Warranted)
                                      </SatinButton>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2">
                                      <input
                                        type="text"
                                        value={bsaDraftByCaseId[c.id] || ''}
                                        onChange={(e) => setBsaDraftByCaseId((prev) => ({ ...prev, [c.id]: e.target.value }))}
                                        placeholder="FinCEN BSA Tracking ID..."
                                        aria-label={`BSA Tracking ID For ${c.case_number}`}
                                        className="px-2.5 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF] placeholder-[#BDD0E2]/60 focus:outline-none focus:border-[#0C55C0]"
                                      />
                                      <SatinButton
                                        variant="primary"
                                        size="sm"
                                        disabled={!String(bsaDraftByCaseId[c.id] || '').trim() || updatingCaseId === c.id}
                                        onClick={() => handleRecordBsaTracking(c)}
                                        className="min-h-[44px] px-3 text-xs font-semibold"
                                      >
                                        Record BSA Filing
                                      </SatinButton>
                                    </div>
                                  </div>
                                )}
                              </SatinPanel>
                            );
                          })}
                        </div>
                      )}
                    </SatinPanel>
                  </>
                )}
              </>
            )}
          </div>
        </main>
      </CobaltWorkspace>
    </CommanderLayout>
  );
}

function SarMetric({ label, value, sub, alert = false }) {
  return (
    <SatinPanel depth="raised" className="p-3.5 space-y-1">
      <div className="text-xs font-semibold text-[#BDD0E2]">{label}</div>
      <div className={`text-2xl font-extrabold ${alert ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>{value}</div>
      <div className="text-[11px] text-[#BDD0E2]">{sub}</div>
    </SatinPanel>
  );
}
