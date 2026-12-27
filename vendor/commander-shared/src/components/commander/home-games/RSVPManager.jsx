/**
 * RSVPManager Component - Manage RSVPs for home game events
 * Reference: SCOPE_LOCK.md - Phase 4 & Phase 5 Privacy-Shielded Host Approval
 * UI: #SMARTERDESIGN Cobalt/Satin theme, zero emojis, >=44px touch targets
 */
import { useState, useMemo } from 'react';
import {
  Users, UserCheck, UserX, Clock, Search, Check, X,
  MessageSquare, ChevronDown, ChevronUp, Shield
} from 'lucide-react';
import { rsvpGuestCount, rsvpSeatCount } from './rsvpCapacity.mjs';
import { tPlayer } from '../../../lib/commander/playerLocaleCatalog.js';

const RSVP_STATUS = {
  yes: { label: 'Going', color: '#F2F7FF', icon: UserCheck },
  maybe: { label: 'Maybe', color: '#F2F7FF', icon: Clock },
  no: { label: 'Declined', color: '#EF4444', icon: UserX },
  waitlist: { label: 'Waitlist', color: '#9FB3C8', icon: Clock },
  pending: { label: 'Pending', color: '#F2F7FF', icon: Clock }
};

/**
 * Pure API helper for 1-tap Host RSVP Approve / Decline under the Exact-Address
 * Privacy Shield (`POST /api/commander/home-games/approve-rsvp`).
 */
export async function submitHomeGameRsvpDecision({
  rsvpId,
  action,
  authToken = '',
  apiBase = '',
  fetchImpl = typeof fetch === 'function' ? fetch : null,
} = {}) {
  const cleanId = String(rsvpId || '').trim();
  const cleanAction = String(action || '').trim().toLowerCase();
  if (!cleanId) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Valid RSVP ID Is Required',
      data: null,
    };
  }
  if (cleanAction !== 'approve' && cleanAction !== 'decline') {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Action Must Be Approve Or Decline',
      data: null,
    };
  }
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      status: 503,
      code: 'FETCH_UNAVAILABLE',
      message: 'Network Transport Unavailable',
      data: null,
    };
  }

  const headers = { 'Content-Type': 'application/json' };
  if (authToken) {
    headers.Authorization = authToken.startsWith('Bearer ') ? authToken : `Bearer ${authToken}`;
  }
  const base = String(apiBase || '').replace(/\/+$/, '');
  try {
    const resp = await fetchImpl(`${base}/api/commander/home-games/approve-rsvp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ rsvp_id: cleanId, action: cleanAction }),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || json?.success === false) {
      return {
        ok: false,
        status: resp.status || 500,
        code: json?.error?.code || 'REQUEST_FAILED',
        message: json?.error?.message || (resp.status === 409
          ? 'This Game Is Full. Free A Seat Before Approving Another Player.'
          : 'Failed To Update RSVP Decision'),
        data: json?.data || null,
      };
    }
    return {
      ok: true,
      status: resp.status || 200,
      code: 'OK',
      message: json?.message || (cleanAction === 'approve'
        ? 'Guest Seat Approved. Contact The Host For The Address'
        : 'Guest Seat Request Declined. Address Remains Shielded'),
      data: json?.data || null,
    };
  } catch (_err) {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Network Error While Updating RSVP Status',
      data: null,
    };
  }
}

export default function RSVPManager({
  rsvps = [],
  event,
  isHost = false,
  authToken = '',
  apiBase = '',
  locale = 'en',
  onApprove,
  onDecline,
  onWaitlist,
  onSendMessage,
  onRemove,
  onRsvpUpdated,
  isLoading = false
}) {
  const [searchTerm, setSearchTerm] = useState('');
  const [filterStatus, setFilterStatus] = useState('all');
  const [expandedRsvp, setExpandedRsvp] = useState(null);
  const [pendingRsvpId, setPendingRsvpId] = useState(null);
  const [statusOverrides, setStatusOverrides] = useState({});
  const [decisionNotice, setDecisionNotice] = useState(null);

  const effectiveRsvps = useMemo(() => {
    return rsvps.map((rsvp) => {
      const override = rsvp?.id ? statusOverrides[rsvp.id] : null;
      if (!override) return rsvp;
      return {
        ...rsvp,
        status: override.status,
        response: override.response,
        is_confirmed: override.is_confirmed,
      };
    });
  }, [rsvps, statusOverrides]);

  const grouped = useMemo(() => {
    const groups = { yes: [], maybe: [], waitlist: [], pending: [], no: [] };
    effectiveRsvps.forEach(rsvp => {
      const status = rsvp.status || (rsvp.is_confirmed === false && rsvp.response === 'yes' ? 'pending' : rsvp.response) || 'pending';
      if (groups[status]) {
        groups[status].push(rsvp);
      } else {
        groups.pending.push(rsvp);
      }
    });
    return groups;
  }, [effectiveRsvps]);

  const filtered = useMemo(() => {
    return effectiveRsvps.filter(rsvp => {
      const resolvedStatus = rsvp.status || (rsvp.is_confirmed === false && rsvp.response === 'yes' ? 'pending' : rsvp.response) || 'pending';
      const name = rsvp.player_name || rsvp.profiles?.display_name || '';
      const matchesSearch = name.toLowerCase().includes(searchTerm.toLowerCase());
      const matchesFilter = filterStatus === 'all' || resolvedStatus === filterStatus;
      return matchesSearch && matchesFilter;
    });
  }, [effectiveRsvps, searchTerm, filterStatus]);

  const capacity = event?.max_players || 9;
  const confirmed = rsvpSeatCount(grouped.yes);
  const spotsLeft = Math.max(0, capacity - confirmed);

  const handleHostApprovalAction = async (rsvpId, action) => {
    if (!rsvpId || isLoading || pendingRsvpId) return;
    setDecisionNotice(null);

    if (action === 'approve' && typeof onApprove === 'function') {
      setPendingRsvpId(rsvpId);
      try {
        await onApprove(rsvpId);
      } finally {
        setPendingRsvpId(null);
      }
      return;
    }
    if (action === 'decline' && typeof onDecline === 'function') {
      setPendingRsvpId(rsvpId);
      try {
        await onDecline(rsvpId);
      } finally {
        setPendingRsvpId(null);
      }
      return;
    }

    setPendingRsvpId(rsvpId);
    try {
      const outcome = await submitHomeGameRsvpDecision({
        rsvpId,
        action,
        authToken,
        apiBase,
      });
      if (!outcome.ok) {
        if (outcome.status === 409 && outcome.data?.rsvp?.response === 'waitlist') {
          setStatusOverrides((prev) => ({
            ...prev,
            [rsvpId]: { status: 'waitlist', response: 'waitlist', is_confirmed: false },
          }));
        }
        setDecisionNotice({ tone: 'error', text: outcome.message });
        return;
      }

      const nextStatus = action === 'approve' ? 'yes' : 'no';
      setStatusOverrides((prev) => ({
        ...prev,
        [rsvpId]: {
          status: nextStatus,
          response: nextStatus,
          is_confirmed: action === 'approve',
        },
      }));
      setDecisionNotice({ tone: 'success', text: outcome.message });
      onRsvpUpdated?.(outcome.data);
    } finally {
      setPendingRsvpId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Host Exact-Address Privacy Shield Notice */}
      {isHost && (
        <div
          data-testid="rsvp-privacy-shield-banner"
          className="cmd-panel p-3 border border-[#1054AE]/60 bg-[#0B1D36] flex items-start gap-2.5"
        >
          <Shield size={16} className="text-[#F2F7FF] mt-0.5 shrink-0" />
          <p className="text-xs text-[#DCE8F5] leading-relaxed">
            {tPlayer('hg_privacy_shield_notice', locale)}
          </p>
        </div>
      )}

      {decisionNotice && (
        <div
          role="status"
          data-testid="rsvp-decision-notice"
          className={`cmd-panel p-3 border text-xs font-semibold ${
            decisionNotice.tone === 'error'
              ? 'border-[#EF4444]/60 text-[#FCA5A5] bg-[#2A0A0A]'
              : 'border-[#1054AE] text-[#F2F7FF] bg-[#0C2A4A]'
          }`}
        >
          {decisionNotice.text}
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-5 gap-3">
        {Object.entries(RSVP_STATUS || {}).map(([key, config]) => {
          const Icon = config.icon;
          const count = grouped[key]?.length || 0;
          return (
            <button
              type="button"
              key={key}
              onClick={() => setFilterStatus(filterStatus === key ? 'all' : key)}
              className={`cmd-panel min-h-[44px] p-3 text-center transition-colors ${
                filterStatus === key ? 'ring-1 ring-[#1054AE]' : ''
              }`}
            >
              <Icon size={18} className="mx-auto mb-1" style={{ color: config.color }} />
              <p className="text-lg font-bold text-white">{count}</p>
              <p className="text-xs text-[#9FB3C8]">{config.label}</p>
            </button>
          );
        })}
      </div>

      {/* Capacity Bar */}
      <div className="cmd-panel p-3">
        <div className="flex items-center justify-between text-sm mb-2">
          <span className="text-[#9FB3C8]">Capacity</span>
          <span className="text-white font-medium">
            {confirmed} / {capacity}
            {spotsLeft > 0 && (
              <span className="text-[#F2F7FF] ml-2">({spotsLeft} Spots Left)</span>
            )}
            {spotsLeft <= 0 && (
              <span className="text-[#EF4444] ml-2">(Full)</span>
            )}
          </span>
        </div>
        <div className="w-full h-2 bg-[#0B1426] rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all"
            style={{
              width: `${Math.min((confirmed / capacity) * 100, 100)}%`,
              backgroundColor: confirmed >= capacity ? '#EF4444' : '#1054AE'
            }}
          />
        </div>
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9FB3C8]" />
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="Search Players..."
          className="w-full min-h-[44px] pl-10 pr-4 py-2.5 cmd-input"
        />
      </div>

      {/* RSVP List */}
      <div className="cmd-panel overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-8 text-center">
            <Users size={36} className="mx-auto text-[#8FA6BE] mb-2" />
            <p className="text-[#9FB3C8]">
              {searchTerm || filterStatus !== 'all'
                ? 'No Matching RSVPs'
                : 'No RSVPs Yet'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#445E77]">
            {filtered.map(rsvp => {
              const resolvedStatus = rsvp.status || (rsvp.is_confirmed === false && rsvp.response === 'yes' ? 'pending' : rsvp.response) || 'pending';
              const playerName = rsvp.player_name || rsvp.profiles?.display_name || 'Unknown';
              const config = RSVP_STATUS[resolvedStatus] || RSVP_STATUS.pending;
              const isExpanded = expandedRsvp === rsvp.id;
              const guestCount = rsvpGuestCount(rsvp);
              const rowBusy = isLoading || pendingRsvpId === rsvp.id;
              const awaitingApproval = resolvedStatus === 'pending' || resolvedStatus === 'waitlist' || resolvedStatus === 'maybe';

              return (
                <div key={rsvp.id} className="p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      {/* Avatar */}
                      <div className="w-10 h-10 rounded-full bg-[#0D192E] flex items-center justify-center shrink-0">
                        {rsvp.profiles?.avatar_url ? (
                          <img
                            src={rsvp.profiles.avatar_url}
                            alt=""
                            className="w-10 h-10 rounded-full object-cover"
                          />
                        ) : (
                          <Users size={18} className="text-[#9FB3C8]" />
                        )}
                      </div>

                      {/* Info */}
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-white">{playerName}</span>
                          <span
                            className="px-2 py-0.5 rounded text-xs font-medium"
                            style={{ backgroundColor: `${config.color}20`, color: config.color }}
                          >
                            {config.label}
                          </span>
                          {guestCount > 0 && (
                            <span className="text-xs text-[#9FB3C8]">+{guestCount} Guest(s)</span>
                          )}
                        </div>
                        {rsvp.message && (
                          <p className="text-xs text-[#9FB3C8] mt-0.5 flex items-center gap-1">
                            <MessageSquare size={12} />
                            {rsvp.message.length > 50 ? rsvp.message.slice(0, 50) + '...' : rsvp.message}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Host Actions */}
                    <div className="flex items-center gap-2">
                      {isHost && onSendMessage && rsvp.user_id && (
                        <button
                          type="button"
                          onClick={() => onSendMessage(rsvp.user_id)}
                          className="min-h-[44px] min-w-[44px] p-2.5 rounded-lg border border-[#445E77] text-[#F2F7FF] hover:border-[#1054AE] transition-colors flex items-center justify-center"
                          title="Message Player"
                          aria-label="Message Player"
                        >
                          <MessageSquare size={16} />
                        </button>
                      )}
                      {isHost && awaitingApproval && (
                        <>
                          <button
                            type="button"
                            data-testid={`rsvp-approve-${rsvp.id}`}
                            onClick={() => handleHostApprovalAction(rsvp.id, 'approve')}
                            disabled={rowBusy}
                            className="min-h-[44px] min-w-[44px] px-3 py-2 rounded-lg border border-[#1054AE] bg-[#0C2A4A] text-[#F2F7FF] hover:bg-[#1054AE] transition-colors disabled:opacity-50 flex items-center gap-1.5 text-xs font-semibold"
                            title={tPlayer('hg_rsvp_approve', locale)}
                          >
                            <Check size={16} />
                            <span className="hidden sm:inline">{tPlayer('hg_rsvp_approve', locale)}</span>
                          </button>
                          {resolvedStatus === 'pending' && typeof onWaitlist === 'function' && (
                            <button
                              type="button"
                              onClick={() => onWaitlist(rsvp.id)}
                              disabled={rowBusy}
                              className="min-h-[44px] min-w-[44px] p-2.5 rounded-lg border border-[#445E77] text-[#F2F7FF] hover:border-[#1054AE] transition-colors disabled:opacity-50 flex items-center justify-center"
                              title="Waitlist"
                              aria-label="Waitlist"
                            >
                              <Clock size={16} />
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid={`rsvp-decline-${rsvp.id}`}
                            onClick={() => handleHostApprovalAction(rsvp.id, 'decline')}
                            disabled={rowBusy}
                            className="min-h-[44px] min-w-[44px] px-3 py-2 rounded-lg border border-[#445E77] text-[#EF4444] hover:border-[#EF4444] transition-colors disabled:opacity-50 flex items-center gap-1.5 text-xs font-semibold"
                            title={tPlayer('hg_rsvp_decline', locale)}
                          >
                            <X size={16} />
                            <span className="hidden sm:inline">{tPlayer('hg_rsvp_decline', locale)}</span>
                          </button>
                        </>
                      )}

                      {isHost && !awaitingApproval && typeof onRemove === 'function' && (
                        <button
                          type="button"
                          onClick={() => onRemove(rsvp.id)}
                          disabled={rowBusy}
                          className="min-h-[44px] min-w-[44px] p-2.5 rounded-lg border border-[#445E77] text-[#EF4444] hover:border-[#EF4444] transition-colors disabled:opacity-50 flex items-center justify-center"
                          title="Remove"
                          aria-label="Remove"
                        >
                          <UserX size={16} />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setExpandedRsvp(isExpanded ? null : rsvp.id)}
                        className="min-h-[44px] min-w-[44px] p-2.5 rounded-lg text-[#9FB3C8] hover:text-white transition-colors flex items-center justify-center"
                        aria-label={isExpanded ? 'Collapse RSVP Details' : 'Expand RSVP Details'}
                      >
                        {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                      </button>
                    </div>
                  </div>

                  {/* Expanded Details */}
                  {isExpanded && (
                    <div className="mt-3 pl-13 pt-3 border-t border-[#445E77]/50 text-sm">
                      <div className="grid grid-cols-2 gap-2 text-[#9FB3C8]">
                        <div>Status: <span className="text-white">{config.label}</span></div>
                        {guestCount > 0 && (
                          <div>Guests: <span className="text-white">{guestCount}</span></div>
                        )}
                        {rsvp.seat_assignment && (
                          <div>Seat: <span className="text-white">{rsvp.seat_assignment}</span></div>
                        )}
                        {rsvp.created_at && (
                          <div>
                            RSVP Date: <span className="text-white">
                              {new Date(rsvp.created_at).toLocaleDateString()}
                            </span>
                          </div>
                        )}
                      </div>
                      {rsvp.message && (
                        <div className="mt-2">
                          <span className="text-[#9FB3C8]">Message:</span>
                          <p className="text-white mt-1">{rsvp.message}</p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
