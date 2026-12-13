import { useEffect, useState } from 'react';
import { venueDisplayBrand } from '../lib/commander/venueDisplayBrand';
import { useCommanderSync } from '../lib/commander/useCommanderSync';

// The public TV feed exposes only this room's display identity; it does not
// require staff settings or inherit a previous room's cached session logo.
export default function useVenueDisplayBrand(venueId) {
  const [venue, setVenue] = useState(null);
  const [revision, setRevision] = useState(0);
  useCommanderSync(venueId, () => setRevision(value => value + 1), { entities:['settings'], poll:false });
  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetch(`/api/commander/displays/live-clock?venue_id=${encodeURIComponent(venueId)}`, {
      cache:'no-store', signal:controller.signal,
    }).then(async response => {
      if (!response.ok) throw new Error(`Venue Branding Read Failed (${response.status})`);
      return response.json();
    }).then(json => {
      const data = json?.success ? json.data : null;
      if (!controller.signal.aborted && String(data?.venue_id) === String(venueId)) {
        setVenue({ id:data.venue_id, name:data.venue_name, logo_url:data.venue_logo_url, custom_logo_url:data.venue_custom_logo_url });
      }
    }).catch(error => {
      if (!controller.signal.aborted) console.warn('[TV Venue Branding]', error.message);
    });
    return () => controller.abort();
  }, [venueId, revision]);
  return { ...venueDisplayBrand(venue, venueId), loaded:venue?.id != null && String(venue.id) === String(venueId) };
}
