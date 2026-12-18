/**
 * Wave 6 & 7 Tournament Series Tools Modal (<SatinDialog id="tournament-wave6-series-tools">):
 *  - Tab 1: Live RFC 5545 .ics Calendar Subscription Feed & Drop-In Club Website Schedule Embed Widget
 *  - Tab 2: 1-Click Rolling Sit & Go Satellite Spawner (POST spawn_rolling_sng_satellite)
 *  - Tab 3: Zero-Touch Tablet Fleet Kiosk Provisioning (iPad Guided Access / Android Kiosk)
 *
 * Loaded lazily via next/dynamic({ ssr: false }) in pages/commander/tournaments/index.js.
 */
import { useState, useMemo, useEffect } from 'react';
import { Calendar, Code2, Copy, Download, ExternalLink, Layers, Tablet, X } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import {
  buildTournamentSeriesIcsFeed,
  buildClubScheduleEmbedSnippet,
} from '../../../lib/commander/tournamentOperationsWave6';
import {
  buildRollingSngSatellitePlan,
  buildTabletKioskProvisioningProfile,
} from '../../../lib/commander/tournamentOperationsWave7';
import {
  cloneTournamentSeriesWithOffset,
} from '../../../lib/commander/tournamentOperationsWave8';

function extractErr(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

function downloadIcsFile(content, filename) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function Wave6SeriesToolsModal({
  open = false,
  onClose,
  tournaments = [],
  venueId = '',
  venueName = 'Club Commander Poker Room',
  onToast,
  onSeriesMutated,
}) {
  const [activeTab, setActiveTab] = useState('calendar');
  const [embedHeight, setEmbedHeight] = useState(640);
  const [baseUrl, setBaseUrl] = useState('https://commander.smarter.poker');

  // Wave 7 Rolling SNG Spawner state
  const [sngTargetEvent, setSngTargetEvent] = useState('Championship Main Event');
  const [sngSeatsPerTable, setSngSeatsPerTable] = useState(10);
  const [sngBuyin, setSngBuyin] = useState(120);
  const [sngFee, setSngFee] = useState(20);
  const [sngSeatValue, setSngSeatValue] = useState(500);
  const [sngTableNumber, setSngTableNumber] = useState(1);
  const [sngWaitlistText, setSngWaitlistText] = useState('');
  const [spawningSng, setSpawningSng] = useState(false);

  // Wave 7 Tablet Kiosk Provisioning state
  const [kioskTableNumber, setKioskTableNumber] = useState(1);
  const [kioskPlatform, setKioskPlatform] = useState('ipad_guided_access');
  const [kioskMode, setKioskMode] = useState('dealer');

  // Wave 8 Clone Series state
  const [cloneSeriesName, setCloneSeriesName] = useState('Next Season Championship Series');
  const [cloneOffsetDays, setCloneOffsetDays] = useState(90);
  const [cloneBuyinDelta, setCloneBuyinDelta] = useState(0);
  const [cloningSeries, setCloningSeries] = useState(false);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location?.origin) {
      setBaseUrl(window.location.origin);
    }
  }, []);

  const icsFeed = useMemo(
    () => buildTournamentSeriesIcsFeed({
      venueName,
      tournaments: asArray(tournaments),
      baseUrl,
    }),
    [venueName, tournaments, baseUrl]
  );

  const embedSnippet = useMemo(
    () => buildClubScheduleEmbedSnippet({
      venueId,
      baseUrl,
      height: embedHeight,
    }),
    [venueId, baseUrl, embedHeight]
  );

  const parsedWaitlist = useMemo(() => {
    return String(sngWaitlistText || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((name, idx) => ({ id: `wl-${idx + 1}`, player_name: name }));
  }, [sngWaitlistText]);

  const sngPlan = useMemo(
    () => buildRollingSngSatellitePlan({
      waitlist: parsedWaitlist,
      seatsPerSng: sngSeatsPerTable,
      buyinAmount: sngBuyin,
      houseFee: sngFee,
      targetSeatValue: sngSeatValue,
      nextOpenTable: sngTableNumber,
      targetEventName: sngTargetEvent,
    }),
    [parsedWaitlist, sngSeatsPerTable, sngBuyin, sngFee, sngSeatValue, sngTableNumber, sngTargetEvent]
  );

  const kioskProfile = useMemo(
    () => buildTabletKioskProvisioningProfile({
      venueId,
      tableNumber: kioskTableNumber,
      platform: kioskPlatform,
      baseUrl,
      mode: kioskMode,
    }),
    [venueId, kioskTableNumber, kioskPlatform, baseUrl, kioskMode]
  );

  const clonedSeriesPreview = useMemo(
    () => cloneTournamentSeriesWithOffset(asArray(tournaments), {
      offset_days: cloneOffsetDays,
      new_series_name: cloneSeriesName,
      buyin_delta: cloneBuyinDelta,
    }),
    [tournaments, cloneOffsetDays, cloneSeriesName, cloneBuyinDelta]
  );

  const copyValue = async (value, label) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(String(value || ''));
        onToast?.({ type: 'success', text: `Copied ${label} To Clipboard.` });
        return;
      }
    } catch {
      // Fallback below.
    }
    onToast?.({ type: 'error', text: `Unable To Copy ${label}.` });
  };

  const handleDownloadIcs = () => {
    const slug = String(venueName || 'club_commander')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'tournament_schedule';
    downloadIcsFile(icsFeed.ics_body, `${slug}_tournaments.ics`);
    onToast?.({
      type: 'success',
      text: `Downloaded Calendar Feed With ${icsFeed.event_count} Scheduled Event${icsFeed.event_count === 1 ? '' : 's'}.`,
    });
  };

  const handleSpawnRollingSng = async () => {
    if (spawningSng) return;
    if (parsedWaitlist.length === 0) {
      onToast?.({ type: 'error', text: 'Enter At Least One Waitlist Player Name To Spawn Satellite.' });
      return;
    }
    setSpawningSng(true);
    try {
      const res = await commanderFetch('/api/commander/tournaments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'spawn_rolling_sng_satellite',
          venue_id: venueId || undefined,
          waitlist: parsedWaitlist,
          seats_per_sng: sngSeatsPerTable,
          buyin_amount: sngBuyin,
          house_fee: sngFee,
          target_seat_value: sngSeatValue,
          next_open_table: sngTableNumber,
          target_event_name: sngTargetEvent,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Failed To Spawn Rolling SNG Satellite.') });
        return;
      }
      onToast?.({
        type: 'success',
        text: `Spawned ${sngPlan.sng_code} On Table ${sngPlan.table_number} (${sngPlan.seats_awarded} Seat Voucher${sngPlan.seats_awarded === 1 ? '' : 's'}).`,
      });
      onSeriesMutated?.();
    } catch {
      onToast?.({ type: 'error', text: 'Network Error Spawning Rolling SNG Satellite.' });
    } finally {
      setSpawningSng(false);
    }
  };

  const handleCloneSeries = async () => {
    if (cloningSeries) return;
    if (clonedSeriesPreview.cloned_count === 0) {
      onToast?.({ type: 'error', text: 'No Scheduled Series Events Available To Clone.' });
      return;
    }
    setCloningSeries(true);
    try {
      const res = await commanderFetch('/api/commander/tournaments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'clone_series',
          venue_id: venueId || undefined,
          new_series_name: clonedSeriesPreview.new_series_name,
          offset_days: clonedSeriesPreview.offset_days,
          buyin_delta: cloneBuyinDelta,
          events: asArray(tournaments),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        onToast?.({ type: 'error', text: extractErr(json, 'Failed To Clone Tournament Series.') });
        return;
      }
      onToast?.({
        type: 'success',
        text: `Cloned ${clonedSeriesPreview.cloned_count} Event${clonedSeriesPreview.cloned_count === 1 ? '' : 's'} Into "${clonedSeriesPreview.new_series_name}" (+${clonedSeriesPreview.offset_days}d).`,
      });
      onSeriesMutated?.();
    } catch {
      onToast?.({ type: 'error', text: 'Network Error Cloning Tournament Series.' });
    } finally {
      setCloningSeries(false);
    }
  };

  return (
    <SatinDialog
      id="tournament-wave6-series-tools"
      open={Boolean(open)}
      onDismiss={onClose}
      labelledBy="wave6-series-tools-title"
      className="items-center justify-center p-4"
      sheetClassName="w-full max-w-2xl max-h-[85vh] overflow-y-auto p-5 space-y-4 rounded-2xl"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Calendar className="w-5 h-5 text-[#F2F7FF]" />
          <h2 id="wave6-series-tools-title" className="text-base font-bold text-[#F2F7FF]">
            Series Calendar, Rolling SNG &amp; Kiosk Provisioning
          </h2>
        </div>
        <SatinButton size="sm" variant="secondary" onClick={onClose} aria-label="Close Series Tools">
          <X className="w-4 h-4" />
        </SatinButton>
      </div>

      {/* Tab Bar */}
      <div className="flex items-center gap-2 flex-wrap">
        <SatinButton
          size="sm"
          variant={activeTab === 'calendar' ? 'primary' : 'secondary'}
          onClick={() => setActiveTab('calendar')}
          data-testid="wave6-tab-calendar"
        >
          <Calendar className="w-3.5 h-3.5" /> Calendar &amp; Embed
        </SatinButton>
        <SatinButton
          size="sm"
          variant={activeTab === 'sng' ? 'primary' : 'secondary'}
          onClick={() => setActiveTab('sng')}
          data-testid="wave7-tab-rolling-sng"
        >
          <Layers className="w-3.5 h-3.5" /> Rolling SNG Spawner
        </SatinButton>
        <SatinButton
          size="sm"
          variant={activeTab === 'kiosk' ? 'primary' : 'secondary'}
          onClick={() => setActiveTab('kiosk')}
          data-testid="wave7-tab-kiosk"
        >
          <Tablet className="w-3.5 h-3.5" /> Tablet Kiosk Provisioning
        </SatinButton>
        <SatinButton
          size="sm"
          variant={activeTab === 'clone' ? 'primary' : 'secondary'}
          onClick={() => setActiveTab('clone')}
          data-testid="wave8-tab-clone-series"
        >
          <Copy className="w-3.5 h-3.5" /> Clone Series
        </SatinButton>
      </div>

      {activeTab === 'calendar' && (
        <div className="space-y-4">
          {/* Section 1: Live .ics Calendar Subscription Feed */}
          <div
            className="rounded-xl p-4 space-y-3"
            style={{ background: '#0D192E', border: '1px solid #445E77' }}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-[#F2F7FF]" />
                <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                  Live .ics Calendar Subscription Feed
                </strong>
              </div>
              <span
                className="px-2 py-0.5 rounded text-[11px] font-bold"
                style={{ background: '#1054AE', color: '#F2F7FF' }}
              >
                {icsFeed.event_count} Scheduled Event{icsFeed.event_count === 1 ? '' : 's'}
              </span>
            </div>

            <p className="text-xs text-[#BDD0E2]">
              Players Can Subscribe In Apple Calendar, Google Calendar, Or Outlook Using This Live RFC 5545 Feed URL.
            </p>

            <input
              type="text"
              readOnly
              value={embedSnippet.ics_url}
              aria-label="Live Calendar Feed URL"
              className="w-full px-3 py-2 rounded-lg text-xs font-mono text-[#F2F7FF]"
              style={{ background: '#0A1829', border: '1px solid #445E77' }}
            />

            <div className="flex items-center gap-2 flex-wrap">
              <SatinButton className="text-xs"
                size="sm"
                variant="primary"
                onClick={handleDownloadIcs}
                data-testid="wave6-download-ics-btn"
              >
                <Download className="w-3.5 h-3.5" /> Download .ics File
              </SatinButton>
              <SatinButton className="text-xs"
                size="sm"
                variant="secondary"
                onClick={() => copyValue(embedSnippet.ics_url, 'Calendar Feed URL')}
              >
                <Copy className="w-3.5 h-3.5" /> Copy Feed URL
              </SatinButton>
            </div>
          </div>

          {/* Section 2: Drop-In Club Website Schedule Embed Widget */}
          <div
            className="rounded-xl p-4 space-y-3"
            style={{ background: '#0D192E', border: '1px solid #445E77' }}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Code2 className="w-4 h-4 text-[#F2F7FF]" />
                <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                  Drop-In Club Website Schedule Embed Widget
                </strong>
              </div>
              <label className="flex items-center gap-2 text-xs text-[#BDD0E2]">
                <span>Widget Height (px)</span>
                <input
                  type="number"
                  min="320"
                  max="1400"
                  step="20"
                  value={embedHeight}
                  onChange={(e) => setEmbedHeight(Number(e.target.value) || 640)}
                  className="w-20 px-2 py-1 rounded-lg text-xs font-bold text-[#F2F7FF]"
                  style={{ background: '#0A1829', border: '1px solid #445E77' }}
                />
              </label>
            </div>

            <textarea
              readOnly
              rows={3}
              value={embedSnippet.iframe_html}
              aria-label="Schedule Embed HTML Snippet"
              className="w-full px-3 py-2 rounded-lg text-xs font-mono text-[#F2F7FF] resize-none"
              style={{ background: '#0A1829', border: '1px solid #445E77' }}
            />

            <div className="flex items-center gap-2 flex-wrap">
              <SatinButton
                size="sm"
                variant="primary"
                onClick={() => copyValue(embedSnippet.iframe_html, 'Embed HTML')}
                data-testid="wave6-copy-embed-html-btn"
              >
                <Copy className="w-3.5 h-3.5" /> Copy Embed HTML
              </SatinButton>
              <SatinButton
                size="sm"
                variant="secondary"
                onClick={() => copyValue(embedSnippet.iframe_url, 'Schedule Embed URL')}
              >
                <ExternalLink className="w-3.5 h-3.5" /> Copy Direct URL
              </SatinButton>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'sng' && (
        <div
          className="rounded-xl p-4 space-y-3"
          style={{ background: '#0D192E', border: '1px solid #445E77' }}
          data-testid="wave7-rolling-sng-panel"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-[#F2F7FF]" /> Rolling Sit &amp; Go Satellite Spawner
            </strong>
            <span
              className="px-2 py-0.5 rounded text-[11px] font-bold"
              style={{ background: sngPlan.ready_to_spawn ? '#1054AE' : '#445E77', color: '#F2F7FF' }}
            >
              {sngPlan.ready_to_spawn
                ? `Ready · ${sngPlan.sng_code}`
                : `Needs ${sngPlan.waitlist_needed} More Player${sngPlan.waitlist_needed === 1 ? '' : 's'}`}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <label className="space-y-1 text-xs text-[#BDD0E2] col-span-2 sm:col-span-3">
              <span>Target Event Name</span>
              <input
                type="text"
                value={sngTargetEvent}
                onChange={(e) => setSngTargetEvent(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0A1829', border: '1px solid #445E77' }}
              />
            </label>
            <label className="space-y-1 text-xs text-[#BDD0E2]">
              <span>Seats Per SNG</span>
              <input
                type="number"
                min="2"
                max="10"
                value={sngSeatsPerTable}
                onChange={(e) => setSngSeatsPerTable(Math.max(2, Math.min(10, Number(e.target.value) || 10)))}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0A1829', border: '1px solid #445E77' }}
              />
            </label>
            <label className="space-y-1 text-xs text-[#BDD0E2]">
              <span>Buy-In ($)</span>
              <input
                type="number"
                min="0"
                value={sngBuyin}
                onChange={(e) => setSngBuyin(Math.max(0, Number(e.target.value) || 0))}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0A1829', border: '1px solid #445E77' }}
              />
            </label>
            <label className="space-y-1 text-xs text-[#BDD0E2]">
              <span>House Fee ($)</span>
              <input
                type="number"
                min="0"
                value={sngFee}
                onChange={(e) => setSngFee(Math.max(0, Number(e.target.value) || 0))}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0A1829', border: '1px solid #445E77' }}
              />
            </label>
            <label className="space-y-1 text-xs text-[#BDD0E2]">
              <span>Target Seat Value ($)</span>
              <input
                type="number"
                min="1"
                value={sngSeatValue}
                onChange={(e) => setSngSeatValue(Math.max(1, Number(e.target.value) || 1))}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0A1829', border: '1px solid #445E77' }}
              />
            </label>
            <label className="space-y-1 text-xs text-[#BDD0E2]">
              <span>Next Open Table</span>
              <input
                type="number"
                min="1"
                value={sngTableNumber}
                onChange={(e) => setSngTableNumber(Math.max(1, Number(e.target.value) || 1))}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0A1829', border: '1px solid #445E77' }}
              />
            </label>
          </div>

          <label className="block space-y-1 text-xs text-[#BDD0E2]">
            <span>Satellite Waitlist Players (One Name Per Line)</span>
            <textarea
              rows={4}
              value={sngWaitlistText}
              onChange={(e) => setSngWaitlistText(e.target.value)}
              placeholder="Enter Registered Waitlist Players (One Per Line)"
              className="w-full px-3 py-2 rounded-lg text-xs text-[#F2F7FF] resize-none"
              style={{ background: '#0A1829', border: '1px solid #445E77' }}
            />
          </label>

          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg p-2" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
              <p className="text-[11px] text-[#BDD0E2]">Prize Pool</p>
              <p className="text-xs font-bold text-[#F2F7FF]">${sngPlan.total_prize_pool.toLocaleString('en-US')}</p>
            </div>
            <div className="rounded-lg p-2" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
              <p className="text-[11px] text-[#BDD0E2]">Seats Awarded</p>
              <p className="text-xs font-bold text-[#F2F7FF]">{sngPlan.seats_awarded}</p>
            </div>
            <div className="rounded-lg p-2" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
              <p className="text-[11px] text-[#BDD0E2]">Odd Chip Cash</p>
              <p className="text-xs font-bold text-[#F2F7FF]">${sngPlan.odd_chip_cash_payout.toLocaleString('en-US')}</p>
            </div>
          </div>

          <SatinButton
            size="sm"
            variant="primary"
            disabled={spawningSng || parsedWaitlist.length === 0}
            onClick={handleSpawnRollingSng}
            data-testid="wave7-spawn-sng-btn"
          >
            {spawningSng ? 'Spawning Satellite...' : `Spawn ${sngPlan.sng_code} On Table ${sngPlan.table_number}`}
          </SatinButton>
        </div>
      )}

      {activeTab === 'kiosk' && (
        <div
          className="rounded-xl p-4 space-y-3"
          style={{ background: '#0D192E', border: '1px solid #445E77' }}
          data-testid="wave7-kiosk-provisioning-panel"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
              <Tablet className="w-4 h-4 text-[#F2F7FF]" /> Zero-Touch Tablet Kiosk Provisioning
            </strong>
            <span
              className="px-2 py-0.5 rounded text-[11px] font-bold"
              style={{ background: '#1054AE', color: '#F2F7FF' }}
            >
              {kioskProfile.profile_id}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="space-y-1 text-xs text-[#BDD0E2]">
              <span>Table Number</span>
              <input
                type="number"
                min="1"
                max="200"
                value={kioskTableNumber}
                onChange={(e) => setKioskTableNumber(Math.max(1, Math.min(200, Number(e.target.value) || 1)))}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0A1829', border: '1px solid #445E77' }}
              />
            </label>
            <label className="space-y-1 text-xs text-[#BDD0E2]">
              <span>Device Platform</span>
              <select
                value={kioskPlatform}
                onChange={(e) => setKioskPlatform(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0A1829', border: '1px solid #445E77' }}
              >
                <option value="ipad_guided_access">iPad Guided Access</option>
                <option value="android_kiosk">Android Kiosk</option>
              </select>
            </label>
            <label className="space-y-1 text-xs text-[#BDD0E2]">
              <span>Tablet Mode</span>
              <select
                value={kioskMode}
                onChange={(e) => setKioskMode(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0A1829', border: '1px solid #445E77' }}
              >
                <option value="dealer">Dealer Console</option>
                <option value="tablet">Table Tablet</option>
              </select>
            </label>
          </div>

          <input
            type="text"
            readOnly
            value={kioskProfile.kiosk_url}
            aria-label="Single-App Kiosk Enrollment URL"
            className="w-full px-3 py-2 rounded-lg text-xs font-mono text-[#F2F7FF]"
            style={{ background: '#0A1829', border: '1px solid #445E77' }}
          />

          <p className="text-xs text-[#BDD0E2]">
            Single-App Mode Enabled · Auto-Reconnect Enabled · Screen Wake-Lock Active · Browser Chrome Hidden
          </p>

          <div className="flex items-center gap-2 flex-wrap">
            <SatinButton
              size="sm"
              variant="primary"
              onClick={() => copyValue(kioskProfile.kiosk_url, 'Kiosk Enrollment Link')}
              data-testid="wave7-copy-kiosk-url-btn"
            >
              <Copy className="w-3.5 h-3.5" /> Copy Enrollment Link
            </SatinButton>
          </div>
        </div>
      )}

      {activeTab === 'clone' && (
        <div
          className="rounded-xl p-4 space-y-3"
          style={{ background: '#0D192E', border: '1px solid #445E77' }}
          data-testid="wave8-clone-series-panel"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <strong className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] flex items-center gap-1.5">
              <Copy className="w-4 h-4 text-[#F2F7FF]" /> Clone Series With Date Offset &amp; Structure Hash
            </strong>
            <span
              className="px-2 py-0.5 rounded text-[11px] font-bold"
              style={{ background: '#1054AE', color: '#F2F7FF' }}
            >
              {clonedSeriesPreview.cloned_count} Event{clonedSeriesPreview.cloned_count === 1 ? '' : 's'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="space-y-1 text-xs text-[#BDD0E2] sm:col-span-3">
              <span>New Series Name</span>
              <input
                type="text"
                value={cloneSeriesName}
                onChange={(e) => setCloneSeriesName(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0A1829', border: '1px solid #445E77' }}
              />
            </label>
            <label className="space-y-1 text-xs text-[#BDD0E2]">
              <span>Date Offset (Days)</span>
              <input
                type="number"
                value={cloneOffsetDays}
                onChange={(e) => setCloneOffsetDays(Math.round(Number(e.target.value) || 0))}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0A1829', border: '1px solid #445E77' }}
              />
            </label>
            <label className="space-y-1 text-xs text-[#BDD0E2]">
              <span>Buy-In Delta ($)</span>
              <input
                type="number"
                value={cloneBuyinDelta}
                onChange={(e) => setCloneBuyinDelta(Number(e.target.value) || 0)}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#F2F7FF]"
                style={{ background: '#0A1829', border: '1px solid #445E77' }}
              />
            </label>
            <div className="rounded-lg p-2 flex flex-col justify-center" style={{ background: '#0A1829', border: '1px solid #445E77' }}>
              <span className="text-[11px] text-[#BDD0E2]">Snapshot Integrity</span>
              <span className="text-xs font-mono font-bold text-[#F2F7FF]">
                {clonedSeriesPreview.events[0]?.immutable_structure_snapshot_hash || 'No Events'}
              </span>
            </div>
          </div>

          {clonedSeriesPreview.events.length > 0 && (
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {clonedSeriesPreview.events.slice(0, 8).map((ev) => (
                <div
                  key={`${ev.source_event_id}-${ev.immutable_structure_snapshot_hash}`}
                  className="rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                  style={{ background: '#0A1829', border: '1px solid #445E77' }}
                >
                  <div className="min-w-0">
                    <p className="font-bold text-[#F2F7FF] truncate">{ev.name}</p>
                    <p className="text-[11px] text-[#BDD0E2]">
                      {ev.cloned_start.slice(0, 10)} · ${ev.cloned_buyin} ({ev.buyin_diff >= 0 ? `+${ev.buyin_diff}` : ev.buyin_diff})
                    </p>
                  </div>
                  <span className="text-[10px] font-mono text-[#BDD0E2] shrink-0">
                    #{ev.immutable_structure_snapshot_hash}
                  </span>
                </div>
              ))}
            </div>
          )}

          <SatinButton
            size="sm"
            variant="primary"
            disabled={cloningSeries || clonedSeriesPreview.cloned_count === 0}
            onClick={handleCloneSeries}
            data-testid="wave8-clone-series-btn"
          >
            <Copy className="w-3.5 h-3.5" />
            {cloningSeries ? 'Cloning Series...' : `Clone ${clonedSeriesPreview.cloned_count} Event${clonedSeriesPreview.cloned_count === 1 ? '' : 's'} (+${clonedSeriesPreview.offset_days}d)`}
          </SatinButton>
        </div>
      )}
    </SatinDialog>
  );
}
