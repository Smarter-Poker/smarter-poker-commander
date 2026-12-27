/**
 * Physical Numbered Safe-Deposit / Chip Lockers (`Box #1` - `Box #200`)
 * Dual-Key Custody & Monthly Rental Billing Panel (Phase 3 - Item #5 / P4-04)
 */
import { useState, useEffect, useCallback } from 'react';
import {
  Lock,
  KeyRound,
  PlusCircle,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Search,
  Users,
} from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { hasRole, MANAGER_ROLES } from '../../../lib/commander/roleGuard';

function fmtCents(cents) {
  const n = asNumber(cents, 0) / 100;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function PhysicalSafeLockersPanel({ venueId }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  // Provision bank form
  const [showProvision, setShowProvision] = useState(false);
  const [startNum, setStartNum] = useState('1');
  const [bankCount, setBankCount] = useState('10');
  const [bankRateUsd, setBankRateUsd] = useState('50');

  // Selected locker action form
  const [activeLocker, setActiveLocker] = useState(null);
  const [memberIdInput, setMemberIdInput] = useState('');
  const [memberSearchQuery, setMemberSearchQuery] = useState('');
  const [memberResults, setMemberResults] = useState([]);
  const [memberSearching, setMemberSearching] = useState(false);
  const [selectedMemberLabel, setSelectedMemberLabel] = useState('');

  const [witnessStaffIdInput, setWitnessStaffIdInput] = useState('');
  const [witnessOptions, setWitnessOptions] = useState([]);
  const [patronQrVerified, setPatronQrVerified] = useState(true);
  const [patronIdVerified, setPatronIdVerified] = useState(true);

  const currentStaff = getStaffData();
  const currentStaffId = String(currentStaff?.id || '');
  const isManager = hasRole(currentStaff, MANAGER_ROLES);

  const loadLockers = useCallback(async (signal = undefined) => {
    if (!venueId || String(venueId) === 'practice') return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/cashier/safe-lockers?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Physical Safe Lockers'));
        return;
      }
      setData(asObject(apiData(json)));
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setErrorMsg('Could Not Load Physical Safe Lockers');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  const loadWitnessStaff = useCallback(async (signal = undefined) => {
    if (!venueId || String(venueId) === 'practice') return;
    try {
      const res = await commanderFetch(
        `/api/commander/staff?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted || apiFailed(res, json)) return;
      const payload = apiData(json);
      const list = Array.isArray(json?.data)
        ? json.data
        : asArray(payload.staff).length > 0
          ? asArray(payload.staff)
          : asArray(json?.staff);
      const eligible = list.filter(
        (s) => s && s.id && s.is_active !== false && String(s.id) !== currentStaffId
      );
      setWitnessOptions(eligible);
    } catch {
      // Optional witness picker falls back to direct UUID entry
    }
  }, [venueId, currentStaffId]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadLockers(ctrl.signal);
    loadWitnessStaff(ctrl.signal);
    return () => ctrl.abort();
  }, [loadLockers, loadWitnessStaff]);

  const handleSearchMembers = async (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const q = memberSearchQuery.trim();
    if (!q || !venueId || String(venueId) === 'practice' || memberSearching) return;
    setMemberSearching(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/members?venue_id=${encodeURIComponent(venueId)}&search=${encodeURIComponent(q)}&limit=8`
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Search Venue Members'));
        return;
      }
      const payload = apiData(json);
      const rows = Array.isArray(json?.data)
        ? json.data
        : asArray(payload.members).length > 0
          ? asArray(payload.members)
          : asArray(json?.members);
      setMemberResults(rows.filter((m) => m && m.id));
    } catch {
      setErrorMsg('Network Error Searching Venue Members');
    } finally {
      setMemberSearching(false);
    }
  };

  const runAction = async (payload, okNotice) => {
    if (busyAction) return;
    setBusyAction(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/cashier/safe-lockers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, ...payload }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Safe Locker Custody Action'));
        return;
      }
      setStatusMsg(okNotice);
      setActiveLocker(null);
      setMemberIdInput('');
      setMemberSearchQuery('');
      setMemberResults([]);
      setSelectedMemberLabel('');
      setWitnessStaffIdInput('');
      setShowProvision(false);
      await loadLockers();
    } catch {
      setErrorMsg('Network Error Updating Safe Locker Custody');
    } finally {
      setBusyAction(false);
    }
  };

  const summary = asObject(data?.summary);
  const lockers = asArray(data?.lockers);

  return (
    <SatinPanel depth="raised" data-testid="physical-safe-lockers-panel" className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <Lock className="w-4 h-4 text-[#0C55C0]" />
            Physical Safe-Deposit &amp; Chip Lockers ({asNumber(summary.total_lockers, lockers.length)})
          </h2>
          <p className="text-xs text-[#BDD0E2]">
            Numbered Box #1-Box #200 Dual-Key Custody, Monthly Rental Billing, And &gt;90-Day Dormancy Flags.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isManager && (
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => setShowProvision((v) => !v)}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <PlusCircle className="w-4 h-4" />
              Provision Locker Bank
            </SatinButton>
          )}
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadLockers()}
            disabled={loading}
            aria-label="Refresh Safe Lockers"
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
          </SatinButton>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <SatinPanel depth="inset" className="p-2.5">
          <div className="text-[#BDD0E2]">Available</div>
          <div className="text-lg font-bold text-[#F2F7FF]">{asNumber(summary.available_count, 0)}</div>
        </SatinPanel>
        <SatinPanel depth="inset" className="p-2.5">
          <div className="text-[#BDD0E2]">Assigned</div>
          <div className="text-lg font-bold text-[#F2F7FF]">{asNumber(summary.assigned_count, 0)}</div>
        </SatinPanel>
        <SatinPanel depth="inset" className="p-2.5">
          <div className="text-[#BDD0E2]">&gt;90d Dormant</div>
          <div className={`text-lg font-bold ${asNumber(summary.dormant_over_90d_count, 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
            {asNumber(summary.dormant_over_90d_count, 0)}
          </div>
        </SatinPanel>
        <SatinPanel depth="inset" className="p-2.5">
          <div className="text-[#BDD0E2]">Rental Due</div>
          <div className={`text-lg font-bold ${asNumber(summary.billing_due_count, 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
            {asNumber(summary.billing_due_count, 0)}
          </div>
        </SatinPanel>
      </div>

      {errorMsg && (
        <SatinPanel depth="inset" className="p-2.5 border border-[#EF4444] text-xs text-[#F2F7FF] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
          <span>{errorMsg}</span>
        </SatinPanel>
      )}
      {statusMsg && (
        <SatinPanel depth="inset" className="p-2.5 border border-[#0C55C0] text-xs text-[#F2F7FF] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-[#0C55C0] shrink-0" />
          <span>{statusMsg}</span>
        </SatinPanel>
      )}

      {showProvision && isManager && (
        <SatinPanel depth="inset" className="p-3 space-y-2.5 text-xs">
          <div className="font-bold text-[#F2F7FF]">Provision Numbered Locker Bank (Box #1 - Box #200)</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="number"
              min="1"
              max="200"
              value={startNum}
              onChange={(e) => setStartNum(e.target.value)}
              placeholder="Start Box #"
              aria-label="Start Box Number"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            />
            <input
              type="number"
              min="1"
              max="200"
              value={bankCount}
              onChange={(e) => setBankCount(e.target.value)}
              placeholder="Count"
              aria-label="Locker Count"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            />
            <input
              type="number"
              min="0"
              step="5"
              value={bankRateUsd}
              onChange={(e) => setBankRateUsd(e.target.value)}
              placeholder="Monthly Rate ($)"
              aria-label="Monthly Rate Dollars"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            />
          </div>
          <div className="flex justify-end gap-2">
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => setShowProvision(false)}
              className="min-h-[44px] px-3 text-xs"
            >
              Cancel
            </SatinButton>
            <SatinButton
              variant="primary"
              size="sm"
              disabled={busyAction}
              onClick={() =>
                runAction(
                  {
                    action: 'provision_bank',
                    start_number: Number(startNum) || 1,
                    count: Number(bankCount) || 10,
                    monthly_rate_cents: Math.round((Number(bankRateUsd) || 0) * 100),
                  },
                  'Locker Bank Provisioned'
                )
              }
              className="min-h-[44px] px-4 text-xs font-semibold"
            >
              {busyAction ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Create Lockers'}
            </SatinButton>
          </div>
        </SatinPanel>
      )}

      {lockers.length === 0 ? (
        <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2]">
          No Physical Safe Lockers Provisioned Yet. Use &quot;Provision Locker Bank&quot; To Register Box #1-Box #200.
        </SatinPanel>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
          {lockers.slice(0, 24).map((l) => (
            <SatinPanel key={l.id} depth="row" className="p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-[#F2F7FF]">{l.locker_number}</span>
                <span
                  className={`px-2 py-0.5 rounded font-semibold uppercase ${
                    l.is_dormant || l.is_billing_due
                      ? 'bg-[#0D192E] border border-[#EF4444] text-[#EF4444]'
                      : l.status === 'assigned'
                        ? 'bg-[#102238] border border-[#0C55C0] text-[#F2F7FF]'
                        : 'bg-[#040D18] border border-[#1E3A5F] text-[#BDD0E2]'
                  }`}
                >
                  {l.is_dormant ? '>90d Dormant' : l.status}
                </span>
              </div>
              <div className="text-[#BDD0E2] truncate">
                {l.member_name ? `${l.member_name} · ${fmtCents(l.monthly_rate_cents)}/mo` : `Unassigned · ${fmtCents(l.monthly_rate_cents)}/mo`}
              </div>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => {
                  const next = activeLocker?.id === l.id ? null : l;
                  setActiveLocker(next);
                  setMemberResults([]);
                  setSelectedMemberLabel('');
                }}
                className="w-full min-h-[44px] px-3 text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {activeLocker?.id === l.id ? 'Close Controls' : l.status === 'available' ? 'Assign Patron' : 'Dual-Key Custody'}
              </SatinButton>
            </SatinPanel>
          ))}
        </div>
      )}

      {activeLocker && (
        <SatinPanel depth="inset" className="p-3.5 space-y-3 text-xs border border-[#0C55C0]">
          <div className="font-bold text-[#F2F7FF]">
            {activeLocker.locker_number} Custody Controls ({activeLocker.status})
          </div>
          {activeLocker.status === 'available' ? (
            <div className="space-y-2.5">
              <form onSubmit={handleSearchMembers} className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={memberSearchQuery}
                  onChange={(e) => setMemberSearchQuery(e.target.value)}
                  placeholder="Search Venue Member By Name, Card #, Or Phone..."
                  aria-label="Search Venue Member To Assign"
                  className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
                />
                <SatinButton
                  type="submit"
                  variant="secondary"
                  size="sm"
                  disabled={!memberSearchQuery.trim() || memberSearching}
                  className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
                >
                  {memberSearching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                  Find Member
                </SatinButton>
              </form>

              {memberResults.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {memberResults.map((m) => {
                    const label = `${m.first_name || ''} ${m.last_name || ''}`.trim() || m.member_number || 'Member';
                    const isPicked = memberIdInput === String(m.id);
                    return (
                      <SatinButton
                        key={m.id}
                        variant={isPicked ? 'primary' : 'secondary'}
                        size="sm"
                        onClick={() => {
                          setMemberIdInput(String(m.id));
                          setSelectedMemberLabel(`${label}${m.member_number ? ` (#${m.member_number})` : ''}`);
                        }}
                        className="min-h-[44px] px-3 text-xs font-semibold flex items-center justify-between gap-2"
                      >
                        <span className="truncate flex items-center gap-1.5">
                          <Users className="w-3.5 h-3.5 shrink-0" />
                          {label}
                        </span>
                        {m.member_number && <span className="font-mono text-[#BDD0E2]">#{m.member_number}</span>}
                      </SatinButton>
                    );
                  })}
                </div>
              )}

              {selectedMemberLabel && (
                <div className="text-[#BDD0E2]">
                  Selected Patron: <strong className="text-[#F2F7FF]">{selectedMemberLabel}</strong>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={memberIdInput}
                  onChange={(e) => {
                    setMemberIdInput(e.target.value);
                    setSelectedMemberLabel('');
                  }}
                  placeholder="Selected Or Direct Member UUID..."
                  aria-label="Member UUID To Assign"
                  className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF] font-mono"
                />
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={!memberIdInput.trim() || busyAction}
                  onClick={() =>
                    runAction(
                      { action: 'assign', locker_id: activeLocker.id, member_id: memberIdInput.trim() },
                      `Assigned ${activeLocker.locker_number}`
                    )
                  }
                  className="min-h-[44px] px-4 text-xs font-semibold"
                >
                  Assign Locker
                </SatinButton>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {witnessOptions.length > 0 && (
                  <select
                    value={witnessOptions.some((w) => String(w.id) === witnessStaffIdInput) ? witnessStaffIdInput : ''}
                    onChange={(e) => setWitnessStaffIdInput(e.target.value)}
                    aria-label="Select Dual-Key Witness Staff"
                    className="min-h-[44px] px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
                  >
                    <option value="">Pick 2nd Witness From Venue Staff...</option>
                    {witnessOptions.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.display_name || w.name || 'Staff'} ({String(w.role || 'staff').toUpperCase()})
                      </option>
                    ))}
                  </select>
                )}
                <input
                  type="text"
                  value={witnessStaffIdInput}
                  onChange={(e) => setWitnessStaffIdInput(e.target.value)}
                  placeholder="Or Direct 2nd Witness Staff UUID..."
                  aria-label="Witness Staff UUID"
                  className="flex-1 min-w-[200px] px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF] font-mono"
                />
                <SatinButton
                  variant={patronQrVerified ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => setPatronQrVerified((v) => !v)}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Patron QR: {patronQrVerified ? 'Verified' : 'Unverified'}
                </SatinButton>
                <SatinButton
                  variant={patronIdVerified ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => setPatronIdVerified((v) => !v)}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Gov ID: {patronIdVerified ? 'Active' : 'Unchecked'}
                </SatinButton>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={busyAction}
                  onClick={() =>
                    runAction(
                      {
                        action: 'open_dual_key',
                        locker_id: activeLocker.id,
                        witness_staff_id: witnessStaffIdInput.trim() || undefined,
                        patron_qr_verified: patronQrVerified,
                        patron_id_verified: patronIdVerified,
                      },
                      `Dual-Key Access Logged On ${activeLocker.locker_number}`
                    )
                  }
                  className="min-h-[44px] px-4 text-xs font-semibold"
                >
                  Log Dual-Key Open
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={busyAction}
                  onClick={() =>
                    runAction(
                      { action: 'charge_monthly_rental', locker_id: activeLocker.id, payment_method: 'cash' },
                      `Monthly Rental Billed On ${activeLocker.locker_number}`
                    )
                  }
                  className="min-h-[44px] px-3.5 text-xs font-semibold"
                >
                  Bill Monthly (Cash)
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={busyAction}
                  onClick={() =>
                    runAction(
                      { action: 'charge_monthly_rental', locker_id: activeLocker.id, payment_method: 'comp' },
                      `Monthly Rental Deducted From Comps On ${activeLocker.locker_number}`
                    )
                  }
                  className="min-h-[44px] px-3.5 text-xs font-semibold"
                >
                  Bill Monthly (Comps)
                </SatinButton>
                <SatinButton
                  variant="danger"
                  size="sm"
                  disabled={busyAction}
                  onClick={() =>
                    runAction(
                      { action: 'release', locker_id: activeLocker.id },
                      `Released ${activeLocker.locker_number}`
                    )
                  }
                  className="min-h-[44px] px-3.5 text-xs font-semibold"
                >
                  Release Locker
                </SatinButton>
              </div>
            </div>
          )}
        </SatinPanel>
      )}
    </SatinPanel>
  );
}
