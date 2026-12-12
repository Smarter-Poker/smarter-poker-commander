import QRCode from 'qrcode';

// A four-module white quiet zone keeps the symbol readable against dark UI.
export function qrSymbol(target) {
  const { modules } = QRCode.create(target, { errorCorrectionLevel: 'M' });
  const cells = [];
  modules.data.forEach((dark, index) => {
    if (dark) cells.push(`M${index % modules.size} ${Math.floor(index / modules.size)}h1v1h-1z`);
  });
  return { width: modules.size + 8, path: cells.join('') };
}

export function qrImageUrl(target) {
  if (!target) return '';
  const { width, path } = qrSymbol(target);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="-4 -4 ${width} ${width}" shape-rendering="crispEdges"><rect x="-4" y="-4" width="${width}" height="${width}" fill="white"/><path d="${path}" fill="#040d18"/></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
