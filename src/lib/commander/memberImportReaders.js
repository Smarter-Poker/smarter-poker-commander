/**
 * Member Import readers: turn an Excel workbook (.xlsx), a contacts export
 * (.vcf) or a pasted player list into plain rows of strings that the existing
 * CSV import path can map and validate.
 *
 * Browser-safe and dependency-free: no fs, no zlib, no Buffer, no DOMParser.
 * The xlsx reader parses the ZIP container and the SpreadsheetML parts with
 * string scanning so the same code runs in the browser and in Node tests.
 */

const MAX_SHEET_ROWS = 50000;
const MAX_SHEET_COLUMNS = 200;

const UNSUPPORTED_EXCEL = 'Unsupported Excel File';
const UNREADABLE_EXCEL = 'Could Not Read Excel File';
const TOO_LARGE_SHEET = 'Excel Sheet Is Too Large To Import';

// ---------------------------------------------------------------------------
// Shared text helpers
// ---------------------------------------------------------------------------

const utf8Decoder = new TextDecoder('utf-8');

function decodeXmlEntities(text) {
  if (!text || text.indexOf('&') === -1) return text || '';
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, body) => {
    switch (body) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      default: {
        const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
    }
  });
}

/** Excel escapes control characters in strings as _xHHHH_. */
function decodeExcelEscapes(text) {
  if (!text || text.indexOf('_x') === -1) return text;
  return text.replace(/_x([0-9a-fA-F]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function parseAttributes(source) {
  const out = {};
  if (!source) return out;
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    out[m[1]] = decodeXmlEntities(m[2] !== undefined ? m[2] : m[3]);
  }
  return out;
}

/** Remove namespace prefixes from element names (<x:row> becomes <row>). */
function stripElementPrefixes(xml) {
  return xml.replace(/<(\/?)[A-Za-z_][\w.-]*:/g, '<$1');
}

/** Concatenated text of every <t> element in a fragment, skipping phonetic runs. */
function collectTextRuns(fragment) {
  if (!fragment) return '';
  const cleaned = fragment.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let text = '';
  let m;
  while ((m = re.exec(cleaned)) !== null) text += m[1];
  return decodeExcelEscapes(decodeXmlEntities(text));
}

// ---------------------------------------------------------------------------
// ZIP container
// ---------------------------------------------------------------------------

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error(UNREADABLE_EXCEL);
}

function readZipDirectory(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = bytes.byteLength;
  if (length < 22) throw new Error(UNREADABLE_EXCEL);

  let eocd = -1;
  const stop = Math.max(0, length - 22 - 65535);
  for (let i = length - 22; i >= stop; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error(UNREADABLE_EXCEL);

  const entryCount = view.getUint16(eocd + 10, true);
  const directorySize = view.getUint32(eocd + 12, true);
  const directoryOffset = view.getUint32(eocd + 16, true);
  if (entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    throw new Error(UNSUPPORTED_EXCEL);
  }
  if (directoryOffset + directorySize > length) throw new Error(UNREADABLE_EXCEL);

  const entries = new Map();
  let p = directoryOffset;
  for (let n = 0; n < entryCount; n += 1) {
    if (p + 46 > length || view.getUint32(p, true) !== 0x02014b50) throw new Error(UNREADABLE_EXCEL);
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const uncompressedSize = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = utf8Decoder.decode(bytes.subarray(p + 46, p + 46 + nameLength));
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error(UNSUPPORTED_EXCEL);
    }
    entries.set(name, { name, flags, method, compressedSize, uncompressedSize, localOffset });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return { view, entries };
}

async function inflateWithStream(data) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This Browser Cannot Open Excel Files');
  }
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

async function readZipEntry(bytes, zip, entry, inflateRaw) {
  if (entry.flags & 0x1) throw new Error(UNSUPPORTED_EXCEL);
  const p = entry.localOffset;
  if (p + 30 > bytes.byteLength || zip.view.getUint32(p, true) !== 0x04034b50) {
    throw new Error(UNREADABLE_EXCEL);
  }
  const nameLength = zip.view.getUint16(p + 26, true);
  const extraLength = zip.view.getUint16(p + 28, true);
  const start = p + 30 + nameLength + extraLength;
  const end = start + entry.compressedSize;
  if (end > bytes.byteLength) throw new Error(UNREADABLE_EXCEL);
  const data = bytes.subarray(start, end);
  if (entry.method === 0) return data;
  if (entry.method !== 8) throw new Error(UNSUPPORTED_EXCEL);
  const inflated = inflateRaw ? await inflateRaw(data) : await inflateWithStream(data);
  return toUint8Array(inflated);
}

// ---------------------------------------------------------------------------
// SpreadsheetML parts
// ---------------------------------------------------------------------------

const BUILT_IN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function isDateFormatCode(code) {
  if (!code) return false;
  const bare = String(code)
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')
    .replace(/[_*]./g, '');
  // Only the first section (positive numbers) decides.
  const section = bare.split(';')[0];
  if (!/[dmy]/i.test(section)) return false;
  // "h:mm" or "mm:ss" alone is a time, not a calendar date.
  if (!/[dy]/i.test(section) && /[hs]/i.test(section)) return false;
  return true;
}

function parseStyles(xml) {
  const dateStyles = new Set();
  if (!xml) return dateStyles;
  const customFormats = new Map();
  const fmtRe = /<numFmt\b([^>]*)\/?>/g;
  let m;
  while ((m = fmtRe.exec(xml)) !== null) {
    const attrs = parseAttributes(m[1]);
    customFormats.set(Number(attrs.numFmtId), attrs.formatCode || '');
  }
  const block = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
  if (!block) return dateStyles;
  const xfRe = /<xf\b([^>]*?)\/?>/g;
  let index = 0;
  while ((m = xfRe.exec(block[1])) !== null) {
    const id = Number(parseAttributes(m[1]).numFmtId || 0);
    const isDate = customFormats.has(id) ? isDateFormatCode(customFormats.get(id)) : BUILT_IN_DATE_FORMATS.has(id);
    if (isDate) dateStyles.add(index);
    index += 1;
  }
  return dateStyles;
}

function parseSharedStrings(xml) {
  const strings = [];
  if (!xml) return strings;
  const re = /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g;
  let m;
  while ((m = re.exec(xml)) !== null) strings.push(collectTextRuns(m[1] || ''));
  return strings;
}

function columnIndexFromRef(ref) {
  const m = /^\$?([A-Za-z]{1,4})/.exec(ref || '');
  if (!m) return -1;
  const letters = m[1].toUpperCase();
  let n = 0;
  for (let i = 0; i < letters.length; i += 1) n = n * 26 + (letters.charCodeAt(i) - 64);
  return n - 1;
}

function rowIndexFromRef(ref) {
  const m = /(\d+)$/.exec(ref || '');
  return m ? Number(m[1]) - 1 : -1;
}

function pad2(n) {
  return n < 10 ? `0${n}` : String(n);
}

function serialToIsoDate(serial, date1904) {
  if (!Number.isFinite(serial) || serial < 0) return null;
  let days = Math.floor(serial);
  let base;
  if (date1904) {
    base = Date.UTC(1904, 0, 1);
  } else {
    if (days < 1) return null;
    // Excel counts the nonexistent 1900-02-29 as serial 60.
    if (days >= 60) days -= 1;
    base = Date.UTC(1899, 11, 31);
  }
  const d = new Date(base + days * 86400000);
  const year = d.getUTCFullYear();
  if (year > 9999) return null;
  return `${String(year).padStart(4, '0')}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function formatNumber(raw) {
  const text = raw.trim();
  const n = Number(text);
  if (text === '' || !Number.isFinite(n)) return text;
  return String(Number(n.toPrecision(15)));
}

function cellValue(attrs, inner, context) {
  const type = attrs.t || 'n';
  if (type === 'inlineStr') {
    const is = /<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner);
    return is ? collectTextRuns(is[1]) : '';
  }
  const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(inner);
  if (!vMatch) return '';
  const raw = decodeXmlEntities(vMatch[1]);
  switch (type) {
    case 's': {
      const s = context.sharedStrings[Number(raw)];
      return s === undefined ? '' : s;
    }
    case 'b':
      return raw.trim() === '1' || raw.trim().toLowerCase() === 'true' ? 'TRUE' : 'FALSE';
    case 'str':
    case 'e':
      return decodeExcelEscapes(raw);
    case 'd': {
      const iso = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
      return iso ? iso[1] : raw.trim();
    }
    default: {
      const style = attrs.s === undefined ? 0 : Number(attrs.s);
      if (context.dateStyles.has(style)) {
        const iso = serialToIsoDate(Number(raw), context.date1904);
        if (iso) return iso;
      }
      return formatNumber(raw);
    }
  }
}

function parseWorksheet(xml, context) {
  const sheetData = /<sheetData\b[^>]*?(?:\/>|>([\s\S]*?)<\/sheetData>)/.exec(xml);
  const body = sheetData && sheetData[1] ? sheetData[1] : '';
  const rowsByIndex = new Map();
  let maxRow = -1;
  let maxColumn = -1;
  let nextRow = 0;

  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rm;
  while ((rm = rowRe.exec(body)) !== null) {
    const rowAttrs = parseAttributes(rm[1]);
    const rowIndex = rowAttrs.r ? Number(rowAttrs.r) - 1 : nextRow;
    nextRow = rowIndex + 1;
    const cellsXml = rm[2] || '';
    const cells = [];
    let nextColumn = 0;
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    while ((cm = cellRe.exec(cellsXml)) !== null) {
      const attrs = parseAttributes(cm[1]);
      let column = attrs.r ? columnIndexFromRef(attrs.r) : nextColumn;
      if (column < 0) column = nextColumn;
      nextColumn = column + 1;
      const value = cellValue(attrs, cm[2] || '', context);
      if (value === '') continue;
      if (column >= MAX_SHEET_COLUMNS || rowIndex >= MAX_SHEET_ROWS) throw new Error(TOO_LARGE_SHEET);
      cells[column] = value;
      if (column > maxColumn) maxColumn = column;
    }
    if (cells.length > 0) {
      rowsByIndex.set(rowIndex, cells);
      if (rowIndex > maxRow) maxRow = rowIndex;
    }
  }

  const rows = [];
  for (let r = 0; r <= maxRow; r += 1) {
    const source = rowsByIndex.get(r) || [];
    const row = new Array(maxColumn + 1);
    for (let c = 0; c <= maxColumn; c += 1) row[c] = source[c] === undefined ? '' : source[c];
    rows.push(row);
  }
  return rows;
}

function resolveTarget(baseDir, target) {
  if (!target) return '';
  if (target.startsWith('/')) return target.slice(1);
  const parts = (baseDir ? `${baseDir}/${target}` : target).split('/');
  const out = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function parseRelationships(xml, baseDir) {
  const map = new Map();
  if (!xml) return map;
  const re = /<Relationship\b([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const attrs = parseAttributes(m[1]);
    if (attrs.TargetMode === 'External') continue;
    map.set(attrs.Id, { type: attrs.Type || '', target: resolveTarget(baseDir, attrs.Target) });
  }
  return map;
}

/**
 * Read every worksheet of an .xlsx workbook into rows of strings.
 * Date-formatted numbers become YYYY-MM-DD; booleans become TRUE/FALSE;
 * gaps between referenced cells become empty strings; trailing empty rows
 * are dropped and every row is padded to the widest row.
 *
 * @param {ArrayBuffer|Uint8Array} input bytes of the .xlsx file
 * @param {{ inflateRaw?: (data: Uint8Array) => Promise<Uint8Array> }} [options]
 *   optional raw-deflate inflater; defaults to DecompressionStream('deflate-raw')
 * @returns {Promise<{ sheets: Array<{ name: string, rows: string[][] }> }>}
 * @throws {Error} 'Unsupported Excel File' (zip64, encrypted, unknown method),
 *   'Could Not Read Excel File' (not a workbook), or
 *   'Excel Sheet Is Too Large To Import' (over 50,000 rows or 200 columns)
 */
export async function readXlsxWorkbook(input, { inflateRaw } = {}) {
  const bytes = toUint8Array(input);
  const zip = readZipDirectory(bytes);

  async function readText(path) {
    const entry = zip.entries.get(path);
    if (!entry) return null;
    const data = await readZipEntry(bytes, zip, entry, inflateRaw);
    return stripElementPrefixes(utf8Decoder.decode(data));
  }

  let workbookPath = 'xl/workbook.xml';
  const rootRels = parseRelationships(await readText('_rels/.rels'), '');
  for (const rel of rootRels.values()) {
    if (/\/officeDocument$/.test(rel.type) && zip.entries.has(rel.target)) {
      workbookPath = rel.target;
      break;
    }
  }
  const workbookXml = await readText(workbookPath);
  if (!workbookXml) {
    if (zip.entries.has('EncryptedPackage') || zip.entries.has('EncryptionInfo')) throw new Error(UNSUPPORTED_EXCEL);
    throw new Error(UNREADABLE_EXCEL);
  }
  const slash = workbookPath.lastIndexOf('/');
  const baseDir = slash === -1 ? '' : workbookPath.slice(0, slash);
  const relsPath = `${baseDir ? `${baseDir}/` : ''}_rels/${workbookPath.slice(slash + 1)}.rels`;
  const rels = parseRelationships(await readText(relsPath), baseDir);

  const prMatch = /<workbookPr\b([^>]*?)\/?>/.exec(workbookXml);
  const prAttrs = prMatch ? parseAttributes(prMatch[1]) : {};
  const date1904 = prAttrs.date1904 === '1' || String(prAttrs.date1904).toLowerCase() === 'true';

  let sharedStringsPath = `${baseDir ? `${baseDir}/` : ''}sharedStrings.xml`;
  let stylesPath = `${baseDir ? `${baseDir}/` : ''}styles.xml`;
  for (const rel of rels.values()) {
    if (/\/sharedStrings$/.test(rel.type)) sharedStringsPath = rel.target;
    else if (/\/styles$/.test(rel.type)) stylesPath = rel.target;
  }

  const context = {
    sharedStrings: parseSharedStrings(await readText(sharedStringsPath)),
    dateStyles: parseStyles(await readText(stylesPath)),
    date1904,
  };

  const sheets = [];
  const sheetRe = /<sheet\b([^>]*?)\/?>/g;
  let m;
  while ((m = sheetRe.exec(workbookXml)) !== null) {
    const attrs = parseAttributes(m[1]);
    const relId = attrs['r:id'] || attrs.id || Object.keys(attrs).map((k) => (/:id$/.test(k) ? attrs[k] : null)).find(Boolean);
    const rel = rels.get(relId);
    if (!rel || (rel.type && !/\/worksheet$/.test(rel.type))) continue;
    const sheetXml = await readText(rel.target);
    if (sheetXml === null) continue;
    sheets.push({ name: attrs.name || `Sheet${sheets.length + 1}`, rows: parseWorksheet(sheetXml, context) });
  }
  return { sheets };
}

/**
 * Convert sheet rows to RFC 4180 CSV text (CRLF line endings). Cells that
 * contain a comma, double quote, CR or LF are quoted with inner quotes doubled.
 *
 * @param {Array<Array<string|number|boolean|null|undefined>>} rows
 * @returns {string}
 */
export function xlsxSheetToCsvText(rows) {
  if (!Array.isArray(rows)) return '';
  return rows
    .map((row) => (Array.isArray(row) ? row : [])
      .map((cell) => {
        const text = cell === null || cell === undefined ? '' : String(cell);
        return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
      })
      .join(','))
    .join('\r\n');
}

// ---------------------------------------------------------------------------
// vCard
// ---------------------------------------------------------------------------

const VCF_HEADERS = ['Full Name', 'First Name', 'Last Name', 'Phone', 'Email', 'Date Of Birth', 'Notes'];

function isQuotedPrintableLine(line) {
  const colon = line.indexOf(':');
  const head = colon === -1 ? line : line.slice(0, colon);
  return /(^|;)\s*(ENCODING=)?QUOTED-PRINTABLE\s*(;|$)/i.test(head);
}

function unfoldVcfLines(text) {
  const raw = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const lines = [];
  let current = null;
  for (const line of raw) {
    if (current !== null && current.endsWith('=') && isQuotedPrintableLine(current)) {
      // vCard 2.1 quoted-printable soft line break: the next line continues as is.
      current = current.slice(0, -1) + line;
    } else if (current !== null && /^[ \t]/.test(line)) {
      current += line.slice(1);
    } else {
      if (current !== null) lines.push(current);
      current = line;
    }
  }
  if (current !== null) lines.push(current);
  return lines;
}

function decodeQuotedPrintable(value, charset) {
  const bytes = [];
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '=' && /^[0-9A-Fa-f]{2}$/.test(value.slice(i + 1, i + 3))) {
      bytes.push(parseInt(value.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      const code = ch.charCodeAt(0);
      if (code < 0x80) bytes.push(code);
      else for (const b of new TextEncoder().encode(ch)) bytes.push(b);
    }
  }
  let decoder = utf8Decoder;
  if (charset) {
    try {
      decoder = new TextDecoder(charset);
    } catch {
      decoder = utf8Decoder;
    }
  }
  return decoder.decode(new Uint8Array(bytes));
}

function splitUnescaped(value, separator) {
  const parts = [];
  let current = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '\\' && i + 1 < value.length) {
      current += ch + value[i + 1];
      i += 1;
    } else if (ch === separator) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

function unescapeVcfText(value) {
  return value.replace(/\\([\\;,nN])/g, (_, ch) => (ch === 'n' || ch === 'N' ? '\n' : ch)).trim();
}

function parseVcfLine(line) {
  let inQuotes = false;
  let colon = -1;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '"') inQuotes = !inQuotes;
    else if (line[i] === ':' && !inQuotes) {
      colon = i;
      break;
    }
  }
  if (colon === -1) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const segments = splitUnescaped(head, ';');
  let name = segments.shift().trim();
  const dot = name.lastIndexOf('.');
  if (dot !== -1) name = name.slice(dot + 1);
  const types = new Set();
  let encoding = '';
  let charset = '';
  for (const segment of segments) {
    const eq = segment.indexOf('=');
    if (eq === -1) {
      const bare = segment.trim().toUpperCase();
      if (bare === 'QUOTED-PRINTABLE' || bare === 'BASE64' || bare === 'B') encoding = bare;
      else if (bare) types.add(bare);
      continue;
    }
    const key = segment.slice(0, eq).trim().toUpperCase();
    const val = segment.slice(eq + 1).trim().replace(/^"|"$/g, '');
    if (key === 'TYPE') {
      for (const t of val.split(',')) if (t.trim()) types.add(t.trim().toUpperCase());
    } else if (key === 'ENCODING') {
      encoding = val.toUpperCase();
    } else if (key === 'CHARSET') {
      charset = val;
    } else if (key === 'PREF') {
      types.add('PREF');
    }
  }
  const decoded = encoding === 'QUOTED-PRINTABLE' ? decodeQuotedPrintable(value, charset) : value;
  return { name: name.toUpperCase(), types, value: decoded };
}

function normalizeBirthday(raw) {
  const value = raw.trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (m) return value;
  return value;
}

function cardToRow(card) {
  let first = '';
  let last = '';
  let full = card.fn;
  if (card.n) {
    const parts = splitUnescaped(card.n, ';').map(unescapeVcfText);
    last = parts[0] || '';
    first = parts[1] || '';
  }
  if (!first && !last && full) {
    const tokens = full.split(/\s+/).filter(Boolean);
    if (tokens.length === 1) first = tokens[0];
    else {
      last = tokens.pop();
      first = tokens.join(' ');
    }
  }
  if (!full) full = [first, last].filter(Boolean).join(' ');
  if (!full && !first && !last) return null;

  const mobile = card.tels.find((t) => t.types.has('CELL') || t.types.has('MOBILE') || t.types.has('IPHONE'));
  const tel = (mobile || card.tels[0] || { value: '' }).value.replace(/^tel:/i, '').trim();
  return [full, first, last, tel, card.email, card.bday, card.note];
}

/**
 * Parse vCard 2.1, 3.0 or 4.0 text (one or many cards) into import rows.
 * Uses N for first/last name (falls back to splitting FN), the first mobile
 * TEL (else the first TEL), the first EMAIL, BDAY as YYYY-MM-DD when it is
 * YYYYMMDD or YYYY-MM-DD (else as written) and NOTE. Cards without any name
 * are skipped.
 *
 * @param {string} text contents of a .vcf file
 * @returns {{ headers: string[], rows: string[][] }}
 */
export function parseVcf(text) {
  const rows = [];
  let card = null;
  for (const line of unfoldVcfLines(text)) {
    const prop = parseVcfLine(line);
    if (!prop) continue;
    if (prop.name === 'BEGIN' && /^vcard$/i.test(prop.value.trim())) {
      card = { fn: '', n: '', tels: [], email: '', bday: '', note: '' };
      continue;
    }
    if (!card) continue;
    if (prop.name === 'END' && /^vcard$/i.test(prop.value.trim())) {
      const row = cardToRow(card);
      if (row) rows.push(row);
      card = null;
      continue;
    }
    switch (prop.name) {
      case 'FN':
        if (!card.fn) card.fn = unescapeVcfText(prop.value);
        break;
      case 'N':
        if (!card.n) card.n = prop.value;
        break;
      case 'TEL': {
        const value = unescapeVcfText(prop.value);
        if (value) card.tels.push({ value, types: prop.types });
        break;
      }
      case 'EMAIL':
        if (!card.email) card.email = unescapeVcfText(prop.value).replace(/^mailto:/i, '');
        break;
      case 'BDAY':
        if (!card.bday) card.bday = normalizeBirthday(unescapeVcfText(prop.value));
        break;
      case 'NOTE':
        if (!card.note) card.note = unescapeVcfText(prop.value);
        break;
      default:
        break;
    }
  }
  return { headers: VCF_HEADERS.slice(), rows };
}

// ---------------------------------------------------------------------------
// Pasted roster text
// ---------------------------------------------------------------------------

const ROSTER_HEADERS = ['Full Name', 'Phone', 'Email'];
const HEADER_EXACT = new Set([
  'name', 'names', 'player', 'players', 'full name', 'sign in', 'sign-in', 'signin',
  'sign in sheet', 'sign-in sheet', 'rsvp', 'rsvps', 'waitlist', 'wait list', 'list',
]);
const HEADER_PREFIXES = ['name', 'sign in', 'sign-in', 'signin', 'rsvp', 'waitlist', 'wait list', 'date:', 'player list'];

const PICTOGRAPHIC_RE = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u200D\uFE0E\uFE0F\u20E3]/gu;
const CHECKBOX_RE = /\[\s*[xX\u2713\u2714]?\s*\]|[\u2610\u2611\u2612\u2713\u2714\u2717\u2718\u274C\u2705]/g;
const LEADING_MARKER_RE = /^\s*(?:#\s*\d{1,4}\b[.):]?|\(\d{1,4}\)|\d{1,4}[.)\]](?!\d)|[-*+>\u2022\u00B7\u25CF\u25AA\u25E6\u2023\u2043\u2013\u2014\u2219\u25A0\u25A1\u25CB\u2192])\s*/u;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i;
const PHONE_RE = /(?<![\d])(?:\+\s?1[\s.-]?|1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?![\d])/;

function isHeaderLine(lowered) {
  if (HEADER_EXACT.has(lowered)) return true;
  return HEADER_PREFIXES.some((prefix) => {
    if (!lowered.startsWith(prefix)) return false;
    if (prefix.endsWith(':')) return true;
    const next = lowered.charAt(prefix.length);
    return next === '' || !/\p{L}/u.test(next);
  });
}

/**
 * Turn a pasted list of players (group-chat RSVP list, plain list, or OCR of
 * a sign-in sheet) into rows: one player per non-empty line. Numbering,
 * bullets, checkboxes and emoji are removed; the first email and the first
 * 10 or 11 digit phone number are pulled out; the rest is the name. Lines
 * without letters and header/footer lines are skipped and counted.
 *
 * @param {string} text pasted text
 * @returns {{ headers: string[], rows: string[][], skippedLines: number }}
 */
export function parseRosterText(text) {
  const rows = [];
  let skippedLines = 0;
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  for (const original of lines) {
    if (!original.trim()) continue;
    let line = original.replace(PICTOGRAPHIC_RE, ' ').replace(CHECKBOX_RE, ' ');
    for (let i = 0; i < 3; i += 1) {
      const next = line.replace(LEADING_MARKER_RE, '');
      if (next === line) break;
      line = next;
    }

    let email = '';
    const emailMatch = EMAIL_RE.exec(line);
    if (emailMatch) {
      email = emailMatch[0];
      line = line.slice(0, emailMatch.index) + ' ' + line.slice(emailMatch.index + email.length);
    }

    let phone = '';
    const phoneMatch = PHONE_RE.exec(line);
    if (phoneMatch) {
      phone = phoneMatch[0].trim();
      line = line.slice(0, phoneMatch.index) + ' ' + line.slice(phoneMatch.index + phoneMatch[0].length);
    }

    const name = line
      .replace(/\(\s*\)|<\s*>|\[\s*\]/g, ' ')
      .replace(/\s[-\u2013\u2014]+(?=\s|$)/g, ' ')
      .replace(/[:|,;]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[-\u2013\u2014.\s]+|[-\u2013\u2014.\s]+$/g, '')
      .trim();

    if (!/\p{L}/u.test(name) || isHeaderLine(name.toLowerCase()) || isHeaderLine(original.trim().toLowerCase())) {
      skippedLines += 1;
      continue;
    }
    rows.push([name, phone, email]);
  }
  return { headers: ROSTER_HEADERS.slice(), rows, skippedLines };
}

function countDelimiterOutsideQuotes(line, delimiter) {
  let count = 0;
  let inQuotes = false;
  for (const ch of line) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === delimiter && !inQuotes) count += 1;
  }
  return count;
}

/**
 * Decide whether pasted text is a spreadsheet-style table rather than a
 * free-text player list: true when the first non-empty line has a tab, or
 * at least two commas (or semicolons) and the second non-empty line has the
 * same count give or take one.
 *
 * @param {string} text pasted text
 * @returns {boolean}
 */
export function looksLikeDelimitedTable(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) return false;
  if (lines[0].includes('\t')) return true;
  if (lines.length < 2) return false;
  for (const delimiter of [',', ';']) {
    const first = countDelimiterOutsideQuotes(lines[0], delimiter);
    if (first < 2) continue;
    const second = countDelimiterOutsideQuotes(lines[1], delimiter);
    if (Math.abs(first - second) <= 1) return true;
  }
  return false;
}
