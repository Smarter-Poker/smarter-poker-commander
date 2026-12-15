/**
 * Export files in private Storage (2026-12-11, migration
 * 20261211226000_commander_export_storage).
 *
 * A finished export is written to the private `commander-exports` bucket at
 * <venue_id>/<job_id>.<csv|json>; commander_export_jobs.storage_path keeps
 * the object path and file_url stays null. Only the service role reaches the
 * bucket (a restrictive policy refuses anon and authenticated), so every read
 * goes through the download route's manager and venue checks.
 *
 * Jobs made before the move keep a base64 data: URL in file_url and still
 * download until they expire.
 *
 * Expired objects are removed through the Storage API (Storage refuses direct
 * deletes from storage.objects): the Hub's claimed morning digest runs
 * purgeExpiredExportObjects daily through POST /api/internal/purge-expired-export-files
 * and, for one room, it also runs after each new export.
 */

export const EXPORT_BUCKET = 'commander-exports';
export const EXPORT_PURGE_BATCH = 100;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PATH_RE = /^[1-9][0-9]{0,9}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(csv|json)$/i;

export function exportFileExtension(format) {
  return String(format || 'csv').toLowerCase() === 'json' ? 'json' : 'csv';
}

export function exportContentType(format) {
  return exportFileExtension(format) === 'json' ? 'application/json' : 'text/csv';
}

/** `<venue_id>/<job_id>.<ext>`; throws on anything that could escape the venue folder. */
export function exportObjectPath(venueId, jobId, format) {
  const venue = Number(venueId);
  if (!Number.isInteger(venue) || venue <= 0) throw new Error('Export Storage Path Needs A Venue');
  if (!UUID_RE.test(String(jobId || ''))) throw new Error('Export Storage Path Needs A Job ID');
  return `${venue}/${String(jobId).toLowerCase()}.${exportFileExtension(format)}`;
}

/** True when `path` is a well-formed export object path inside `venueId`'s folder. */
export function isExportObjectPathForVenue(path, venueId) {
  if (typeof path !== 'string' || !PATH_RE.test(path)) return false;
  return path.split('/')[0] === String(Number(venueId));
}

/** Write one export file. Returns the object path. Never overwrites. */
export async function uploadExportFile(sb, { venueId, jobId, format, content }) {
  const path = exportObjectPath(venueId, jobId, format);
  const body = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8');
  const { error } = await sb.storage.from(EXPORT_BUCKET).upload(path, body, {
    contentType: `${exportContentType(format)}; charset=utf-8`,
    upsert: false,
  });
  if (error) throw new Error(`Export File Could Not Be Stored: ${error.message || error}`);
  return path;
}

/** Read one export file. Returns a Blob. */
export async function downloadExportFile(sb, path) {
  const { data, error } = await sb.storage.from(EXPORT_BUCKET).download(path);
  if (error || !data) throw new Error(`Export File Could Not Be Read: ${error?.message || 'No Data'}`);
  return data;
}

/**
 * Remove the Storage objects of expired export jobs and stamp
 * storage_purged_at on each. Removing an object that is already gone counts
 * as removed (Storage answers without error). A batch whose removal fails is
 * left unstamped and is tried again next run.
 *
 * @returns {Promise<{ purged: number, failed: number, checked: number, errors: string[] }>}
 */
export async function purgeExpiredExportObjects(sb, { venueId = null, limit = 500, now = new Date() } = {}) {
  const cap = Math.min(Math.max(Math.floor(Number(limit) || 500), 1), 5000);
  let query = sb
    .from('commander_export_jobs')
    .select('id, venue_id, storage_path')
    .not('storage_path', 'is', null)
    .is('storage_purged_at', null)
    .lt('expires_at', new Date(now).toISOString());
  if (venueId !== null && venueId !== undefined) query = query.eq('venue_id', venueId);
  const { data, error } = await query.order('expires_at', { ascending: true }).limit(cap);
  if (error) throw error;

  const jobs = (Array.isArray(data) ? data : []).filter((j) => isExportObjectPathForVenue(j.storage_path, j.venue_id));
  const result = { purged: 0, failed: 0, checked: Array.isArray(data) ? data.length : 0, errors: [] };
  for (let i = 0; i < jobs.length; i += EXPORT_PURGE_BATCH) {
    const batch = jobs.slice(i, i + EXPORT_PURGE_BATCH);
    const { error: rmErr } = await sb.storage.from(EXPORT_BUCKET).remove(batch.map((j) => j.storage_path));
    if (rmErr) {
      result.failed += batch.length;
      result.errors.push(String(rmErr.message || rmErr).slice(0, 200));
      continue;
    }
    const { error: upErr } = await sb
      .from('commander_export_jobs')
      .update({ storage_purged_at: new Date(now).toISOString() })
      .in('id', batch.map((j) => j.id))
      .is('storage_purged_at', null);
    if (upErr) {
      result.failed += batch.length;
      result.errors.push(String(upErr.message || upErr).slice(0, 200));
      continue;
    }
    result.purged += batch.length;
  }
  return result;
}
