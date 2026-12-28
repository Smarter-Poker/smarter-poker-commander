#!/usr/bin/env node
/**
 * Deterministic Route-Scoped Spanish Dictionary Chunk Splitter (P3-06)
 *
 * Partitions `src/lib/commander/i18n/staff-es.json` (kept intact on disk as the
 * master Node/CI coverage dictionary) into 5 lazy browser chunks under
 * `src/lib/commander/i18n/chunks/`:
 *   - `staff-es-common.json`  (< 120 KB shared navigation/shell/general baseline)
 *   - `staff-es-dealer.json`  (dealer/tablet/hand/seat/pot/brush/floor/waitlist)
 *   - `staff-es-cashier.json` (cashier/cage/Title 31/chip/receipt/vault/payout)
 *   - `staff-es-td.json`      (tournament/blind/clock/bounty/league/freeroll)
 *   - `staff-es-reports.json` (settings/export/download/reputation/audit/compliance/hardware)
 *
 * Guarantees:
 *   1. 100% deterministic output (key order & chunk membership).
 *   2. `staff-es-common.json` stays strictly under 120 KB (capped at ~110 KB).
 *   3. Source-corpus aware: scans actual `pages/commander/**` and
 *      `src/components/commander/**` files per route domain so cross-domain
 *      phrases rendered on admin pages (e.g. "Time Billing" or "Cashier Ledger"
 *      inside `/commander/settings` or `/commander/exports`) are emitted into
 *      every domain chunk whose routes render them.
 *   4. Every key in `staff-es.json` appears in >= 1 chunk, and the union of all
 *      5 chunks equals `staff-es.json` 100% key-for-key and value-for-value.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
export const MASTER_DICT_PATH = path.join(ROOT, 'src/lib/commander/i18n/staff-es.json');
export const CHUNKS_DIR = path.join(ROOT, 'src/lib/commander/i18n/chunks');

export const CHUNK_NAMES = Object.freeze(['common', 'dealer', 'cashier', 'td', 'reports']);
export const MAX_COMMON_BYTES = 110_000;

const PRIORITY_COMMON_KEYS = new Set([
  'Waitlist', 'Dashboard', 'Settings', 'Save', 'Save Changes', 'Cancel', 'Close',
  'Tournaments', 'Close Day', 'Cashier', 'Floor', 'Tables', 'Members', 'Staff',
  'Dealers', 'Promotions', 'Displays', 'Reports', 'Exports', 'Downloads',
  'Reputation', 'Analytics', 'Activity', 'Incidents', 'Announcements', 'Schedule',
  'Loading...', 'Saving...', 'Refresh', 'Retry', 'Back', 'Next', 'Confirm',
  'Edit', 'Delete', 'Remove', 'Clear', 'Search', 'Filter', 'All', 'Active',
  'Inactive', 'Online', 'Offline', 'Open', 'Closed', 'Paused', 'Completed',
  'Yes', 'No', 'Actions', 'Status', 'Notes', 'Details', 'Summary', 'History',
  'Today', 'Yesterday', 'Player', 'Players', 'Table', 'Seat', 'Seats', 'Time',
  'Amount', 'Date', 'Name', 'Phone', 'Role', 'Manager', 'Owner', 'Success',
]);

const DEALER_RE = /\b(dealer|dealers|tablet|tablets|seat|seats|seated|unseat|table|tables|felt|pot|pots|hand|hands|brush|waitlist|waiting list|floor|must[- ]move|meal|tmw|away|missed blind|missed blinds|straddle|bomb pot|bomb pots|run it twice|kill pot|no chop|concierge|runner|push[- ]?in|down|downs|rotation|rotations|string|strings|plaque|call floor|ruling|pit|feeder|time clock|card bank)\b/i;

const CASHIER_RE = /\b(cashier|cage|vault|drawer|drawers|chip|chips|buy[- ]?in|buy[- ]?ins|cash[- ]?out|cash[- ]?outs|payout|payouts|receipt|receipts|title\s*31|ctr|sar|tin|ssn|ein|w-?2g|tax|taxes|withholding|drop|fill|fills|credit|credits|comp|comps|time billing|prepaid|balance|balances|deposit|deposits|refund|refunds|void|voids|voided|reconcil|bankroll|toke|tokes|tip|tips|currency|bill counter|marker|markers|voucher|vouchers|custody|ledger|fee|fees|paid|payment|payments|charge|charges)\b/i;

const TD_RE = /\b(tournament|tournaments|td|director|blind|blinds|ante|antes|clock|clocks|level|levels|break|breaks|bounty|bounties|pko|mystery|league|leagues|freeroll|freerolls|rebuy|rebuys|add[- ]?on|add[- ]?ons|chop|icm|bust|busted|eliminat|alternate|alternates|bag|bags|bagged|day\s*2|flight|flights|satellite|satellites|tda|shot clock|hand for hand|final table|prize|prizes|structure|late reg|late registration|color[- ]?up|chip race|hendon|standings|leaderboard|leaderboards|points|entry|entries|register|registered|registration)\b/i;

const REPORTS_RE = /\b(report|reports|setting|settings|export|exports|exported|download|downloads|downloaded|reputation|review|reviews|audit|audits|compliance|hardware|printer|printers|print|printed|printing|cloudprnt|bridge|scanner|scanners|scan|scanned|scanning|usb|webusb|serial|webserial|hid|webhid|nfc|camera|diagnostic|diagnostics|checkup|system|analytics|metric|metrics|churn|win[- ]?back|anomaly|anomalies|accounting|quickbooks|xero|journal|csv|json|pdf|zip|webhook|webhooks|api|backup|snapshot|snapshots|schedule|scheduled|digest|guide|guides|troubleshoot|troubleshooting|two[- ]?factor|2fa|passkey|passkeys|security|retention|waiver|agreement|plan|plans|subscription|subscriptions|enterprise|venue|venues|station|stations|display|displays|tv|tvs|fire tv|stream|streaming|overlay|sponsor|sponsors|announcement|announcements|promotion|promotions|high[- ]?hand|jackpot|jackpots|drawing|drawings|incident|incidents|handoff|close day|member|members|membership|import|qrcode|qr|kiosk|notification|notifications|sms|email|emails|copy|clipboard|url|link|token|pin|badge|badges)\b/i;

const DEALER_PAGE_PREFIXES = [
  '/commander/dealer', '/commander/dealers', '/commander/dealer-rotation',
  '/commander/dealer-portal', '/commander/tablet', '/commander/table-tablets',
  '/commander/table-assignments', '/commander/table-vibes', '/commander/table/',
  '/commander/tables', '/commander/floor', '/commander/waitlist',
  '/commander/poker-room', '/commander/must-move',
];
const CASHIER_PAGE_PREFIXES = [
  '/commander/cashier', '/commander/time-billing', '/commander/comps',
  '/commander/sar-vault', '/commander/arena-ledger', '/commander/membership-plans',
];
const TD_PAGE_PREFIXES = [
  '/commander/td', '/commander/tournament', '/commander/tournaments',
  '/commander/leagues', '/commander/freerolls', '/commander/clock-setup',
  '/commander/leaderboard-builder',
];

const COMPONENT_FOLDER_DOMAINS = {
  dealer: ['dealer', 'dealers', 'tablets', 'floor', 'waitlist', 'tables'],
  cashier: ['cashier', 'comps', 'time-billing', 'tax'],
  td: ['td', 'tournaments', 'leagues', 'freerolls', 'clock'],
  reports: [
    'settings', 'exports', 'downloads', 'reputation', 'reports', 'analytics',
    'admin', 'staff', 'members', 'promotions', 'displays', 'streaming',
    'incidents', 'announcements', 'notifications', 'modals', 'shared',
    'responsible-gaming', 'system-info',
  ],
};

function matchesPrefix(cleanPath, prefix) {
  if (prefix.endsWith('/')) {
    return cleanPath.startsWith(prefix) || cleanPath === prefix.slice(0, -1);
  }
  return cleanPath === prefix || cleanPath.startsWith(`${prefix}/`) || cleanPath.startsWith(`${prefix}-`);
}

function walkJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === 'i18n') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsFiles(full, out);
    else if (/\.(js|jsx|ts|tsx|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function extractPhraseSet(text) {
  const phrases = new Set();
  // 1. All single-quoted, double-quoted, and simple backtick string literals
  const quoteRe = /'([^'\\\n]{2,140})'|"([^"\\\n]{2,140})"|`([^`$\\\n]{2,140})`/g;
  let m;
  while ((m = quoteRe.exec(text)) !== null) {
    const raw = (m[1] || m[2] || m[3] || '').replace(/\s+/g, ' ').trim();
    if (raw.length >= 2) {
      phrases.add(raw);
      const stripped = raw.replace(/^[\s\-•·:*.,!?()[\]/|+#>"']+|[\s\-•·:*.,!?()[\]/|+#<"'…]+$/g, '');
      if (stripped.length >= 2) phrases.add(stripped);
    }
  }
  // 2. All JSX text runs between > and < (and sub-segments split by {expr})
  const jsxRe = />([^<>]{2,220})</g;
  while ((m = jsxRe.exec(text)) !== null) {
    for (const seg of m[1].split(/\{[^{}]*\}/)) {
      const clean = seg.replace(/\s+/g, ' ').trim();
      if (clean.length >= 2) {
        phrases.add(clean);
        const stripped = clean.replace(/^[\s\-•·:*.,!?()[\]/|+#>"']+|[\s\-•·:*.,!?()[\]/|+#<"'…]+$/g, '');
        if (stripped.length >= 2) phrases.add(stripped);
      }
    }
  }
  return phrases;
}

let cachedDomainCorpus = null;

function getDomainSourceCorpus(rootDir = ROOT) {
  if (cachedDomainCorpus && rootDir === ROOT) return cachedDomainCorpus;
  const parts = { dealer: [], cashier: [], td: [], reports: [] };

  const pagesDir = path.join(rootDir, 'pages/commander');
  for (const file of walkJsFiles(pagesDir)) {
    const relRoute = `/commander/${path.relative(pagesDir, file).split(path.sep).join('/')}`
      .replace(/\.(js|jsx|ts|tsx)$/, '')
      .replace(/\/index$/, '');
    const content = fs.readFileSync(file, 'utf8');
    let matchedAny = false;
    if (DEALER_PAGE_PREFIXES.some((p) => matchesPrefix(relRoute, p))) {
      parts.dealer.push(content);
      matchedAny = true;
    }
    if (CASHIER_PAGE_PREFIXES.some((p) => matchesPrefix(relRoute, p))) {
      parts.cashier.push(content);
      matchedAny = true;
    }
    if (TD_PAGE_PREFIXES.some((p) => matchesPrefix(relRoute, p))) {
      parts.td.push(content);
      matchedAny = true;
    }
    if (!matchedAny) {
      parts.reports.push(content);
    }
  }

  for (const baseRel of ['src/components/commander', 'vendor/commander-shared/src/components/commander']) {
    const compRoot = path.join(rootDir, baseRel);
    if (!fs.existsSync(compRoot)) continue;
    for (const [domain, folders] of Object.entries(COMPONENT_FOLDER_DOMAINS)) {
      for (const folder of folders) {
        for (const file of walkJsFiles(path.join(compRoot, folder))) {
          parts[domain].push(fs.readFileSync(file, 'utf8'));
        }
      }
    }
  }

  // Shared helper constants rendered across settings/exports/downloads/etc.
  for (const libFile of walkJsFiles(path.join(rootDir, 'src/lib/commander'))) {
    const content = fs.readFileSync(libFile, 'utf8');
    parts.reports.push(content);
  }

  const corpus = {
    dealer: extractPhraseSet(parts.dealer.join('\n')),
    cashier: extractPhraseSet(parts.cashier.join('\n')),
    td: extractPhraseSet(parts.td.join('\n')),
    reports: extractPhraseSet(parts.reports.join('\n')),
  };
  if (rootDir === ROOT) cachedDomainCorpus = corpus;
  return corpus;
}

function serializeChunkJson(obj) {
  const keys = Object.keys(obj);
  if (keys.length === 0) return '{}\n';
  const lines = keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(obj[k])}`);
  return `{\n${lines.join(',\n')}\n}\n`;
}

function estimateCommonEntryBytes(key, value) {
  return Buffer.byteLength(`${JSON.stringify(key)}:${JSON.stringify(value)},\n`, 'utf8');
}

export function classifyPhraseDomains(key, corpus = null) {
  const text = String(key || '');
  const matched = new Set();
  if (DEALER_RE.test(text)) matched.add('dealer');
  if (CASHIER_RE.test(text)) matched.add('cashier');
  if (TD_RE.test(text)) matched.add('td');
  if (REPORTS_RE.test(text)) matched.add('reports');

  if (corpus && text.length >= 2) {
    if (corpus.dealer.has(text)) matched.add('dealer');
    if (corpus.cashier.has(text)) matched.add('cashier');
    if (corpus.td.has(text)) matched.add('td');
    if (corpus.reports.has(text)) matched.add('reports');
  }
  return Array.from(matched);
}

export function splitSpanishDictionary(masterDict, { maxCommonBytes = MAX_COMMON_BYTES, rootDir = ROOT } = {}) {
  const corpus = getDomainSourceCorpus(rootDir);
  const allKeys = Object.keys(masterDict).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const buckets = {
    common: new Map(),
    dealer: new Map(),
    cashier: new Map(),
    td: new Map(),
    reports: new Map(),
  };

  let commonBytes = 4; // "{\n}\n"

  const tryAddCommon = (key) => {
    if (buckets.common.has(key)) return true;
    const val = masterDict[key];
    const cost = estimateCommonEntryBytes(key, val);
    if (commonBytes + cost > maxCommonBytes) return false;
    buckets.common.set(key, val);
    commonBytes += cost;
    return true;
  };

  // 1. Seed priority navigation and everyday shell keys into common first.
  for (const key of allKeys) {
    if (PRIORITY_COMMON_KEYS.has(key)) {
      tryAddCommon(key);
    }
  }

  // 2. Partition remaining keys into domain matches vs unmatched general phrases.
  const unmatchedKeys = [];
  const domainMatches = new Map();
  for (const key of allKeys) {
    if (buckets.common.has(key)) continue;
    const domains = classifyPhraseDomains(key, corpus);
    if (domains.length === 0) {
      unmatchedKeys.push(key);
    } else {
      domainMatches.set(key, domains);
    }
  }

  // 3. Place shortest unmatched general UI phrases into common first so every
  //    route gets maximum shared coverage under the 120 KB common budget.
  const unmatchedByLength = [...unmatchedKeys].sort((a, b) => {
    const diff = a.length - b.length;
    if (diff !== 0) return diff;
    return a < b ? -1 : a > b ? 1 : 0;
  });

  const overflowUnmatched = [];
  for (const key of unmatchedByLength) {
    if (!tryAddCommon(key)) {
      overflowUnmatched.push(key);
    }
  }

  // 4. Fill remaining common budget with ultra-short (<= 18 chars) multi-screen labels.
  const shortDomainKeys = [...domainMatches.keys()]
    .filter((k) => k.length <= 18)
    .sort((a, b) => (a.length - b.length) || (a < b ? -1 : a > b ? 1 : 0));
  for (const key of shortDomainKeys) {
    if (tryAddCommon(key)) {
      domainMatches.delete(key);
    }
  }

  // 5. Assign each domain-matched key to ALL matched route domain chunk(s).
  for (const [key, domains] of domainMatches.entries()) {
    const val = masterDict[key];
    for (const domain of domains) {
      buckets[domain].set(key, val);
    }
  }

  // 6. Any long unmatched phrases that exceeded the 110 KB common baseline go
  //    into reports, keeping dealer, cashier, and td chunks compact.
  for (const key of overflowUnmatched) {
    const val = masterDict[key];
    buckets.reports.set(key, val);
  }

  // Build sorted plain objects for deterministic JSON serialization.
  const out = {};
  for (const name of CHUNK_NAMES) {
    const map = buckets[name];
    const sortedKeys = [...map.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const obj = {};
    for (const k of sortedKeys) {
      obj[k] = map.get(k);
    }
    out[name] = obj;
  }
  return out;
}

export function writeSpanishChunks({
  masterPath = MASTER_DICT_PATH,
  outDir = CHUNKS_DIR,
} = {}) {
  const raw = fs.readFileSync(masterPath, 'utf8');
  const masterDict = JSON.parse(raw);
  const chunks = splitSpanishDictionary(masterDict);

  fs.mkdirSync(outDir, { recursive: true });

  const stats = {};
  const union = {};
  for (const name of CHUNK_NAMES) {
    const filePath = path.join(outDir, `staff-es-${name}.json`);
    const jsonText = serializeChunkJson(chunks[name]);
    fs.writeFileSync(filePath, jsonText, 'utf8');
    stats[name] = {
      file: path.relative(ROOT, filePath),
      keys: Object.keys(chunks[name]).length,
      bytes: Buffer.byteLength(jsonText, 'utf8'),
    };
    Object.assign(union, chunks[name]);
  }

  // Strict invariant verification: union === masterDict 100% key-for-key and value-for-value
  const masterKeys = Object.keys(masterDict);
  const unionKeys = Object.keys(union);
  if (masterKeys.length !== unionKeys.length) {
    throw new Error(`Spanish chunk union key count mismatch: master=${masterKeys.length}, union=${unionKeys.length}`);
  }
  for (const k of masterKeys) {
    if (union[k] !== masterDict[k]) {
      throw new Error(`Spanish chunk value mismatch for key: ${JSON.stringify(k)}`);
    }
  }
  if (stats.common.bytes >= 120 * 1024) {
    throw new Error(`staff-es-common.json exceeded 120 KB cap (${stats.common.bytes} bytes)`);
  }

  return { masterKeyCount: masterKeys.length, stats };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = writeSpanishChunks();
  console.log(`[split-staff-spanish-chunks] Partitioned ${result.masterKeyCount} keys into 5 route chunks:`);
  for (const name of CHUNK_NAMES) {
    const s = result.stats[name];
    console.log(`  - ${s.file}: ${s.keys} keys (${(s.bytes / 1024).toFixed(1)} KB)`);
  }
}
