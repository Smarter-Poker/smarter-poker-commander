/**
 * Thermal and HTML receipt payload builders for Comp System awards and redemptions.
 */
import { asNumber } from '../../../../lib/commander/apiShape';
import { escapeHtml, formatDurationMinutes } from './compsShared';
import {
  buildReceiptVerificationHtmlBlock,
  resolveReceiptVerificationUrl,
  receiptLogoHtml,
} from '../../../../lib/commander/receiptTemplates';

export function buildCompReceiptPayload(data) {
  const title = data.title || 'Comp Award Receipt';
  const safeMember = escapeHtml(data.memberName);
  const safeCategory = escapeHtml(data.category);
  const safeNotes = escapeHtml(data.notes || '');
  const authorizer = data.authorizedBy || '';
  const authorizationLabel = data.authorizedPin === true ? 'PIN Authorized By' : 'Processed By';
  const reference = data.compLogId || data.comp_log_id || '';
  const reason = data.reason || '';
  const receiptBalance = data.receiptBalance ?? data.newBalance;
  const safeTime = escapeHtml(data.timestamp || new Date().toLocaleString());
  const safeDuration = escapeHtml(data.durationLabel || '');

  const amountLine = data.isMembership
    ? `<div class="amount">${safeDuration}</div>
       <div class="center bold" style="font-size:16px;margin:-8px 0 4px">$${Number(data.amount || 0).toFixed(2)} Club Expense</div>`
    : `<div class="amount">$${Number(data.amount || 0).toFixed(2)}</div>`;

  const balanceLine = data.isMembership && data.newExpires
    ? `<div class="row"><span>Active Through:</span><span class="bold">${escapeHtml(new Date(data.newExpires).toLocaleDateString())}</span></div>`
    : `<div class="row"><span>New Comp Balance:</span><span class="bold">$${Number(receiptBalance || 0).toFixed(2)}</span></div>`;

  const verifyUrl = resolveReceiptVerificationUrl(data);
  const verifyHtml = buildReceiptVerificationHtmlBlock(data);

  const html = `<!DOCTYPE html>
    <html>
    <head><title>${escapeHtml(title)}</title>
    <style>
      @page { margin: 0; size: 80mm auto; }
      body { font-family: 'Courier New', monospace; width: 280px; margin: 0 auto; padding: 16px 0; color: #000; }
      .center { text-align: center; }
      .divider { border-top: 1px dashed #000; margin: 8px 0; }
      .bold { font-weight: bold; }
      .row { display: flex; justify-content: space-between; margin: 4px 0; font-size: 12px; gap: 8px; }
      h2 { margin: 0 0 4px; font-size: 16px; }
      .amount { font-size: 26px; font-weight: bold; text-align: center; margin: 10px 0; }
      .footer { font-size: 10px; text-align: center; margin-top: 14px; color: #444; }
      .stamp { border: 2px solid #000; padding: 4px 12px; display: inline-block; font-weight: bold; font-size: 11px; margin-top: 8px; letter-spacing: 1px; }
    </style>
    </head>
    <body>
      <div class="center">
        ${receiptLogoHtml(data.venueLogoUrl)}
        <p style="font-size:16px;font-weight:bold;margin:0;">${escapeHtml(data.venueName || 'Club Commander')}</p>
        <h2>${escapeHtml(title.toUpperCase())}</h2>
      </div>
      <div class="divider"></div>
      <div class="row"><span>Date:</span><span>${safeTime}</span></div>
      <div class="row"><span>Member:</span><span class="bold">${safeMember}</span></div>
      <div class="row"><span>Category:</span><span>${safeCategory}</span></div>
      ${reason ? `<div class="row"><span>Reason:</span><span>${escapeHtml(reason)}</span></div>` : ''}
      ${safeNotes ? `<div class="row"><span>Notes:</span><span>${safeNotes}</span></div>` : ''}
      ${reference ? `<div class="row"><span>Reference:</span><span class="bold">${escapeHtml(reference)}</span></div>` : ''}
      ${data.originalCompLogId ? `<div class="row"><span>Original Reference:</span><span>${escapeHtml(data.originalCompLogId)}</span></div>` : ''}
      <div class="divider"></div>
      ${amountLine}
      <div class="divider"></div>
      ${balanceLine}
      ${authorizer ? `<div class="row"><span>${authorizationLabel}:</span><span>${escapeHtml(authorizer)}</span></div>` : ''}
      ${verifyHtml}
      <div class="footer">
        <p>This Comp Has Been Logged And Documented.</p>
      </div>
    </body>
    </html>`;

  const thermalReceipts = [{
    venueName: data.venueName || 'Club Commander',
    venueLogoUrl: data.venueLogoUrl,
    title: title.toUpperCase(),
    lines: [
      { label: 'Date', value: data.timestamp || new Date().toLocaleString() },
      { label: 'Member', value: data.memberName || 'Member' },
      { label: 'Category', value: data.category || 'Comp' },
      ...(data.isMembership && data.durationLabel ? [{ label: 'Plan', value: data.durationLabel }] : []),
      ...(reason ? [{ label: 'Reason', value: reason }] : []),
      ...(data.notes ? [{ label: 'Notes', value: data.notes }] : []),
      ...(reference ? [{ label: 'Reference', value: reference }] : []),
      ...(data.originalCompLogId ? [{ label: 'Original Reference', value: data.originalCompLogId }] : []),
      data.isMembership && data.newExpires
        ? { label: 'Active Through', value: new Date(data.newExpires).toLocaleDateString() }
        : { label: 'New Balance', value: `$${Number(receiptBalance || 0).toFixed(2)}` },
      ...(authorizer ? [{ label: authorizationLabel, value: authorizer }] : []),
    ],
    total: `$${Number(data.amount || 0).toFixed(2)}`,
    ...(verifyUrl ? { qrCode: verifyUrl, qrCaption: 'Scan To Verify Receipt', verification_url: verifyUrl } : {}),
    footer: ['Club Commander'],
  }];

  return {
    html,
    thermalReceipts,
    title,
    role: 'cage',
    receiptKind: 'comp',
    openDrawer: false,
    playerName: data?.memberName || '',
    amount: `$${Number(data?.amount || 0).toFixed(2)}`,
  };
}

export function buildCompAwardReceiptData(data, {
  member, numericAmount, catLabel, durationLabel, isMembership, isFreeTime, compNotes,
}) {
  const priorBalance = asNumber(member.comp_balance, 0);
  const defaultBalance = priorBalance + (isMembership || isFreeTime ? 0 : numericAmount);
  return {
    memberName: `${member.first_name} ${member.last_name}`,
    amount: data.amount ?? numericAmount,
    category: catLabel,
    durationLabel,
    isMembership,
    notes: data.replayed ? null : compNotes,
    reason: data.reason,
    authorizedBy: data.authorized_by,
    authorizedPin: data.authorized_pin === true,
    compLogId: data.comp_log_id,
    newBalance: data.new_balance == null ? defaultBalance : asNumber(data.new_balance, priorBalance),
    newExpires: data.membership_expires || null,
    verification_token: data.verification_token || null,
    verification_url: data.verification_url || null,
    verification_qr_data_url: data.verification_qr_data_url || null,
    timestamp: data.created_at || new Date().toLocaleString(),
    receiptBalance: data.receipt_balance_after,
  };
}

export function buildCompVoidReceiptData(logEntry, result) {
  return {
    title: 'Comp Void Receipt',
    memberName: logEntry.member_name || 'Member',
    amount: result.reversed_amount,
    category: result.comp_category || logEntry.comp_category || 'Comp',
    reason: result.reason,
    authorizedBy: result.authorized_by,
    authorizedPin: result.authorized_pin === true,
    compLogId: result.comp_log_id,
    originalCompLogId: result.voided_comp_id,
    newBalance: result.new_balance,
    timestamp: result.created_at,
  };
}

export function buildRedemptionVoucherPayload(v) {
  const safeCode = escapeHtml(v.voucher_code || 'VOUCHER');
  const safeMember = escapeHtml(v.member_name || 'Member');
  const safeLabel = escapeHtml(v.redemption_label || v.redemption_type || 'Comp Redemption');
  const safeLocation = escapeHtml(v.location || '');
  const safeNotes = escapeHtml(v.notes || '');
  const authorizer = v.authorized_by || '';
  const authorizationLabel = v.authorized_pin === true ? 'PIN Authorized By' : 'Processed By';
  const reference = v.comp_log_id || '';
  const receiptBalance = v.receipt_balance_after ?? v.new_balance;
  const safeDate = escapeHtml(v.created_at ? new Date(v.created_at).toLocaleString() : new Date().toLocaleString());
  const verifyUrl = resolveReceiptVerificationUrl(v);
  const verifyHtml = buildReceiptVerificationHtmlBlock(v);

  const html = `<!DOCTYPE html>
    <html>
    <head><title>Comp Redemption Voucher</title>
    <style>
      @page { margin: 0; size: 80mm auto; }
      body { font-family: 'Courier New', monospace; width: 280px; margin: 0 auto; padding: 16px 0; color: #000; }
      .center { text-align: center; }
      .divider { border-top: 1px dashed #000; margin: 8px 0; }
      .bold { font-weight: bold; }
      .row { display: flex; justify-content: space-between; margin: 4px 0; font-size: 12px; gap: 8px; }
      .code { font-size: 14px; font-weight: bold; letter-spacing: 2px; border: 1px solid #000; padding: 4px 8px; display: inline-block; margin-top: 6px; }
      .amount { font-size: 28px; font-weight: bold; text-align: center; margin: 10px 0; }
      .footer { font-size: 10px; text-align: center; margin-top: 14px; color: #444; }
    </style>
    </head>
    <body>
      <div class="center">
        ${receiptLogoHtml(v.venueLogoUrl)}
        <p style="font-size:16px;font-weight:bold;margin:0;">${escapeHtml(v.venueName || 'Club Commander')}</p>
        <h2 style="margin:0;font-size:16px;">COMP REDEMPTION VOUCHER</h2>
        <div class="code">${safeCode}</div>
      </div>
      <div class="divider"></div>
      <div class="row"><span>Date:</span><span>${safeDate}</span></div>
      <div class="row"><span>Member:</span><span class="bold">${safeMember}</span></div>
      <div class="row"><span>Redeem For:</span><span class="bold">${safeLabel}</span></div>
      ${safeLocation ? `<div class="row"><span>Location:</span><span>${safeLocation}</span></div>` : ''}
      ${Number(v.time_minutes_added) > 0 ? `<div class="row"><span>Table Time Added:</span><span class="bold">${escapeHtml(formatDurationMinutes(v.time_minutes_added))}</span></div>` : ''}
      ${safeNotes ? `<div class="row"><span>Notes:</span><span>${safeNotes}</span></div>` : ''}
      <div class="divider"></div>
      <div class="amount">$${Number(v.amount || 0).toFixed(2)}</div>
      <div class="center" style="font-size:11px;font-weight:bold;">REDEEMED VALUE</div>
      <div class="divider"></div>
      <div class="row"><span>Remaining Balance:</span><span class="bold">$${Number(receiptBalance || 0).toFixed(2)}</span></div>
      ${v.reason ? `<div class="row"><span>Reason:</span><span>${escapeHtml(v.reason)}</span></div>` : ''}
      ${reference ? `<div class="row"><span>Reference:</span><span class="bold">${escapeHtml(reference)}</span></div>` : ''}
      ${authorizer ? `<div class="row"><span>${authorizationLabel}:</span><span>${escapeHtml(authorizer)}</span></div>` : ''}
      ${verifyHtml}
      <div class="footer">
        <p>Present This Voucher At Point Of Service.</p>
      </div>
    </body>
    </html>`;

  const thermalReceipts = [{
    venueName: v.venueName || 'Club Commander',
    venueLogoUrl: v.venueLogoUrl,
    title: 'COMP REDEMPTION VOUCHER',
    lines: [
      { label: 'Voucher Code', value: v.voucher_code || 'VOUCHER' },
      { label: 'Date', value: v.created_at ? new Date(v.created_at).toLocaleString() : new Date().toLocaleString() },
      { label: 'Member', value: v.member_name || 'Member' },
      { label: 'Redeem For', value: v.redemption_label || v.redemption_type || 'Comp Redemption' },
      ...(v.location ? [{ label: 'Location', value: v.location }] : []),
      ...(Number(v.time_minutes_added) > 0 ? [{ label: 'Table Time', value: formatDurationMinutes(v.time_minutes_added) }] : []),
      ...(v.notes ? [{ label: 'Notes', value: v.notes }] : []),
      { label: 'Remaining', value: `$${Number(receiptBalance || 0).toFixed(2)}` },
      ...(v.reason ? [{ label: 'Reason', value: v.reason }] : []),
      ...(reference ? [{ label: 'Reference', value: reference }] : []),
      ...(authorizer ? [{ label: authorizationLabel, value: authorizer }] : []),
    ],
    total: `$${Number(v.amount || 0).toFixed(2)}`,
    ...(verifyUrl ? { qrCode: verifyUrl, qrCaption: 'Scan To Verify Voucher', verification_url: verifyUrl } : {}),
    footer: ['Present This Voucher At Point Of Service.', 'Club Commander'],
  }];

  return {
    html,
    thermalReceipts,
    title: 'Comp Redemption Voucher',
    role: 'cage',
    receiptKind: 'comp_voucher',
    openDrawer: false,
    playerName: v?.member_name || '',
    amount: `$${Number(v?.amount || 0).toFixed(2)}`,
  };
}
