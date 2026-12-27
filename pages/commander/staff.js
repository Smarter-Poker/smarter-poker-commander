import CobaltWorkspace, { CobaltSection } from '../../src/components/commander/shared/CobaltWorkspace';
/**
 * Commander Staff Management Page
 * Dark industrial sci-fi gaming theme (#SMARTERDESIGN)
 * Wave 5A: Bcrypt-safe Edit/Reset PIN, visible errors + LoadError, Active/Inactive
 * tabs + Role filters + live On-Shift badges, granular permission overrides UI,
 * XSS-safe Reprint QR Badge, and PIN-terminal claim codes.
 * NO EMOJIS - Lucide icons only.
 */
import { copyText } from '../../src/lib/commander/copyText';
import { readStaffOverride, saveStaffOverride } from '../../src/lib/commander/staffOverride';
import { useState, useEffect, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Plus,
  Edit2,
  User,
  Loader2,
  X,
  AlertTriangle,
  CreditCard,
  QrCode,
  Link2,
  Copy,
  CheckCircle,
  Search,
  KeyRound,
  Lock,
  Printer,
  Shield,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  RefreshCw,
  Clock,
  Settings,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import useDebounce from '../../src/hooks/useDebounce';
import Pagination from '../../src/components/commander/shared/Pagination';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { HARDWARE_SCAN_EVENT, isStaffBadgeScan } from '../../src/lib/commander/hardwareWedge';
import { playScanTone } from '../../src/lib/commander/scanFeedback';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { qrSymbol } from '../../src/lib/commander/qrSymbol';
import PageBar from '../../src/components/commander/shared/PageBar';
import PinLockoutBanner from '../../src/components/commander/staff/PinLockoutBanner';
import { SatinButton, SatinChip, SatinDialog } from '../../src/components/commander/shared/Satin';
import { changedStaffFields, dealerSyncMessage, staffScanAction } from '../../src/lib/commander/staffPageRules';
import { DEFAULT_PERMISSIONS } from '../../src/lib/commander/roleAccess';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../src/lib/commander/apiShape';
import {
  isEnterableStaffPin,
  validateNewStaffPin,
  STAFF_PIN_ENTRY_MAX,
} from '../../src/lib/commander/staffPinRules';

const BadgeCheckPanel = dynamic(
  () => import('../../src/components/commander/staff/BadgeCheckPanel'),
  { ssr: false },
);
const StaffPasskeyManagerPanel = dynamic(
  () => import('../../src/components/commander/security/StaffPasskeyManagerPanel'),
  { ssr: false },
);
const StaffFlightSimulatorPanel = dynamic(
  () => import('../../src/components/commander/staff/StaffFlightSimulatorPanel'),
  { ssr: false },
);

const ID_TYPES = [
  { value: 'drivers_license', label: "Driver's License" },
  { value: 'state_id', label: 'State ID' },
  { value: 'passport', label: 'Passport' },
  { value: 'military_id', label: 'Military ID' },
];

const US_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA',
  'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
  'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT',
  'VA', 'WA', 'WV', 'WI', 'WY', 'DC',
];

const ROLES = [
  { value: 'owner', label: 'Owner', color: 'bg-[#1054AE] text-white' },
  { value: 'manager', label: 'Manager', color: 'bg-[#2563EB] text-white' },
  { value: 'dualrate', label: 'Dual Rate', color: 'bg-[#22558D] text-white' },
  { value: 'floor', label: 'Floor', color: 'bg-[#22558D] text-white' },
  { value: 'brush', label: 'Brush', color: 'bg-[#1D4ED8] text-white' },
  { value: 'cashier', label: 'Cashier', color: 'bg-[#1054AE]/80 text-white' },
  { value: 'dealer', label: 'Dealer', color: 'bg-[#6B7280] text-white' },
  { value: 'security', label: 'Security', color: 'bg-[#DC2626] text-white' },
];

const PERMISSION_ITEMS = [
  { key: 'manage_staff', label: 'Manage Staff' },
  { key: 'manage_games', label: 'Manage Cash Games' },
  { key: 'manage_waitlist', label: 'Manage Waitlist' },
  { key: 'manage_settings', label: 'Manage Venue Settings' },
  { key: 'issue_comps', label: 'Issue Player Comps' },
  { key: 'view_reports', label: 'View Financial Reports' },
  { key: 'view_analytics', label: 'View Room Analytics' },
  { key: 'send_notifications', label: 'Send Player Notifications' },
  { key: 'manage_billing', label: 'Manage Subscription Billing' },
];

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractApiError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

export function buildStaffPatchPayload(form) {
  const payload = {
    display_name: form.displayName.trim(),
    email: form.email.trim() || null,
    phone: form.phone.trim() || null,
    role: form.role,
    is_active: form.isActive,
    id_type: form.idType || null,
    id_number: form.idNumber.trim() || null,
    id_state: form.idState || null,
    id_expiry: form.idExpiry || null,
    date_of_birth: form.dateOfBirth || null,
  };
  if (form.permissions && typeof form.permissions === 'object') {
    payload.permissions = form.permissions;
  }
  // Only include pin_code when explicitly provided (never overwrite bcrypt hash with empty string)
  if (form.pinCode && form.pinCode.trim().length > 0) {
    payload.pin_code = form.pinCode.trim();
  }
  return payload;
}

export default function CommanderStaffPage() {
  const router = useRouter();

  useEffect(() => { busEmit.sessionStart('commander-staff'); }, []);

  const [currentStaff, setCurrentStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [venue, setVenue] = useState(null);
  const [staffList, setStaffList] = useState([]);
  const [onShiftIds, setOnShiftIds] = useState(() => new Set());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingStaff, setEditingStaff] = useState(null);
  const [resetPinStaff, setResetPinStaff] = useState(null);
  const [rotateQrStaff, setRotateQrStaff] = useState(null);
  const [showChangeOwnPinModal, setShowChangeOwnPinModal] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [linkCodeData, setLinkCodeData] = useState(null);
  const [linkCodeLoading, setLinkCodeLoading] = useState(null);

  const [statusTab, setStatusTab] = useState('active'); // 'active' | 'inactive' | 'all'
  const [roleFilter, setRoleFilter] = useState('all');
  const [syncingDealers, setSyncingDealers] = useState(false);
  const [testQrInput, setTestQrInput] = useState('');
  const [testQrBusy, setTestQrBusy] = useState(false);
  const [testQrResult, setTestQrResult] = useState(null);
  const [guestDealerName, setGuestDealerName] = useState('');
  const [guestSeriesName, setGuestSeriesName] = useState('');
  const [guestPassHours, setGuestPassHours] = useState(72);
  const [guestPassBusy, setGuestPassBusy] = useState(false);
  const [guestPassResult, setGuestPassResult] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchQuery = useDebounce(searchTerm, 300);

  const [page, setPage] = useState(1);
  const [toast, setToast] = useState(null);
  const [error, setError] = useState('');
  const ITEMS_PER_PAGE = 50;

  // Toast auto-dismiss
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => { setPage(1); }, [debouncedSearchQuery, statusTab, roleFilter]);

  // The one badge test, used by the button, Enter and a scan while Settings is open.
  const testBadge = useCallback(async (raw) => {
    const code = String(raw || '').trim();
    if (!code || !venueId) return;
    setTestQrInput(code);
    setTestQrBusy(true);
    setTestQrResult(null);
    try {
      const res = await commanderFetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, qr_code: code, purpose: 'desk_test' }),
      });
      const json = await res.json().catch(() => null);
      setTestQrResult(json?.data || { valid: false, error: extractApiError(json, 'Could Not Verify Card') });
    } catch {
      setTestQrResult({ valid: false, error: 'Network Error Testing Card' });
    } finally {
      setTestQrBusy(false);
    }
  }, [venueId]);

  // A scanned staff badge: staffScanAction decides, this carries it out.
  const formOpen = Boolean(showAddModal || editingStaff || resetPinStaff || rotateQrStaff || showChangeOwnPinModal);
  const canManageStaff = currentStaff?.permissions?.manage_staff !== false;
  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isStaffBadgeScan(parsed)) return;
      const code = String(parsed.code || parsed.raw || '').trim();
      if (!code) return;
      event.preventDefault();
      const action = staffScanAction({
        code, staffList, settingsOpen: showSettings, formOpen, canManage: canManageStaff,
      });
      if (action.type === 'test') {
        testBadge(action.code);
        return;
      }
      if (action.type === 'busy' || action.type === 'unknown') {
        playScanTone('error');
        setToast({
          type: 'error',
          text: action.type === 'busy'
            ? 'Finish Or Close This Window Before Scanning Another Badge'
            : 'This Badge Does Not Belong To Anyone On Your Staff',
        });
        return;
      }
      playScanTone('success');
      if (action.type === 'open') setEditingStaff(action.staff);
      else setSearchTerm(action.staff.display_name || '');
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId, staffList, showSettings, formOpen, canManageStaff, testBadge]);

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
      setCurrentStaff(staffData);
      setVenueId(staffData.venue_id);
      if (staffData.venue_name) {
        setVenue({ id: staffData.venue_id, name: staffData.venue_name });
      }
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  // Fetch staff (including inactive) + active time-clock entries for On-Shift badges
  const fetchStaff = useCallback(async (signal) => {
    if (!venueId) return;
    const opts = signal ? { signal } : {};
    try {
      const [staffRes, clockRes] = await Promise.all([
        commanderFetch(`/api/commander/staff/venue/${venueId}?include_inactive=true`, opts),
        commanderFetch(`/api/commander/time-clock?venue_id=${venueId}`, opts).catch(() => null),
      ]);

      const staffJson = await readJson(staffRes);
      if (apiFailed(staffRes, staffJson)) {
        setLoadError(apiError(staffRes, staffJson, 'Staff Roster'));
        return;
      }
      setLoadError('');
      setStaffList(asArray(apiData(staffJson).staff));

      if (clockRes && clockRes.ok) {
        const clockJson = await readJson(clockRes);
        if (clockJson && clockJson.success !== false) {
          const activeIds = new Set(
            asArray(apiData(clockJson).entries)
              .filter((entry) => !entry.clock_out && !entry.is_forgotten)
              .map((entry) => String(entry.staff_id))
          );
          setOnShiftIds(activeIds);
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('Failed to fetch staff:', err);
      setLoadError('Could Not Load Staff Roster');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchStaff(ctrl.signal);
    commanderFetch('/api/commander/settings')
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .then((json) => {
        if (json?.data) {
          import('../../src/lib/commander/memberCardPrint')
            .then((mod) => mod.hydrateMemberCardPrefsFromSettings(json.data))
            .catch(() => {});
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [venueId, fetchStaff]);

  useCommanderSync(venueId, () => fetchStaff(), { entities: ['staff'] });

  async function printQRBadge(staff) {
    const qrCode = staff.qr_code || '';
    if (!qrCode) {
      setToast({ type: 'error', text: 'No QR Code Available For This Staff Member' });
      return;
    }
    const rawName = staff.display_name || staff.profiles?.display_name || 'Staff';
    const rawRoleLabel = ROLES.find((r) => r.value === staff.role)?.label || staff.role || 'Employee';
    const rawVenue = venue?.name || 'Club Commander';

    try {
      const { autoPrintStaffBadge } = await import('../../src/lib/commander/memberCardPrint');
      const res = await autoPrintStaffBadge(
        {
          display_name: rawName,
          role: staff.role || 'staff',
          qr_code: qrCode,
        },
        {
          venueName: rawVenue,
          badgeLabel: rawRoleLabel,
        }
      );
      if (!res?.printed) {
        setToast({ type: 'error', text: res?.error || 'Could Not Print Staff QR Badge' });
      } else {
        setToast({
          type: 'success',
          text: res.method === 'direct'
            ? `Staff QR Badge Auto-Printed On ${res.printer?.name || 'Thermal Printer'}`
            : 'Staff QR Badge Sent To Sticker Printer',
        });
      }
    } catch {
      setToast({ type: 'error', text: 'Could Not Prepare Staff QR Badge For Printing' });
    }
  }

  async function handleAddStaff(staffData) {
    setError('');
    try {
      const res = await commanderFetch('/api/commander/staff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...staffData, venue_id: venueId }),
      });
      const data = await readJson(res);
      if (res.ok && data?.success) {
        fetchStaff();
        broadcastChange('staff');
        busEmit.celebration('confetti');
        setShowAddModal(false);
        setToast({ type: 'success', text: 'Staff Member Added' });
        const createdStaff = apiData(data).staff;
        if (createdStaff?.qr_code) {
          printQRBadge(createdStaff);
        }
        return { success: true };
      }
      const msg = extractApiError(data, `Failed To Add Staff (${res.status})`);
      return { success: false, error: msg };
    } catch (err) {
      console.warn('Failed to add staff:', err);
      return { success: false, error: 'Network Error. Please Try Again.' };
    }
  }

  async function handleUpdateStaff(staffId, staffData) {
    setError('');
    try {
      const res = await commanderFetch(`/api/commander/staff/${staffId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(staffData),
      });
      const data = await readJson(res);
      if (res.ok && data?.success) {
        fetchStaff();
        broadcastChange('staff');
        setEditingStaff(null);
        setToast({ type: 'success', text: 'Staff Member Updated' });
        return { success: true };
      }
      const msg = extractApiError(data, `Failed To Update Staff (${res.status})`);
      return { success: false, error: msg };
    } catch (err) {
      console.warn('Failed to update staff:', err);
      return { success: false, error: 'Network Error. Please Try Again.' };
    }
  }

  async function handleResetPin(staffId, newPin) {
    setError('');
    try {
      const res = await commanderFetch(`/api/commander/staff/${staffId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin_code: newPin }),
      });
      const data = await readJson(res);
      if (res.ok && data?.success) {
        fetchStaff();
        broadcastChange('staff');
        setResetPinStaff(null);
        setToast({ type: 'success', text: 'Staff PIN Updated' });
        return { success: true };
      }
      return { success: false, error: extractApiError(data, `Failed To Reset PIN (${res.status})`) };
    } catch (err) {
      console.warn('Failed to reset PIN:', err);
      return { success: false, error: 'Network Error. Please Try Again.' };
    }
  }

  async function handleRotateBadgeQr(staffId) {
    setError('');
    try {
      const res = await commanderFetch(`/api/commander/staff/${staffId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rotate_badge_qr' }),
      });
      const data = await readJson(res);
      if (res.ok && data?.success) {
        const payload = apiData(data);
        const updated = payload.staff || null;
        const nextQr = payload.qr_code || updated?.qr_code || '';
        setStaffList((prev) => prev.map((row) => (
          String(row.id) === String(staffId)
            ? { ...row, ...(updated || {}), ...(nextQr ? { qr_code: nextQr } : {}) }
            : row
        )));
        setEditingStaff((prev) => (
          prev && String(prev.id) === String(staffId)
            ? { ...prev, ...(updated || {}), ...(nextQr ? { qr_code: nextQr } : {}) }
            : prev
        ));
        fetchStaff();
        broadcastChange('staff');
        setRotateQrStaff(null);
        setToast({ type: 'success', text: 'Staff Badge QR Rotated' });
        return { success: true, qr_code: nextQr };
      }
      return { success: false, error: extractApiError(data, `Failed To Rotate Badge QR (${res.status})`) };
    } catch (err) {
      console.warn('Failed to rotate badge QR:', err);
      return { success: false, error: 'Network Error. Please Try Again.' };
    }
  }

  async function handleChangeOwnPin(currentPin, newPin) {
    setError('');
    try {
      const res = await commanderFetch('/api/commander/staff/change-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_pin: currentPin, new_pin: newPin }),
      });
      const data = await readJson(res);
      if (res.ok && data?.success) {
        const payload = apiData(data);
        const freshStaff = payload.staff;
        if (freshStaff && typeof freshStaff === 'object' && freshStaff.sig) {
          try {
            const activeOverride = readStaffOverride();
            if (activeOverride || freshStaff.override === true) {
              saveStaffOverride(freshStaff, '/commander/staff');
            } else {
              window.localStorage.setItem('commander_staff', JSON.stringify(freshStaff));
            }
          } catch { /* storage unavailable */ }
          setCurrentStaff(freshStaff);
        }
        setShowChangeOwnPinModal(false);
        broadcastChange('staff');
        setToast({ type: 'success', text: 'Your PIN Has Been Updated' });
        return { success: true };
      }
      return { success: false, error: extractApiError(data, `Failed To Change PIN (${res.status})`) };
    } catch (err) {
      console.warn('Failed to change own PIN:', err);
      return { success: false, error: 'Network Error. Please Try Again.' };
    }
  }

  async function handleReactivateStaff(staffMember) {
    setError('');
    try {
      const res = await commanderFetch(`/api/commander/staff/${staffMember.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: true }),
      });
      const data = await readJson(res);
      if (res.ok && data?.success) {
        fetchStaff();
        broadcastChange('staff');
        setToast({ type: 'success', text: 'Staff Member Reactivated' });
      } else {
        const msg = extractApiError(data, 'Failed To Reactivate Staff Member');
        setError(msg);
        setToast({ type: 'error', text: msg });
      }
    } catch (err) {
      console.warn('Failed to reactivate staff:', err);
      setError('Network Error. Please Try Again.');
      setToast({ type: 'error', text: 'Network Error. Please Try Again.' });
    }
  }

  async function handleGenerateLinkCode(staffId) {
    setLinkCodeLoading(staffId);
    try {
      const res = await commanderFetch('/api/commander/staff/generate-claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, staff_id: staffId }),
      });
      const data = await readJson(res);
      if (res.ok && data?.success) {
        const payload = apiData(data);
        setLinkCodeData({ staffId, token: payload.token, url: payload.claim_url });
        setToast({ type: 'success', text: 'Claim Code Generated' });
      } else {
        const msg = extractApiError(data, 'Failed To Generate Claim Code');
        setToast({ type: 'error', text: msg });
      }
    } catch {
      const msg = 'Network Error. Please Try Again.';
      setToast({ type: 'error', text: msg });
    } finally {
      setLinkCodeLoading(null);
    }
  }

  async function handleCopyClaimUrl(url) {
    const ok = await copyText(url);
    setToast(ok
      ? { type: 'success', text: 'Claim Link Copied' }
      : { type: 'error', text: 'Could Not Copy Claim Link' });
  }

  const activeCount = useMemo(() => staffList.filter((s) => s.is_active !== false).length, [staffList]);
  const inactiveCount = useMemo(() => staffList.filter((s) => s.is_active === false).length, [staffList]);
  const onShiftCount = useMemo(
    () => staffList.filter((s) => s.is_active !== false && onShiftIds.has(String(s.id))).length,
    [staffList, onShiftIds]
  );

  const statusFiltered = useMemo(() => {
    if (statusTab === 'active') return staffList.filter((s) => s.is_active !== false);
    if (statusTab === 'inactive') return staffList.filter((s) => s.is_active === false);
    return staffList;
  }, [staffList, statusTab]);

  const filteredStaff = useMemo(() => {
    return statusFiltered.filter((s) => {
      if (roleFilter !== 'all' && s.role !== roleFilter) return false;
      if (!debouncedSearchQuery) return true;
      const q = debouncedSearchQuery.toLowerCase();
      const name = (s.display_name || s.profiles?.display_name || 'Staff Member').toLowerCase();
      const roleMatch = (ROLES.find((r) => r.value === s.role)?.label || '').toLowerCase().includes(q);
      const emailMatch = (s.email || '').toLowerCase().includes(q);
      return name.includes(q) || roleMatch || emailMatch;
    });
  }, [statusFiltered, roleFilter, debouncedSearchQuery]);

  const totalPages = Math.ceil(filteredStaff.length / ITEMS_PER_PAGE);
  const paginatedStaff = filteredStaff.slice((page - 1) * ITEMS_PER_PAGE, page * ITEMS_PER_PAGE);

  useEffect(() => {
    if (page > totalPages && totalPages > 0) setPage(totalPages);
  }, [totalPages, page]);

  if (!currentStaff || loading) {
    return (
      <CommanderLayout title="Staff Management" backHref="/commander/dashboard?card=staff">
      <CobaltWorkspace section="staff">
        <div className="cmd-page flex items-center justify-center min-h-[60vh]">
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
        </div>

      </CobaltWorkspace>
    </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Staff Management" backHref="/commander/dashboard?card=staff">
      <CobaltWorkspace section="staff">
      <SEOHead
        title="Commander - Staff Management"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <div className="cmd-page">
        <PageBar
          title="Staff Management"
          summary="Everyone Who Works At Your Venue. Add Staff To Hire Someone, Edit To Change A Person (Role, PIN, Badge, Active Status, And More Details For Contact, ID, Account Link And Permissions), And Settings For Everything Else: Your Own PIN, Inactive Staff, Role Filters, Dealer Roster Sync, Badge Tests And Guest Dealer Passes."
          status={venue?.name}
          className="max-w-7xl mx-auto px-4 py-1.5"
        >
          <div className="flex items-center gap-2 ml-auto min-w-0">
            <SatinButton
              variant="secondary"
              size="sm"
              data-testid="staff-settings-btn"
              onClick={() => setShowSettings(true)}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold"
            >
              <Settings className="w-3.5 h-3.5" aria-hidden="true" />
              Settings
            </SatinButton>
            {canManageStaff && (
              <button
                type="button"
                onClick={() => setShowAddModal(true)}
                className="flex items-center gap-2 px-4 py-2 cmd-btn cmd-btn-primary"
              >
                <Plus className="w-4 h-4" />
                Add Staff
              </button>
            )}
          </div>
        </PageBar>

        <main className="max-w-7xl mx-auto px-4 py-4 space-y-4">
          {!canManageStaff && (
            <div className="p-4 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl">
              <p className="text-sm text-[#F2F7FF]">
                You Do Not Have Permission To Manage Staff.
              </p>
            </div>
          )}

          <PinLockoutBanner
            staffSession={currentStaff}
            onCleared={(msg) => setToast({ type: 'success', text: msg })}
          />

          {venueId && (
            <StaffPasskeyManagerPanel
              venueId={venueId}
              currentStaff={currentStaff}
              onNotify={setToast}
            />
          )}

          {venueId && (
            <StaffFlightSimulatorPanel
              venueId={venueId}
              currentStaff={currentStaff}
              staffList={staffList}
              canManageStaff={canManageStaff}
              onStaffUpdated={() => {
                fetchStaff();
                broadcastChange('staff');
              }}
              onNotify={setToast}
            />
          )}

          {/* Visible Error Banner */}
          {error && (
            <div
              role="alert"
              className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl flex items-center gap-2 text-sm text-[#FCA5A5]"
            >
              <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0" />
              <span className="flex-1">{error}</span>
              <button
                type="button"
                onClick={() => setError('')}
                className="p-1 text-[#FCA5A5] hover:text-white"
                aria-label="Dismiss Error"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {loadError ? (
            <LoadError message={loadError} onRetry={() => fetchStaff()} />
          ) : staffList.length === 0 ? (
            <div className="cmd-panel p-8 text-center">
              <User className="w-12 h-12 text-[#7F97B0] mx-auto mb-4" />
              <h2 className="text-lg font-semibold text-white mb-2">No Staff Yet</h2>
              <p className="text-sm text-[#BDD0E2] mb-4">Add Staff Members To Manage Your Venue</p>
              {canManageStaff && (
                <button
                  type="button"
                  onClick={() => setShowAddModal(true)}
                  className="px-4 py-2 cmd-btn cmd-btn-primary"
                >
                  Add First Staff Member
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Shown only while a Settings filter is narrowing the directory */}
              {(statusTab !== 'active' || roleFilter !== 'all') && (
                <div
                  data-testid="staff-filter-note"
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#1054AE]/10 border border-[#1054AE]/30 text-xs font-semibold text-[#F2F7FF]"
                >
                  <span>
                    Showing {statusTab === 'inactive' ? 'Inactive Staff' : statusTab === 'all' ? 'All Staff' : 'Active Staff'}
                    {roleFilter !== 'all' ? <span> · {ROLES.find((r) => r.value === roleFilter)?.label || 'Role'}</span> : null}
                  </span>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => { setStatusTab('active'); setRoleFilter('all'); }}
                    className="px-3 py-1.5 text-xs font-semibold"
                  >
                    Show Active Staff
                  </SatinButton>
                </div>
              )}
              {/* Search Bar */}
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#BDD0E2]" />
                <input
                  type="text"
                  placeholder="Search Staff By Name, Role Or Email..."
                  aria-label="Search Staff"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="cmd-input w-full h-11 text-sm"
                  style={{ paddingLeft: '40px' }}
                />
              </div>

              {/* Staff List */}
              <CobaltSection
                title="Staff Directory"
                icon={User}
                data-cobalt-staff-directory=""
                actions={(
                  <span className="text-xs font-semibold text-[#BDD0E2]" data-testid="staff-directory-counts">
                    {activeCount} Active · {onShiftCount} On Shift
                  </span>
                )}
              >
                {paginatedStaff.length === 0 ? (
                  <div className="p-8 text-center text-sm text-[#BDD0E2]">
                    {statusTab === 'inactive' ? 'No Inactive Staff Members' : 'No Staff Matched Your Filters'}
                  </div>
                ) : (
                  paginatedStaff.map((staff) => {
                    const role = ROLES.find((r) => r.value === staff.role)
                      || { label: staff.role || 'Staff', color: 'bg-[#22558D] text-white' };
                    const isSelf = String(staff.id) === String(currentStaff.id);
                    const isOnShift = staff.is_active !== false && onShiftIds.has(String(staff.id));
                    const isInactive = staff.is_active === false;

                    return (
                      <div
                        key={staff.id}
                        className={`p-4 flex items-center justify-between gap-3 ${
                          isInactive ? 'opacity-75' : ''
                        }`}
                      >
                        <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                          <div className="w-12 h-12 bg-[#132A42] rounded-full flex items-center justify-center flex-shrink-0 border border-[#445E77]">
                            <User className="w-6 h-6 text-[#BDD0E2]" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="font-semibold text-white text-sm sm:text-base break-words min-w-0">
                                {staff.display_name || staff.profiles?.display_name || 'Staff Member'}
                              </h3>
                              {isSelf && (
                                <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-[#0C55C0]/25 text-[#F2F7FF] border border-[#1054AE]/30">
                                  You
                                </span>
                              )}
                              {isOnShift && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold rounded-full bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40">
                                  <Clock className="w-3 h-3" /> On Shift
                                </span>
                              )}
                              {isInactive && (
                                <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-[#EF4444]/15 text-[#FCA5A5] border border-[#EF4444]/40">
                                  Inactive
                                </span>
                              )}
                              {!isInactive && staff.training_only === true && (
                                <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-[#EF4444]/15 text-[#FCA5A5] border border-[#EF4444]/40">
                                  Training-Only Lock
                                </span>
                              )}
                              {!isInactive && !staff.training_only && staff.training_certified_at && (
                                <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/40">
                                  Flight-Sim Certified
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2 mt-1.5">
                              <span className={`px-2 py-0.5 text-xs font-medium rounded-full ${role.color}`}>
                                {role.label}
                              </span>
                            </div>
                          </div>
                        </div>

                        {canManageStaff && (
                          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 justify-end flex-shrink-0">
                            {/* The one thing that stops a sign-in: no PIN yet */}
                            {!isInactive && !staff.has_pin && (
                              <SatinButton
                                variant="secondary"
                                size="sm"
                                onClick={() => setResetPinStaff(staff)}
                                className="px-3 py-2 text-xs font-semibold text-[#F2F7FF] inline-flex items-center gap-1.5"
                              >
                                <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                                Set PIN
                              </SatinButton>
                            )}
                            {isInactive && (
                              <SatinButton
                                variant="secondary"
                                size="sm"
                                onClick={() => handleReactivateStaff(staff)}
                                className="px-3 py-2 text-xs font-semibold text-[#F2F7FF] inline-flex items-center gap-1.5"
                                title="Reactivate Staff Member"
                              >
                                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                                Reactivate
                              </SatinButton>
                            )}
                            {/* Everything else about this person is inside Edit */}
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              onClick={() => setEditingStaff(staff)}
                              aria-label={`Edit ${staff.display_name || staff.profiles?.display_name || 'Staff Member'}`}
                              className="px-3 py-2 text-xs font-semibold text-[#F2F7FF] inline-flex items-center gap-1.5"
                            >
                              <Edit2 className="w-3.5 h-3.5" aria-hidden="true" />
                              Edit
                            </SatinButton>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </CobaltSection>

              <Pagination
                className="mt-6"
                currentPage={page}
                totalPages={totalPages}
                onPageChange={setPage}
              />
            </>
          )}
        </main>
      </div>

      {/* Staff Page Settings: every advanced tool lives here, off the main page */}
      {showSettings && (
        <SatinDialog
          id="staff-page-settings"
          open
          onDismiss={() => setShowSettings(false)}
          labelledBy="staff-settings-title"
          sheetClassName="cmd-corner-lights w-full max-w-2xl max-h-[90vh] overflow-y-auto p-0"
        >
          <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
            <h2 id="staff-settings-title" className="text-lg font-semibold text-white flex items-center gap-2">
              <Settings className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
              Staff Settings
            </h2>
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => setShowSettings(false)}
              aria-label="Close Staff Settings"
              className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-2"
            >
              <X className="w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
            </SatinButton>
          </div>

          <div className="p-4 space-y-4" data-testid="staff-settings-body">
            <section className="border border-[#445E77] rounded-lg p-3 space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-white">My PIN</h3>
                <p className="text-xs text-[#9FB3C8] mt-0.5">Change The PIN You Use To Sign In And Approve Transactions.</p>
              </div>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => { setShowSettings(false); setShowChangeOwnPinModal(true); }}
                className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold"
              >
                <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                Change My PIN
              </SatinButton>
            </section>
            <section className="border border-[#445E77] rounded-lg p-3 space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-white">Who Is Shown</h3>
                <p className="text-xs text-[#9FB3C8] mt-0.5">Choose Which Staff Appear In The Directory.</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <div className="inline-flex rounded-xl bg-[#0A1829] border border-[#445E77] p-1 gap-1" role="tablist" aria-label="Staff Status Filter">
                  {[
                    { id: 'active', label: `Active (${activeCount})` },
                    { id: 'inactive', label: `Inactive (${inactiveCount})` },
                    { id: 'all', label: `All (${staffList.length})` },
                  ].map((tab) => (
                    <SatinButton
                      key={tab.id}
                      variant={statusTab === tab.id ? 'primary' : 'ghost'}
                      size="sm"
                      role="tab"
                      aria-selected={statusTab === tab.id}
                      onClick={() => setStatusTab(tab.id)}
                      className="px-3 py-1.5 text-xs font-semibold"
                    >
                      {tab.label}
                    </SatinButton>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <SatinChip
                  selected={roleFilter === 'all'}
                  onClick={() => setRoleFilter('all')}
                  className="px-3 py-1.5 text-xs font-semibold"
                >
                  All Roles ({statusFiltered.length})
                </SatinChip>
                {ROLES.map((r) => {
                  const count = statusFiltered.filter((s) => s.role === r.value).length;
                  if (count === 0) return null;
                  return (
                    <SatinChip
                      key={r.value}
                      selected={roleFilter === r.value}
                      onClick={() => setRoleFilter(r.value)}
                      className="px-3 py-1.5 text-xs font-semibold"
                    >
                      {r.label} ({count})
                    </SatinChip>
                  );
                })}
              </div>
            </section>
            {canManageStaff && (
              <section className="border border-[#445E77] rounded-lg p-3 space-y-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">Dealer Roster</h3>
                  <p className="text-xs text-[#9FB3C8] mt-0.5">Copy Every Dealer On Staff Into The Dealer Roster Used By Dealer Rotation.</p>
                </div>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={syncingDealers}
                  data-testid="staff-sync-dealers-btn"
                  onClick={async () => {
                    if (syncingDealers) return;
                    setSyncingDealers(true);
                    try {
                      const res = await commanderFetch('/api/commander/dealers/sync-from-staff', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({}),
                      });
                      const json = await res.json().catch(() => null);
                      if (res.ok && json?.success) {
                        setToast(dealerSyncMessage(json.data));
                        broadcastChange('dealers');
                      } else {
                        setToast({ type: 'error', text: extractApiError(json, 'Could Not Sync Dealer Roster') });
                      }
                    } catch {
                      setToast({ type: 'error', text: 'Network Error Syncing Dealer Roster' });
                    } finally {
                      setSyncingDealers(false);
                    }
                  }}
                  className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold"
                >
                  <RefreshCw className={`w-3.5 h-3.5${syncingDealers ? ' animate-spin' : ''}`} aria-hidden="true" />
                  {syncingDealers ? 'Syncing...' : 'Sync To Dealer Roster'}
                </SatinButton>
              </section>
            )}
            {canManageStaff && venueId && (
              <section className="border border-[#445E77] rounded-lg p-3 space-y-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">Badges, Cards And Dealer Passes</h3>
                  <p className="text-xs text-[#9FB3C8] mt-0.5">Test A Badge Or Player Card, Check Every Badge At Once, Or Issue A Timed Pass For A Guest Dealer.</p>
                </div>
                <div
                  data-testid="staff-desk-badge-verifier"
                  className="p-3 bg-[#0A1829] border border-[#2A4560] rounded-xl space-y-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold text-[#F2F7FF]">Test Any Badge Or Player Card:</span>
                    <input
                      type="text"
                      value={testQrInput}
                      onChange={(e) => setTestQrInput(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter' && !testQrBusy) testBadge(testQrInput); }}
                      placeholder="Scan Or Paste STAFF- / CMD- / Club Number..."
                      aria-label="Test Any Badge Or Player Card"
                      data-testid="staff-desk-badge-input"
                      className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#F2F7FF]"
                    />
                    <SatinButton className="text-xs"
                      variant="secondary"
                      size="sm"
                      disabled={testQrBusy || !testQrInput.trim()}
                      data-testid="staff-desk-badge-test-btn"
                      onClick={() => testBadge(testQrInput)}
                    >
                      {testQrBusy ? 'Checking...' : 'Test Card'}
                    </SatinButton>
                  </div>
                  {testQrResult && (
                    <div
                      role="status"
                      data-testid="staff-desk-badge-result"
                      className={`px-3 py-2 rounded-lg text-xs font-semibold ${
                        testQrResult.valid
                          ? 'bg-[#1054AE]/20 border border-[#1054AE]/60 text-[#F2F7FF]'
                          : 'bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#FCA5A5]'
                      }`}
                    >
                      {testQrResult.valid
                        ? `Recognized As ${testQrResult.staff?.display_name || 'Staff'} (${testQrResult.staff?.role || 'staff'})${testQrResult.linked_member_number ? ` · Card: ${testQrResult.linked_member_number}` : ''} · Ready For Table Tablets`
                        : (testQrResult.error || 'Card Not Recognized As Active Staff')}
                    </div>
                  )}

                  <BadgeCheckPanel venueId={venueId} />

                  {/* Time-Boxed Guest / Tournament Series Dealer Pass Issuer */}
                  <div
                    data-testid="guest-series-dealer-pass-panel"
                    className="pt-2 border-t border-[#2A4560] flex flex-wrap items-center gap-2"
                  >
                    <span className="text-xs font-bold text-[#F2F7FF]">Issue Series Dealer Pass:</span>
                    <input
                      type="text"
                      value={guestDealerName}
                      onChange={(e) => setGuestDealerName(e.target.value)}
                      placeholder="Guest Dealer Name"
                      aria-label="Guest Dealer Name"
                      data-testid="guest-dealer-name-input"
                      className="min-w-[150px] px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#F2F7FF]"
                    />
                    <input
                      type="text"
                      value={guestSeriesName}
                      onChange={(e) => setGuestSeriesName(e.target.value)}
                      placeholder="Series Name"
                      aria-label="Series Name"
                      className="min-w-[150px] px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#F2F7FF]"
                    />
                    <select
                      value={guestPassHours}
                      onChange={(e) => setGuestPassHours(Number(e.target.value) || 72)}
                      aria-label="Pass Duration"
                      className="px-2.5 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#F2F7FF]"
                    >
                      <option value={24}>24 Hours</option>
                      <option value={72}>3 Days</option>
                      <option value={168}>7 Days</option>
                      <option value={336}>14 Days</option>
                    </select>
                    <SatinButton className="text-xs"
                      variant="primary"
                      size="sm"
                      disabled={guestPassBusy || !guestDealerName.trim()}
                      data-testid="issue-guest-dealer-pass-btn"
                      onClick={async () => {
                        if (!guestDealerName.trim() || guestPassBusy) return;
                        setGuestPassBusy(true);
                        setGuestPassResult(null);
                        try {
                          const res = await commanderFetch('/api/commander/staff', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              action: 'issue_guest_dealer_pass',
                              venue_id: venueId,
                              dealer_name: guestDealerName.trim(),
                              series_name: guestSeriesName.trim() || 'Tournament Series',
                              duration_hours: guestPassHours,
                            }),
                          });
                          const json = await res.json().catch(() => null);
                          if (res.ok && json?.success && json?.data?.token) {
                            setGuestPassResult(json.data);
                          } else {
                            setToast({ type: 'error', text: extractApiError(json, 'Could Not Issue Series Dealer Pass') });
                          }
                        } catch {
                          setToast({ type: 'error', text: 'Network Error Issuing Series Dealer Pass' });
                        } finally {
                          setGuestPassBusy(false);
                        }
                      }}
                    >
                      {guestPassBusy ? 'Issuing...' : 'Issue Pass'}
                    </SatinButton>
                  </div>
                  {guestPassResult?.token && (() => {
                    let passQr = null;
                    try { passQr = qrSymbol(guestPassResult.token); } catch { passQr = null; }
                    return (
                      <div
                        data-testid="guest-series-dealer-pass-result"
                        className="px-3 py-3 rounded-lg bg-[#1054AE]/20 border border-[#1054AE]/60 text-xs text-[#F2F7FF] flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 flex-1 min-w-[220px]">
                          {passQr && (
                            <svg
                              data-testid="guest-dealer-pass-qr-svg"
                              aria-label="Guest Series Dealer Pass QR Code"
                              width={96}
                              height={96}
                              viewBox={`-4 -4 ${passQr.width} ${passQr.width}`}
                              shapeRendering="crispEdges"
                              className="rounded-lg shrink-0"
                            >
                              <rect x="-4" y="-4" width={passQr.width} height={passQr.width} fill="#FFFFFF" />
                              <path d={passQr.path} fill="#040D18" />
                            </svg>
                          )}
                          <span className="font-mono break-all">
                            {guestPassResult.dealer_name} ({guestPassResult.series_name}) · {guestPassResult.token}
                          </span>
                        </div>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={async () => {
                            const ok = await copyText(guestPassResult.token);
                            setToast(ok
                              ? { type: 'success', text: 'Guest Dealer Pass Token Copied' }
                              : { type: 'error', text: 'Could Not Copy Guest Dealer Pass Token' });
                          }}
                        >
                          Copy Token
                        </SatinButton>
                      </div>
                    );
                  })()}
                </div>
              </section>
            )}
          </div>
        </SatinDialog>
      )}

      {/* Add / Edit Staff Modal */}
      {(showAddModal || editingStaff) && (
        <StaffModal
          // One form per person: its fields load once, when it mounts.
          key={editingStaff ? String(editingStaff.id) : 'new'}
          viewerRole={currentStaff?.role || null}
          isSelf={Boolean(editingStaff) && String(editingStaff.id) === String(currentStaff?.id)}
          staff={editingStaff}
          onClose={() => {
            setShowAddModal(false);
            setEditingStaff(null);
          }}
          onPrintQR={printQRBadge}
          onRotateQR={(member) => setRotateQrStaff(member)}
          linkCode={editingStaff && linkCodeData?.staffId === editingStaff.id ? linkCodeData : null}
          linkCodeBusy={Boolean(editingStaff) && linkCodeLoading === editingStaff.id}
          onGenerateLinkCode={() => editingStaff && handleGenerateLinkCode(editingStaff.id)}
          onCopyClaimUrl={handleCopyClaimUrl}
          onSubmit={async (data) => {
            if (editingStaff) {
              return handleUpdateStaff(editingStaff.id, data);
            }
            return handleAddStaff(data);
          }}
        />
      )}

      {/* Dedicated Reset PIN Modal */}
      {resetPinStaff && (
        <ResetPinModal
          staff={resetPinStaff}
          onClose={() => setResetPinStaff(null)}
          onSubmit={(newPin) => handleResetPin(resetPinStaff.id, newPin)}
        />
      )}

      {/* Rotate Badge QR Confirmation Modal */}
      {rotateQrStaff && (
        <RotateBadgeQrModal
          staff={rotateQrStaff}
          onClose={() => setRotateQrStaff(null)}
          onConfirm={() => handleRotateBadgeQr(rotateQrStaff.id)}
        />
      )}

      {/* Self-Service Change My PIN Modal */}
      {showChangeOwnPinModal && (
        <ChangeOwnPinModal
          onClose={() => setShowChangeOwnPinModal(false)}
          onSubmit={(currentPin, newPin) => handleChangeOwnPin(currentPin, newPin)}
        />
      )}

      {/* TOAST */}
      {toast && (
        <div
          role="status"
          style={{
            position: 'fixed', bottom: 24, right: 24,
            // Above .cmd-satin-scrim (99999): Settings and Edit report here too.
            zIndex: 100001,
            padding: '12px 20px', borderRadius: 12,
            background: toast.type === 'success' ? '#1054AE' : '#DC2626',
            color: '#fff', fontSize: 13, fontWeight: 600,
            boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
            display: 'flex', alignItems: 'center', gap: 8,
            maxWidth: 360,
          }}
        >
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            style={{
              background: 'none', border: 'none', color: '#fff',
              cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
            }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      </CobaltWorkspace>
    </CommanderLayout>
  );
}

function ResetPinModal({ staff, onClose, onSubmit }) {
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    if (submitting) return;
    setError('');
    const pinCheck = validateNewStaffPin(newPin);
    if (!pinCheck.ok) {
      setError(pinCheck.error);
      return;
    }
    if (newPin !== confirmPin) {
      setError('PINs Do Not Match');
      return;
    }
    setSubmitting(true);
    try {
      const result = await onSubmit(newPin);
      if (result && !result.success) {
        setError(result.error || 'Failed To Reset PIN');
      }
    } finally {
      setSubmitting(false);
    }
  }

  const staffName = staff.display_name || staff.profiles?.display_name || 'Staff Member';

  return (
    <SatinDialog
      id="staff-reset-pin"
      open
      onDismiss={() => { if (!submitting) onClose(); }}
      disableEscape={submitting}
      labelledBy="reset-pin-title"
      sheetClassName="cmd-corner-lights w-full max-w-sm p-0"
    >
      <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
        <h2 id="reset-pin-title" className="text-lg font-semibold text-white flex items-center gap-2">
          <KeyRound className="w-5 h-5 text-[#F2F7FF]" />
          Reset Staff PIN
        </h2>
        <SatinButton
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={onClose}
          aria-label="Close Reset PIN Dialog"
          className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-2"
        >
          <X className="w-5 h-5 text-[#BDD0E2]" />
        </SatinButton>
      </div>

      <form onSubmit={handleSubmit} className="p-4 space-y-4">
        <p className="text-sm text-[#BDD0E2]">
          Set A New 4-Digit PIN For <strong className="text-white">{staffName}</strong>. Existing PINs Are Encrypted And Cannot Be Viewed.
        </p>

        {error && (
          <div role="alert" className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg text-sm text-[#FCA5A5]">
            {error}
          </div>
        )}

        <div>
          <label htmlFor="staff-reset-new-pin" className="block text-sm font-medium text-white mb-1">New 4-Digit PIN</label>
          <input
            id="staff-reset-new-pin"
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            value={newPin}
            onChange={(e) => { setNewPin(e.target.value.replace(/\D/g, '').slice(0, 4)); setError(''); }}
            placeholder="Enter 4-Digit PIN"
            maxLength={STAFF_PIN_ENTRY_MAX}
            autoFocus
            required
            className="w-full h-12 px-3 cmd-input text-center text-2xl tracking-[0.5em] font-mono placeholder:text-base placeholder:tracking-normal"
          />
          <p className="text-xs text-[#9FB3C8] mt-1">
            4 Digits Only. Avoid Repeated Or Sequential Digits Like 0000 Or 1234.
          </p>
        </div>

        <div>
          <label htmlFor="staff-reset-confirm-pin" className="block text-sm font-medium text-white mb-1">Confirm New PIN</label>
          <input
            id="staff-reset-confirm-pin"
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            value={confirmPin}
            onChange={(e) => { setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 4)); setError(''); }}
            placeholder="Re-Enter 4-Digit PIN"
            maxLength={4}
            required
            className="w-full h-12 px-3 cmd-input text-center text-2xl tracking-[0.5em] font-mono placeholder:text-base placeholder:tracking-normal"
          />
        </div>

        <div className="flex gap-3 pt-2">
          <SatinButton variant="secondary" disabled={submitting} onClick={onClose} className="flex-1 h-12">
            Cancel
          </SatinButton>
          <SatinButton type="submit" variant="primary" disabled={submitting} className="flex-1 h-12">
            {submitting ? 'Updating...' : 'Save New PIN'}
          </SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}

function StaffModal({
  staff, onClose, onPrintQR, onRotateQR, onSubmit, viewerRole = null, isSelf = false,
  linkCode = null, linkCodeBusy = false, onGenerateLinkCode, onCopyClaimUrl,
}) {
  // Only an owner may create or promote an owner (the server refuses it too);
  // a manager no longer sees the Owner choice (D-14). An existing owner being
  // viewed keeps the choice so the current role still shows.
  const roleChoices = ROLES.filter((r) => r.value !== 'owner' || viewerRole === 'owner' || staff?.role === 'owner');
  const isEditing = !!staff;
  const initialRole = staff?.role || 'floor';

  const [displayName, setDisplayName] = useState(staff?.display_name || staff?.profiles?.display_name || '');
  const [email, setEmail] = useState(staff?.email || '');
  const [phone, setPhone] = useState(staff?.phone || '');
  const [role, setRole] = useState(initialRole);
  const [pinCode, setPinCode] = useState('');
  const [showPinReset, setShowPinReset] = useState(!isEditing);
  const [isActive, setIsActive] = useState(staff?.is_active !== false);
  const [idType, setIdType] = useState(staff?.id_type || 'drivers_license');
  const [idNumber, setIdNumber] = useState(staff?.id_number || '');
  const [idState, setIdState] = useState(staff?.id_state || '');
  const [idExpiry, setIdExpiry] = useState(staff?.id_expiry || '');
  const [dateOfBirth, setDateOfBirth] = useState(staff?.date_of_birth || '');
  const [permissions, setPermissions] = useState(() => ({
    ...(DEFAULT_PERMISSIONS[initialRole] || {}),
    ...(staff?.permissions || {}),
  }));
  const [showPermissions, setShowPermissions] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  // The form as it opened, so Save sends only what was changed.
  const [loadedForm] = useState(() => ({
    displayName, email, phone, role, isActive, idType, idNumber, idState, idExpiry, dateOfBirth, permissions, pinCode: '',
  }));

  const handleRoleSelect = (newRole) => {
    setRole(newRole);
    // Back to the role they already have: keep what was saved for them.
    setPermissions({
      ...(DEFAULT_PERMISSIONS[newRole] || {}),
      ...(isEditing && newRole === initialRole ? staff?.permissions || {} : {}),
    });
  };

  const togglePermission = (key) => {
    setPermissions((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const resetPermissionsToDefault = () => {
    setPermissions({ ...(DEFAULT_PERMISSIONS[role] || {}) });
  };

  const customOverrideCount = PERMISSION_ITEMS.filter(
    (item) => Boolean(permissions[item.key]) !== Boolean(DEFAULT_PERMISSIONS[role]?.[item.key])
  ).length;

  async function handleSubmit(e) {
    e.preventDefault();
    if (submitting) return;
    setError('');
    if (!displayName.trim()) {
      setError('Employee Name Is Required');
      return;
    }

    // Add requires strong 4-digit PIN; Edit only validates PIN if manager opted to enter a new PIN
    if (!isEditing) {
      const pinCheck = validateNewStaffPin(pinCode);
      if (!pinCheck.ok) {
        setError(pinCheck.code === 'INVALID_FORMAT' ? 'A 4-Digit PIN Is Required For New Employees' : pinCheck.error);
        return;
      }
    } else if (showPinReset && pinCode.length > 0) {
      const pinCheck = validateNewStaffPin(pinCode);
      if (!pinCheck.ok) {
        setError(pinCheck.code === 'INVALID_FORMAT' ? 'New PIN Must Be Exactly 4 Digits' : pinCheck.error);
        return;
      }
    }

    setSubmitting(true);
    try {
      const form = {
        displayName, email, phone, role, isActive, idType, idNumber, idState, idExpiry, dateOfBirth, permissions,
        pinCode: showPinReset ? pinCode : '',
      };
      let payload = buildStaffPatchPayload(form);
      if (isEditing) {
        payload = changedStaffFields(buildStaffPatchPayload(loadedForm), payload);
        if (Object.keys(payload).length === 0) {
          onClose();
          return;
        }
      }
      const result = await onSubmit(payload);
      if (result && !result.success) {
        setError(result.error || 'Failed To Save Staff Member');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <SatinDialog
      id="staff-edit-member"
      open
      onDismiss={() => { if (!submitting) onClose(); }}
      disableEscape={submitting}
      labelledBy="staff-modal-title"
      sheetClassName="cmd-corner-lights w-full max-w-md max-h-[90vh] overflow-y-auto p-0"
    >
      <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
        <h2 id="staff-modal-title" className="text-lg font-semibold text-white">
          {isEditing ? 'Edit Staff' : 'Add Employee'}
        </h2>
        <SatinButton
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={onClose}
          aria-label="Close Dialog"
          className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-2"
        >
          <X className="w-5 h-5 text-[#BDD0E2]" />
        </SatinButton>
      </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-4">
          {error && (
            <div role="alert" className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg text-sm text-[#FCA5A5]">
              {error}
            </div>
          )}

          {/* Employee Name */}
          <div>
            <label className="block text-sm font-medium text-white mb-1">
              Employee Name *
            </label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g., John Smith"
              className="w-full h-12 px-3 cmd-input text-sm"
              required
              autoFocus={!isEditing}
            />
          </div>

          {/* Role */}
          <div>
            <label className="block text-sm font-medium text-white mb-2">Role</label>
            <div className="grid grid-cols-2 gap-2">
              {roleChoices.map((r) => (
                <SatinButton
                  key={r.value}
                  variant="secondary"
                  pressed={role === r.value}
                  onClick={() => handleRoleSelect(r.value)}
                  className="p-3 text-sm font-medium justify-center"
                >
                  {r.label}
                </SatinButton>
              ))}
            </div>
          </div>

          {/* 4-Digit PIN (Required on Add, Optional Reset on Edit) */}
          <div className="border border-[#445E77] rounded-lg p-3 space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium text-white flex items-center gap-1.5">
                <KeyRound className="w-4 h-4 text-[#F2F7FF]" />
                {isEditing ? 'Staff PIN' : (
                  <>4-Digit PIN <span className="text-[#EF4444]">*</span></>
                )}
              </label>
              {isEditing && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setShowPinReset((prev) => !prev);
                    setPinCode('');
                    setError('');
                  }}
                  className="px-3 py-1.5 text-xs font-semibold text-[#F2F7FF]"
                >
                  {showPinReset ? 'Keep Existing PIN' : 'Change PIN'}
                </SatinButton>
              )}
            </div>

            {isEditing && !showPinReset ? (
              <div className="flex items-center justify-between px-3 py-2.5 bg-[#040D18] rounded-lg border border-[#2A4560]">
                <span className="text-xs text-[#BDD0E2] flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-[#F2F7FF]" />
                  {staff?.has_pin ? 'Encrypted PIN Is Set. Leave Unchanged To Keep It.' : 'No PIN Set Yet. Tap Change PIN To Assign One.'}
                </span>
              </div>
            ) : (
              <>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  value={pinCode}
                  onChange={(e) => { setPinCode(e.target.value.replace(/\D/g, '').slice(0, 4)); setError(''); }}
                  placeholder={isEditing ? 'Leave Blank To Keep Current PIN' : 'Enter 4-Digit PIN'}
                  maxLength={STAFF_PIN_ENTRY_MAX}
                  required={!isEditing}
                  className="w-full h-12 px-3 cmd-input text-center text-2xl tracking-[0.5em] font-mono placeholder:text-base placeholder:tracking-normal"
                />
                {pinCode.length > 0 && pinCode.length < 4 && (
                  <p className="text-xs text-[#BDD0E2]">
                    Enter {4 - pinCode.length} More Digit{4 - pinCode.length > 1 ? 's' : ''}
                  </p>
                )}
                <p className="text-xs text-[#9FB3C8]">
                  4 Digits Only. Avoid Repeated Or Sequential Digits Like 0000 Or 1234.
                </p>
              </>
            )}

            <p className="text-xs text-[#F2F7FF] flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 flex-shrink-0" />
              <span>Required For Terminal Sign-In And Financial Transactions</span>
            </p>
          </div>

          {/* Active Toggle (High-Contrast Off State) */}
          {isEditing && (
          <div className="flex items-center justify-between p-3 bg-[#0A1829] border border-[#445E77] rounded-lg">
            <div>
              <span className="font-medium text-white text-sm block">Active Status</span>
              <span className="text-xs text-[#9FB3C8]">
                {isSelf && isActive
                  ? 'You Cannot Deactivate Your Own Staff Account'
                  : isActive ? 'Employee Can Sign In And Clock In' : 'Employee Is Deactivated'}
              </span>
            </div>
            <SatinButton
              variant={isActive ? 'primary' : 'secondary'}
              size="sm"
              role="switch"
              aria-checked={isActive}
              aria-label="Toggle Active Status"
              disabled={isSelf && isActive}
              onClick={() => setIsActive(!isActive)}
              className="w-12 h-7 rounded-full relative p-0"
            >
              <span
                className={`absolute top-1/2 -translate-y-1/2 w-5 h-5 bg-white rounded-full shadow transition-transform ${
                  isActive ? 'right-1' : 'left-1'
                }`}
              />
            </SatinButton>
          </div>
          )}

          {/* QR Code (show when editing, with Reprint button) */}
          {isEditing && (staff?.qr_code || staff?.is_active !== false) && (
            <div className="flex items-center justify-between gap-3 p-3 bg-[#040D18] border border-[#445E77] rounded-lg">
              <div className="flex items-center gap-3 min-w-0">
                <QrCode className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs text-[#BDD0E2]">Staff QR Code</p>
                  <p className={`text-sm text-white ${staff.qr_code ? 'font-mono truncate' : ''}`}>{staff.qr_code || 'No Badge Code On File'}</p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                {staff.qr_code && (
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => onPrintQR?.(staff)}
                    className="px-3 py-1.5 text-xs font-semibold text-[#F2F7FF] inline-flex items-center gap-1"
                  >
                    <Printer className="w-3.5 h-3.5" /> Reprint
                  </SatinButton>
                )}
                {staff?.is_active !== false && (staff?.role !== 'owner' || viewerRole === 'owner') && (
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => onRotateQR?.(staff)}
                    className="px-3 py-1.5 text-xs font-semibold text-[#F2F7FF] inline-flex items-center gap-1"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> {staff.qr_code ? 'Rotate Badge QR' : 'Create Badge'}
                  </SatinButton>
                )}
              </div>
            </div>
          )}

          {/* Everything optional, one tap away */}
          <SatinButton
            variant="secondary"
            aria-expanded={showMore}
            data-testid="staff-more-details"
            onClick={() => setShowMore((prev) => !prev)}
            className="w-full h-11 px-3 flex items-center justify-between text-sm font-medium text-white"
          >
            <span>More Details</span>
            {showMore ? <ChevronUp className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" /> : <ChevronDown className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />}
          </SatinButton>

          {showMore && (
            <div className="space-y-4">
              {/* Email */}
              <div>
                <label className="block text-sm font-medium text-white mb-1">
                  Email <span className="text-[#9FB3C8]">(Optional)</span>
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="john@example.com"
                  className="w-full h-12 px-3 cmd-input text-sm"
                />
              </div>

              {/* Phone */}
              <div>
                <label className="block text-sm font-medium text-white mb-1">
                  Phone <span className="text-[#9FB3C8]">(Optional)</span>
                </label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="(555) 123-4567"
                  className="w-full h-12 px-3 cmd-input text-sm"
                />
              </div>

              {/* Government ID */}
              <div className="border border-[#445E77] rounded-lg p-3 space-y-3">
                <p className="text-sm font-medium text-[#BDD0E2] flex items-center gap-1.5">
                  <CreditCard className="w-3.5 h-3.5" /> Government ID
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">ID Type</label>
                    <select
                      value={idType}
                      onChange={(e) => setIdType(e.target.value)}
                      className="w-full h-10 px-2 cmd-input text-sm"
                    >
                      {ID_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">ID Number</label>
                    <input
                      type="text"
                      value={idNumber}
                      onChange={(e) => setIdNumber(e.target.value)}
                      placeholder="DL12345678"
                      className="w-full h-10 px-2 cmd-input text-sm"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">State</label>
                    <select
                      value={idState}
                      onChange={(e) => setIdState(e.target.value)}
                      className="w-full h-10 px-2 cmd-input text-sm"
                    >
                      <option value="">--</option>
                      {US_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">ID Expiry</label>
                    <input
                      type="date"
                      value={idExpiry}
                      onChange={(e) => setIdExpiry(e.target.value)}
                      className="w-full h-10 px-2 cmd-input text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">DOB</label>
                    <input
                      type="date"
                      value={dateOfBirth}
                      onChange={(e) => setDateOfBirth(e.target.value)}
                      className="w-full h-10 px-2 cmd-input text-sm"
                    />
                  </div>
                </div>
              </div>

              {/* Smarter.Poker Account Link (was a row button on the directory) */}
              {isEditing && (
                <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-[#040D18] border border-[#445E77] rounded-lg">
                  <div className="flex items-center gap-3 min-w-0">
                    <Link2 className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="text-xs text-[#BDD0E2]">Smarter.Poker Account</p>
                      <p className="text-sm text-white inline-flex flex-wrap items-center gap-2">
                        {(staff?.linked_user_id || staff?.user_id) ? (
                          <span className="inline-flex items-center gap-1"><CheckCircle className="w-3.5 h-3.5" aria-hidden="true" /> Linked</span>
                        ) : 'Not Linked'}
                        {staff?.linked_member_number && (
                          <span data-testid={`staff-linked-card-${staff.id}`} className="font-mono font-semibold">
                            Card: {staff.linked_member_number}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                  {staff?.is_active !== false && !staff?.linked_user_id && !staff?.user_id && (
                    linkCode ? (
                      <div className="flex items-center gap-2 px-2.5 py-1.5 bg-[#0C55C0]/15 rounded-lg border border-[#1054AE]/40">
                        <span className="text-xs font-mono font-bold text-[#F2F7FF] tracking-wider">{linkCode.token}</span>
                        <SatinButton
                          variant="ghost"
                          size="sm"
                          onClick={() => onCopyClaimUrl?.(linkCode.url)}
                          title="Copy Claim URL"
                          aria-label="Copy Claim URL"
                          className="p-1"
                        >
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        </SatinButton>
                      </div>
                    ) : (
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        disabled={linkCodeBusy}
                        onClick={() => onGenerateLinkCode?.()}
                        title="Generate Link Code"
                        className="px-3 py-1.5 text-xs font-semibold text-[#F2F7FF]"
                      >
                        {linkCodeBusy ? 'Generating...' : 'Get Link Code'}
                      </SatinButton>
                    )
                  )}
                </div>
              )}

              {/* Collapsible Granular Per-Employee Permissions Override UI */}
              <div className="border border-[#445E77] rounded-lg overflow-hidden">
                <SatinButton
                  variant="ghost"
                  onClick={() => setShowPermissions((prev) => !prev)}
                  className="w-full px-3 py-2.5 flex items-center justify-between text-sm font-medium text-white"
                >
                  <span className="flex items-center gap-2">
                    <Shield className="w-4 h-4 text-[#F2F7FF]" />
                    Custom Permissions
                    {customOverrideCount > 0 && (
                      <span className="px-2 py-0.5 text-xs rounded-full bg-[#0C55C0] text-white">
                        {customOverrideCount} Modified
                      </span>
                    )}
                  </span>
                  {showPermissions ? <ChevronUp className="w-4 h-4 text-[#BDD0E2]" /> : <ChevronDown className="w-4 h-4 text-[#BDD0E2]" />}
                </SatinButton>

                {showPermissions && (
                  <div className="p-3 bg-[#040D18] space-y-2 border-t border-[#445E77]">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs text-[#9FB3C8]">Override Role Defaults For This Employee</span>
                      {customOverrideCount > 0 && (
                        <button
                          type="button"
                          onClick={resetPermissionsToDefault}
                          className="text-xs text-[#F2F7FF] hover:underline font-medium"
                        >
                          Reset Defaults
                        </button>
                      )}
                    </div>
                    {PERMISSION_ITEMS.map((item) => {
                      const checked = Boolean(permissions[item.key]);
                      const isDefault = checked === Boolean(DEFAULT_PERMISSIONS[role]?.[item.key]);
                      return (
                        <label
                          key={item.key}
                          className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-[#0A1829] border border-[#2A4560] cursor-pointer hover:border-[#445E77]"
                        >
                          <span className="text-xs text-[#F2F7FF] flex items-center gap-2">
                            <span>{item.label}</span>
                            {!isDefault && (
                              <span className="text-xs text-[#F2F7FF] font-semibold">Custom</span>
                            )}
                          </span>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePermission(item.key)}
                            className="w-4 h-4 accent-[#0C55C0]"
                          />
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Submit */}
          <div className="flex gap-3 pt-2">
            <SatinButton
              variant="secondary"
              disabled={submitting}
              onClick={onClose}
              className="flex-1 h-12"
            >
              Cancel
            </SatinButton>
            <SatinButton
              type="submit"
              variant="primary"
              disabled={submitting}
              className="flex-1 h-12"
            >
              {submitting ? 'Saving...' : isEditing ? 'Save Changes' : 'Add Staff'}
            </SatinButton>
          </div>
        </form>
    </SatinDialog>
  );
}

function RotateBadgeQrModal({ staff, onClose, onConfirm }) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleConfirm() {
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      const result = await onConfirm();
      if (result && !result.success) {
        setError(result.error || 'Failed To Rotate Badge QR');
      }
    } finally {
      setSubmitting(false);
    }
  }

  const staffName = staff.display_name || staff.profiles?.display_name || 'Staff Member';

  return (
    <SatinDialog
      id="staff-rotate-badge-qr"
      open
      onDismiss={() => { if (!submitting) onClose(); }}
      disableEscape={submitting}
      labelledBy="rotate-badge-qr-title"
      sheetClassName="cmd-corner-lights w-full max-w-sm p-0"
    >
      <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
        <h2 id="rotate-badge-qr-title" className="text-lg font-semibold text-white flex items-center gap-2">
          <RefreshCw className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          Rotate Badge QR
        </h2>
        <SatinButton
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={onClose}
          aria-label="Close Rotate Badge QR Dialog"
          className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-2"
        >
          <X className="w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
        </SatinButton>
      </div>

      <div className="p-4 space-y-4">
        <p className="text-sm text-[#BDD0E2]">
          Generate A New Staff Badge QR Code For <strong className="text-white">{staffName}</strong>. Any Previously Printed Badge QR Will Stop Working Immediately.
        </p>

        {staff?.qr_code ? (
          <div className="p-3 rounded-lg bg-[#040D18] border border-[#445E77]">
            <p className="text-xs text-[#9FB3C8]">Current Badge QR</p>
            <p className="text-xs font-mono text-white truncate mt-0.5">{staff.qr_code}</p>
          </div>
        ) : null}

        {error && (
          <div role="alert" className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg text-sm text-[#FCA5A5]">
            {error}
          </div>
        )}

        <div className="flex gap-3 pt-1">
          <SatinButton variant="secondary" disabled={submitting} onClick={onClose} className="flex-1 h-12">
            Cancel
          </SatinButton>
          <SatinButton variant="danger" disabled={submitting} onClick={handleConfirm} className="flex-1 h-12">
            {submitting ? 'Rotating...' : 'Rotate Badge QR'}
          </SatinButton>
        </div>
      </div>
    </SatinDialog>
  );
}

function ChangeOwnPinModal({ onClose, onSubmit }) {
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    if (submitting) return;
    setError('');
    if (!isEnterableStaffPin(currentPin)) {
      setError('Current PIN Must Be Exactly 4 Digits');
      return;
    }
    const newPinCheck = validateNewStaffPin(newPin);
    if (!newPinCheck.ok) {
      setError(newPinCheck.error);
      return;
    }
    if (currentPin === newPin) {
      setError('New PIN Must Be Different From Current PIN');
      return;
    }
    if (newPin !== confirmPin) {
      setError('New PINs Do Not Match');
      return;
    }
    setSubmitting(true);
    try {
      const result = await onSubmit(currentPin, newPin);
      if (result && !result.success) {
        setError(result.error || 'Failed To Change PIN');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <SatinDialog
      id="staff-change-own-pin"
      open
      onDismiss={() => { if (!submitting) onClose(); }}
      disableEscape={submitting}
      labelledBy="change-own-pin-title"
      sheetClassName="cmd-corner-lights w-full max-w-sm p-0"
    >
      <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
        <h2 id="change-own-pin-title" className="text-lg font-semibold text-white flex items-center gap-2">
          <KeyRound className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          Change My PIN
        </h2>
        <SatinButton
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={onClose}
          aria-label="Close Change My PIN Dialog"
          className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-2"
        >
          <X className="w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
        </SatinButton>
      </div>

      <form onSubmit={handleSubmit} className="p-4 space-y-4">
        <p className="text-sm text-[#BDD0E2]">
          Enter Your Current 4-Digit PIN And Choose A New 4-Digit PIN. Older Terminal Sessions Will Be Revoked Automatically.
        </p>

        {error && (
          <div role="alert" className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg text-sm text-[#FCA5A5]">
            {error}
          </div>
        )}

        <div>
          <label htmlFor="staff-self-current-pin" className="block text-sm font-medium text-white mb-1">
            Current 4-Digit PIN
          </label>
          <input
            id="staff-self-current-pin"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            value={currentPin}
            onChange={(e) => { setCurrentPin(e.target.value.replace(/\D/g, '').slice(0, STAFF_PIN_ENTRY_MAX)); setError(''); }}
            placeholder="Enter Current 4-Digit PIN"
            maxLength={STAFF_PIN_ENTRY_MAX}
            autoFocus
            required
            className="w-full h-12 px-3 cmd-input text-center text-2xl tracking-[0.5em] font-mono placeholder:text-base placeholder:tracking-normal"
          />
        </div>

        <div>
          <label htmlFor="staff-self-new-pin" className="block text-sm font-medium text-white mb-1">
            New 4-Digit PIN
          </label>
          <input
            id="staff-self-new-pin"
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            value={newPin}
            onChange={(e) => { setNewPin(e.target.value.replace(/\D/g, '').slice(0, STAFF_PIN_ENTRY_MAX)); setError(''); }}
            placeholder="Enter New 4-Digit PIN"
            maxLength={STAFF_PIN_ENTRY_MAX}
            required
            className="w-full h-12 px-3 cmd-input text-center text-2xl tracking-[0.5em] font-mono placeholder:text-base placeholder:tracking-normal"
          />
          <p className="text-xs text-[#9FB3C8] mt-1">
            4 Digits Only. Avoid Repeated Or Sequential Digits Like 0000 Or 1234.
          </p>
        </div>

        <div>
          <label htmlFor="staff-self-confirm-pin" className="block text-sm font-medium text-white mb-1">
            Confirm New 4-Digit PIN
          </label>
          <input
            id="staff-self-confirm-pin"
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            value={confirmPin}
            onChange={(e) => { setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, STAFF_PIN_ENTRY_MAX)); setError(''); }}
            placeholder="Re-Enter New 4-Digit PIN"
            maxLength={STAFF_PIN_ENTRY_MAX}
            required
            className="w-full h-12 px-3 cmd-input text-center text-2xl tracking-[0.5em] font-mono placeholder:text-base placeholder:tracking-normal"
          />
        </div>

        <div className="flex gap-3 pt-2">
          <SatinButton variant="secondary" disabled={submitting} onClick={onClose} className="flex-1 h-12">
            Cancel
          </SatinButton>
          <SatinButton type="submit" variant="primary" disabled={submitting} className="flex-1 h-12">
            {submitting ? 'Updating...' : 'Update My PIN'}
          </SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}
