import { useEffect, useMemo, useRef } from 'react';
import { qrSymbol } from '../../../lib/commander/qrSymbol';

// Four empty modules on each edge form the quiet zone, including on dark TVs.
export default function WaitlistQr({ target, label, minModulePixels = 2 }) {
  const symbol = useMemo(() => qrSymbol(target), [target]);
  const svgRef = useRef(null);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return undefined;
    const stage = svg.closest('[data-tv-stage-canvas]');
    const alignModules = () => {
      const bounds = svg.getBoundingClientRect();
      const layoutWidth = parseFloat(getComputedStyle(svg).width);
      const dpr = window.devicePixelRatio || 1;
      if (!(bounds.width > 0 && layoutWidth > 0)) return;
      const scale = bounds.width / layoutWidth;
      // TV-stage transforms can shrink a nominal 164px SVG below two real
      // pixels/module. Integer physical modules retain sharp finder patterns.
      const modulePixels = Math.max(minModulePixels, Math.round(bounds.width * dpr / symbol.width));
      const width = symbol.width * modulePixels / (scale * dpr);
      if (Math.abs(width - layoutWidth) > 0.01) svg.style.width = `${width}px`;
      // Integer module widths also need an integer physical origin. Otherwise
      // the stage's fractional translation can blur both top finder patterns.
      // Reset our own prior translation before measuring, so repeated fit
      // events always snap the same unshifted origin rather than accumulate.
      svg.style.transform = 'none';
      const fitted = svg.getBoundingClientRect();
      const matrix = new DOMMatrix(stage ? getComputedStyle(stage).transform : undefined);
      const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
      if (Math.abs(determinant) > 0.000001) {
        const dx = (Math.round(fitted.left * dpr) - fitted.left * dpr) / dpr;
        const dy = (Math.round(fitted.top * dpr) - fitted.top * dpr) / dpr;
        const x = (matrix.d * dx - matrix.c * dy) / determinant;
        const y = (matrix.a * dy - matrix.b * dx) / determinant;
        svg.style.transform = `translate(${x}px, ${y}px)`;
      }
      svg.dataset.qrGridReady = 'true';
    };
    alignModules();
    const resize = new ResizeObserver(alignModules);
    resize.observe(svg);
    // Intrinsic footer layout can move a same-sized symbol after its last snap.
    if (svg.parentElement) resize.observe(svg.parentElement);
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
  }, [symbol.width, target, minModulePixels]);
  return <svg ref={svgRef} data-qr-grid-ready="false" role={label ? 'img' : undefined} aria-label={label || undefined} aria-hidden={label ? undefined : true} focusable="false" width="120" height="120"
    viewBox={`-4 -4 ${symbol.width} ${symbol.width}`} shapeRendering="crispEdges">
    <rect x="-4" y="-4" width={symbol.width} height={symbol.width} fill="#fff" />
    <path d={symbol.path} fill="#040D18" />
  </svg>;
}
