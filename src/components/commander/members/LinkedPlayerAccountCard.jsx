/**
 * LinkedPlayerAccountCard
 * Manages the link between a club member (commander_members.user_id) and a
 * Smarter.Poker player account (profiles.id). Uses #SmarterDesign satin
 * primitives (SatinPanel, SatinButton). No emojis, no em-dashes.
 */
import { useState, useEffect, useRef } from 'react';
import { Link2, Unlink, Search, Loader2, UserCheck, AlertTriangle, X, RefreshCw, Send } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import useDebounce from '../../../hooks/useDebounce';

function profileTitle(profile) {
  if (!profile) return 'Smarter.Poker Player';
  return profile.display_full_name || profile.full_name || profile.display_name || profile.username || 'Smarter.Poker Player';
}

function profileBirthSubtitle(profile) {
  if (profile?.birth_month_year) return `Born ${profile.birth_month_year}`;
  return 'Birthdate Not On File';
}

function profileInitials(profile) {
  const name = profileTitle(profile).trim();
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return name.slice(0, 2).toUpperCase() || 'SP';
}

function extractError(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const NOTE_SELF_EXCLUSION_RE = /\[SELF_EXCLUSION:([^\]]+)\]/i;

function hasActiveSelfExclusionNote(notes) {
  const match = String(notes || '').match(NOTE_SELF_EXCLUSION_RE);
  if (!match) return false;
  const untilMatch = match[1].match(/(?:^|;)until=([^;]+)/i);
  if (!untilMatch) return true;
  const rawUntil = untilMatch[1].trim();
  if (!rawUntil || rawUntil.toLowerCase() === 'permanent') return true;
  const expMs = new Date(rawUntil).getTime();
  return Number.isNaN(expMs) || expMs > Date.now();
}

function describeSmsOutcomeNote(data) {
  if (!data || data.sms_sent) return null;
  if (data.sms_suppressed || data.sms_reason === 'sms_suppressed') {
    return 'SMS Skipped: Carrier Refused This Number';
  }
  if (data.sms_opted_out || data.sms_reason === 'sms_opted_out') {
    return 'SMS Skipped: Number Opted Out';
  }
  if (data.sms_reason === 'sms_rate_limited') {
    return 'SMS Skipped: Rate Limit Reached';
  }
  if (data.sms_reason === 'venue_sms_disabled') {
    return 'SMS Skipped: Club SMS Notifications Disabled';
  }
  if (data.sms_reason === 'destination_blocked' || data.sms_reason === 'invalid_phone') {
    return 'SMS Skipped: Unsupported Phone Number';
  }
  if (data.sms_reason === 'missing_phone') {
    return 'SMS Skipped: No Phone Number On File';
  }
  if (data.sms_reason === 'sms_unconfigured') {
    return 'SMS Unavailable On This Server';
  }
  if (data.sms_reason === 'skipped_by_staff') {
    return 'SMS Invite Disabled By Staff';
  }
  if (
    data.sms_reason === 'suppression_check_failed' ||
    data.sms_reason === 'preferences_check_failed' ||
    data.sms_reason === 'rate_limit_unavailable'
  ) {
    return 'SMS Skipped: Safety Check Unavailable';
  }
  if (data.sms_reason === 'invite_token_error') {
    return 'SMS Skipped: Invite Token Unavailable';
  }
  if (data.sms_reason === 'sms_send_failed' || data.sms_reason === 'sms_network_error') {
    return 'SMS Delivery Failed';
  }
  return null;
}

export default function LinkedPlayerAccountCard({
  member,
  linkedProfile,
  venueId,
  canManage = false,
  isExcluded = false,
  requestConfirm,
  onUpdated,
  onLinked,
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebounce(query, 250);
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [actionError, setActionError] = useState('');
  const [saving, setSaving] = useState(false);
  const [sendSms, setSendSms] = useState(Boolean(member?.phone));
  const [resendingInvite, setResendingInvite] = useState(false);
  const [inviteFeedback, setInviteFeedback] = useState(null);
  const savingRef = useRef(false);
  const resendingRef = useRef(false);
  const mountedRef = useRef(true);
  const activeMemberIdRef = useRef(member?.id ?? null);
  const resendReqIdRef = useRef(0);
  const inputRef = useRef(null);

  activeMemberIdRef.current = member?.id ?? null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    resendReqIdRef.current += 1;
    resendingRef.current = false;
    setResendingInvite(false);
    setSendSms(Boolean(member?.phone));
    setInviteFeedback(null);
    setActionError('');
  }, [member?.id]);

  useEffect(() => {
    setSendSms(Boolean(member?.phone));
  }, [member?.phone]);

  useEffect(() => {
    if (pickerOpen && inputRef.current) {
      inputRef.current.focus();
    }
  }, [pickerOpen]);

  useEffect(() => {
    if (!pickerOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !savingRef.current) {
        setPickerOpen(false);
        setActionError('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pickerOpen]);

  useEffect(() => {
    if (!pickerOpen) return undefined;
    const trimmed = debouncedQuery.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setSearchError('');
      setSearching(false);
      return undefined;
    }

    const controller = new AbortController();
    let active = true;
    setSearching(true);
    setSearchError('');

    (async () => {
      try {
        const res = await commanderFetch(
          `/api/commander/members/profiles-search?q=${encodeURIComponent(trimmed)}&venue_id=${encodeURIComponent(venueId || '')}&limit=10`,
          { signal: controller.signal }
        );
        const json = await readJson(res);
        if (!active) return;
        if (!res.ok || !json?.success) {
          setSearchError(extractError(json, 'Could Not Search Player Accounts'));
          setResults([]);
        } else {
          const list = Array.isArray(apiData(json).profiles) ? apiData(json).profiles : [];
          setResults(list);
        }
      } catch (err) {
        if (!active || err?.name === 'AbortError') return;
        setSearchError('Could Not Reach Player Account Search');
        setResults([]);
      } finally {
        if (active) setSearching(false);
      }
    })();

    return () => {
      active = false;
      controller.abort();
    };
  }, [pickerOpen, debouncedQuery, venueId]);

  const submitLinkChange = async (targetUserId, successText) => {
    if (!member?.id || savingRef.current || resendingRef.current) return;
    const reqMemberId = member.id;
    savingRef.current = true;
    setSaving(true);
    setActionError('');
    try {
      const res = await commanderFetch(`/api/commander/members/${reqMemberId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: targetUserId }),
      });
      const json = await readJson(res);
      const isStaleMember = !mountedRef.current || activeMemberIdRef.current !== reqMemberId;
      if (!res.ok || !json?.success) {
        if (!isStaleMember) {
          setActionError(extractError(json, 'Could Not Update Player Account Link'));
        }
        return;
      }
      if (isStaleMember) {
        broadcastChange('members');
        return;
      }
      const data = apiData(json);
      setPickerOpen(false);
      setQuery('');
      setResults([]);
      if (typeof onUpdated === 'function') {
        onUpdated({
          member: data.member || null,
          linkedProfile: data.linked_profile ?? null,
          message: successText,
        });
      }
    } catch (_err) {
      if (mountedRef.current && activeMemberIdRef.current === reqMemberId) {
        setActionError('Network Error While Saving Player Account Link');
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleLink = (profile) => {
    if (!profile?.id) return;
    const label = profileTitle(profile);
    submitLinkChange(profile.id, `Linked To ${label}`);
  };

  const handleUnlink = async () => {
    if (!member?.user_id || savingRef.current) return;
    const label = profileTitle(linkedProfile);
    if (typeof requestConfirm === 'function') {
      const confirmed = await requestConfirm({
        title: 'Unlink Player Account?',
        message: `Unlink ${label} From This Club Member? Push Notifications, In-App Messages, And Self Check-In Account Recognition Will Stop Until Relinked.`,
        confirmText: 'Unlink Account',
        tone: 'danger',
      });
      if (!confirmed) return;
    }
    await submitLinkChange(null, 'Player Account Unlinked');
  };

  const isLinked = Boolean(member?.user_id);
  const memberStatusLower = String(member?.membership_status || '').trim().toLowerCase();
  const isRestrictedMember = Boolean(
    isExcluded ||
    ['banned', 'suspended', 'self_excluded'].includes(memberStatusLower) ||
    hasActiveSelfExclusionNote(member?.notes)
  );
  const hasValidEmail = Boolean(member?.email && EMAIL_RE.test(String(member.email).trim()));
  const hasPhone = Boolean(member?.phone && String(member.phone).trim());
  const canResendInvite = !isRestrictedMember && hasValidEmail;

  const handleResendInvite = async () => {
    if (!member?.id || !canResendInvite || resendingRef.current || savingRef.current) return;
    const reqMemberId = member.id;
    const reqId = resendReqIdRef.current + 1;
    resendReqIdRef.current = reqId;
    resendingRef.current = true;
    setResendingInvite(true);
    setActionError('');
    setInviteFeedback(null);
    try {
      const res = await commanderFetch(
        `/api/commander/members/${encodeURIComponent(reqMemberId)}/resend-invite`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ send_sms: hasPhone ? sendSms : false }),
        },
      );
      const json = await readJson(res);
      if (!mountedRef.current || activeMemberIdRef.current !== reqMemberId || resendReqIdRef.current !== reqId) {
        return;
      }
      if (!res.ok || !json?.success) {
        setActionError(extractError(json, 'Could Not Resend Smarter.Poker Invite'));
        return;
      }
      const data = apiData(json);
      const smsNote = describeSmsOutcomeNote(data);
      if (data.mode === 'linked_existing') {
        if (data.linked === false) {
          setActionError(extractError(json, 'That Smarter.Poker Account Is Already Linked To Another Member At This Venue'));
          return;
        }
        const notified = Boolean(data.email_sent || data.sms_sent);
        const msg = data.email_sent && data.sms_sent
          ? 'Existing Account Linked & Notified (Email & SMS)'
          : data.email_sent
            ? 'Existing Account Linked & Confirmation Emailed'
            : data.sms_sent
              ? 'Existing Account Linked & Confirmation Texted'
              : 'Existing Account Linked, Notification Delivery Unavailable';
        setInviteFeedback({ tone: notified ? 'ok' : 'warn', text: msg, note: smsNote });
        if (typeof onUpdated === 'function') {
          onUpdated({
            member: data.member || null,
            linkedProfile: data.linked_profile ?? null,
            message: msg,
          });
        }
        if (typeof onLinked === 'function' && data.member) {
          onLinked(data.member);
        }
        return;
      }

      const mainMsg = data.email_sent && data.sms_sent
        ? 'Smarter.Poker Invite Sent By Email & SMS'
        : data.email_sent
          ? 'Smarter.Poker Invite Emailed To Member'
          : data.sms_sent
            ? 'Smarter.Poker Invite Texted To Member'
            : 'Invite Refreshed, Delivery Unavailable Right Now';
      setInviteFeedback({
        tone: (data.email_sent || data.sms_sent) ? 'ok' : 'warn',
        text: mainMsg,
        note: smsNote,
      });
    } catch {
      if (mountedRef.current && activeMemberIdRef.current === reqMemberId && resendReqIdRef.current === reqId) {
        setActionError('Network Error While Resending Smarter.Poker Invite');
      }
    } finally {
      if (resendReqIdRef.current === reqId) {
        resendingRef.current = false;
        if (mountedRef.current) setResendingInvite(false);
      }
    }
  };

  return (
    <SatinPanel depth="raised" className="rounded-xl p-4 space-y-3" data-testid="linked-player-account-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Link2 className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
          <div>
            <h3 className="text-sm font-bold text-[#F2F7FF]">Smarter.Poker Player Account</h3>
            <p className="text-xs text-[#BDD0E2]">
              {isLinked
                ? 'Push Messages, In-App Alerts, Self Check-In, And Player Insights Are Connected.'
                : 'Link A Smarter.Poker Account To Enable Push Messages, In-App Alerts, Self Check-In, And Player Insights.'}
            </p>
          </div>
        </div>
        <span
          className={`text-[11px] font-bold px-2.5 py-1 rounded-full ${
            isLinked
              ? 'bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/40'
              : 'bg-[#132A42] text-[#9FB3C8] border border-[#445E77]'
          }`}
        >
          {isLinked ? 'Linked' : 'Not Linked'}
        </span>
      </div>

      {isLinked && (
        <SatinPanel depth="inset" className="rounded-lg p-3 flex flex-wrap items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-[#0C55C0]/25 border border-[#445E77] flex items-center justify-center overflow-hidden flex-shrink-0">
            {linkedProfile?.avatar_url ? (
              <img
                src={linkedProfile.avatar_url}
                alt={profileTitle(linkedProfile)}
                className="w-10 h-10 rounded-full object-cover"
              />
            ) : (
              <span className="text-xs font-bold text-[#F2F7FF]">{profileInitials(linkedProfile)}</span>
            )}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-[#F2F7FF] truncate">{profileTitle(linkedProfile)}</p>
            <p className="text-xs text-[#BDD0E2] truncate">
              {profileBirthSubtitle(linkedProfile)}
            </p>
          </div>
          {canManage && (
            <div className="flex items-center gap-2">
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={() => { setActionError(''); setPickerOpen((prev) => !prev); }}
              >
                <RefreshCw className="w-3.5 h-3.5 mr-1.5 inline" />
                Change Account
              </SatinButton>
              <SatinButton
                variant="danger"
                size="sm"
                disabled={saving}
                onClick={handleUnlink}
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 mr-1.5 inline animate-spin" /> : <Unlink className="w-3.5 h-3.5 mr-1.5 inline" />}
                Unlink
              </SatinButton>
            </div>
          )}
        </SatinPanel>
      )}

      {!isLinked && canManage && !pickerOpen && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <SatinButton
              variant="primary"
              size="sm"
              disabled={saving || resendingInvite}
              onClick={() => { setActionError(''); setInviteFeedback(null); setPickerOpen(true); }}
            >
              <Link2 className="w-3.5 h-3.5 mr-1.5 inline" />
              Link Player Account
            </SatinButton>
            {canResendInvite && (
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={saving || resendingInvite}
                onClick={handleResendInvite}
                data-testid="resend-member-invite-button"
              >
                {resendingInvite ? <Loader2 className="w-3.5 h-3.5 mr-1.5 inline animate-spin" /> : <Send className="w-3.5 h-3.5 mr-1.5 inline" />}
                {resendingInvite ? 'Sending Invite...' : 'Resend Smarter.Poker Invite'}
              </SatinButton>
            )}
          </div>
          {canResendInvite && hasPhone && (
            <label className="inline-flex items-center gap-2 text-xs text-[#BDD0E2] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={sendSms}
                onChange={(e) => setSendSms(e.target.checked)}
                data-testid="resend-invite-sms-toggle"
                className="w-4 h-4 rounded border-[#5A7590] bg-[#132A42] accent-[#1054AE]"
              />
              <span>Also Text Link To Phone</span>
            </label>
          )}
          {!isRestrictedMember && !hasValidEmail && (
            <p className="text-[11px] text-[#9FB3C8]">
              Add A Valid Email Address To Send A Smarter.Poker Invite.
            </p>
          )}
        </div>
      )}

      {inviteFeedback && (
        <div
          role="status"
          className={`rounded-lg px-3 py-2 text-xs border ${
            inviteFeedback.tone === 'ok'
              ? 'bg-[#0C55C0]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
          }`}
        >
          <div>{inviteFeedback.text}</div>
          {inviteFeedback.note && (
            <div className="text-[11px] text-[#9FB3C8] mt-0.5">{inviteFeedback.note}</div>
          )}
        </div>
      )}

      {!canManage && (
        <p className="text-xs text-[#9FB3C8]">
          Linking Or Unlinking Player Accounts Is Available To Front Desk, Cashier, Floor, Managers, And Owners.
        </p>
      )}

      {actionError && (
        <div className="flex items-center gap-2 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 px-3 py-2 text-xs text-[#FCA5A5]" role="alert">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 text-[#EF4444]" />
          <span>{actionError}</span>
        </div>
      )}

      {pickerOpen && canManage && (
        <SatinPanel depth="inset" className="rounded-lg p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#F2F7FF]">
              {isLinked ? 'Switch Linked Smarter.Poker Account' : 'Find Smarter.Poker Player Account'}
            </span>
            <SatinButton
              variant="ghost"
              size="sm"
              disabled={saving}
              aria-label="Close Player Account Picker"
              onClick={() => { setPickerOpen(false); setActionError(''); }}
            >
              <X className="w-3.5 h-3.5" />
            </SatinButton>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search By Player Name..."
              aria-label="Search Smarter.Poker Player Accounts"
              className="w-full pl-9 pr-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE]"
            />
          </div>

          {query.trim().length > 0 && query.trim().length < 2 && (
            <p className="text-xs text-[#9FB3C8]">Type At Least 2 Characters To Search.</p>
          )}

          {searching && (
            <div className="flex items-center gap-2 py-2 text-xs text-[#BDD0E2]">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F2F7FF]" />
              <span>Searching Accounts...</span>
            </div>
          )}

          {searchError && (
            <p className="text-xs text-[#FCA5A5]" role="alert">{searchError}</p>
          )}

          {!searching && !searchError && debouncedQuery.trim().length >= 2 && results.length === 0 && (
            <p className="text-xs text-[#9FB3C8]">No Matching Player Accounts Found.</p>
          )}

          {results.length > 0 && (
            <div className="space-y-1.5 max-h-60 overflow-y-auto">
              {results.map((p) => {
                const isCurrent = member?.user_id && String(member.user_id) === String(p.id);
                const takenByOther = p.linked_member && String(p.linked_member.id) !== String(member?.id);
                return (
                  <SatinPanel key={p.id} depth="row" className="rounded-lg px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-[#F2F7FF] truncate">{profileTitle(p)}</p>
                      <p className="text-xs text-[#BDD0E2] truncate">
                        {profileBirthSubtitle(p)}
                      </p>
                    </div>
                    {isCurrent ? (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#F2F7FF]">
                        <UserCheck className="w-3.5 h-3.5" /> Current
                      </span>
                    ) : takenByOther ? (
                      <span className="text-[11px] text-[#9FB3C8] text-right">
                        Linked To {p.linked_member.name}
                      </span>
                    ) : (
                      <SatinButton
                        variant="primary"
                        size="sm"
                        disabled={saving}
                        onClick={() => handleLink(p)}
                      >
                        {saving ? 'Saving...' : 'Link Account'}
                      </SatinButton>
                    )}
                  </SatinPanel>
                );
              })}
            </div>
          )}
        </SatinPanel>
      )}
    </SatinPanel>
  );
}
