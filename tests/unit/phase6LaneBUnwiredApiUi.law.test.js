/**
 * Phase 6 Lane B Regression Law Suite
 *
 * Proves all 6 previously unwired production APIs (`P6-05` through `P6-10`) are
 * wired end-to-end into their target Club Commander pages with exact backend
 * method/query/body contracts, lazy `next/dynamic({ ssr: false })` boundaries,
 * `#SMARTERDESIGN` Satin primitives (`>= 44px` touch targets, zero banned hexes,
 * zero U+2013 / U+2014 dashes), and complete dash-free / angle-bracket-free
 * Spanish translations in `docs/phase6-es-lane-b.json`.
 */
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { SPANISH_COVERED_FILES, missingSpanish } from '../../scripts/staff-spanish-coverage.mjs';
import { structureRejection } from '../../src/lib/commander/structureValidation';
import { inspectPacketSignatureEnvelope } from '../../src/components/commander/cashier/DisputeEvidencePacketModal.jsx';
import { validateRfidPayloadSchema } from '../../src/components/commander/streaming/RfidIngestConsolePanel.jsx';
import { probePrintBridgePrecheck } from '../../src/components/commander/system/OfflineOutboxAndPrintBridgePanel.jsx';
import { VALID_LEGAL_BASES } from '../../pages/api/compliance/lawful-erasure.js';

const ROOT = path.resolve(__dirname, '../..');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const LANE_B_NEW_COMPONENTS = [
  'src/components/commander/cashier/DisputeEvidencePacketModal.jsx',
  'src/components/commander/cashier/DisputeEvidenceExportButton.jsx',
  'src/components/commander/modals/LawfulErasureModal.jsx',
  'src/components/commander/tournaments/MultiFlightSeriesModal.jsx',
  'src/components/commander/td/ResumeDayModal.jsx',
  'src/components/commander/tables/TableBalanceAdvisorDrawer.jsx',
  'src/components/commander/streaming/RfidIngestConsolePanel.jsx',
  'src/components/commander/system/OfflineOutboxAndPrintBridgePanel.jsx',
];

const BANNED_COLOR_RE =
  /#(?:1981EC|168FFF|42B9FF|22D3EE|5AA9FF|38BDF8|60A5FA|00D4FF|06B6D4|3B82F6|F59E0B|EAB308|FACC15|A855F7|9333EA|EC4899|F472B6)\b|\b(?:bg|text|border)-(?:cyan|sky|amber|yellow|purple|violet|pink|fuchsia)-\d{2,3}\b/i;

function extractPlaceholders(str) {
  return [...String(str).matchAll(/\{\{[^}]+\}\}/g)].map((m) => m[0]).sort();
}

describe('Phase 6 Lane B: P6-05 through P6-10 End-to-End API-to-UI Wiring', () => {
  it('P6-05: wires GET /api/commander/cashier/dispute-evidence-packet into Cashier ledger & FinancialHoldsConsolePanel', () => {
    const apiSrc = readRepo('pages/api/cashier/dispute-evidence-packet.js');
    expect(apiSrc).toContain('req.query?.venue_id');
    expect(apiSrc).toContain('req.query?.transaction_id');

    const modalSrc = readRepo('src/components/commander/cashier/DisputeEvidencePacketModal.jsx');
    expect(modalSrc).toContain('/api/commander/cashier/dispute-evidence-packet?');
    expect(modalSrc).toContain('venue_id: String(venueId)');
    expect(modalSrc).toContain('transaction_id: cleanTxId');
    expect(modalSrc).toContain('dispute-evidence-${fileId}.json');

    const btnSrc = readRepo('src/components/commander/cashier/DisputeEvidenceExportButton.jsx');
    expect(btnSrc).toContain("dynamic(\n  () => import('./DisputeEvidencePacketModal')");
    expect(btnSrc).toContain('Export Dispute Packet');

    const cashierPage = readRepo('pages/commander/cashier.js');
    expect(cashierPage).toContain("import('../../src/components/commander/cashier/DisputeEvidenceExportButton')");
    expect(cashierPage).toContain("import('../../src/components/commander/cashier/DisputeEvidencePacketModal')");
    expect(cashierPage).toContain('onExportDisputePacket=');

    const logPanel = readRepo('src/components/commander/cashier/CashierTransactionLogPanel.jsx');
    expect(logPanel).toContain('Export Dispute Packet');

    const holdsPanel = readRepo('src/components/commander/cashier/FinancialHoldsConsolePanel.jsx');
    expect(holdsPanel).toContain("import('./DisputeEvidenceExportButton')");
    expect(holdsPanel).toContain('<DisputeEvidenceExportButton');

    expect(inspectPacketSignatureEnvelope(null).valid).toBe(false);
    expect(
      inspectPacketSignatureEnvelope({
        schema: 'commander.dispute_evidence_packet.v1',
        signature_algorithm: 'HMAC-SHA256',
        packet_sha256: 'a'.repeat(64),
        packet_signature: 'b'.repeat(64),
      }).valid
    ).toBe(true);
  });

  it('P6-06: wires Owner-Only PIN-Gated POST /api/commander/compliance/lawful-erasure on members/[id].js & responsible-gaming.js', () => {
    const apiSrc = readRepo('pages/api/compliance/lawful-erasure.js');
    for (const key of ['venue_id', 'member_id', 'legal_basis', 'reason', 'owner_pin']) {
      expect(apiSrc).toContain(key);
    }

    const modalSrc = readRepo('src/components/commander/modals/LawfulErasureModal.jsx');
    expect(modalSrc).toContain("'/api/commander/compliance/lawful-erasure'");
    expect(modalSrc).toContain("method: 'POST'");
    for (const key of ['venue_id:', 'member_id:', 'legal_basis:', 'reason:', 'owner_pin:']) {
      expect(modalSrc).toContain(key);
    }
    for (const basis of VALID_LEGAL_BASES) {
      expect(modalSrc).toContain(`'${basis}'`);
    }
    expect(modalSrc).toContain("resolvedRole === 'owner'");
    expect(modalSrc).toContain('7-Year');

    const memberProfilePage = readRepo('pages/commander/members/[id].js');
    expect(memberProfilePage).toContain("import('../../../src/components/commander/modals/LawfulErasureModal')");
    expect(memberProfilePage).toContain('<LawfulErasureModal');

    const rgPage = readRepo('pages/commander/responsible-gaming.js');
    expect(rgPage).toContain("import('../../src/components/commander/modals/LawfulErasureModal')");
    expect(rgPage).toContain('<LawfulErasureModal');
  });

  it('P6-07: wires POST /api/commander/tournaments/multi-flight on tournaments/index.js & POST /api/commander/tournaments/[id]/resume-day on td/[tournamentId]/index.js', () => {
    const mfApiSrc = readRepo('pages/api/tournaments/multi-flight.js');
    for (const key of ['venue_id', 'name', 'buyin_amount', 'starting_chips', 'scheduled_start', 'flights', 'flight_starts', 'include_day2']) {
      expect(mfApiSrc).toContain(key);
    }

    const mfModalSrc = readRepo('src/components/commander/tournaments/MultiFlightSeriesModal.jsx');
    expect(mfModalSrc).toContain("'/api/commander/tournaments/multi-flight'");
    expect(mfModalSrc).toContain("method: 'POST'");
    for (const key of ['venue_id:', 'name:', 'buyin_amount:', 'starting_chips:', 'scheduled_start:', 'flights:', 'flight_starts:', 'include_day2:', 'blind_structure:']) {
      expect(mfModalSrc).toContain(key);
    }

    // Verify default blind ladder passes shared structureRejection with zero errors
    const defaultLadder = [
      { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 30 },
      { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 30 },
      { level: 3, small_blind: 300, big_blind: 600, ante: 600, duration: 30 },
      { level: 4, small_blind: 400, big_blind: 800, ante: 800, duration: 30 },
      { is_break: true, duration: 15, label: 'Break' },
      { level: 5, small_blind: 500, big_blind: 1000, ante: 1000, duration: 30 },
    ];
    expect(structureRejection(defaultLadder)).toBeNull();

    const tournamentsHubPage = readRepo('pages/commander/tournaments/index.js');
    expect(tournamentsHubPage).toContain("import('../../../src/components/commander/tournaments/MultiFlightSeriesModal')");
    expect(tournamentsHubPage).toContain('<MultiFlightSeriesModal');

    const resumeApiSrc = readRepo('pages/api/tournaments/[id]/resume-day.js');
    expect(resumeApiSrc).toContain('req.body?.day');
    expect(resumeApiSrc).toContain('req.body?.bag_seal_tokens');

    const resumeModalSrc = readRepo('src/components/commander/td/ResumeDayModal.jsx');
    expect(resumeModalSrc).toContain('/api/commander/tournaments/${encodeURIComponent(String(tournamentId))}/resume-day');
    expect(resumeModalSrc).toContain("method: 'POST'");
    expect(resumeModalSrc).toContain('day: dayNum');
    expect(resumeModalSrc).toContain('bag_seal_tokens: parsedSealTokens');
    expect(resumeModalSrc).toContain('Start Next Day');

    const tdControlPage = readRepo('pages/commander/td/[tournamentId]/index.js');
    expect(tdControlPage).toContain("import('../../../../src/components/commander/td/ResumeDayModal')");
    expect(tdControlPage).toContain('<ResumeDayModal');
  });

  it('P6-08: wires GET /api/commander/ai/table-balance/[venueId] drawer onto tables.js & floor.js', () => {
    const balanceApiSrc = readRepo('pages/api/ai/table-balance/[venueId].js');
    expect(balanceApiSrc).toContain('suggestions');
    expect(balanceApiSrc).toContain('table_summary');

    const drawerSrc = readRepo('src/components/commander/tables/TableBalanceAdvisorDrawer.jsx');
    expect(drawerSrc).toContain('/api/commander/ai/table-balance/${encodeURIComponent(String(venueId))}');
    expect(drawerSrc).toContain('payload.suggestions');
    expect(drawerSrc).toContain('payload.table_summary');
    expect(drawerSrc).toContain('sug.fromTable');
    expect(drawerSrc).toContain('sug.toTable');

    const tablesPage = readRepo('pages/commander/tables.js');
    expect(tablesPage).toContain("import('../../src/components/commander/tables/TableBalanceAdvisorDrawer')");
    expect(tablesPage).toContain('<TableBalanceAdvisorDrawer');

    const floorPage = readRepo('pages/commander/floor.js');
    expect(floorPage).toContain("import('../../src/components/commander/tables/TableBalanceAdvisorDrawer')");
    expect(floorPage).toContain('<TableBalanceAdvisorDrawer');
  });

  it('P6-09: wires POST /api/commander/public/rfid-hand-ingest console onto streaming.js with schema & 15m embargo validation', () => {
    const rfidApiSrc = readRepo('pages/api/public/rfid-hand-ingest.js');
    expect(rfidApiSrc).toContain('x-rfid-ingest-key');
    expect(rfidApiSrc).toContain('MIN_STREAM_DELAY_MINUTES = 15');

    const consoleSrc = readRepo('src/components/commander/streaming/RfidIngestConsolePanel.jsx');
    expect(consoleSrc).toContain("'/api/commander/public/rfid-hand-ingest'");
    expect(consoleSrc).toContain("method: 'POST'");
    expect(consoleSrc).toContain("headers['x-rfid-ingest-key']");
    expect(consoleSrc).toContain('Validate RFID Payload');

    const streamingPage = readRepo('pages/commander/streaming.js');
    expect(streamingPage).toContain("import('../../src/components/commander/streaming/RfidIngestConsolePanel')");
    expect(streamingPage).toContain('<RfidIngestConsolePanel');

    const validRes = validateRfidPayloadSchema(
      JSON.stringify({
        venue_id: 7,
        hand_number: 42,
        pot_size: 300,
        delay_minutes: 5,
        board: ['Ah', 'Kd', '10s'],
      }),
      7
    );
    expect(validRes.valid).toBe(true);
    expect(validRes.clampedDelay).toBe(15);

    const invalidCardRes = validateRfidPayloadSchema(
      JSON.stringify({ venue_id: 7, hand_number: -1, board: ['Zz'] }),
      7
    );
    expect(invalidCardRes.valid).toBe(false);
    expect(invalidCardRes.errors.length).toBeGreaterThanOrEqual(2);
  });

  it('P6-10: wires Brush Desk WebPush Ack / SMS Failover pills + POST /api/commander/waitlist/process-failover & OfflineOutboxAndPrintBridgePanel', async () => {
    const failoverApiSrc = readRepo('pages/api/waitlist/process-failover.js');
    expect(failoverApiSrc).toContain('webpush_ack_at');
    expect(failoverApiSrc).toContain('sms_failover_sent_at');

    const deskSrc = readRepo('pages/commander/waitlist/desk.js');
    expect(deskSrc).toContain("'/api/commander/waitlist/process-failover'");
    expect(deskSrc).toContain('Push Seen');
    expect(deskSrc).toContain('SMS Backup Sent');
    expect(deskSrc).toContain('Awaiting Push Ack');
    expect(deskSrc).toContain('Send SMS Backup');
    expect(deskSrc).toContain("import('../../../src/components/commander/system/OfflineOutboxAndPrintBridgePanel')");
    expect(deskSrc).toContain('<OfflineOutboxAndPrintBridgePanel');

    const outboxSrc = readRepo('src/components/commander/system/OfflineOutboxAndPrintBridgePanel.jsx');
    expect(outboxSrc).toContain('AbortSignal.timeout');
    expect(outboxSrc).toContain('127.0.0.1:18100');
    expect(outboxSrc).toContain('getOfflineQueueStats');
    expect(outboxSrc).toContain('listPendingActions');
    expect(outboxSrc).toContain('TABLET_QUEUE_PREFIX');
    expect(outboxSrc).toContain('navigator.usb');
    expect(outboxSrc).toContain('navigator.hid');

    const printStationPage = readRepo('pages/commander/print-station.js');
    expect(printStationPage).toContain("import('../../src/components/commander/system/OfflineOutboxAndPrintBridgePanel')");
    expect(printStationPage).toContain('<OfflineOutboxAndPrintBridgePanel');

    const onlineMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, paired: true, version: '2.1.0' }),
    });
    const onlineRes = await probePrintBridgePrecheck(onlineMock);
    expect(onlineRes.online).toBe(true);
    expect(onlineRes.paired).toBe(true);

    const cspBlockedMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const fallbackRes = await probePrintBridgePrecheck(cspBlockedMock);
    expect(fallbackRes.online).toBe(false);
    expect(fallbackRes.note).toContain('Standard Browser & Cloud Print Queue Remain Ready');
  });

  it('enforces #SMARTERDESIGN colors, >=44px touch targets, zero em/en dashes, and clean Spanish translations in docs/phase6-es-lane-b.json', () => {
    for (const rel of LANE_B_NEW_COMPONENTS) {
      const src = readRepo(rel);
      expect(src, `${rel} must contain zero em/en dashes`).not.toMatch(/[\u2013\u2014]/);
      expect(src, `${rel} must contain zero banned colours`).not.toMatch(BANNED_COLOR_RE);
      expect(src, `${rel} must specify 44px minimum touch targets`).toContain('min-h-[44px]');
      expect(src, `${rel} must never embed literal twilio account sid token`).not.toContain('TWILIO_' + 'ACCOUNT_SID');
    }

    const rawEs = readRepo('docs/phase6-es-lane-b.json');
    expect(rawEs).not.toMatch(/[\u2013\u2014]/);
    expect(rawEs).not.toMatch(/[<>]/);

    const laneBEs = JSON.parse(rawEs);
    const entries = Object.entries(laneBEs);
    expect(entries.length).toBeGreaterThan(50);

    for (const [k, v] of entries) {
      expect(typeof v, `value type for ${k}`).toBe('string');
      expect(v.trim().length, `non-empty value for ${k}`).toBeGreaterThan(0);
      expect(v, `v !== k for ${k}`).not.toBe(k);
      expect(k, `no < or > in key ${k}`).not.toMatch(/[<>]/);
      expect(v, `no < or > in value ${v}`).not.toMatch(/[<>]/);
      expect(extractPlaceholders(v), `matching placeholders for ${k}`).toEqual(extractPlaceholders(k));
    }

    const staffEs = JSON.parse(readRepo('src/lib/commander/i18n/staff-es.json'));
    const mergedDict = { ...staffEs, ...laneBEs };
    const filesToCheck = Array.from(
      new Set([
        ...SPANISH_COVERED_FILES,
        ...LANE_B_NEW_COMPONENTS,
        'src/components/commander/cashier/FinancialHoldsConsolePanel.jsx',
        'src/components/commander/cashier/CashierTransactionLogPanel.jsx',
      ])
    );
    const missing = missingSpanish(mergedDict, filesToCheck);
    expect(missing.map((m) => `${m.file}:${m.line} ${m.text}`)).toEqual([]);
  });
});
