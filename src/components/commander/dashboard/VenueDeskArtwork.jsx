import { useEffect, useState } from 'react';
import { renderDeskArtwork } from '../../../lib/commander/renderDeskArtwork';

const SIZES = '(min-width: 1600px) 500px, (min-width: 1100px) 31vw, (min-width: 768px) 47vw, (max-width: 359px) 94vw, 47vw';

function DeskImage({ venueId, venueName, assetPrefix, artRevision, className }) {
  const [personalized, setPersonalized] = useState(null);
  const revision = artRevision ? `?v=${encodeURIComponent(artRevision)}` : '';
  const base = `${assetPrefix}/images/commander/cobalt-edge/waitlist`;
  const small = `${base}-480.webp${revision}`;
  const large = `${base}-960.webp${revision}`;

  useEffect(() => {
    if (!venueId || !venueName.trim()) return undefined;
    const controller = new AbortController();
    let active = true;
    let objectUrl;
    renderDeskArtwork({ assetUrl: large, venueName, signal: controller.signal }).then(blob => {
      if (!active || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setPersonalized(objectUrl);
    }).catch(error => {
      if (active && error?.name !== 'AbortError') {
        // Keep names, venue identifiers, URLs and exception details out of logs.
        console.warn('[Dashboard] Desk artwork unavailable; showing neutral artwork.');
      }
    });
    return () => {
      active = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [large, venueId, venueName]);

  // A fresh image key clears the previous responsive source's pixel density.
  return (
    <picture className={className} data-venue-desk-artwork={personalized ? 'personalized' : 'neutral'}>
      {!personalized && <source srcSet={`${small} 480w, ${large} 960w`} sizes={SIZES} />}
      <img
        key={personalized ? 'personalized' : 'neutral'}
        src={personalized || small}
        alt=""
        width="960"
        height="400"
        loading="eager"
        decoding="async"
        onError={personalized ? () => { URL.revokeObjectURL(personalized); setPersonalized(null); } : undefined}
      />
    </picture>
  );
}

/** A changed venue/name remounts the image before paint, including its fallback. */
export default function VenueDeskArtwork({ venueId, venueName = '', assetPrefix = '', artRevision = '', className }) {
  const id = typeof venueId === 'string' || typeof venueId === 'number' ? String(venueId).trim() : '';
  const name = typeof venueName === 'string' ? venueName.slice(0, 2048) : '';
  const key = JSON.stringify([id, name, assetPrefix, artRevision]);
  return <DeskImage key={key} venueId={id} venueName={name} assetPrefix={assetPrefix} artRevision={artRevision} className={className} />;
}
