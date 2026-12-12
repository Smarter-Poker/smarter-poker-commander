import { useMemo } from 'react';
import { qrSymbol } from '../../../lib/commander/qrSymbol';

// Four empty modules on each edge form the quiet zone, including on dark TVs.
export default function WaitlistQr({ target }) {
  const symbol = useMemo(() => qrSymbol(target), [target]);
  return <svg aria-hidden="true" focusable="false" width="120" height="120"
    viewBox={`-4 -4 ${symbol.width} ${symbol.width}`} shapeRendering="crispEdges">
    <rect x="-4" y="-4" width={symbol.width} height={symbol.width} fill="#fff" />
    <path d={symbol.path} fill="#040D18" />
  </svg>;
}
