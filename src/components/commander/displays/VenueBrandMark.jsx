import { useState } from 'react';
import { Spade } from 'lucide-react';
import { venueLogoUrl } from '../../../lib/commander/venueDisplayBrand';

export default function VenueBrandMark({ logo, fallbackLogo, name = 'Venue', className }) {
  const [failed, setFailed] = useState([]);
  const src = [venueLogoUrl(logo), venueLogoUrl(fallbackLogo)].find(url => url && !failed.includes(url));
  return src ? <img src={src} className={className} alt={`${name} Logo`}
    onError={() => setFailed(previous => [...previous, src])} />
    : <Spade className={className} role="img" aria-label={`${name} Mark`} />;
}
