/**
 * Announcements Display & Management
 * /commander/displays/announcements
 * Dual-purpose: clean 100vh TV display mode (sidebar CLOSED by default) + staff management panel.
 * Explicit priority sorting (urgent > high > normal > low), Web Audio urgent chime,
 * expiry countdown badge, and non-blocking ConfirmModal.
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/router';
import { supabase } from '../../../src/lib/supabase';
import {
  Plus, Edit3, Trash2, X, Send, Loader2, ChevronDown, Settings, Megaphone,
  RefreshCw, AlertTriangle, Sparkles, Calendar, Bell, Wrench, Info, Volume2, VolumeX, Clock
} from 'lucide-react';
import DisplayPreviewBackButton from '../../../src/components/commander/displays/DisplayPreviewBackButton';
import CobaltDisplayPreviewTools from '../../../src/components/commander/displays/CobaltDisplayPreviewTools';
import cobaltStyles from '../../../src/components/commander/displays/CobaltDisplayControls.module.css';
import { useCommanderSync, broadcastChange } from '../../../src/lib/commander/useCommanderSync';
import DealerTicker from '../../../src/components/commander/shared/DealerTicker';
import { busEmit } from '../../../src/engine/EventBus';
import SEOHead from '../../../src/components/seo/SEOHead';
import { getStaffData, getVenueId } from '../../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../../src/components/commander/shared/ConfirmModal';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import { requestElementFullscreen } from '../../../src/lib/commander/tvViewportFit';
import useClientNow, { formatClientTime, formatClientDate } from '../../../src/hooks/useClientNow';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
import { toDateTimeLocalValue } from '../../../src/lib/commander/businessDate';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell';
import { useTvScreen } from '../../../src/lib/commander/tvScreen';
import { useVenueBilingualMode } from '../../../src/lib/commander/tvBilingual';
import { useTvRealtime } from '../../../src/lib/commander/tvRealtime';
import { playUrgentFloorCall } from '../../../src/lib/commander/soundEngine';
import { triggerTvAudioAlert } from '../../../src/lib/commander/tvAudio';
import { SatinButton } from '../../../src/components/commander/shared/Satin';
import { announcementScheduleError, blankAnnouncementForm, rerunAnnouncementForm, announcementPhase, announcementCountLabel } from '../../../src/lib/commander/announcementForm';
import useEscapeToClose from '../../../src/hooks/useEscapeToClose';
import {
  saveTvBoardSnapshot,
  loadTvBoardSnapshot,
  formatSnapshotAgeLabel,
} from '../../../src/lib/commander/tvOfflineSnapshot';
import { getCachedVenueMeta, setCachedVenueMeta } from '../../../src/lib/commander/tvSessionCache';

const PRIORITY_RANK = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

export function sortAnnouncementsByPriority(list) {
  return [...asArray(list)].sort((a, b) => {
    const rA = PRIORITY_RANK[String(a?.priority || 'normal').toLowerCase()] ?? 2;
    const rB = PRIORITY_RANK[String(b?.priority || 'normal').toLowerCase()] ?? 2;
    if (rA !== rB) return rA - rB;
    const tA = a?.created_at ? new Date(a.created_at).getTime() : 0;
    const tB = b?.created_at ? new Date(b.created_at).getTime() : 0;
    return tB - tA;
  });
}

function extractError(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error;
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message;
  return fallback;
}

function playUrgentChime() {
  playUrgentFloorCall({ force: true });
}

const PRIORITY_CONFIG = {
  urgent: { color: '#EF4444', label: 'Urgent', bg: 'rgba(239,68,68,0.15)', border: 'rgba(239,68,68,0.5)', text: '#FF9C9C', pulse: true },
  high: { color: '#F2F7FF', label: 'Important', bg: 'rgba(16, 84, 174,0.12)', border: 'rgba(16, 84, 174,0.4)', text: '#F2F7FF', pulse: false },
  normal: { color: '#F2F7FF', label: 'Normal', bg: 'rgba(16, 84, 174,0.08)', border: 'rgba(16, 84, 174,0.25)', text: '#F2F7FF', pulse: false },
  low: { color: '#93A9C0', label: 'Low', bg: 'rgba(255,255,255,0.04)', border: 'rgba(255,255,255,0.08)', text: '#93A9C0', pulse: false },
};

const ANNOUNCEMENT_TYPES = [
  { value: 'general', label: 'General' },
  { value: 'announcement', label: 'Announcement' },
  { value: 'event', label: 'Event' },
  { value: 'update', label: 'Update' },
  { value: 'urgent', label: 'Urgent Alert' },
  { value: 'promotion', label: 'Promotion' },
  { value: 'maintenance', label: 'Maintenance' },
];

const TEMPLATES = [
  { name: 'Happy Hour', title: 'Happy Hour', message: 'Happy Hour Is Now In Effect! Enjoy Drink Specials At The Bar.', priority: 'high', type: 'promotion' },
  { name: 'High Hand Bonus', title: 'High Hand Bonus', message: 'High Hand Bonus Is Active! Check The Board For The Current Qualifying Hand And Prize Amount.', priority: 'high', type: 'promotion' },
  { name: 'Dealer Push', title: 'Dealer Push', message: 'Dealer Push In Progress. Please Have Your Dealer Locks And Tips Ready.', priority: 'normal', type: 'update' },
  { name: 'Tournament Starting', title: 'Tournament Starting Soon', message: 'Tournament Registration Is Closing Soon! Head To The Front Desk To Register.', priority: 'urgent', type: 'event' },
  { name: 'Food Service', title: 'Food Service Available', message: 'Kitchen Is Now Open! Menus Available At Your Table. Flag Down Your Dealer To Place An Order.', priority: 'normal', type: 'general' },
  { name: 'New Game Opening', title: 'New Game Opening', message: 'A New Game Is Opening! Check With The Floor For Available Seats.', priority: 'high', type: 'announcement' },
  { name: 'Last Call', title: 'Last Call', message: 'Last Call For Drinks And Food. Kitchen Closes In 30 Minutes.', priority: 'normal', type: 'general' },
  { name: 'Table Maintenance', title: 'Table Maintenance', message: 'A Table Is Temporarily Closed For Maintenance. Players Will Be Moved To Available Seats.', priority: 'low', type: 'maintenance' },
  { name: 'Special Promotion', title: 'Special Promotion', message: 'Special Promotion Running Today! Ask The Front Desk For Details.', priority: 'high', type: 'promotion' },
  { name: 'Waitlist Update', title: 'Waitlist Update', message: 'Seats Are Opening Up! If You Are On The Waitlist, Please Check In With The Front Desk.', priority: 'normal', type: 'announcement' },
];

function renderTypeIcon(type, color, size = 24) {
  switch (type) {
    case 'urgent': return <AlertTriangle size={size} color={color} aria-hidden="true" />;
    case 'promotion': return <Sparkles size={size} color={color} aria-hidden="true" />;
    case 'event': return <Calendar size={size} color={color} aria-hidden="true" />;
    case 'maintenance': return <Wrench size={size} color={color} aria-hidden="true" />;
    case 'update': return <Bell size={size} color={color} aria-hidden="true" />;
    case 'general': return <Info size={size} color={color} aria-hidden="true" />;
    default: return <Megaphone size={size} color={color} aria-hidden="true" />;
  }
}

export default function AnnouncementsDisplay() {
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  const router = useRouter();
  const isTvOnly = router.query.tv === '1';
  const isPreview = router.query.preview === '1';
  const isManageQuery = router.query.manage === '1';

  useEffect(() => { busEmit.sessionStart('commander-displays-announcements'); }, []);

  // Display state
  const [announcements, setAnnouncements] = useState([]);
  const [allAnnouncements, setAllAnnouncements] = useState([]);
  const [roomOpen, setRoomOpen] = useState(null);
  const [feedState, setFeedState] = useState('loading');
  const [manageError, setManageError] = useState(false);
  const [now, setNow] = useClientNow();
  const [currentPage, setCurrentPage] = useState(0);
  const [chimeEnabled, setChimeEnabled] = useState(false);
  const wakeLockRef = useRef(null);
  const seenUrgentIdsRef = useRef(new Set());
  const seededUrgentRef = useRef(false);

  // Management state — ALWAYS defaults CLOSED for TV launch!
  const [showPanel, setShowPanel] = useState(false);
  const showPanelRef = useRef(false);
  const [showForm, setShowForm] = useState(false);
  const [editingAnnouncement, setEditingAnnouncement] = useState(null);
  const [saving, setSaving] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  // The route keeps expired rows (include_expired=1); the list hides them
  // unless asked, and an expired one can be run again from a fresh form.
  const [showExpired, setShowExpired] = useState(false);
  const [formData, setFormData] = useState({
    title: '', message: '', priority: 'normal', type: 'general', expires_at: '', starts_at: '',
  });
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [toast, setToast] = useState(null);
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'announcements' });
  const { loaded: boardLoaded, staleLabel, markGood } = useTvScreen();
  const bilingual = useVenueBilingualMode(venueId, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;
  const [offlineSnapLabel, setOfflineSnapLabel] = useState('');
  const boardLoadedRef = useRef(false);
  boardLoadedRef.current = boardLoaded;
  const deviceConfigRef = useRef(deviceConfig);
  deviceConfigRef.current = deviceConfig;

  useEffect(() => {
    showPanelRef.current = showPanel;
  }, [showPanel]);

  useEffect(() => {
    if (isManageQuery && !isTvOnly) setShowPanel(true);
  }, [isManageQuery, isTvOnly]);

  useEffect(() => {
    try {
      const s = getStaffData();
      const vid = router.query.venue_id || router.query.venue || s?.venue_id || getVenueId();
      if (vid) setVenueId(vid);
      if (s?.venue_name) setVenueName(s.venue_name);
    } catch { /* ignore */ }
  }, [router.query.venue_id, router.query.venue]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!venueId) return;
    const cached = loadTvBoardSnapshot(venueId, 'announcements');
    if (cached?.data && Array.isArray(cached.data.announcements) && cached.data.announcements.length > 0) {
      setAnnouncements((prev) => (prev.length > 0 ? prev : cached.data.announcements));
      setFeedState((prev) => (prev === 'loading' ? 'ready' : prev));
    }
  }, [venueId]);

  // Fetch active announcements (for display)
  const fetchData = useCallback(async (signal) => {
    if (!venueId) return;
    const opts = signal ? { signal } : {};
    try {
      const json = await commanderFetchJSON(`/api/commander/announcements?venue_id=${venueId}`, opts);
      if (json?.success) {
        const raw = asArray(json.data).length > 0 ? asArray(json.data) : asArray(apiData(json).announcements);
        const sorted = sortAnnouncementsByPriority(raw);
        setAnnouncements(sorted);
        setFeedState('ready');
        setOfflineSnapLabel('');
        markGood();
        saveTvBoardSnapshot(venueId, 'announcements', { announcements: sorted });

        // Trigger urgent audio alert for genuinely new urgent announcements
        const urgentIds = sorted.filter(a => a.priority === 'urgent' && a.id).map(a => a.id);
        if (!seededUrgentRef.current) {
          urgentIds.forEach(id => seenUrgentIdsRef.current.add(id));
          seededUrgentRef.current = true;
        } else {
          const newUrgents = sorted.filter(a => a.priority === 'urgent' && a.id && !seenUrgentIdsRef.current.has(a.id));
          urgentIds.forEach(id => seenUrgentIdsRef.current.add(id));
          if (newUrgents.length > 0) {
            const newest = newUrgents[0];
            if (deviceConfigRef.current) {
              triggerTvAudioAlert(
                'announcement',
                { headline: newest.title || newest.message, message: newest.message },
                deviceConfigRef.current,
                { timeZone: deviceConfigRef.current?.time_zone }
              );
            } else if (chimeEnabled) {
              playUrgentChime();
            }
          }
        }
      } else if (!signal?.aborted) {
        if (!boardLoadedRef.current) {
          const snap = loadTvBoardSnapshot(venueId, 'announcements');
          if (snap?.data && Array.isArray(snap.data.announcements)) {
            setAnnouncements(snap.data.announcements);
            setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
          }
        }
        setFeedState('error');
      }
    } catch (err) {
      if (err?.name !== 'AbortError' && !signal?.aborted) {
        if (!boardLoadedRef.current) {
          const snap = loadTvBoardSnapshot(venueId, 'announcements');
          if (snap?.data && Array.isArray(snap.data.announcements)) {
            setAnnouncements(snap.data.announcements);
            setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
          }
        }
        setFeedState('error');
      }
    }

    try {
      const cached = getCachedVenueMeta(venueId);
      if (cached && cached.roomOpen !== undefined) setRoomOpen((prev) => (prev === null ? cached.roomOpen : prev));
      const settingsRes = await commanderFetch(`/api/commander/settings?venue_id=${venueId}`, opts);
      if (settingsRes.ok) {
        const sj = await settingsRes.json().catch(() => null);
        if (sj?.success) {
          const sd = apiData(sj);
          const nextOpen = sd.room_open ?? null;
          setRoomOpen(nextOpen);
          if (nextOpen !== null) setCachedVenueMeta(venueId, { roomOpen: nextOpen });
        }
      }
    } catch { /* non-fatal */ }

    setNow(new Date());
  }, [venueId, chimeEnabled, setNow, markGood]);

  // Fetch ALL announcements (for management panel)
  const fetchAllAnnouncements = useCallback(async (signal) => {
    if (!venueId) return;
    const opts = signal ? { signal } : {};
    try {
      const json = await commanderFetchJSON(`/api/commander/announcements?venue_id=${venueId}&include_scheduled=1${showExpired ? '&include_expired=1' : ''}`, opts);
      if (json?.success) {
        const raw = asArray(json.data).length > 0 ? asArray(json.data) : asArray(apiData(json).announcements);
        setAllAnnouncements(sortAnnouncementsByPriority(raw));
        setManageError(false);
      } else if (!signal?.aborted) setManageError(true);
    } catch (err) {
      if (err?.name !== 'AbortError' && !signal?.aborted) setManageError(true);
    }
  }, [venueId, showExpired]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    const poll = setInterval(() => fetchData(controller.signal), 60000);
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => { controller.abort(); clearInterval(poll); clearInterval(clock); };
  }, [venueId, fetchData, setNow]);

  useEffect(() => {
    if (showPanel && venueId) fetchAllAnnouncements();
  }, [showPanel, venueId, fetchAllAnnouncements]);

  // Supabase Realtime — does NOT depend on showPanel (no channel teardown on panel toggle)
  useEffect(() => {
    if (!venueId || !supabase) return undefined;
    let reconnects = 0;
    const MAX_RECONNECT = 3;
    let currentChannel = null;
    let reconnectTimer = null;

    function connectChannel() {
      if (currentChannel) {
        try { supabase.removeChannel(currentChannel); } catch { /* ignore */ }
      }
      const channel = supabase.channel(`announcements-display-${venueId}-${Date.now()}`)
        .on('postgres_changes', {
          event: '*',
          schema: 'public',
          table: 'commander_club_announcements',
          filter: `venue_id=eq.${venueId}`,
        }, () => {
          fetchData();
          if (showPanelRef.current) fetchAllAnnouncements();
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            reconnects = 0;
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            if (reconnects < MAX_RECONNECT) {
              reconnects++;
              reconnectTimer = setTimeout(connectChannel, 3000 * reconnects);
            }
          }
        });
      currentChannel = channel;
    }

    connectChannel();
    return () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (currentChannel) supabase.removeChannel(currentChannel);
    };
  }, [venueId, fetchData, fetchAllAnnouncements]);

  useCommanderSync(venueId, () => { fetchData(); if (showPanelRef.current) fetchAllAnnouncements(); }, { entities: ['settings', 'announcements'] });
  useTvRealtime(venueId, () => { fetchData(); if (showPanelRef.current) fetchAllAnnouncements(); }, {
    events: ['takeover', 'emergency', 'config'],
    enabled: Boolean(venueId),
  });

  // Auto-rotate display pages
  const perPage = 4;
  const totalPages = Math.max(1, Math.ceil(announcements.length / perPage));
  useEffect(() => {
    if (totalPages <= 1) {
      setCurrentPage(0);
      return;
    }
    const t = setInterval(() => setCurrentPage(p => (p + 1) % totalPages), 10000);
    return () => clearInterval(t);
  }, [totalPages]);

  // Wake lock
  useEffect(() => {
    const req = async () => {
      try { if ('wakeLock' in navigator) wakeLockRef.current = await navigator.wakeLock.request('screen'); } catch { /* ignore */ }
    };
    req();
    const handleVis = () => { if (document.visibilityState === 'visible') req(); };
    document.addEventListener('visibilitychange', handleVis);
    return () => {
      wakeLockRef.current?.release?.().catch?.(() => {});
      document.removeEventListener('visibilitychange', handleVis);
    };
  }, []);

  // CRUD operations
  const openCreate = () => {
    setFormData(blankAnnouncementForm());
    setEditingAnnouncement(null);
    setShowTemplates(false);
    setShowForm(true);
  };

  const openEdit = (a) => {
    setFormData({
      title: a.title || '',
      message: a.message || '',
      priority: a.priority || 'normal',
      type: a.type || a.message_type || 'general',
      expires_at: toDateTimeLocalValue(a.expires_at),
      starts_at: toDateTimeLocalValue(a.starts_at),
    });
    setEditingAnnouncement(a);
    setShowTemplates(false);
    setShowForm(true);
  };

  // An expired announcement starts a NEW one with its words and no dates.
  const openRunAgain = (a) => {
    setFormData(rerunAnnouncementForm(a));
    setEditingAnnouncement(null);
    setShowTemplates(false);
    setShowForm(true);
  };

  const closeForm = () => {
    // A save in flight keeps its form open so its result is seen.
    if (saving) return;
    setShowForm(false);
    setEditingAnnouncement(null);
  };

  // Escape closes the form, as on the stream settings modal; a delete
  // confirm takes the Escape for itself.
  useEscapeToClose([[showForm, closeForm]], { yieldToConfirm: true });

  const applyTemplate = (tpl) => {
    setFormData(p => ({ ...p, title: tpl.title, message: tpl.message, priority: tpl.priority, type: tpl.type }));
    setShowTemplates(false);
  };

  const saveAnnouncement = async () => {
    if (!formData.message.trim()) {
      setToast({ type: 'error', text: 'Message Is Required' });
      return;
    }
    const scheduleError = announcementScheduleError(formData);
    if (scheduleError) {
      setToast({ type: 'error', text: scheduleError });
      return;
    }
    if (saving) return;
    setSaving(true);
    try {
      const body = {
        ...(editingAnnouncement ? { id: editingAnnouncement.id } : { venue_id: venueId }),
        title: formData.title,
        message: formData.message,
        priority: formData.priority,
        type: formData.type,
        expires_at: formData.expires_at ? new Date(formData.expires_at).toISOString() : null,
        starts_at: formData.starts_at ? new Date(formData.starts_at).toISOString() : null,
      };
      const res = await commanderFetch('/api/commander/announcements', {
        method: editingAnnouncement ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        throw new Error(extractError(json, `Request Failed (${res.status})`));
      }
      setShowForm(false);
      setEditingAnnouncement(null);
      setToast({ type: 'success', text: editingAnnouncement ? 'Announcement Updated' : 'Announcement Published' });
      fetchData();
      fetchAllAnnouncements();
      broadcastChange('announcements');
    } catch (err) {
      setToast({ type: 'error', text: err?.message || 'Failed To Save Announcement' });
    } finally {
      setSaving(false);
    }
  };

  const deleteAnnouncement = (id) => {
    requestConfirm('Delete This Announcement?', async () => {
      try {
        const res = await commanderFetch(`/api/commander/announcements?id=${id}`, { method: 'DELETE' });
        const json = await res.json().catch(() => null);
        if (!res.ok || json?.success !== true) {
          setToast({ type: 'error', text: extractError(json, `Delete Failed (${res.status})`) });
          return;
        }
        setToast({ type: 'success', text: 'Announcement Deleted' });
        fetchData();
        fetchAllAnnouncements();
        broadcastChange('announcements');
      } catch {
        setToast({ type: 'error', text: 'Action Failed. Check Your Connection And Try Again.' });
      }
    }, { confirmLabel: 'Delete', variant: 'danger' });
  };

  const formatExpiryCountdown = (expiresAt) => {
    if (!expiresAt || !now) return null;
    const diffMs = new Date(expiresAt).getTime() - now.getTime();
    if (!Number.isFinite(diffMs) || diffMs <= 0) return null;
    const mins = Math.ceil(diffMs / 60000);
    if (mins < 60) return `Expires In ${mins}m`;
    const hrs = Math.floor(mins / 60);
    const remM = mins % 60;
    if (hrs < 24) return `Expires In ${hrs}h ${remM}m`;
    const days = Math.floor(hrs / 24);
    return `Expires In ${days}d`;
  };

  const goFullscreen = () => {
    if (isPreview || isManageQuery || showPanel || showForm) return;
    requestElementFullscreen(document.documentElement);
  };

  const activePage = Math.min(currentPage, totalPages - 1);
  const pageAnnouncements = announcements.slice(activePage * perPage, (activePage + 1) * perPage);
  const showPreviewControls = isPreview || isManageQuery;
  const showManageControls = (isPreview || isManageQuery) && !isTvOnly;

  return (
    <>
      <SEOHead
        title="Commander - Announcement Display"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <InlineStyle css={`
        @keyframes pulse-urgent { 0%, 100% { opacity: 1; box-shadow: 0 0 20px rgba(239,68,68,0.3); } 50% { opacity: 0.85; box-shadow: 0 0 40px rgba(239,68,68,0.5); } }
        .urgent-pulse { animation: pulse-urgent 2s ease-in-out infinite; }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: translateY(0); } }
        .announcement-card { animation: fadeIn 0.4s ease-out forwards; }
        @keyframes slideIn { from { transform: translateX(100%); } to { transform: translateX(0); } }
        .mgmt-panel { animation: slideIn 0.3s ease-out; }
        .announcement-card { min-width: 0; overflow-wrap: anywhere; }
        @media (max-width: 760px) {
          [data-tv-stage-canvas="native"] .announcements-bar { padding: 12px 16px !important; flex-wrap: wrap; gap: 12px; }
          [data-tv-stage-canvas="native"] .announcements-title { flex-wrap: wrap; }
          [data-tv-stage-canvas="native"] .announcements-area { padding: 12px !important; }
          [data-tv-stage-canvas="native"] .announcement-card { padding: 14px !important; flex-wrap: wrap; }
          [data-tv-stage-canvas="native"] .announcements-body[data-managing="true"] .announcements-area { display: none !important; }
          [data-tv-stage-canvas="native"] .announcements-body[data-managing="true"] .mgmt-panel { width: 100% !important; }
        }
        @media (prefers-reduced-motion: reduce) {
          .announcement-card, .urgent-pulse, .mgmt-panel { animation: none; }
        }
      `} />

      <TvDisplayShell
        screenName="Announcements"
        venueId={venueId}
        venueName={venueName || ''}
        deviceId={deviceId}
        deviceConfig={deviceConfig}
        queryOrientation={router.query.orientation}
        staleLabel={tr(staleLabel) || offlineSnapLabel}
        isPreview={showPreviewControls}
        disabled={isManageQuery}
      >
      <div
        onClick={goFullscreen}
        style={{
          height: 'var(--commander-public-viewport, 100vh)',
          background: '#040D18',
          color: '#F2F7FF',
          fontFamily: "var(--font-inter), sans-serif",
          userSelect: 'none',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* HEADER BAR */}
        <div className="cmd-device-band cmd-announcement-heading announcements-bar" style={{
          padding: '12px clamp(12px, calc(var(--tv-stage-w, 100vw) * 0.03), 32px)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
          backgroundColor: '#0A1829', borderBottom: '1px solid #2A4560', flexShrink: 0,
        }}>
          <div className="announcements-title" style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            {showPreviewControls && (
              <CobaltDisplayPreviewTools title="Announcements Display" manageHref="/commander/notifications" manageLabel="Notifications & Announcements">
                <DisplayPreviewBackButton />
              </CobaltDisplayPreviewTools>
            )}
            <Megaphone size={26} style={{ color: '#F2F7FF' }} />
            <h1 style={{ fontSize: 26, fontWeight: 800, letterSpacing: 2, textTransform: 'uppercase', margin: 0, color: '#F2F7FF' }}>
              {tr('Announcements')}
            </h1>
            {bilingual.badgeLabel && (
              <span data-tv-bilingual-badge={bilingual.mode} style={{ padding: '4px 10px', borderRadius: 20, background: '#132A42', border: '1px solid #445E77', fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>
                {bilingual.badgeLabel}
              </span>
            )}
            {roomOpen !== null && <span style={{
              padding: '4px 14px', borderRadius: 20, fontSize: 18, fontWeight: 700, letterSpacing: 1,
              background: roomOpen ? 'rgba(16, 84, 174,0.2)' : 'rgba(239,68,68,0.2)',
              color: roomOpen ? '#F2F7FF' : '#FF9C9C',
              border: `1px solid ${roomOpen ? 'rgba(16, 84, 174,0.35)' : 'rgba(239,68,68,0.35)'}`,
            }}>
              {tr(roomOpen ? 'ROOM OPEN' : 'ROOM CLOSED')}
            </span>}
            {announcements.length > 0 && (
              <span style={{ padding: '4px 12px', borderRadius: 20, background: '#132A42', fontSize: 18, fontWeight: 700, color: '#F2F7FF' }}>
                {tr(`${announcements.length} Active`)}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <div style={{ textAlign: 'right' }}>
              <p style={{ fontSize: 28, fontWeight: 700, fontFamily: 'monospace', margin: 0, fontVariantNumeric: 'tabular-nums', color: '#F2F7FF' }}>
                {formatClientTime(now, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
              </p>
              <p style={{ fontSize: 18, color: '#BDD0E2', margin: 0 }}>
                {formatClientDate(now, { weekday: 'long', month: 'long', day: 'numeric' })}
              </p>
            </div>

            {showManageControls && (
              <>
                <SatinButton variant={chimeEnabled ? 'primary' : 'secondary'}
                  onClick={(e) => { e.stopPropagation(); setChimeEnabled(v => !v); }}
                  aria-label={chimeEnabled ? 'Mute Urgent Chime' : 'Enable Urgent Chime'}
                  title={chimeEnabled ? 'Urgent Audio Chime On' : 'Urgent Audio Chime Off'}
                  style={{ padding: '10px', borderRadius: 10, border: '1px solid #2A4560', cursor: 'pointer', color: chimeEnabled ? '#fff' : '#BDD0E2', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                >
                  {chimeEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
                </SatinButton>
                <SatinButton variant={showPanel ? 'primary' : 'secondary'}
                  onClick={(e) => { e.stopPropagation(); setShowPanel(v => !v); }}
                  aria-expanded={showPanel}
                  style={{ padding: '10px 18px', borderRadius: 10, border: '1px solid #2A4560', cursor: 'pointer', color: showPanel ? '#fff' : '#BDD0E2', display: 'flex', alignItems: 'center', gap: 8, fontSize: 18, fontWeight: 600 }}
                >
                  <Settings size={16} /> Manage
                </SatinButton>
              </>
            )}
          </div>
        </div>

        {/* MAIN CONTENT */}
        <div className="announcements-body" data-managing={showPanel && showManageControls} style={{ flex: 1, display: 'flex', overflow: 'hidden', minHeight: 0 }}>
          {/* DISPLAY AREA */}
          <div className="announcements-area" style={{ flex: 1, minWidth: 0, padding: 24, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* After the first good feed a failed refresh keeps the cards and shows the freshness note instead. */}
            {feedState === 'error' && !boardLoaded && <p role="status" style={{ fontSize: 20, margin: 0 }}>Live Announcements Unavailable. Reconnecting.</p>}
            {announcements.length === 0 ? (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <div style={{ textAlign: 'center' }}>
                  <Megaphone size={64} style={{ color: '#2A4560', marginBottom: 16 }} />
                  <p style={{ fontSize: 30, fontWeight: 800, color: '#BDD0E2', margin: '0 0 8px' }}>
                    {tr(feedState === 'ready' ? 'No Active Announcements' : feedState === 'loading' ? 'Loading Announcements' : 'Waiting For The Live Feed')}
                  </p>
                  {showManageControls && (
                    <>
                      <p style={{ fontSize: 18, color: '#7F97B0', margin: '0 0 24px' }}>
                        Click Manage To Create Your First Announcement
                      </p>
                      <SatinButton variant="primary"
                        onClick={(e) => { e.stopPropagation(); setShowPanel(true); }}
                        style={{ padding: '12px 24px', borderRadius: 10, border: 'none', color: '#fff', cursor: 'pointer', fontSize: 18, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 8 }}
                      >
                        <Plus size={16} /> Create Announcement
                      </SatinButton>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 16 }}>
                  {pageAnnouncements.map((a, i) => {
                    const pr = a.priority || 'normal';
                    const cfg = PRIORITY_CONFIG[pr] || PRIORITY_CONFIG.normal;
                    const expiryLabel = formatExpiryCountdown(a.expires_at);
                    return (
                      <div
                        key={a.id || i}
                        className={`announcement-card ${cfg.pulse ? 'urgent-pulse' : ''}`}
                        style={{
                          background: '#0A1829',
                          border: '1px solid #2A4560',
                          borderLeft: `5px solid ${cfg.color}`,
                          borderRadius: 14,
                          padding: '24px 28px',
                          animationDelay: `${i * 0.08}s`,
                          flex: 1,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 20,
                        }}
                      >
                        <div style={{
                          width: 52, height: 52, borderRadius: 14, flexShrink: 0,
                          background: cfg.bg, border: `1px solid ${cfg.border}`,
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                        }}>
                          {renderTypeIcon(a.type || a.message_type || pr, cfg.color, 26)}
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, flexWrap: 'wrap' }}>
                            {cfg.label && cfg.label !== 'Normal' && cfg.label !== 'Low' && (
                              <span style={{
                                color: cfg.text, fontSize: 18, fontWeight: 800, letterSpacing: 1.2,
                                textTransform: 'uppercase', padding: '3px 10px', borderRadius: 8,
                                background: cfg.bg, border: `1px solid ${cfg.border}`,
                              }}>
                                {tr(cfg.label)}
                              </span>
                            )}
                            {a.title && (
                              <span style={{ fontSize: 18, fontWeight: 800, color: '#F2F7FF', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                                {a.title}
                              </span>
                            )}
                            {expiryLabel && (
                              <span style={{
                                display: 'inline-flex', alignItems: 'center', gap: 4,
                                fontSize: 18, fontWeight: 700, color: '#F2F7FF',
                                background: 'rgba(16, 84, 174, 0.12)', padding: '2px 10px', borderRadius: 8,
                              }}>
                                <Clock size={16} /> {tr(expiryLabel)}
                              </span>
                            )}
                          </div>
                          <p style={{ fontSize: 22, fontWeight: 500, margin: 0, lineHeight: 1.4, color: '#BDD0E2' }}>
                            {a.message || a.content}
                          </p>
                        </div>
                        <span style={{ fontSize: 18, color: '#93A9C0', flexShrink: 0, whiteSpace: 'nowrap' }}>
                          {a.created_at ? new Date(a.created_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : ''}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {totalPages > 1 && (
                  <div style={{ display: 'flex', justifyContent: 'center', gap: 8, paddingTop: 8 }}>
                    {Array.from({ length: totalPages }).map((_, i) => (
                      <div
                        key={i}
                        style={{
                          width: currentPage === i ? 24 : 8, height: 8, borderRadius: 4, transition: 'all 0.3s',
                          background: currentPage === i ? '#1054AE' : '#2A4560',
                        }}
                      />
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          {/* MANAGEMENT PANEL (closed by default on TV launch) */}
          {showPanel && showManageControls && (
            <div
              className={`mgmt-panel cmd-device-sheet ${cobaltStyles.managementPanel}`}
              onClick={(e) => e.stopPropagation()}
              style={{
                display: 'flex', flexDirection: 'column', overflow: 'hidden',
              }}
            >
              <div className={cobaltStyles.managementHeader}>
                {manageError && <span role="status">Could Not Refresh</span>}
                <h3>
                  Manage Announcements
                </h3>
                <div style={{ display: 'flex', gap: 8 }}>
                  <SatinButton variant="secondary"
                    onClick={() => { fetchAllAnnouncements(); fetchData(); }}
                    aria-label="Refresh Announcements"
                    style={{ padding: 6, borderRadius: 8, border: 'none', color: '#BDD0E2', cursor: 'pointer' }}
                  >
                    <RefreshCw size={14} />
                  </SatinButton>
                  <SatinButton variant="primary"
                    onClick={openCreate}
                    style={{ padding: '6px 14px', borderRadius: 8, border: 'none', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 600 }}
                  >
                    <Plus size={13} /> New
                  </SatinButton>
                  <SatinButton variant="secondary"
                    onClick={() => setShowPanel(false)}
                    aria-label="Close Panel"
                    style={{ padding: 6, borderRadius: 8, border: 'none', color: '#BDD0E2', cursor: 'pointer' }}
                  >
                    <X size={14} />
                  </SatinButton>
                </div>
              </div>

              {/* QUICK TEMPLATES */}
              <div style={{ padding: '12px 16px', borderBottom: '1px solid #2A4560' }}>
                <p style={{ fontSize: 12, fontWeight: 700, color: '#93A9C0', textTransform: 'uppercase', letterSpacing: 1, margin: '0 0 8px' }}>
                  Quick Templates
                </p>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
                  {TEMPLATES.map((tpl, i) => (
                    <SatinButton variant="secondary"
                      key={i}
                      onClick={() => {
                        // A template starts a NEW announcement: the dates of
                        // whatever was edited last must not ride along.
                        setFormData(blankAnnouncementForm(tpl));
                        setEditingAnnouncement(null);
                        setShowTemplates(false);
                        setShowForm(true);
                      }}
                      style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #2A4560', color: '#F2F7FF', cursor: 'pointer', textAlign: 'left', display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 600 }}
                    >
                      {renderTypeIcon(tpl.type, (PRIORITY_CONFIG[tpl.priority] || PRIORITY_CONFIG.normal).color, 14)}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tpl.name}</span>
                    </SatinButton>
                  ))}
                </div>
              </div>

              {/* COUNTS AND EXPIRED TOGGLE */}
              <div style={{ padding: '10px 16px', borderBottom: '1px solid #2A4560', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span role="status" style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}>
                  {now ? announcementCountLabel(allAnnouncements, now.getTime()) : ''}
                </span>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: '#BDD0E2', cursor: 'pointer', minHeight: 32 }}>
                  <input
                    type="checkbox"
                    checked={showExpired}
                    onChange={(e) => setShowExpired(e.target.checked)}
                    style={{ width: 16, height: 16, accentColor: '#1054AE' }}
                  />
                  Show Expired
                </label>
              </div>

              {/* LIST OF ALL ANNOUNCEMENTS */}
              <div style={{ flex: 1, overflow: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {allAnnouncements.length === 0 ? (
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12 }}>
                    <Megaphone size={36} style={{ color: '#2A4560' }} />
                    <p style={{ fontSize: 13, color: '#93A9C0', margin: 0 }}>{showExpired ? 'No Announcements Yet' : 'No Live Or Scheduled Announcements'}</p>
                    <SatinButton variant="primary"
                      onClick={openCreate}
                      style={{ padding: '10px 20px', borderRadius: 10, border: 'none', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}
                    >
                      <Plus size={14} /> Create First Announcement
                    </SatinButton>
                  </div>
                ) : (
                  allAnnouncements.map(a => {
                    const pcfg = PRIORITY_CONFIG[a.priority] || PRIORITY_CONFIG.normal;
                    const phase = now ? announcementPhase(a, now.getTime()) : 'live';
                    const isScheduled = phase === 'scheduled';
                    const isExpired = phase === 'expired';
                    return (
                      <div key={a.id} style={{ backgroundColor: '#040D18', border: '1px solid #2A4560', borderRadius: 12, padding: 12, borderLeft: `3px solid ${pcfg.color}` }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 12, fontWeight: 700, color: pcfg.color, textTransform: 'uppercase', letterSpacing: 0.5, padding: '2px 6px', borderRadius: 4, background: pcfg.bg }}>{pcfg.label}</span>
                          {isScheduled && (
                            <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF', textTransform: 'uppercase', padding: '2px 6px', borderRadius: 4, background: 'rgba(16, 84, 174,0.15)' }}>Scheduled</span>
                          )}
                          {isExpired && (
                            <span style={{ fontSize: 12, fontWeight: 700, color: '#93A9C0', textTransform: 'uppercase', padding: '2px 6px', borderRadius: 4, background: 'rgba(147, 169, 192,0.15)' }}>Expired</span>
                          )}
                        </div>
                        {a.title && <p style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF', margin: '0 0 2px' }}>{a.title}</p>}
                        <p style={{ fontSize: 12, color: '#BDD0E2', margin: '0 0 8px', lineHeight: 1.4 }}>
                          {a.message?.length > 100 ? `${a.message.slice(0, 100)}...` : a.message}
                        </p>
                        {a.expires_at && (
                          <p style={{ fontSize: 12, color: '#93A9C0', margin: '0 0 8px' }}>
                            {isExpired ? 'Expired' : 'Expires'}: {new Date(a.expires_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                          </p>
                        )}
                        <div style={{ display: 'flex', gap: 6 }}>
                          {isExpired ? (
                            <SatinButton variant="primary"
                              onClick={() => openRunAgain(a)}
                              style={{ flex: 1, padding: '8px', borderRadius: 6, border: 'none', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, fontSize: 12, fontWeight: 600 }}
                            >
                              <RefreshCw size={12} /> Run Again
                            </SatinButton>
                          ) : (
                            <SatinButton variant="secondary"
                              onClick={() => openEdit(a)}
                              style={{ flex: 1, padding: '8px', borderRadius: 6, border: 'none', color: '#BDD0E2', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, fontSize: 12, fontWeight: 600 }}
                            >
                              <Edit3 size={12} /> Edit
                            </SatinButton>
                          )}
                          <SatinButton variant="danger"
                            onClick={() => deleteAnnouncement(a.id)}
                            style={{ flex: 1, padding: '8px', borderRadius: 6, border: 'none', color: '#EF4444', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, fontSize: 12, fontWeight: 600 }}
                          >
                            <Trash2 size={12} /> Delete
                          </SatinButton>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {/* Dealer Ticker */}
        <DealerTicker accentColor="#1054AE" bgColor="#0A1829" fontSize={22} borderColor="#2A4560" speed={60} showBorder={true} />

        {/* Bottom bar */}
        <div className="cmd-device-band" style={{ borderTop: '1px solid #2A4560', padding: '10px 32px', backgroundColor: '#0A1829', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
          <p style={{ fontSize: 18, color: '#BDD0E2', margin: 0 }}>{tr('See The Front Desk For Assistance')}</p>
          <p style={{ fontSize: 18, color: '#9FB3C8', letterSpacing: 1.5, margin: 0 }}>{tr('Powered By Smarter.Poker')}</p>
        </div>
      </div>
      </TvDisplayShell>

      {/* CREATE / EDIT MODAL */}
      {showForm && (
        <div onClick={(e) => e.stopPropagation()} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div role="dialog" aria-modal="true" aria-labelledby="announcement-form-title" className="cmd-device-sheet cmd-device-form-sheet" style={{ borderRadius: 16, width: '100%', maxWidth: 480, border: '1px solid #445E77' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid #2A4560' }}>
              <h2 id="announcement-form-title" style={{ fontSize: 16, fontWeight: 700, color: '#F2F7FF', margin: 0 }}>
                {editingAnnouncement ? 'Edit Announcement' : 'New Announcement'}
              </h2>
              <button onClick={closeForm} aria-label="Close Modal" style={{ background: 'none', border: 'none', color: '#BDD0E2', cursor: 'pointer', padding: 4 }}>
                <X size={20} />
              </button>
            </div>

            <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
              {!editingAnnouncement && (
                <div>
                  <SatinButton variant={showTemplates ? 'primary' : 'secondary'}
                    onClick={() => setShowTemplates(!showTemplates)}
                    style={{ width: '100%', padding: '10px 14px', borderRadius: 10, border: 'none', color: showTemplates ? '#fff' : '#BDD0E2', fontSize: 13, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
                  >
                    {showTemplates ? 'Hide Templates' : 'Use A Template'}
                    <ChevronDown size={14} style={{ transform: showTemplates ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }} />
                  </SatinButton>
                  {showTemplates && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 10, maxHeight: 200, overflow: 'auto', padding: 2 }}>
                      {TEMPLATES.map((tpl, i) => (
                        <SatinButton variant="secondary"
                          key={i}
                          onClick={() => applyTemplate(tpl)}
                          style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #2A4560', color: '#F2F7FF', cursor: 'pointer', textAlign: 'left', display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 600 }}
                        >
                          {renderTypeIcon(tpl.type, (PRIORITY_CONFIG[tpl.priority] || PRIORITY_CONFIG.normal).color, 15)}
                          <span>{tpl.name}</span>
                        </SatinButton>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                  Title (Optional)
                </label>
                <input
                  type="text"
                  placeholder="Happy Hour Starting Now"
                  value={formData.title}
                  onChange={e => setFormData(p => ({ ...p, title: e.target.value }))}
                  style={{ width: '100%', padding: '10px 14px', borderRadius: 10, border: '1px solid #2A4560', background: '#040D18', color: '#F2F7FF', fontSize: 14, outline: 'none', boxSizing: 'border-box' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                  Message *
                </label>
                <textarea
                  placeholder="Type Your Announcement Message..."
                  value={formData.message}
                  onChange={e => setFormData(p => ({ ...p, message: e.target.value }))}
                  rows={3}
                  style={{ width: '100%', padding: '10px 14px', borderRadius: 10, border: '1px solid #2A4560', background: '#040D18', color: '#F2F7FF', fontSize: 14, outline: 'none', resize: 'vertical', fontFamily: 'Inter, sans-serif', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 }}>Priority</label>
                  <select
                    value={formData.priority}
                    onChange={e => setFormData(p => ({ ...p, priority: e.target.value }))}
                    style={{ width: '100%', padding: '10px 14px', borderRadius: 10, border: '1px solid #2A4560', background: '#040D18', color: '#F2F7FF', fontSize: 14, outline: 'none', cursor: 'pointer' }}
                  >
                    {Object.entries(PRIORITY_CONFIG).map(([val, cfg]) => (
                      <option key={val} value={val}>{cfg.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 }}>Type</label>
                  <select
                    value={formData.type}
                    onChange={e => setFormData(p => ({ ...p, type: e.target.value }))}
                    style={{ width: '100%', padding: '10px 14px', borderRadius: 10, border: '1px solid #2A4560', background: '#040D18', color: '#F2F7FF', fontSize: 14, outline: 'none', cursor: 'pointer' }}
                  >
                    {ANNOUNCEMENT_TYPES.map(t => (
                      <option key={t.value} value={t.value}>{t.label}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 }}>Starts At</label>
                  <input
                    type="datetime-local"
                    value={formData.starts_at}
                    onChange={e => setFormData(p => ({ ...p, starts_at: e.target.value }))}
                    style={{ width: '100%', padding: '10px 14px', borderRadius: 10, border: '1px solid #2A4560', background: '#040D18', color: '#F2F7FF', fontSize: 14, outline: 'none', boxSizing: 'border-box' }}
                  />
                  <p style={{ fontSize: 12, color: '#93A9C0', marginTop: 4 }}>Blank = Publish Now</p>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#BDD0E2', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 }}>Expires At</label>
                  <input
                    type="datetime-local"
                    value={formData.expires_at}
                    onChange={e => setFormData(p => ({ ...p, expires_at: e.target.value }))}
                    style={{ width: '100%', padding: '10px 14px', borderRadius: 10, border: '1px solid #2A4560', background: '#040D18', color: '#F2F7FF', fontSize: 14, outline: 'none', boxSizing: 'border-box' }}
                  />
                  <p style={{ fontSize: 12, color: '#93A9C0', marginTop: 4 }}>Blank = No Expiration</p>
                </div>
              </div>

              {formData.message && (
                <div style={{ background: (PRIORITY_CONFIG[formData.priority] || PRIORITY_CONFIG.normal).bg, border: `1px solid ${(PRIORITY_CONFIG[formData.priority] || PRIORITY_CONFIG.normal).color}40`, borderRadius: 10, padding: 12 }}>
                  <p style={{ fontSize: 12, fontWeight: 700, color: '#93A9C0', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 6 }}>Preview</p>
                  {formData.title && <p style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF', margin: '0 0 2px' }}>{formData.title}</p>}
                  <p style={{ fontSize: 13, color: '#BDD0E2', margin: 0 }}>{formData.message}</p>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: 10, padding: '16px 20px', borderTop: '1px solid #2A4560' }}>
              <SatinButton variant="secondary"
                onClick={closeForm}
                style={{ flex: 1, padding: '12px', borderRadius: 10, border: 'none', color: '#BDD0E2', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
              >
                Cancel
              </SatinButton>
              <SatinButton variant="primary"
                onClick={saveAnnouncement}
                disabled={saving}
                style={{ flex: 1, padding: '12px', borderRadius: 10, border: 'none', color: '#fff', fontSize: 14, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, opacity: saving ? 0.6 : 1 }}
              >
                {saving ? <Loader2 size={16} className="animate-spin" /> : <Send size={15} />}
                {editingAnnouncement ? 'Save Changes' : (formData.starts_at ? 'Schedule' : 'Publish')}
              </SatinButton>
            </div>
          </div>
        </div>
      )}

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#EF4444',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8, maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} aria-label="Dismiss Notification" style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', padding: 0, marginLeft: 8, display: 'flex' }}>
            <X size={16} />
          </button>
        </div>
      )}

      <ConfirmDialog />
    </>
  );
}
