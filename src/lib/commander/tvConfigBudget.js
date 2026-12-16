// A receiver photo and rolling telemetry are not staff settings. Count each
// separately so a successful capture cannot disable the next control action.
import { MAX_PROOF_THUMBNAIL_CHARS } from './tvLiveProof';

export function fitsTvConfig(config) {
  const { last_proof: proof, telemetry, slide_impressions_daily, ...settings } = config || {};
  const { thumbnail_data_url: photo = '', ...summary } = proof || {};
  return typeof photo === 'string' && photo.length <= MAX_PROOF_THUMBNAIL_CHARS
    && JSON.stringify(slide_impressions_daily || {}).length <= 32000
    && JSON.stringify(settings).length <= 8000
    && JSON.stringify(telemetry || {}).length <= 8000
    && JSON.stringify(summary).length <= 4000;
}
