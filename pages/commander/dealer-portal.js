/**
 * Mobile Dealer Self-Service Portal & Certified Shift-Swap Marketplace
 * /commander/dealer-portal (Phase 3 Wave 2 - Item #3)
 *
 * Mobile-first Satin workspace for dealers & supervisors:
 *  - Upcoming scheduled shifts (`commander_staff_shifts`) with 1-tap Shift-Swap proposals
 *  - Certified Shift-Swap Marketplace enforcing game qualifications (NLH, PLO, Mixed, MTT)
 *  - Verified rotation downs (`commander_dealer_rotations`)
 *  - Nightly toke / tip-out settlements + YTD IRS Form 4070 summary (`commander_dealer_toke_settlements`)
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import {
  Calendar,
  Clock,
  DollarSign,
  ArrowRightLeft,
  ShieldCheck,
  AlertTriangle,
  RefreshCw,
  CheckCircle2,
  Loader2,
  Layers,
} from 'lucide-react';
import SEOHead from '../../src/components/seo/SEOHead';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace from '../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinPanel, SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import { busEmit } from '../../src/engine/EventBus';
import { getToken, getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { formatDateKey } from '../../src/lib/commander/businessDate';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../src/lib/commander/apiShape';

const GAME_CERT_OPTIONS = [
  { id: 'nlh', label: 'NLH' },
  { id: 'plo', label: 'PLO' },
  { id: 'plo5', label: 'PLO5 / Big-O' },
  { id: 'mixed', label: 'Mixed / Stud' },
  { id: 'tournament', label: 'Tournament' },
];

function fmtCentsUsd(cents) {
  const val = asNumber(cents, 0) / 100;
  return `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function DealerPortalPage() {
  useEffect(() => { busEmit.sessionStart('commander-dealer-portal'); }, []);
  const router = useRouter();

  const [portal, setPortal] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [activeTab, setActiveTab] = useState('shifts');
  const [busyActionId, setBusyActionId] = useState('');
  const [notice, setNotice] = useState(null);

  // Proposal form state
  const [proposingShiftId, setProposingShiftId] = useState('');
  const [selectedReqGames, setSelectedReqGames] = useState(['nlh']);
  const [swapNote, setSwapNote] = useState('');

  const fetchPortal = useCallback(async ({ signal, silent = false } = {}) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      if (!getToken() && !getStaffSession()) {
        router.replace('/commander/login');
        return;
      }
      const res = await commanderFetch('/api/commander/dealers/my-portal', signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setPortal(null);
        setLoadError(apiError(res, json, 'Dealer Self-Service Portal'));
        return;
      }
      setPortal(asObject(apiData(json)));
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setPortal(null);
      setLoadError('Could Not Load Dealer Self-Service Portal');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [router]);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchPortal({ signal: ctrl.signal });
    return () => ctrl.abort();
  }, [fetchPortal]);

  const upcomingShifts = useMemo(() => asArray(portal?.upcoming_shifts), [portal]);
  const shiftSwaps = useMemo(() => asArray(portal?.shift_swaps), [portal]);
  const tokeSettlements = useMemo(() => asArray(portal?.toke_settlements), [portal]);
  const verifiedDowns = useMemo(() => asObject(portal?.verified_downs), [portal]);
  const ytdSummary = useMemo(() => asObject(portal?.ytd_irs_4070_summary), [portal]);
  const dealerProfile = useMemo(() => asObject(portal?.dealer_profile), [portal]);
  const staffMember = useMemo(() => asObject(portal?.staff_member), [portal]);
  const isManagerViewer = ['owner', 'manager', 'admin'].includes(String(staffMember.role || '').toLowerCase());

  const toggleReqGame = (id) => {
    setSelectedReqGames((prev) =>
      prev.includes(id) ? prev.filter((g) => g !== id) : [...prev, id],
    );
  };

  const runSwapMutation = async (payload, busyKey, successText) => {
    if (busyActionId) return;
    setBusyActionId(busyKey);
    setNotice(null);
    try {
      const res = await commanderFetch('/api/commander/dealers/my-portal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setNotice({
          type: 'error',
          text: json?.error?.message || json?.error || 'Could Not Process Shift-Swap Request',
        });
        return;
      }
      setProposingShiftId('');
      setSwapNote('');
      setNotice({ type: 'success', text: successText });
      await fetchPortal({ silent: true });
    } catch {
      setNotice({ type: 'error', text: 'Network Error Processing Shift-Swap Action' });
    } finally {
      setBusyActionId('');
    }
  };

  return (
    <CommanderLayout title="Dealer Portal | Commander" backHref="/commander/dealers">
      <CobaltWorkspace section="staff">
        <SEOHead
          title="Commander - Dealer Self-Service Portal"
          description="Mobile Dealer Schedule, Certified Shift-Swap Marketplace, Verified Downs, And IRS Form 4070 Toke Ledger."
          noindex={true}
        />
        <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
          <PageBar
            title="Dealer Self-Service Portal"
            summary="Upcoming Shifts, Certified Game-Qualified Shift-Swap Marketplace, Verified Rotation Downs, And Nightly Toke / YTD IRS Form 4070 Summary."
            status={dealerProfile.name || staffMember.display_name || 'Dealer'}
            className="bg-[#0D192E] border-b border-[#1E3A5F] px-4 py-2"
          >
            <div className="flex items-center gap-2 ml-auto">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => fetchPortal({ silent: true })}
                disabled={loading || refreshing}
                aria-label="Refresh Dealer Portal"
                className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
              >
                <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${(loading || refreshing) ? 'animate-spin' : ''}`} />
              </SatinButton>
            </div>
          </PageBar>

          <div className="max-w-5xl mx-auto px-4 py-5 space-y-5">
            {notice && (
              <SatinPanel
                depth="inset"
                className={`p-3.5 border flex items-center justify-between gap-3 ${
                  notice.type === 'error' ? 'border-[#EF4444]' : 'border-[#0C55C0]'
                }`}
              >
                <span className="text-sm text-[#F2F7FF] flex items-center gap-2">
                  {notice.type === 'error' ? (
                    <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" />
                  )}
                  {notice.text}
                </span>
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={() => setNotice(null)}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Dismiss
                </SatinButton>
              </SatinPanel>
            )}

            {loading ? (
              <SatinPanel depth="raised" className="py-16 flex items-center justify-center gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
                <span className="text-sm text-[#BDD0E2]">Loading Dealer Schedule, Downs &amp; Toke Ledger...</span>
              </SatinPanel>
            ) : loadError ? (
              <LoadError message={loadError} onRetry={() => fetchPortal()} />
            ) : (
              <>
                {/* Top KPI Summary Cards */}
                <section aria-label="Dealer KPI Summary" className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <SatinPanel depth="raised" className="p-3.5 space-y-1">
                    <div className="flex items-center justify-between text-xs text-[#BDD0E2]">
                      <span>Upcoming Shifts</span>
                      <Calendar className="w-4 h-4 text-[#BDD0E2]" />
                    </div>
                    <div className="text-xl font-bold text-[#F2F7FF]">{upcomingShifts.length}</div>
                    <div className="text-[11px] text-[#9FB3C8]">
                      Certs: {asArray(dealerProfile.certified_games).map((c) => String(c).toUpperCase()).join(', ') || 'General'}
                    </div>
                  </SatinPanel>

                  <SatinPanel depth="raised" className="p-3.5 space-y-1">
                    <div className="flex items-center justify-between text-xs text-[#BDD0E2]">
                      <span>Open Shift Swaps</span>
                      <ArrowRightLeft className="w-4 h-4 text-[#BDD0E2]" />
                    </div>
                    <div className="text-xl font-bold text-[#F2F7FF]">
                      {shiftSwaps.filter((s) => s.status === 'open').length}
                    </div>
                    <div className="text-[11px] text-[#9FB3C8]">Qualification Verified</div>
                  </SatinPanel>

                  <SatinPanel depth="raised" className="p-3.5 space-y-1">
                    <div className="flex items-center justify-between text-xs text-[#BDD0E2]">
                      <span>Verified Downs</span>
                      <Clock className="w-4 h-4 text-[#BDD0E2]" />
                    </div>
                    <div className="text-xl font-bold text-[#F2F7FF]">
                      {asNumber(verifiedDowns.recent_count, 0)}
                    </div>
                    <div className="text-[11px] text-[#9FB3C8]">
                      {verifiedDowns.active_down
                        ? `Live On Table ${verifiedDowns.active_down.table_number}`
                        : `${asNumber(ytdSummary.downs_dealt, 0)} Settled Downs YTD`}
                    </div>
                  </SatinPanel>

                  <SatinPanel depth="raised" className="p-3.5 space-y-1">
                    <div className="flex items-center justify-between text-xs text-[#BDD0E2]">
                      <span>YTD IRS Form 4070</span>
                      <DollarSign className="w-4 h-4 text-[#BDD0E2]" />
                    </div>
                    <div className="text-xl font-bold text-[#F2F7FF]">
                      {fmtCentsUsd(ytdSummary.declared_tips_cents)}
                    </div>
                    <div className="text-[11px] text-[#9FB3C8]">
                      {asNumber(ytdSummary.irs_4070_reportable_months, 0)} Reportable Month(s)
                    </div>
                  </SatinPanel>
                </section>

                {/* Tab Navigation */}
                <SatinPanel depth="raised" className="p-3 flex flex-wrap gap-2">
                  <SatinChip
                    selected={activeTab === 'shifts'}
                    onClick={() => setActiveTab('shifts')}
                    className="min-h-[44px] px-4 text-xs font-semibold"
                  >
                    My Shifts ({upcomingShifts.length})
                  </SatinChip>
                  <SatinChip
                    selected={activeTab === 'swaps'}
                    onClick={() => setActiveTab('swaps')}
                    className="min-h-[44px] px-4 text-xs font-semibold"
                  >
                    Shift-Swap Marketplace ({shiftSwaps.length})
                  </SatinChip>
                  <SatinChip
                    selected={activeTab === 'downs'}
                    onClick={() => setActiveTab('downs')}
                    className="min-h-[44px] px-4 text-xs font-semibold"
                  >
                    Verified Downs ({asArray(verifiedDowns.rotations).length})
                  </SatinChip>
                  <SatinChip
                    selected={activeTab === 'tokes'}
                    onClick={() => setActiveTab('tokes')}
                    className="min-h-[44px] px-4 text-xs font-semibold"
                  >
                    Tokes &amp; Form 4070 ({tokeSettlements.length})
                  </SatinChip>
                </SatinPanel>

                {activeTab === 'shifts' && (
                  <section className="space-y-3">
                    {upcomingShifts.length === 0 ? (
                      <SatinPanel depth="inset" className="p-8 text-center space-y-1">
                        <Calendar className="w-8 h-8 text-[#BDD0E2] mx-auto" />
                        <p className="text-sm font-bold text-[#F2F7FF]">No Upcoming Scheduled Shifts</p>
                        <p className="text-xs text-[#9FB3C8]">Check The Shift-Swap Marketplace To Claim Eligible Open Shifts.</p>
                      </SatinPanel>
                    ) : (
                      upcomingShifts.map((shift) => {
                        const isProposing = proposingShiftId === String(shift.id);
                        return (
                          <SatinPanel key={shift.id} depth="raised" className="p-4 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <div>
                                <div className="text-sm font-bold text-[#F2F7FF]">
                                  {formatDateKey(shift.shift_date) || shift.shift_date}
                                </div>
                                <div className="text-xs text-[#BDD0E2]">
                                  {shift.start_time} - {shift.end_time}
                                  {shift.notes ? ` · ${shift.notes}` : ''}
                                </div>
                              </div>
                              <SatinButton
                                variant="secondary"
                                size="sm"
                                onClick={() => setProposingShiftId(isProposing ? '' : String(shift.id))}
                                className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
                              >
                                <ArrowRightLeft className="w-3.5 h-3.5" />
                                {isProposing ? 'Close Proposal' : 'Offer Shift Swap'}
                              </SatinButton>
                            </div>

                            {isProposing && (
                              <SatinPanel depth="inset" className="p-3.5 space-y-3">
                                <div className="text-xs font-bold text-[#F2F7FF]">
                                  Required Game Certifications For Claimant
                                </div>
                                <div className="flex flex-wrap gap-2">
                                  {GAME_CERT_OPTIONS.map((opt) => (
                                    <SatinChip
                                      key={opt.id}
                                      selected={selectedReqGames.includes(opt.id)}
                                      onClick={() => toggleReqGame(opt.id)}
                                      className="min-h-[44px] px-3 text-xs font-semibold"
                                    >
                                      {opt.label}
                                    </SatinChip>
                                  ))}
                                </div>
                                <input
                                  type="text"
                                  value={swapNote}
                                  onChange={(e) => setSwapNote(e.target.value)}
                                  placeholder="Optional Coverage Note For Floor Manager..."
                                  className="w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                                />
                                <SatinButton
                                  variant="primary"
                                  size="sm"
                                  disabled={Boolean(busyActionId)}
                                  onClick={() =>
                                    runSwapMutation(
                                      {
                                        action: 'propose_swap',
                                        shift_id: shift.id,
                                        required_games: selectedReqGames,
                                        note: swapNote,
                                      },
                                      `propose-${shift.id}`,
                                      'Shift-Swap Listing Published To Certified Marketplace',
                                    )
                                  }
                                  className="min-h-[44px] px-4 text-xs font-bold"
                                >
                                  {busyActionId === `propose-${shift.id}` ? 'Publishing...' : 'Publish Certified Shift Swap'}
                                </SatinButton>
                              </SatinPanel>
                            )}
                          </SatinPanel>
                        );
                      })
                    )}
                  </section>
                )}

                {activeTab === 'swaps' && (
                  <section className="space-y-3">
                    {shiftSwaps.length === 0 ? (
                      <SatinPanel depth="inset" className="p-8 text-center space-y-1">
                        <ArrowRightLeft className="w-8 h-8 text-[#BDD0E2] mx-auto" />
                        <p className="text-sm font-bold text-[#F2F7FF]">No Active Shift-Swap Listings</p>
                        <p className="text-xs text-[#9FB3C8]">Open Shift Swaps Appear Here For Game-Certified Dealers.</p>
                      </SatinPanel>
                    ) : (
                      shiftSwaps.map((sw) => (
                        <SatinPanel key={sw.id} depth="raised" className="p-4 space-y-2.5">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <div className="text-sm font-bold text-[#F2F7FF]">
                                {formatDateKey(sw.shift_date) || sw.shift_date} · {sw.start_time} - {sw.end_time}
                              </div>
                              <div className="text-xs text-[#BDD0E2]">
                                Offered By {sw.proposer_name}
                                {sw.claimed_by_name ? ` · Claimed By ${sw.claimed_by_name}` : ''}
                              </div>
                              <div className="text-[11px] text-[#9FB3C8] mt-1">
                                Required Certs:{' '}
                                {asArray(sw.required_games).length > 0
                                  ? asArray(sw.required_games).map((g) => String(g).toUpperCase()).join(', ')
                                  : 'Any Active Dealer'}
                              </div>
                            </div>
                            <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-[#102238] border border-[#1E3A5F] text-[#F2F7FF]">
                              {sw.status === 'open'
                                ? 'Open'
                                : sw.status === 'claimed_pending_approval'
                                  ? 'Pending Manager Approval'
                                  : 'Approved'}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <span className="text-xs text-[#9FB3C8] flex items-center gap-1.5">
                              <ShieldCheck className="w-3.5 h-3.5 text-[#BDD0E2]" />
                              {sw.viewer_qualification_reason}
                            </span>
                            <div className="flex flex-wrap gap-2">
                              {sw.status === 'open' && (
                                <SatinButton
                                  variant="primary"
                                  size="sm"
                                  disabled={!sw.viewer_can_claim || Boolean(busyActionId)}
                                  onClick={() =>
                                    runSwapMutation(
                                      { action: 'claim_swap', swap_id: sw.id },
                                      `claim-${sw.id}`,
                                      'Shift Swap Claimed - Sent For Floor Manager Approval',
                                    )
                                  }
                                  className="min-h-[44px] px-3.5 text-xs font-bold"
                                >
                                  {busyActionId === `claim-${sw.id}` ? 'Claiming...' : 'Claim Shift Swap'}
                                </SatinButton>
                              )}
                              {isManagerViewer && sw.status === 'claimed_pending_approval' && (
                                <SatinButton
                                  variant="primary"
                                  size="sm"
                                  disabled={Boolean(busyActionId)}
                                  onClick={() =>
                                    runSwapMutation(
                                      { action: 'approve_swap', swap_id: sw.id },
                                      `approve-${sw.id}`,
                                      'Shift Swap Approved & Roster Updated',
                                    )
                                  }
                                  className="min-h-[44px] px-3.5 text-xs font-bold"
                                >
                                  Approve Reassignment
                                </SatinButton>
                              )}
                              {['open', 'claimed_pending_approval'].includes(sw.status)
                                && (isManagerViewer || String(sw.proposer_staff_id) === String(staffMember.id)) && (
                                  <SatinButton
                                    variant="danger"
                                    size="sm"
                                    disabled={Boolean(busyActionId)}
                                    data-testid={`cancel-swap-btn-${sw.id}`}
                                    onClick={() =>
                                      runSwapMutation(
                                        { action: 'cancel_swap', swap_id: sw.id },
                                        `cancel-${sw.id}`,
                                        'Shift-Swap Listing Cancelled',
                                      )
                                    }
                                    className="min-h-[44px] px-3.5 text-xs font-bold"
                                  >
                                    {busyActionId === `cancel-${sw.id}` ? 'Cancelling...' : 'Cancel Swap'}
                                  </SatinButton>
                                )}
                            </div>
                          </div>
                        </SatinPanel>
                      ))
                    )}
                  </section>
                )}

                {activeTab === 'downs' && (
                  <section className="space-y-2.5">
                    {asArray(verifiedDowns.rotations).length === 0 ? (
                      <SatinPanel depth="inset" className="p-8 text-center space-y-1">
                        <Layers className="w-8 h-8 text-[#BDD0E2] mx-auto" />
                        <p className="text-sm font-bold text-[#F2F7FF]">No Recorded Rotation Downs Yet</p>
                      </SatinPanel>
                    ) : (
                      asArray(verifiedDowns.rotations).map((rot) => (
                        <SatinPanel key={rot.id} depth="raised" className="p-3.5 flex items-center justify-between gap-3">
                          <div>
                            <div className="text-sm font-bold text-[#F2F7FF]">
                              Table {rot.table_number ?? '--'}
                            </div>
                            <div className="text-xs text-[#BDD0E2]">
                              {rot.rotation_date || ''} · {rot.ended_at ? 'Completed Down' : 'Active On Table'}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="text-sm font-bold text-[#F2F7FF]">
                              {rot.duration_minutes ? `${rot.duration_minutes}m` : 'In Progress'}
                            </div>
                            <div className="text-[11px] text-[#9FB3C8]">
                              {asNumber(rot.hands_dealt, 0)} Hands
                            </div>
                          </div>
                        </SatinPanel>
                      ))
                    )}
                  </section>
                )}

                {activeTab === 'tokes' && (
                  <section className="space-y-3">
                    <SatinPanel depth="inset" className="p-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                      <div>
                        <div className="text-xs text-[#9FB3C8]">Gross Tokes YTD</div>
                        <div className="text-base font-bold text-[#F2F7FF]">{fmtCentsUsd(ytdSummary.gross_amount_cents)}</div>
                      </div>
                      <div>
                        <div className="text-xs text-[#9FB3C8]">Form 4070 Reportable</div>
                        <div className="text-base font-bold text-[#F2F7FF]">{fmtCentsUsd(ytdSummary.declared_tips_cents)}</div>
                      </div>
                      <div>
                        <div className="text-xs text-[#9FB3C8]">Cash Chip Tip-Outs</div>
                        <div className="text-base font-bold text-[#F2F7FF]">{fmtCentsUsd(ytdSummary.cash_tipout_cents)}</div>
                      </div>
                      <div>
                        <div className="text-xs text-[#9FB3C8]">Tournament Toke Pool</div>
                        <div className="text-base font-bold text-[#F2F7FF]">{fmtCentsUsd(ytdSummary.tournament_toke_cents)}</div>
                      </div>
                    </SatinPanel>

                    {tokeSettlements.map((row) => (
                      <SatinPanel key={row.id} depth="raised" className="p-3.5 flex items-center justify-between gap-3">
                        <div>
                          <div className="text-sm font-bold text-[#F2F7FF]">
                            {formatDateKey(row.business_date) || row.business_date}
                          </div>
                          <div className="text-xs text-[#BDD0E2]">
                            {row.settlement_type === 'tournament_toke_pool' ? 'Tournament Toke Pool' : 'Cash Chip Tip-Out'} · {asNumber(row.downs_dealt, 0)} Downs ({row.payment_method})
                          </div>
                        </div>
                        <div className="text-sm font-bold text-[#F2F7FF]">
                          {fmtCentsUsd(row.gross_amount_cents)}
                        </div>
                      </SatinPanel>
                    ))}
                  </section>
                )}
              </>
            )}
          </div>
        </main>
      </CobaltWorkspace>
    </CommanderLayout>
  );
}
