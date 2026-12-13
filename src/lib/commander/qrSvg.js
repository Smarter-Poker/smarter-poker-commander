/** Zero-dependency ISO/IEC 18004 QR Code (V1-V9, Byte, EC L/M) SVG Generator. */
const E = new Uint8Array(512), L = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i += 1) { E[i] = E[i + 255] = x; L[x] = i; x = (x << 1) ^ (x & 128 ? 0x11d : 0); }
const AL = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46]];
const SP = {
  L: [[7, 1, 19], [10, 1, 34], [15, 1, 55], [20, 1, 80], [26, 1, 108], [18, 2, 68], [20, 2, 78], [24, 2, 97], [30, 2, 116]],
  M: [[10, 1, 16], [16, 1, 28], [26, 1, 44], [18, 2, 32], [24, 2, 43], [16, 4, 27], [18, 4, 31], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37]],
};
const MK = [
  (r, c) => !((r + c) & 1), (r) => !(r & 1), (_, c) => !(c % 3), (r, c) => !((r + c) % 3),
  (r, c) => !(((r >> 1) + ((c / 3) | 0)) & 1), (r, c) => !(((r * c) & 1) + ((r * c) % 3)),
  (r, c) => !((((r * c) & 1) + ((r * c) % 3)) & 1), (r, c) => !((((r + c) & 1) + ((r * c) % 3)) & 1),
];
const FC = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
const bch = (d, s, p) => { let v = d << s; for (let b = 31; b >= s; b -= 1) if ((v >>> b) & 1) v ^= p << (b - s); return (d << s) | v; };
const rs = (data, n) => {
  let g = [1];
  for (let i = 0; i < n; i += 1) {
    const nx = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j += 1) { nx[j] ^= g[j]; if (g[j]) nx[j + 1] ^= E[L[g[j]] + i]; }
    g = nx;
  }
  const r = new Uint8Array(n);
  for (const d of data) {
    const f = d ^ r[0]; r.copyWithin(0, 1); r[n - 1] = 0;
    if (f) for (let j = 0; j < n; j += 1) if (g[j + 1]) r[j] ^= E[L[f] + L[g[j + 1]]];
  }
  return r;
};
const cwOf = (bytes, [ec, g1c, g1d, g2c = 0, g2d = 0]) => {
  const tot = g1c * g1d + g2c * g2d, bits = [];
  const put = (v, k) => { for (let i = k - 1; i >= 0; i -= 1) bits.push((v >> i) & 1); };
  put(4, 4); put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, tot * 8 - bits.length));
  while (bits.length & 7) bits.push(0);
  const cw = [];
  for (let i = 0; i < bits.length; i += 8) cw.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  for (let p = 0; cw.length < tot; p ^= 1) cw.push(p ? 0x11 : 0xec);
  const bl = [], ecB = [];
  for (let i = 0, o = 0; i < g1c + g2c; i += 1) { const k = i < g1c ? g1d : g2d; bl.push(cw.slice(o, o + k)); ecB.push(rs(bl[i], ec)); o += k; }
  const out = [];
  for (let i = 0; i < Math.max(g1d, g2d); i += 1) for (const b of bl) if (i < b.length) out.push(b[i]);
  for (let i = 0; i < ec; i += 1) for (const e of ecB) out.push(e[i]);
  return out;
};
const pen = (g, n) => {
  let sc = 0, dk = 0;
  for (let r = 0; r < n; r += 1) {
    let rr = 1, cr = 1;
    for (let c = 0; c < n; c += 1) {
      dk += g[r][c];
      if (c) {
        if (g[r][c] === g[r][c - 1]) rr += 1; else { if (rr >= 5) sc += rr - 2; rr = 1; }
        if (g[c][r] === g[c - 1][r]) cr += 1; else { if (cr >= 5) sc += cr - 2; cr = 1; }
      }
      if (r < n - 1 && c < n - 1) { const s = g[r][c] + g[r][c + 1] + g[r + 1][c] + g[r + 1][c + 1]; if (!s || s === 4) sc += 3; }
    }
    if (rr >= 5) sc += rr - 2; if (cr >= 5) sc += cr - 2;
  }
  return sc + Math.floor(Math.abs((dk * 100) / (n * n) - 50) / 5) * 10;
};

export function generateQrMatrix(text, { ecLevel = 'M' } = {}) {
  const s = String(text || '');
  const bytes = typeof TextEncoder !== 'undefined' ? Array.from(new TextEncoder().encode(s)) : Array.from(s, (c) => c.charCodeAt(0) & 255);
  let lv = String(ecLevel || 'M').toUpperCase() === 'L' ? 'L' : 'M';
  const fit = (k) => SP[k].findIndex(([, a, b, c = 0, d = 0]) => bytes.length <= a * b + c * d - 2) + 1;
  let ver = fit(lv);
  if (!ver && lv === 'M') { lv = 'L'; ver = fit('L'); }
  if (!ver) throw new Error('QR payload exceeds Version 9 capacity');
  const n = ver * 4 + 17;
  const base = Array.from({ length: n }, () => new Uint8Array(n)), fn = Array.from({ length: n }, () => new Uint8Array(n));
  const set = (r, c, v) => { if (r >= 0 && r < n && c >= 0 && c < n) { base[r][c] = v ? 1 : 0; fn[r][c] = 1; } };
  for (const [fr, fc] of [[0, 0], [0, n - 7], [n - 7, 0]])
    for (let dr = -1; dr <= 7; dr += 1) for (let dc = -1; dc <= 7; dc += 1)
      set(fr + dr, fc + dc, dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (!dr || dr === 6 || !dc || dc === 6 || (dr > 1 && dr < 5 && dc > 1 && dc < 5)));
  for (let i = 8; i < n - 8; i += 1) { set(6, i, !(i & 1)); set(i, 6, !(i & 1)); }
  for (const ar of AL[ver - 1]) for (const ac of AL[ver - 1]) if (!fn[ar][ac])
    for (let dr = -2; dr <= 2; dr += 1) for (let dc = -2; dc <= 2; dc += 1) set(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  for (let i = 0; i < 15; i += 1) { set(FC[i][0], FC[i][1], 0); if (i < 7) set(n - 1 - i, 8, 0); else set(8, n - 15 + i, 0); }
  set(n - 8, 8, 1);
  if (ver >= 7) {
    const vb = bch(ver, 12, 0x1f25);
    for (let i = 0; i < 18; i += 1) { const bit = (vb >> i) & 1, r = (i / 3) | 0, c = n - 11 + (i % 3); set(r, c, bit); set(c, r, bit); }
  }
  const bits = [];
  for (const w of cwOf(bytes, SP[lv][ver - 1])) for (let i = 7; i >= 0; i -= 1) bits.push((w >> i) & 1);
  for (let col = n - 1, bi = 0; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    const up = !(((n - 1 - col) >> 1) & 1);
    for (let st = 0; st < n; st += 1) {
      const r = up ? n - 1 - st : st;
      for (let d = 0; d < 2; d += 1) if (!fn[r][col - d]) base[r][col - d] = bi < bits.length ? bits[bi++] : 0;
    }
  }
  let bestM = 0, bestS = Infinity, bestG = null;
  for (let m = 0; m < 8; m += 1) {
    const g = base.map((r) => r.slice());
    for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (!fn[r][c] && MK[m](r, c)) g[r][c] ^= 1;
    const fmt = bch(((lv === 'L' ? 1 : 0) << 3) | m, 10, 0x537) ^ 0x5412;
    for (let i = 0; i < 15; i += 1) { const b = (fmt >> (14 - i)) & 1; g[FC[i][0]][FC[i][1]] = b; if (i < 7) g[n - 1 - i][8] = b; else g[8][n - 15 + i] = b; }
    const sc = pen(g, n);
    if (sc < bestS) { bestS = sc; bestM = m; bestG = g; }
  }
  return { version: ver, size: n, ecLevel: lv, mask: bestM, modules: bestG.map((r) => Array.from(r)) };
}

export function generateQrPath(text, options = {}) {
  const qr = generateQrMatrix(text, options), q = Number.isInteger(options.quietZone) && options.quietZone >= 0 ? options.quietZone : 4, p = [];
  for (let r = 0; r < qr.size; r += 1) for (let c = 0; c < qr.size; c += 1) if (qr.modules[r][c]) p.push(`M${c + q} ${r + q}h1v1h-1z`);
  return { ...qr, quietZone: q, viewSize: qr.size + q * 2, path: p.join('') };
}

export function generateQrSvg(text, options = {}) {
  const { size = 128, fg = '#0A1829', bg = '#FFFFFF', title = 'QR Code', className = '' } = options;
  const { viewSize, path } = generateQrPath(text, options);
  const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Number(size) || 128}" height="${Number(size) || 128}" viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges" role="img" aria-label="${esc(title)}"${className ? ` class="${esc(className)}"` : ''}><rect width="${viewSize}" height="${viewSize}" fill="${esc(bg)}"/><path d="${path}" fill="${esc(fg)}"/></svg>`;
}

export function generateQrDataUrl(text, options = {}) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(generateQrSvg(text, options))}`;
}
