/**
 * Notification & Announcement Center
 * /commander/notifications
 * Unified venue notifications, delivery inspector & retry, TV/Kiosk/Tablet announcements CRUD,
 * and built-in multi-channel SMS / Push / In-App / Email composer.
 * #SMARTERDESIGN theme
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Bell,
  BellOff,
  CheckCheck,
  Loader2,
  RefreshCw,
  Trash2,
  Trophy,
  Users,
  DollarSign,
  AlertTriangle,
  MessageSquare,
  Star,
  Plus,
  Edit3,
  X,
  Megaphone,
  Send,
  ChevronDown,
  Tv,
  ExternalLink,
  RotateCcw,
  Search,
  Smartphone,
  Mail,
  Briefcase,
  Package,
  UserCheck
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import {
  notificationSendResult,
  notificationRetryResult,
  notificationDisplayType,
  composerMemberSelection
} from '../../src/lib/commander/notificationSendResult';
import PageBar from '../../src/components/commander/shared/PageBar';
import CobaltWorkspace, { CobaltMetrics, CobaltSection } from '../../src/components/commander/shared/CobaltWorkspace';
import DisplayWorkflowTabs from '../../src/components/commander/displays/DisplayWorkflowTabs';
import cobaltStyles from '../../src/components/commander/displays/CobaltDisplayControls.module.css';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { busEmit } from '../../src/engine/EventBus';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, asArray, asNumber, readJson } from '../../src/lib/commander/apiShape';
import { toDateTimeLocalValue } from '../../src/lib/commander/businessDate';
import useClientNow, { formatClientDateTime } from '../../src/hooks/useClientNow';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import useDebounce from '../../src/hooks/useDebounce';
import useEscapeToClose from '../../src/hooks/useEscapeToClose';
import { announcementCountLabel } from '../../src/lib/commander/announcementForm';
import { SatinButton } from '../../src/components/commander/shared/Satin';

const TestPushPanel = dynamic(
  () => import('../../src/components/commander/notifications/TestPushPanel'),
  { ssr: false }
);
const DeliverabilityHealthPanel = dynamic(
  () => import('../../src/components/commander/notifications/DeliverabilityHealthPanel'),
  { ssr: false }
);

const TYPE_CONFIG = {
  seat_available: { icon: Users, color: '#F2F7FF', label: 'Seat Available' },
  tournament_starting: { icon: Trophy, color: '#F2F7FF', label: 'Tournament' },
  called_for_seat: { icon: Bell, color: '#F2F7FF', label: 'Seat Called' },
  promotion: { icon: Star, color: '#F2F7FF', label: 'Promotion' },
  comp_earned: { icon: DollarSign, color: '#F2F7FF', label: 'Comp Earned' },
  announcement: { icon: MessageSquare, color: '#F2F7FF', label: 'Announcement' },
  alert: { icon: AlertTriangle, color: '#EF4444', label: 'Alert' },
  dealer_booking_request: { icon: Briefcase, color: '#F2F7FF', label: 'Dealer Booking' },
  equipment_rental_request: { icon: Package, color: '#F2F7FF', label: 'Equipment Rental' },
  custom: { icon: Bell, color: '#BDD0E2', label: 'Notification' }
};

const PRIORITY_CONFIG = {
  urgent: { color: '#EF4444', label: 'Urgent', bg: 'rgba(239, 68, 68, 0.15)' },
  high: { color: '#F2F7FF', label: 'Important', bg: 'rgba(16, 84, 174, 0.14)' },
  normal: { color: '#F2F7FF', label: 'Normal', bg: 'rgba(16, 84, 174, 0.14)' },
  low: { color: '#93A9C0', label: 'Low', bg: 'rgba(147, 169, 192, 0.12)' }
};

const ANNOUNCEMENT_TYPES = [
  { value: 'general', label: 'General' },
  { value: 'announcement', label: 'Announcement' },
  { value: 'event', label: 'Event' },
  { value: 'update', label: 'Update' },
  { value: 'urgent', label: 'Urgent Alert' },
  { value: 'promotion', label: 'Promotion' },
  { value: 'maintenance', label: 'Maintenance' }
];

const ANNOUNCEMENT_TEMPLATES = [
  { name: 'Happy Hour', title: 'Happy Hour', message: 'Happy Hour Is Now In Effect! Enjoy Drink Specials At The Bar.', priority: 'high', type: 'promotion' },
  { name: 'High-Hand Bonus', title: 'High-Hand Bonus', message: 'High-Hand Bonus Is Active! Check The Board For The Current Qualifying Hand And Prize Amount.', priority: 'high', type: 'promotion' },
  { name: 'Dealer Push', title: 'Dealer Push', message: 'Dealer Push In Progress. Please Have Your Dealer Locks And Tips Ready.', priority: 'normal', type: 'update' },
  { name: 'Tournament Starting', title: 'Tournament Starting Soon', message: 'Tournament Registration Is Closing Soon! Head To The Front Desk To Register.', priority: 'urgent', type: 'event' },
  { name: 'Food Service', title: 'Food Service Available', message: 'Kitchen Is Now Open! Menus Available At Your Table. Flag Down Your Dealer To Place An Order.', priority: 'normal', type: 'general' },
  { name: 'New Game Opening', title: 'New Game Opening', message: 'A New Game Is Opening! Check With The Floor For Available Seats.', priority: 'high', type: 'announcement' },
  { name: 'Last Call', title: 'Last Call', message: 'Last Call For Drinks And Food. Kitchen Closes In 30 Minutes.', priority: 'normal', type: 'general' },
  { name: 'Table Maintenance', title: 'Table Maintenance', message: 'A Table Is Temporarily Closed For Maintenance. Players Will Be Moved To Available Seats.', priority: 'low', type: 'maintenance' },
  { name: 'Special Promotion', title: 'Special Promotion', message: 'Special Promotion Running Today! Ask The Front Desk For Details.', priority: 'high', type: 'promotion' },
  { name: 'Waitlist Update', title: 'Waitlist Update', message: 'Seats Are Opening Up! If You Are On The Waitlist, Please Check In With The Front Desk.', priority: 'normal', type: 'announcement' }
];

const CHANNEL_OPTIONS = [
  { id: 'in_app', label: 'In-App', icon: Bell },
  { id: 'push', label: 'Push', icon: Smartphone },
  { id: 'sms', label: 'SMS', icon: MessageSquare },
  { id: 'email', label: 'Email', icon: Mail }
];

const AUDIENCE_LABELS = {
  all: 'All Active Players',
  waitlist: 'Players On The Waitlist',
  seated: 'Seated Players'
};

const SMS_MESSAGE_LIMIT = 320;
const MESSAGE_LIMIT = 500;

const HELP_STEPS = [
  {
    title: 'Inspect & Retry Notifications',
    body: 'Filter Venue Notifications By Type, Channel, Or Delivery Status And Tap Retry On Any Failed SMS Or Push Alert.'
  },
  {
    title: 'Send Direct Or Room Broadcasts',
    body: 'Use Send Broadcast To Target All Active Players, Waitlist, Seated Players, Or A Specific Member Over SMS, Push, In-App, Or Email.'
  },
  {
    title: 'Manage Room TV Announcements',
    body: 'Switch To The Announcements Tab To Schedule, Edit, Prioritize, And Preview Room TV & Dealer Tablet Notices.'
  }
];

function extractApiError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

export default function NotificationCenter() {
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  const [nowMs, setNowMs] = useClientNow({ asNumber: true });
  const router = useRouter();

  useEffect(() => { busEmit.sessionStart('commander-notifications'); }, []);

  // Auth / Venue state (NT-P0-5)
  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);

  const [activeTab, setActiveTab] = useState('notifications');
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  // 'venue' when the list is the room's view: rows addressed to one player
  // are that player's to read, so the room cannot mark them (2026-12-09).
  const [notificationScope, setNotificationScope] = useState('venue');
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [filter, setFilter] = useState('all'); // all | unread
  const [typeFilter, setTypeFilter] = useState('all');
  const [channelFilter, setChannelFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [markingAll, setMarkingAll] = useState(false);
  const [retryingId, setRetryingId] = useState(null);

  // Announcements state
  const [announcements, setAnnouncements] = useState([]);
  const [announcementsLoading, setAnnouncementsLoading] = useState(false);
  const [announcementsError, setAnnouncementsError] = useState(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [editingAnnouncement, setEditingAnnouncement] = useState(null);
  const [savingAnnouncement, setSavingAnnouncement] = useState(false);
  const [formData, setFormData] = useState({
    title: '',
    message: '',
    priority: 'normal',
    type: 'general',
    expires_at: '',
    starts_at: ''
  });
  const [showTemplates, setShowTemplates] = useState(false);

  // Built-in Broadcast / Notification Composer Modal (NT-P1-1)
  const [showComposer, setShowComposer] = useState(false);
  const [composerSending, setComposerSending] = useState(false);
  const [composerData, setComposerData] = useState({
    audience: 'all', // all | waitlist | seated | member
    channels: ['in_app', 'push'],
    alsoPostTv: false,
    type: 'announcement',
    title: '',
    message: '',
    memberId: '',
    memberName: '',
    phone: ''
  });
  const [memberQuery, setMemberQuery] = useState('');
  const debouncedMemberQuery = useDebounce(memberQuery, 250);
  const [memberResults, setMemberResults] = useState([]);
  const [memberSearching, setMemberSearching] = useState(false);
  const [memberSearchState, setMemberSearchState] = useState('idle'); // idle | done | failed
  // A ref, not state: two taps in one frame both read the same state value.
  const composerBusyRef = useRef(false);
  const notificationsLoadedRef = useRef(false);
  const announcementsLoadedRef = useRef(false);

  // Toast notification state
  const [toast, setToast] = useState(null);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Verify staff session & redirect if unauthenticated (NT-P0-5)
  useEffect(() => {
    const storedStaff = getStaffSession();
    if (!storedStaff) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const parsed = JSON.parse(storedStaff);
      if (!parsed.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(parsed);
      setVenueId(parsed.venue_id);
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  // Member search for Specific Member audience in Composer (NT-P1-1)
  useEffect(() => {
    if (!showComposer || composerData.audience !== 'member' || !venueId) return undefined;
    const q = debouncedMemberQuery.trim();
    // The picked member's own name is in the box after a pick: not a search.
    if (q.length < 2 || (composerData.memberId && q === composerData.memberName)) {
      setMemberResults([]);
      setMemberSearchState('idle');
      return undefined;
    }
    const ctrl = new AbortController();
    setMemberSearching(true);
    commanderFetch(`/api/commander/members?venue_id=${venueId}&search=${encodeURIComponent(q)}&limit=10`, {
      signal: ctrl.signal
    })
      .then(async (res) => {
        const json = await readJson(res);
        if (ctrl.signal.aborted) return;
        if (res.ok && json?.success) {
          const payload = apiData(json);
          setMemberResults(asArray(payload.members || json.data));
          setMemberSearchState('done');
        } else {
          setMemberResults([]);
          setMemberSearchState('failed');
        }
      })
      .catch(err => {
        if (err?.name === 'AbortError') return;
        console.warn('Member search failed:', err);
        setMemberResults([]);
        setMemberSearchState('failed');
      })
      .finally(() => { if (!ctrl.signal.aborted) setMemberSearching(false); });
    return () => ctrl.abort();
  }, [showComposer, composerData.audience, composerData.memberId, composerData.memberName, debouncedMemberQuery, venueId]);

  // ─── Notifications ───
  const fetchNotifications = useCallback(async (signal = null, silent = false) => {
    if (!venueId) return;
    if (!silent) setRefreshing(true);
    setLoadError(null);
    try {
      const safeSignal = signal instanceof AbortSignal ? signal : undefined;
      const params = new URLSearchParams({ limit: '100' });
      if (filter === 'unread') params.set('unread_only', 'true');
      // The list is the newest 100 rows. Channel and Failed/Pending are asked
      // of the server so an older failure is still found; one broadcast alone
      // writes a row per player per channel.
      if (channelFilter !== 'all') params.set('channel', channelFilter);
      if (statusFilter === 'failed' || statusFilter === 'pending') params.set('status', statusFilter);
      const res = await commanderFetch(`/api/commander/notifications/my?${params.toString()}`, {
        ...(safeSignal ? { signal: safeSignal } : {})
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        // A background refresh that fails keeps the list already on screen.
        if (!silent || !notificationsLoadedRef.current) {
          setLoadError(extractApiError(json, `Failed To Load Notifications (${res.status})`));
        }
        return;
      }
      const payload = apiData(json);
      notificationsLoadedRef.current = true;
      setNotifications(asArray(payload.notifications));
      setUnreadCount(asNumber(payload.unread_count, 0));
      setNotificationScope(payload.scope === 'personal' ? 'personal' : 'venue');
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn(err);
        if (!silent || !notificationsLoadedRef.current) {
          setLoadError('Could Not Load Notifications. Please Try Again.');
        }
      }
    } finally {
      setInitialLoading(false);
      setRefreshing(false);
    }
  }, [venueId, filter, channelFilter, statusFilter]);

  // ─── Announcements ───
  const fetchAnnouncements = useCallback(async (signal = null, silent = false) => {
    if (!venueId) return;
    if (!silent) setAnnouncementsLoading(true);
    setAnnouncementsError(null);
    try {
      const safeSignal = signal instanceof AbortSignal ? signal : undefined;
      const res = await commanderFetch(`/api/commander/announcements?venue_id=${venueId}&include_scheduled=1`, {
        ...(safeSignal ? { signal: safeSignal } : {})
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        if (!silent || !announcementsLoadedRef.current) {
          setAnnouncementsError(extractApiError(json, `Failed To Load Announcements (${res.status})`));
        }
        return;
      }
      announcementsLoadedRef.current = true;
      setAnnouncements(asArray(json.data));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn(err);
        if (!silent || !announcementsLoadedRef.current) {
          setAnnouncementsError('Could Not Load Announcements. Please Try Again.');
        }
      }
    } finally {
      setAnnouncementsLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    if (activeTab === 'notifications') {
      fetchNotifications(ctrl.signal, false);
      // The TV Announcements tab shows a count before it is opened.
      if (!announcementsLoadedRef.current) fetchAnnouncements(ctrl.signal, true);
    } else {
      fetchAnnouncements(ctrl.signal, false);
    }
    return () => ctrl.abort();
  }, [venueId, activeTab, fetchNotifications, fetchAnnouncements]);

  // Silent tab-scoped sync refresh (NT-P0-6)
  const handleSyncRefresh = useCallback(() => {
    if (activeTab === 'notifications') {
      fetchNotifications(null, true);
    } else {
      fetchAnnouncements(null, true);
    }
  }, [activeTab, fetchNotifications, fetchAnnouncements]);

  useCommanderSync(venueId || '', handleSyncRefresh, { entities: ['notifications', 'announcements'] });
  useVisibilityPolling(handleSyncRefresh, 30000, { enabled: Boolean(venueId) });
  useVisibilityPolling(() => setNowMs(Date.now()), 30000);

  const markAsRead = async (id) => {
    try {
      const res = await commanderFetch(`/api/commander/notifications/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ read_at: new Date().toISOString() })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: extractApiError(json, `Failed To Mark Read (${res.status})`) });
        return;
      }
      setNotifications(prev => prev.map(n => n.id === id ? { ...n, read_at: new Date().toISOString() } : n));
      setUnreadCount(prev => Math.max(0, prev - 1));
      broadcastChange('notifications');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
    }
  };

  const markAllRead = async () => {
    setMarkingAll(true);
    try {
      const res = await commanderFetch('/api/commander/notifications/mark-all-read', {
        method: 'POST'
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: extractApiError(json, `Failed To Mark All Read (${res.status})`) });
        return;
      }
      const nowIso = new Date().toISOString();
      setNotifications(prev => prev.map(n => (
        notificationScope === 'venue' && n.player_id ? n : { ...n, read_at: n.read_at || nowIso }
      )));
      setUnreadCount(0);
      setToast({ type: 'success', text: 'All Notifications Marked Read' });
      broadcastChange('notifications');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
    } finally {
      setMarkingAll(false);
    }
  };

  const executeDeleteNotification = async (notification) => {
    try {
      const res = await commanderFetch(`/api/commander/notifications/${notification.id}`, {
        method: 'DELETE'
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: extractApiError(json, `Failed To Delete Notification (${res.status})`) });
        return;
      }
      setNotifications(prev => prev.filter(n => n.id !== notification.id));
      // NT-P0-4: keep unreadCount in sync when deleting an unread notification
      if (!notification.read_at && !(notificationScope === 'venue' && notification.player_id)) {
        setUnreadCount(prev => Math.max(0, prev - 1));
      }
      setToast({ type: 'success', text: 'Notification Deleted' });
      broadcastChange('notifications');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
    }
  };

  const deleteNotification = (notification) => {
    requestConfirm({
      title: 'Delete Notification?',
      message: 'This Will Permanently Remove This Notification Record.',
      confirmLabel: 'Delete',
      variant: 'danger',
      onConfirm: () => executeDeleteNotification(notification)
    });
  };

  const retryNotification = async (id) => {
    setRetryingId(id);
    try {
      const res = await commanderFetch('/api/commander/notifications/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, retry_notification_id: id })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: extractApiError(json, `Retry Failed (${res.status})`) });
        return;
      }
      // 200 means the attempt ran, not that it was delivered.
      setToast(notificationRetryResult(json));
      await fetchNotifications(null, true);
      broadcastChange('notifications');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Retry Failed. Please Try Again.' });
    } finally {
      setRetryingId(null);
    }
  };

  // ─── Built-in Broadcast Composer Submit (NT-P1-1) ───
  const closeComposer = () => {
    // Closing mid-send would hide the result of a message already on its way.
    if (composerBusyRef.current) return;
    setShowComposer(false);
  };

  const closeAnnouncementForm = () => {
    // Same rule as the composer: a save in flight keeps its form open.
    if (savingAnnouncement) return;
    setShowCreateForm(false);
    setEditingAnnouncement(null);
  };

  // Escape closes the composer and the announcement form, as on the stream
  // settings modal. A confirm opened over the composer takes the Escape for
  // itself; closeComposer refuses while a send is in flight.
  useEscapeToClose([
    [showCreateForm, closeAnnouncementForm],
    [showComposer, closeComposer],
  ], { yieldToConfirm: true });

  const handleSendComposer = async () => {
    if (composerBusyRef.current || !venueId) return;
    if (!composerData.message.trim()) {
      setToast({ type: 'error', text: 'Message Is Required' });
      return;
    }
    if (composerData.message.length > (composerData.channels.includes('sms') ? SMS_MESSAGE_LIMIT : MESSAGE_LIMIT)) {
      setToast({ type: 'error', text: 'Message Is Too Long For The Selected Channels' });
      return;
    }
    if (composerData.audience === 'member') {
      if (!composerData.memberId && !composerData.phone.trim()) {
        setToast({ type: 'error', text: 'Select A Member Or Enter A Phone Number' });
        return;
      }
      await executeSendComposer();
      return;
    }

    // Room-wide: count the audience and ask before anything goes out.
    composerBusyRef.current = true;
    setComposerSending(true);
    let reach = null;
    try {
      const res = await commanderFetch(
        `/api/commander/notifications/send?preview=1&venue_id=${encodeURIComponent(venueId)}&target=${composerData.audience}`
      );
      const json = await readJson(res);
      if (res.ok && json?.success === true) reach = asNumber(apiData(json).recipient_count, null);
    } catch (err) {
      console.warn('Audience preview failed:', err);
    } finally {
      composerBusyRef.current = false;
      setComposerSending(false);
    }
    if (reach === 0) {
      setToast({ type: 'error', text: 'No Players In That Audience Right Now. Nothing Was Sent.' });
      return;
    }
    const audienceLabel = AUDIENCE_LABELS[composerData.audience] || 'This Audience';
    const channelLabels = CHANNEL_OPTIONS.filter(c => composerData.channels.includes(c.id)).map(c => c.label).join(', ');
    requestConfirm({
      title: reach === null ? `Send To ${audienceLabel}?` : `Send To ${reach} ${reach === 1 ? 'Player' : 'Players'}?`,
      message: `This Goes To ${audienceLabel} Over ${channelLabels}. It Cannot Be Recalled.`,
      confirmLabel: 'Send Now',
      variant: 'info',
      onConfirm: () => executeSendComposer()
    });
  };

  const executeSendComposer = async () => {
    if (composerBusyRef.current || !venueId) return;
    composerBusyRef.current = true;
    setComposerSending(true);
    try {
      const payload = {
        venue_id: venueId,
        type: composerData.type,
        title: composerData.title.trim() || undefined,
        message: composerData.message.trim(),
        channels: composerData.channels
      };

      if (composerData.audience === 'member') {
        if (composerData.memberId) payload.player_id = composerData.memberId;
        if (composerData.phone.trim()) payload.phone = composerData.phone.trim();
      } else {
        payload.target = composerData.audience;
      }

      const res = await commanderFetch('/api/commander/notifications/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await readJson(res);
      if (!res.ok || json?.success !== true) {
        setToast({ type: 'error', text: extractApiError(json, `Failed To Send Notification (${res.status})`) });
        return;
      }

      let tvPosted = null;
      if (composerData.alsoPostTv) {
        try {
          const tvRes = await commanderFetch('/api/commander/announcements', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              venue_id: venueId,
              title: composerData.title.trim() || null,
              message: composerData.message.trim(),
              type: 'announcement',
              priority: composerData.type === 'alert' ? 'urgent' : 'normal'
            })
          });
          tvPosted = tvRes.ok && (await readJson(tvRes))?.success === true;
          if (tvPosted) broadcastChange('announcements');
        } catch {
          tvPosted = false;
        }
      }

      setToast(notificationSendResult(json, tvPosted));
      setShowComposer(false);
      setComposerData({
        audience: 'all',
        channels: ['in_app', 'push'],
        alsoPostTv: false,
        type: 'announcement',
        title: '',
        message: '',
        memberId: '',
        memberName: '',
        phone: ''
      });
      setMemberQuery('');
      setMemberResults([]);
      setMemberSearchState('idle');
      await fetchNotifications(null, true);
      if (composerData.alsoPostTv) await fetchAnnouncements(null, true);
      broadcastChange('notifications');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Notification Outcome Unconfirmed. Check Delivery History Before Sending Again.' });
    } finally {
      composerBusyRef.current = false;
      setComposerSending(false);
    }
  };

  // ─── Announcements CRUD ───
  const openCreateForm = () => {
    setFormData({
      title: '',
      message: '',
      priority: 'normal',
      type: 'general',
      expires_at: '',
      starts_at: ''
    });
    setEditingAnnouncement(null);
    setShowTemplates(false);
    setShowCreateForm(true);
  };

  const openEditForm = (a) => {
    setFormData({
      title: a.title || '',
      message: a.message || '',
      priority: a.priority || 'normal',
      type: a.type || a.message_type || 'general',
      expires_at: toDateTimeLocalValue(a.expires_at),
      starts_at: toDateTimeLocalValue(a.starts_at)
    });
    setEditingAnnouncement(a);
    setShowTemplates(false);
    setShowCreateForm(true);
  };

  const applyTemplate = (tpl) => {
    setFormData(prev => ({
      ...prev,
      title: tpl.title,
      message: tpl.message,
      priority: tpl.priority,
      type: tpl.type
    }));
    setShowTemplates(false);
  };

  const saveAnnouncement = async () => {
    if (!formData.message.trim()) {
      setToast({ type: 'error', text: 'Message Is Required' });
      return;
    }

    const startsAtIso = formData.starts_at ? new Date(formData.starts_at).toISOString() : null;
    const expiresAtIso = formData.expires_at ? new Date(formData.expires_at).toISOString() : null;

    // NT-P0-5: Validate expires_at > starts_at before submission
    if (startsAtIso && expiresAtIso && new Date(expiresAtIso) <= new Date(startsAtIso)) {
      setToast({ type: 'error', text: 'Expiration Time Must Be After Start Time' });
      return;
    }

    setSavingAnnouncement(true);
    try {
      const res = await commanderFetch('/api/commander/announcements', {
        method: editingAnnouncement ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          editingAnnouncement
            ? {
                id: editingAnnouncement.id,
                title: formData.title,
                message: formData.message,
                priority: formData.priority,
                type: formData.type,
                expires_at: expiresAtIso,
                starts_at: startsAtIso
              }
            : {
                venue_id: venueId,
                title: formData.title,
                message: formData.message,
                priority: formData.priority,
                type: formData.type,
                expires_at: expiresAtIso,
                starts_at: startsAtIso
              }
        )
      });

      // Parse JSON BEFORE checking res.ok so server validation errors surface cleanly (NT-P0-5)
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: extractApiError(json, `Failed To Save Announcement (${res.status})`) });
        return;
      }

      setShowCreateForm(false);
      setEditingAnnouncement(null);
      setToast({ type: 'success', text: editingAnnouncement ? 'Announcement Updated' : 'Announcement Published' });
      await fetchAnnouncements(null, true);
      broadcastChange('announcements');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Failed To Save Announcement. Please Try Again.' });
    } finally {
      setSavingAnnouncement(false);
    }
  };

  const deleteAnnouncement = (id) => {
    requestConfirm({
      title: 'Delete Announcement?',
      message: 'This Will Remove The Announcement From All Room TVs And Cannot Be Undone.',
      confirmLabel: 'Delete',
      variant: 'danger',
      onConfirm: async () => {
        try {
          const res = await commanderFetch(`/api/commander/announcements?id=${id}`, {
            method: 'DELETE'
          });
          const json = await readJson(res);
          if (!res.ok || json?.success === false) {
            setToast({ type: 'error', text: extractApiError(json, `Delete Failed (${res.status})`) });
            return;
          }
          setAnnouncements(prev => prev.filter(a => a.id !== id));
          setToast({ type: 'success', text: 'Announcement Deleted' });
          broadcastChange('announcements');
        } catch (err) {
          console.warn(err);
          setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
        }
      }
    });
  };

  const formatRelativeTime = useCallback((ts) => {
    if (!ts) return '';
    if (nowMs == null) return formatClientDateTime(ts);
    const d = new Date(ts).getTime();
    if (!Number.isFinite(d)) return '';
    const diffMin = Math.floor((nowMs - d) / 60000);
    if (diffMin < 1) return 'Just Now';
    if (diffMin < 60) return `${diffMin}m Ago`;
    if (diffMin < 1440) return `${Math.floor(diffMin / 60)}h Ago`;
    return formatClientDateTime(ts, { month: 'short', day: 'numeric' });
  }, [nowMs]);

  const filteredNotifications = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return notifications.filter(n => {
      const nType = notificationDisplayType(n);
      if (typeFilter !== 'all' && nType !== typeFilter) return false;
      if (channelFilter !== 'all' && (n.channel || 'in_app') !== channelFilter) return false;
      if (statusFilter !== 'all' && (n.status || 'sent') !== statusFilter) return false;
      if (q) {
        const hay = `${n.title || ''} ${n.message || n.body || ''} ${nType} ${n.metadata?.error || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [notifications, typeFilter, channelFilter, statusFilter, searchTerm]);

  const filteredAnnouncements = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return announcements;
    return announcements.filter(a => `${a.title || ''} ${a.message || ''} ${a.type || ''}`.toLowerCase().includes(q));
  }, [announcements, searchTerm]);

  function toggleComposerChannel(channelId) {
    setComposerData(prev => {
      const exists = prev.channels.includes(channelId);
      if (exists && prev.channels.length === 1) return prev;
      return {
        ...prev,
        channels: exists ? prev.channels.filter(c => c !== channelId) : [...prev.channels, channelId]
      };
    });
  }

  if (!staff) {
    return (
      <CommanderLayout title="Notifications & Announcements" backHref="/commander/dashboard?card=displays">
        <div className="cmd-page flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
        </div>
      </CommanderLayout>
    );
  }

  const composerSmsEnabled = composerData.channels.includes('sms');
  const composerLimit = composerSmsEnabled ? SMS_MESSAGE_LIMIT : MESSAGE_LIMIT;
  const composerTooLong = composerData.message.length > composerLimit;
  const composerNeedsRecipient = composerData.audience === 'member' && !composerData.memberId && !composerData.phone.trim();
  const composerBlockedReason = !composerData.message.trim()
    ? 'Type A Message To Send.'
    : composerTooLong
      ? `Shorten The Message To ${composerLimit} Characters Or Turn Off SMS.`
      : composerNeedsRecipient
        ? 'Select A Member Or Enter A Phone Number.'
        : '';
  const composerSegments = composerData.message.length === 0 ? 0 : Math.ceil(composerData.message.length / 160);

  return (
    <CommanderLayout title="Notifications & Announcements" backHref="/commander/dashboard?card=displays">
      <SEOHead
        title="Commander - Notifications & Announcements"
        description="Club Commander Notification Center And Room TV Announcements Manager."
        noindex={true}
      />

      <CobaltWorkspace section="displays" className={cobaltStyles.workspace}>
        <PageBar
          title="Notifications & Announcements"
          summary="Inspect Venue Alerts, Retry Failed SMS Or Push Deliveries, And Manage Room TV & Tablet Announcements."
          steps={HELP_STEPS}
          status={activeTab === 'notifications' ? `${unreadCount} Unread` : (nowMs == null ? `${announcements.length} Announcements` : announcementCountLabel(announcements, nowMs))}
        >
          <SatinButton variant="primary"
            type="button"
            onClick={() => setShowComposer(true)}
            className="min-h-[44px] px-4 rounded-lg hover:bg-[#1054AE] text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
          >
            <Send className="w-4 h-4" />
            Send Broadcast
          </SatinButton>
          <a
            href="/commander/displays/announcements?preview=1"
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[44px] px-3.5 rounded-lg bg-[#132A42] border border-[#2A4560] hover:border-[#1054AE] text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5 transition-colors"
          >
            <Tv className="w-4 h-4" />
            Preview TV Display
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </PageBar>

        <DisplayWorkflowTabs
          label="Notification Workflows"
          activeKey={activeTab}
          onSelect={setActiveTab}
          items={[
            { key: 'notifications', label: 'Notifications', icon: Bell, description: 'Review Alerts & Delivery Status', count: unreadCount },
            { key: 'announcements', label: 'TV Announcements', icon: Megaphone, description: 'Publish Messages To Room Screens', count: announcements.length },
          ]}
        />

        <main className={`${cobaltStyles.content} space-y-4`}>
          <CobaltMetrics items={[
            { label: 'Unread Notifications', value: initialLoading ? 'Loading...' : loadError ? 'Unavailable' : unreadCount, icon: Bell },
            { label: 'TV Announcements', value: announcementsLoading ? 'Loading...' : announcementsError ? 'Unavailable' : announcements.length, icon: Megaphone },
          ]} />
          {/* Shared Search Bar */}
          <CobaltSection title={activeTab === 'notifications' ? 'Find A Notification' : 'Find An Announcement'} icon={Search}>
          <div className="relative">
            <Search className="w-4 h-4 text-[#93A9C0] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={activeTab === 'notifications' ? 'Messages Or Errors' : 'TV Announcements'}
              aria-label={activeTab === 'notifications' ? 'Search Notifications' : 'Search TV Announcements'}
              className="cmd-input w-full pl-10 text-sm"
            />
          </div>
          </CobaltSection>

          {/* ─── NOTIFICATIONS TAB ─── */}
          {activeTab === 'notifications' && (
            <>
              <TestPushPanel venueId={venueId} />
              <DeliverabilityHealthPanel venueId={venueId} />
              <div className="bg-[#0A1829] border border-[#2A4560] rounded-xl px-4 py-3 flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-2">
                  {[
                    { id: 'all', label: 'All' },
                    { id: 'unread', label: `Unread (${unreadCount})` }
                  ].map(f => (
                    <SatinButton variant={filter === f.id ? 'primary' : 'secondary'}
                      key={f.id}
                      type="button"
                      onClick={() => setFilter(f.id)}
                      className={`min-h-[44px] px-4 rounded-lg text-xs font-semibold transition-colors ${
                        filter === f.id
                          ? 'text-white'
                          : 'text-[#BDD0E2] hover:bg-[#1B3753]'
                      }`}
                    >
                      {f.label}
                    </SatinButton>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2 ml-auto">
                  <select
                    aria-label="Filter By Notification Type"
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value)}
                    className="min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#2A4560] text-xs text-white"
                  >
                    <option value="all">All Types</option>
                    <option value="called_for_seat">Seat Called</option>
                    <option value="seat_available">Seat Available</option>
                    <option value="announcement">Announcement</option>
                    <option value="promotion">Promotion</option>
                    <option value="tournament_starting">Tournament</option>
                    <option value="alert">Alert</option>
                    <option value="dealer_booking_request">Dealer Booking</option>
                    <option value="equipment_rental_request">Equipment Rental</option>
                    <option value="comp_earned">Comp Earned</option>
                    <option value="custom">Other</option>
                  </select>

                  <select
                    aria-label="Filter By Channel"
                    value={channelFilter}
                    onChange={(e) => setChannelFilter(e.target.value)}
                    className="min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#2A4560] text-xs text-white"
                  >
                    <option value="all">All Channels</option>
                    <option value="in_app">In-App</option>
                    <option value="push">Push</option>
                    <option value="sms">SMS</option>
                    <option value="email">Email</option>
                  </select>

                  <select
                    aria-label="Filter By Delivery Status"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#2A4560] text-xs text-white"
                  >
                    <option value="all">All Statuses</option>
                    <option value="sent">Sent</option>
                    <option value="pending">Pending</option>
                    <option value="failed">Failed</option>
                  </select>

                  {unreadCount > 0 && (
                    <SatinButton variant="secondary"
                      type="button"
                      onClick={markAllRead}
                      disabled={markingAll}
                      className="min-h-[44px] px-3.5 rounded-lg hover:bg-[#1B3753] text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {markingAll ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCheck className="w-4 h-4" />}
                      Mark All Read
                    </SatinButton>
                  )}

                  <SatinButton variant="secondary"
                    type="button"
                    aria-label="Refresh Notifications"
                    onClick={() => fetchNotifications(null, false)}
                    disabled={refreshing}
                    className="min-h-[44px] min-w-[44px] rounded-lg hover:bg-[#1B3753] flex items-center justify-center text-[#BDD0E2]"
                  >
                    <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                  </SatinButton>
                </div>
              </div>

              {initialLoading ? (
                <div className="flex items-center justify-center py-20">
                  <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
                </div>
              ) : loadError ? (
                <LoadError message={loadError} onRetry={() => fetchNotifications(null, false)} />
              ) : filteredNotifications.length === 0 ? (
                <div className="cmd-panel p-12 border border-[#2A4560] flex flex-col items-center justify-center text-center">
                  <BellOff className="w-12 h-12 text-[#7F97B0] mb-3" />
                  <p className="text-[#BDD0E2] text-sm font-semibold">
                    {filter === 'unread' ? 'No Unread Notifications' : 'No Matching Notifications'}
                  </p>
                  <p className="text-xs text-[#93A9C0] mt-1">
                    Try Adjusting Your Filters Or Send A New Venue Broadcast.
                  </p>
                </div>
              ) : (
                <div className="bg-[#0A1829] border border-[#2A4560] rounded-2xl overflow-hidden divide-y divide-[#2A4560]">
                  {filteredNotifications.map(n => {
                    // NT-P0-2 and 2026-12-11: the type the row was sent as
                    const nType = notificationDisplayType(n);
                    const cfg = TYPE_CONFIG[nType] || TYPE_CONFIG.custom;
                    const Icon = cfg.icon;
                    const isUnread = !n.read_at && !(notificationScope === 'venue' && n.player_id);
                    const isFailed = n.status === 'failed';
                    const channelLabel = (n.channel || 'in_app').replace('_', '-').toUpperCase();

                    return (
                      <div
                        key={n.id}
                        onClick={() => isUnread && markAsRead(n.id)}
                        className={`px-4 py-3.5 flex items-start gap-3 transition-colors ${
                          isUnread ? 'bg-[#0C55C0]/10 cursor-pointer hover:bg-[#0C55C0]/15' : ''
                        }`}
                      >
                        <div
                          className="w-10 h-10 rounded-full flex items-center justify-center shrink-0"
                          style={{ backgroundColor: `${cfg.color}20` }}
                        >
                          <Icon className="w-5 h-5" style={{ color: cfg.color }} />
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-bold uppercase" style={{ color: cfg.color }}>
                              {cfg.label}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-[#132A42] text-xs font-semibold text-[#F2F7FF]">
                              {channelLabel}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-xs font-semibold uppercase ${
                                isFailed
                                  ? 'bg-[#EF4444]/15 text-[#EF4444]'
                                  : n.status === 'pending'
                                    ? 'bg-[#1054AE]/15 text-[#F2F7FF]'
                                    : 'bg-[#1054AE]/15 text-[#F2F7FF]'
                              }`}
                            >
                              {n.status || 'Sent'}
                            </span>
                            {isUnread && <span className="w-2.5 h-2.5 rounded-full bg-[#1054AE]" />}
                            <span className="text-xs text-[#93A9C0] ml-auto">
                              {formatRelativeTime(n.created_at)}
                            </span>
                          </div>

                          {n.title && <p className="text-sm font-semibold text-white mt-1">{n.title}</p>}
                          <p className="text-sm text-[#BDD0E2] mt-0.5">{n.message || n.body}</p>

                          {isFailed && n.metadata?.error && (
                            <p className="text-xs text-[#EF4444] font-medium mt-1.5">
                              Error: {n.metadata.error}
                            </p>
                          )}

                          {n.poker_venues?.name && (
                            <p className="text-xs text-[#93A9C0] mt-1">{n.poker_venues.name}</p>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isFailed && (n.notification_type === 'called_for_seat' && n.channel === 'sms' && n.metadata?.waitlist_id ? (
                            <button type="button" className="min-h-[44px] px-3 text-xs font-semibold"
                              onClick={(e) => { e.stopPropagation(); router.push('/commander/waitlist/desk'); }}>
                              Waitlist Desk
                            </button>
                          ) : (
                            <SatinButton variant="primary"
                              type="button"
                              disabled={retryingId === n.id}
                              onClick={(e) => { e.stopPropagation(); retryNotification(n.id); }}
                              aria-label="Retry Failed Notification"
                              className="min-h-[44px] px-3 rounded-lg hover:bg-[#1054AE] text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-50"
                            >
                              {retryingId === n.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <RotateCcw className="w-3.5 h-3.5" />
                              )}
                              Retry
                            </SatinButton>
                          ))}
                          <SatinButton variant="danger"
                            type="button"
                            onClick={(e) => { e.stopPropagation(); deleteNotification(n); }}
                            aria-label="Delete Notification"
                            className="min-h-[44px] min-w-[44px] rounded-lg hover:bg-[#EF4444]/20 text-[#BDD0E2] hover:text-[#EF4444] flex items-center justify-center transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </SatinButton>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* ─── ANNOUNCEMENTS TAB ─── */}
          {activeTab === 'announcements' && (
            <>
              <div className="bg-[#0A1829] border border-[#2A4560] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs font-semibold text-[#BDD0E2]">
                  {nowMs == null
                    ? `${filteredAnnouncements.length} Announcement${filteredAnnouncements.length !== 1 ? 's' : ''}`
                    : announcementCountLabel(filteredAnnouncements, nowMs)}
                </p>
                <div className="flex items-center gap-2">
                  <SatinButton variant="secondary"
                    type="button"
                    aria-label="Refresh Announcements"
                    onClick={() => fetchAnnouncements(null, false)}
                    className="min-h-[44px] min-w-[44px] rounded-lg hover:bg-[#1B3753] text-[#BDD0E2] flex items-center justify-center"
                  >
                    <RefreshCw className={`w-4 h-4 ${announcementsLoading ? 'animate-spin' : ''}`} />
                  </SatinButton>
                  <SatinButton variant="primary"
                    type="button"
                    onClick={openCreateForm}
                    className="min-h-[44px] px-4 rounded-lg hover:bg-[#1054AE] text-white text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Plus className="w-4 h-4" />
                    New Announcement
                  </SatinButton>
                </div>
              </div>

              {announcementsLoading ? (
                <div className="flex justify-center py-16">
                  <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
                </div>
              ) : announcementsError ? (
                <LoadError message={announcementsError} onRetry={() => fetchAnnouncements(null, false)} />
              ) : filteredAnnouncements.length === 0 ? (
                <div className="cmd-panel p-12 border border-[#2A4560] flex flex-col items-center justify-center text-center">
                  <Megaphone className="w-12 h-12 text-[#7F97B0] mb-3" />
                  <p className="text-base font-semibold text-[#BDD0E2]">No Announcements</p>
                  <p className="text-sm text-[#93A9C0] mt-1 mb-5">
                    Create An Announcement To Display On Room TVs, Kiosks, And Dealer Tablets.
                  </p>
                  <SatinButton variant="primary"
                    type="button"
                    onClick={openCreateForm}
                    className="min-h-[44px] px-5 rounded-xl hover:bg-[#1054AE] text-white text-sm font-semibold flex items-center gap-2"
                  >
                    <Plus className="w-4 h-4" />
                    Create First Announcement
                  </SatinButton>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredAnnouncements.map(a => {
                    const pcfg = PRIORITY_CONFIG[a.priority] || PRIORITY_CONFIG.normal;
                    const isScheduled = a.starts_at && nowMs != null && new Date(a.starts_at).getTime() > nowMs;
                    return (
                      <div
                        key={a.id}
                        className="bg-[#0A1829] border border-[#2A4560] rounded-xl p-4"
                        style={{ borderLeftWidth: 4, borderLeftColor: pcfg.color }}
                      >
                        <div className="flex flex-wrap items-center gap-2 mb-2">
                          <span
                            className="text-xs font-bold uppercase px-2.5 py-0.5 rounded"
                            style={{ color: pcfg.color, backgroundColor: pcfg.bg }}
                          >
                            {pcfg.label}
                          </span>
                          <span className="text-xs font-semibold uppercase px-2.5 py-0.5 rounded bg-[#132A42] text-[#BDD0E2]">
                            {a.type || a.message_type || 'General'}
                          </span>
                          {isScheduled && (
                            <span className="text-xs font-bold uppercase px-2.5 py-0.5 rounded bg-[#1054AE]/15 text-[#F2F7FF]">
                              Scheduled
                            </span>
                          )}
                          <span className="text-xs text-[#93A9C0] ml-auto">
                            {isScheduled
                              ? `Starts ${formatClientDateTime(a.starts_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
                              : formatRelativeTime(a.created_at)}
                          </span>
                        </div>

                        {a.title && <p className="text-base font-bold text-white mb-1">{a.title}</p>}
                        <p className="text-sm text-[#BDD0E2] leading-relaxed mb-3">{a.message}</p>

                        {a.expires_at && (
                          <p className="text-xs text-[#93A9C0] mb-3">
                            Expires: {formatClientDateTime(a.expires_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                          </p>
                        )}

                        <div className="flex gap-2 pt-3 border-t border-[#2A4560]">
                          <SatinButton variant="secondary"
                            type="button"
                            onClick={() => openEditForm(a)}
                            className="flex-1 min-h-[44px] rounded-lg hover:bg-[#1B3753] text-[#BDD0E2] hover:text-white text-xs font-semibold flex items-center justify-center gap-1.5"
                          >
                            <Edit3 className="w-4 h-4" />
                            Edit
                          </SatinButton>
                          <SatinButton variant="danger"
                            type="button"
                            onClick={() => deleteAnnouncement(a.id)}
                            className="flex-1 min-h-[44px] rounded-lg hover:bg-[#EF4444]/20 text-[#EF4444] text-xs font-semibold flex items-center justify-center gap-1.5"
                          >
                            <Trash2 className="w-4 h-4" />
                            Delete
                          </SatinButton>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </main>

        {/* ─── BUILT-IN SMS / PUSH / IN-APP / EMAIL COMPOSER MODAL (NT-P1-1) ─── */}
        {showComposer && (
          <div
            className="fixed inset-0 bg-black/75 z-50 flex items-center justify-center p-4"
            onClick={closeComposer}
            role="dialog"
            aria-modal="true"
            aria-label="Send Notification Or Broadcast"
          >
            <div
              className="bg-[#0A1829] border border-[#2A4560] rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-5 py-4 border-b border-[#2A4560]">
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <Send className="w-4 h-4 text-[#F2F7FF]" />
                  Send Notification / Broadcast
                </h2>
                <button
                  type="button"
                  onClick={closeComposer}
                  disabled={composerSending}
                  aria-label="Close Broadcast Composer"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#BDD0E2] hover:text-white rounded-lg"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                {/* Audience */}
                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
                    Audience
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {[
                      { id: 'all', label: 'All Active' },
                      { id: 'waitlist', label: 'Waitlist' },
                      { id: 'seated', label: 'Seated' },
                      { id: 'member', label: 'Specific Member' }
                    ].map(aud => (
                      <SatinButton variant={composerData.audience === aud.id ? 'primary' : 'secondary'}
                        key={aud.id}
                        type="button"
                        aria-pressed={composerData.audience === aud.id}
                        onClick={() => setComposerData(prev => ({ ...prev, audience: aud.id }))}
                        className={`min-h-[44px] px-2 rounded-lg border text-xs font-semibold transition-colors ${
                          composerData.audience === aud.id
                            ? 'border-[#1054AE] text-white'
                            : 'border-[#2A4560] text-[#BDD0E2] hover:border-[#445E77]'
                        }`}
                      >
                        {aud.label}
                      </SatinButton>
                    ))}
                  </div>
                </div>

                {/* Specific Member Picker */}
                {composerData.audience === 'member' && (
                  <div className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] space-y-2.5">
                    <label className="block text-xs font-semibold text-[#F2F7FF] uppercase">
                      Find Member Or Enter Phone
                    </label>
                    <input
                      type="text"
                      value={memberQuery}
                      onChange={(e) => {
                        const value = e.target.value;
                        setMemberQuery(value);
                        // Typing a different name drops the earlier pick, so
                        // the message cannot go to a member no longer shown.
                        setComposerData(prev => (
                          prev.memberId && value !== prev.memberName
                            ? { ...prev, memberId: '', memberName: '', phone: '' }
                            : prev
                        ));
                      }}
                      placeholder="Search Member By Name..."
                      className="cmd-input w-full text-sm"
                    />
                    {memberSearching && (
                      <p className="text-xs text-[#93A9C0]">Searching Members...</p>
                    )}
                    {!memberSearching && memberSearchState === 'done' && memberResults.length === 0 && (
                      <p className="text-xs text-[#93A9C0]">No Members Match That Search.</p>
                    )}
                    {!memberSearching && memberSearchState === 'failed' && (
                      <p className="text-xs text-[#EF4444]">Member Search Failed. Try Again Or Enter A Phone Number.</p>
                    )}
                    {memberResults.length > 0 && (
                      <div className="max-h-32 overflow-y-auto divide-y divide-[#2A4560] border border-[#2A4560] rounded-lg">
                        {memberResults.map(m => {
                          const picked = composerMemberSelection(m);
                          const displayName = picked.memberName;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                setComposerData(prev => ({ ...prev, ...picked }));
                                setMemberQuery(displayName);
                                setMemberResults([]);
                                setMemberSearchState('idle');
                              }}
                              className="w-full min-h-[40px] px-3 py-2 text-left text-xs text-white hover:bg-[#132A42] flex items-center justify-between"
                            >
                              <span className="font-semibold">{displayName}</span>
                              {m.phone && <span className="text-[#93A9C0]">{m.phone}</span>}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {composerData.memberName && (
                      <p className="text-xs text-[#F2F7FF] font-semibold flex items-center gap-1.5">
                        <UserCheck className="w-3.5 h-3.5" />
                        Selected: {composerData.memberName}
                      </p>
                    )}
                    <input
                      type="tel"
                      value={composerData.phone}
                      onChange={(e) => setComposerData(prev => ({ ...prev, phone: e.target.value }))}
                      placeholder="Optional Direct Phone For SMS (E.g. 555-0199)"
                      className="cmd-input w-full text-sm"
                    />
                  </div>
                )}

                {/* Channels */}
                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
                    Delivery Channels
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {CHANNEL_OPTIONS.map(({ id, label, icon: Icon }) => {
                      const active = composerData.channels.includes(id);
                      return (
                        <SatinButton variant={active ? 'primary' : 'secondary'}
                          key={id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleComposerChannel(id)}
                          className={`min-h-[44px] px-2 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                            active
                              ? 'border-[#1054AE] text-[#F2F7FF]'
                              : 'border-[#2A4560] text-[#93A9C0]'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          {label}
                        </SatinButton>
                      );
                    })}
                  </div>
                </div>

                {/* Also Mirror To TV Wall */}
                <label className="flex items-center justify-between p-3 min-h-[44px] rounded-lg bg-[#040D18] border border-[#2A4560] cursor-pointer">
                  <span className="text-xs font-semibold text-white">Also Display On Room TVs & Dealer Tablets</span>
                  <input
                    type="checkbox"
                    checked={composerData.alsoPostTv}
                    onChange={(e) => setComposerData(prev => ({ ...prev, alsoPostTv: e.target.checked }))}
                    className="w-5 h-5 rounded border-[#445E77] text-[#F2F7FF]"
                  />
                </label>

                {/* Type + Title */}
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1.5">
                      Notification Type
                    </label>
                    <select
                      value={composerData.type}
                      onChange={(e) => setComposerData(prev => ({ ...prev, type: e.target.value }))}
                      className="cmd-input w-full text-sm"
                    >
                      <option value="announcement">Announcement</option>
                      <option value="promotion">Promotion</option>
                      <option value="tournament_starting">Tournament Starting</option>
                      <option value="called_for_seat">Seat Called</option>
                      <option value="seat_available">Seat Available</option>
                      <option value="alert">Room Alert</option>
                      <option value="custom">Custom</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1.5">
                      Title (Optional)
                    </label>
                    <input
                      type="text"
                      value={composerData.title}
                      onChange={(e) => setComposerData(prev => ({ ...prev, title: e.target.value }))}
                      placeholder="E.g. Seat Ready At Table 4"
                      className="cmd-input w-full text-sm"
                    />
                  </div>
                </div>

                {/* Message */}
                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] uppercase mb-1.5">
                    Message *
                  </label>
                  <textarea
                    rows={3}
                    maxLength={Math.max(composerLimit, composerData.message.length)}
                    value={composerData.message}
                    onChange={(e) => setComposerData(prev => ({ ...prev, message: e.target.value }))}
                    placeholder="Type Your Notification Message..."
                    className="cmd-input w-full text-sm resize-none"
                  />
                  <div className="flex justify-between mt-1 text-xs">
                    <span className={composerTooLong ? 'text-[#EF4444] font-semibold' : 'text-[#93A9C0]'}>
                      {composerData.message.length}/{composerLimit} Characters
                      {composerSmsEnabled && composerData.message.length > 0 && ` • ${composerSegments} SMS Segment${composerSegments === 1 ? '' : 's'}`}
                    </span>
                  </div>
                </div>
              </div>

              {composerBlockedReason && (
                <p className="px-5 pb-3 text-xs text-[#93A9C0]">{composerBlockedReason}</p>
              )}
              <div className="flex gap-2.5 px-5 py-4 border-t border-[#2A4560]">
                <SatinButton variant="secondary"
                  type="button"
                  onClick={closeComposer}
                  disabled={composerSending}
                  className="flex-1 min-h-[48px] rounded-xl hover:bg-[#1B3753] text-[#BDD0E2] text-sm font-semibold disabled:opacity-50"
                >
                  Cancel
                </SatinButton>
                <SatinButton variant="primary"
                  type="button"
                  disabled={composerSending || Boolean(composerBlockedReason)}
                  onClick={handleSendComposer}
                  className="flex-1 min-h-[48px] rounded-xl hover:bg-[#1054AE] text-white text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {composerSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  Send Now
                </SatinButton>
              </div>
            </div>
          </div>
        )}

        {/* ─── CREATE / EDIT TV ANNOUNCEMENT MODAL ─── */}
        {showCreateForm && (
          <div
            className="fixed inset-0 bg-black/75 z-50 flex items-center justify-center p-4"
            onClick={() => { setShowCreateForm(false); setEditingAnnouncement(null); }}
            role="dialog"
            aria-modal="true"
            aria-label={editingAnnouncement ? 'Edit Announcement' : 'New Announcement'}
          >
            <div
              className="bg-[#0A1829] border border-[#2A4560] rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-5 py-4 border-b border-[#2A4560]">
                <h2 className="text-base font-bold text-white">
                  {editingAnnouncement ? 'Edit Announcement' : 'New Announcement'}
                </h2>
                <button
                  type="button"
                  onClick={() => { setShowCreateForm(false); setEditingAnnouncement(null); }}
                  aria-label="Close Announcement Form"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#BDD0E2] hover:text-white rounded-lg"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                {/* Template Picker (NT-P0-7: fixed hover + removed empty emoji spans) */}
                {!editingAnnouncement && (
                  <div>
                    <SatinButton variant={showTemplates ? 'primary' : 'secondary'}
                      type="button"
                      onClick={() => setShowTemplates(prev => !prev)}
                      className={`w-full min-h-[44px] px-4 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors ${
                        showTemplates ? 'text-white' : 'text-[#BDD0E2] hover:bg-[#1B3753]'
                      }`}
                    >
                      {showTemplates ? 'Hide Templates' : 'Use A Template'}
                      <ChevronDown className={`w-4 h-4 transition-transform ${showTemplates ? 'rotate-180' : ''}`} />
                    </SatinButton>
                    {showTemplates && (
                      <div className="grid grid-cols-2 gap-2 mt-2.5 max-h-52 overflow-y-auto">
                        {ANNOUNCEMENT_TEMPLATES.map((tpl) => (
                          <SatinButton variant="primary"
                            key={tpl.name}
                            type="button"
                            onClick={() => applyTemplate(tpl)}
                            className="min-h-[44px] px-3 py-2 rounded-xl border border-[#2A4560] hover:border-[#1054AE] text-white text-left text-xs font-semibold transition-colors"
                          >
                            {tpl.name}
                          </SatinButton>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* 2026-12-11: three surface toggles stood here. Nothing read
                    them: an announcement always shows on every room surface. */}
                <p className="text-xs text-[#93A9C0]">
                  Shows On Room TVs, The Player Kiosk, And Dealer Tablets.
                </p>

                {/* Title */}
                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                    Title (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="E.g. Happy Hour Starting Now"
                    value={formData.title}
                    onChange={e => setFormData(p => ({ ...p, title: e.target.value }))}
                    className="cmd-input w-full text-sm"
                  />
                </div>

                {/* Message */}
                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                    Message *
                  </label>
                  <textarea
                    placeholder="Type Your Announcement Message..."
                    value={formData.message}
                    onChange={e => setFormData(p => ({ ...p, message: e.target.value }))}
                    rows={3}
                    className="cmd-input w-full text-sm resize-y"
                  />
                </div>

                {/* Priority + Type */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                      Priority
                    </label>
                    <select
                      value={formData.priority}
                      onChange={e => setFormData(p => ({ ...p, priority: e.target.value }))}
                      className="cmd-input w-full text-sm"
                    >
                      {Object.entries(PRIORITY_CONFIG).map(([val, cfg]) => (
                        <option key={val} value={val}>{cfg.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                      Type
                    </label>
                    <select
                      value={formData.type}
                      onChange={e => setFormData(p => ({ ...p, type: e.target.value }))}
                      className="cmd-input w-full text-sm"
                    >
                      {ANNOUNCEMENT_TYPES.map(t => (
                        <option key={t.value} value={t.value}>{t.label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Scheduling */}
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                      Starts At (Optional)
                    </label>
                    <input
                      type="datetime-local"
                      value={formData.starts_at}
                      onChange={e => setFormData(p => ({ ...p, starts_at: e.target.value }))}
                      className="cmd-input w-full text-sm"
                    />
                    <p className="text-xs text-[#93A9C0] mt-1">Leave Blank To Publish Immediately</p>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
                      Expires At (Optional)
                    </label>
                    <input
                      type="datetime-local"
                      value={formData.expires_at}
                      onChange={e => setFormData(p => ({ ...p, expires_at: e.target.value }))}
                      className="cmd-input w-full text-sm"
                    />
                    <p className="text-xs text-[#93A9C0] mt-1">Leave Blank For No Expiration</p>
                  </div>
                </div>

                {/* Live Preview */}
                {formData.message && (
                  <div
                    className="rounded-xl p-3.5 border"
                    style={{
                      backgroundColor: (PRIORITY_CONFIG[formData.priority] || PRIORITY_CONFIG.normal).bg,
                      borderColor: `${(PRIORITY_CONFIG[formData.priority] || PRIORITY_CONFIG.normal).color}55`
                    }}
                  >
                    <p className="text-xs font-bold text-[#93A9C0] uppercase tracking-wide mb-1">
                      Preview
                    </p>
                    {formData.title && <p className="text-sm font-bold text-white mb-0.5">{formData.title}</p>}
                    <p className="text-sm text-[#BDD0E2]">{formData.message}</p>
                  </div>
                )}
              </div>

              <div className="flex gap-2.5 px-5 py-4 border-t border-[#2A4560]">
                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => { setShowCreateForm(false); setEditingAnnouncement(null); }}
                  className="flex-1 min-h-[48px] rounded-xl hover:bg-[#1B3753] text-[#BDD0E2] text-sm font-semibold"
                >
                  Cancel
                </SatinButton>
                <SatinButton variant="primary"
                  type="button"
                  onClick={saveAnnouncement}
                  disabled={savingAnnouncement}
                  className="flex-1 min-h-[48px] rounded-xl hover:bg-[#1054AE] text-white text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {savingAnnouncement ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  {editingAnnouncement ? 'Save Changes' : (formData.starts_at ? 'Schedule' : 'Publish')}
                </SatinButton>
              </div>
            </div>
          </div>
        )}
      </CobaltWorkspace>

      {/* TOAST */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-6 right-6 z-50 px-5 py-3 rounded-xl text-white text-sm font-semibold shadow-xl flex items-center gap-2 max-w-sm ${
            toast.type === 'success' ? 'bg-[#0C55C0]' : 'bg-[#EF4444]'
          }`}
        >
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            className="ml-2 p-1 text-white/90 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <ConfirmDialog />
    </CommanderLayout>
  );
}
