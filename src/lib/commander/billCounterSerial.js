/**
 * Cage Bill-Counter RS-232 WebSerial Denomination Frame Parser (#15 & #19)
 *
 * Parses commercial currency discriminator RS-232 / USB-Serial frames into
 * penny-exact `$100 / $50 / $20 / $10 / $5 / $1` denomination counts, banking
 * strap warnings (100 bills/strap), suspect/reject bill alerts, and checksum-verified
 * USD totals.
 *
 * Supported Commercial Formats:
 *  1. Cummins Allison JetScan (`JS,...`, `JETSCAN,...`, or tabular `$100 x 12 = $1200` / `DENOM 100 PCS 12`)
 *  2. Cassida (`CASSIDA,100,12,50,4...`, `D100=12;D50=4...`, or `C100:0012 ...`)
 *  3. Ribao (`RB|100:12|50:4...`, `RIBAO,...`, or fixed-frame `RB10000120500004...`)
 *  4. Generic CSV / line-delimited denomination frames (`100,12\n50,4...`)
 */

export const SUPPORTED_BILL_DENOMINATIONS = Object.freeze([100, 50, 20, 10, 5, 1]);
export const STANDARD_STRAP_BILL_COUNT = 100;
const ALL_USD_DENOMINATIONS = new Set([100, 50, 20, 10, 5, 2, 1]);

function emptyDenomCounts() {
  return { 100: 0, 50: 0, 20: 0, 10: 0, 5: 0, 1: 0 };
}

function stripSerialControlChars(raw) {
  if (raw === null || raw === undefined) return '';
  const text = Buffer.isBuffer(raw) || raw instanceof Uint8Array
    ? Buffer.from(raw).toString('utf8')
    : String(raw);
  // Strip STX (0x02), ETX (0x03), EOT (0x04), ACK (0x06), ESC sequences, NULs
  return text
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .trim();
}

function detectVendor(cleaned) {
  const upper = cleaned.toUpperCase();
  if (/^(?:JS\b|JETSCAN\b|CUMMINS\b)/i.test(upper) || /\bJETSCAN\b|\bCUMMINS\b|\bDENOM\s+\d+\s+PCS\b/i.test(upper)) {
    return 'cummins_jetscan';
  }
  if (/^(?:CASSIDA\b|CAS\b)/i.test(upper) || /(?:^|[;\s])D(?:100|50|20|10|5|1)=\d+/i.test(upper) || /\bC(?:100|050|020|010|005|001):\d{3,6}\b/i.test(upper)) {
    return 'cassida';
  }
  if (/^(?:RB\||RB\d{7}|RIBAO\b|BCS-?160\b)/i.test(upper)) {
    return 'ribao';
  }
  return 'generic';
}

function addCount(counts, extraTwoBillsRef, denomRaw, countRaw) {
  const denom = Number(denomRaw);
  const count = Number(countRaw);
  if (!Number.isInteger(denom) || !ALL_USD_DENOMINATIONS.has(denom)) return false;
  if (!Number.isFinite(count) || count < 0 || !Number.isInteger(count) || count > 1_000_000) {
    return 'INVALID_COUNT';
  }
  if (denom === 2) {
    extraTwoBillsRef.count += count;
    return true;
  }
  counts[denom] = (counts[denom] || 0) + count;
  return true;
}

/**
 * Compute standard 100-bill currency strap diagnostics & warnings.
 */
export function buildBillStrapWarnings(counts, { rejectCount = 0 } = {}) {
  const warnings = [];
  for (const denom of SUPPORTED_BILL_DENOMINATIONS) {
    const qty = Number(counts?.[denom]) || 0;
    if (qty <= 0) continue;
    const fullStraps = Math.floor(qty / STANDARD_STRAP_BILL_COUNT);
    const looseBills = qty % STANDARD_STRAP_BILL_COUNT;
    if (fullStraps >= 1 && looseBills > 0) {
      warnings.push({
        type: 'partial_strap',
        denomination: denom,
        count: qty,
        full_straps: fullStraps,
        loose_bills: looseBills,
        strap_value_dollars: fullStraps * STANDARD_STRAP_BILL_COUNT * denom,
        message: `$${denom} Stack Has ${fullStraps} Full Strap${fullStraps === 1 ? '' : 's'} (${fullStraps * STANDARD_STRAP_BILL_COUNT} Bills) Plus ${looseBills} Loose Bill${looseBills === 1 ? '' : 's'}. Band Full Straps Separately.`,
      });
    } else if (fullStraps > 1 && looseBills === 0) {
      warnings.push({
        type: 'multi_strap_verify',
        denomination: denom,
        count: qty,
        full_straps: fullStraps,
        loose_bills: 0,
        strap_value_dollars: fullStraps * STANDARD_STRAP_BILL_COUNT * denom,
        message: `$${denom} Count Equals ${fullStraps} Full Currency Straps ($${(fullStraps * STANDARD_STRAP_BILL_COUNT * denom).toLocaleString('en-US')}). Initial Each Strap Band.`,
      });
    }
  }
  if (rejectCount > 0) {
    warnings.push({
      type: 'reject_pocket_alert',
      denomination: 0,
      count: rejectCount,
      full_straps: 0,
      loose_bills: rejectCount,
      strap_value_dollars: 0,
      message: `${rejectCount} Suspect / Unreadable Bill${rejectCount === 1 ? '' : 's'} Diverted To Reject Pocket. Inspect Manually.`,
    });
  }
  return warnings;
}

/**
 * Parse a single RS-232 / WebSerial currency counter frame.
 * Fails closed (`valid: false`) on empty/corrupt frames, negative counts, or reported total mismatch.
 */
export function parseBillCounterFrame(rawInput) {
  const cleaned = stripSerialControlChars(rawInput);
  if (!cleaned) {
    return {
      valid: false,
      error_code: 'EMPTY_SERIAL_FRAME',
      error: 'Bill Counter Serial Frame Is Empty',
      vendor: 'unknown',
      counts: emptyDenomCounts(),
      total_bills: 0,
      total_cents: 0,
      total_dollars: 0,
      strap_warnings: [],
    };
  }

  const vendor = detectVendor(cleaned);
  const counts = emptyDenomCounts();
  const twoDollarRef = { count: 0 };
  let parsedPairs = 0;
  let reportedTotalCents = null;
  let reportedPieces = null;
  let rejectCount = 0;

  // Check for explicit JSON payload from modern smart counters / bridges
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    try {
      const obj = JSON.parse(cleaned);
      const src = obj?.counts && typeof obj.counts === 'object' ? obj.counts : obj;
      for (const d of [100, 50, 20, 10, 5, 2, 1]) {
        const val = src[d] ?? src[`$${d}`] ?? src[`d${d}`] ?? src[`D${d}`];
        if (val !== undefined) {
          const ok = addCount(counts, twoDollarRef, d, Number(val));
          if (ok === 'INVALID_COUNT') {
            return {
              valid: false,
              error_code: 'INVALID_BILL_COUNT',
              error: `Invalid Bill Count For $${d}`,
              vendor: obj?.vendor || vendor,
              counts: emptyDenomCounts(),
              total_bills: 0,
              total_cents: 0,
              total_dollars: 0,
              strap_warnings: [],
            };
          }
          if (ok) parsedPairs += 1;
        }
      }
      if (obj.total !== undefined || obj.total_dollars !== undefined) {
        reportedTotalCents = Math.round(Number(obj.total ?? obj.total_dollars) * 100);
      } else if (obj.total_cents !== undefined) {
        reportedTotalCents = Math.round(Number(obj.total_cents));
      }
      if (obj.rejects !== undefined) rejectCount = Math.max(0, Number(obj.rejects) || 0);
    } catch {
      return {
        valid: false,
        error_code: 'MALFORMED_JSON_FRAME',
        error: 'Malformed Bill Counter JSON Frame',
        vendor,
        counts: emptyDenomCounts(),
        total_bills: 0,
        total_cents: 0,
        total_dollars: 0,
        strap_warnings: [],
      };
    }
  }

  // Ribao fixed-width compact frame: e.g. RB100001205000040200025010000500500100010015 (3-digit denom + 4-digit count)
  if (parsedPairs === 0 && /^RB(?:\d{7})+$/i.test(cleaned.replace(/\s+/g, ''))) {
    const body = cleaned.replace(/\s+/g, '').slice(2);
    for (let i = 0; i + 7 <= body.length; i += 7) {
      const d = parseInt(body.slice(i, i + 3), 10);
      const c = parseInt(body.slice(i + 3, i + 7), 10);
      const ok = addCount(counts, twoDollarRef, d, c);
      if (ok && ok !== 'INVALID_COUNT') parsedPairs += 1;
    }
  }

  // Cassida alternating CSV: CASSIDA,100,12,50,4,20,25,10,5,5,10,1,15[,TOT,2015]
  if (parsedPairs === 0 && /^(?:CASSIDA|CAS|RIBAO|JETSCAN|JS)\s*,/i.test(cleaned) && !cleaned.includes(':') && !cleaned.includes('=')) {
    const tokens = cleaned.split(',').map((t) => t.trim()).filter(Boolean);
    for (let i = 1; i + 1 < tokens.length; i += 2) {
      const key = tokens[i].toUpperCase();
      const val = tokens[i + 1];
      if (key === 'TOT' || key === 'TOTAL' || key === 'SUM') {
        const n = Number(val.replace(/[$,]/g, ''));
        if (Number.isFinite(n)) reportedTotalCents = Math.round(n * 100);
      } else if (key === 'PCS' || key === 'CNT' || key === 'BILLS') {
        const n = parseInt(val, 10);
        if (Number.isFinite(n)) reportedPieces = n;
      } else if (key === 'REJ' || key === 'REJECT' || key === 'REJECTS') {
        rejectCount = Math.max(0, parseInt(val, 10) || 0);
      } else {
        const d = parseInt(key.replace(/^[DC$0]+/, '') || key.replace(/^\$/, ''), 10);
        const normD = key.replace(/^[DC$]/, '');
        const denomNum = parseInt(normD, 10);
        if (!/^-?\d+$/.test(val)) continue;
        const ok = addCount(counts, twoDollarRef, Number.isFinite(denomNum) ? denomNum : d, parseInt(val, 10));
        if (ok === 'INVALID_COUNT') {
          return {
            valid: false,
            error_code: 'INVALID_BILL_COUNT',
            error: `Negative Or Out-Of-Bounds Bill Count In Serial Frame`,
            vendor,
            counts: emptyDenomCounts(),
            total_bills: 0,
            total_cents: 0,
            total_dollars: 0,
            strap_warnings: [],
          };
        }
        if (ok) parsedPairs += 1;
      }
    }
  }

  // General token / multi-line scan for JetScan, Cassida D100=12 / C100:0012, Ribao RB|100:12|..., and print-port lines
  if (parsedPairs === 0) {
    // Extract explicit total / reject / piece metadata first
    const totMatch = /\b(?:TOT|TOTAL|AMOUNT|SUM)\s*[:=]\s*\$?([0-9,]+(?:\.\d{1,2})?)/i.exec(cleaned);
    if (totMatch) {
      const n = Number(totMatch[1].replace(/,/g, ''));
      if (Number.isFinite(n)) reportedTotalCents = Math.round(n * 100);
    }
    const pcsMatch = /\b(?:PCS|PIECES|BILLS|TOTAL\s+PCS)\s*[:=]\s*(\d+)/i.exec(cleaned);
    if (pcsMatch) {
      reportedPieces = parseInt(pcsMatch[1], 10);
    }
    const rejMatch = /\b(?:REJ|REJECT|REJECTS|SUSPECT)\s*[:=]\s*(\d+)/i.exec(cleaned);
    if (rejMatch) {
      rejectCount = Math.max(0, parseInt(rejMatch[1], 10) || 0);
    }

    // Pattern A: Tabular Cummins print format e.g. "$100 x 12 = $1,200" or "DENOM 100 PCS 12"
    const tabularRe = /(?:\$\s*(100|50|20|10|5|2|1)\s*[xX*]\s*(-?\d+))|(?:\bDENOM\s+\$?(100|50|20|10|5|2|1)\s+(?:PCS|CNT|QTY)\s+(-?\d+))/gi;
    let m;
    const consumedSpans = [];
    while ((m = tabularRe.exec(cleaned)) !== null) {
      const d = parseInt(m[1] || m[3], 10);
      const c = parseInt(m[2] || m[4], 10);
      const ok = addCount(counts, twoDollarRef, d, c);
      if (ok === 'INVALID_COUNT') {
        return {
          valid: false,
          error_code: 'INVALID_BILL_COUNT',
          error: 'Negative Or Out-Of-Bounds Bill Count In Tabular Frame',
          vendor,
          counts: emptyDenomCounts(),
          total_bills: 0,
          total_cents: 0,
          total_dollars: 0,
          strap_warnings: [],
        };
      }
      if (ok) {
        parsedPairs += 1;
        consumedSpans.push([m.index, m.index + m[0].length]);
      }
    }

    // Pattern B: Key-value tokens (`100:12`, `D100=12`, `C050:0004`, `$20:25`, or CSV line `100,12`)
    if (parsedPairs === 0) {
      const segments = cleaned.split(/[|;\r\n]+/).flatMap((line) => {
        // Keep `100,12` single pair lines intact, split multi-pair comma lists like `JS,100:12,50:4`
        if (line.includes(':') || line.includes('=')) {
          return line.split(',');
        }
        return [line];
      });

      for (const seg of segments) {
        const s = seg.trim();
        if (!s) continue;
        const kv = /^(?:[DC$])?0*(100|50|20|10|5|2|1)\s*[:=,]\s*(-?\d+)$/i.exec(s);
        if (!kv) continue;
        const d = parseInt(kv[1], 10);
        const c = parseInt(kv[2], 10);
        const ok = addCount(counts, twoDollarRef, d, c);
        if (ok === 'INVALID_COUNT') {
          return {
            valid: false,
            error_code: 'INVALID_BILL_COUNT',
            error: `Negative Or Out-Of-Bounds Bill Count For $${d}`,
            vendor,
            counts: emptyDenomCounts(),
            total_bills: 0,
            total_cents: 0,
            total_dollars: 0,
            strap_warnings: [],
          };
        }
        if (ok) parsedPairs += 1;
      }
    }
  }

  if (parsedPairs === 0) {
    return {
      valid: false,
      error_code: 'UNRECOGNIZED_SERIAL_FRAME',
      error: 'Unrecognized Bill Counter RS-232 Frame Format',
      vendor,
      counts: emptyDenomCounts(),
      total_bills: 0,
      total_cents: 0,
      total_dollars: 0,
      strap_warnings: [],
    };
  }

  let totalBills = twoDollarRef.count;
  let totalCents = twoDollarRef.count * 200;
  for (const denom of SUPPORTED_BILL_DENOMINATIONS) {
    const qty = counts[denom] || 0;
    totalBills += qty;
    totalCents += qty * denom * 100;
  }

  if (reportedTotalCents !== null && reportedTotalCents !== totalCents) {
    return {
      valid: false,
      error_code: 'FRAME_TOTAL_MISMATCH',
      error: `Bill Counter Checksum Mismatch: Denomination Sum ($${(totalCents / 100).toFixed(2)}) != Machine Total ($${(reportedTotalCents / 100).toFixed(2)})`,
      vendor,
      counts,
      two_dollar_bills: twoDollarRef.count,
      total_bills: totalBills,
      total_cents: totalCents,
      total_dollars: totalCents / 100,
      reported_total_cents: reportedTotalCents,
      checksum_mismatch: true,
      strap_warnings: [],
    };
  }

  if (reportedPieces !== null && reportedPieces !== totalBills) {
    return {
      valid: false,
      error_code: 'FRAME_PIECE_COUNT_MISMATCH',
      error: `Bill Counter Piece Count Mismatch: Summed Bills (${totalBills}) != Machine Piece Count (${reportedPieces})`,
      vendor,
      counts,
      two_dollar_bills: twoDollarRef.count,
      total_bills: totalBills,
      total_cents: totalCents,
      total_dollars: totalCents / 100,
      reported_pieces: reportedPieces,
      checksum_mismatch: true,
      strap_warnings: [],
    };
  }

  const strapWarnings = buildBillStrapWarnings(counts, { rejectCount });

  return {
    valid: true,
    vendor,
    counts,
    ...(twoDollarRef.count > 0 ? { two_dollar_bills: twoDollarRef.count } : {}),
    reject_count: rejectCount,
    total_bills: totalBills,
    total_cents: totalCents,
    total_dollars: totalCents / 100,
    ...(reportedTotalCents !== null ? { reported_total_cents: reportedTotalCents } : {}),
    checksum_mismatch: false,
    strap_warnings: strapWarnings,
  };
}

/**
 * Stateful WebSerial RS-232 chunk accumulator splitting incoming byte chunks on
 * ETX (`\x03`) or newline (`\r\n` / `\n`) boundaries and emitting parsed frames.
 */
export function createBillCounterStreamAccumulator(onFrame, { maxBufferBytes = 16384 } = {}) {
  let buffer = '';
  return {
    pushChunk(chunk) {
      const str = Buffer.isBuffer(chunk) || chunk instanceof Uint8Array
        ? Buffer.from(chunk).toString('utf8')
        : String(chunk ?? '');
      buffer += str;
      if (buffer.length > maxBufferBytes) {
        buffer = buffer.slice(-maxBufferBytes);
      }
      const emitted = [];
      // Prefer ETX framing when present; otherwise split complete lines ending in \n or \r
      while (buffer.includes('\x03') || buffer.includes('\n')) {
        const etxIdx = buffer.indexOf('\x03');
        const nlIdx = buffer.indexOf('\n');
        const splitIdx = etxIdx >= 0 && (nlIdx < 0 || etxIdx < nlIdx) ? etxIdx : nlIdx;
        const rawFrame = buffer.slice(0, splitIdx).trim();
        buffer = buffer.slice(splitIdx + 1);
        if (!rawFrame) continue;
        const parsed = parseBillCounterFrame(rawFrame);
        emitted.push(parsed);
        if (typeof onFrame === 'function') onFrame(parsed, rawFrame);
      }
      return emitted;
    },
    flush() {
      const rest = buffer.trim();
      buffer = '';
      if (!rest) return null;
      const parsed = parseBillCounterFrame(rest);
      if (typeof onFrame === 'function') onFrame(parsed, rest);
      return parsed;
    },
    reset() {
      buffer = '';
    },
  };
}

export default {
  SUPPORTED_BILL_DENOMINATIONS,
  STANDARD_STRAP_BILL_COUNT,
  parseBillCounterFrame,
  buildBillStrapWarnings,
  createBillCounterStreamAccumulator,
};
