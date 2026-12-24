// The sponsor scheduler and slide editor manage one ordered, revisioned
// library. Keep the persistence contract and conflict handling in one place.
import { useCallback, useEffect, useRef, useState } from 'react';
import { commanderFetch, commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { broadcastTvSignal } from '../../../lib/commander/tvRealtime';

export function useTvSlideLibrary(venueId, onToast, editing) {
  const writing = useRef(false);
  const [formError, setFormError] = useState('');
  const [previous, setPrevious] = useState(null);
  const [slides, setSlides] = useState([]);
  const [impressionsBySlide, setImpressionsBySlide] = useState({});
  const [last7dBySlide, setLast7dBySlide] = useState({});
  const [impressionsByZone, setImpressionsByZone] = useState({});
  const [totalImpressions, setTotalImpressions] = useState(0);
  const [revision, setRevision] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadSlides = useCallback(async (signal) => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    setLoadFailed(false);
    setPrevious(null);
    setLoading(true);
    try {
      const json = await commanderFetchJSON(
        `/api/commander/displays/slides?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {}
      );
      if (signal?.aborted) return;
      if (!json?.success || !Array.isArray(apiData(json).slides)) setLoadFailed(true);
      else {
        const d = apiData(json);
        setRevision(d.revision);
        setSlides(d.slides);
        setImpressionsBySlide(d.impressions_by_slide && typeof d.impressions_by_slide === 'object' ? d.impressions_by_slide : {});
        setLast7dBySlide(d.last_7d_by_slide && typeof d.last_7d_by_slide === 'object' ? d.last_7d_by_slide : {});
        setImpressionsByZone(d.impressions_by_zone && typeof d.impressions_by_zone === 'object' ? d.impressions_by_zone : {});
        setTotalImpressions(Number(d.total_impressions) || 0);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setLoadFailed(true);
        console.warn('[TV Slide Library] load error:', err?.message || err);
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    const controller = new AbortController();
    loadSlides(controller.signal);
    return () => controller.abort();
  }, [loadSlides]);

  // Both editors share one ordered library. Never replace a draft in progress.
  useEffect(() => {
    const changed = (event) => {
      if (event.detail?.venueId !== venueId || writing.current || loading) return;
      if (editing) {
        setLoadFailed(true);
        return;
      }
      setRevision(event.detail.revision);
      setSlides(event.detail.slides);
      setPrevious(null);
    };
    window.addEventListener('commander-slide-library', changed);
    return () => window.removeEventListener('commander-slide-library', changed);
  }, [venueId, loading, editing]);

  const persistSlides = async (nextSlides, successMessage) => {
    if (!venueId || writing.current || loading || loadFailed) return false;
    const body = JSON.stringify({ venue_id: venueId, slides: nextSlides, revision });
    if (new Blob([body]).size > 1024 * 1024) {
      setFormError('Slide Library Exceeds 1 MB. Use A Hosted Media Link Or Smaller Files.');
      return false;
    }
    writing.current = true;
    setSaving(true);
    setFormError('');
    try {
      const res = await commanderFetch('/api/commander/displays/slides', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !Array.isArray(apiData(json).slides)) {
        if (res.status === 409 || res.status >= 500 || !json || res.ok) setLoadFailed(true);
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Save TV Slides');
        setFormError(msg);
        onToast?.({ type: 'error', text: msg });
        return false;
      }
      const d = apiData(json);
      setRevision(d.revision);
      setPrevious(slides);
      setSlides(d.slides);
      window.dispatchEvent(new CustomEvent('commander-slide-library', {
        detail: { venueId, revision: d.revision, slides: d.slides },
      }));
      broadcastChange('displays');
      broadcastTvSignal(venueId, 'config', { slides_updated: true });
      onToast?.({ type: 'success', text: successMessage });
      return true;
    } catch {
      setLoadFailed(true);
      const msg = 'Network Error Saving TV Slides';
      setFormError(msg);
      onToast?.({ type: 'error', text: msg });
      return false;
    } finally {
      writing.current = false;
      setSaving(false);
    }
  };

  return {
    slides, previous, impressionsBySlide, last7dBySlide, impressionsByZone, totalImpressions,
    loading, loadFailed, saving, formError, setFormError, loadSlides, persistSlides,
  };
}
