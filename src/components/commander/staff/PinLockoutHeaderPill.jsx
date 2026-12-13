/**
 * Live Manager PIN Lockout Alert Indicator Pill
 *
 * Mounted lazily (ssr: false) from CommanderLayout for owner/manager/admin
 * roles on staff screens other than /commander/staff (where PinLockoutBanner
 * renders the full management panel).
 *
 * Checks GET /api/commander/staff/pin-lockouts on mount and whenever 'staff'
 * changes arrive via useCommanderSync. Fails silently on non-200 responses.
 */
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { Shield } from 'lucide-react';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { overrideSessionHeader } from '@smarter-poker/commander-shared/lib/commander/staffOverride';
import { readAccessToken } from '../../../lib/commander/staffSession';

export default function PinLockoutHeaderPill({ venueId }) {
  const router = useRouter();
  const [activeCount, setActiveCount] = useState(0);

  const fetchLockoutCount = useCallback(async (signal) => {
    if (!venueId) {
      setActiveCount(0);
      return;
    }
    try {
      const headers = {};
      const rawStaff = overrideSessionHeader() || localStorage.getItem('commander_staff');
      if (rawStaff) headers['x-staff-session'] = rawStaff;
      const token = readAccessToken();
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch('/api/commander/staff/pin-lockouts', {
        headers,
        ...(signal ? { signal } : {}),
      });
      if (!res?.ok) return;
      const json = await res.json().catch(() => null);
      if (!json?.success) return;
      const payload = json.data || {};
      const count = Array.isArray(payload.lockouts)
        ? payload.lockouts.length
        : (Number(payload.active_count ?? payload.count ?? 0) || 0);
      setActiveCount(count);
    } catch {
      /* fail silent on abort, offline, or non-200 */
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) {
      setActiveCount(0);
      return undefined;
    }
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    fetchLockoutCount(ctrl?.signal);
    return () => {
      try { ctrl?.abort(); } catch { /* ignore */ }
    };
  }, [venueId, fetchLockoutCount]);

  useCommanderSync(
    venueId || null,
    () => { fetchLockoutCount(); },
    { entities: ['staff'] },
  );

  if (activeCount <= 0) return null;

  return (
    <div
      className="cmd-lockout-pill-bar"
      role="status"
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', margin: '6px 16px 0' }}
    >
      <a
        href="/commander/staff"
        className="cmd-lockout-pill"
        data-testid="cmd-pin-lockout-pill"
        onClick={(e) => {
          e.preventDefault();
          router.push('/commander/staff');
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          minHeight: 36,
          padding: '4px 12px',
          borderRadius: 999,
          background: 'rgba(239, 68, 68, 0.16)',
          border: '1px solid rgba(239, 68, 68, 0.5)',
          color: '#FCA5A5',
          fontSize: 12,
          fontWeight: 700,
          textDecoration: 'none',
          cursor: 'pointer',
        }}
      >
        <Shield size={14} aria-hidden="true" />
        <span>PIN Lockouts ({activeCount})</span>
      </a>
    </div>
  );
}
