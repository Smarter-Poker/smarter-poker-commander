import { useMemo } from 'react';
import QRCode from 'qrcode';

// Four empty modules on each edge form the quiet zone, including on dark TVs.
export default function WaitlistQr({ target }) {
  const symbol = useMemo(() => {
    const { modules } = QRCode.create(target, { errorCorrectionLevel: 'M' });
    const cells = [];
    modules.data.forEach((dark, i) => {
      if (dark) cells.push(`M${i % modules.size} ${Math.floor(i / modules.size)}h1v1h-1z`);
    });
    return { width: modules.size + 8, path: cells.join('') };
  }, [target]);
  return <svg aria-hidden="true" focusable="false" width="120" height="120"
    viewBox={`-4 -4 ${symbol.width} ${symbol.width}`} shapeRendering="crispEdges">
    <rect x="-4" y="-4" width={symbol.width} height={symbol.width} fill="#fff" />
    <path d={symbol.path} fill="#040D18" />
  </svg>;
}
