/**
 * Commander Staff Management Page
 * Dark industrial sci-fi gaming theme (#SMARTERDESIGN)
 * Wave 5A: Bcrypt-safe Edit/Reset PIN, visible errors + LoadError, Active/Inactive
 * tabs + Role filters + live On-Shift badges, granular permission overrides UI,
 * XSS-safe Reprint QR Badge, and PIN-terminal claim codes.
 * NO EMOJIS - Lucide icons only.
 */
import { qrImageUrl } from '../../src/lib/commander/qrSymbol';
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Plus,
  Edit2,
  Trash2,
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
  Clock,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import useDebounce from '../../src/hooks/useDebounce';
import Pagination from '../../src/components/commander/shared/Pagination';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import { DEFAULT_PERMISSIONS } from '../../src/lib/commander/roleAccess';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../src/lib/commander/apiShape';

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
  { value: 'owner', label: 'Owner', color: 'bg-[#3B82F6] text-white' },
  { value: 'manager', label: 'Manager', color: 'bg-[#2563EB] text-white' },
  { value: 'dualrate', label: 'Dual Rate', color: 'bg-[#22558D] text-white' },
  { value: 'floor', label: 'Floor', color: 'bg-[#22558D] text-white' },
  { value: 'brush', label: 'Brush', color: 'bg-[#0EA5C6] text-white' },
  { value: 'cashier', label: 'Cashier', color: 'bg-[#3B82F6]/80 text-white' },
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
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [linkCodeData, setLinkCodeData] = useState(null);
  const [linkCodeLoading, setLinkCodeLoading] = useState(null);

  const [statusTab, setStatusTab] = useState('active'); // 'active' | 'inactive' | 'all'
  const [roleFilter, setRoleFilter] = useState('all');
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
              .filter((entry) => !entry.clock_out)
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
    return () => ctrl.abort();
  }, [venueId, fetchStaff]);

  useCommanderSync(venueId, () => fetchStaff(), { entities: ['staff'] });

  function printQRBadge(staff) {
    const qrCode = staff.qr_code || '';
    if (!qrCode) {
      setToast({ type: 'error', text: 'No QR Code Available For This Staff Member' });
      return;
    }
    const rawName = staff.profiles?.display_name || staff.display_name || 'Staff';
    const rawRole = ROLES.find((r) => r.value === staff.role)?.label || staff.role || 'Employee';
    const safeName = escapeHtml(rawName);
    const safeRole = escapeHtml(rawRole);
    const safeQrText = escapeHtml(qrCode);
    const badgeImage = qrImageUrl(qrCode);

    const printWindow = window.open('', '_blank', 'width=400,height=500');
    if (!printWindow) {
      setToast({ type: 'error', text: 'Popup Blocked. Allow Popups To Print QR Badge.' });
      return;
    }

    printWindow.document.write(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Staff QR Badge - ${safeName}</title>
        <style>
          * { margin: 0; padding: 0; box-sizing: border-box; }
          body {
            font-family: 'Inter', sans-serif;
            display: flex;
            justify-content: center;
            align-items: center;
            min-height: 100vh;
            background: #f5f5f5;
          }
          .badge {
            width: 3in;
            padding: 20px;
            background: #fff;
            border: 2px solid #000;
            border-radius: 12px;
            text-align: center;
          }
          .badge-header {
            font-size: 10px;
            font-weight: 600;
            color: #666;
            text-transform: uppercase;
            letter-spacing: 2px;
            margin-bottom: 8px;
          }
          .badge-name {
            font-size: 18px;
            font-weight: 800;
            color: #000;
            margin-bottom: 4px;
          }
          .badge-role {
            font-size: 12px;
            font-weight: 600;
            color: #1981EC;
            text-transform: uppercase;
            letter-spacing: 1px;
            margin-bottom: 12px;
          }
          .badge-qr { margin-bottom: 8px; }
          .badge-qr img { width: 160px; height: 160px; }
          .badge-code {
            font-family: monospace;
            font-size: 10px;
            color: #999;
            word-break: break-all;
          }
          @media print {
            body { background: #fff; }
            .badge { border: 2px solid #000; }
          }
        </style>
      </head>
      <body>
        <div class="badge">
          <div class="badge-header">Club Commander</div>
          <div class="badge-name">${safeName}</div>
          <div class="badge-role">${safeRole}</div>
          <div class="badge-qr">
            <img id="badge-qr-image" src="${badgeImage}" alt="QR Code" />
          </div>
          <div class="badge-code">${safeQrText}</div>
        </div>
      </body>
      </html>
    `);
    printWindow.document.close();
    // The print window inherits this page's Content-Security-Policy, which
    // allows no inline event handlers (script-src-attr 'none'), so the "print
    // once the QR has loaded" hook is attached from here rather than written
    // into the markup as onload="...".
    const qrImage = printWindow.document.getElementById('badge-qr-image');
    const printOnce = () => printWindow.print();
    if (qrImage && !qrImage.complete) {
      qrImage.addEventListener('load', printOnce, { once: true });
    } else {
      printOnce();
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

  async function handleDeleteStaff(staffId) {
    if (confirmDeleteId !== staffId) {
      setConfirmDeleteId(staffId);
      setTimeout(() => setConfirmDeleteId((prev) => (prev === staffId ? null : prev)), 4000);
      return;
    }
    setConfirmDeleteId(null);
    setError('');
    try {
      const res = await commanderFetch(`/api/commander/staff/${staffId}`, {
        method: 'DELETE',
      });
      const data = await readJson(res);
      if (res.ok && data?.success) {
        fetchStaff();
        broadcastChange('staff');
        setToast({ type: 'success', text: 'Staff Member Deactivated' });
      } else {
        const msg = extractApiError(data, 'Failed To Deactivate Staff Member');
        setError(msg);
        setToast({ type: 'error', text: msg });
      }
    } catch (err) {
      console.warn('Failed to delete staff:', err);
      const msg = 'Failed To Deactivate Staff Member. Please Try Again.';
      setError(msg);
      setToast({ type: 'error', text: msg });
    }
  }

  async function handleGenerateLinkCode(staffId) {
    setLinkCodeLoading(staffId);
    setError('');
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
        setError(msg);
        setToast({ type: 'error', text: msg });
      }
    } catch {
      const msg = 'Network Error. Please Try Again.';
      setError(msg);
      setToast({ type: 'error', text: msg });
    } finally {
      setLinkCodeLoading(null);
    }
  }

  async function handleCopyClaimUrl(url) {
    try {
      await navigator.clipboard.writeText(url);
      setToast({ type: 'success', text: 'Claim Link Copied' });
    } catch {
      setToast({ type: 'error', text: 'Could Not Copy Claim Link' });
    }
  }

  const canManageStaff = currentStaff?.permissions?.manage_staff !== false;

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
      const name = (s.profiles?.display_name || s.display_name || 'Staff Member').toLowerCase();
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
        <div className="cmd-page flex items-center justify-center min-h-[60vh]">
          <Loader2 className="w-8 h-8 animate-spin text-[#86DAFF]" />
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Staff Management" backHref="/commander/dashboard?card=staff">
      <SEOHead
        title="Commander - Staff Management"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <div className="cmd-page">
        <PageBar
          title="Staff Management"
          summary="Everyone Who Works At Your Venue, With Their Role, PIN Status, Permissions And Live Shift Status. Owners And Managers Can Add Staff, Reset PINs, Reprint QR Badges, And Reactivate Inactive Staff."
          status={venue?.name}
          className="max-w-4xl mx-auto px-4 py-1.5"
        >
          {canManageStaff && (
            <button
              type="button"
              onClick={() => setShowAddModal(true)}
              className="flex items-center gap-2 px-4 py-2 cmd-btn cmd-btn-primary ml-auto"
            >
              <Plus className="w-4 h-4" />
              Add Staff
            </button>
          )}
        </PageBar>

        <main className="max-w-4xl mx-auto px-4 py-6 space-y-4">
          {!canManageStaff && (
            <div className="p-4 bg-[#22D3EE]/10 border border-[#22D3EE]/30 rounded-xl">
              <p className="text-sm text-[#22D3EE]">
                You Do Not Have Permission To Manage Staff.
              </p>
            </div>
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
              {/* Active / Inactive / All Tabs + On-Shift Indicator */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex rounded-xl bg-[#0A1829] border border-[#445E77] p-1 gap-1" role="tablist" aria-label="Staff Status Filter">
                  {[
                    { id: 'active', label: `Active (${activeCount})` },
                    { id: 'inactive', label: `Inactive (${inactiveCount})` },
                    { id: 'all', label: `All (${staffList.length})` },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={statusTab === tab.id}
                      onClick={() => setStatusTab(tab.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                        statusTab === tab.id
                          ? 'bg-[#0C55C0] text-white'
                          : 'text-[#BDD0E2] hover:text-white hover:bg-[#132A42]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#5AA9FF]/10 border border-[#5AA9FF]/30 text-xs font-semibold text-[#5AA9FF]">
                  <Clock className="w-3.5 h-3.5" />
                  <span>{onShiftCount} On Shift Now</span>
                </div>
              </div>

              {/* Role Filter Pills */}
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setRoleFilter('all')}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                    roleFilter === 'all'
                      ? 'bg-[#0C55C0] border-[#86DAFF]/60 text-white'
                      : 'bg-[#0A1829] border-[#445E77] text-[#BDD0E2] hover:text-white'
                  }`}
                >
                  All Roles ({statusFiltered.length})
                </button>
                {ROLES.map((r) => {
                  const count = statusFiltered.filter((s) => s.role === r.value).length;
                  if (count === 0) return null;
                  return (
                    <button
                      key={r.value}
                      type="button"
                      onClick={() => setRoleFilter(r.value)}
                      className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                        roleFilter === r.value
                          ? 'bg-[#0C55C0] border-[#86DAFF]/60 text-white'
                          : 'bg-[#0A1829] border-[#445E77] text-[#BDD0E2] hover:text-white'
                      }`}
                    >
                      {r.label} ({count})
                    </button>
                  );
                })}
              </div>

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
              <div className="cmd-panel divide-y divide-[#445E77]">
                {paginatedStaff.length === 0 ? (
                  <div className="p-8 text-center text-sm text-[#BDD0E2]">
                    {statusTab === 'inactive' ? 'No Inactive Staff Members' : 'No Staff Matched Your Filters'}
                  </div>
                ) : (
                  paginatedStaff.map((staff) => {
                    const role = ROLES.find((r) => r.value === staff.role) || ROLES[4];
                    const isSelf = String(staff.id) === String(currentStaff.id);
                    const isOnShift = staff.is_active !== false && onShiftIds.has(String(staff.id));
                    const isInactive = staff.is_active === false;
                    const customPermCount = staff.permissions && typeof staff.permissions === 'object'
                      ? Object.entries(staff.permissions).filter(
                          ([k, v]) => typeof v === 'boolean' && v !== Boolean(DEFAULT_PERMISSIONS[staff.role]?.[k])
                        ).length
                      : 0;

                    return (
                      <div
                        key={staff.id}
                        className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                          isInactive ? 'opacity-75' : ''
                        }`}
                      >
                        <div className="flex items-center gap-4 min-w-0">
                          <div className="w-12 h-12 bg-[#132A42] rounded-full flex items-center justify-center flex-shrink-0 border border-[#445E77]">
                            <User className="w-6 h-6 text-[#BDD0E2]" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="font-semibold text-white text-sm sm:text-base truncate">
                                {staff.profiles?.display_name || staff.display_name || 'Staff Member'}
                              </h3>
                              {isSelf && (
                                <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-[#0C55C0]/25 text-[#86DAFF] border border-[#86DAFF]/30">
                                  You
                                </span>
                              )}
                              {isOnShift && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold rounded-full bg-[#5AA9FF]/15 text-[#5AA9FF] border border-[#5AA9FF]/40">
                                  <Clock className="w-3 h-3" /> On Shift
                                </span>
                              )}
                              {isInactive && (
                                <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-[#EF4444]/15 text-[#FCA5A5] border border-[#EF4444]/40">
                                  Inactive
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2 mt-1.5">
                              <span className={`px-2 py-0.5 text-xs font-medium rounded-full ${role.color}`}>
                                {role.label}
                              </span>
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded-full bg-[#132A42] text-[#BDD0E2] border border-[#445E77]">
                                <Lock className="w-3 h-3 text-[#86DAFF]" />
                                {staff.has_pin ? 'PIN Set' : 'No PIN'}
                              </span>
                              {customPermCount > 0 && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded-full bg-[#22D3EE]/10 text-[#86DAFF] border border-[#22D3EE]/30">
                                  <Shield className="w-3 h-3" /> {customPermCount} Custom
                                </span>
                              )}
                              {staff.linked_user_id ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded-full bg-[#5AA9FF]/15 text-[#5AA9FF] border border-[#5AA9FF]/30">
                                  <CheckCircle className="w-3 h-3" /> Linked
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs text-[#9FB3C8] rounded-full bg-[#132A42]/70">
                                  Not Linked
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {canManageStaff && (
                          <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
                            {/* Claim Link Code (active unlinked staff) */}
                            {!isInactive && !staff.linked_user_id && (
                              linkCodeData?.staffId === staff.id ? (
                                <div className="flex items-center gap-2 px-2.5 py-1.5 bg-[#0C55C0]/15 rounded-lg border border-[#1981EC]/40">
                                  <span className="text-xs font-mono font-bold text-[#86DAFF] tracking-wider">{linkCodeData.token}</span>
                                  <button
                                    type="button"
                                    onClick={() => handleCopyClaimUrl(linkCodeData.url)}
                                    className="p-1 text-[#86DAFF] hover:bg-[#0C55C0]/25 rounded transition-colors"
                                    title="Copy Claim URL"
                                    aria-label="Copy Claim URL"
                                  >
                                    <Copy className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleGenerateLinkCode(staff.id)}
                                  disabled={linkCodeLoading === staff.id}
                                  className="p-2.5 text-[#86DAFF] hover:bg-[#0C55C0]/15 rounded-lg transition-colors"
                                  title="Generate Link Code"
                                  aria-label="Generate Link Code"
                                >
                                  <Link2 className="w-4 h-4" />
                                </button>
                              )
                            )}

                            {/* Reprint QR Badge */}
                            {staff.qr_code && (
                              <button
                                type="button"
                                onClick={() => printQRBadge(staff)}
                                className="p-2.5 text-[#5AA9FF] hover:bg-[#5AA9FF]/15 rounded-lg transition-colors"
                                title="Reprint QR Badge"
                                aria-label="Reprint QR Badge"
                              >
                                <Printer className="w-4 h-4" />
                              </button>
                            )}

                            {/* Dedicated Reset PIN */}
                            {!isInactive && (
                              <button
                                type="button"
                                onClick={() => setResetPinStaff(staff)}
                                className="p-2.5 text-[#22D3EE] hover:bg-[#22D3EE]/15 rounded-lg transition-colors"
                                title="Reset PIN"
                                aria-label="Reset PIN"
                              >
                                <KeyRound className="w-4 h-4" />
                              </button>
                            )}

                            {/* Edit Staff */}
                            <button
                              type="button"
                              onClick={() => setEditingStaff(staff)}
                              className="p-2.5 text-[#BDD0E2] hover:bg-[#132A42] rounded-lg transition-colors"
                              title="Edit Staff Member"
                              aria-label="Edit Staff Member"
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>

                            {/* Reactivate (inactive) or Deactivate (active non-self) */}
                            {isInactive ? (
                              <button
                                type="button"
                                onClick={() => handleReactivateStaff(staff)}
                                className="px-3 py-2 text-xs font-semibold bg-[#5AA9FF]/15 text-[#5AA9FF] border border-[#5AA9FF]/40 rounded-lg hover:bg-[#5AA9FF]/25 transition-colors inline-flex items-center gap-1"
                                title="Reactivate Staff Member"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                Reactivate
                              </button>
                            ) : !isSelf ? (
                              confirmDeleteId === staff.id ? (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteStaff(staff.id)}
                                  className="px-3 py-2 text-xs font-semibold bg-[#EF4444] text-white rounded-lg transition-colors hover:bg-red-600"
                                >
                                  Confirm?
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteStaff(staff.id)}
                                  className="p-2.5 text-[#EF4444] hover:bg-[#EF4444]/10 rounded-lg transition-colors"
                                  title="Deactivate Staff Member"
                                  aria-label="Deactivate Staff Member"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )
                            ) : null}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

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

      {/* Add / Edit Staff Modal */}
      {(showAddModal || editingStaff) && (
        <StaffModal
          viewerRole={currentStaff?.role || null}
          staff={editingStaff}
          onClose={() => {
            setShowAddModal(false);
            setEditingStaff(null);
          }}
          onPrintQR={printQRBadge}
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

      {/* TOAST */}
      {toast && (
        <div
          role="status"
          style={{
            position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
            padding: '12px 20px', borderRadius: 12,
            background: toast.type === 'success' ? '#5AA9FF' : '#EF4444',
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
    </CommanderLayout>
  );
}

function ResetPinModal({ staff, onClose, onSubmit }) {
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (!/^\d{4}$/.test(newPin)) {
      setError('PIN Must Be Exactly 4 Digits');
      return;
    }
    if (newPin !== confirmPin) {
      setError('PINs Do Not Match');
      return;
    }
    setSubmitting(true);
    const result = await onSubmit(newPin);
    if (result && !result.success) {
      setError(result.error || 'Failed To Reset PIN');
    }
    setSubmitting(false);
  }

  const staffName = staff.profiles?.display_name || staff.display_name || 'Staff Member';

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reset-pin-title"
        className="cmd-panel cmd-corner-lights w-full max-w-sm"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
          <h2 id="reset-pin-title" className="text-lg font-semibold text-white flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-[#22D3EE]" />
            Reset Staff PIN
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Reset PIN Dialog"
            className="p-2 hover:bg-[#132A42] rounded-lg transition-colors"
          >
            <X className="w-5 h-5 text-[#BDD0E2]" />
          </button>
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
              maxLength={4}
              autoFocus
              required
              className="w-full h-12 px-3 cmd-input text-center text-2xl tracking-[0.5em] font-mono placeholder:text-base placeholder:tracking-normal"
            />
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
            <button type="button" onClick={onClose} className="flex-1 h-12 cmd-btn cmd-btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={submitting} className="flex-1 h-12 cmd-btn cmd-btn-primary disabled:opacity-50">
              {submitting ? 'Updating...' : 'Save New PIN'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function StaffModal({ staff, onClose, onPrintQR, onSubmit, viewerRole = null }) {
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
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleRoleSelect = (newRole) => {
    setRole(newRole);
    setPermissions({ ...(DEFAULT_PERMISSIONS[newRole] || {}) });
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
    setError('');
    if (!displayName.trim()) {
      setError('Employee Name Is Required');
      return;
    }

    // Add requires 4-digit PIN; Edit only validates PIN if manager opted to enter a new PIN
    if (!isEditing) {
      if (!/^\d{4}$/.test(pinCode)) {
        setError('A 4-Digit PIN Is Required For New Employees');
        return;
      }
    } else if (pinCode.length > 0 && !/^\d{4}$/.test(pinCode)) {
      setError('New PIN Must Be Exactly 4 Digits');
      return;
    }

    setSubmitting(true);
    const payload = buildStaffPatchPayload({
      displayName,
      email,
      phone,
      role,
      pinCode: showPinReset ? pinCode : '',
      isActive,
      idType,
      idNumber,
      idState,
      idExpiry,
      dateOfBirth,
      permissions,
    });
    const result = await onSubmit(payload);
    if (result && !result.success) {
      setError(result.error || 'Failed To Save Staff Member');
    }
    setSubmitting(false);
  }

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="staff-modal-title"
        className="cmd-panel cmd-corner-lights w-full max-w-md max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
          <h2 id="staff-modal-title" className="text-lg font-semibold text-white">
            {isEditing ? 'Edit Staff' : 'Add Employee'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Dialog"
            className="p-2 hover:bg-[#132A42] rounded-lg transition-colors"
          >
            <X className="w-5 h-5 text-[#BDD0E2]" />
          </button>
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

          {/* QR Code (show when editing, with Reprint button) */}
          {isEditing && staff?.qr_code && (
            <div className="flex items-center justify-between gap-3 p-3 bg-[#040D18] border border-[#445E77] rounded-lg">
              <div className="flex items-center gap-3 min-w-0">
                <QrCode className="w-5 h-5 text-[#5AA9FF] flex-shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs text-[#BDD0E2]">Staff QR Code</p>
                  <p className="text-sm text-white font-mono truncate">{staff.qr_code}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onPrintQR?.(staff)}
                className="px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#5A7590] text-xs font-semibold text-[#86DAFF] hover:bg-[#1B3753] inline-flex items-center gap-1 flex-shrink-0"
              >
                <Printer className="w-3.5 h-3.5" /> Reprint
              </button>
            </div>
          )}

          {/* Role */}
          <div>
            <label className="block text-sm font-medium text-white mb-2">Role</label>
            <div className="grid grid-cols-2 gap-2">
              {roleChoices.map((r) => (
                <button
                  key={r.value}
                  type="button"
                  onClick={() => handleRoleSelect(r.value)}
                  className={`p-3 rounded-lg text-sm font-medium transition-colors ${
                    role === r.value
                      ? 'bg-[#0C55C0] text-white border border-[#86DAFF]/60'
                      : 'bg-[#132A42] text-white border border-transparent hover:bg-[#1B3753]'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>

          {/* Collapsible Granular Per-Employee Permissions Override UI */}
          <div className="border border-[#445E77] rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => setShowPermissions((prev) => !prev)}
              className="w-full px-3 py-2.5 bg-[#0A1829] flex items-center justify-between text-sm font-medium text-white hover:bg-[#132A42] transition-colors"
            >
              <span className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-[#86DAFF]" />
                Custom Permissions
                {customOverrideCount > 0 && (
                  <span className="px-2 py-0.5 text-xs rounded-full bg-[#0C55C0] text-white">
                    {customOverrideCount} Modified
                  </span>
                )}
              </span>
              {showPermissions ? <ChevronUp className="w-4 h-4 text-[#BDD0E2]" /> : <ChevronDown className="w-4 h-4 text-[#BDD0E2]" />}
            </button>

            {showPermissions && (
              <div className="p-3 bg-[#040D18] space-y-2 border-t border-[#445E77]">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs text-[#9FB3C8]">Override Role Defaults For This Employee</span>
                  {customOverrideCount > 0 && (
                    <button
                      type="button"
                      onClick={resetPermissionsToDefault}
                      className="text-xs text-[#86DAFF] hover:underline font-medium"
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
                          <span className="text-xs text-[#22D3EE] font-semibold">Custom</span>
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

          {/* 4-Digit PIN (Required on Add, Optional Reset on Edit) */}
          <div className="border border-[#445E77] rounded-lg p-3 space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium text-white flex items-center gap-1.5">
                <KeyRound className="w-4 h-4 text-[#86DAFF]" />
                {isEditing ? 'Staff PIN' : (
                  <>4-Digit PIN <span className="text-[#EF4444]">*</span></>
                )}
              </label>
              {isEditing && (
                <button
                  type="button"
                  onClick={() => {
                    setShowPinReset((prev) => !prev);
                    setPinCode('');
                    setError('');
                  }}
                  className="text-xs font-semibold text-[#86DAFF] hover:underline"
                >
                  {showPinReset ? 'Keep Existing PIN' : 'Change PIN'}
                </button>
              )}
            </div>

            {isEditing && !showPinReset ? (
              <div className="flex items-center justify-between px-3 py-2.5 bg-[#040D18] rounded-lg border border-[#2A4560]">
                <span className="text-xs text-[#BDD0E2] flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-[#5AA9FF]" />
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
                  maxLength={4}
                  required={!isEditing}
                  className="w-full h-12 px-3 cmd-input text-center text-2xl tracking-[0.5em] font-mono placeholder:text-base placeholder:tracking-normal"
                />
                {pinCode.length > 0 && pinCode.length < 4 && (
                  <p className="text-xs text-[#BDD0E2]">
                    Enter {4 - pinCode.length} More Digit{4 - pinCode.length > 1 ? 's' : ''}
                  </p>
                )}
              </>
            )}

            <p className="text-xs text-[#22D3EE] flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 flex-shrink-0" />
              <span>Required For Terminal Sign-In And Financial Transactions</span>
            </p>
          </div>

          {/* Active Toggle (High-Contrast Off State) */}
          <div className="flex items-center justify-between p-3 bg-[#0A1829] border border-[#445E77] rounded-lg">
            <div>
              <span className="font-medium text-white text-sm block">Active Status</span>
              <span className="text-xs text-[#9FB3C8]">
                {isActive ? 'Employee Can Sign In And Clock In' : 'Employee Is Deactivated'}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={isActive}
              aria-label="Toggle Active Status"
              onClick={() => setIsActive(!isActive)}
              className={`w-12 h-7 rounded-full transition-colors relative border ${
                isActive
                  ? 'bg-[#0C55C0] border-[#86DAFF]/60'
                  : 'bg-[#2A4560] border-[#5A7590]'
              }`}
            >
              <span
                className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${
                  isActive ? 'right-1' : 'left-1'
                }`}
              />
            </button>
          </div>

          {/* Submit */}
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 h-12 cmd-btn cmd-btn-secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 h-12 cmd-btn cmd-btn-primary disabled:opacity-50"
            >
              {submitting ? 'Saving...' : isEditing ? 'Save Changes' : 'Add Staff'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
