import { describe, it, expect } from 'vitest';
import { normalizeJoinKey, joinRosterTables } from '../../src/lib/commander/memberImportJoin';
import {
  escapeHtml,
  buildPreFlightSummaryCsv,
  buildOpeningBalanceCertificateHtml,
  buildQrBadgeSheetHtml,
} from '../../src/lib/commander/memberImportExports';
import { preprocessRosterImage } from '../../src/lib/commander/rosterPhotoOcr';

describe('memberImportJoin', () => {
  it('normalizes join keys for member_number, email, and phone', () => {
    expect(normalizeJoinKey('  m-1042 ', 'member_number')).toBe('M1042');
    expect(normalizeJoinKey('  Alice.Smith@Example.COM ', 'email')).toBe('alice.smith@example.com');
    expect(normalizeJoinKey('+1 (555) 234-5678', 'phone')).toBe('5552345678');
    expect(normalizeJoinKey('1-800-555-0199', 'phone')).toBe('8005550199');
    expect(normalizeJoinKey('+44 20 7946 0958', 'phone')).toBe('442079460958');
    expect(normalizeJoinKey('555-1234', 'phone')).toBe('5551234');
    expect(normalizeJoinKey('123', 'phone')).toBe('');
    expect(normalizeJoinKey('', 'member_number')).toBe('');
  });

  it('joins by member_number, fills blank cells, appends new columns, and tracks stats', () => {
    const primary = {
      headers: ['Member Number', 'Full Name', 'Status', 'Email'],
      rows: [
        ['m-100', 'Alice Jones', '', 'alice@example.com'],
        ['M-200', 'Bob Smith', 'Active', ''],
        ['M-300', 'Charlie Day', 'Active', 'charlie@example.com'],
      ],
    };
    const secondary = {
      headers: ['Member_ID', 'status', 'Comp Balance', 'Email'],
      rows: [
        ['M100', 'VIP', '125.50', 'alice-alt@example.com'],
        ['m-100', 'DuplicateRow', '999.00', 'dup@example.com'],
        ['M200', 'Suspended', '40.00', 'bob@example.com'],
        ['M999', 'Banned', '0.00', 'ghost@example.com'],
      ],
    };

    const result = joinRosterTables(primary, secondary, {
      primaryKeyCol: 0,
      secondaryKeyCol: 0,
      keyType: 'member_number',
    });

    expect(result.stats).toEqual({
      matched: 2,
      unmatchedPrimary: 1,
      unmatchedSecondary: 1,
      duplicateSecondaryKeys: 1,
    });

    // Status collides with primary data on row 1 (Bob: Active vs Suspended), so Status (Joined) is appended.
    // Email collides with primary data on row 0 (Alice), so Email (Joined) is appended while Bob's blank Email is filled.
    expect(result.headers).toEqual([
      'Member Number',
      'Full Name',
      'Status',
      'Email',
      'status (Joined)',
      'Comp Balance',
      'Email (Joined)',
    ]);

    // Row 0 (Alice): blank Status filled from secondary ('VIP'), Email kept + Email (Joined) added, Comp Balance appended.
    expect(result.rows[0]).toEqual([
      'm-100',
      'Alice Jones',
      'VIP',
      'alice@example.com',
      'VIP',
      '125.50',
      'alice-alt@example.com',
    ]);

    // Row 1 (Bob): Status kept ('Active') + Status (Joined) ('Suspended'), blank Email filled ('bob@example.com').
    expect(result.rows[1]).toEqual([
      'M-200',
      'Bob Smith',
      'Active',
      'bob@example.com',
      'Suspended',
      '40.00',
      'bob@example.com',
    ]);

    // Row 2 (Charlie): unmatched primary row gets empty strings for appended columns.
    expect(result.rows[2]).toEqual([
      'M-300',
      'Charlie Day',
      'Active',
      'charlie@example.com',
      '',
      '',
      '',
    ]);
  });

  it('fills blank primary column in place without adding a Joined column when no overlap exists', () => {
    const primary = {
      headers: ['Email', 'Full Name', 'Comp Balance'],
      rows: [
        ['ALICE@EXAMPLE.COM', 'Alice Jones', ''],
        ['bob@example.com', 'Bob Smith', ''],
      ],
    };
    const secondary = {
      headers: ['email', 'comp balance'],
      rows: [
        ['alice@example.com', '50.00'],
        ['bob@example.com', '75.25'],
      ],
    };

    const result = joinRosterTables(primary, secondary, {
      primaryKeyCol: 'Email',
      secondaryKeyCol: 'email',
      keyType: 'email',
    });

    expect(result.headers).toEqual(['Email', 'Full Name', 'Comp Balance']);
    expect(result.rows).toEqual([
      ['ALICE@EXAMPLE.COM', 'Alice Jones', '50.00'],
      ['bob@example.com', 'Bob Smith', '75.25'],
    ]);
    expect(result.stats).toEqual({
      matched: 2,
      unmatchedPrimary: 0,
      unmatchedSecondary: 0,
      duplicateSecondaryKeys: 0,
    });
  });

  it('joins by phone normalizing US 11-digit and international numbers', () => {
    const primary = {
      headers: ['Phone', 'Name'],
      rows: [
        ['(555) 867-5309', 'Jenny'],
        ['+44 20 7946 0958', 'Arthur'],
      ],
    };
    const secondary = {
      headers: ['Mobile', 'Ban Reason'],
      rows: [
        ['1-555-867-5309', 'Self Excluded'],
        ['442079460958', 'None'],
      ],
    };

    const result = joinRosterTables(primary, secondary, {
      primaryKeyCol: 0,
      secondaryKeyCol: 0,
      keyType: 'phone',
    });

    expect(result.headers).toEqual(['Phone', 'Name', 'Ban Reason']);
    expect(result.rows).toEqual([
      ['(555) 867-5309', 'Jenny', 'Self Excluded'],
      ['+44 20 7946 0958', 'Arthur', 'None'],
    ]);
    expect(result.stats.matched).toBe(2);
    expect(result.stats.unmatchedPrimary).toBe(0);
    expect(result.stats.unmatchedSecondary).toBe(0);
  });
});

describe('memberImportExports', () => {
  it('neutralizes formula injection in buildPreFlightSummaryCsv', () => {
    const csv = buildPreFlightSummaryCsv({
      fileName: '=CMD|" /C calc"!A0',
      mode: 'create_and_update',
      totalRows: 10,
      validRows: 6,
      errors: [{ row: 2, name: '=HYPERLINK("http://evil")', detail: '+1+1' }],
      unknownTiers: [{ row: 3, name: '-1*2', detail: '@SUM(A1:A5)' }],
      nearDuplicates: [{ row: 4, name: 'Jane Doe', detail: 'Matches Existing Member' }],
      screeningFlags: [{ row: 5, name: 'John Doe', detail: 'OFAC Review' }],
      complianceFlags: [{ row: 6, name: 'Pat Smith', detail: 'Self Exclusion Hold' }],
      missingFromFile: [{ row: '', name: 'Legacy Player', detail: 'Absent In Replacement Roster' }],
      openingCompTotal: 425.5,
      openingTimeMinutesTotal: 180,
    });

    expect(csv).toContain('"\'=CMD|"" /C calc""!A0"');
    expect(csv).toContain('"\'=HYPERLINK(""http://evil"")"');
    expect(csv).toContain('"\'+1+1"');
    expect(csv).toContain('"\'-1*2"');
    expect(csv).toContain('"\'@SUM(A1:A5)"');
    expect(csv).toContain('Opening Comp Total,425.50');
    expect(csv).toContain('Opening Time Minutes Total,180');
    expect(csv).toContain('Screening Flag,5,John Doe,OFAC Review');
    expect(csv).toContain('Compliance Flag,6,Pat Smith,Self Exclusion Hold');
    expect(csv).toContain('Missing From File,,Legacy Player,Absent In Replacement Roster');
  });

  it('escapes HTML and includes all required fields in buildOpeningBalanceCertificateHtml', () => {
    const html = buildOpeningBalanceCertificateHtml({
      venueName: 'Bellagio <script>alert(1)</script> Room',
      importSessionId: 'sess-2026-001',
      fileName: 'roster_<b>dec</b>.csv',
      fileSha256: 'abc123def456',
      dateTime: '2026-12-29T00:00:00Z',
      totalRows: 150,
      created: 120,
      updated: 30,
      openingCompTotal: 1250.75,
      openingTimeMinutesTotal: 300,
      importingManager: 'Dana <img src=x onerror=alert(1)>',
      approverName: 'Sam Owner',
      approverRole: 'Owner',
    });

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('sess-2026-001');
    expect(html).toContain('abc123def456');
    expect(html).toContain('$1,250.75');
    expect(html).toContain('300 Minutes (5.00 Hours)');
    expect(html).toContain('Sam Owner (Owner)');
    expect(html).toContain('Importing Manager Signature');
    expect(html).toContain('Co-Signing Approver Signature');
    expect(html).not.toMatch(/[\u2013\u2014]/);
  });

  it('escapes HTML and renders 2x4 welcome badges in buildQrBadgeSheetHtml', () => {
    const html = buildQrBadgeSheetHtml(
      [
        {
          name: 'Alice <script>xss()</script>',
          member_number: 'M-1001',
          qr_code: 'QR-TOKEN-1001',
        },
        {
          first_name: 'Bob',
          last_name: 'O\'Connor',
          member_number: 'M-1002',
          qr_code: 'QR-TOKEN-1002',
        },
      ],
      'Texas Card House <Test>'
    );

    expect(html).not.toContain('<script>');
    expect(html).toContain('Alice &lt;script&gt;xss()&lt;/script&gt;');
    expect(html).toContain('Bob O&#39;Connor');
    expect(html).toContain('Texas Card House &lt;Test&gt;');
    expect(html).toContain('M-1001');
    expect(html).toContain('QR-TOKEN-1001');
    expect(html).toContain('Scan At Front Desk Or Claim In Smarter.Poker App');
    expect(html).toContain('grid-template-columns: repeat(2, 1fr)');
    expect(html).toContain('grid-template-rows: repeat(4, 2.35in)');
    expect(html).not.toMatch(/[\u2013\u2014]/);
  });

  it('escapes all HTML special characters via escapeHtml', () => {
    expect(escapeHtml(`<a href="x">&'test'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;test&#39;&lt;/a&gt;');
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
  });
});

describe('rosterPhotoOcr preprocessRosterImage', () => {
  it('gracefully returns the original image in Node when canvas APIs are unavailable', async () => {
    const fakeBlob = { type: 'image/jpeg', size: 1234 };
    const result = await preprocessRosterImage(fakeBlob);
    expect(result).toBe(fakeBlob);
  });
});
