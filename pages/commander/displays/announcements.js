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
  RefreshCw, AlertTriangle, Sparkles, Calendar, Bell, Wrench, Info, Volume2, VolumeX, Clock, TimerOff
} from 'lucide-react';
import DisplayPreviewBackButton from '../../../src/components/commander/displays/DisplayPreviewBackButton';
import CobaltDisplayPreviewTools from '../../../src/components/commander/displays/CobaltDisplayPreviewTools';
import { BoardTicker, boardKitStyles as kit } from '../../../src/components/commander/displays/DisplayBoardKit';
import ann from '../../../src/components/commander/displays/AnnouncementsBoard.module.css';
import { useCommanderSync, broadcastChange } from '../../../src/lib/commander/useCommanderSync';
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
import { SatinButton, SatinChip, SatinDialog } from '../../../src/components/commander/shared/Satin';
import {
  announcementScheduleError, blankAnnouncementForm, rerunAnnouncementForm, announcementPhase, announcementCountLabel,
  ANNOUNCEMENT_DURATIONS, scheduleChoiceFor, resolveAnnouncementSchedule,
} from '../../../src/lib/commander/announcementForm';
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

// Staff manager ink: the plain white priorities follow the light or dark theme.
const staffInk = (priority) => {
  const { color } = PRIORITY_CONFIG[priority] || PRIORITY_CONFIG.normal;
  return color === '#EF4444' ? color : 'var(--sd-text, #F2F7FF)';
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
  // Start and length are two one-tap choices; the date fields appear only
  // for "Later" and "Pick A Time".
  const [schedule, setSchedule] = useState({ start: 'now', show: 'none' });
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
    setSchedule(scheduleChoiceFor(null));
    setEditingAnnouncement(null);
    setShowTemplates(false);
    setShowForm(true);
  };

  // A template starts a NEW announcement: the dates of whatever was edited
  // last must not ride along.
  const openTemplate = () => {
    setSchedule(scheduleChoiceFor(null));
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
    setSchedule(scheduleChoiceFor(a));
    setEditingAnnouncement(a);
    setShowTemplates(false);
    setShowForm(true);
  };

  // An expired announcement starts a NEW one with its words and no dates.
  const openRunAgain = (a) => {
    setFormData(rerunAnnouncementForm(a));
    setSchedule(scheduleChoiceFor(null));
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

  const saveAnnouncement = () => submitAnnouncement(resolveAnnouncementSchedule(formData, schedule));

  // `formData` here is the form with its schedule already resolved.
  const submitAnnouncement = async (formData) => {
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

  // Takes a live announcement off the screens now. It stays in the Expired
  // list, where Run Again starts it over.
  const endAnnouncement = async (a) => {
    try {
      const res = await commanderFetch('/api/commander/announcements', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: a.id, expires_at: new Date().toISOString() }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || json?.success !== true) {
        setToast({ type: 'error', text: extractError(json, `Could Not End It (${res.status})`) });
        return;
      }
      setToast({ type: 'success', text: 'Announcement Taken Off The Screens' });
      fetchData();
      fetchAllAnnouncements();
      broadcastChange('announcements');
    } catch {
      setToast({ type: 'error', text: 'Action Failed. Check Your Connection And Try Again.' });
    }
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

  const nowMs = now ? now.getTime() : 0;
  const grouped = { live: [], scheduled: [], expired: [] };
  for (const a of allAnnouncements) grouped[now ? announcementPhase(a, nowMs) : 'live'].push(a);
  const shortDate = (value) => new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const whenLabel = (a, phase) => {
    if (phase === 'scheduled') return `Starts ${shortDate(a.starts_at)}`;
    if (phase === 'expired') return `Ended ${shortDate(a.expires_at)}`;
    return formatExpiryCountdown(a.expires_at) || 'No End Time';
  };
  const resolvedForm = showForm ? resolveAnnouncementSchedule(formData, schedule, nowMs || Date.now()) : null;
  const scheduleSummary = (() => {
    if (!resolvedForm) return '';
    const end = resolvedForm.expires_at ? shortDate(resolvedForm.expires_at) : '';
    const begin = resolvedForm.starts_at ? `Goes On The Screens ${shortDate(resolvedForm.starts_at)}` : 'Goes On The Screens Right Away';
    if (schedule.show === 'custom' && !end) return `${begin}. Pick An End Time Below.`;
    return end ? `${begin} And Comes Off ${end}.` : `${begin} And Stays Until You Remove It.`;
  })();
  const formInk = staffInk(formData.priority);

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
        .announcement-card { animation: fadeIn 0.4s ease-out forwards; min-width: 0; overflow-wrap: anywhere; }
        @media (prefers-reduced-motion: reduce) {
          .announcement-card, .urgent-pulse { animation: none; }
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
      <main
        onClick={goFullscreen}
        data-ann-staff={showManageControls ? 'true' : undefined}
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
        {/* STAFF BAR: only a staff preview or manager shows it; a room TV never does. */}
        <div className={kit.staffBar} data-display-staff-bar onClick={(e) => e.stopPropagation()}>
          {showPreviewControls && (
            <CobaltDisplayPreviewTools title="Announcements Display" manageHref="/commander/notifications" manageLabel="Notifications & Announcements">
              <DisplayPreviewBackButton />
            </CobaltDisplayPreviewTools>
          )}
          <span className={kit.staffSpacer} />
          {showManageControls && (
            <div className={kit.staffGroup} style={{ flex: '0 0 auto' }}>
              <SatinButton variant="secondary" pressed={chimeEnabled}
                onClick={() => setChimeEnabled(v => !v)}
                aria-label={chimeEnabled ? 'Mute Urgent Chime' : 'Enable Urgent Chime'}
                title={chimeEnabled ? 'Urgent Audio Chime On' : 'Urgent Audio Chime Off'}
                style={{ gap: 8, fontWeight: 700 }}
              >
                {chimeEnabled ? <Volume2 size={18} aria-hidden="true" /> : <VolumeX size={18} aria-hidden="true" />}
                <span>{chimeEnabled ? 'Chime On' : 'Chime Off'}</span>
              </SatinButton>
              <SatinButton variant="primary" pressed={showPanel}
                onClick={() => setShowPanel(v => !v)}
                aria-expanded={showPanel}
                style={{ gap: 8, fontWeight: 800 }}
              >
                <Settings size={18} aria-hidden="true" /> {showPanel ? 'Hide Manager' : 'Manage'}
              </SatinButton>
            </div>
          )}
        </div>

        {/* HEADER BAR */}
        <div className={`cmd-device-band cmd-announcement-heading announcements-bar ${ann.band}`} style={{
          padding: '12px clamp(12px, calc(var(--tv-stage-w, 100vw) * 0.03), 32px)',
          backgroundColor: '#0A1829', borderBottom: '1px solid #2A4560', flexShrink: 0,
        }}>
          <div className={`announcements-title ${ann.title}`}>
            <Megaphone size={26} style={{ color: '#F2F7FF', flexShrink: 0 }} aria-hidden="true" />
            <h1 style={{ fontSize: 26, fontWeight: 800, letterSpacing: 2, textTransform: 'uppercase', margin: 0, color: '#F2F7FF' }}>
              {tr('Announcements')}
            </h1>
            {bilingual.badgeLabel && (
              <span data-tv-bilingual-badge={bilingual.mode} style={{ padding: '4px 10px', borderRadius: 20, background: '#132A42', border: '1px solid #445E77', fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>
                {bilingual.badgeLabel}
              </span>
            )}
            {roomOpen !== null && <span style={{
              padding: '4px 14px', borderRadius: 20, fontSize: 18, fontWeight: 700, letterSpacing: 1, whiteSpace: 'nowrap',
              background: roomOpen ? 'rgba(16, 84, 174,0.2)' : 'rgba(239,68,68,0.2)',
              color: roomOpen ? '#F2F7FF' : '#FF9C9C',
              border: `1px solid ${roomOpen ? 'rgba(16, 84, 174,0.35)' : 'rgba(239,68,68,0.35)'}`,
            }}>
              {tr(roomOpen ? 'ROOM OPEN' : 'ROOM CLOSED')}
            </span>}
            {announcements.length > 0 && (
              <span style={{ padding: '4px 12px', borderRadius: 20, background: '#132A42', fontSize: 18, fontWeight: 700, color: '#F2F7FF', whiteSpace: 'nowrap' }}>
                {tr(`${announcements.length} Active`)}
              </span>
            )}
          </div>

          <div className={ann.clock}>
            <p style={{ fontSize: 28, fontWeight: 700, fontFamily: 'monospace', margin: 0, fontVariantNumeric: 'tabular-nums', color: '#F2F7FF', whiteSpace: 'nowrap' }}>
              {formatClientTime(now, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
            </p>
            <p style={{ fontSize: 18, color: '#BDD0E2', margin: 0, whiteSpace: 'nowrap' }}>
              {formatClientDate(now, { weekday: 'long', month: 'long', day: 'numeric' })}
            </p>
          </div>
        </div>

        {/* MAIN CONTENT */}
        <div className={`announcements-body ${ann.body}`} data-managing={showPanel && showManageControls}>
          {/* TV STAGE: the cards, the dealer ticker and the footer, exactly as a room TV draws them */}
          <div className={ann.stage}>
          <div className={`announcements-area ${ann.area}`}>
            {/* After the first good feed a failed refresh keeps the cards and shows the freshness note instead. */}
            {feedState === 'error' && !boardLoaded && <p role="status" style={{ fontSize: 20, margin: 0 }}>Live Announcements Unavailable. Reconnecting.</p>}
            {announcements.length === 0 ? (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <div style={{ textAlign: 'center' }}>
                  <Megaphone size={64} style={{ color: '#2A4560', marginBottom: 16 }} aria-hidden="true" />
                  <p style={{ fontSize: 30, fontWeight: 800, color: '#BDD0E2', margin: '0 0 8px' }}>
                    {tr(feedState === 'ready' ? 'No Active Announcements' : feedState === 'loading' ? 'Loading Announcements' : 'Waiting For The Live Feed')}
                  </p>
                  {showManageControls && feedState === 'ready' && (
                    <>
                      <p style={{ fontSize: 18, color: '#7F97B0', margin: '0 0 24px' }}>
                        Nothing Is On The Screens Right Now
                      </p>
                      <SatinButton variant="primary" size="lg"
                        onClick={(e) => { e.stopPropagation(); setShowPanel(true); openCreate(); }}
                        style={{ gap: 8, fontSize: 18, fontWeight: 700 }}
                      >
                        <Plus size={18} aria-hidden="true" /> Create Announcement
                      </SatinButton>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 16, minHeight: 0 }}>
                  {pageAnnouncements.map((a, i) => {
                    const pr = a.priority || 'normal';
                    const cfg = PRIORITY_CONFIG[pr] || PRIORITY_CONFIG.normal;
                    const expiryLabel = formatExpiryCountdown(a.expires_at);
                    return (
                      <div
                        key={a.id || i}
                        className={`announcement-card ${ann.card} ${cfg.pulse ? 'urgent-pulse' : ''}`}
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
                        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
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
                                display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap',
                                fontSize: 18, fontWeight: 700, color: '#F2F7FF',
                                background: 'rgba(16, 84, 174, 0.12)', padding: '2px 10px', borderRadius: 8,
                              }}>
                                <Clock size={16} aria-hidden="true" /> {tr(expiryLabel)}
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

          {/* Dealer Ticker */}
          <BoardTicker accentColor="#1054AE" bgColor="#0A1829" fontSize={22} borderColor="#2A4560" speed={60} showBorder={true} />

          {/* Bottom bar */}
          <div className={`cmd-device-band ${ann.footer}`} style={{ borderTop: '1px solid #2A4560', backgroundColor: '#0A1829' }}>
            <p style={{ fontSize: 18, color: '#BDD0E2', margin: 0 }}>{tr('See The Front Desk For Assistance')}</p>
            <p style={{ fontSize: 18, color: '#9FB3C8', letterSpacing: 1.5, margin: 0 }}>{tr('Powered By Smarter.Poker')}</p>
          </div>
          </div>

          {/* MANAGEMENT PANEL (closed by default on TV launch) */}
          {showPanel && showManageControls && (
            <div
              className={`mgmt-panel cmd-device-sheet ${ann.panel}`}
              onClick={(e) => e.stopPropagation()}
            >
              <div className={ann.panelHead}>
                <h3>Manage Announcements</h3>
                <p className={ann.panelCount} role="status">
                  {now ? announcementCountLabel(allAnnouncements, now.getTime()) : ''}
                </p>
                <div className={ann.panelKeys}>
                  <SatinButton variant="secondary" className={ann.iconKey}
                    onClick={() => { fetchAllAnnouncements(); fetchData(); }}
                    aria-label="Refresh Announcements"
                    title="Refresh"
                  >
                    <RefreshCw size={18} aria-hidden="true" />
                  </SatinButton>
                  <SatinButton variant="secondary" className={ann.iconKey}
                    onClick={() => setShowPanel(false)}
                    aria-label="Close Panel"
                    title="Close"
                  >
                    <X size={18} aria-hidden="true" />
                  </SatinButton>
                </div>
                {manageError && <p className={ann.panelError} role="status">Could Not Refresh. Showing The Last List.</p>}
              </div>

              <div className={ann.panelNew}>
                <SatinButton variant="primary" className={ann.newKey} onClick={openCreate}>
                  <Plus size={18} aria-hidden="true" /> New Announcement
                </SatinButton>
              </div>

              <div className={ann.panelScroll}>
                {/* QUICK TEMPLATES: open while the list is empty, folded once announcements are running */}
                <details className={ann.templates} open={allAnnouncements.length === 0 ? true : undefined}>
                  <summary>
                    <span>Quick Templates</span>
                    <ChevronDown size={18} aria-hidden="true" />
                  </summary>
                  <div className={ann.templateGrid}>
                    {TEMPLATES.map((tpl) => (
                      <SatinButton variant="secondary"
                        key={tpl.name}
                        className={ann.templateKey}
                        onClick={() => {
                          // A template starts a NEW announcement: the dates of
                          // whatever was edited last must not ride along.
                          setFormData(blankAnnouncementForm(tpl));
                          openTemplate();
                        }}
                      >
                        {renderTypeIcon(tpl.type, staffInk(tpl.priority), 16)}
                        <span>{tpl.name}</span>
                      </SatinButton>
                    ))}
                  </div>
                </details>

                {/* EXPIRED TOGGLE */}
                <div className={ann.listBar}>
                  <p className={ann.groupTitle}>Your Announcements</p>
                  <SatinChip
                    selected={showExpired}
                    onClick={() => setShowExpired(v => !v)}
                    className={ann.expiredKey}
                    aria-label="Show Expired"
                  >
                    {showExpired ? 'Hide Expired' : 'Show Expired'}
                  </SatinChip>
                </div>

                {/* LIST OF ALL ANNOUNCEMENTS, grouped by where they are */}
                {allAnnouncements.length === 0 ? (
                  <div className={ann.empty}>
                    <Megaphone size={40} style={{ color: '#2A4560' }} aria-hidden="true" />
                    <p>{showExpired ? 'No Announcements Yet' : 'No Live Or Scheduled Announcements'}</p>
                    <p style={{ fontSize: 13 }}>Tap New Announcement Or Pick A Quick Template Above.</p>
                  </div>
                ) : (
                  [['live', 'On The Screens Now'], ['scheduled', 'Scheduled'], ['expired', 'Expired']].map(([phase, heading]) => (
                    grouped[phase].length > 0 && (
                      <div key={phase} className={ann.group}>
                        <p className={ann.groupTitle}>{heading} ({grouped[phase].length})</p>
                        {grouped[phase].map(a => {
                          const pcfg = PRIORITY_CONFIG[a.priority] || PRIORITY_CONFIG.normal;
                          const isScheduled = phase === 'scheduled';
                          const isExpired = phase === 'expired';
                          return (
                            <div key={a.id} className={ann.item} style={{ '--item-ink': staffInk(a.priority) }} data-phase={phase}>
                              <div className={ann.itemTop}>
                                <span className={ann.tag} style={{ color: staffInk(a.priority), background: pcfg.bg }}>{pcfg.label}</span>
                                {isScheduled && (
                                  <span className={ann.tag} style={{ color: 'var(--sd-text, #F2F7FF)', background: 'rgba(16, 84, 174,0.25)' }}>Scheduled</span>
                                )}
                                {isExpired && (
                                  <span className={ann.tag} style={{ color: 'var(--sd-silver, #BDD0E2)', background: 'rgba(147, 169, 192,0.15)' }}>Expired</span>
                                )}
                                <span className={ann.when}><Clock size={14} aria-hidden="true" /> {whenLabel(a, phase)}</span>
                              </div>
                              {a.title && <p className={ann.itemTitle}>{a.title}</p>}
                              <p className={ann.itemText}>{a.message}</p>
                              <div className={ann.itemKeys}>
                                {isExpired ? (
                                  <SatinButton variant="primary"
                                    onClick={() => openRunAgain(a)}
                                  >
                                    <RefreshCw size={16} aria-hidden="true" /> Run Again
                                  </SatinButton>
                                ) : (
                                  <SatinButton variant="secondary"
                                    onClick={() => openEdit(a)}
                                  >
                                    <Edit3 size={16} aria-hidden="true" /> Edit
                                  </SatinButton>
                                )}
                                {phase === 'live' && (
                                  <SatinButton variant="secondary"
                                    onClick={() => endAnnouncement(a)}
                                    title="Take This Off The Screens Now. It Moves To Expired."
                                  >
                                    <TimerOff size={16} aria-hidden="true" /> End Now
                                  </SatinButton>
                                )}
                                <SatinButton variant="danger"
                                  onClick={() => deleteAnnouncement(a.id)}
                                >
                                  <Trash2 size={16} aria-hidden="true" /> Delete
                                </SatinButton>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </main>
      </TvDisplayShell>

      {/* CREATE / EDIT SHEET */}
      {showForm && (
        <SatinDialog
          id="displays-announcements-form"
          onDismiss={closeForm}
          labelledBy="announcement-form-title"
          className={ann.scrim}
          sheetClassName={`cmd-device-sheet cmd-device-form-sheet ${ann.sheet}`}
        >
            <div className={ann.sheetHead}>
              <h2 id="announcement-form-title">
                {editingAnnouncement ? 'Edit Announcement' : 'New Announcement'}
              </h2>
              <SatinButton variant="secondary" className={ann.iconKey} onClick={closeForm} aria-label="Close Modal">
                <X size={18} aria-hidden="true" />
              </SatinButton>
            </div>

            <div className={ann.sheetBody}>
              {!editingAnnouncement && (
                <div className={ann.field}>
                  <SatinButton variant="secondary" pressed={showTemplates}
                    onClick={() => setShowTemplates(!showTemplates)}
                    aria-expanded={showTemplates}
                    style={{ width: '100%', minHeight: 46, justifyContent: 'center', gap: 8, fontSize: 14, fontWeight: 700 }}
                  >
                    {showTemplates ? 'Hide Templates' : 'Start From A Template'}
                    <ChevronDown size={16} aria-hidden="true" style={{ transform: showTemplates ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }} />
                  </SatinButton>
                  {showTemplates && (
                    <div className={ann.templateGrid} style={{ padding: 0 }}>
                      {TEMPLATES.map((tpl) => (
                        <SatinButton variant="secondary"
                          key={tpl.name}
                          className={ann.templateKey}
                          onClick={() => applyTemplate(tpl)}
                        >
                          {renderTypeIcon(tpl.type, staffInk(tpl.priority), 16)}
                          <span>{tpl.name}</span>
                        </SatinButton>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className={ann.field}>
                <div className={ann.labelRow}>
                  <label htmlFor="announcement-message" className={ann.label}>Message</label>
                  <span className={ann.hint}>{formData.message.length} / 2000</span>
                </div>
                <textarea
                  id="announcement-message"
                  className={ann.input}
                  placeholder="What Should The Room Know?"
                  value={formData.message}
                  maxLength={2000}
                  onChange={e => setFormData(p => ({ ...p, message: e.target.value }))}
                  rows={3}
                />
              </div>

              <div className={ann.field}>
                <label htmlFor="announcement-title" className={ann.label}>Headline (Optional)</label>
                <input
                  id="announcement-title"
                  type="text"
                  className={ann.input}
                  placeholder="Happy Hour Starting Now"
                  value={formData.title}
                  maxLength={200}
                  onChange={e => setFormData(p => ({ ...p, title: e.target.value }))}
                />
              </div>

              <div className={ann.field}>
                <span className={ann.label} id="announcement-priority-label">Priority</span>
                <div className={ann.choices} data-cols="4" role="group" aria-labelledby="announcement-priority-label">
                  {['low', 'normal', 'high', 'urgent'].map((val) => (
                    <SatinChip
                      key={val}
                      selected={formData.priority === val}
                      tone={val === 'urgent' ? 'danger' : 'default'}
                      onClick={() => setFormData(p => ({ ...p, priority: val }))}
                    >
                      {PRIORITY_CONFIG[val].label}
                    </SatinChip>
                  ))}
                </div>
                {formData.priority === 'urgent' && <p className={ann.hint}>Urgent Goes To The Top, Pulses Red And Sounds The Floor Chime On The TVs.</p>}
              </div>

              <div className={ann.field}>
                <span className={ann.label} id="announcement-show-label">Keep It On The Screens</span>
                <div className={ann.choices} data-cols="3" role="group" aria-labelledby="announcement-show-label">
                  {ANNOUNCEMENT_DURATIONS.map((opt) => (
                    <SatinChip
                      key={opt.value}
                      selected={schedule.show === opt.value}
                      onClick={() => setSchedule(sc => ({ ...sc, show: opt.value }))}
                    >
                      {opt.label}
                    </SatinChip>
                  ))}
                </div>
                {schedule.show === 'custom' && (
                  <input
                    type="datetime-local"
                    aria-label="Expires At"
                    className={ann.input}
                    value={formData.expires_at}
                    onChange={e => setFormData(p => ({ ...p, expires_at: e.target.value }))}
                  />
                )}
              </div>

              <div className={ann.pair}>
                <div className={ann.field}>
                  <span className={ann.label} id="announcement-start-label">Start</span>
                  <div className={ann.choices} role="group" aria-labelledby="announcement-start-label">
                    <SatinChip selected={schedule.start === 'now'} onClick={() => setSchedule(sc => ({ ...sc, start: 'now' }))}>Now</SatinChip>
                    <SatinChip selected={schedule.start === 'later'} onClick={() => setSchedule(sc => ({ ...sc, start: 'later' }))}>Later</SatinChip>
                  </div>
                  {schedule.start === 'later' && (
                    <input
                      type="datetime-local"
                      aria-label="Starts At"
                      className={ann.input}
                      value={formData.starts_at}
                      onChange={e => setFormData(p => ({ ...p, starts_at: e.target.value }))}
                    />
                  )}
                </div>
                <div className={ann.field}>
                  <label htmlFor="announcement-type" className={ann.label}>Icon</label>
                  <select
                    id="announcement-type"
                    className={ann.input}
                    value={formData.type}
                    onChange={e => setFormData(p => ({ ...p, type: e.target.value }))}
                  >
                    {ANNOUNCEMENT_TYPES.map(t => (
                      <option key={t.value} value={t.value}>{t.label}</option>
                    ))}
                  </select>
                </div>
              </div>

              <p className={ann.summary} role="status">{scheduleSummary}</p>

              {formData.message && (
                <div className={ann.field}>
                  <span className={ann.label}>On The TV</span>
                  <div className={ann.previewCard} style={{ '--item-ink': formInk }}>
                    {formData.title && <p style={{ fontSize: 15, fontWeight: 800, color: 'var(--sd-text, #F2F7FF)', margin: 0, textTransform: 'uppercase', letterSpacing: 0.5 }}>{formData.title}</p>}
                    <p style={{ fontSize: 15, color: 'var(--sd-silver, #BDD0E2)', margin: 0, lineHeight: 1.45 }}>{formData.message}</p>
                  </div>
                </div>
              )}
            </div>

            <div className={ann.sheetFoot}>
              <SatinButton variant="secondary" onClick={closeForm}>
                Cancel
              </SatinButton>
              <SatinButton variant="primary"
                onClick={saveAnnouncement}
                disabled={saving}
              >
                {saving ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Send size={17} aria-hidden="true" />}
                {editingAnnouncement ? 'Save Changes' : (schedule.start === 'later' ? 'Schedule It' : 'Put It On The Screens')}
              </SatinButton>
            </div>
        </SatinDialog>
      )}

      {/* TOAST */}
      {toast && (
        <div className={ann.toast} role="status" style={{ background: toast.type === 'success' ? '#1054AE' : '#B4232C' }}>
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} aria-label="Dismiss Notification">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      <ConfirmDialog />
    </>
  );
}
