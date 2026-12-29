import { describe, it, expect } from 'vitest';
import zlib from 'node:zlib';
import {
  readXlsxWorkbook,
  xlsxSheetToCsvText,
  parseVcf,
  parseRosterText,
  looksLikeDelimitedTable,
} from '../../src/lib/commander/memberImportReaders.js';

// ---------------------------------------------------------------------------
// Tiny ZIP writer for building real .xlsx bytes in the test
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(files, { method = 8 } = {}) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = enc.encode(name);
    const raw = enc.encode(content);
    const data = method === 8 ? new Uint8Array(zlib.deflateRawSync(raw)) : raw;
    const crc = crc32(raw);

    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + 22);
  let p = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function buildXlsx({ sheets, sharedStrings = [], styles = null, date1904 = false }, zipOptions) {
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>',
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?><workbook ${NS}>${date1904 ? '<workbookPr date1904="1"/>' : '<workbookPr/>'}<sheets>${sheets
      .map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map((s, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join('')}<Relationship Id="rId90" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId91" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/sharedStrings.xml': `<?xml version="1.0" encoding="UTF-8"?><sst ${NS} count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">${sharedStrings
      .map((s) => (s.startsWith('<') ? `<si>${s}</si>` : `<si><t>${s}</t></si>`))
      .join('')}</sst>`,
    'xl/styles.xml': styles || `<?xml version="1.0" encoding="UTF-8"?><styleSheet ${NS}><cellXfs count="1"><xf numFmtId="0" fontId="0"/></cellXfs></styleSheet>`,
  };
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<?xml version="1.0" encoding="UTF-8"?><worksheet ${NS}><sheetData>${s.data}</sheetData></worksheet>`;
  });
  return buildZip(files, zipOptions);
}

const inflateRaw = async (u8) => new Uint8Array(zlib.inflateRawSync(u8));

const DATE_STYLES = `<?xml version="1.0" encoding="UTF-8"?><styleSheet ${NS}><numFmts count="1"><numFmt numFmtId="164" formatCode="mm/dd/yyyy"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`;

describe('readXlsxWorkbook', () => {
  it('reads shared strings, rich text, inline strings, numbers and booleans', async () => {
    const bytes = buildXlsx({
      sharedStrings: ['Name', 'Phone', 'Chris M', '<r><rPr><b/></rPr><t>Sarah</t></r><r><t xml:space="preserve"> K</t></r>'],
      sheets: [{
        name: 'Players',
        data:
          '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>Active</t></is></c></row>'
          + '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>5125550142</v></c><c r="C2" t="b"><v>1</v></c></row>'
          + '<row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><v>12.5</v></c><c r="C3" t="b"><v>0</v></c></row>'
          + '<row r="4"><c r="A4" t="str"><f>A1</f><v>Formula Text</v></c></row>',
      }],
    });
    const { sheets } = await readXlsxWorkbook(bytes, { inflateRaw });
    expect(sheets).toHaveLength(1);
    expect(sheets[0].name).toBe('Players');
    expect(sheets[0].rows).toEqual([
      ['Name', 'Phone', 'Active'],
      ['Chris M', '5125550142', 'TRUE'],
      ['Sarah K', '12.5', 'FALSE'],
      ['Formula Text', '', ''],
    ]);
  });

  it('turns gaps between cell references into empty strings and trims trailing empty rows', async () => {
    const bytes = buildXlsx({
      sheets: [{
        name: 'Gaps',
        data:
          '<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c><c r="C1" t="inlineStr"><is><t>c</t></is></c></row>'
          + '<row r="3"><c r="B3" t="inlineStr"><is><t>b</t></is></c></row>'
          + '<row r="5"><c r="A5" s="0"/></row><row r="6"></row>',
      }],
    });
    const { sheets } = await readXlsxWorkbook(bytes, { inflateRaw });
    expect(sheets[0].rows).toEqual([
      ['a', '', 'c'],
      ['', '', ''],
      ['', 'b', ''],
    ]);
  });

  it('returns two sheets with their names in workbook order', async () => {
    const bytes = buildXlsx({
      sheets: [
        { name: 'Members', data: '<row r="1"><c r="A1" t="inlineStr"><is><t>one</t></is></c></row>' },
        { name: 'Guests &amp; Friends', data: '<row r="1"><c r="A1" t="inlineStr"><is><t>two</t></is></c></row>' },
      ],
    });
    const { sheets } = await readXlsxWorkbook(bytes, { inflateRaw });
    expect(sheets.map((s) => s.name)).toEqual(['Members', 'Guests & Friends']);
    expect(sheets[1].rows).toEqual([['two']]);
  });

  // Excel serial 32277 is 1988-05-14 (32275 is 1988-05-12) in the 1900 system.
  it('converts built-in numFmt 14 and custom mm/dd/yyyy dates to YYYY-MM-DD', async () => {
    const bytes = buildXlsx({
      styles: DATE_STYLES,
      sheets: [{
        name: 'Dates',
        data: '<row r="1"><c r="A1" s="1"><v>32277</v></c><c r="B1" s="2"><v>32277</v></c><c r="C1" s="0"><v>32277</v></c><c r="D1" s="1"><v>61</v></c><c r="E1" s="1"><v>59</v></c></row>',
      }],
    });
    const { sheets } = await readXlsxWorkbook(bytes, { inflateRaw });
    expect(sheets[0].rows[0]).toEqual(['1988-05-14', '1988-05-14', '32277', '1900-03-01', '1900-02-28']);
  });

  it('honors the 1904 date system', async () => {
    const bytes = buildXlsx({
      styles: DATE_STYLES,
      date1904: true,
      sheets: [{ name: 'Mac', data: `<row r="1"><c r="A1" s="1"><v>${32277 - 1462}</v></c></row>` }],
    });
    const { sheets } = await readXlsxWorkbook(bytes, { inflateRaw });
    expect(sheets[0].rows[0][0]).toBe('1988-05-14');
  });

  it('decodes XML entities in shared and inline strings', async () => {
    const bytes = buildXlsx({
      sharedStrings: ['Tom &amp; Jerry &lt;VIP&gt;', 'O&apos;Neil &quot;Ace&quot; &#233;&#x41;'],
      sheets: [{
        name: 'Entities',
        data: '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>a &amp;&amp; b</t></is></c></row>',
      }],
    });
    const { sheets } = await readXlsxWorkbook(bytes, { inflateRaw });
    expect(sheets[0].rows[0]).toEqual(['Tom & Jerry <VIP>', 'O\'Neil "Ace" \u00e9A', 'a && b']);
  });

  it('rejects a sheet beyond 50,000 rows or 200 columns', async () => {
    const tallBytes = buildXlsx({ sheets: [{ name: 'Tall', data: '<row r="50001"><c r="A50001"><v>1</v></c></row>' }] });
    await expect(readXlsxWorkbook(tallBytes, { inflateRaw })).rejects.toThrow('Excel Sheet Is Too Large To Import');
    const wideBytes = buildXlsx({ sheets: [{ name: 'Wide', data: '<row r="1"><c r="GS1"><v>1</v></c></row>' }] });
    await expect(readXlsxWorkbook(wideBytes, { inflateRaw })).rejects.toThrow('Excel Sheet Is Too Large To Import');
    const okBytes = buildXlsx({ sheets: [{ name: 'Edge', data: '<row r="50000"><c r="GR50000"><v>1</v></c></row>' }] });
    const { sheets } = await readXlsxWorkbook(okBytes, { inflateRaw });
    expect(sheets[0].rows).toHaveLength(50000);
    expect(sheets[0].rows[49999]).toHaveLength(200);
  });

  it('reads stored (method 0) entries', async () => {
    const bytes = buildXlsx({
      sharedStrings: ['Stored'],
      sheets: [{ name: 'S', data: '<row r="1"><c r="A1" t="s"><v>0</v></c></row>' }],
    }, { method: 0 });
    const { sheets } = await readXlsxWorkbook(bytes.buffer, { inflateRaw });
    expect(sheets[0].rows).toEqual([['Stored']]);
  });

  it('inflates with the built-in DecompressionStream when no inflater is injected', async () => {
    const bytes = buildXlsx({
      sharedStrings: ['Native'],
      sheets: [{ name: 'N', data: '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>7</v></c></row>' }],
    });
    const { sheets } = await readXlsxWorkbook(bytes);
    expect(sheets[0].rows).toEqual([['Native', '7']]);
  });

  it('rejects files that are not workbooks and encrypted entries', async () => {
    await expect(readXlsxWorkbook(new Uint8Array([1, 2, 3]), { inflateRaw })).rejects.toThrow('Could Not Read Excel File');
    const bytes = buildXlsx({ sheets: [{ name: 'E', data: '' }] }, { method: 0 });
    // Flip the encryption flag on every central-directory entry.
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < bytes.length - 4; i += 1) {
      if (view.getUint32(i, true) === 0x02014b50) view.setUint16(i + 8, 1, true);
    }
    await expect(readXlsxWorkbook(bytes, { inflateRaw })).rejects.toThrow('Unsupported Excel File');
  });
});

describe('xlsxSheetToCsvText', () => {
  it('quotes cells containing comma, quote, CR or LF and doubles inner quotes', () => {
    const csv = xlsxSheetToCsvText([
      ['Name', 'Notes'],
      ['Smith, Jo', 'Says "hi"'],
      ['Line\nBreak', 'Carriage\rReturn'],
      ['plain', ''],
    ]);
    expect(csv).toBe('Name,Notes\r\n"Smith, Jo","Says ""hi"""\r\n"Line\nBreak","Carriage\rReturn"\r\nplain,');
  });
});

describe('parseVcf', () => {
  it('reads vCard 3.0 with N, FN, folded lines and prefers the CELL number', () => {
    const text = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'N:Morgan;Chris;;;',
      'FN:Chris Morgan',
      'TEL;TYPE=HOME,VOICE:+1 512 555 0100',
      'item1.TEL;TYPE=CELL:+1 512 555 0142',
      'EMAIL;TYPE=INTERNET:chris@example.com',
      'BDAY:19880514',
      'NOTE:Plays PLO\\, Tuesdays\\nBring',
      '  chips',
      'END:VCARD',
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Sarah Kim',
      'EMAIL:sa',
      ' rah@example.com',
      'BDAY:1990-02-03',
      'END:VCARD',
      'BEGIN:VCARD',
      'VERSION:3.0',
      'TEL:5125550000',
      'END:VCARD',
    ].join('\r\n');
    const result = parseVcf(text);
    expect(result.headers).toEqual(['Full Name', 'First Name', 'Last Name', 'Phone', 'Email', 'Date Of Birth', 'Notes']);
    expect(result.rows).toEqual([
      ['Chris Morgan', 'Chris', 'Morgan', '+1 512 555 0142', 'chris@example.com', '1988-05-14', 'Plays PLO, Tuesdays\nBring chips'],
      ['Sarah Kim', 'Sarah', 'Kim', '', 'sarah@example.com', '1990-02-03', ''],
    ]);
  });

  it('decodes vCard 2.1 QUOTED-PRINTABLE values with soft line breaks', () => {
    const text = [
      'BEGIN:VCARD',
      'VERSION:2.1',
      'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Mu=C3=B1oz;Jos=C3=A9;;;',
      'FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Jos=C3=A9 Mu=C3=B1oz',
      'TEL;CELL:512-555-0177',
      'NOTE;ENCODING=QUOTED-PRINTABLE:Regular at the=',
      ' Friday game',
      'BDAY:19880514',
      'END:VCARD',
    ].join('\n');
    const { rows } = parseVcf(text);
    expect(rows).toEqual([
      ['Jos\u00e9 Mu\u00f1oz', 'Jos\u00e9', 'Mu\u00f1oz', '512-555-0177', '', '1988-05-14', 'Regular at the Friday game'],
    ]);
  });
});

describe('parseRosterText', () => {
  it('reads a WhatsApp-style numbered RSVP list with emoji, phones, emails and bullets', () => {
    const text = [
      'RSVP List \u{1F0CF}',
      '1. Mike T \u{1F44D}\u{1F3FD}',
      '1) Chris M - 512-555-0142',
      '2) Sarah K (512) 555-0199 sarah@x.com',
      '#3 Dana | dana@poker.io',
      '(512) 555-0123',
      '- Alex R',
      '* Jamie L: +1 512.555.0188',
      '\u2022 Pat Q \u2705',
      '[x] Lee W',
      '',
      'Waitlist:',
    ].join('\n');
    const result = parseRosterText(text);
    expect(result.headers).toEqual(['Full Name', 'Phone', 'Email']);
    expect(result.rows).toEqual([
      ['Mike T', '', ''],
      ['Chris M', '512-555-0142', ''],
      ['Sarah K', '(512) 555-0199', 'sarah@x.com'],
      ['Dana', '', 'dana@poker.io'],
      ['Alex R', '', ''],
      ['Jamie L', '+1 512.555.0188', ''],
      ['Pat Q', '', ''],
      ['Lee W', '', ''],
    ]);
    expect(result.skippedLines).toBe(3);
  });

  it('skips header lines from sign-in sheets', () => {
    const result = parseRosterText('Sign-In Sheet\nName  Phone\nDate: 12/28\nRobin H 5125550111');
    expect(result.rows).toEqual([['Robin H', '5125550111', '']]);
    expect(result.skippedLines).toBe(3);
  });
});

describe('looksLikeDelimitedTable', () => {
  it('detects tab-separated text', () => {
    expect(looksLikeDelimitedTable('Name\tPhone\nChris\t512')).toBe(true);
  });

  it('detects comma-separated text with consistent columns', () => {
    expect(looksLikeDelimitedTable('Name,Phone,Email\nChris,5125550142,c@x.com')).toBe(true);
    expect(looksLikeDelimitedTable('Name;Phone;Email\nChris;512;')).toBe(true);
    expect(looksLikeDelimitedTable('"Smith, Jo",Phone,Email\n"Ann, B",512,a@x.com')).toBe(true);
  });

  it('treats free-text lists as not delimited', () => {
    expect(looksLikeDelimitedTable('1. Chris M\n2. Sarah K\n3. Dana')).toBe(false);
    expect(looksLikeDelimitedTable('Chris, Sarah, Mike, Dana\nsee you at 7')).toBe(false);
    expect(looksLikeDelimitedTable('')).toBe(false);
  });
});
