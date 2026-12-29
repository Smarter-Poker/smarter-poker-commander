/**
 * Surveillance DVR / NVR NTP Timecode Bookmarking & VMS Clip Pull-Sheet Panel (#20 / P9-09)
 *
 * Expandable SatinPanel (zero raw <button>, zero native dialog tags) wired to:
 *  - GET  /api/commander/surveillance/bookmarks
 *  - GET  /api/commander/surveillance/bookmarks?format=csv
 *  - POST /api/commander/surveillance/bookmarks
 *  - Unified NvrCameraBookmarkLink (T-30s) & 1-tap timecode copy action on each row
 */
import { useState, useEffect, useCallback } from 'react';
import { Video, ChevronDown, ChevronUp, Download, Copy, Check, PlusCircle, RefreshCw } from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import NvrCameraBookmarkLink from '../shared/NvrCameraBookmarkLink';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { buildDisputeSurveillanceBookmark } from '../../../lib/commander/surveillanceBookmark';
import { copyText } from '../../../lib/commander/copyText';

const EVENT_TYPES = [
  { value: 'hand_dispute', label: 'Hand Dispute' },
  { value: 'security_incident', label: 'Security Incident' },
  { value: 'large_cash_count', label: 'Large Cash Count' },
  { value: 'payout_verification', label: 'Payout Verification' },
  { value: 'chip_fill_custody', label: 'Chip Fill Custody' },
  { value: 'manual_tag', label: 'Manual Tag' },
];

export default function SurveillanceBookmarksPanel({ venueId, onNotify }) {
  const [expanded, setExpanded] = useState(false);
  const [bookmarks, setBookmarks] = useState([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [eventType, setEventType] = useState('hand_dispute');
  const [severity, setSeverity] = useState('medium');
  const [tableNumber, setTableNumber] = useState('');
  const [cageWindow, setCageWindow] = useState('');
  const [vmsProvider, setVmsProvider] = useState('unifi_protect');
  const [notes, setNotes] = useState('');
  const [statusMsg, setStatusMsg] = useState(null);
  const [copiedId, setCopiedId] = useState(null);

  const report = useCallback((type, text) => {
    setStatusMsg({ type, text });
    if (typeof onNotify === 'function') onNotify({ type, text });
  }, [onNotify]);

  const loadBookmarks = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/surveillance/bookmarks?venue_id=${encodeURIComponent(venueId)}&limit=50`);
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setBookmarks(asArray(apiData(json).bookmarks));
      }
    } catch {
      report('error', 'Could Not Load Surveillance NVR Bookmarks');
    } finally {
      setLoading(false);
    }
  }, [venueId, report]);

  useEffect(() => {
    if (expanded && venueId) loadBookmarks();
  }, [expanded, venueId, loadBookmarks]);

  const handleCreateBookmark = async (e) => {
    e.preventDefault();
    if (!venueId || submitting) return;
    setSubmitting(true);
    try {
      const res = await commanderFetch('/api/commander/surveillance/bookmarks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          event_type: eventType,
          severity,
          table_number: tableNumber.trim() ? Number(tableNumber) : null,
          cage_window: cageWindow.trim() || null,
          vms_provider: vmsProvider,
          event_utc: new Date().toISOString(),
          client_ntp_offset_ms: 0,
          notes: notes.trim() || null,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || 'Could Not Save Surveillance Bookmark');
        return;
      }
      const created = apiData(json).bookmark;
      setNotes('');
      report('success', `Tagged NVR Timecode Bookmark On ${created?.camera_channel || 'Camera'}`);
      await loadBookmarks();
    } catch {
      report('error', 'Network Error Tagging Surveillance Bookmark');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportPullSheet = async () => {
    if (!venueId) return;
    try {
      const res = await commanderFetch(
        `/api/commander/surveillance/bookmarks?venue_id=${encodeURIComponent(venueId)}&format=csv`,
      );
      if (!res.ok) {
        report('error', 'Could Not Export VMS Pull-Sheet CSV');
        return;
      }
      const csv = await res.text();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `surveillance-vms-pull-sheet-${venueId}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      report('success', 'VMS Clip Pull-Sheet CSV Exported');
    } catch {
      report('error', 'Could Not Download VMS Pull-Sheet CSV');
    }
  };

  const handleCopyBookmark = async (bm, clipUrl) => {
    const payload = clipUrl || `${bm.camera_channel || 'CAM'} @ ${bm.event_utc || ''}`;
    const ok = await copyText(payload);
    if (ok) {
      setCopiedId(bm.id);
      setTimeout(() => {
        setCopiedId((cur) => (cur === bm.id ? null : cur));
      }, 2000);
    } else {
      report('error', 'Could Not Copy NVR Timecode Link');
    }
  };

  return (
    <SatinPanel depth="raised" data-testid="surveillance-bookmarks-panel" className="rounded-xl p-4 mb-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
            <Video className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-[#F2F7FF]">Surveillance DVR / NVR NTP Timecode Bookmarks &amp; VMS Pull-Sheet</h2>
            <p className="text-xs text-[#9FB3C8]">
              Tag Exact UTC Camera Timecodes For UniFi Protect, Verkada, Milestone, And Hikvision Review.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {expanded && (
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={handleExportPullSheet}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> Pull-Sheet CSV
            </SatinButton>
          )}
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            {expanded ? 'Hide NVR Desk' : 'Open NVR Bookmarks'}
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </SatinButton>
        </div>
      </div>

      {expanded && (
        <div className="pt-3 border-t border-[#1E3A5F] space-y-3">
          {statusMsg && (
            <div
              className={`px-3 py-2 rounded-lg text-xs font-semibold border ${
                statusMsg.type === 'error'
                  ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                  : 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              }`}
            >
              {statusMsg.text}
            </div>
          )}

          <div className="flex flex-wrap gap-1.5">
            {EVENT_TYPES.map((ev) => (
              <SatinChip
                key={ev.value}
                selected={eventType === ev.value}
                onClick={() => setEventType(ev.value)}
                className="px-2.5 py-1 text-xs font-semibold"
              >
                {ev.label}
              </SatinChip>
            ))}
          </div>

          <form onSubmit={handleCreateBookmark} className="grid grid-cols-1 sm:grid-cols-6 gap-2 items-end">
            <div>
              <label className="block text-xs text-[#BDD0E2] mb-1">Table #</label>
              <input
                type="number"
                min="1"
                value={tableNumber}
                onChange={(e) => setTableNumber(e.target.value)}
                placeholder="E.g. 5"
                className="w-full h-9 px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#BDD0E2] mb-1">Cage Window</label>
              <input
                type="text"
                value={cageWindow}
                onChange={(e) => setCageWindow(e.target.value)}
                placeholder="Optional"
                className="w-full h-9 px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#BDD0E2] mb-1">Severity</label>
              <select
                value={severity}
                onChange={(e) => setSeverity(e.target.value)}
                className="w-full h-9 px-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#BDD0E2] mb-1">VMS Provider</label>
              <select
                value={vmsProvider}
                onChange={(e) => setVmsProvider(e.target.value)}
                className="w-full h-9 px-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              >
                <option value="unifi_protect">UniFi Protect</option>
                <option value="verkada">Verkada</option>
                <option value="milestone">Milestone XProtect</option>
                <option value="hikvision">Hikvision NVR</option>
                <option value="generic">Generic RTSP / VMS</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#BDD0E2] mb-1">Clip Notes</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Hand # / Ruling Detail"
                className="w-full h-9 px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
              />
            </div>
            <div className="flex gap-1.5">
              <SatinButton
                type="submit"
                variant="primary"
                size="sm"
                disabled={submitting}
                className="flex-1 min-h-[44px] text-xs font-bold justify-center flex items-center gap-1"
              >
                <PlusCircle className="w-3.5 h-3.5" /> {submitting ? 'Tagging...' : 'Bookmark Now'}
              </SatinButton>
              <SatinButton variant="secondary" size="sm" onClick={loadBookmarks} disabled={loading} aria-label="Refresh Surveillance Bookmarks" className="min-h-[44px] px-2">
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </SatinButton>
            </div>
          </form>

          {bookmarks.length > 0 && (
            <div className="space-y-1.5 max-h-60 overflow-y-auto">
              {bookmarks.slice(0, 15).map((bm) => {
                const directUrl = typeof bm.clip_jump_url === 'string' && bm.clip_jump_url.startsWith('https://')
                  ? bm.clip_jump_url
                  : null;
                const resolvedClipUrl = directUrl || buildDisputeSurveillanceBookmark({
                  nvrCameraMap: bm.vms_provider ? { provider: bm.vms_provider } : {},
                  tableNumber: bm.table_number ?? null,
                  cageWindow: bm.cage_window || 'main',
                  explicitChannel: bm.camera_channel || null,
                  eventUtc: bm.event_utc || null,
                }).clip_jump_url;

                return (
                  <SatinPanel key={bm.id} depth="row" className="rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <strong className="text-[#F2F7FF] font-mono">{bm.camera_channel}</strong>
                      <span className="text-[#BDD0E2]">
                        {bm.table_number ? ` · Table ${bm.table_number}` : ''}
                        {' · '}
                        {bm.event_type} · {new Date(bm.event_utc).toLocaleString()}
                        {bm.notes ? ` · ${bm.notes}` : ''}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <NvrCameraBookmarkLink
                        clipUrl={resolvedClipUrl}
                        testId={`surveillance-nvr-link-${bm.id}`}
                      />
                      <SatinButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-testid={`surveillance-copy-link-${bm.id}`}
                        onClick={() => handleCopyBookmark(bm, resolvedClipUrl)}
                        className="min-h-[44px] px-2.5 text-xs font-semibold inline-flex items-center gap-1"
                      >
                        {copiedId === bm.id ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedId === bm.id ? 'Copied' : 'Copy Timecode'}
                      </SatinButton>
                    </div>
                  </SatinPanel>
                );
              })}
            </div>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
