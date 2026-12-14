/**
 * Sponsors on room TVs: break and idle ad slots, the Sponsor Logos clock tile
 * and the sponsor slides all read these records from
 * `desk_customization.display_slides`.
 *
 * Phase 5 (2026-12-13): each sponsor has a Share Of Rotation (weight), active
 * dates and up to four daily time windows, and an existing sponsor can be
 * edited. Owners and managers open the Sponsor Report (screen time measured on
 * paired room TVs) from here; it loads only when opened.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { Megaphone, Plus, BarChart3, QrCode, Loader2, Trash2, Calendar, Clock, Pencil, FileBarChart } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch, commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import {
  SLIDE_SCHEDULE_MODES,
  MAX_DISPLAY_SLIDES,
  DEFAULT_SLIDE_DURATION_SEC,
  validateCouponUrl,
  slideScheduleModeLabel,
} from '../../../lib/commander/tvSlides';
import {
  SPONSOR_DAYS,
  SPONSOR_WEIGHT_MAX,
  SPONSOR_WINDOWS_MAX,
  cleanSponsorWeight,
  cleanSponsorWindows,
  sponsorShares,
  sponsorWindowLabel,
} from '../../../lib/commander/sponsorSchedule';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { broadcastTvSignal } from '../../../lib/commander/tvRealtime';

const SponsorReportPanel = dynamic(() => import('./SponsorReportPanel'), {
  ssr: false,
  loading: () => <p className="text-xs text-[#9FB3C8]">Loading Sponsor Report...</p>,
});

const BLANK_SPONSOR = {
  title: '',
  subtitle: '',
  sponsor_name: '',
  schedule_mode: 'tournament_break',
  coupon_url: '',
  start_date: '',
  end_date: '',
  weight: 1,
  time_windows: [],
  duration_seconds: 15,
};
const BLANK_WINDOW = { days: [], start: '18:00', end: '23:00' };
const WEIGHT_CHOICES = Array.from({ length: SPONSOR_WEIGHT_MAX }, (_, i) => i + 1);
const FIELD = 'w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#FFFFFF]';
const LABEL = 'block text-xs font-semibold text-[#BDD0E2] mb-1';

const isSponsor = (s) => s && (s.category === 'sponsor' || s.sponsor_name || (s.schedule_mode && s.schedule_mode !== 'always'));

export default function TvSponsorManagerPanel({ venueId, onToast, canViewReport = true }) {
  const [slides, setSlides] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState(BLANK_SPONSOR);
  const [formError, setFormError] = useState('');
  const [showReport, setShowReport] = useState(false);

  const loadSlides = useCallback(async (signal) => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    try {
      const json = await commanderFetchJSON(
        `/api/commander/displays/slides?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {}
      );
      if (json?.success) {
        const d = apiData(json);
        setSlides(asArray(d.slides));
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[TvSponsorManagerPanel]', err?.message || err);
      }
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadSlides(ctrl.signal);
    return () => ctrl.abort();
  }, [loadSlides]);

  const sponsorSlots = useMemo(() => slides.filter(isSponsor), [slides]);
  const shares = useMemo(() => sponsorShares(sponsorSlots), [sponsorSlots]);

  const totalImpressions = useMemo(
    () => sponsorSlots.reduce((sum, s) => sum + Math.max(0, Number(s.impressions) || 0), 0),
    [sponsorSlots]
  );

  const persistSlides = async (nextSlides, successMsg) => {
    if (!venueId || saving) return false;
    setSaving(true);
    setFormError('');
    try {
      const res = await commanderFetch('/api/commander/displays/slides', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, slides: nextSlides }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Save Sponsor Ad Slot');
        setFormError(msg);
        onToast?.({ type: 'error', text: msg });
        return false;
      }
      const d = apiData(json);
      setSlides(asArray(d.slides));
      broadcastChange('displays');
      broadcastTvSignal(venueId, 'config', { slides_updated: true });
      onToast?.({ type: 'success', text: successMsg });
      return true;
    } catch {
      const msg = 'Network Error Saving Sponsor Ad Slot';
      setFormError(msg);
      onToast?.({ type: 'error', text: msg });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const openNew = () => {
    setEditingId(null);
    setDraft(BLANK_SPONSOR);
    setFormError('');
    setShowForm((v) => !v || editingId !== null);
  };

  const openEdit = (slot) => {
    setEditingId(slot.id);
    setDraft({
      ...BLANK_SPONSOR,
      title: slot.title || '',
      subtitle: slot.subtitle || '',
      sponsor_name: slot.sponsor_name || '',
      schedule_mode: slot.schedule_mode || 'always',
      coupon_url: slot.coupon_url || '',
      start_date: slot.start_date || '',
      end_date: slot.end_date || '',
      weight: cleanSponsorWeight(slot.weight),
      time_windows: Array.isArray(slot.time_windows) ? slot.time_windows.map((w) => ({ ...w, days: [...(w.days || [])] })) : [],
      duration_seconds: slot.duration_seconds || DEFAULT_SLIDE_DURATION_SEC,
    });
    setFormError('');
    setShowForm(true);
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingId(null);
    setDraft(BLANK_SPONSOR);
    setFormError('');
  };

  const handleSaveSponsor = async (e) => {
    e.preventDefault();
    const title = draft.title.trim();
    if (!title) {
      setFormError('Sponsor Headline Is Required');
      return;
    }
    const couponCheck = validateCouponUrl(draft.coupon_url);
    if (!couponCheck.ok) {
      setFormError(couponCheck.error);
      return;
    }
    if (draft.start_date && draft.end_date && draft.end_date < draft.start_date) {
      setFormError('End Date Must Be On Or After Start Date');
      return;
    }
    const windowsCheck = cleanSponsorWindows(draft.time_windows);
    if (!windowsCheck.ok) {
      setFormError(windowsCheck.error);
      return;
    }
    const fields = {
      title,
      subtitle: draft.subtitle.trim(),
      sponsor_name: draft.sponsor_name.trim(),
      schedule_mode: draft.schedule_mode || 'tournament_break',
      coupon_url: couponCheck.value,
      start_date: draft.start_date || '',
      end_date: draft.end_date || '',
      weight: cleanSponsorWeight(draft.weight),
      time_windows: windowsCheck.windows,
      duration_seconds: Math.min(120, Math.max(5, Number(draft.duration_seconds) || DEFAULT_SLIDE_DURATION_SEC)),
    };
    let nextSlides;
    if (editingId) {
      nextSlides = slides.map((s) => (s.id === editingId ? { ...s, ...fields } : s));
    } else {
      nextSlides = [...slides, {
        id: `sponsor-${Date.now().toString(36)}`,
        category: 'sponsor',
        impressions: 0,
        active: true,
        ...fields,
      }];
    }
    const ok = await persistSlides(nextSlides, editingId ? 'Sponsor Schedule Saved' : 'Sponsor Break Ad Slot Scheduled');
    if (ok) closeForm();
  };

  const handleCycleScheduleMode = (slide) => {
    const order = SLIDE_SCHEDULE_MODES.map((m) => m.value);
    const curIdx = Math.max(0, order.indexOf(slide.schedule_mode || 'always'));
    const nextMode = order[(curIdx + 1) % order.length];
    const nextSlides = slides.map((s) => (s.id === slide.id ? { ...s, schedule_mode: nextMode } : s));
    persistSlides(nextSlides, `Schedule Updated To ${slideScheduleModeLabel(nextMode)}`);
  };

  const handleRemoveSlot = (slideId) => {
    const nextSlides = slides.filter((s) => s.id !== slideId);
    persistSlides(nextSlides, 'Sponsor Ad Slot Removed');
  };

  const setWindow = (index, patch) => setDraft((p) => ({
    ...p,
    time_windows: p.time_windows.map((w, i) => (i === index ? { ...w, ...patch } : w)),
  }));
  const toggleWindowDay = (index, day) => setDraft((p) => ({
    ...p,
    time_windows: p.time_windows.map((w, i) => {
      if (i !== index) return w;
      const days = w.days.includes(day) ? w.days.filter((d) => d !== day) : [...w.days, day].sort((a, b) => a - b);
      return { ...w, days };
    }),
  }));

  return (
    <section
      id="display-sponsor-ads"
      data-testid="tv-sponsor-manager-panel"
      aria-label="Sponsor And Break Ad Slots"
      className="px-4 pb-4"
    >
      <SatinPanel depth="raised" className="rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#132A42] border border-[#1054AE]/40 flex items-center justify-center shrink-0">
              <Megaphone className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            </div>
            <h2 className="text-sm font-bold text-[#F2F7FF]">
              Sponsor &amp; Break Revenue Ad Slots
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="sponsor-total-impressions"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#2A4560] text-xs font-bold text-[#F2F7FF] tabular-nums"
            >
              <BarChart3 className="w-3.5 h-3.5 text-[#9fd0d8]" aria-hidden="true" />
              {totalImpressions.toLocaleString('en-US')} Impressions
            </span>
            {canViewReport && (
              <SatinButton
                variant="secondary"
                size="sm"
                pressed={showReport}
                disabled={!venueId}
                data-testid="open-sponsor-report"
                onClick={() => setShowReport((v) => !v)}
                className="min-h-[44px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
              >
                <FileBarChart className="w-4 h-4" aria-hidden="true" />
                Sponsor Report
              </SatinButton>
            )}
            <SatinButton
              variant="primary"
              size="sm"
              disabled={saving || slides.length >= MAX_DISPLAY_SLIDES || !venueId}
              data-testid="open-sponsor-ad-form"
              onClick={openNew}
              className="min-h-[44px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              Schedule Sponsor Ad
            </SatinButton>
          </div>
        </div>

        {showReport && canViewReport && venueId && (
          <SponsorReportPanel venueId={venueId} />
        )}

        {showForm && (
          <form
            onSubmit={handleSaveSponsor}
            data-testid="sponsor-ad-form"
            data-editing={editingId ? 'true' : 'false'}
            className="rounded-xl bg-[#040D18] border border-[#2A4560] p-4 space-y-3"
          >
            {formError && (
              <p role="alert" className="text-xs font-semibold text-[#EF4444]">
                {formError}
              </p>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="sponsor-ad-title" className={LABEL}>Ad Headline</label>
                <input
                  id="sponsor-ad-title"
                  type="text"
                  maxLength={100}
                  value={draft.title}
                  onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
                  placeholder="Half-Price Steakhouse Break Special"
                  className={FIELD}
                />
              </div>
              <div>
                <label htmlFor="sponsor-ad-brand" className={LABEL}>Sponsor Name</label>
                <input
                  id="sponsor-ad-brand"
                  type="text"
                  maxLength={80}
                  value={draft.sponsor_name}
                  onChange={(e) => setDraft((p) => ({ ...p, sponsor_name: e.target.value }))}
                  className={FIELD}
                />
              </div>
              <div>
                <label htmlFor="sponsor-ad-mode" className={LABEL}>Delivery Schedule</label>
                <select
                  id="sponsor-ad-mode"
                  value={draft.schedule_mode}
                  onChange={(e) => setDraft((p) => ({ ...p, schedule_mode: e.target.value }))}
                  className={FIELD}
                >
                  {SLIDE_SCHEDULE_MODES.map((m) => (
                    <option key={m.value} value={m.value}>{m.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="sponsor-ad-subtitle" className={LABEL}>Offer Copy</label>
                <input
                  id="sponsor-ad-subtitle"
                  type="text"
                  maxLength={240}
                  value={draft.subtitle}
                  onChange={(e) => setDraft((p) => ({ ...p, subtitle: e.target.value }))}
                  placeholder="Scan QR At Break For 20% Off Table Service"
                  className={FIELD}
                />
              </div>
              <div>
                <label htmlFor="sponsor-ad-coupon" className={LABEL}>QR Coupon URL</label>
                <input
                  id="sponsor-ad-coupon"
                  type="url"
                  value={draft.coupon_url}
                  onChange={(e) => setDraft((p) => ({ ...p, coupon_url: e.target.value }))}
                  placeholder="https://smarter.poker/offer"
                  className={FIELD}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3" data-testid="sponsor-schedule-fields">
              <div>
                <label htmlFor="sponsor-ad-weight" className={LABEL}>Share Of Rotation</label>
                <select
                  id="sponsor-ad-weight"
                  value={draft.weight}
                  onChange={(e) => setDraft((p) => ({ ...p, weight: Number(e.target.value) }))}
                  className={FIELD}
                >
                  {WEIGHT_CHOICES.map((w) => (
                    <option key={w} value={w}>{w === 1 ? '1x Standard' : `${w}x`}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="sponsor-ad-start" className={LABEL}>Start Date</label>
                <input
                  id="sponsor-ad-start"
                  type="date"
                  value={draft.start_date}
                  onChange={(e) => setDraft((p) => ({ ...p, start_date: e.target.value }))}
                  className={FIELD}
                />
              </div>
              <div>
                <label htmlFor="sponsor-ad-end" className={LABEL}>End Date</label>
                <input
                  id="sponsor-ad-end"
                  type="date"
                  value={draft.end_date}
                  onChange={(e) => setDraft((p) => ({ ...p, end_date: e.target.value }))}
                  className={FIELD}
                />
              </div>
            </div>

            <fieldset className="space-y-2" data-testid="sponsor-time-windows">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <legend className="text-xs font-semibold text-[#BDD0E2] inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                  Time Windows
                </legend>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={draft.time_windows.length >= SPONSOR_WINDOWS_MAX}
                  data-testid="add-sponsor-window"
                  onClick={() => setDraft((p) => ({ ...p, time_windows: [...p.time_windows, { ...BLANK_WINDOW, days: [] }] }))}
                  className="min-h-[36px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Add Time Window
                </SatinButton>
              </div>
              {draft.time_windows.length === 0 ? (
                <p className="text-xs text-[#9FB3C8]">All Day</p>
              ) : draft.time_windows.map((w, index) => (
                <div
                  key={index}
                  data-testid="sponsor-window-row"
                  className="rounded-lg border border-[#2A4560] bg-[#0A1829] p-2.5 flex flex-wrap items-center gap-2"
                >
                  <div className="flex flex-wrap gap-1" role="group" aria-label={`Window ${index + 1} Days`}>
                    {SPONSOR_DAYS.map((d) => (
                      <SatinChip
                        key={d.value}
                        selected={w.days.includes(d.value)}
                        onClick={() => toggleWindowDay(index, d.value)}
                        className="min-h-[32px] min-w-[44px] px-2 text-[11px] font-bold"
                      >
                        {d.label}
                      </SatinChip>
                    ))}
                  </div>
                  <label className="text-[11px] font-semibold text-[#BDD0E2] inline-flex items-center gap-1.5">
                    From
                    <input
                      type="time"
                      aria-label={`Window ${index + 1} Start`}
                      value={w.start}
                      onChange={(e) => setWindow(index, { start: e.target.value })}
                      className="px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#FFFFFF]"
                    />
                  </label>
                  <label className="text-[11px] font-semibold text-[#BDD0E2] inline-flex items-center gap-1.5">
                    To
                    <input
                      type="time"
                      aria-label={`Window ${index + 1} End`}
                      value={w.end}
                      onChange={(e) => setWindow(index, { end: e.target.value })}
                      className="px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-sm text-[#FFFFFF]"
                    />
                  </label>
                  <SatinButton
                    variant="danger"
                    size="sm"
                    aria-label={`Remove Window ${index + 1}`}
                    onClick={() => setDraft((p) => ({ ...p, time_windows: p.time_windows.filter((_, i) => i !== index) }))}
                    className="min-h-[32px] min-w-[32px] px-2 ml-auto flex items-center justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </SatinButton>
                </div>
              ))}
            </fieldset>

            <div className="flex justify-end gap-2 pt-1">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={closeForm}
                className="min-h-[40px] px-3.5 text-xs font-semibold"
              >
                Cancel
              </SatinButton>
              <SatinButton
                type="submit"
                variant="primary"
                size="sm"
                disabled={saving}
                data-testid="save-sponsor-ad-btn"
                className="min-h-[40px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                {editingId ? 'Save Sponsor Schedule' : 'Save Sponsor Slot'}
              </SatinButton>
            </div>
          </form>
        )}

        {loading ? (
          <p className="text-xs text-[#9FB3C8]">Loading Sponsor Slots...</p>
        ) : sponsorSlots.length === 0 ? (
          <p className="text-xs text-[#9FB3C8]">No Sponsors Yet</p>
        ) : (
          <div className="space-y-2">
            {sponsorSlots.map((slot, index) => (
              <div
                key={slot.id}
                data-testid="sponsor-ad-row"
                className="rounded-xl bg-[#040D18] border border-[#2A4560] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-bold text-[#FFFFFF] truncate">{slot.title}</p>
                    {slot.sponsor_name && (
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
                        {slot.sponsor_name}
                      </span>
                    )}
                    <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE] text-[#F2F7FF] inline-flex items-center gap-1">
                      <Calendar className="w-3 h-3" aria-hidden="true" />
                      {slideScheduleModeLabel(slot.schedule_mode)}
                    </span>
                    <span
                      data-testid="sponsor-share"
                      className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#0A1829] border border-[#0e8fa0] text-[#F2F7FF] tabular-nums"
                    >
                      {cleanSponsorWeight(slot.weight)}x · {shares[index]}% Of Rotation
                    </span>
                    {slot.coupon_url && (
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#132A42] text-[#BDD0E2] inline-flex items-center gap-1">
                        <QrCode className="w-3 h-3" aria-hidden="true" />
                        QR Active
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#9FB3C8]">
                    <span>{Math.max(0, Number(slot.impressions) || 0).toLocaleString('en-US')} Impressions</span>
                    <span>{slot.duration_seconds || DEFAULT_SLIDE_DURATION_SEC}s Slot</span>
                    {(slot.start_date || slot.end_date) && (
                      <span data-testid="sponsor-dates">{slot.start_date || 'Now'} To {slot.end_date || 'Open'}</span>
                    )}
                    {Array.isArray(slot.time_windows) && slot.time_windows.map((w, i) => (
                      <span key={i} data-testid="sponsor-window-label">{sponsorWindowLabel(w)}</span>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={saving}
                    data-testid="edit-sponsor-btn"
                    aria-label={`Edit Sponsor ${slot.title}`}
                    onClick={() => openEdit(slot)}
                    className="min-h-[38px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                    Edit
                  </SatinButton>
                  <SatinChip
                    selected={slot.schedule_mode === 'tournament_break'}
                    disabled={saving}
                    onClick={() => handleCycleScheduleMode(slot)}
                    className="min-h-[38px] px-3 text-xs font-semibold"
                  >
                    Cycle Schedule
                  </SatinChip>
                  <SatinButton
                    variant="danger"
                    size="sm"
                    disabled={saving}
                    aria-label={`Delete Sponsor Slot ${slot.title}`}
                    onClick={() => handleRemoveSlot(slot.id)}
                    className="min-h-[38px] min-w-[38px] px-2 flex items-center justify-center"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </SatinButton>
                </div>
              </div>
            ))}
          </div>
        )}
      </SatinPanel>
    </section>
  );
}
