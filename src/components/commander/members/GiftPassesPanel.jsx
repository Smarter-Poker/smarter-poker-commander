/**
 * Digital & Printable Gift Membership Passes Panel (P4-07)
 *
 * Wired to GET/POST `/api/commander/memberships/gift-passes` (`issue`, `redeem`, `void`).
 * Mounted dynamically (`ssr: false`) on `pages/commander/membership-plans.js`
 * and `src/components/commander/cashier/CashierToolsPanel.jsx`.
 */
import { useState, useEffect, useCallback } from 'react';
import {
  Gift,
  PlusCircle,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Search,
  Copy,
  Loader2,
  X,
} from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { hasRole, MANAGER_ROLES } from '../../../lib/commander/roleGuard';
import { copyText } from '../../../lib/commander/copyText';

function fmtMoney(val) {
  const n = asNumber(val, 0);
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function resolvePlanPriceDisplay(plan) {
  if (!plan || typeof plan !== 'object') return 0;
  for (const key of ['price', 'price_monthly', 'price_yearly', 'price_weekly', 'price_daily']) {
    const v = Number(plan[key]);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return 0;
}

export default function GiftPassesPanel({ venueId, plans: suppliedPlans = null, selectedPlayer = null, onClose = null }) {
  const [passes, setPasses] = useState([]);
  const [plans, setPlans] = useState(Array.isArray(suppliedPlans) ? suppliedPlans : []);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [mode, setMode] = useState('list'); // list | issue | redeem
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  // Newly issued full code (shown once for copy/print)
  const [mintedGiftCode, setMintedGiftCode] = useState('');

  // Issue state
  const [issuePlanId, setIssuePlanId] = useState('');
  const [issuePaymentMethod, setIssuePaymentMethod] = useState('cash');
  const [issuePurchaserName, setIssuePurchaserName] = useState(selectedPlayer?.player_name || '');
  const [issueRecipientName, setIssueRecipientName] = useState('');
  const [issueExpiresDays, setIssueExpiresDays] = useState('365');

  // Redeem state
  const [redeemCode, setRedeemCode] = useState('');
  const [redeemMemberId, setRedeemMemberId] = useState(selectedPlayer?.id || '');
  const [memberQuery, setMemberQuery] = useState('');
  const [memberResults, setMemberResults] = useState([]);
  const [memberSearching, setMemberSearching] = useState(false);

  const isManager = hasRole(getStaffData(), MANAGER_ROLES);

  useEffect(() => {
    if (Array.isArray(suppliedPlans) && suppliedPlans.length > 0) {
      setPlans(suppliedPlans);
      setIssuePlanId((prev) => prev || String(suppliedPlans[0].id || ''));
    }
  }, [suppliedPlans]);

  const loadGiftPasses = useCallback(async (signal = undefined) => {
    if (!venueId || String(venueId) === 'practice') return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/memberships/gift-passes?venue_id=${encodeURIComponent(String(venueId))}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Gift Membership Passes'));
        return;
      }
      setPasses(asArray(apiData(json).gift_passes));
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setErrorMsg('Could Not Load Gift Membership Passes');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  const loadPlansIfNeeded = useCallback(async (signal = undefined) => {
    if (!venueId || String(venueId) === 'practice') return;
    if (Array.isArray(suppliedPlans) && suppliedPlans.length > 0) return;
    try {
      const res = await commanderFetch(
        `/api/commander/membership-plans?venue_id=${encodeURIComponent(String(venueId))}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted || apiFailed(res, json)) return;
      const list = asArray(apiData(json).plans).filter((p) => p && p.is_active !== false);
      setPlans(list);
      if (list.length > 0) {
        setIssuePlanId((prev) => prev || String(list[0].id));
      }
    } catch {
      // Non-fatal
    }
  }, [venueId, suppliedPlans]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadGiftPasses(ctrl.signal);
    loadPlansIfNeeded(ctrl.signal);
    return () => ctrl.abort();
  }, [loadGiftPasses, loadPlansIfNeeded]);

  const handleSearchMember = async (e) => {
    e.preventDefault();
    const q = memberQuery.trim();
    if (!q || !venueId || memberSearching) return;
    setMemberSearching(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/members?venue_id=${encodeURIComponent(String(venueId))}&search=${encodeURIComponent(q)}&limit=6`
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Search Members'));
        return;
      }
      const payload = apiData(json);
      const list = Array.isArray(json?.data)
        ? json.data
        : asArray(payload.members).length > 0
          ? asArray(payload.members)
          : asArray(json?.members);
      setMemberResults(list.filter((m) => m && m.id));
    } catch {
      setErrorMsg('Network Error Searching Members');
    } finally {
      setMemberSearching(false);
    }
  };

  const handleIssuePass = async (e) => {
    e.preventDefault();
    if (!issuePlanId || busyAction) return;
    setBusyAction(true);
    setErrorMsg('');
    setStatusMsg('');
    setMintedGiftCode('');
    try {
      const res = await commanderFetch('/api/commander/memberships/gift-passes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'issue',
          plan_id: issuePlanId,
          payment_method: issuePaymentMethod,
          purchaser_member_id: selectedPlayer?.id || undefined,
          purchaser_name: issuePurchaserName.trim() || undefined,
          recipient_name: issueRecipientName.trim() || undefined,
          expires_days: Number(issueExpiresDays) || 365,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Issue Gift Membership Pass'));
        return;
      }
      const payload = asObject(apiData(json));
      const fullCode = payload.gift_code || payload.gift_pass?.gift_code || '';
      if (fullCode) setMintedGiftCode(String(fullCode));
      setStatusMsg('Gift Membership Pass Issued');
      setIssueRecipientName('');
      setMode('list');
      await loadGiftPasses();
    } catch {
      setErrorMsg('Network Error Issuing Gift Membership Pass');
    } finally {
      setBusyAction(false);
    }
  };

  const handleRedeemPass = async (e) => {
    e.preventDefault();
    if (!redeemCode.trim() || !redeemMemberId.trim() || busyAction) return;
    setBusyAction(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/memberships/gift-passes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'redeem',
          gift_code: redeemCode.trim().toUpperCase(),
          member_id: redeemMemberId.trim(),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Redeem Gift Membership Pass'));
        return;
      }
      setStatusMsg('Gift Membership Pass Redeemed To Member');
      setRedeemCode('');
      setMode('list');
      await loadGiftPasses();
    } catch {
      setErrorMsg('Network Error Redeeming Gift Membership Pass');
    } finally {
      setBusyAction(false);
    }
  };

  const handleVoidPass = async (passRow) => {
    if (!passRow?.id || busyAction) return;
    setBusyAction(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/memberships/gift-passes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'void',
          id: passRow.id,
          reason: 'Manager Voided Unredeemed Gift Membership Pass',
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Void Gift Membership Pass'));
        return;
      }
      setStatusMsg('Unredeemed Gift Membership Pass Voided & Reversed');
      await loadGiftPasses();
    } catch {
      setErrorMsg('Network Error Voiding Gift Membership Pass');
    } finally {
      setBusyAction(false);
    }
  };

  const issuedCount = passes.filter((p) => p.status === 'issued').length;
  const redeemedCount = passes.filter((p) => p.status === 'redeemed').length;

  return (
    <SatinPanel depth="raised" data-testid="gift-passes-panel" className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <Gift className="w-4 h-4 text-[#0C55C0]" />
            Digital &amp; Printable Gift Membership Passes ({passes.length})
          </h2>
          <p className="text-xs text-[#BDD0E2]">
            Issue Prepaid Club Access Vouchers ({issuedCount} Active · {redeemedCount} Redeemed), Redeem Gift Codes To Member Profiles, Or Void Unredeemed Passes.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinChip
            selected={mode === 'list'}
            onClick={() => setMode('list')}
            className="min-h-[44px] px-3 text-xs font-semibold"
          >
            All Passes
          </SatinChip>
          <SatinChip
            selected={mode === 'issue'}
            onClick={() => setMode('issue')}
            className="min-h-[44px] px-3 text-xs font-semibold"
          >
            Issue Gift Pass
          </SatinChip>
          <SatinChip
            selected={mode === 'redeem'}
            onClick={() => setMode('redeem')}
            className="min-h-[44px] px-3 text-xs font-semibold"
          >
            Redeem Code
          </SatinChip>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadGiftPasses()}
            disabled={loading}
            aria-label="Refresh Gift Passes"
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
          </SatinButton>
          {typeof onClose === 'function' && (
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={onClose}
              aria-label="Close Gift Passes Panel"
              className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </SatinButton>
          )}
        </div>
      </div>

      {errorMsg && (
        <SatinPanel depth="inset" className="p-2.5 border border-[#EF4444] text-xs text-[#F2F7FF] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
          <span>{errorMsg}</span>
        </SatinPanel>
      )}

      {statusMsg && (
        <SatinPanel depth="inset" className="p-2.5 border border-[#0C55C0] text-xs text-[#F2F7FF] flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#0C55C0] shrink-0" />
            {statusMsg}
            {mintedGiftCode && <strong className="font-mono text-[#F2F7FF] ml-1">{mintedGiftCode}</strong>}
          </span>
          {mintedGiftCode && (
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => { copyText(mintedGiftCode); }}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <Copy className="w-3.5 h-3.5" />
              Copy Gift Code
            </SatinButton>
          )}
        </SatinPanel>
      )}

      {mode === 'issue' && (
        <form onSubmit={handleIssuePass} className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3 text-xs">
          <div className="font-bold text-[#F2F7FF]">Issue New Prepaid Gift Membership Pass</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <select
              value={issuePlanId}
              onChange={(e) => setIssuePlanId(e.target.value)}
              aria-label="Gift Membership Plan"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            >
              <option value="">Select Active Membership Plan...</option>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name || p.tier} ({fmtMoney(resolvePlanPriceDisplay(p))})
                </option>
              ))}
            </select>
            <select
              value={issuePaymentMethod}
              onChange={(e) => setIssuePaymentMethod(e.target.value)}
              aria-label="Gift Pass Payment Method"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            >
              <option value="cash">Cash</option>
              <option value="card">Credit / Debit Card</option>
              <option value="comp">Player Comps</option>
            </select>
            <input
              type="number"
              min="1"
              max="1825"
              value={issueExpiresDays}
              onChange={(e) => setIssueExpiresDays(e.target.value)}
              placeholder="Valid Days (365)"
              aria-label="Gift Pass Expiration Days"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              type="text"
              value={issuePurchaserName}
              onChange={(e) => setIssuePurchaserName(e.target.value)}
              placeholder="Purchaser Name (Optional)"
              aria-label="Purchaser Name"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            />
            <input
              type="text"
              value={issueRecipientName}
              onChange={(e) => setIssueRecipientName(e.target.value)}
              placeholder="Gift Recipient Name (Optional)"
              aria-label="Gift Recipient Name"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            />
          </div>
          <div className="flex justify-end gap-2">
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => setMode('list')}
              className="min-h-[44px] px-3 text-xs"
            >
              Cancel
            </SatinButton>
            <SatinButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={!issuePlanId || busyAction}
              data-testid="gift-pass-issue-submit-btn"
              className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
            >
              {busyAction ? <Loader2 className="w-4 h-4 animate-spin" /> : <PlusCircle className="w-4 h-4" />}
              Issue Gift Pass
            </SatinButton>
          </div>
        </form>
      )}

      {mode === 'redeem' && (
        <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3 text-xs">
          <div className="font-bold text-[#F2F7FF]">Redeem Gift Membership Code To Venue Member</div>
          <form onSubmit={handleSearchMember} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={memberQuery}
              onChange={(e) => setMemberQuery(e.target.value)}
              placeholder="Search Recipient Member By Name Or Card #..."
              aria-label="Search Recipient Member"
              className="flex-1 min-w-[200px] px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            />
            <SatinButton
              type="submit"
              variant="secondary"
              size="sm"
              disabled={!memberQuery.trim() || memberSearching}
              className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
            >
              {memberSearching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
              Find Member
            </SatinButton>
          </form>

          {memberResults.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {memberResults.map((m) => {
                const name = `${m.first_name || ''} ${m.last_name || ''}`.trim() || m.member_number || 'Member';
                return (
                  <SatinButton
                    key={m.id}
                    variant={redeemMemberId === String(m.id) ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => setRedeemMemberId(String(m.id))}
                    className="min-h-[44px] px-3 text-xs font-semibold flex items-center justify-between gap-2"
                  >
                    <span className="truncate">{name}</span>
                    {m.member_number && <span className="font-mono text-[#BDD0E2]">#{m.member_number}</span>}
                  </SatinButton>
                );
              })}
            </div>
          )}

          <form onSubmit={handleRedeemPass} className="space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                value={redeemCode}
                onChange={(e) => setRedeemCode(e.target.value)}
                placeholder="Gift Code (e.g. GIFT-1A2B-3C4D-5E6F)"
                aria-label="Gift Code To Redeem"
                className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF] font-mono"
              />
              <input
                type="text"
                value={redeemMemberId}
                onChange={(e) => setRedeemMemberId(e.target.value)}
                placeholder="Recipient Member UUID"
                aria-label="Recipient Member UUID"
                className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF] font-mono"
              />
            </div>
            <div className="flex justify-end gap-2">
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => setMode('list')}
                className="min-h-[44px] px-3 text-xs"
              >
                Cancel
              </SatinButton>
              <SatinButton
                type="submit"
                variant="primary"
                size="sm"
                disabled={!redeemCode.trim() || !redeemMemberId.trim() || busyAction}
                data-testid="gift-pass-redeem-submit-btn"
                className="min-h-[44px] px-4 text-xs font-semibold"
              >
                {busyAction ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Redeem Gift Pass'}
              </SatinButton>
            </div>
          </form>
        </div>
      )}

      {passes.length === 0 ? (
        <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2]">
          No Gift Membership Passes Issued At This Venue Yet.
        </SatinPanel>
      ) : (
        <div className="space-y-2">
          {passes.slice(0, 20).map((gp) => (
            <SatinPanel key={gp.id} depth="row" className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <div className="font-bold text-[#F2F7FF] font-mono">
                  {gp.gift_code}
                  <span className="font-sans text-[#BDD0E2] ml-2">
                    {gp.plan_name || gp.plan_tier || 'Membership'} · {fmtMoney(gp.amount_paid)}
                  </span>
                </div>
                <div className="text-[#BDD0E2]">
                  {gp.purchaser_name ? `From ${gp.purchaser_name}` : 'Desk Purchase'}
                  {gp.recipient_name ? ` -> For ${gp.recipient_name}` : ''}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`px-2 py-0.5 rounded font-semibold uppercase ${
                    gp.status === 'voided'
                      ? 'bg-[#0D192E] border border-[#EF4444] text-[#EF4444]'
                      : gp.status === 'issued'
                        ? 'bg-[#102238] border border-[#0C55C0] text-[#F2F7FF]'
                        : 'bg-[#040D18] border border-[#1E3A5F] text-[#BDD0E2]'
                  }`}
                >
                  {gp.status}
                </span>
                {isManager && gp.status === 'issued' && (
                  <SatinButton
                    variant="danger"
                    size="sm"
                    disabled={busyAction}
                    onClick={() => handleVoidPass(gp)}
                    className="min-h-[44px] px-3 text-xs font-semibold"
                  >
                    Void Pass
                  </SatinButton>
                )}
              </div>
            </SatinPanel>
          ))}
        </div>
      )}
    </SatinPanel>
  );
}
