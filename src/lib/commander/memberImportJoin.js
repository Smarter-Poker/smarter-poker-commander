/**
 * Multi-file roster join utility for Member Import (Wave 3).
 *
 * Pure, browser-safe table merge that joins a secondary CSV/XLSX table
 * (such as comp balances, bans, or status exports) into a primary roster
 * table before Step 3 preview.
 */

/**
 * Normalize a join key value according to the selected key type.
 *
 * @param {unknown} value
 * @param {'member_number'|'email'|'phone'} [keyType='member_number']
 * @returns {string}
 */
export function normalizeJoinKey(value, keyType = 'member_number') {
  if (value === null || value === undefined) return '';
  const raw = String(value).trim();
  if (!raw) return '';

  if (keyType === 'member_number') {
    return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  if (keyType === 'email') {
    return raw.toLowerCase();
  }

  if (keyType === 'phone') {
    const digits = raw.replace(/\D/g, '');
    if (digits.length === 11 && digits.startsWith('1')) {
      return digits.slice(1);
    }
    if (digits.length >= 7 && digits.length <= 15) {
      return digits;
    }
    return '';
  }

  return raw.toLowerCase();
}

/**
 * Resolve a column reference (either numeric index or header name) to an index.
 *
 * @param {string[]} headers
 * @param {number|string} colRef
 * @returns {number}
 */
function resolveColumnIndex(headers, colRef) {
  if (typeof colRef === 'number' && Number.isInteger(colRef)) {
    return colRef >= 0 && colRef < headers.length ? colRef : -1;
  }
  if (typeof colRef === 'string') {
    const exact = headers.indexOf(colRef);
    if (exact !== -1) return exact;
    const needle = colRef.trim().toLowerCase();
    return headers.findIndex((h) => String(h || '').trim().toLowerCase() === needle);
  }
  return -1;
}

/**
 * Ensure a generated header name does not collide with existing headers.
 *
 * @param {string} baseName
 * @param {Set<string>} usedLower
 * @returns {string}
 */
function makeUniqueHeader(baseName, usedLower) {
  let candidate = baseName;
  let suffix = 2;
  while (usedLower.has(candidate.trim().toLowerCase())) {
    candidate = `${baseName} ${suffix}`;
    suffix += 1;
  }
  usedLower.add(candidate.trim().toLowerCase());
  return candidate;
}

/**
 * Join a secondary roster table into a primary roster table on a shared key.
 *
 * - Skips the secondary join key column.
 * - When a secondary header matches a primary header case-insensitively:
 *   - Blank primary cells are filled from the matched secondary row.
 *   - If both primary and secondary have non-blank data on at least one matched
 *     row, an additional column with `' (Joined)'` appended is included so no
 *     secondary data is overwritten or lost.
 * - Non-colliding secondary columns are appended directly.
 *
 * @param {{ headers: string[], rows: string[][] }} primary
 * @param {{ headers: string[], rows: string[][] }} secondary
 * @param {{ primaryKeyCol: number|string, secondaryKeyCol: number|string, keyType?: 'member_number'|'email'|'phone' }} options
 * @returns {{
 *   headers: string[],
 *   rows: string[][],
 *   stats: {
 *     matched: number,
 *     unmatchedPrimary: number,
 *     unmatchedSecondary: number,
 *     duplicateSecondaryKeys: number
 *   }
 * }}
 */
export function joinRosterTables(primary, secondary, options = {}) {
  const primaryHeaders = Array.isArray(primary?.headers) ? primary.headers.map((h) => String(h ?? '')) : [];
  const primaryRows = Array.isArray(primary?.rows) ? primary.rows : [];
  const secondaryHeaders = Array.isArray(secondary?.headers) ? secondary.headers.map((h) => String(h ?? '')) : [];
  const secondaryRows = Array.isArray(secondary?.rows) ? secondary.rows : [];

  const keyType = options?.keyType || 'member_number';
  const pKeyIdx = resolveColumnIndex(primaryHeaders, options?.primaryKeyCol);
  const sKeyIdx = resolveColumnIndex(secondaryHeaders, options?.secondaryKeyCol);

  if (pKeyIdx === -1 || sKeyIdx === -1) {
    return {
      headers: [...primaryHeaders],
      rows: primaryRows.map((r) => primaryHeaders.map((_, i) => String(r?.[i] ?? ''))),
      stats: {
        matched: 0,
        unmatchedPrimary: primaryRows.length,
        unmatchedSecondary: secondaryRows.length,
        duplicateSecondaryKeys: 0,
      },
    };
  }

  // Index secondary rows by normalized join key (first occurrence wins).
  const secondaryIndex = new Map();
  let duplicateSecondaryKeys = 0;
  let emptySecondaryKeyRows = 0;

  for (let i = 0; i < secondaryRows.length; i += 1) {
    const row = Array.isArray(secondaryRows[i]) ? secondaryRows[i] : [];
    const key = normalizeJoinKey(row[sKeyIdx], keyType);
    if (!key) {
      emptySecondaryKeyRows += 1;
      continue;
    }
    if (secondaryIndex.has(key)) {
      duplicateSecondaryKeys += 1;
      continue;
    }
    secondaryIndex.set(key, { row, matched: false });
  }

  // Match each primary row against the secondary index.
  let matched = 0;
  let unmatchedPrimary = 0;
  const matchedSecondaryByPrimaryIdx = new Array(primaryRows.length).fill(null);

  for (let i = 0; i < primaryRows.length; i += 1) {
    const row = Array.isArray(primaryRows[i]) ? primaryRows[i] : [];
    const key = normalizeJoinKey(row[pKeyIdx], keyType);
    const entry = key ? secondaryIndex.get(key) : null;
    if (entry) {
      entry.matched = true;
      matchedSecondaryByPrimaryIdx[i] = entry.row;
      matched += 1;
    } else {
      unmatchedPrimary += 1;
    }
  }

  let unmatchedSecondary = emptySecondaryKeyRows;
  for (const entry of secondaryIndex.values()) {
    if (!entry.matched) unmatchedSecondary += 1;
  }

  // Map primary headers case-insensitively (skip blank/whitespace headers so they never falsely collide).
  const primaryHeaderMap = new Map();
  const usedHeadersLower = new Set();
  for (let i = 0; i < primaryHeaders.length; i += 1) {
    const lower = primaryHeaders[i].trim().toLowerCase();
    if (lower) {
      if (!primaryHeaderMap.has(lower)) {
        primaryHeaderMap.set(lower, i);
      }
      usedHeadersLower.add(lower);
    }
  }

  // Determine how each secondary column merges into the output table.
  const outHeaders = [...primaryHeaders];
  const fillOperations = []; // { pIdx, sIdx }
  const appendColumns = []; // { sIdx }
  const matchedPrimaryCols = new Set();

  for (let sIdx = 0; sIdx < secondaryHeaders.length; sIdx += 1) {
    if (sIdx === sKeyIdx) continue;
    const rawHeader = String(secondaryHeaders[sIdx] ?? '').trim();
    const sHeader = rawHeader || `Column ${sIdx + 1}`;
    const lower = sHeader.toLowerCase();

    if (rawHeader && primaryHeaderMap.has(lower) && !matchedPrimaryCols.has(primaryHeaderMap.get(lower))) {
      const pIdx = primaryHeaderMap.get(lower);
      matchedPrimaryCols.add(pIdx);
      fillOperations.push({ pIdx, sIdx });

      // Check whether both primary and secondary carry data on any matched row.
      let bothHaveData = false;
      for (let rIdx = 0; rIdx < primaryRows.length; rIdx += 1) {
        const secRow = matchedSecondaryByPrimaryIdx[rIdx];
        if (!secRow) continue;
        const pVal = String(primaryRows[rIdx]?.[pIdx] ?? '').trim();
        const sVal = String(secRow[sIdx] ?? '').trim();
        if (pVal && sVal) {
          bothHaveData = true;
          break;
        }
      }

      if (bothHaveData) {
        outHeaders.push(makeUniqueHeader(`${sHeader} (Joined)`, usedHeadersLower));
        appendColumns.push({ sIdx });
      }
    } else {
      outHeaders.push(makeUniqueHeader(sHeader, usedHeadersLower));
      appendColumns.push({ sIdx });
    }
  }

  // Build merged output rows.
  const outRows = primaryRows.map((rawRow, rIdx) => {
    const pRow = Array.isArray(rawRow) ? rawRow : [];
    const merged = primaryHeaders.map((_, i) => String(pRow[i] ?? ''));
    const secRow = matchedSecondaryByPrimaryIdx[rIdx];

    if (secRow) {
      for (let f = 0; f < fillOperations.length; f += 1) {
        const { pIdx, sIdx } = fillOperations[f];
        if (!merged[pIdx].trim()) {
          const sVal = String(secRow[sIdx] ?? '');
          if (sVal.trim()) {
            merged[pIdx] = sVal;
          }
        }
      }
    }

    for (let a = 0; a < appendColumns.length; a += 1) {
      const { sIdx } = appendColumns[a];
      merged.push(secRow ? String(secRow[sIdx] ?? '') : '');
    }

    return merged;
  });

  return {
    headers: outHeaders,
    rows: outRows,
    stats: {
      matched,
      unmatchedPrimary,
      unmatchedSecondary,
      duplicateSecondaryKeys,
    },
  };
}

export default {
  normalizeJoinKey,
  joinRosterTables,
};
