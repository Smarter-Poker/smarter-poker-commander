/**
 * Unified Multi-Surface Broadcast & Announcements Composer
 * Targets Room TVs, Kiosk, Dealer Tablets, and Player SMS / Push / In-App / Email
 * #SMARTERDESIGN theme
 */
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Send,
  Users,
  Clock,
  CheckCircle,
  Loader2,
  Tv,
  Bell,
  MessageSquare,
  Smartphone,
  Mail,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  Megaphone,
  AlertTriangle,
  Copy,
  Trash2
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, asArray, asNumber, readJson, apiError } from '../../src/lib/commander/apiShape';
import useClientNow, { formatClientDateTime } from '../../src/hooks/useClientNow';
import { announcementCountLabel } from '../../src/lib/commander/announcementForm';

const QUICK_MESSAGES = [
  { label: 'Game Starting', title: 'New Game Starting', message: 'New Game Starting! Check In At The Desk.', priority: 'high' },
  { label: 'Seat Available', title: 'Seats Open', message: 'Seats Are Now Available. Join The Waitlist!', priority: 'normal' },
  { label: 'Tournament Starting', title: 'Tournament Alert', message: 'Tournament Registration Closing Soon.', priority: 'urgent' },
  { label: 'Food Service', title: 'Kitchen Open', message: 'Food Service Now Available. See Staff To Order.', priority: 'normal' },
  { label: 'Last Call', title: 'Last Call', message: 'Last Call For Waitlist Signups.', priority: 'high' },
  { label: 'High-Hand Bonus', title: 'High-Hand Promotion', message: 'New High-Hand Promotion Starting Now!', priority: 'high' }
];

const PRIORITIES = [
  { value: 'urgent', label: 'Urgent', color: '#EF4444' },
  { value: 'high', label: 'Important', color: '#F2F7FF' },
  { value: 'normal', label: 'Normal', color: '#F2F7FF' },
  { value: 'low', label: 'Low', color: '#93A9C0' }
];

const EXPIRY_PRESETS = [
  { value: '15m', label: '15m', minutes: 15 },
  { value: '30m', label: '30m', minutes: 30 },
  { value: '1h', label: '1h', minutes: 60 },
  { value: 'eod', label: 'End Of Day', minutes: null },
  { value: 'none', label: 'No Expiry', minutes: 0 }
];

const CHANNELS = [
  { id: 'in_app', label: 'In-App', icon: Bell },
  { id: 'push', label: 'Push', icon: Smartphone },
  { id: 'sms', label: 'SMS', icon: MessageSquare },
  { id: 'email', label: 'Email', icon: Mail }
];

const GAME_FILTERS = [
  { value: 'all', label: 'All Games' },
  { value: 'nlhe', label: 'NLH' },
  { value: 'plo', label: 'PLO' },
  { value: 'mixed', label: 'Mixed' }
];

const HELP_STEPS = [
  {
    title: 'Choose Broadcast Surfaces',
    body: 'Send Simultaneously To Room TVs, Kiosk, Dealer Tablets, And Active Players Via SMS, Push, Or In-App.'
  },
  {
    title: 'Preview Audience Reach',
    body: 'Filter Players By Waitlist, Seated, Or Game Type And Confirm Exact Reach Before Sending.'
  },
  {
    title: 'Reuse Or Retry Broadcasts',
    body: 'View Persistent TV And Player Delivery History Below To Reuse Past Messages Or Retry Failed Deliveries.'
  }
];

function extractApiError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function computeExpiryIso(preset) {
  if (preset === 'none') return null;
  const now = new Date();
  if (preset === 'eod') {
    const eod = new Date(now);
    eod.setHours(23, 59, 59, 0);
    return eod.toISOString();
  }
  const found = EXPIRY_PRESETS.find(p => p.value === preset);
  if (!found || !found.minutes) return null;
  return new Date(now.getTime() + found.minutes * 60000).toISOString();
}

export default function CommanderAnnouncementsPage() {
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  useEffect(() => { busEmit.sessionStart('commander-announcements'); }, []);

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [venue, setVenue] = useState(null);

  // Composer state
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [priority, setPriority] = useState('normal');
  const [expiryPreset, setExpiryPreset] = useState('1h');
  const [targetTvKiosk, setTargetTvKiosk] = useState(true);
  const [targetPlayers, setTargetPlayers] = useState(true);
  const [sendTo, setSendTo] = useState('all'); // 'all', 'waitlist', 'seated'
  const [gameFilter, setGameFilter] = useState('all');
  const [channels, setChannels] = useState(['in_app', 'push']);
  const [audiencePreview, setAudiencePreview] = useState({ count: null, loading: false });

  // Submit & feedback state
  const [sending, setSending] = useState(false);
  const [success, setSuccess] = useState(null);
  const [error, setError] = useState(null);

  // Persistent broadcast history state
  const [tvAnnouncements, setTvAnnouncements] = useState([]);
  // The list holds scheduled rows too; the count says which are on the TVs now.
  const [nowMs] = useClientNow({ asNumber: true, intervalMs: 30000 });
  const [playerBroadcasts, setPlayerBroadcasts] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [retryingId, setRetryingId] = useState(null);

  // Auto-dismiss success alert safely (AN-P0-6)
  useEffect(() => {
    if (!success) return undefined;
    const t = setTimeout(() => setSuccess(null), 5000);
    return () => clearTimeout(t);
  }, [success]);

  // Check staff session
  useEffect(() => {
    const storedStaff = getStaffSession();
    if (!storedStaff) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }

    try {
      const staffData = JSON.parse(storedStaff);
      if (!staffData.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(staffData);
      setVenueId(staffData.venue_id);
      if (staffData.venue_name) {
        setVenue({ id: staffData.venue_id, name: staffData.venue_name });
      }
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  const fetchHistory = useCallback(async (signal = null, silent = false) => {
    if (!venueId) return;
    if (!silent) setHistoryLoading(true);
    try {
      const safeSignal = signal instanceof AbortSignal ? signal : undefined;
      const opts = safeSignal ? { signal: safeSignal } : {};
      const [tvRes, notifRes] = await Promise.all([
        commanderFetch(`/api/commander/announcements?venue_id=${venueId}&include_scheduled=1`, opts),
        commanderFetch('/api/commander/notifications/my?notification_type=announcement&limit=30', opts)
      ]);
      const [tvJson, notifJson] = await Promise.all([readJson(tvRes), readJson(notifRes)]);

      if (!tvRes.ok || tvJson?.success === false) {
        setLoadError(apiError(tvRes, tvJson, 'Announcements'));
      } else {
        setLoadError(null);
        setTvAnnouncements(asArray(tvJson?.data));
      }
      if (notifRes.ok && notifJson?.success) {
        const notifPayload = apiData(notifJson);
        setPlayerBroadcasts(asArray(notifPayload.notifications));
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('Fetch broadcast history failed:', err);
        setLoadError('Could Not Load Announcements');
      }
    } finally {
      setHistoryLoading(false);
    }
  }, [venueId]);

  const fetchAudiencePreview = useCallback(async (signal = null) => {
    if (!venueId || !targetPlayers) {
      setAudiencePreview({ count: null, loading: false });
      return;
    }
    setAudiencePreview(prev => ({ ...prev, loading: true }));
    try {
      const safeSignal = signal instanceof AbortSignal ? signal : undefined;
      const qs = new URLSearchParams({
        preview: '1',
        venue_id: String(venueId),
        target: sendTo,
        ...(gameFilter !== 'all' ? { game_type: gameFilter } : {})
      });
      const res = await commanderFetch(`/api/commander/notifications/send?${qs.toString()}`, {
        ...(safeSignal ? { signal: safeSignal } : {})
      });
      const json = await readJson(res);
      if (res.ok && json?.success) {
        const payload = apiData(json);
        setAudiencePreview({ count: asNumber(payload.recipient_count, 0), loading: false });
      } else {
        setAudiencePreview({ count: null, loading: false });
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setAudiencePreview({ count: null, loading: false });
      }
    }
  }, [venueId, targetPlayers, sendTo, gameFilter]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchHistory(ctrl.signal, false);
    return () => ctrl.abort();
  }, [venueId, fetchHistory]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchAudiencePreview(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, fetchAudiencePreview]);

  // Subscribe to real-time sync for announcements & notifications (AN-P0-5)
  useCommanderSync(venueId || '', () => fetchHistory(null, true), {
    entities: ['announcements', 'notifications']
  });

  function toggleChannel(channelId) {
    setChannels(prev => {
      if (prev.includes(channelId)) {
        return prev.length > 1 ? prev.filter(c => c !== channelId) : prev;
      }
      return [...prev, channelId];
    });
  }

  async function executeBroadcast() {
    setSending(true);
    setError(null);
    setSuccess(null);

    const trimmedMsg = message.trim();
    const trimmedTitle = title.trim();
    const resultsSummary = [];
    const errorsSummary = [];

    try {
      // Surface 1: Room TVs, Kiosk & Dealer Tablets
      if (targetTvKiosk) {
        const expiresAt = computeExpiryIso(expiryPreset);
        const tvRes = await commanderFetch('/api/commander/announcements', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            venue_id: venueId,
            title: trimmedTitle || null,
            message: trimmedMsg,
            type: 'announcement',
            priority,
            expires_at: expiresAt
          })
        });
        const tvJson = await readJson(tvRes);
        if (!tvRes.ok || tvJson?.success === false) {
          errorsSummary.push(extractApiError(tvJson, `TV Publish Failed (${tvRes.status})`));
        } else {
          resultsSummary.push('Published To Room TVs & Dealer Tablets');
          broadcastChange('announcements');
        }
      }

      // Surface 2: Player Alerts (In-App / Push / SMS / Email)
      if (targetPlayers) {
        const pRes = await commanderFetch('/api/commander/notifications/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            venue_id: venueId,
            title: trimmedTitle || undefined,
            message: trimmedMsg,
            target: sendTo,
            game_type: gameFilter !== 'all' ? gameFilter : undefined,
            channels,
            type: 'announcement',
            metadata: { priority, surfaces: targetTvKiosk ? ['tv', 'kiosk', 'players'] : ['players'] }
          })
        });
        const pJson = await readJson(pRes);
        if (!pRes.ok || pJson?.success === false) {
          errorsSummary.push(extractApiError(pJson, `Player Broadcast Failed (${pRes.status})`));
        } else {
          const payload = apiData(pJson);
          const sentCount = asNumber(payload.sent_count, 0);
          const failCount = asNumber(payload.failed_count, 0);
          resultsSummary.push(
            failCount > 0
              ? `Sent ${sentCount} Player Alerts (${failCount} Failed)`
              : `Sent ${sentCount} Player Alerts`
          );
          broadcastChange('notifications');
        }
      }

      if (errorsSummary.length > 0 && resultsSummary.length === 0) {
        setError(errorsSummary.join(' • '));
        return;
      }

      if (errorsSummary.length > 0) {
        setError(errorsSummary.join(' • '));
      }
      if (resultsSummary.length > 0) {
        setSuccess(resultsSummary.join(' • '));
        setTitle('');
        setMessage('');
        busEmit.celebration('confetti');
        await fetchHistory(null, true);
      }
    } catch (err) {
      console.warn('Broadcast failed:', err);
      setError('Connection Error. Please Try Again.');
    } finally {
      setSending(false);
    }
  }

  function handleSend() {
    if (!message.trim()) return;
    if (!targetTvKiosk && !targetPlayers) {
      setError('Select At Least One Target Surface.');
      return;
    }

    // Confirm before firing SMS to multiple players
    if (targetPlayers && channels.includes('sms')) {
      const reachText = audiencePreview.count != null
        ? `Approximately ${audiencePreview.count} Player${audiencePreview.count === 1 ? '' : 's'}`
        : 'Selected Venue Players';
      requestConfirm({
        title: 'Confirm SMS Broadcast',
        message: `Send SMS & Selected Alerts To ${reachText}?`,
        confirmLabel: 'Send Broadcast',
        onConfirm: () => executeBroadcast()
      });
      return;
    }

    executeBroadcast();
  }

  function handleQuickMessage(item) {
    setTitle(item.title);
    setMessage(item.message);
    setPriority(item.priority || 'normal');
  }

  function handleReuse(item) {
    setTitle(item.title || '');
    setMessage(item.message || '');
    if (item.priority) setPriority(item.priority);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  async function handleRetryNotification(id) {
    setRetryingId(id);
    setError(null);
    try {
      const res = await commanderFetch('/api/commander/notifications/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, retry_notification_id: id })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setError(extractApiError(json, `Retry Failed (${res.status})`));
        return;
      }
      setSuccess('Notification Delivery Retried');
      await fetchHistory(null, true);
      broadcastChange('notifications');
    } catch {
      setError('Retry Failed. Please Try Again.');
    } finally {
      setRetryingId(null);
    }
  }

  function handleDeleteTvAnnouncement(id) {
    requestConfirm({
      title: 'Remove TV Announcement?',
      message: 'This Will Remove The Announcement From Room TVs And Kiosks.',
      confirmLabel: 'Remove',
      variant: 'danger',
      onConfirm: async () => {
        try {
          const res = await commanderFetch(`/api/commander/announcements?id=${id}`, { method: 'DELETE' });
          const json = await readJson(res);
          if (!res.ok || json?.success === false) {
            setError(extractApiError(json, `Delete Failed (${res.status})`));
            return;
          }
          setTvAnnouncements(prev => prev.filter(a => a.id !== id));
          setSuccess('TV Announcement Removed');
          broadcastChange('announcements');
        } catch {
          setError('Failed To Remove Announcement.');
        }
      }
    });
  }

  const smsEnabled = targetPlayers && channels.includes('sms');
  const smsSegments = message.length === 0 ? 0 : Math.ceil(message.length / 160);
  const overSingleSms = smsEnabled && message.length > 160;

  if (!staff) {
    return (
      <CommanderLayout title={`Announcements | ${venue?.name || 'Commander'}`} backHref="/commander/dashboard?card=displays">
        <div className="cmd-page flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title={`Announcements | ${venue?.name || 'Commander'}`} backHref="/commander/dashboard?card=displays">
      <SEOHead
        title="Commander - Announcements"
        description="Club Commander Multi-Surface Announcements And Broadcast Composer."
        noindex={true}
      />

      <div className="cmd-page">
        <PageBar
          title="Multi-Surface Broadcasts"
          summary="Send Room-Wide Announcements To TV Displays, Kiosks, Dealer Tablets, And Player SMS/Push/In-App Channels."
          steps={HELP_STEPS}
          status={nowMs == null ? `${tvAnnouncements.length} Announcements` : announcementCountLabel(tvAnnouncements, nowMs, 'Live On TVs')}
        >
          <a
            href="/commander/displays/announcements"
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[44px] px-3.5 rounded-lg bg-[#132A42] border border-[#2A4560] hover:border-[#2D53D3] text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5 transition-colors"
          >
            <Tv className="w-4 h-4" />
            Preview TV Display
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={() => router.push('/commander/notifications')}
            className="min-h-[44px] px-3.5 rounded-lg bg-[#132A42] border border-[#2A4560] hover:border-[#2D53D3] text-[#BDD0E2] hover:text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
          >
            <Bell className="w-4 h-4" />
            Notification Center
          </button>
        </PageBar>

        <main className="max-w-3xl mx-auto px-4 py-6 space-y-6">
          {/* Alerts */}
          {success && (
            <div role="status" className="p-4 bg-[#2D53D3]/15 border border-[#2D53D3]/40 rounded-xl flex items-center gap-3">
              <CheckCircle className="w-5 h-5 text-[#F2F7FF] shrink-0" />
              <p className="text-sm text-[#F2F7FF] font-semibold">{success}</p>
            </div>
          )}
          {error && (
            <div role="alert" className="p-4 bg-[#EF4444]/15 border border-[#EF4444]/40 rounded-xl flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 text-[#EF4444] shrink-0" />
              <p className="text-sm text-[#EF4444] font-semibold">{error}</p>
            </div>
          )}
          {loadError && (
            <LoadError message={loadError} onRetry={() => fetchHistory(null, false)} />
          )}

          {/* Unified Multi-Surface Composer */}
          <section className="cmd-panel p-5 border border-[#2A4560] space-y-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <Megaphone className="w-5 h-5 text-[#F2F7FF]" />
                Unified Broadcast Composer
              </h2>
              {targetPlayers && audiencePreview.count !== null && (
                <span className="px-3 py-1 rounded-full bg-[#0C55C0]/25 border border-[#2D53D3]/40 text-xs font-semibold text-[#F2F7FF]">
                  {audiencePreview.loading
                    ? 'Calculating Reach...'
                    : `Will Reach ~${audiencePreview.count} Player${audiencePreview.count === 1 ? '' : 's'}`}
                </span>
              )}
            </div>

            {/* Target Surfaces */}
            <div>
              <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
                Target Surfaces
              </label>
              <div className="grid sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  aria-pressed={targetTvKiosk}
                  onClick={() => setTargetTvKiosk(prev => !prev)}
                  className={`min-h-[48px] px-4 py-2.5 rounded-xl border text-left flex items-center gap-3 transition-colors ${
                    targetTvKiosk
                      ? 'bg-[#0C55C0]/25 border-[#2D53D3] text-white'
                      : 'bg-[#040D18] border-[#2A4560] text-[#93A9C0] hover:border-[#445E77]'
                  }`}
                >
                  <Tv className={`w-5 h-5 shrink-0 ${targetTvKiosk ? 'text-[#F2F7FF]' : 'text-[#7F97B0]'}`} />
                  <div>
                    <p className="text-sm font-semibold">Room TVs, Kiosk & Dealer Tablets</p>
                    <p className="text-xs text-[#93A9C0]">Displays Live On Floor Screens</p>
                  </div>
                </button>
                <button
                  type="button"
                  aria-pressed={targetPlayers}
                  onClick={() => setTargetPlayers(prev => !prev)}
                  className={`min-h-[48px] px-4 py-2.5 rounded-xl border text-left flex items-center gap-3 transition-colors ${
                    targetPlayers
                      ? 'bg-[#0C55C0]/25 border-[#2D53D3] text-white'
                      : 'bg-[#040D18] border-[#2A4560] text-[#93A9C0] hover:border-[#445E77]'
                  }`}
                >
                  <Users className={`w-5 h-5 shrink-0 ${targetPlayers ? 'text-[#F2F7FF]' : 'text-[#7F97B0]'}`} />
                  <div>
                    <p className="text-sm font-semibold">Player Alerts (SMS / Push / In-App)</p>
                    <p className="text-xs text-[#93A9C0]">Direct Reach To Active Players</p>
                  </div>
                </button>
              </div>
            </div>

            {/* Player Audience & Channel Controls */}
            {targetPlayers && (
              <div className="p-4 rounded-xl bg-[#040D18] border border-[#2A4560] space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
                    Player Audience
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { value: 'all', label: 'All Active', icon: Users },
                      { value: 'waitlist', label: 'Waitlist Only', icon: Clock },
                      { value: 'seated', label: 'Seated Only', icon: Users }
                    ].map(({ value, label, icon: Icon }) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={sendTo === value}
                        onClick={() => setSendTo(value)}
                        className={`min-h-[44px] flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold transition-colors ${
                          sendTo === value
                            ? 'bg-[#0C55C0] text-white border border-[#2D53D3]'
                            : 'bg-[#132A42] text-[#BDD0E2] border border-[#2A4560] hover:bg-[#1B3753] hover:text-white'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
                      Delivery Channels
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      {CHANNELS.map(({ id, label, icon: Icon }) => {
                        const active = channels.includes(id);
                        return (
                          <button
                            key={id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => toggleChannel(id)}
                            className={`min-h-[44px] px-3 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                              active
                                ? 'bg-[#0C55C0]/30 border-[#2D53D3] text-[#F2F7FF]'
                                : 'bg-[#0A1829] border-[#2A4560] text-[#93A9C0] hover:border-[#445E77]'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5" />
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
                      Game Filter
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      {GAME_FILTERS.map(g => (
                        <button
                          key={g.value}
                          type="button"
                          aria-pressed={gameFilter === g.value}
                          onClick={() => setGameFilter(g.value)}
                          className={`min-h-[44px] px-3 rounded-lg border text-xs font-semibold transition-colors ${
                            gameFilter === g.value
                              ? 'bg-[#0C55C0]/30 border-[#2D53D3] text-[#F2F7FF]'
                              : 'bg-[#0A1829] border-[#2A4560] text-[#93A9C0] hover:border-[#445E77]'
                          }`}
                        >
                          {g.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Quick Templates (>= 44px touch targets) */}
            <div>
              <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
                Quick Templates
              </label>
              <div className="flex flex-wrap gap-2">
                {QUICK_MESSAGES.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => handleQuickMessage(item)}
                    className="min-h-[44px] px-4 py-2 bg-[#132A42] border border-[#2A4560] text-white text-xs font-semibold rounded-full hover:bg-[#1B3753] hover:border-[#2D53D3] transition-colors"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Priority & TV Expiry */}
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
                  Priority
                </label>
                <div className="grid grid-cols-4 gap-1.5">
                  {PRIORITIES.map(p => (
                    <button
                      key={p.value}
                      type="button"
                      aria-pressed={priority === p.value}
                      onClick={() => setPriority(p.value)}
                      className={`min-h-[44px] px-2 rounded-lg border text-xs font-semibold transition-colors ${
                        priority === p.value
                          ? 'bg-[#0C55C0]/25 text-white'
                          : 'bg-[#040D18] border-[#2A4560] text-[#93A9C0] hover:border-[#445E77]'
                      }`}
                      style={priority === p.value ? { borderColor: p.color, color: p.color } : undefined}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {targetTvKiosk && (
                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
                    TV Auto-Expire
                  </label>
                  <div className="grid grid-cols-5 gap-1">
                    {EXPIRY_PRESETS.map(exp => (
                      <button
                        key={exp.value}
                        type="button"
                        aria-pressed={expiryPreset === exp.value}
                        onClick={() => setExpiryPreset(exp.value)}
                        className={`min-h-[44px] px-1 rounded-lg border text-xs font-semibold transition-colors ${
                          expiryPreset === exp.value
                            ? 'bg-[#0C55C0]/30 border-[#2D53D3] text-[#F2F7FF]'
                            : 'bg-[#040D18] border-[#2A4560] text-[#93A9C0] hover:border-[#445E77]'
                        }`}
                      >
                        {exp.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Title + Message */}
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                  Title (Optional)
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={100}
                  placeholder="E.g. High-Hand Bonus Starting Now"
                  className="w-full px-3 py-2.5 cmd-input text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                  Message
                </label>
                <textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Type Your Announcement..."
                  maxLength={smsEnabled ? 320 : 500}
                  rows={3}
                  className="w-full px-3 py-2.5 cmd-input resize-none text-sm"
                />
                <div className="flex items-center justify-between mt-1.5 text-xs">
                  <span className={overSingleSms ? 'text-[#EF4444] font-semibold' : 'text-[#93A9C0]'}>
                    {message.length}/{smsEnabled ? 320 : 500} Characters
                    {smsEnabled && message.length > 0 && ` • ${smsSegments} SMS Segment${smsSegments === 1 ? '' : 's'}`}
                  </span>
                  {overSingleSms && (
                    <span className="text-[#EF4444] font-semibold">
                      Exceeds 160-Char Single SMS
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Send Button */}
            <button
              type="button"
              onClick={handleSend}
              disabled={!message.trim() || sending || (!targetTvKiosk && !targetPlayers)}
              className="w-full min-h-[48px] cmd-btn cmd-btn-primary disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 font-semibold"
            >
              {sending ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  Broadcasting...
                </>
              ) : (
                <>
                  <Send className="w-5 h-5" />
                  Send Multi-Surface Broadcast
                </>
              )}
            </button>
          </section>

          {/* Active TV & Kiosk Announcements */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-[#BDD0E2] uppercase tracking-wide flex items-center gap-2">
                <Tv className="w-4 h-4 text-[#F2F7FF]" />
                TV & Tablet Announcements ({nowMs == null ? tvAnnouncements.length : announcementCountLabel(tvAnnouncements, nowMs, 'Live On TVs')})
              </h2>
              <button
                type="button"
                onClick={() => fetchHistory(null, false)}
                disabled={historyLoading}
                className="min-h-[44px] px-3 rounded-lg bg-[#132A42] border border-[#2A4560] text-xs text-[#BDD0E2] hover:text-white flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            {tvAnnouncements.length === 0 ? (
              <div className="cmd-panel p-6 text-center border border-[#2A4560]">
                <Megaphone className="w-8 h-8 text-[#7F97B0] mx-auto mb-2" />
                <p className="text-sm text-[#BDD0E2]">No Active TV Announcements</p>
                <p className="text-xs text-[#93A9C0] mt-1">Broadcasts Sent To Room TVs Will Appear Here.</p>
              </div>
            ) : (
              <div className="cmd-panel border border-[#2A4560] divide-y divide-[#2A4560]">
                {tvAnnouncements.map((ann) => (
                  <div key={ann.id} className="p-4 flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 mb-1">
                        <span className="px-2 py-0.5 rounded text-xs font-bold uppercase bg-[#0C55C0]/20 text-[#F2F7FF]">
                          {ann.priority || 'Normal'}
                        </span>
                        {ann.title && <p className="text-sm font-semibold text-white">{ann.title}</p>}
                      </div>
                      <p className="text-sm text-[#BDD0E2]">{ann.message}</p>
                      <p className="text-xs text-[#93A9C0] mt-1.5">
                        Posted: {formatClientDateTime(ann.created_at)}
                        {ann.expires_at ? ` • Expires: ${formatClientDateTime(ann.expires_at)}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleReuse(ann)}
                        aria-label="Reuse Announcement"
                        className="min-h-[44px] px-3 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        Reuse
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteTvAnnouncement(ann.id)}
                        aria-label="Remove Announcement"
                        className="min-h-[44px] min-w-[44px] rounded-lg bg-[#EF4444]/10 hover:bg-[#EF4444]/20 text-[#EF4444] flex items-center justify-center"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Persistent Player Broadcast Delivery Log */}
          <section className="space-y-3">
            <h2 className="text-sm font-bold text-[#BDD0E2] uppercase tracking-wide flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#F2F7FF]" />
              Recent Player Broadcast Deliveries ({playerBroadcasts.length})
            </h2>

            {playerBroadcasts.length === 0 ? (
              <div className="cmd-panel p-6 text-center border border-[#2A4560]">
                <Bell className="w-8 h-8 text-[#7F97B0] mx-auto mb-2" />
                <p className="text-sm text-[#BDD0E2]">No Player Broadcasts Recorded Yet</p>
              </div>
            ) : (
              <div className="cmd-panel border border-[#2A4560] divide-y divide-[#2A4560]">
                {playerBroadcasts.map((item) => {
                  const isFailed = item.status === 'failed';
                  return (
                    <div key={item.id} className="p-4 flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 mb-1">
                          <span className="px-2 py-0.5 rounded bg-[#132A42] text-xs font-semibold text-[#F2F7FF] uppercase">
                            {item.channel || 'in_app'}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded text-xs font-semibold uppercase ${
                              isFailed
                                ? 'bg-[#EF4444]/15 text-[#EF4444]'
                                : item.status === 'pending'
                                  ? 'bg-[#2D53D3]/15 text-[#F2F7FF]'
                                  : 'bg-[#2D53D3]/15 text-[#F2F7FF]'
                            }`}
                          >
                            {item.status || 'sent'}
                          </span>
                          <span className="text-xs text-[#93A9C0]">
                            {formatClientDateTime(item.created_at)}
                          </span>
                        </div>
                        <p className="text-sm text-white">{item.message}</p>
                        {isFailed && item.metadata?.error && (
                          <p className="text-xs text-[#EF4444] mt-1">
                            Delivery Error: {item.metadata.error}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleReuse(item)}
                          className="min-h-[44px] px-3 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-xs font-semibold text-[#BDD0E2] flex items-center gap-1"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          Reuse
                        </button>
                        {isFailed && (item.notification_type === 'called_for_seat' && item.channel === 'sms' && item.metadata?.waitlist_id ? (
                            <button type="button" className="min-h-[44px] px-3 text-xs font-semibold"
                              onClick={(e) => { e.stopPropagation(); router.push('/commander/waitlist/desk'); }}>
                              Waitlist Desk
                            </button>
                          ) : (
                          <button
                            type="button"
                            disabled={retryingId === item.id}
                            onClick={() => handleRetryNotification(item.id)}
                            className="min-h-[44px] px-3 rounded-lg bg-[#0C55C0] hover:bg-[#2D53D3] text-xs font-semibold text-white flex items-center gap-1 disabled:opacity-50"
                          >
                            {retryingId === item.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <RotateCcw className="w-3.5 h-3.5" />
                            )}
                            Retry
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </main>
      </div>

      <ConfirmDialog />
    </CommanderLayout>
  );
}
