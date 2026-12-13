import { escapeHtml } from './reportExport';
import { DEFAULT_RECEIPT_LOGO_URL } from './receiptBrand';
import { prepareBrowserPrintImage } from './receiptTemplates';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function money(value) {
  return value != null && Number.isFinite(Number(value)) ? usd.format(Number(value)) : '';
}

function dateOnly(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
}

function imageSrc(value, origin) {
  if (!value || !origin) return '';
  try {
    const url = new URL(value, origin);
    return url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

export function normalizeTaxpayerTin(value) {
  const formatted = String(value || '').trim();
  if (!/^(?:\d{9}|\d{3}-\d{2}-\d{4})$/.test(formatted)) return '';
  const digits = formatted.replaceAll('-', '');
  return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
}

/** Local print-only worksheet. No storage, transport, ordinary receipt or audit interfaces. */
export function buildRestrictedW2gWorksheet(w2g, {
  tin, dateOfBirth, winnerAddress, firstIdentification, secondIdentification, origin, reprint = false,
} = {}) {
  const fullTin = w2g.tin_status === 'on_file' ? normalizeTaxpayerTin(tin) : '';
  const clubDob = dateOnly(dateOfBirth);
  const logo = imageSrc(w2g.club_logo_url, origin) || `https://commander.smarter.poker${DEFAULT_RECEIPT_LOGO_URL}`;
  const clubName = w2g.club_name || w2g.payer_name;
  const safe = escapeHtml;
  const copies = [
    { label: 'CLUB / CASINO COPY', tin: fullTin, dateOfBirth: clubDob },
    { label: 'PLAYER COPY', tin: fullTin ? `XXX-XX-${fullTin.slice(-4)}` : '' },
  ];
  const block = (title, fields) => `<section><h2>${safe(title)}</h2><dl>${fields.map(([label, value]) =>
    `<dt>${safe(label)}</dt><dd>${safe(value || 'Unavailable')}</dd>`).join('')}</dl></section>`;

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer">
  <title>Restricted W-2G Worksheet</title><style>
  @page{size:letter;margin:14mm}
  *{box-sizing:border-box}body{font:12.5px Arial,sans-serif;color:#121212;margin:0;background:#fff}
  article{break-after:page;margin:0 auto;max-width:185mm}article:last-child{break-after:auto}
  header{text-align:center;border-bottom:2px solid #111;padding-bottom:12px}
  img{display:block;max-width:45mm;max-height:25mm;object-fit:contain;margin:0 auto 8px}
  h1,h2,p{margin:0}h1{font:700 22px Georgia,serif;margin-bottom:4px}
  h2{font-size:13px;margin-bottom:7px}section{border:1px solid #222;padding:10px;margin-top:12px;break-inside:avoid}
  .notice{margin:12px 0;line-height:1.5}.stamp{text-align:center;border-top:2px solid #111;padding:12px;margin-top:18px;font-weight:800;letter-spacing:1px}
  dl{display:grid;grid-template-columns:1fr 1fr;gap:7px 12px;margin:0}dt{font-weight:600}dd{margin:0;overflow-wrap:anywhere}
  </style></head><body>${copies.map(copy => `<article>
  <header><img alt="" referrerpolicy="no-referrer" crossorigin="anonymous" data-receipt-logo="1" src="${safe(logo)}">
  <h1>${safe(clubName)}</h1><p>RESTRICTED W-2G WORKSHEET${reprint ? ' · REPRINT' : ''}</p></header>
  <p class="notice">Use This Worksheet To Verify And Prepare The Official IRS Form W-2G. Keep It With Restricted Tax Records.</p>
  ${block('Payer', [['Legal Name', w2g.payer_name], ['Address', w2g.payer_address], ['EIN', w2g.payer_ein], ['Tax Year', w2g.tax_year]])}
  ${block('Winner', [['Name', w2g.winner_name], ['Mailing Address', winnerAddress], ['Taxpayer ID', copy.tin || (w2g.tin_status === 'refused' ? 'Refused' : 'Verify Separately')],
    ...(copy.label === 'CLUB / CASINO COPY' ? [
      ['Date Of Birth (Internal Verification)', copy.dateOfBirth],
      ['First Identification', firstIdentification],
      ['Second Identification', secondIdentification],
    ] : [])])}
  ${block('Winnings And Withholding', [
    ['Date Of Event', w2g.box2_date_won], ['Wager Type', w2g.box3_wager_type],
    ['Gross Proceeds', money(w2g.gross_proceeds)], ['Recorded Wager For Tax Worksheet', money(w2g.wager)],
    ['Box 1 · Reportable Winnings', money(w2g.box1_reportable_winnings)], ['Box 4 · Federal Tax Withheld', money(w2g.box4_federal_withheld)],
    ['Event / Sponsor', w2g.box5_transaction],
    ...(Object.hasOwn(w2g, 'total_invested')
      ? [['Recorded Event Investment (Operational)', money(w2g.total_invested) || 'Complete Record Unavailable']]
      : []),
  ])}
  ${block('Preparation Record', [['Employee', w2g.prepared_by], ['Tax Event Reference', w2g.tax_event_id]])}
  <div class="stamp">${copy.label} · CONFIDENTIAL</div></article>`).join('')}</body></html>`;
}

export function closeRestrictedWorksheet(popup) {
  if (!popup.closed) popup.close();
}

export async function printRestrictedWorksheet(popup, html) {
  popup.document.open();
  popup.document.write(html);
  popup.document.close();
  popup.onafterprint = () => {
    popup.onafterprint = null;
    closeRestrictedWorksheet(popup);
  };
  popup.focus();
  const logos = new Map();
  await Promise.allSettled(Array.from(popup.document.images, image => prepareBrowserPrintImage(image, logos)));
  if (!popup.closed) popup.print();
}
