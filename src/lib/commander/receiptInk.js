/** Prepare only logo pixels for a thermal print, keeping the background clear. */
export function solidReceiptLogo(rgba, width, height) {
  const edges = [];
  let transparent = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x !== 0 && y !== 0 && x !== width - 1 && y !== height - 1) continue;
      const i = (y * width + x) * 4;
      if (rgba[i + 3] < 48) transparent += 1;
      else edges.push(i);
    }
  }
  const output = new Uint8ClampedArray(width * height * 4);
  const hasClearBackground = transparent > edges.length;
  if (hasClearBackground) {
    let visiblePixels = 0;
    let darkPixels = 0;
    for (let i = 0; i < output.length; i += 4) {
      if (rgba[i + 3] < 96) continue;
      visiblePixels += 1;
      if (Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) < 80) darkPixels += 1;
    }
    // Keep paper-colored counterspaces such as the faces of outlined cards
    // when they are part of dark artwork. A white-only logo remains black.
    const preserveWhiteDetails = darkPixels > visiblePixels * 0.035;
    for (let i = 0; i < output.length; i += 4) {
      const paperDetail = preserveWhiteDetails && Math.min(rgba[i], rgba[i + 1], rgba[i + 2]) >= 238;
      if (rgba[i + 3] >= 96 && !paperDetail) output[i + 3] = 255;
    }
    return output;
  }

  // A median from the outside of the image suppresses JPEG noise and preserves
  // both light designs on dark stock and chromatic designs on white stock.
  const background = [0, 1, 2].map(channel => {
    const sorted = edges.map(i => rgba[i + channel]).sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? 255;
  });
  const contrast = new Uint8Array(width * height);
  let strongest = 0;
  for (let i = 0; i < output.length; i += 4) {
    if (rgba[i + 3] < 96) continue;
    const distance = Math.max(...background.map((backgroundChannel, channel) => Math.abs(rgba[i + channel] - backgroundChannel)));
    contrast[i / 4] = distance;
    strongest = Math.max(strongest, distance);
  }
  const cutoff = Math.max(10, Math.min(80, Math.ceil(strongest * 0.3)));
  for (let i = 0; i < contrast.length; i += 1) output[i * 4 + 3] = contrast[i] >= cutoff ? 255 : 0;
  return output;
}
