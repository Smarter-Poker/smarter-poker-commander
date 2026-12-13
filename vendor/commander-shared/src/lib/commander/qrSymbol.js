import QRCode from 'qrcode';

// A four-module white quiet zone keeps the symbol readable against dark UI.
// Thermal white-sticker printouts can pass `{ quietZone: 1 }` so the QR dots
// fill the full printed square with crisp edge-to-edge scannability.
export function qrSymbol(target, options = {}) {
  const quietZone = Number.isInteger(options?.quietZone) && options.quietZone >= 0 ? options.quietZone : 4;
  const { modules } = QRCode.create(target, { errorCorrectionLevel: 'M' });
  const cells = [];
  modules.data.forEach((dark, index) => {
    if (dark) cells.push(`M${index % modules.size} ${Math.floor(index / modules.size)}h1v1h-1z`);
  });
  return { width: modules.size + quietZone * 2, quietZone, path: cells.join('') };
}

export function qrImageUrl(target, options = {}) {
  if (!target) return '';
  const { width, quietZone, path } = qrSymbol(target, options);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="${-quietZone} ${-quietZone} ${width} ${width}" shape-rendering="crispEdges"><rect x="${-quietZone}" y="${-quietZone}" width="${width}" height="${width}" fill="white"/><path d="${path}" fill="#000000"/></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
