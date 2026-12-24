/**
 * TV Ad & Flyer Slides Manager
 *
 * Lazy-loaded inside /commander/displays so staff can add, edit, toggle,
 * and remove dated Venue Flyers, F&B Specials, and Sponsor Ad Slides
 * (validated image URL or <= 300KB data URL) that rotate on Promotions and
 * Combined Wall TVs.
 */
import { useState } from 'react';
import { ArrowUp, ArrowDown, Image as ImageIcon, Plus, Trash2, Edit3, Loader2, CheckCircle2, Calendar, Upload, Download } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { useTvSlideLibrary } from './useTvSlideLibrary';
import {
  SLIDE_CATEGORIES,
  MAX_DISPLAY_SLIDES,
  MAX_SLIDE_DATA_URL_BYTES,
  DEFAULT_SLIDE_DURATION_SEC,
  validateSlideImageUrl,
  safeSlideVideoUrl,
  sanitizeDisplaySlide,
  slideCategoryLabel,
  isSlideInDateRange,
  buildSlideProofOfPlayCsv,
} from '../../../lib/commander/tvSlides';


import TvSlideRotation from './TvSlideRotation';

const BLANK_DRAFT = {
  id: '',
  title: '',
  subtitle: '',
  category: 'flyer',
  image_url: '',
  video_url: '',
  transition: 'slide',
  start_date: '',
  end_date: '',
  duration_seconds: DEFAULT_SLIDE_DURATION_SEC,
  active: true,
};

export default function TvSlidesManager({ venueId, onToast }) {
  const [reading, setReading] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [showEditor, setShowEditor] = useState(false);
  const [editingIndex, setEditingIndex] = useState(-1);
  const [draft, setDraft] = useState(BLANK_DRAFT);
  const {
    slides, previous, impressionsBySlide, last7dBySlide, impressionsByZone, totalImpressions,
    loading, loadFailed, saving, formError, setFormError, loadSlides, persistSlides,
  } = useTvSlideLibrary(venueId, onToast, showEditor);

  const openCreate = () => {
    setEditingIndex(-1);
    setDraft({ ...BLANK_DRAFT, id: `slide-${Date.now().toString(36)}` });
    setFormError('');
    setPreviewOpen(false);
    setShowEditor(true);
  };

  const openEdit = (slide, index) => {
    setEditingIndex(index);
    setDraft({ ...BLANK_DRAFT, ...slide });
    setFormError('');
    setPreviewOpen(false);
    setShowEditor(true);
  };

  const handleFileUpload = (e, video = false) => {
    const file = e.target.files?.[0];
    if (!file || reading) return;
    e.target.value = '';
    if (file.size > MAX_SLIDE_DATA_URL_BYTES) {
      setFormError('Uploaded Slide Media Must Be 300KB Or Smaller');
      return;
    }
    const reader = new FileReader();
    setReading(true);
    reader.onloadend = () => setReading(false);
    reader.onerror = () => setFormError('Could Not Read Slide Media');
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (video) {
        const url = safeSlideVideoUrl(result);
        if (!url) return setFormError('Upload A Valid MP4 Or WebM File');
        setDraft(prev => ({ ...prev, video_url: url }));
        setFormError('');
        return;
      }
      const check = validateSlideImageUrl(result);
      if (!check.ok) {
        setFormError(check.error);
        return;
      }
      setFormError('');
      setDraft((prev) => ({ ...prev, image_url: check.value }));
    };
    reader.readAsDataURL(file);
  };

  const handleSaveSlide = async (e) => {
    e.preventDefault();
    if (reading) return;
    const title = draft.title.trim();
    if (!title) {
      setFormError('Slide Title Is Required');
      return;
    }
    const imgCheck = validateSlideImageUrl(draft.image_url);
    if (!imgCheck.ok) {
      setFormError(imgCheck.error);
      return;
    }
    if (draft.start_date && draft.end_date && draft.end_date < draft.start_date) {
      setFormError('End Date Must Be On Or After Start Date');
      return;
    }

    const entry = {
      ...draft,
      id: draft.id || `slide-${Date.now().toString(36)}`,
      title,
      subtitle: draft.subtitle.trim(),
      category: draft.category || 'flyer',
      image_url: imgCheck.value,
      start_date: draft.start_date || '',
      end_date: draft.end_date || '',
      duration_seconds: Math.min(120, Math.max(5, Number(draft.duration_seconds) || DEFAULT_SLIDE_DURATION_SEC)),
      active: draft.active !== false,
    };

    const next = editingIndex >= 0
      ? slides.map((s, idx) => (idx === editingIndex ? entry : s))
      : [...slides, entry];

    const ok = await persistSlides(next, editingIndex >= 0 ? 'TV Slide Updated' : 'TV Slide Added');
    if (ok) {
      setShowEditor(false);
      setEditingIndex(-1);
      setDraft(BLANK_DRAFT);
    }
  };

  const moveSlide = (from, to) => {
    if (saving || showEditor || from === to || !slides[from] || !slides[to]) return;
    const next = [...slides];
    next.splice(to, 0, ...next.splice(from, 1));
    persistSlides(next, 'Slide Order Saved');
  };

  const handleToggleSlide = (index) => {
    const next = slides.map((s, idx) => (idx === index ? { ...s, active: s.active === false } : s));
    persistSlides(next, 'TV Slide Status Updated');
  };

  const handleRemoveSlide = (index) => {
    const next = slides.filter((_, idx) => idx !== index);
    persistSlides(next, 'TV Slide Removed');
  };

  const handleExportProofOfPlay = () => {
    if (typeof window === 'undefined' || slides.length === 0) return;
    const csv = buildSlideProofOfPlayCsv(slides, impressionsBySlide, {
      last7dBySlide,
      impressionsByZone,
    });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tv-sponsor-proof-of-play-${venueId || 'venue'}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onToast?.({ type: 'success', text: 'Proof-Of-Play CSV Exported' });
  };

  const preview = showEditor && previewOpen ? sanitizeDisplaySlide(draft) : null;
  const activeCount = slides.filter((s) => isSlideInDateRange(s)).length;

  return (
    <section id="display-slides" className="scroll-mt-24 px-4 pb-4" aria-label="TV Ad And Flyer Slides">
      <SatinPanel depth="raised" className="rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#132A42] border border-[#1054AE]/40 flex items-center justify-center shrink-0">
              <ImageIcon className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[#F2F7FF]">
                TV Ad &amp; Flyer Slides
              </h2>
              <p className="text-xs text-[#9FB3C8]">
                Rotate Custom Venue Flyers, Food &amp; Drink Specials, And Sponsor Spotlights On Promotions &amp; Combined TVs ({activeCount} In Date Range)
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {slides.length > 0 && (
              <SatinButton
                variant="secondary"
                size="sm"
                type="button"
                data-testid="tv-slides-export-csv-btn"
                onClick={handleExportProofOfPlay}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                Export Proof-Of-Play CSV{totalImpressions > 0 ? ` (${totalImpressions})` : ''}
              </SatinButton>
            )}
            <SatinButton
              variant="primary"
              size="sm"
              disabled={showEditor || saving || loading || loadFailed || slides.length >= MAX_DISPLAY_SLIDES || !venueId}
              onClick={openCreate}
              className="min-h-[44px] px-3.5 text-xs font-bold flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              Add Custom Slide
            </SatinButton>
          </div>
        </div>

        {previous && !showEditor && !loadFailed && (
          <SatinButton disabled={saving} onClick={() => persistSlides(previous, 'Slide Library Restored')}>
            Undo Last Library Change
          </SatinButton>
        )}
        {formError && !showEditor && <p role="alert">{formError}</p>}
        {loadFailed && (
          <div role="alert" className="flex flex-wrap gap-2 items-center text-sm">
            Slide Library Unavailable Or Changed
            <SatinButton onClick={() => {
              setShowEditor(false);
              setFormError('');
              loadSlides();
            }}>Reload Library And Discard Edits</SatinButton>
          </div>
        )}

        {showEditor && (
          <form onSubmit={handleSaveSlide} className="rounded-xl bg-[#040D18] border border-[#2A4560] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#F2F7FF]">
                {editingIndex >= 0 ? 'Edit TV Slide' : 'New TV Ad Or Flyer Slide'}
              </h3>
              <SatinChip
                selected={draft.active !== false}
                onClick={() => setDraft((p) => ({ ...p, active: p.active === false }))}
                className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold"
              >
                {draft.active !== false ? 'Active' : 'Paused'}
              </SatinChip>
            </div>

            {formError && (
              <p role="alert" className="text-xs font-semibold text-[#EF4444]">
                {formError}
              </p>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="tv-slide-title" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                  Slide Title
                </label>
                <input
                  id="tv-slide-title"
                  type="text"
                  maxLength={100}
                  value={draft.title}
                  onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
                  placeholder="Friday Prime Rib Dinner Special"
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF]"
                />
              </div>
              <div>
                <label htmlFor="tv-slide-category" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                  Slide Category
                </label>
                <select
                  id="tv-slide-category"
                  value={draft.category}
                  onChange={(e) => setDraft((p) => ({ ...p, category: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF]"
                >
                  {SLIDE_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>{c.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="tv-slide-subtitle" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                Subtitle Or Details
              </label>
              <input
                id="tv-slide-subtitle"
                type="text"
                maxLength={240}
                value={draft.subtitle}
                onChange={(e) => setDraft((p) => ({ ...p, subtitle: e.target.value }))}
                placeholder="Half-Price Appetizers Until 9 PM - Order From Your Table"
                className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label htmlFor="tv-slide-image" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                  Image URL Or Upload (&lt;= 300KB)
                </label>
                <input
                  id="tv-slide-image"
                  type="text" disabled={reading}
                  value={draft.image_url}
                  onChange={(e) => setDraft((p) => ({ ...p, image_url: e.target.value }))}
                  placeholder="https://example.com/flyer.jpg"
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-[#F2F7FF]"
                />
              </div>
              <div className="flex items-end">
                <label className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center justify-center gap-1.5 cursor-pointer">
                  <Upload className="w-4 h-4" aria-hidden="true" />
                  Upload Image
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    disabled={reading || saving}
                    onChange={handleFileUpload}
                    className="sr-only"
                  />
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="tv-slide-start" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                  Start Date (Optional)
                </label>
                <input
                  id="tv-slide-start"
                  type="date"
                  value={draft.start_date}
                  onChange={(e) => setDraft((p) => ({ ...p, start_date: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-[#F2F7FF]"
                />
              </div>
              <div>
                <label htmlFor="tv-slide-end" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                  End Date (Optional)
                </label>
                <input
                  id="tv-slide-end"
                  type="date"
                  value={draft.end_date}
                  onChange={(e) => setDraft((p) => ({ ...p, end_date: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-[#F2F7FF]"
                />
              </div>
              <div>
                <label htmlFor="tv-slide-duration" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                  Duration (Seconds)
                </label>
                <input
                  id="tv-slide-duration"
                  type="number"
                  min={5}
                  max={120}
                  value={draft.duration_seconds}
                  onChange={(e) => setDraft((p) => ({ ...p, duration_seconds: Number(e.target.value) }))}
                  className="w-full px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-[#F2F7FF]"
                />
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-3 text-sm">
              <div className="space-y-2">
                {draft.video_url?.startsWith('data:') ? (
                  <SatinButton disabled={reading || saving} onClick={() => setDraft(p => ({ ...p, video_url: '' }))}>Remove Uploaded Video</SatinButton>
                ) : (
                  <label>
                    Video URL (Optional)
                    <input type="url" disabled={reading} maxLength={2000} value={draft.video_url}
                      onChange={e => setDraft(p => ({ ...p, video_url: e.target.value }))}
                      placeholder="https://smarter.poker/media/ad.mp4"
                      className="block w-full px-3 py-2 mt-1 rounded-lg" />
                    <small>Muted MP4 Or WebM On smarter.poker Or commander.smarter.poker. The Image Is The Fallback.</small>
                  </label>
                )}
                <label className="block">
                  Upload Video (MP4 Or WebM, 300KB Max)
                  <input type="file" className="block max-w-full" accept="video/mp4,video/webm"
                    disabled={reading || saving} onChange={e => handleFileUpload(e, true)} />
                </label>
              </div>
              <label>
                Transition
                <select value={draft.transition} className="block w-full px-3 py-2 mt-1 rounded-lg"
                  onChange={e => setDraft(p => ({ ...p, transition: e.target.value }))}>
                  <option value="slide">Slide</option>
                  <option value="fade">Fade</option>
                  <option value="cut">Cut</option>
                </select>
              </label>
            </div>
            {draft.title && (
              <details className="cmd-hub-group" onToggle={e => setPreviewOpen(e.currentTarget.open)}>
                <summary className="cursor-pointer text-sm font-bold">Preview Slide</summary>
                {previewOpen && (preview.ok ? <TvSlideRotation slide={preview.slide} compact isPreview /> : <p role="alert">{preview.error}</p>)}
              </details>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={reading || saving} onClick={() => { setShowEditor(false); setFormError(''); }}
                className="min-h-[44px] px-4 text-xs font-semibold"
              >
                Cancel
              </SatinButton>
              <SatinButton
                type="submit"
                variant="primary"
                size="sm"
                disabled={saving || reading || loadFailed}
                className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                {editingIndex >= 0 ? 'Save Slide Changes' : 'Save Custom Slide'}
              </SatinButton>
            </div>
          </form>
        )}

        {loading ? (
          <p className="text-xs text-[#9FB3C8]">Loading Custom Slides...</p>
        ) : slides.length === 0 ? (
          <p className="text-xs text-[#9FB3C8]">
            No Custom Flyer Or Sponsor Slides Yet. Add One To Rotate Between Promotions On Room TVs.
          </p>
        ) : (
          <div className="space-y-2">
            {slides.map((slide, idx) => {
              const liveNow = isSlideInDateRange(slide);
              return (
                <div
                  key={slide.id || idx}
                  draggable={!saving && !showEditor && !loadFailed}
                  onDragStart={e => e.dataTransfer.setData('application/x-commander-slide', slide.id)}
                  onDragOver={e => e.preventDefault()}
                  onDrop={e => {
                    e.preventDefault();
                    const id = e.dataTransfer.getData('application/x-commander-slide');
                    if (id) moveSlide(slides.findIndex(s => s.id === id), idx);
                  }}
                  className="rounded-xl bg-[#040D18] border border-[#2A4560] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-[min(100%,190px)] flex-1">
                    {slide.image_url ? (
                      <img
                        draggable={false}
                        src={slide.image_url}
                        alt={slide.title}
                        className="w-12 h-12 rounded-lg object-cover border border-[#445E77] shrink-0"
                        onError={(e) => { e.currentTarget.style.display = 'none'; }}
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-lg bg-[#132A42] border border-[#445E77] flex items-center justify-center shrink-0">
                        <ImageIcon className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-bold text-[#F2F7FF] truncate">{slide.title}</p>
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#132A42] text-[#F2F7FF]">
                          {slideCategoryLabel(slide.category)}
                        </span>
                        {liveNow ? (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/15 text-[#F2F7FF] inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" aria-hidden="true" /> In Date Range
                          </span>
                        ) : (
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#132A42] text-[#9FB3C8]">
                            {slide.active === false ? 'Paused' : 'Outside Date Window'}
                          </span>
                        )}
                      </div>
                      {slide.subtitle && (
                        <p className="text-xs text-[#BDD0E2] truncate mt-0.5">{slide.subtitle}</p>
                      )}
                      <p className="text-[11px] text-[#9FB3C8] flex flex-wrap items-center gap-2 mt-0.5">
                        <span>{slide.duration_seconds || DEFAULT_SLIDE_DURATION_SEC}s Display</span>
                        <span
                          data-testid={`tv-slide-impressions-${slide.id || idx}`}
                          className="font-semibold text-[#F2F7FF]"
                        >
                          {Number(impressionsBySlide[slide.id]) || 0} Verified Plays
                        </span>
                        {Number(last7dBySlide[slide.id]) > 0 && (
                          <span className="font-semibold text-[#BDD0E2]">
                            ({Number(last7dBySlide[slide.id])} Last 7d)
                          </span>
                        )}
                        {(slide.start_date || slide.end_date) && (
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="w-3 h-3" aria-hidden="true" />
                            {slide.start_date || 'Always'} To {slide.end_date || 'No End'}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {slides.length > 1 && <>
                      <SatinButton disabled={saving || showEditor || loadFailed || idx === 0}
                        aria-label={`Move Up ${slide.title}`} onClick={() => moveSlide(idx, idx - 1)}>
                        <ArrowUp size={16} aria-hidden="true" />
                      </SatinButton>
                      <SatinButton disabled={saving || showEditor || loadFailed || idx === slides.length - 1}
                        aria-label={`Move Down ${slide.title}`} onClick={() => moveSlide(idx, idx + 1)}>
                        <ArrowDown size={16} aria-hidden="true" />
                      </SatinButton>
                    </>}
                    <SatinChip
                      selected={slide.active !== false}
                      disabled={saving || showEditor || loadFailed}
                      onClick={() => handleToggleSlide(idx)}
                      aria-label={`Toggle Slide ${slide.title}`}
                      className="min-h-[44px] px-3 text-xs font-semibold"
                    >
                      {slide.active !== false ? 'Active' : 'Off'}
                    </SatinChip>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      disabled={saving || showEditor || loadFailed}
                      onClick={() => openEdit(slide, idx)}
                      aria-label={`Edit Slide ${slide.title}`}
                      className="min-h-[44px] min-w-[44px] px-2.5 flex items-center justify-center"
                    >
                      <Edit3 className="w-4 h-4" aria-hidden="true" />
                    </SatinButton>
                    <SatinButton
                      variant="danger"
                      size="sm"
                      disabled={saving || showEditor || loadFailed}
                      onClick={() => handleRemoveSlide(idx)}
                      aria-label={`Remove Slide ${slide.title}`}
                      className="min-h-[44px] min-w-[44px] px-2.5 flex items-center justify-center"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </SatinButton>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </SatinPanel>
    </section>
  );
}
