/**
 * Sponsor & Room-Revenue Break/Idle Ad Slots Manager (Lazy-Loaded)
 *
 * Manages revenue-generating sponsor spotlights, tournament-break ads, and
 * idle-room promo slots with QR coupon URLs, start/end schedules, and live
 * impression counters persisted in `desk_customization.display_slides`.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { Megaphone, Plus, BarChart3, QrCode, Loader2, Trash2, Calendar } from 'lucide-react';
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
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { broadcastTvSignal } from '../../../lib/commander/tvRealtime';

const BLANK_SPONSOR = {
  title: '',
  subtitle: '',
  sponsor_name: '',
  schedule_mode: 'tournament_break',
  coupon_url: '',
  starts_at: '',
  ends_at: '',
  duration_seconds: 15,
};

export default function TvSponsorManagerPanel({ venueId, onToast }) {
  const [slides, setSlides] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [draft, setDraft] = useState(BLANK_SPONSOR);
  const [formError, setFormError] = useState('');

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

  const sponsorSlots = useMemo(
    () => slides.filter((s) => s && (s.category === 'sponsor' || s.sponsor_name || (s.schedule_mode && s.schedule_mode !== 'always'))),
    [slides]
  );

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

  const handleAddSponsorSlot = async (e) => {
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
    const newEntry = {
      id: `sponsor-${Date.now().toString(36)}`,
      title,
      subtitle: draft.subtitle.trim(),
      category: 'sponsor',
      sponsor_name: draft.sponsor_name.trim(),
      schedule_mode: draft.schedule_mode || 'tournament_break',
      coupon_url: couponCheck.value,
      starts_at: draft.starts_at ? new Date(draft.starts_at).toISOString() : '',
      ends_at: draft.ends_at ? new Date(draft.ends_at).toISOString() : '',
      duration_seconds: Math.min(120, Math.max(5, Number(draft.duration_seconds) || DEFAULT_SLIDE_DURATION_SEC)),
      impressions: 0,
      active: true,
    };
    const ok = await persistSlides([...slides, newEntry], 'Sponsor Break Ad Slot Scheduled');
    if (ok) {
      setDraft(BLANK_SPONSOR);
      setShowForm(false);
    }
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
            <div>
              <h2 className="text-sm font-bold text-[#F2F7FF]">
                Sponsor &amp; Break Revenue Ad Slots
              </h2>
              <p className="text-xs text-[#9FB3C8]">
                Target Tournament Breaks Or Idle Rooms With QR Offers And Track Verified Wall TV Impressions
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="sponsor-total-impressions"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#2A4560] text-xs font-bold text-[#F2F7FF] tabular-nums"
            >
              <BarChart3 className="w-3.5 h-3.5 text-[#1054AE]" aria-hidden="true" />
              {totalImpressions.toLocaleString('en-US')} Impressions
            </span>
            <SatinButton
              variant="primary"
              size="sm"
              disabled={saving || slides.length >= MAX_DISPLAY_SLIDES || !venueId}
              data-testid="open-sponsor-ad-form"
              onClick={() => { setShowForm((v) => !v); setFormError(''); }}
              className="min-h-[44px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              Schedule Sponsor Ad
            </SatinButton>
          </div>
        </div>

        {showForm && (
          <form
            onSubmit={handleAddSponsorSlot}
            data-testid="sponsor-ad-form"
            className="rounded-xl bg-[#040D18] border border-[#2A4560] p-4 space-y-3"
          >
            {formError && (
              <p role="alert" className="text-xs font-semibold text-[#EF4444]">
                {formError}
              </p>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="sponsor-ad-title" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                  Ad Headline
                </label>
                <input
                  id="sponsor-ad-title"
                  type="text"
                  maxLength={100}
                  value={draft.title}
                  onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
                  placeholder="Half-Price Steakhouse Break Special"
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#FFFFFF]"
                />
              </div>
              <div>
                <label htmlFor="sponsor-ad-brand" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                  Sponsor Name
                </label>
                <input
                  id="sponsor-ad-brand"
                  type="text"
                  maxLength={80}
                  value={draft.sponsor_name}
                  onChange={(e) => setDraft((p) => ({ ...p, sponsor_name: e.target.value }))}
                  placeholder="Prime Grill Lounge"
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#FFFFFF]"
                />
              </div>
              <div>
                <label htmlFor="sponsor-ad-mode" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                  Delivery Schedule
                </label>
                <select
                  id="sponsor-ad-mode"
                  value={draft.schedule_mode}
                  onChange={(e) => setDraft((p) => ({ ...p, schedule_mode: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#FFFFFF]"
                >
                  {SLIDE_SCHEDULE_MODES.map((m) => (
                    <option key={m.value} value={m.value}>{m.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="sponsor-ad-subtitle" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                  Offer Copy
                </label>
                <input
                  id="sponsor-ad-subtitle"
                  type="text"
                  maxLength={240}
                  value={draft.subtitle}
                  onChange={(e) => setDraft((p) => ({ ...p, subtitle: e.target.value }))}
                  placeholder="Scan QR At Break For 20% Off Table Service"
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#FFFFFF]"
                />
              </div>
              <div>
                <label htmlFor="sponsor-ad-coupon" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                  QR Coupon URL
                </label>
                <input
                  id="sponsor-ad-coupon"
                  type="url"
                  value={draft.coupon_url}
                  onChange={(e) => setDraft((p) => ({ ...p, coupon_url: e.target.value }))}
                  placeholder="https://smarter.poker/offer"
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#FFFFFF]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => setShowForm(false)}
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
                Save Sponsor Slot
              </SatinButton>
            </div>
          </form>
        )}

        {loading ? (
          <p className="text-xs text-[#9FB3C8]">Loading Sponsor Slots...</p>
        ) : sponsorSlots.length === 0 ? (
          <p className="text-xs text-[#9FB3C8]">
            No Scheduled Sponsor Or Break Ad Slots Yet. Schedule One To Monetize Tournament Breaks And Idle Lobby Screens.
          </p>
        ) : (
          <div className="space-y-2">
            {sponsorSlots.map((slot) => (
              <div
                key={slot.id}
                data-testid="sponsor-ad-row"
                className="rounded-xl bg-[#040D18] border border-[#2A4560] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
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
                    {slot.coupon_url && (
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#132A42] text-[#BDD0E2] inline-flex items-center gap-1">
                        <QrCode className="w-3 h-3" aria-hidden="true" />
                        QR Active
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#9FB3C8]">
                    {Math.max(0, Number(slot.impressions) || 0).toLocaleString('en-US')} Impressions · {slot.duration_seconds || DEFAULT_SLIDE_DURATION_SEC}s Slot
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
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
