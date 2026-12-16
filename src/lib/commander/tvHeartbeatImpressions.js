import { fitsTvConfig } from './tvConfigBudget';
import { mergeSlideImpressions, mergeDailySlideImpressions, localDateKey } from './tvSlides';

// Compare JSON on the server, including concurrent proof captures and PA changes
// that intentionally do not bump the staff edit timestamp.
export async function updateTvObservations(db, row, fields) {
  if (!row.venue_id || !row.device_id || !fitsTvConfig({ ...row.config, ...fields })) return false;
  const { data, error } = await db.rpc('commander_update_tv_observations', {
    p_venue_id: Number(row.venue_id),
    p_device_id: row.device_id,
    p_expected: row.config ?? null,
    p_next: fields,
  });
  if (error) console.warn('[displays] Observation update failed', error.code);
  return !error && data === true;
}

export async function recordHeartbeatImpressions(db, row, delta, batchId, now) {
  if (!delta) return false;
  const config = row.config || {};
  const receipt = typeof batchId === 'string' && /^[0-9a-f]{32}$/.test(batchId) ? batchId : '';
  const receipts = Array.isArray(config.impression_receipts) ? config.impression_receipts : [];
  if (receipt && receipts.includes(receipt)) return true;
  const daily = mergeDailySlideImpressions(config.slide_impressions_daily, delta, localDateKey(now));
  // Keep the newest complete days in the independent history budget.
  for (const day of Object.keys(daily).sort()) {
    if (JSON.stringify(daily).length <= 32000) break;
    delete daily[day];
  }
  const next = {
    slide_impressions: mergeSlideImpressions(config.slide_impressions, delta),
    slide_impressions_daily: daily,
    ...(receipt ? { impression_receipts: [...receipts.slice(-7), receipt] } : {}),
  };
  return updateTvObservations(db, row, next);
}
