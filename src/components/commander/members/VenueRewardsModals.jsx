/**
 * Dynamically loaded modals for Earned Venue Rewards management:
 *  - RewardsPosterDialog (1-click Printable Lobby Poster + Scannable Check-Rewards QR)
 *  - RewardsImpactPreviewDialog (Before/After Member Tier Impact Preview before Save)
 *  - MemberRewardAdjustmentDialog (PIN-verified Bonus Points & VIP Status Match)
 */
import { useEffect, useMemo, useState } from 'react';
import { Award, Download, Loader2, Lock, Printer, Sparkles, TrendingUp, X } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, readJson } from '../../../lib/commander/apiShape';
import { qrSymbol } from '../../../lib/commander/qrSymbol';
import {
  ALL_REWARD_TIERS,
  DEFAULT_REWARD_RULES,
  DEFAULT_TIER_COLORS,
  computeHoursRequired,
  getActiveRewardTierFields,
} from '../../../lib/commander/venueRewards';
import { normalizeSdColor } from '../../../lib/commander/sdPaletteRuntime';

const CADENCE_LABELS = {
  lifetime: 'Lifetime Points',
  annual: 'Resets Annually',
  quarterly: 'Resets Quarterly',
  monthly: 'Resets Monthly',
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function printHtmlViaHiddenIframe(html) {
  if (typeof document === 'undefined') return;
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
  };
  setTimeout(() => {
    try {
      iframe.contentWindow?.addEventListener?.('afterprint', cleanup, { once: true });
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } catch {
      cleanup();
    } finally {
      setTimeout(cleanup, 60000);
    }
  }, 150);
}

export function downloadQrPng(targetUrl, filename = 'commander-rewards-qr.png', title = '') {
  if (typeof document === 'undefined' || !targetUrl) return;
  const sym = qrSymbol(targetUrl, { quietZone: 3 });
  const canvas = document.createElement('canvas');
  const scale = 12;
  const qrPixels = sym.width * scale;
  const headerH = title ? 56 : 20;
  canvas.width = qrPixels + 40;
  canvas.height = qrPixels + headerH + 40;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (title) {
    ctx.fillStyle = '#040D18';
    ctx.font = 'bold 20px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(String(title).slice(0, 42), canvas.width / 2, 36);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${qrPixels}" height="${qrPixels}" viewBox="${-sym.quietZone} ${-sym.quietZone} ${sym.width} ${sym.width}" shape-rendering="crispEdges"><rect x="${-sym.quietZone}" y="${-sym.quietZone}" width="${sym.width}" height="${sym.width}" fill="#FFFFFF"/><path d="${sym.path}" fill="#040D18"/></svg>`;
  const img = new window.Image();
  img.onload = () => {
    ctx.drawImage(img, 20, headerH, qrPixels, qrPixels);
    const link = document.createElement('a');
    link.download = filename;
    link.href = canvas.toDataURL('image/png');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function RewardsPosterDialog({ open, onClose, venueId, venueName = '', rules }) {
  const merged = { ...DEFAULT_REWARD_RULES, ...(rules || {}) };
  const activeFields = getActiveRewardTierFields(merged.tier_count);
  const lookupUrl = useMemo(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://commander.smarter.poker';
    return `${origin}/commander/rewards/${encodeURIComponent(String(venueId || ''))}`;
  }, [venueId]);

  const qr = useMemo(() => {
    try {
      return qrSymbol(lookupUrl, { quietZone: 2 });
    } catch {
      return null;
    }
  }, [lookupUrl]);

  if (!open) return null;

  const handlePrintPoster = () => {
    const tiersHtml = activeFields.map((f, idx) => {
      const label = escapeHtml(merged[f.labelKey] || f.defaultLabel);
      const pts = f.pointsKey ? `${Number(merged[f.pointsKey] || 0).toLocaleString()} Points` : 'Starting Tier';
      const hrs = f.pointsKey ? computeHoursRequired(merged[f.pointsKey], merged.points_per_hour, merged.promo_multiplier) : null;
      const perk = escapeHtml(merged[f.perkKey] || '');
      const autoPerks = [];
      if (f.compMultKey && Number(merged[f.compMultKey] || 1) > 1) autoPerks.push(`${Number(merged[f.compMultKey])}x Comps`);
      if (f.seatDiscKey && Number(merged[f.seatDiscKey] || 0) > 0) autoPerks.push(`${Number(merged[f.seatDiscKey])}% Seat Discount`);
      if (f.priorityKey && merged[f.priorityKey]) autoPerks.push('Priority Waitlist');
      return `<div class="tier-row">
        <div class="tier-head"><strong>${idx + 1}. ${label}</strong><span>${pts}${hrs !== null ? ` (~${hrs} Hrs)` : ''}</span></div>
        ${perk ? `<p class="tier-perk">${perk}</p>` : ''}
        ${autoPerks.length > 0 ? `<p class="tier-auto">${escapeHtml(autoPerks.join(' · '))}</p>` : ''}
      </div>`;
    }).join('');

    const qrSvg = qr
      ? `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="${-qr.quietZone} ${-qr.quietZone} ${qr.width} ${qr.width}" shape-rendering="crispEdges"><rect x="${-qr.quietZone}" y="${-qr.quietZone}" width="${qr.width}" height="${qr.width}" fill="#ffffff"/><path d="${qr.path}" fill="#000000"/></svg>`
      : '';

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>${escapeHtml(merged.program_name)} Poster</title>
<style>
  @page { size: letter portrait; margin: 14mm; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif; color: #000; background: #fff; margin: 0; padding: 0; }
  .poster { border: 3px solid #000; padding: 24px; }
  .venue { font-size: 14px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.14em; margin: 0 0 6px; }
  h1 { font-size: 32px; font-weight: 900; margin: 0 0 8px; }
  .sub { font-size: 15px; margin: 0 0 20px; border-bottom: 2px solid #000; padding-bottom: 12px; }
  .tier-row { border: 1.5px solid #000; padding: 12px 14px; margin-bottom: 10px; }
  .tier-head { display: flex; justify-content: space-between; font-size: 18px; }
  .tier-perk { margin: 6px 0 0; font-size: 14px; }
  .tier-auto { margin: 4px 0 0; font-size: 12px; font-weight: 700; text-transform: uppercase; }
  .footer { margin-top: 22px; border-top: 2px solid #000; padding-top: 16px; display: flex; align-items: center; gap: 18px; }
  .footer-text h2 { margin: 0 0 4px; font-size: 18px; }
  .footer-text p { margin: 0; font-size: 13px; }
</style></head><body>
<div class="poster">
  <p class="venue">${escapeHtml(venueName || 'Club Commander Poker Room')}</p>
  <h1>${escapeHtml(merged.program_name || 'Earned Venue Rewards')}</h1>
  <p class="sub">Earn ${Number(merged.points_per_hour || 10)} Points Per Hour${Number(merged.points_per_tournament || 0) > 0 ? ` · +${Number(merged.points_per_tournament)} Pts Per Tournament` : ''}${Number(merged.promo_multiplier || 1) > 1 ? ` · ${Number(merged.promo_multiplier)}x ${escapeHtml(merged.promo_multiplier_label || 'Bonus')}` : ''} · ${escapeHtml(CADENCE_LABELS[merged.reset_cadence] || 'Lifetime Points')}</p>
  ${tiersHtml}
  <div class="footer">
    <div>${qrSvg}</div>
    <div class="footer-text">
      <h2>Scan To Check Your Points &amp; Tier</h2>
      <p>Use Your Club Member Card QR Anytime At The Front Desk Or From Your Phone.</p>
      <p style="margin-top:6px;font-family:monospace;">${escapeHtml(lookupUrl)}</p>
    </div>
  </div>
</div>
</body></html>`;
    printHtmlViaHiddenIframe(html);
  };

  return (
    <SatinDialog
      id="rewards-lobby-poster"
      open
      onDismiss={onClose}
      labelledBy="rewards-lobby-poster-title"
      sheetClassName="w-full max-w-xl max-h-[90vh] overflow-y-auto p-0"
    >
      <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] px-5 py-4 flex items-center justify-between z-10">
        <div className="flex items-center gap-2">
          <Printer className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          <h3 id="rewards-lobby-poster-title" className="text-base font-bold text-[#F2F7FF]">
            Printable Lobby Rewards Poster
          </h3>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={onClose}
          className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-1.5"
          aria-label="Close Rewards Poster Modal"
        >
          <X className="w-5 h-5" />
        </SatinButton>
      </div>

      <div className="p-5 space-y-4">
        <div className="rounded-xl border border-[#445E77] bg-[#040D18] p-4 space-y-3">
          <div className="text-center space-y-1 border-b border-[#35506B] pb-3">
            <p className="text-xs font-bold uppercase tracking-widest text-[#9FB3C8]">
              {venueName || 'Poker Room Loyalty'}
            </p>
            <h4 className="text-xl font-black text-white">{merged.program_name}</h4>
            <p className="text-xs text-[#BDD0E2]">
              {merged.points_per_hour} Points Per Hour
              {Number(merged.points_per_tournament || 0) > 0 ? ` · +${merged.points_per_tournament} Pts Per Tournament` : ''}
              {Number(merged.promo_multiplier || 1) > 1 ? ` · ${Number(merged.promo_multiplier)}x ${merged.promo_multiplier_label || 'Bonus'}` : ''}
              {` · ${CADENCE_LABELS[merged.reset_cadence] || 'Lifetime Points'}`}
            </p>
          </div>

          <div className="space-y-2">
            {activeFields.map((f, idx) => {
              const color = normalizeSdColor(merged[f.colorKey] || DEFAULT_TIER_COLORS[f.colorKey], '#1054AE');
              const hrs = f.pointsKey ? computeHoursRequired(merged[f.pointsKey], merged.points_per_hour, merged.promo_multiplier) : null;
              const autoPerks = [];
              if (f.compMultKey && Number(merged[f.compMultKey] || 1) > 1) autoPerks.push(`${Number(merged[f.compMultKey])}x Comps`);
              if (f.seatDiscKey && Number(merged[f.seatDiscKey] || 0) > 0) autoPerks.push(`${Number(merged[f.seatDiscKey])}% Seat Discount`);
              if (f.priorityKey && merged[f.priorityKey]) autoPerks.push('Priority Waitlist');
              return (
                <div
                  key={f.tier}
                  className="rounded-lg border border-[#35506B] bg-[#0A1829] px-3 py-2 flex items-start justify-between gap-3"
                  style={{ borderLeftWidth: 4, borderLeftColor: color }}
                >
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-white">{merged[f.labelKey] || f.defaultLabel}</p>
                    {merged[f.perkKey] && <p className="text-xs text-[#BDD0E2]">{merged[f.perkKey]}</p>}
                    {autoPerks.length > 0 && (
                      <p className="text-[11px] font-semibold text-[#9FB3C8] mt-0.5">{autoPerks.join(' · ')}</p>
                    )}
                  </div>
                  <span className="text-xs font-bold text-[#F2F7FF] whitespace-nowrap">
                    {idx === 0
                      ? 'Starting Tier'
                      : `${Number(merged[f.pointsKey] || 0).toLocaleString()} Pts${hrs !== null ? ` (~${hrs}h)` : ''}`}
                  </span>
                </div>
              );
            })}
          </div>

          {qr && (
            <div className="flex flex-col sm:flex-row items-center gap-4 pt-3 border-t border-[#35506B]">
              <div className="p-2 bg-white rounded-lg shrink-0">
                <svg
                  width="112"
                  height="112"
                  viewBox={`${-qr.quietZone} ${-qr.quietZone} ${qr.width} ${qr.width}`}
                  shapeRendering="crispEdges"
                  role="img"
                  aria-label="Member Check My Rewards QR Code"
                >
                  <rect x={-qr.quietZone} y={-qr.quietZone} width={qr.width} height={qr.width} fill="#FFFFFF" />
                  <path d={qr.path} fill="#040D18" />
                </svg>
              </div>
              <div className="text-center sm:text-left space-y-1 min-w-0">
                <p className="text-sm font-bold text-white">Scan To Check Your Points &amp; Tier</p>
                <p className="text-xs text-[#BDD0E2]">Print For Your Front Desk, Cage, Or Lobby Frame.</p>
                <code className="block text-[11px] text-[#9FB3C8] break-all">{lookupUrl}</code>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => downloadQrPng(lookupUrl, `venue-${venueId}-rewards-qr.png`, merged.program_name)}
            className="inline-flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" /> Download QR PNG
          </SatinButton>
          <SatinButton
            type="button"
            variant="primary"
            size="sm"
            onClick={handlePrintPoster}
            className="inline-flex items-center gap-1.5"
          >
            <Printer className="w-4 h-4" /> Print Lobby Poster
          </SatinButton>
        </div>
      </div>
    </SatinDialog>
  );
}

export function RewardsImpactPreviewDialog({ open, onClose, venueId, candidateRules, onConfirmSave, saving }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState(null);
  const rulesKey = useMemo(
    () => (candidateRules ? JSON.stringify(candidateRules) : ''),
    [candidateRules]
  );

  useEffect(() => {
    if (!open || !venueId || !rulesKey) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError('');
      try {
        const res = await commanderFetch(`/api/commander/memberships/rewards-analytics?venue_id=${encodeURIComponent(venueId)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ preview_rules: JSON.parse(rulesKey) }),
        });
        const json = await readJson(res);
        if (cancelled) return;
        if (!res.ok || !json?.success) {
          setError(apiError(json, 'Could Not Preview Member Impact'));
          return;
        }
        setSummary(apiData(json) || null);
      } catch {
        if (!cancelled) setError('Network Error Previewing Member Impact');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [open, venueId, rulesKey]);

  if (!open) return null;

  const preview = summary?.preview || null;
  const curDist = summary?.current_distribution || {};
  const newDist = preview?.distribution || {};
  const activeFields = getActiveRewardTierFields(candidateRules?.tier_count || 4);

  return (
    <SatinDialog
      id="rewards-impact-preview"
      open
      onDismiss={() => { if (!saving) onClose(); }}
      disableEscape={Boolean(saving)}
      labelledBy="rewards-impact-preview-title"
      sheetClassName="w-full max-w-lg max-h-[90vh] overflow-y-auto p-0"
    >
      <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] px-5 py-4 flex items-center justify-between z-10">
        <div className="flex items-center gap-2">
          <TrendingUp className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          <h3 id="rewards-impact-preview-title" className="text-base font-bold text-[#F2F7FF]">
            Threshold Impact Preview
          </h3>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          disabled={Boolean(saving)}
          onClick={onClose}
          className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-1.5"
          aria-label="Close Impact Preview Modal"
        >
          <X className="w-5 h-5" />
        </SatinButton>
      </div>

      <div className="p-5 space-y-4">
        {loading ? (
          <div className="py-8 text-center">
            <Loader2 className="w-7 h-7 animate-spin text-[#F2F7FF] mx-auto mb-2" />
            <p className="text-xs text-[#BDD0E2]">Calculating Live Member Tier Impact...</p>
          </div>
        ) : error ? (
          <p role="alert" className="text-sm text-[#FCA5A5] font-semibold">{error}</p>
        ) : preview ? (
          <>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-3">
                <p className="text-xl font-bold text-[#F2F7FF]">{Number(preview.upgrades_count || 0)}</p>
                <p className="text-xs text-[#9FB3C8]">Tier Upgrades</p>
              </div>
              <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-3">
                <p className="text-xl font-bold text-[#FCA5A5]">{Number(preview.downgrades_count || 0)}</p>
                <p className="text-xs text-[#9FB3C8]">Tier Downgrades</p>
              </div>
              <div className="rounded-lg bg-[#0D192E] border border-[#1E3A5F] p-3">
                <p className="text-xl font-bold text-[#BDD0E2]">{Number(preview.unchanged_count || 0)}</p>
                <p className="text-xs text-[#9FB3C8]">Unchanged</p>
              </div>
            </div>

            <div className="rounded-xl border border-[#35506B] bg-[#071420] divide-y divide-[#1E3A5F]">
              {activeFields.map((f) => (
                <div key={f.tier} className="px-3.5 py-2.5 flex items-center justify-between text-xs">
                  <span className="font-bold text-[#F2F7FF]">{candidateRules?.[f.labelKey] || f.defaultLabel}</span>
                  <span className="text-[#BDD0E2]">
                    Current: <strong>{Number(curDist[f.tier] || 0)}</strong> → After Save: <strong className="text-white">{Number(newDist[f.tier] || 0)}</strong>
                  </span>
                </div>
              ))}
            </div>
          </>
        ) : null}

        <div className="flex justify-end gap-2 pt-2 border-t border-[#1E3A5F]">
          <SatinButton type="button" variant="secondary" size="sm" disabled={Boolean(saving)} onClick={onClose}>
            Cancel
          </SatinButton>
          {typeof onConfirmSave === 'function' && (
            <SatinButton
              type="button"
              variant="primary"
              size="sm"
              disabled={Boolean(saving) || loading || Boolean(error)}
              onClick={onConfirmSave}
            >
              {saving ? 'Saving Rewards' : 'Apply And Save Rules'}
            </SatinButton>
          )}
        </div>
      </div>
    </SatinDialog>
  );
}

export function MemberRewardAdjustmentDialog({
  open,
  onClose,
  venueId,
  memberId,
  tierCount = 4,
  requiresManagerPin = false,
  tierLabels = null,
  onSaved,
}) {
  const [pointsDelta, setPointsDelta] = useState('');
  const [floorTier, setFloorTier] = useState('');
  const [floorDays, setFloorDays] = useState('90');
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) {
      setPointsDelta('');
      setFloorTier('');
      setFloorDays('90');
      setReason('');
      setPin('');
      setError('');
    }
  }, [open]);

  if (!open) return null;

  const availableTiers = ALL_REWARD_TIERS.slice(1, Math.max(3, Math.min(5, Number(tierCount) || 4)));

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    setError('');
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      setError('A Reason Is Required For Rewards Adjustments');
      return;
    }
    const pts = pointsDelta === '' ? 0 : parseInt(pointsDelta, 10);
    if (Number.isNaN(pts) || (pts === 0 && !floorTier)) {
      setError('Enter Bonus Points Or Choose A Status Match Tier');
      return;
    }
    if (requiresManagerPin && !pin.trim()) {
      setError('A Manager Or Owner PIN Is Required To Apply Rewards Adjustments');
      return;
    }

    setSubmitting(true);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (pin.trim()) {
        const pinRes = await commanderFetch('/api/commander/staff/verify-pin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ venue_id: venueId, pin_code: pin.trim(), purpose: 'override' }),
        });
        const pinJson = await readJson(pinRes);
        const pinPayload = apiData(pinJson);
        if (!pinRes.ok || !pinJson?.success || !pinPayload.valid || !pinPayload.staff) {
          setError(apiError(pinJson, 'Invalid Manager PIN'));
          return;
        }
        headers['x-staff-override'] = JSON.stringify(pinPayload.staff);
      }

      const res = await commanderFetch('/api/commander/memberships/reward-adjustments', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          venue_id: venueId,
          member_id: memberId,
          points_delta: pts,
          floor_tier: floorTier || null,
          floor_expires_days: floorTier && floorDays ? parseInt(floorDays, 10) : null,
          source: floorTier ? 'status_match' : 'manager_bonus',
          reason: trimmedReason,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setError(apiError(json, 'Could Not Save Rewards Adjustment'));
        return;
      }
      setPointsDelta('');
      setFloorTier('');
      setReason('');
      setPin('');
      if (typeof onSaved === 'function') onSaved(json.data);
      onClose();
    } catch {
      setError('Network Error Saving Rewards Adjustment');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SatinDialog
      id="member-reward-adjustment"
      open
      onDismiss={() => { if (!submitting) onClose(); }}
      disableEscape={submitting}
      labelledBy="member-reward-adjustment-title"
      sheetClassName="w-full max-w-md max-h-[90vh] overflow-y-auto p-0"
    >
      <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] px-5 py-4 flex items-center justify-between z-10">
        <div className="flex items-center gap-2">
          <Sparkles className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          <h3 id="member-reward-adjustment-title" className="text-base font-bold text-[#F2F7FF]">
            Bonus Points &amp; VIP Status Match
          </h3>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={onClose}
          className="min-h-[44px] sm:min-h-[36px] min-w-[36px] p-1.5"
          aria-label="Close Rewards Adjustment Modal"
        >
          <X className="w-5 h-5" />
        </SatinButton>
      </div>

      <form onSubmit={handleSubmit} className="p-5 space-y-3.5">
        <label className="block text-xs text-[#BDD0E2]">
          Bonus / Adjustment Points (Positive Or Negative)
          <input
            type="number"
            step={1}
            min={-1000000}
            max={1000000}
            disabled={submitting}
            placeholder="Example: 150"
            value={pointsDelta}
            onChange={(e) => setPointsDelta(e.target.value)}
            className="mt-1 w-full rounded-md border border-[#445E77] bg-[#0A1829] px-3 py-2 text-sm text-white"
          />
        </label>

        <div className="grid grid-cols-2 gap-2.5">
          <label className="block text-xs text-[#BDD0E2]">
            VIP Status Match Tier (Optional)
            <select
              disabled={submitting}
              value={floorTier}
              onChange={(e) => setFloorTier(e.target.value)}
              className="mt-1 w-full rounded-md border border-[#445E77] bg-[#0A1829] px-3 py-2 text-sm text-white"
            >
              <option value="">None</option>
              {availableTiers.map((t) => (
                <option key={t} value={t}>
                  {(tierLabels && tierLabels[t]) || (t === 'Tier5' ? 'Tier 5 (Elite)' : t)}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs text-[#BDD0E2]">
            Match Duration (Days, Blank = Permanent)
            <input
              type="number"
              min={1}
              max={1825}
              step={1}
              disabled={submitting || !floorTier}
              placeholder="90 (Blank = Permanent)"
              value={floorDays}
              onChange={(e) => setFloorDays(e.target.value)}
              className="mt-1 w-full rounded-md border border-[#445E77] bg-[#0A1829] px-3 py-2 text-sm text-white disabled:opacity-50"
            />
          </label>
        </div>

        <label className="block text-xs text-[#BDD0E2]">
          Audit Reason (Required)
          <input
            type="text"
            required
            maxLength={240}
            disabled={submitting}
            placeholder="Example: Matched VIP Status From Competitor Card"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="mt-1 w-full rounded-md border border-[#445E77] bg-[#0A1829] px-3 py-2 text-sm text-white"
          />
        </label>

        <label className="block text-xs text-[#BDD0E2]">
          <span className="inline-flex items-center gap-1">
            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
            {requiresManagerPin
              ? 'Manager PIN Override (Required)'
              : 'Manager PIN Override (Optional If Already Manager)'}
          </span>
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            required={requiresManagerPin}
            maxLength={8}
            disabled={submitting}
            placeholder={requiresManagerPin ? 'Enter Manager PIN' : 'Enter Manager PIN If Needed'}
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            className="mt-1 w-full rounded-md border border-[#445E77] bg-[#0A1829] px-3 py-2 text-sm text-white"
          />
        </label>

        {error && <p role="alert" className="text-xs font-semibold text-[#FCA5A5]">{error}</p>}

        <div className="flex justify-end gap-2 pt-2 border-t border-[#1E3A5F]">
          <SatinButton type="button" variant="secondary" size="sm" disabled={submitting} onClick={onClose}>
            Cancel
          </SatinButton>
          <SatinButton type="submit" variant="primary" size="sm" disabled={submitting}>
            {submitting ? 'Applying...' : 'Apply Adjustment'}
          </SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}

export default RewardsPosterDialog;
