import { useEffect, useMemo, useRef } from 'react';
import { qrSymbol } from '../../../lib/commander/qrSymbol';

// Four empty modules on each edge form the quiet zone, including on dark TVs.
export default function WaitlistQr({ target }) {
  const symbol = useMemo(() => qrSymbol(target), [target]);
  const svgRef = useRef(null);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return undefined;
    const alignModules = () => {
      const bounds = svg.getBoundingClientRect();
      const layoutWidth = parseFloat(getComputedStyle(svg).width);
      const dpr = window.devicePixelRatio || 1;
      if (!(bounds.width > 0 && layoutWidth > 0)) return;
      const scale = bounds.width / layoutWidth;
      // TV-stage transforms can shrink a nominal 164px SVG below two real
      // pixels/module. Integer physical modules retain sharp finder patterns.
      const modulePixels = Math.max(2, Math.round(bounds.width * dpr / symbol.width));
      const width = symbol.width * modulePixels / (scale * dpr);
      if (Math.abs(width - layoutWidth) > 0.01) svg.style.width = `${width}px`;
      svg.dataset.qrGridReady = 'true';
    };
    alignModules();
    const resize = new ResizeObserver(alignModules);
    resize.observe(svg);
    const stage = svg.closest('[data-tv-stage-canvas]');
    const fitChanges = new MutationObserver(alignModules);
    if (stage) fitChanges.observe(stage, { attributes: true, attributeFilter: ['style'] });
    window.addEventListener('resize', alignModules);
    document.addEventListener('fullscreenchange', alignModules);
    window.visualViewport?.addEventListener('resize', alignModules);
    return () => {
      resize.disconnect();
      fitChanges.disconnect();
      window.removeEventListener('resize', alignModules);
      document.removeEventListener('fullscreenchange', alignModules);
      window.visualViewport?.removeEventListener('resize', alignModules);
    };
  }, [symbol.width, target]);
  return <svg ref={svgRef} data-qr-grid-ready="false" aria-hidden="true" focusable="false" width="120" height="120"
    viewBox={`-4 -4 ${symbol.width} ${symbol.width}`} shapeRendering="crispEdges">
    <rect x="-4" y="-4" width={symbol.width} height={symbol.width} fill="#fff" />
    <path d={symbol.path} fill="#040D18" />
  </svg>;
}
