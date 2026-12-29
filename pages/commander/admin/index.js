/**
 * Admin Dashboard - Multi-venue management
 * /commander/admin
 *
 * Wave 5E upgrades:
 *  - Wires all 4 AuditLogViewer filters (category, search, dateFrom, dateTo) + pagination + CSV export
 *  - Displays real live/today/week KPIs from /api/commander/admin/venues
 *  - Supports Promotions export (client-side fallback when server export type is unavailable)
 *  - Lock Admin button wired to POST /api/commander/admin/pin-logout
 *  - Platform Admin navigation links to /commander/admin/leads and /commander/admin/pilots
 *  - Uses useConfirmAction modal confirmation, scoped API key permissions/expiry, Venue Detail drawer,
 *    loading/error guard in VenueSettingsModal, and real-time useCommanderSync.
 */
import { copyText } from '../../../src/lib/commander/copyText';
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import SEOHead from '../../../src/components/seo/SEOHead';
import { useRouter } from 'next/router';
import {
  Building2, Settings, Download, Shield, Key, X, Plus, Trash2, Copy,
  Eye, EyeOff, Loader2, Check, Lock, Users, Target, ArrowRightLeft, RefreshCw,
  Activity, ShieldCheck, Layers, ShieldAlert,
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import MultiVenueDashboard from '../../../src/components/commander/admin/MultiVenueDashboard';
import AuditLogViewer from '../../../src/components/commander/admin/AuditLogViewer';
import ExportManager from '../../../src/components/commander/admin/ExportManager';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinDialog } from '../../../src/components/commander/shared/Satin';
import { getToken, getStaffSession } from '../../../src/lib/commander/clientAuth';
import { busEmit } from '../../../src/engine/EventBus';
import { broadcastChange, useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { commanderFetch, commanderFetchJSON } from '../../../src/lib/commander/commanderFetch';
import { csvSafeCell } from '../../../src/lib/commander/csvSafe';
import { mintStaffSession, currentAccessToken } from '../../../src/lib/commander/staffSession';
import { useConfirmAction } from '../../../src/components/commander/shared/ConfirmModal';
import { apiData, asArray, asObject } from '../../../src/lib/commander/apiShape';

const OwnerStaffPinForm = dynamic(
  () => import('../../../src/components/commander/admin/OwnerStaffPinForm'),
  { ssr: false }
);

const EnterpriseGroupDashboardPanel = dynamic(
  () => import('../../../src/components/commander/admin/EnterpriseGroupDashboardPanel'),
  { ssr: false }
);
const AnomalyRadarPanel = dynamic(
  () => import('../../../src/components/commander/reports/AnomalyRadarPanel'),
  { ssr: false }
);

const API_KEY_PERMISSIONS = [
  { id: 'waitlist:read', label: 'Waitlist Read' },
  { id: 'waitlist:write', label: 'Waitlist Write' },
  { id: 'games:read', label: 'Games Read' },
  { id: 'games:write', label: 'Games Write' },
  { id: 'tournaments:read', label: 'Tournaments Read' },
  { id: 'tournaments:write', label: 'Tournaments Write' },
  { id: 'members:read', label: 'Members Read' },
  { id: 'displays:read', label: 'Displays Read' },
  { id: 'reports:read', label: 'Reports Read' },
];

// API Keys Modal
function ApiKeysModal({ isOpen, onClose, venues, initialVenueId, requestConfirm, onSuccess }) {
  const [targetVenueId, setTargetVenueId] = useState(initialVenueId || '');
  const [apiKeys, setApiKeys] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [selectedPerms, setSelectedPerms] = useState(['waitlist:read', 'games:read']);
  const [rateLimit, setRateLimit] = useState(60);
  const [expiresAt, setExpiresAt] = useState('');
  const [showKey, setShowKey] = useState({});
  const [copiedKey, setCopiedKey] = useState(null);
  const [error, setError] = useState(null);
  const [newFullKey, setNewFullKey] = useState(null);
  const loadSeqRef = useRef(0);
  const creatingRef = useRef(false);
  const deletingKeyRef = useRef(false);

  useEffect(() => {
    if (isOpen) {
      setTargetVenueId(initialVenueId || venues[0]?.id || '');
      setNewFullKey(null);
      setError(null);
    }
  }, [isOpen, initialVenueId, venues]);

  const loadApiKeys = useCallback(async (vid, signal) => {
    if (!vid) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await commanderFetchJSON(
        `/api/commander/admin/api-keys?venue_id=${vid}`,
        signal ? { signal } : {}
      );
      if (signal?.aborted || seq !== loadSeqRef.current) return;
      if (data?.success) {
        setApiKeys(asArray(apiData(data).keys));
      } else {
        setError(typeof data?.error === 'string' ? data.error : (data?.error?.message || 'Failed To Load API Keys'));
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted || seq !== loadSeqRef.current) return;
      setError('Failed To Load API Keys');
    } finally {
      if (!signal?.aborted && seq === loadSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || !targetVenueId) return undefined;
    const controller = new AbortController();
    loadApiKeys(targetVenueId, controller.signal);
    return () => controller.abort();
  }, [isOpen, targetVenueId, loadApiKeys]);

  function togglePerm(permId) {
    setSelectedPerms((prev) =>
      prev.includes(permId) ? prev.filter((p) => p !== permId) : [...prev, permId]
    );
  }

  async function handleCreateKey() {
    if (!newKeyName.trim() || !targetVenueId || creating || creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setError(null);
    try {
      const res = await commanderFetch('/api/commander/admin/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newKeyName.trim(),
          venue_id: targetVenueId,
          permissions: selectedPerms,
          rate_limit: Number(rateLimit) || 60,
          expires_at: expiresAt ? new Date(`${expiresAt}T23:59:59Z`).toISOString() : null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        const d = apiData(data);
        const created = asObject(d.key);
        setApiKeys((prev) => [created, ...prev]);
        setNewKeyName('');
        setExpiresAt('');
        const fullKey = created.api_key || d.api_key || d.full_key || created.full_key || null;
        if (fullKey && created.id) {
          setNewFullKey({ id: created.id, key: fullKey });
          setShowKey({ [created.id]: true });
        }
        onSuccess?.();
      } else {
        setError(typeof data?.error === 'string' ? data.error : (data?.error?.message || 'Failed To Create API Key'));
      }
    } catch {
      setError('Failed To Create API Key');
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }

  async function handleDeleteKey(keyObj) {
    if (deletingKeyRef.current) return;
    const confirmed = await requestConfirm({
      title: 'Revoke API Key',
      message: `Revoke "${keyObj.name || 'This API Key'}"? Any Integration Using It Will Immediately Lose Access.`,
      confirmLabel: 'Revoke Key',
      variant: 'danger',
    });
    if (!confirmed || deletingKeyRef.current) return;

    deletingKeyRef.current = true;
    setError(null);
    try {
      const data = await commanderFetchJSON(
        `/api/commander/admin/api-keys/${keyObj.id}?venue_id=${targetVenueId}`,
        { method: 'DELETE' }
      );
      if (data?.success) {
        setApiKeys((prev) => prev.filter((k) => k.id !== keyObj.id));
        onSuccess?.();
      } else {
        setError(typeof data?.error === 'string' ? data.error : (data?.error?.message || 'Failed To Revoke API Key'));
      }
    } catch {
      setError('Failed To Revoke API Key');
    } finally {
      deletingKeyRef.current = false;
    }
  }

  function getFullKey(key) {
    if (key.api_key) return key.api_key;
    if (newFullKey && newFullKey.id === key.id) return newFullKey.key;
    return null;
  }

  function keyDisplay(key) {
    const full = getFullKey(key);
    if (showKey[key.id] && full) return full;
    if (key.key_prefix) return `${key.key_prefix}...`;
    if (full) return `${full.substring(0, 8)}...`;
    return '********...';
  }

  async function handleCopyKey(key) {
    const full = getFullKey(key);
    if (!full) return;
    setCopiedKey(null);
    if (!await copyText(full)) {
      setError('Could Not Copy API Key. Select It Manually.');
      return;
    }
    setError(null);
    setCopiedKey(key.id);
    setTimeout(() => setCopiedKey(null), 2000);
  }

  if (!isOpen) return null;

  const targetVenueObj = venues.find((v) => String(v.id) === String(targetVenueId));

  return (
    <SatinDialog
      id="admin-api-keys"
      open
      onDismiss={() => { if (!creating) onClose(); }}
      disableEscape={creating}
      labelledBy="admin-api-keys-title"
      sheetClassName="cmd-corner-lights w-full max-w-xl max-h-[90vh] overflow-y-auto p-0"
    >
      <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
        <div>
          <h3 id="admin-api-keys-title" className="text-lg font-semibold text-white">API Keys</h3>
          {targetVenueObj && (
            <p className="text-xs text-[#F2F7FF]">Scoped To: {targetVenueObj.name}</p>
          )}
        </div>
        <SatinButton variant="ghost" size="sm" disabled={creating} onClick={onClose} aria-label="Close API Keys" className="min-h-[44px] sm:min-h-[40px] min-w-[40px] p-2">
          <X className="w-5 h-5 text-[#BDD0E2]" />
        </SatinButton>
      </div>

      <div className="p-4 space-y-4">
        {error && (
          <div className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/20 rounded-lg text-[#FCA5A5] text-sm">
            {error}
          </div>
        )}

        {venues.length > 1 && (
          <div>
            <label htmlFor="admin-api-keys-venue" className="block text-xs text-[#BDD0E2] mb-1">Target Venue</label>
            <select
              id="admin-api-keys-venue"
              value={targetVenueId}
              onChange={(e) => setTargetVenueId(e.target.value)}
              className="cmd-input w-full text-sm"
            >
              {venues.map((v) => (
                <option key={v.id} value={v.id}>{v.name}</option>
              ))}
            </select>
          </div>
        )}

        <p className="text-sm text-[#BDD0E2]">
          API Keys Allow External Systems To Access Scoped Commander Data. Keep Your Keys Secure.
        </p>

        {newFullKey && (
          <div className="p-3 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg">
            <p className="text-sm text-[#F2F7FF] font-medium mb-1">
              Copy Your New API Key Now. It Will Not Be Shown Again.
            </p>
            <code className="text-xs text-white font-mono break-all">{newFullKey.key}</code>
          </div>
        )}

        {/* Create New Key */}
        <div className="p-3 rounded-xl bg-[#040D18] border border-[#445E77] space-y-3">
          <div className="flex gap-2">
            <input
              type="text"
              aria-label="API Key Name"
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              placeholder="Key Name (POS System, Display Sync)"
              className="cmd-input flex-1 text-sm"
            />
            <SatinButton
              variant="primary"
              size="sm"
              onClick={handleCreateKey}
              disabled={!newKeyName.trim() || !targetVenueId || creating}
              className="px-4 py-2 flex items-center gap-2 text-sm"
            >
              {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              Create
            </SatinButton>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="admin-api-keys-rate-limit" className="block text-xs text-[#BDD0E2] mb-1">Rate Limit (Req/Min)</label>
              <input
                id="admin-api-keys-rate-limit"
                type="number"
                min={10}
                max={10000}
                value={rateLimit}
                onChange={(e) => setRateLimit(e.target.value)}
                className="cmd-input w-full text-xs py-1.5"
              />
            </div>
            <div>
              <label htmlFor="admin-api-keys-expiry" className="block text-xs text-[#BDD0E2] mb-1">Expiration Date (Optional)</label>
              <input
                id="admin-api-keys-expiry"
                type="date"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="cmd-input w-full text-xs py-1.5"
              />
            </div>
          </div>

          <div>
            <span className="block text-xs text-[#BDD0E2] mb-1.5">Scoped Permissions</span>
            <div className="flex flex-wrap gap-1.5">
              {API_KEY_PERMISSIONS.map((perm) => {
                const active = selectedPerms.includes(perm.id);
                return (
                  <SatinChip
                    key={perm.id}
                    selected={active}
                    onClick={() => togglePerm(perm.id)}
                    className="px-2.5 py-1 text-xs font-medium"
                  >
                    {perm.label}
                  </SatinChip>
                );
              })}
            </div>
          </div>
        </div>

        {/* Keys List */}
        {loading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="w-6 h-6 animate-spin text-[#BDD0E2]" />
          </div>
        ) : apiKeys.length === 0 ? (
          <div className="text-center py-8 text-[#BDD0E2]">
            <Key className="w-12 h-12 mx-auto mb-3 opacity-50" />
            <p>No API Keys Yet</p>
          </div>
        ) : (
          <div className="space-y-2 max-h-60 overflow-y-auto">
            {apiKeys.map((key) => (
              <div key={key.id} className="flex items-center justify-between p-3 bg-[#132A42] rounded-lg">
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-white truncate">{key.name}</p>
                  <div className="flex items-center gap-2 mt-1 flex-wrap">
                    <code className="text-xs text-[#BDD0E2] font-mono">{keyDisplay(key)}</code>
                    {key.rate_limit && (
                      <span className="text-xs text-[#9FB3C8]">{key.rate_limit}/min</span>
                    )}
                    {getFullKey(key) && (
                      <button
                        type="button"
                        onClick={() => setShowKey((prev) => ({ ...prev, [key.id]: !prev[key.id] }))}
                        aria-label="Toggle Key Visibility"
                        className="text-[#BDD0E2] hover:text-white"
                      >
                        {showKey[key.id] ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 ml-2">
                  {getFullKey(key) && (
                    <button
                      type="button"
                      onClick={() => handleCopyKey(key)}
                      aria-label="Copy API Key"
                      className="p-2 text-[#BDD0E2] hover:text-white rounded"
                    >
                      {copiedKey === key.id ? <Check className="w-4 h-4 text-[#F2F7FF]" /> : <Copy className="w-4 h-4" />}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleDeleteKey(key)}
                    aria-label="Revoke API Key"
                    className="p-2 text-[#BDD0E2] hover:text-[#EF4444] rounded"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </SatinDialog>
  );
}

// Venue Settings Modal (P0 #2: loading + error guard disables Save until loaded)
function VenueSettingsModal({ isOpen, onClose, venue, onSave, onSuccess }) {
  const [settings, setSettings] = useState({
    auto_comp_rate: 0,
    sms_notifications_enabled: true,
    max_waitlist_size: 50,
    call_timeout_minutes: 5,
    default_wait_time_per_player: 15,
    show_player_names_on_display: true,
    auto_refresh_interval: 30,
  });
  const [loadingSettings, setLoadingSettings] = useState(true);
  const [loadedOk, setLoadedOk] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const savingRef = useRef(false);

  useEffect(() => {
    if (!isOpen || !venue) return undefined;
    let cancelled = false;
    setLoadingSettings(true);
    setLoadedOk(false);
    setError(null);
    (async () => {
      try {
        const res = await commanderFetch(`/api/commander/admin/venues/${venue.id}/settings`);
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok || !data.success) {
          setError(typeof data?.error === 'string' ? data.error : 'Failed To Load Venue Settings');
          setLoadingSettings(false);
          return;
        }
        const s = asObject(apiData(data).settings);
        setSettings({
          auto_comp_rate: s.auto_comp_rate ?? 0,
          sms_notifications_enabled: s.sms_notifications_enabled ?? true,
          max_waitlist_size: s.max_waitlist_size ?? 50,
          call_timeout_minutes: s.call_timeout_minutes ?? 5,
          default_wait_time_per_player: s.default_wait_time_per_player ?? 15,
          show_player_names_on_display: s.show_player_names_on_display ?? true,
          auto_refresh_interval: s.auto_refresh_interval ?? 30,
        });
        setLoadedOk(true);
      } catch {
        if (!cancelled) setError('Failed To Load Venue Settings');
      } finally {
        if (!cancelled) setLoadingSettings(false);
      }
    })();
    return () => { cancelled = true; };
  }, [isOpen, venue]);

  async function handleSave() {
    if (!loadedOk || saving || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const res = await commanderFetch(`/api/commander/admin/venues/${venue.id}/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        onSave?.({ ...venue, ...asObject(apiData(data).settings) });
        onSuccess?.();
        onClose();
      } else {
        setError(typeof data?.error === 'string' ? data.error : (data?.error?.message || 'Failed To Save Venue Settings.'));
      }
    } catch {
      setError('Failed To Save Venue Settings. Please Try Again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  if (!isOpen || !venue) return null;

  return (
    <SatinDialog
      id="admin-venue-settings"
      open
      onDismiss={() => { if (!saving) onClose(); }}
      disableEscape={saving}
      labelledBy="admin-venue-settings-title"
      sheetClassName="cmd-corner-lights w-full max-w-lg p-0"
    >
      <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
        <h3 id="admin-venue-settings-title" className="text-lg font-semibold text-white">{venue.name} Settings</h3>
        <SatinButton variant="ghost" size="sm" disabled={saving} onClick={onClose} aria-label="Close Settings" className="min-h-[44px] sm:min-h-[40px] min-w-[40px] p-2">
          <X className="w-5 h-5 text-[#BDD0E2]" />
        </SatinButton>
      </div>

      <div className="p-4 space-y-4 max-h-[60vh] overflow-y-auto">
        {error && (
          <div className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/20 rounded-lg text-[#FCA5A5] text-sm">
            {error}
          </div>
        )}

        {loadingSettings ? (
          <div className="py-10 flex justify-center">
            <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
          </div>
        ) : !loadedOk ? (
          <p className="text-sm text-[#BDD0E2] text-center py-6">
            Settings Could Not Be Loaded. Close And Try Again Before Saving.
          </p>
        ) : (
          <>
            <div>
              <label htmlFor="admin-venue-comp-rate" className="block text-sm font-medium text-[#A9BDD1] mb-2">Comp Rate ($/Hr)</label>
              <input
                id="admin-venue-comp-rate"
                type="number"
                step="0.25"
                min={0}
                max={100}
                value={settings.auto_comp_rate}
                onChange={(e) => setSettings((prev) => ({ ...prev, auto_comp_rate: parseFloat(e.target.value) || 0 }))}
                className="cmd-input w-full"
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium text-white">Auto Text Notifications</p>
                <p className="text-sm text-[#BDD0E2]">Send Automatic SMS To Players When Called</p>
              </div>
              <label className="relative inline-flex cursor-pointer">
                <input
                  type="checkbox"
                  aria-label="Auto Text Notifications"
                  checked={settings.sms_notifications_enabled}
                  onChange={(e) => setSettings((prev) => ({ ...prev, sms_notifications_enabled: e.target.checked }))}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-[#132A42] peer-focus:ring-2 peer-focus:ring-[#1054AE] rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[#0C55C0]" />
              </label>
            </div>

            <div className="pt-3 border-t border-[#445E77]">
              <p className="font-medium text-white mb-3">Waitlist Settings</p>
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label htmlFor="admin-venue-max-waitlist" className="text-sm text-[#BDD0E2]">Max Waitlist Size</label>
                  <input
                    id="admin-venue-max-waitlist"
                    type="number"
                    min={5}
                    max={500}
                    value={settings.max_waitlist_size}
                    onChange={(e) => setSettings((prev) => ({ ...prev, max_waitlist_size: parseInt(e.target.value, 10) || 5 }))}
                    className="cmd-input w-20 h-8 px-3 text-sm"
                  />
                </div>
                <div className="flex items-center justify-between">
                  <label htmlFor="admin-venue-call-timeout" className="text-sm text-[#BDD0E2]">Call Timeout (Minutes)</label>
                  <input
                    id="admin-venue-call-timeout"
                    type="number"
                    min={1}
                    max={60}
                    value={settings.call_timeout_minutes}
                    onChange={(e) => setSettings((prev) => ({ ...prev, call_timeout_minutes: parseInt(e.target.value, 10) || 1 }))}
                    className="cmd-input w-20 h-8 px-3 text-sm"
                  />
                </div>
                <div className="flex items-center justify-between">
                  <label htmlFor="admin-venue-wait-per-player" className="text-sm text-[#BDD0E2]">Default Wait Per Player (Minutes)</label>
                  <input
                    id="admin-venue-wait-per-player"
                    type="number"
                    min={1}
                    max={120}
                    value={settings.default_wait_time_per_player}
                    onChange={(e) => setSettings((prev) => ({ ...prev, default_wait_time_per_player: parseInt(e.target.value, 10) || 1 }))}
                    className="cmd-input w-20 h-8 px-3 text-sm"
                  />
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-[#445E77]">
              <p className="font-medium text-white mb-3">Display Settings</p>
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-[#BDD0E2]">Show Player Names On Display</span>
                  <label className="relative inline-flex cursor-pointer">
                    <input
                      type="checkbox"
                      aria-label="Show Player Names On Display"
                      checked={settings.show_player_names_on_display ?? true}
                      onChange={(e) => setSettings((prev) => ({ ...prev, show_player_names_on_display: e.target.checked }))}
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-[#132A42] peer-focus:ring-2 peer-focus:ring-[#1054AE] rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[#0C55C0]" />
                  </label>
                </div>
                <div className="flex items-center justify-between">
                  <label htmlFor="admin-venue-auto-refresh" className="text-sm text-[#BDD0E2]">Auto Refresh Interval (Seconds)</label>
                  <input
                    id="admin-venue-auto-refresh"
                    type="number"
                    min={5}
                    max={300}
                    value={settings.auto_refresh_interval}
                    onChange={(e) => setSettings((prev) => ({ ...prev, auto_refresh_interval: parseInt(e.target.value, 10) || 5 }))}
                    className="cmd-input w-20 h-8 px-3 text-sm"
                  />
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      <div className="p-4 border-t border-[#445E77]">
        <SatinButton
          variant="primary"
          onClick={handleSave}
          disabled={saving || !loadedOk}
          className="w-full h-11 flex items-center justify-center gap-2"
        >
          {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : <Check className="w-5 h-5" />}
          Save Settings
        </SatinButton>
      </div>
    </SatinDialog>
  );
}

const TABS = [
  { id: 'overview', label: 'Overview', icon: Building2 },
  { id: 'enterprise', label: 'Enterprise Command', icon: Layers },
  { id: 'anomaly', label: 'Anomaly Radar', icon: ShieldAlert },
  { id: 'exports', label: 'Data Exports', icon: Download },
  { id: 'audit', label: 'Audit Logs', icon: Shield },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function AdminDashboard() {
  const { requestConfirm, ConfirmDialog } = useConfirmAction();
  useEffect(() => { busEmit.sessionStart('commander-admin-index'); }, []);
  const router = useRouter();
  const [activeTab, setActiveTab] = useState('overview');
  const showOwnerStaffPin = router.query.setup === 'staff-pin';
  const [venues, setVenues] = useState([]);
  const [summary, setSummary] = useState({});
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);
  const [exports, setExports] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditPage, setAuditPage] = useState(1);
  const [auditHasMore, setAuditHasMore] = useState(false);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditFilters, setAuditFilters] = useState({ category: '', search: '', dateFrom: '', dateTo: '' });
  const [error, setError] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [selectedVenue, setSelectedVenue] = useState(null);
  const [detailVenue, setDetailVenue] = useState(null);
  const [switchingVenue, setSwitchingVenue] = useState(false);
  const [lockingAdmin, setLockingAdmin] = useState(false);
  const [showApiKeysModal, setShowApiKeysModal] = useState(false);
  const [showVenueSettingsModal, setShowVenueSettingsModal] = useState(false);
  const [settingsVenue, setSettingsVenue] = useState(null);
  const [activeStaffVenueId, setActiveStaffVenueId] = useState(null);
  const [activeStaffOwnsVenue, setActiveStaffOwnsVenue] = useState(false);
  const [telemetry, setTelemetry] = useState(null);
  const [telemetryLoading, setTelemetryLoading] = useState(false);

  const auditFiltersRef = useRef(auditFilters);
  useEffect(() => { auditFiltersRef.current = auditFilters; }, [auditFilters]);

  useEffect(() => {
    try {
      const s = JSON.parse(getStaffSession() || '{}');
      if (s.venue_id) setActiveStaffVenueId(s.venue_id);
      setActiveStaffOwnsVenue(s.role === 'owner');
    } catch { /* ignore */ }
  }, []);

  // The mount effect re-runs (and aborts the previous run) whenever `router`
  // or the selected venue changes identity, which happens right after
  // hydration. An aborted run must never write state: its body read rejects
  // with AbortError, and before 2026-12-11 that fell through `.json().catch`
  // as `{}` and painted "Failed To Load Venues (200)" over the run that
  // replaced it, hiding the whole Overview tab.
  const loadAdminData = useCallback(async (signal) => {
    const stale = () => Boolean(signal?.aborted);
    setIsLoading(true);
    setLoadError('');
    try {
      const token = getToken();
      if (!token && !getStaffSession()) {
        router.push('/commander/login');
        return;
      }

      const fetchOpts = signal ? { signal } : {};
      const venuesRes = await commanderFetch('/api/commander/admin/venues?summary=true', fetchOpts);
      const venuesData = await venuesRes.json().catch(() => ({}));
      if (stale()) return;
      if (!venuesRes.ok || !venuesData.success) {
        const msg = typeof venuesData?.error === 'string'
          ? venuesData.error
          : (venuesData?.error?.message || `Failed To Load Venues (${venuesRes.status})`);
        setLoadError(msg);
        return;
      }

      const d = apiData(venuesData);
      const loadedVenues = asArray(d.venues);
      setVenues(loadedVenues);
      setSummary(asObject(d.summary));
      setIsPlatformAdmin(Boolean(d.is_platform_admin));

      const exportVenueId = selectedVenue?.id || loadedVenues[0]?.id;
      const exportUrl = exportVenueId
        ? `/api/commander/exports?venue_id=${exportVenueId}`
        : '/api/commander/exports';
      const exportsRes = await commanderFetch(exportUrl, fetchOpts);
      if (stale()) return;
      if (exportsRes.ok) {
        const exportsData = await exportsRes.json().catch(() => ({}));
        if (stale()) return;
        setExports(asArray(exportsData.exports || apiData(exportsData).exports));
      }
    } catch (err) {
      if (err?.name === 'AbortError' || stale()) return;
      console.warn('Load error:', err);
      setLoadError('Failed To Load Admin Dashboard. Please Retry.');
    } finally {
      if (!stale()) setIsLoading(false);
    }
  }, [router, selectedVenue?.id]);

  const loadTelemetry = useCallback(async (signal) => {
    const stale = () => signal instanceof AbortSignal && signal.aborted;
    setTelemetryLoading(true);
    try {
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch('/api/commander/admin/telemetry', fetchOpts);
      if (stale()) return;
      if (!res.ok) {
        if (res.status === 403) setTelemetry(null);
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (stale()) return;
      if (json?.success) {
        setTelemetry(asObject(apiData(json)));
      }
    } catch (err) {
      if (err?.name !== 'AbortError' && !stale()) {
        console.warn('Telemetry load warning:', err?.message || err);
      }
    } finally {
      if (!stale()) setTelemetryLoading(false);
    }
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    loadAdminData(ctrl.signal);
    loadTelemetry(ctrl.signal);
    return () => ctrl.abort();
  }, [loadAdminData, loadTelemetry]);

  // Real-time cross-tab sync
  useCommanderSync(activeStaffVenueId, () => { loadAdminData(); loadTelemetry(); }, { entities: ['admin', 'venues', 'exports'] });

  const loadAuditLogs = useCallback(async (nextFilters = null, { page = 1, append = false } = {}) => {
    const activeFilters = nextFilters !== null ? nextFilters : auditFiltersRef.current;
    if (nextFilters !== null) {
      setAuditFilters(nextFilters);
    }
    setAuditLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('venue_id', selectedVenue?.id ? String(selectedVenue.id) : 'all');
      params.set('page', String(page));
      params.set('limit', '50');
      if (activeFilters.category) params.set('category', activeFilters.category);
      if (activeFilters.search) params.set('search', activeFilters.search);
      if (activeFilters.dateFrom) params.set('dateFrom', activeFilters.dateFrom);
      if (activeFilters.dateTo) params.set('dateTo', activeFilters.dateTo);
      if (activeFilters.action) params.set('action', activeFilters.action);
      if (activeFilters.staff_id) params.set('staff_id', activeFilters.staff_id);

      const body = await commanderFetchJSON(`/api/commander/admin/audit-logs?${params}`);
      if (body?.success) {
        const d = apiData(body);
        const rows = asArray(d.logs);
        setAuditLogs((prev) => (append ? [...prev, ...rows] : rows));
        setAuditTotal(Number(d.total) || rows.length);
        setAuditPage(page);
        setAuditHasMore(Boolean(d.has_more));
      } else {
        setError(typeof body?.error === 'string' ? body.error : 'Failed To Load Audit Logs');
      }
    } catch (err) {
      console.warn('Audit logs error:', err);
      setError('Failed To Load Audit Logs');
    } finally {
      setAuditLoading(false);
    }
  }, [selectedVenue?.id]);

  useEffect(() => {
    if (activeTab === 'audit') {
      loadAuditLogs(null, { page: 1, append: false });
    }
  }, [activeTab, selectedVenue?.id, loadAuditLogs]);

  // P0 #4 & #5: Support promotions export + rethrow errors so ExportManager doesn't clear form on failure
  const handleCreateExport = async (formData) => {
    setError(null);
    const venueId = selectedVenue?.id || venues[0]?.id;
    if (!venueId) {
      const err = new Error('Select A Venue Before Creating An Export.');
      setError(err.message);
      throw err;
    }

    const res = await commanderFetch('/api/commander/exports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venue_id: venueId,
        ...formData,
      }),
    });
    const data = await res.json().catch(() => ({}));

    // Handle promotions export gracefully if server route rejects promotions type
    if (!res.ok && formData?.export_type === 'promotions') {
      const promoRes = await commanderFetch(`/api/commander/promotions?venue_id=${venueId}`);
      const promoJson = await promoRes.json().catch(() => ({}));
      const promoRows = asArray(apiData(promoJson).promotions || promoJson.promotions);
      const format = formData.format === 'json' ? 'json' : 'csv';
      let content = '';
      if (format === 'json') {
        content = JSON.stringify(promoRows, null, 2);
      } else {
        const { csvSafeCell } = await import('../../../src/lib/commander/csvSafe');
        const headers = ['ID', 'Name', 'Type', 'Status', 'Prize', 'Start Date', 'End Date'];
        const lines = [headers.map(csvSafeCell).join(',')];
        for (const p of promoRows) {
          lines.push([
            csvSafeCell(p.id),
            csvSafeCell(p.name || p.title),
            csvSafeCell(p.promotion_type || p.type),
            csvSafeCell(p.status),
            csvSafeCell(p.prize_value ?? p.prize_amount ?? ''),
            csvSafeCell(p.start_date || p.starts_at || ''),
            csvSafeCell(p.end_date || p.ends_at || ''),
          ].join(','));
        }
        content = lines.join('\n');
      }
      const mime = format === 'json' ? 'application/json' : 'text/csv;charset=utf-8';
      const dataUrl = `data:${mime};charset=utf-8,${encodeURIComponent(content)}`;
      const localJob = {
        id: `local-promo-${Date.now()}`,
        export_type: 'promotions',
        format,
        status: 'completed',
        row_count: promoRows.length,
        created_at: new Date().toISOString(),
        file_url: dataUrl,
      };
      setExports((prev) => [localJob, ...prev]);
      return localJob;
    }

    if (!res.ok || !data.export) {
      const errMsg = typeof data?.error === 'string'
        ? data.error
        : (data?.error?.message || `Failed To Create Export (${res.status})`);
      setError(errMsg);
      throw new Error(errMsg);
    }

    setExports((prev) => [data.export, ...prev]);
    broadcastChange('exports');
    return data.export;
  };

  const handleDownloadExport = async (exportJob) => {
    if (!exportJob) return;
    const fallbackName = `${exportJob.export_type || 'commander'}_export.${exportJob.format || 'csv'}`;

    // Local client-generated fallback (e.g. Promotions export) carries a data: URL
    if (exportJob.file_url) {
      const link = document.createElement('a');
      link.href = exportJob.file_url;
      link.download = fallbackName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }

    const downloadUrl =
      exportJob.download_url ||
      (exportJob.id ? `/api/commander/exports/${encodeURIComponent(exportJob.id)}/download` : null);
    if (!downloadUrl) return;

    try {
      setError(null);
      const res = await commanderFetch(downloadUrl);
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        const msg = typeof errJson?.error === 'string'
          ? errJson.error
          : (errJson?.error?.message || `Failed To Download Export (${res.status})`);
        setError(msg);
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get('content-disposition') || '';
      const nameMatch = /filename="?([^";]+)"?/i.exec(cd);
      const filename = nameMatch ? nameMatch[1] : fallbackName;

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      }, 1000);
    } catch {
      setError('Failed To Download Export');
    }
  };

  const handleExportAuditCsv = async () => {
    const headers = ['Timestamp', 'Venue ID', 'Action', 'Category', 'Actor', 'Target Type', 'Target ID', 'Status'];
    const lines = [headers.map(csvSafeCell).join(',')];
    for (const log of auditLogs) {
      lines.push([
        csvSafeCell(log.created_at),
        csvSafeCell(log.venue_id),
        csvSafeCell(log.action),
        csvSafeCell(log.action_category || log.category),
        csvSafeCell(log.actor_name || log.staff_name || log.actor_type || 'System'),
        csvSafeCell(log.target_type),
        csvSafeCell(log.target_id),
        csvSafeCell(log.status || 'success'),
      ].join(','));
    }
    const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `commander-audit-logs-${selectedVenue?.id || 'all'}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Lock Admin button wired to POST /api/commander/admin/pin-logout
  const handleLockAdmin = async () => {
    if (lockingAdmin) return;
    setLockingAdmin(true);
    try {
      await commanderFetch('/api/commander/admin/pin-logout', {
        method: 'POST',
        credentials: 'include',
      });
    } catch { /* ignore */ }
    router.replace('/commander/dashboard');
  };

  // Switch active venue cleanly through signed session mint
  const handleSwitchActiveVenue = async (venue) => {
    if (!venue?.id || switchingVenue) return;
    setSwitchingVenue(true);
    setError(null);
    try {
      const token = await currentAccessToken();
      const result = await mintStaffSession(token, { preferredVenueId: venue.id });
      if (result.ok) {
        router.push('/commander/dashboard');
      } else {
        setError(result.error || 'Could Not Switch Active Venue');
      }
    } catch {
      setError('Could Not Switch Active Venue');
    } finally {
      setSwitchingVenue(false);
    }
  };

  const handleVenueSelect = (venue) => {
    setSelectedVenue((prev) => (prev?.id === venue?.id ? null : venue));
  };

  const handleConfigureVenue = (venue) => {
    setDetailVenue(null);
    setSettingsVenue(venue);
    setShowVenueSettingsModal(true);
  };

  const handleVenueSettingsSaved = (updatedVenue) => {
    setVenues((prev) => prev.map((v) => (v.id === updatedVenue.id ? { ...v, ...updatedVenue } : v)));
  };

  return (
    <CommanderLayout title="Admin Dashboard | Commander" backHref="/commander/dashboard">
      <SEOHead
        title="Commander - Admin"
        description="Club Commander Admin Dashboard."
        noindex={true}
      />

      <div className="cmd-page font-sans">
        {/* Tabs + Admin Controls */}
        <div className="border-b border-[#445E77] bg-[#0F1D32]">
          <div className="max-w-7xl mx-auto px-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2 py-2">
              {TABS.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    type="button"
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`flex items-center gap-2 px-4 py-3 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
                      isActive
                        ? 'border-[#1054AE] text-[#F2F7FF]'
                        : 'border-transparent text-[#BDD0E2] hover:text-white'
                    }`}
                  >
                    <Icon size={18} />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 py-2">
              <Link
                href="/commander/enterprise"
                className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 transition-colors"
              >
                <Layers className="w-3.5 h-3.5" />
                Enterprise HQ
              </Link>
              <Link
                href="/commander/reports/loss-prevention"
                className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 transition-colors"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                Loss Prevention
              </Link>
              {activeStaffOwnsVenue && (
                <Link className="sd-button" href="/commander/admin?setup=staff-pin" shallow>Set Up Staff PIN</Link>
              )}
              {isPlatformAdmin && (
                <>
                  <Link
                    href="/commander/admin/leads"
                    className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 transition-colors"
                  >
                    <Users className="w-3.5 h-3.5" />
                    Leads
                  </Link>
                  <Link
                    href="/commander/admin/pilots"
                    className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 transition-colors"
                  >
                    <Target className="w-3.5 h-3.5" />
                    Pilots
                  </Link>
                </>
              )}
              <SatinButton
                variant="danger"
                size="sm"
                onClick={handleLockAdmin}
                disabled={lockingAdmin}
                className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
              >
                <Lock className="w-3.5 h-3.5" />
                {lockingAdmin ? 'Locking...' : 'Lock Admin'}
              </SatinButton>
            </div>
          </div>
        </div>

        {/* Content */}
        <div className="max-w-7xl mx-auto px-4 py-6">
          {showOwnerStaffPin ? (
            <>
              <Link className="sd-button" href="/commander/admin" shallow>Back To Commander Admin</Link>
              <OwnerStaffPinForm />
            </>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => loadAdminData()} />
          ) : (
            <>
              {error && (
                <div className="mb-4 p-3 bg-[#EF4444]/10 border border-[#EF4444]/20 rounded-lg text-[#FCA5A5] text-sm flex items-center justify-between">
                  <span>{error}</span>
                  <button type="button" onClick={() => setError(null)} className="text-[#FCA5A5] hover:underline text-xs ml-3">
                    Dismiss
                  </button>
                </div>
              )}

              {activeTab === 'overview' && (
                <div className="space-y-6">
                  {/* First-Party Live Ops Telemetry Card */}
                  {telemetry && (
                    <section
                      aria-label="First-Party Live Ops Telemetry"
                      className="rounded-xl bg-[#0A1829] border border-[#445E77] p-5 space-y-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5">
                          <div className="w-9 h-9 rounded-lg bg-[#132240] border border-[#1E3A5F] flex items-center justify-center">
                            <Activity className="w-5 h-5 text-[#F2F7FF]" />
                          </div>
                          <div>
                            <h2 className="text-base font-bold text-white">First-Party Live Ops Telemetry</h2>
                            <p className="text-xs text-[#9FB3C8]">
                              Direct PostgreSQL Fleet, Room, And Audit Health ({Number(telemetry.window_hours || 24)}H Window)
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold">
                            <ShieldCheck className="w-3.5 h-3.5" />
                            Zero-External-SDK Compliance
                          </span>
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            onClick={() => loadTelemetry()}
                            disabled={telemetryLoading}
                            className="px-3 py-1.5 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${telemetryLoading ? 'animate-spin' : ''}`} />
                            Refresh Telemetry
                          </SatinButton>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                        <CommanderMetricCard
                          className="p-3.5 text-xl"
                          label="System Health Score"
                          value={<>{Number(telemetry.system_health_score ?? 100)} / 100</>}
                          color={Number(telemetry.system_health_score ?? 100) >= 85
                                  ? '#1054AE'
                                  : Number(telemetry.system_health_score ?? 100) >= 60
                                    ? '#1054AE'
                                    : '#EF4444'}
                          labelFirst
                          footer={<span className="text-xs font-bold px-2 py-0.5 rounded-full bg-[#132240] text-[#F2F7FF]">{telemetry.health_status || 'Healthy'}</span>}
                        />

                        <CommanderMetricCard
                          className="p-3.5 text-xl"
                          label="Active Rooms"
                          value={<>{Number(telemetry.open_rooms || 0)} / {Number(telemetry.active_venues || 0)}</>}
                          color="#1054AE"
                          labelFirst
                          footer={<span className="text-xs font-semibold text-[#F2F7FF]">{Number(telemetry.fleet_uptime_pct ?? 100)}% Fleet Uptime</span>}
                        />

                        <CommanderMetricCard
                          className="p-3.5 text-xl"
                          label="Audit Throughput"
                          value={Number(telemetry.audit_event_count || 0).toLocaleString()}
                          labelFirst
                          footer={<span className="text-xs font-semibold text-[#A9BDD1]">Events Logged</span>}
                        />

                        <CommanderMetricCard
                          className="p-3.5 text-xl"
                          label="Errors & Security Events"
                          value={Number(telemetry.error_event_count || 0)}
                          color={Number(telemetry.error_event_count || 0) > 0 ? '#EF4444' : '#1054AE'}
                          labelFirst
                          footer={<span className="text-xs font-semibold text-[#A9BDD1]">{Number(telemetry.security_event_count || 0)} Security Alerts</span>}
                        />
                      </div>
                    </section>
                  )}

                  <MultiVenueDashboard
                    venues={venues}
                    summary={summary}
                    isLoading={isLoading}
                    onVenueSelect={handleVenueSelect}
                    onViewDetails={(venue) => setDetailVenue(venue)}
                  />
                </div>
              )}

              {activeTab === 'enterprise' && (
                <EnterpriseGroupDashboardPanel
                  switchingVenue={switchingVenue}
                  onSwitchVenue={handleSwitchActiveVenue}
                  onViewDetails={(prop) => {
                    const match = venues.find((v) => String(v.id) === String(prop.venue_id));
                    if (match) setDetailVenue(match);
                  }}
                />
              )}

              {activeTab === 'anomaly' && (
                <div className="space-y-4">
                  {venues.length > 1 && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#0A1829] border border-[#445E77] p-4">
                      <div>
                        <p className="text-sm font-semibold text-[#F2F7FF]">Active Property Scope</p>
                        <p className="text-xs text-[#BDD0E2]">Select A Property To Inspect Floor And Cage Anomalies</p>
                      </div>
                      <select
                        value={selectedVenue?.id || activeStaffVenueId || venues[0]?.id || ''}
                        onChange={(e) => {
                          const match = venues.find((v) => String(v.id) === e.target.value);
                          setSelectedVenue(match || null);
                        }}
                        aria-label="Select Property For Anomaly Radar"
                        className="cmd-input text-sm"
                      >
                        {venues.map((v) => (
                          <option key={v.id} value={v.id}>{v.name}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  <AnomalyRadarPanel
                    venueId={selectedVenue?.id || activeStaffVenueId || venues[0]?.id || null}
                    defaultExpanded={true}
                  />
                </div>
              )}

              {activeTab === 'exports' && (
                <ExportManager
                  exports={exports}
                  isLoading={isLoading}
                  onCreateExport={handleCreateExport}
                  onDownload={handleDownloadExport}
                />
              )}

              {activeTab === 'audit' && (
                <div>
                  <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
                    {venues.length > 1 ? (
                      <div>
                        <label className="block text-sm text-[#BDD0E2] mb-1.5">Select Venue</label>
                        <select
                          value={selectedVenue?.id || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (!val) {
                              setSelectedVenue(null);
                              return;
                            }
                            const v = venues.find((item) => String(item.id) === val);
                            setSelectedVenue(v || null);
                          }}
                          className="cmd-input text-sm"
                        >
                          <option value="">All Authorized Venues</option>
                          {venues.map((v) => (
                            <option key={v.id} value={v.id}>{v.name}</option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <div />
                    )}

                    <div className="flex items-center gap-2">
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        onClick={() => loadAuditLogs(null, { page: 1, append: false })}
                        disabled={auditLoading}
                        className="px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${auditLoading ? 'animate-spin' : ''}`} />
                        Refresh
                      </SatinButton>
                      <SatinButton
                        variant="primary"
                        size="sm"
                        onClick={handleExportAuditCsv}
                        disabled={auditLogs.length === 0}
                        className="px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Export Filtered CSV
                      </SatinButton>
                    </div>
                  </div>

                  <AuditLogViewer
                    logs={auditLogs}
                    total={auditTotal || auditLogs.length}
                    isLoading={auditLoading && auditPage === 1}
                    hasMore={auditHasMore}
                    onFilterChange={(filters) => loadAuditLogs(filters, { page: 1, append: false })}
                    onLoadMore={() => loadAuditLogs(null, { page: auditPage + 1, append: true })}
                  />
                </div>
              )}

              {activeTab === 'settings' && (
                <div className="space-y-6">
                  <div className="cmd-panel p-6">
                    <h3 className="text-lg font-semibold text-white mb-2">API Keys</h3>
                    <p className="text-[#BDD0E2] text-sm mb-4">
                      Create Scoped API Keys For External Integrations Like POS Systems, Player Tracking Software, Or Custom Displays.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowApiKeysModal(true)}
                      disabled={venues.length === 0}
                      className="cmd-btn cmd-btn-primary flex items-center gap-2 disabled:opacity-50"
                    >
                      <Key size={16} />
                      Manage API Keys
                    </button>
                  </div>

                  <div className="cmd-panel p-6">
                    <h3 className="text-lg font-semibold text-white mb-2">Venue Settings</h3>
                    <p className="text-[#BDD0E2] text-sm mb-4">
                      Configure Venue-Specific Settings Like Comp Rates, Notification Preferences, And Display Options.
                    </p>
                    <div className="space-y-3">
                      {venues.map((venue) => (
                        <div
                          key={venue.id}
                          className="flex items-center justify-between p-3 rounded-lg bg-[#132A42]"
                        >
                          <div className="flex items-center gap-3">
                            <Building2 size={20} className="text-[#BDD0E2]" />
                            <div>
                              <span className="text-white font-medium">{venue.name}</span>
                              {venue.city && (
                                <p className="text-xs text-[#9FB3C8]">{venue.city}, {venue.state}</p>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleConfigureVenue(venue)}
                            className="text-[#F2F7FF] text-sm font-medium hover:underline"
                          >
                            Configure
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Venue Detail Quick Actions Modal (wired from MultiVenueDashboard "View Details >") */}
      {detailVenue && (
        <SatinDialog
          id="admin-venue-detail"
          open
          onDismiss={() => { if (!switchingVenue) setDetailVenue(null); }}
          disableEscape={switchingVenue}
          labelledBy="admin-venue-detail-title"
          sheetClassName="w-full max-w-md p-6 space-y-5"
        >
          <div className="flex items-start justify-between">
            <div>
              <h3 id="admin-venue-detail-title" className="text-lg font-bold text-white">{detailVenue.name}</h3>
              <p className="text-xs text-[#BDD0E2]">
                {[detailVenue.city, detailVenue.state].filter(Boolean).join(', ') || `Venue #${detailVenue.id}`}
              </p>
            </div>
            <SatinButton variant="ghost" size="sm" disabled={switchingVenue} onClick={() => setDetailVenue(null)} aria-label="Close Venue Details" className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-1">
              <X className="w-5 h-5" />
            </SatinButton>
          </div>

          <div className="grid grid-cols-2 gap-3 text-center">
            <div className="p-3 rounded-lg bg-[#132A42]">
              <p className="text-xl font-bold text-white">{detailVenue.stats?.active_games ?? 0}</p>
              <p className="text-xs text-[#BDD0E2]">Active Games</p>
            </div>
            <div className="p-3 rounded-lg bg-[#132A42]">
              <p className="text-xl font-bold text-white">{detailVenue.stats?.waitlist_count ?? 0}</p>
              <p className="text-xs text-[#BDD0E2]">Waitlist</p>
            </div>
            <div className="p-3 rounded-lg bg-[#132A42]">
              <p className="text-xl font-bold text-[#F2F7FF]">
                ${(detailVenue.stats?.today?.buyin ?? 0).toLocaleString()}
              </p>
              <p className="text-xs text-[#BDD0E2]">Today Buy-Ins</p>
            </div>
            <div className="p-3 rounded-lg bg-[#132A42]">
              <p className="text-xl font-bold text-[#F2F7FF]">
                {detailVenue.stats?.week?.sessions ?? 0}
              </p>
              <p className="text-xs text-[#BDD0E2]">7-Day Sessions</p>
            </div>
          </div>

          <div className="space-y-2">
            <SatinButton
              variant="primary"
              size="md"
              disabled={switchingVenue}
              onClick={() => handleSwitchActiveVenue(detailVenue)}
              className="w-full py-2.5 text-sm font-semibold flex items-center justify-center gap-2"
            >
              <ArrowRightLeft className="w-4 h-4" />
              {switchingVenue ? 'Switching...' : 'Switch Active Venue'}
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="md"
              onClick={() => handleConfigureVenue(detailVenue)}
              className="w-full py-2.5 text-sm font-medium"
            >
              Configure Venue Settings
            </SatinButton>
            <SatinButton
              variant="ghost"
              size="md"
              onClick={() => {
                setSelectedVenue(detailVenue);
                setDetailVenue(null);
                setActiveTab('audit');
              }}
              className="w-full py-2.5 text-sm font-medium"
            >
              View Venue Audit Logs
            </SatinButton>
          </div>
        </SatinDialog>
      )}

      {/* Modals */}
      <ApiKeysModal
        isOpen={showApiKeysModal}
        onClose={() => setShowApiKeysModal(false)}
        venues={venues}
        initialVenueId={selectedVenue?.id || venues[0]?.id}
        requestConfirm={requestConfirm}
        onSuccess={() => broadcastChange('admin')}
      />

      <VenueSettingsModal
        isOpen={showVenueSettingsModal}
        onClose={() => {
          setShowVenueSettingsModal(false);
          setSettingsVenue(null);
        }}
        venue={settingsVenue}
        onSave={handleVenueSettingsSaved}
        onSuccess={() => broadcastChange('venues')}
      />

      <ConfirmDialog />
    </CommanderLayout>
  );
}
