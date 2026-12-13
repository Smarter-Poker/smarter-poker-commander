import { openPrintReport } from './reportExport';

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function openTabletSeatSlipPreview({ venueName, title, lines }) {
    const safeVenue = escapeHtml(venueName);
    const safeTitle = escapeHtml(title);
    const rowsHtml = lines.map(({ label, value }) => (
        `<tr><td style="padding:4px 8px;color:#555;">${escapeHtml(label)}</td><td style="padding:4px 8px;font-weight:700;text-align:right;">${escapeHtml(value)}</td></tr>`
    )).join('');

    return openPrintReport({
        title: `${venueName} - ${title}`,
        venueName,
        sections: [{ title, headers: ['Field', 'Detail'], rows: lines.map(({ label, value }) => [label, value]) }],
        html: `<div style="max-width:340px;margin:0 auto;font-family:monospace;"><h2 style="text-align:center;margin:0 0 8px;">${safeVenue}</h2><p style="text-align:center;font-weight:700;margin:0 0 12px;">${safeTitle}</p><table style="width:100%;border-collapse:collapse;font-size:13px;">${rowsHtml}</table></div>`,
    });
}
