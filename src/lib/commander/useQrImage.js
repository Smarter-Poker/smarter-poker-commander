import { useEffect, useState } from 'react';

// Device clocks and lobby counters re-render often. Load the encoder only
// after a destination exists, and regenerate only when the destination changes.
export function useQrImage(target) {
  const [image, setImage] = useState(null);
  useEffect(() => {
    if (!target) return;
    let active = true;
    import('./qrSymbol').then(({ qrImageUrl }) => {
      if (active) setImage({ target, url: qrImageUrl(target) });
    }).catch(() => {
      if (active) setImage(null);
    });
    return () => { active = false; };
  }, [target]);
  return image?.target === target ? image.url : '';
}
