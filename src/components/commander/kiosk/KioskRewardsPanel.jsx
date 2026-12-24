/**
 * Kiosk rewards view (Phase 4, 2026-12-14).
 *
 *  1. The venue's public reward ladder, cached on the paired device so a brief
 *     Wi-Fi drop shows the last ladder with its "Last Updated" time.
 *  2. After the player scans their own card (POST /api/commander/kiosk/rewards):
 *     tier, points activity and, when the rewards store is on, the store.
 *  3. Redeem a store item for a printed single-use voucher whose signed QR
 *     is checked at /commander/verify-receipt.
 * Player language: the EN/ES toggle here writes the kiosk's player language
 * (commander_ui_lang), never the staff language.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, readJson } from '../../../lib/commander/apiShape';
import { parseCardPayload } from '../../../lib/commander/nfcReader';
import { readCachedLadder, saveCachedLadder } from '../../../lib/commander/kioskLadderCache';
import { rt, playerRewardsLocale } from '../../../lib/commander/playerRewardsI18n';
import { SatinButton, SatinPanel } from '../shared/Satin';
import RewardActivityList from '../player/RewardActivityList';
import PlayerLangToggle from '../player/PlayerLangToggle';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function newOperationId() {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  } catch { /* fall through */ }
  const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function LadderView({ ladder, lang, cachedAt }) {
  if (!ladder) return null;
  const locale = playerRewardsLocale(lang);
  return (
    <SatinPanel depth="inset" className="rounded-xl p-4 space-y-3" data-testid="kiosk-reward-ladder">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-bold text-white">{ladder.program_name}</h3>
        <span className="text-xs text-[#BDD0E2]">{rt(lang, 'pointsPerHour', { n: ladder.points_per_hour })}</span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {(ladder.tiers || []).map((t, idx) => (
          <div key={t.tier || idx} className="rounded-lg bg-[#071420] p-3" style={{ borderLeft: `4px solid ${t.color || '#1054AE'}` }}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-bold text-white uppercase">{t.label}</span>
              <span className="text-xs text-[#BDD0E2]">
                {idx === 0 ? rt(lang, 'startingTier') : rt(lang, 'tierPoints', { n: Number(t.points || 0).toLocaleString(locale) })}
              </span>
            </div>
            {t.perk && <p className="text-xs text-[#BDD0E2] mt-1">{t.perk}</p>}
          </div>
        ))}
      </div>
      {cachedAt && (
        <p className="text-xs text-[#9FB3C8]" role="status" data-testid="kiosk-ladder-last-updated">
          {rt(lang, 'offline')} · {rt(lang, 'lastUpdated', {
            time: new Date(cachedAt).toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
          })}
        </p>
      )}
    </SatinPanel>
  );
}

export default function KioskRewardsPanel({
  venueId,
  staffHeader = '',
  venueName = '',
  venueLogoUrl = '',
  lang = 'en',
  onLangChange,
  scannedCode = null,
  onBack,
  onStartCamera, cameraActive, cameraError, videoRef, onStopCamera,
}) {
  const [ladder, setLadder] = useState(null);
  const [ladderCachedAt, setLadderCachedAt] = useState(null);
  const [ladderLoading, setLadderLoading] = useState(true);
  const [cardInput, setCardInput] = useState('');
  const [card, setCard] = useState('');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmItem, setConfirmItem] = useState(null);
  const [operationId, setOperationId] = useState('');
  const [voucher, setVoucher] = useState(null);
  const [printStatus, setPrintStatus] = useState('');
  const redeemingRef = useRef(false);

  const headers = useMemo(
    () => (staffHeader ? { 'Content-Type': 'application/json', 'x-staff-session': staffHeader } : { 'Content-Type': 'application/json' }),
    [staffHeader],
  );

  // Public ladder with the device cache as the fallback for a brief outage.
  useEffect(() => {
    if (!venueId) return undefined;
    let cancelled = false;
    const showCache = () => {
      const cached = readCachedLadder(venueId);
      if (cached?.payload?.enabled && cached.payload.ladder) {
        setLadder(cached.payload.ladder);
        setLadderCachedAt(cached.savedAt);
      }
    };
    (async () => {
      setLadderLoading(true);
      try {
        const res = await fetch(`/api/commander/memberships/public-rewards?venue_id=${encodeURIComponent(String(venueId))}`, { cache: 'no-store' });
        const json = await readJson(res);
        if (cancelled) return;
        if (res.ok && json?.success) {
          const d = apiData(json);
          saveCachedLadder(venueId, d);
          setLadder(d.enabled ? d.ladder : null);
          setLadderCachedAt(null);
        } else {
          showCache();
        }
      } catch {
        if (!cancelled) showCache();
      } finally {
        if (!cancelled) setLadderLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [venueId]);

  const call = useCallback(async (body) => {
    const res = await commanderFetch('/api/commander/kiosk/rewards', {
      method: 'POST', headers, body: JSON.stringify({ venue_id: venueId, ...body }),
    });
    const json = await readJson(res);
    return { res, json };
  }, [headers, venueId]);

  const openRewards = useCallback(async (raw) => {
    const code = parseCardPayload(raw !== undefined ? raw : cardInput);
    if (!code || !venueId) return;
    onStopCamera?.();
    setBusy(true); setError(''); setVoucher(null); setConfirmItem(null);
    try {
      const { res, json } = await call({ action: 'read', qr_code: code });
      if (!res.ok || !json?.success) { setError(apiError(json, rt(lang, 'lookupFailed'))); return; }
      setCard(code);
      setData(apiData(json));
    } catch {
      setError(rt(lang, 'networkError'));
    } finally {
      setBusy(false);
    }
  }, [cardInput, venueId, onStopCamera, call, lang]);

  const lastNonce = useRef(0);
  useEffect(() => {
    if (!scannedCode?.code || scannedCode.nonce === lastNonce.current) return;
    lastNonce.current = scannedCode.nonce;
    setCardInput(scannedCode.code);
    openRewards(scannedCode.code);
  }, [scannedCode, openRewards]);

  const printVoucher = useCallback(async (v) => {
    if (!v || typeof window === 'undefined') return;
    setPrintStatus('');
    try {
      const { autoPrintReceipt, buildReceiptVerificationHtmlBlock, resolveReceiptVerificationUrl, receiptLogoHtml } = await import('../../../lib/commander/receiptTemplates');
      const locale = playerRewardsLocale(lang);
      const when = new Date(v.created_at || Date.now()).toLocaleString(locale);
      const verifyUrl = resolveReceiptVerificationUrl(v);
      const title = rt(lang, 'voucherIssued');
      const html = `<!DOCTYPE html><html><head><title>${escapeHtml(title)}</title><style>
  @page { margin: 0; size: 80mm auto; }
  body { font-family: 'Courier New', monospace; width: 280px; margin: 12px auto; color: #000; font-size: 12px; }
  .center { text-align: center; } .divider { border-top: 1px dashed #000; margin: 8px 0; }
  .row { display: flex; justify-content: space-between; gap: 8px; margin: 4px 0; }
  .code { font-size: 16px; font-weight: bold; letter-spacing: 2px; border: 2px solid #000; padding: 6px 10px; display: inline-block; margin: 8px 0; }
</style></head><body>
  <div class="center">${receiptLogoHtml(venueLogoUrl)}<h2 style="margin:0;font-size:15px;">${escapeHtml(venueName || 'Club Commander Poker Room')}</h2>
  <p style="margin:2px 0 0;font-size:11px;">${escapeHtml(rt(lang, 'storeTitle').toUpperCase())}</p><div class="code">${escapeHtml(v.voucher_code)}</div></div>
  <div class="divider"></div>
  <div class="row"><span>${escapeHtml(rt(lang, 'kindRedemption'))}</span><strong>${escapeHtml(v.item_name)}</strong></div>
  <div class="row"><span>${escapeHtml(v.member_first_name)}</span><span>${escapeHtml(when)}</span></div>
  <div class="row"><span>${escapeHtml(rt(lang, 'costPoints', { n: Number(v.cost_points).toLocaleString(locale) }))}</span><span>Kiosk</span></div>
  ${buildReceiptVerificationHtmlBlock(v)}
  <p class="center" style="font-size:10px;margin-top:12px;">${escapeHtml(rt(lang, 'voucherSingleUse'))}</p>
</body></html>`;
      const thermalReceipts = [{
        venueName: venueName || 'Club Commander Poker Room',
        venueLogoUrl,
        title: rt(lang, 'storeTitle').toUpperCase(),
        lines: [
          { label: 'Voucher', value: v.voucher_code },
          { label: rt(lang, 'kindRedemption'), value: v.item_name },
          { label: 'Member', value: v.member_first_name },
          { label: 'Date', value: when },
          { label: 'Processed By', value: 'Kiosk Self-Service' },
        ],
        total: rt(lang, 'costPoints', { n: Number(v.cost_points).toLocaleString(locale) }),
        ...(verifyUrl ? { qrCode: verifyUrl, qrCaption: 'Scan To Verify Voucher', verification_url: verifyUrl } : {}),
        footer: [rt(lang, 'voucherSingleUse'), 'Smarter.Poker Club Commander'],
      }];
      const result = await autoPrintReceipt({
        html, thermalReceipts, title: 'Rewards Store Voucher', forceDirect: true, dedupeKey: `perk-voucher-${v.redemption_id}`,
      });
      setPrintStatus(result?.printed ? rt(lang, 'voucherPrinted') : rt(lang, 'voucherPrintFailed'));
    } catch {
      setPrintStatus(rt(lang, 'voucherPrintFailed'));
    }
  }, [lang, venueName, venueLogoUrl]);

  const redeem = async () => {
    if (!confirmItem || !card || redeemingRef.current) return;
    redeemingRef.current = true;
    setBusy(true); setError('');
    const op = operationId || newOperationId();
    if (!operationId) setOperationId(op);
    try {
      const { res, json } = await call({ action: 'redeem', qr_code: card, item_id: confirmItem.id, operation_id: op });
      if (res.status === 429 && json?.code === 'KIOSK_COOLDOWN') {
        setError(rt(lang, 'cooldown', { n: json.cooldown_minutes || 10, m: Math.max(1, Math.ceil(Number(json.retry_after_seconds || 60) / 60)) }));
        setConfirmItem(null); setOperationId('');
        return;
      }
      if (!res.ok || !json?.success) {
        // A refusal is final for this key; a network failure keeps it so a retry replays.
        setError(apiError(json, rt(lang, 'lookupFailed')));
        setConfirmItem(null); setOperationId('');
        return;
      }
      const v = apiData(json).voucher;
      setVoucher(v);
      setConfirmItem(null); setOperationId('');
      setData((d) => (d ? { ...d, spendable: v.spendable ?? d.spendable } : d));
      printVoucher(v);
    } catch {
      setError(rt(lang, 'networkError'));
    } finally {
      redeemingRef.current = false;
      setBusy(false);
    }
  };

  const signOut = () => {
    setCard(''); setCardInput(''); setData(null); setVoucher(null); setConfirmItem(null); setOperationId(''); setError('');
    onBack?.();
  };

  const locale = playerRewardsLocale(lang);
  const rewards = data?.rewards || null;

  if (voucher) {
    return (
      <SatinPanel className="w-full max-w-lg mx-auto rounded-2xl p-6 text-center space-y-4" data-testid="kiosk-perk-voucher" lang={lang}>
        <CheckCircle2 className="w-14 h-14 text-[#F2F7FF] mx-auto" aria-hidden="true" />
        <h2 className="reference-title voucher-exception">{rt(lang, 'voucherIssued')}</h2>
        <SatinPanel depth="inset" className="rounded-xl p-4 space-y-2">
          <p className="text-lg font-bold text-white">{voucher.item_name}</p>
          <p className="text-3xl font-mono font-extrabold text-[#F2F7FF] tracking-widest" data-testid="kiosk-perk-voucher-code">{voucher.voucher_code}</p>
          <p className="text-sm text-[#BDD0E2]">{rt(lang, 'costPoints', { n: Number(voucher.cost_points).toLocaleString(locale) })}</p>
          {voucher.spendable != null && <p className="text-sm text-[#BDD0E2]">{rt(lang, 'spendable', { n: Number(voucher.spendable).toLocaleString(locale) })}</p>}
          {voucher.verification_qr_data_url && <img src={voucher.verification_qr_data_url} alt="" className="w-32 h-32 mx-auto bg-white p-1 rounded" />}
          <p className="text-xs text-[#BDD0E2]">{rt(lang, 'voucherSingleUse')}</p>
        </SatinPanel>
        {printStatus && <p role="status" className="kiosk-message">{printStatus}</p>}
        <div className="flex flex-col sm:flex-row gap-2 justify-center">
          <SatinButton variant="secondary" size="lg" onClick={() => printVoucher(voucher)}>{rt(lang, 'printAgain')}</SatinButton>
          <SatinButton variant="secondary" size="lg" onClick={() => setVoucher(null)}>{rt(lang, 'back')}</SatinButton>
          <SatinButton variant="primary" size="lg" onClick={signOut}>{rt(lang, 'finish')}</SatinButton>
        </div>
      </SatinPanel>
    );
  }

  return (
    <SatinPanel className="w-full max-w-2xl mx-auto rounded-2xl p-5 space-y-4" data-testid="kiosk-rewards-panel" lang={lang}>
      {onLangChange && (
        <div className="flex justify-end">
          <PlayerLangToggle lang={lang === 'es' ? 'es' : 'en'} onChange={onLangChange} />
        </div>
      )}
      <h2 className="text-center font-bold">{rt(lang, 'myRewards')}</h2>
      {(error || cameraError) && <p role="alert" className="kiosk-message">{error || cameraError}</p>}

      {!data && (
        <>
          {ladderLoading && !ladder ? (
            <p role="status" className="kiosk-message"><Loader2 className="inline w-4 h-4 animate-spin" aria-hidden="true" /> {rt(lang, 'loading')}</p>
          ) : ladder ? (
            <LadderView ladder={ladder} lang={lang} cachedAt={ladderCachedAt} />
          ) : (
            <p className="kiosk-message">{rt(lang, 'notActiveTitle')}</p>
          )}
          {ladder && (
            <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); openRewards(); }}>
              <label htmlFor="kiosk-rewards-card" className="block text-sm font-semibold text-[#BDD0E2]">{rt(lang, 'scanCard')}</label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input id="kiosk-rewards-card" type="text" value={cardInput} disabled={busy} autoComplete="off"
                  onChange={(e) => setCardInput(e.target.value)} placeholder={rt(lang, 'codePlaceholder')}
                  className="flex-1 min-h-[48px] rounded-xl border border-[#445E77] bg-[#0A1829] px-3 text-white" />
                <SatinButton type="submit" variant="primary" size="lg" disabled={busy || !cardInput.trim()}>
                  {busy && <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />} {rt(lang, 'openRewards')}
                </SatinButton>
              </div>
              {onStartCamera && (
                <SatinButton variant="secondary" size="lg" disabled={busy || cameraActive} className="w-full" onClick={() => onStartCamera(openRewards)}>
                  {rt(lang, 'scanCamera')}
                </SatinButton>
              )}
              {cameraActive && <div><video ref={videoRef} playsInline muted className="w-full rounded-xl" />
                <SatinButton variant="secondary" onClick={onStopCamera}>{rt(lang, 'cancel')}</SatinButton></div>}
            </form>
          )}
          <SatinButton variant="secondary" size="lg" className="w-full" onClick={signOut}>{rt(lang, 'back')}</SatinButton>
        </>
      )}

      {data && (
        <>
          <SatinPanel depth="inset" className="rounded-xl p-4 space-y-1" data-testid="kiosk-rewards-member">
            <p className="text-xs text-[#9FB3C8]">{rt(lang, 'welcomeBack', { name: data.member_first_name })}</p>
            {rewards && (
              <p className="text-xl font-bold text-white">
                {rt(lang, 'pointsLine', { tier: rewards.tier_label || rewards.tier, n: Number(rewards.points || 0).toLocaleString(locale) })}
              </p>
            )}
            {rewards?.next_tier_label && Number(rewards.points_to_next) > 0 && (
              <p className="text-xs text-[#BDD0E2]">{rt(lang, 'progressTo', { tier: rewards.next_tier_label })}: {rt(lang, 'ptsLeft', { n: Number(rewards.points_to_next).toLocaleString(locale) })}</p>
            )}
            {rewards?.tier_perk && <p className="text-xs text-[#DCE8F5]">{rt(lang, 'currentPerk', { perk: rewards.tier_perk })}</p>}
          </SatinPanel>

          {data.store_enabled && (
            <SatinPanel depth="inset" className="rounded-xl p-4 space-y-2" data-testid="kiosk-rewards-store">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white">{rt(lang, 'storeTitle')}</h3>
                {data.spendable != null && <span className="text-sm font-semibold text-[#F2F7FF]">{rt(lang, 'spendable', { n: Number(data.spendable).toLocaleString(locale) })}</span>}
              </div>
              <ul className="space-y-2">
                {(data.store_items || []).map((item) => {
                  const soldOut = item.stock !== null && item.stock !== undefined && Number(item.stock) <= 0;
                  const short = data.spendable != null && Number(data.spendable) < Number(item.cost_points);
                  const confirming = confirmItem?.id === item.id;
                  return (
                    <li key={item.id} className="rounded-lg bg-[#071420] p-3 space-y-2">
                      <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0">
                          <span className="block text-sm font-semibold text-white">{item.name}</span>
                          {item.description && <span className="block text-xs text-[#BDD0E2]">{item.description}</span>}
                          <span className="block text-xs text-[#9FB3C8]">
                            {rt(lang, 'costPoints', { n: Number(item.cost_points).toLocaleString(locale) })}
                            {item.stock != null && !soldOut ? ` · ${rt(lang, 'stockLeft', { n: item.stock })}` : ''}
                          </span>
                        </span>
                        {!confirming && (
                          <SatinButton variant="primary" size="lg" disabled={busy || soldOut || short}
                            onClick={() => { setError(''); setConfirmItem(item); setOperationId(newOperationId()); }}>
                            {soldOut ? rt(lang, 'outOfStock') : short ? rt(lang, 'notEnough') : rt(lang, 'redeem')}
                          </SatinButton>
                        )}
                      </div>
                      {confirming && (
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2" data-testid="kiosk-redeem-confirm">
                          <span className="flex-1 text-sm text-[#F2F7FF]">{rt(lang, 'confirmRedeem', { item: item.name, n: Number(item.cost_points).toLocaleString(locale) })}</span>
                          <SatinButton variant="secondary" size="lg" disabled={busy} onClick={() => { setConfirmItem(null); setOperationId(''); }}>{rt(lang, 'cancel')}</SatinButton>
                          <SatinButton variant="primary" size="lg" disabled={busy} onClick={redeem}>
                            {busy && <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />} {busy ? rt(lang, 'redeeming') : rt(lang, 'confirm')}
                          </SatinButton>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </SatinPanel>
          )}

          <RewardActivityList items={data.activity || []} unavailable={data.activity_unavailable || []} lang={lang} />

          <div className="flex flex-col sm:flex-row gap-2">
            <SatinButton variant="secondary" size="lg" className="flex-1" onClick={() => { setData(null); setCard(''); setCardInput(''); setError(''); }}>{rt(lang, 'scanAgain')}</SatinButton>
            <SatinButton variant="primary" size="lg" className="flex-1" onClick={signOut}>{rt(lang, 'finish')}</SatinButton>
          </div>
        </>
      )}
    </SatinPanel>
  );
}
