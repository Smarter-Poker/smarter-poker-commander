/**
 * Public Digital Member Pass Page
 * Route: /commander/pass/[token]
 *
 * Player-facing mobile full-screen membership pass rendered directly from the
 * HMAC-signed token via GET /api/commander/public/member-pass?t=<token>.
 * Mirrors the club's exact 62x48mm White or Black Centered-QR sticker design,
 * displays live active/replaced/inactive status, and hides the QR immediately
 * if a lost card was rotated or the account is banned/suspended.
 */
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import { ShieldCheck, AlertTriangle, RefreshCw, Smartphone, Wallet, Trophy } from 'lucide-react';
import SEOHead from '../../../src/components/seo/SEOHead';
import { SatinButton } from '../../../src/components/commander/shared/Satin';
import { apiData, readJson } from '../../../src/lib/commander/apiShape';
import { qrImageUrl } from '../../../src/lib/commander/qrSymbol';

const WALLET_ENDPOINT = '/api/commander/public/member-pass-wallet';

function walletHref(token, provider) {
  return `${WALLET_ENDPOINT}?token=${encodeURIComponent(token)}&provider=${provider}`;
}

function splitClubLines(venueName) {
  const words = String(venueName || 'Club Commander').trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return words.length ? words : ['CLUB'];
  if (words.length <= 3) return words;
  return [words[0], words.slice(1, -1).join(' '), words[words.length - 1]];
}

export default function DigitalMemberPassPage() {
  const router = useRouter();
  const token = useMemo(() => {
    const raw = router.query?.token;
    return Array.isArray(raw) ? raw[0] : String(raw || '');
  }, [router.query?.token]);

  const [loading, setLoading] = useState(true);
  const [passData, setPassData] = useState(null);
  const [error, setError] = useState('');
  const [canRetry, setCanRetry] = useState(false);
  const mountedRef = useRef(true);
  const fetchCtrlRef = useRef(null);
  const refreshTimerRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      try { fetchCtrlRef.current?.abort(); } catch { /* ignore */ }
      fetchCtrlRef.current = null;
    };
  }, []);

  const verifyPass = useCallback(async ({ silent = false } = {}) => {
    if (!token) {
      setLoading(false);
      setCanRetry(false);
      setPassData(null);
      setError('Invalid Digital Member Pass Link.');
      return;
    }
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
    try { fetchCtrlRef.current?.abort(); } catch { /* ignore */ }
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    fetchCtrlRef.current = ctrl;
    const signal = ctrl?.signal;

    if (!silent) {
      setLoading(true);
      setError('');
      setCanRetry(false);
    }
    try {
      const res = await fetch(
        `/api/commander/public/member-pass?t=${encodeURIComponent(token)}`,
        { cache: 'no-store', ...(signal ? { signal } : {}) }
      );
      const json = await readJson(res);
      if (signal?.aborted || !mountedRef.current) return;
      const payload = apiData(json);
      if (!res.ok || !json?.success || !payload || typeof payload !== 'object' || Object.keys(payload).length === 0) {
        const errMsg = (typeof json?.error === 'string' && json.error)
          || json?.error?.message
          || 'This Digital Member Pass Could Not Be Verified.';
        setError(errMsg);
        setPassData(null);
        setCanRetry(res.status >= 500 || res.status === 429 || !json);
        return;
      }
      setError('');
      setPassData(payload);
      const refreshSec = Number(payload.refresh_after_seconds);
      if (payload.valid && payload.rotating && Number.isFinite(refreshSec) && refreshSec >= 15) {
        refreshTimerRef.current = setTimeout(() => {
          if (mountedRef.current) verifyPass({ silent: true });
        }, refreshSec * 1000);
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted || !mountedRef.current) return;
      if (!silent) {
        setPassData(null);
        setCanRetry(true);
        setError('Could Not Reach Club Verification Server. Please Retry.');
      }
    } finally {
      if (!silent && !signal?.aborted && mountedRef.current) {
        setLoading(false);
      }
      if (fetchCtrlRef.current === ctrl) {
        fetchCtrlRef.current = null;
      }
    }
  }, [token]);

  useEffect(() => {
    if (!router.isReady) return undefined;
    verifyPass();
    return () => {
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      try { fetchCtrlRef.current?.abort(); } catch { /* ignore */ }
    };
  }, [router.isReady, verifyPass]);

  const qrDataUrl = useMemo(() => {
    if (!passData?.valid || !passData?.qr_code) return '';
    try {
      return qrImageUrl(passData.qr_code, { quietZone: 2 });
    } catch {
      return '';
    }
  }, [passData?.valid, passData?.qr_code]);

  const isDark = passData?.card_theme === 'dark';
  const clubLines = splitClubLines(passData?.venue_name || 'Club Commander');
  const tierLabel = String(passData?.membership_tier || 'Member').replace(/_/g, ' ').toUpperCase();
  // Native wallet buttons appear only when the server says that provider's
  // signing is configured; an unconfigured provider never shows a button.
  const showAppleWallet = Boolean(passData?.valid && passData?.wallet?.apple && token);
  const showGoogleWallet = Boolean(passData?.valid && passData?.wallet?.google && token);

  return (
    <>
      <SEOHead
        title={passData?.venue_name ? `${passData.venue_name} - Digital Member Pass` : 'Digital Member Pass | Club Commander'}
        description="Live Verified Digital Club Membership QR Pass."
        noindex={true}
      />

      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-sm space-y-4">
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#BDD0E2]">
              <Smartphone className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
              <span>Digital Member Pass</span>
            </div>
            {passData?.valid && (
              <span className="inline-flex items-center gap-1 text-xs font-bold text-[#F2F7FF]">
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                Active V{passData.card_version || 1}
              </span>
            )}
          </div>

          {loading ? (
            <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-8 text-center">
              <RefreshCw className="w-7 h-7 animate-spin mx-auto mb-3 text-[#BDD0E2]" aria-hidden="true" />
              <p className="text-sm text-[#BDD0E2]">Verifying Live Club Pass...</p>
            </div>
          ) : error ? (
            <div
              role="alert"
              data-testid="digital-member-pass-error"
              className="bg-[#0A1829] border border-[#EF4444]/60 rounded-2xl p-6 text-center space-y-3"
            >
              <AlertTriangle className="w-8 h-8 text-[#EF4444] mx-auto" aria-hidden="true" />
              <h1 className="text-base font-bold text-[#F2F7FF]">Pass Unavailable</h1>
              <p className="text-sm text-[#BDD0E2]">{error}</p>
              {canRetry && (
                <div className="pt-1">
                  <SatinButton
                    type="button"
                    variant="primary"
                    size="sm"
                    data-testid="digital-member-pass-retry"
                    onClick={() => verifyPass()}
                    className="min-h-[44px] px-5 inline-flex items-center gap-2"
                  >
                    <RefreshCw className="w-4 h-4" aria-hidden="true" />
                    <span>Retry Verification</span>
                  </SatinButton>
                </div>
              )}
            </div>
          ) : passData && !passData.valid ? (
            <div className="bg-[#0A1829] border border-[#EF4444]/70 rounded-2xl p-6 text-center space-y-2">
              <AlertTriangle className="w-9 h-9 text-[#EF4444] mx-auto" aria-hidden="true" />
              <h1 className="text-lg font-extrabold uppercase text-[#F2F7FF]">
                {passData.status === 'replaced' ? 'Pass Replaced' : 'Pass Inactive'}
              </h1>
              <p className="text-sm text-[#BDD0E2]">{passData.message}</p>
              <p className="text-xs font-mono text-[#9FB3C8] pt-1">
                {passData.venue_name} · {passData.member_name}
              </p>
            </div>
          ) : passData ? (
            <div
              data-testid="digital-member-pass-card"
              data-card-theme={isDark ? 'dark' : 'light'}
              data-dark-surface={isDark ? 'true' : undefined}
              className="w-full aspect-[62/48] rounded-2xl overflow-hidden shadow-2xl border-2 border-[#445E77] p-4 flex flex-col justify-between text-center"
              style={{
                background: isDark ? '#000000' : '#FFFFFF',
                color: isDark ? '#FFFFFF' : '#000000',
                fontFamily: 'Arial, Helvetica, sans-serif',
              }}
            >
              <div
                className="w-full text-[24px] font-black uppercase leading-none tracking-tight truncate pb-1.5"
                style={{ borderBottom: `2px solid ${isDark ? '#FFFFFF' : '#000000'}` }}
              >
                {passData.member_name}
              </div>

              <div className="flex-1 min-h-0 w-full grid grid-cols-[1fr_auto_1fr] items-center justify-items-center gap-2 py-2">
                <div className="w-full min-w-0 overflow-hidden flex flex-col items-center justify-center text-center">
                  {clubLines.map((word, idx) => (
                    <div key={`${word}-${idx}`} className="max-w-full truncate text-[16px] font-black uppercase leading-tight tracking-tight">
                      {word}
                    </div>
                  ))}
                </div>

                <div
                  className="w-[clamp(108px,36vw,144px)] aspect-square bg-white flex items-center justify-center shrink-0"
                  style={isDark ? { padding: '5px', borderRadius: '8px' } : undefined}
                >
                  {qrDataUrl && (
                    <img
                      src={qrDataUrl}
                      alt="Member QR Code"
                      className="w-full h-full block"
                      style={{ imageRendering: 'pixelated' }}
                    />
                  )}
                </div>

                <div className="w-full min-w-0 overflow-hidden flex items-center justify-center">
                  <div
                    className="w-full text-[12px] font-black uppercase tracking-wide py-1.5 px-1 rounded text-center truncate"
                    style={{ border: `2px solid ${isDark ? '#FFFFFF' : '#000000'}` }}
                  >
                    {tierLabel}
                  </div>
                </div>
              </div>

              <div
                className="w-full text-[19px] font-mono font-black leading-none tracking-wider truncate pt-1.5"
                style={{ borderTop: `2px solid ${isDark ? '#FFFFFF' : '#000000'}` }}
              >
                {passData.member_number || passData.qr_code}
              </div>
            </div>
          ) : null}

          {passData?.valid && (Number(passData.champion_titles) > 0 || (Array.isArray(passData.league_standings) && passData.league_standings.length > 0)) && (
            <section
              data-testid="digital-member-pass-league-strip"
              aria-label="League Standing And Champion Titles"
              className="bg-[#0A1829] border border-[#1054AE]/60 rounded-2xl p-3.5 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                  <Trophy className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                  League Standing
                </span>
                {Number(passData.champion_titles) > 0 && (
                  <span
                    data-testid="digital-member-pass-champion-badge"
                    className="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-[#1054AE] text-white inline-flex items-center gap-1"
                  >
                    <Trophy className="w-3 h-3" aria-hidden="true" />
                    {Number(passData.champion_titles)}x League Champion
                  </span>
                )}
              </div>

              {Array.isArray(passData.league_standings) && passData.league_standings.length > 0 && (
                <div className="space-y-1.5">
                  {passData.league_standings.map((ls) => (
                    <div
                      key={ls.league_id || ls.league_name}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#040D18] border border-[#445E77]/60 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-white truncate">{ls.league_name}</p>
                        <p className="text-[11px] text-[#BDD0E2]">
                          Rank #{ls.rank}{ls.total_players ? ` Of ${ls.total_players}` : ''}
                          {ls.clinched ? ' · Clinched Final' : ls.qualified ? ' · Qualified' : ''}
                        </p>
                      </div>
                      <strong className="font-mono text-sm font-black text-[#F2F7FF] shrink-0">
                        {Number(ls.points || 0).toLocaleString()} Pts
                      </strong>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {(showAppleWallet || showGoogleWallet) && (
            <div data-testid="digital-member-pass-wallet-buttons" className="flex flex-col gap-2">
              {showAppleWallet && (
                <a
                  href={walletHref(token, 'apple')}
                  data-testid="digital-member-pass-apple-wallet"
                  className="min-h-[48px] w-full rounded-xl bg-black text-white border border-[#445E77] inline-flex items-center justify-center gap-2 text-sm font-bold"
                >
                  <Wallet className="w-5 h-5" aria-hidden="true" />
                  <span>Add To Apple Wallet</span>
                </a>
              )}
              {showGoogleWallet && (
                <a
                  href={walletHref(token, 'google')}
                  rel="noopener noreferrer"
                  data-testid="digital-member-pass-google-wallet"
                  className="min-h-[48px] w-full rounded-xl bg-[#2D53D3] text-white border border-[#2D53D3] inline-flex items-center justify-center gap-2 text-sm font-bold"
                >
                  <Wallet className="w-5 h-5" aria-hidden="true" />
                  <span>Save To Google Wallet</span>
                </a>
              )}
            </div>
          )}

          {passData?.valid && qrDataUrl && !showAppleWallet && !showGoogleWallet && (
            <div
              data-testid="digital-member-pass-homescreen-guide"
              className="rounded-xl border border-[#2A4560] bg-[#0D1E31] px-4 py-3 text-center text-xs text-[#BDD0E2]"
            >
              <p className="font-bold text-[#F2F7FF]">Save Pass For 1-Tap Check-In</p>
              <p className="mt-1 text-[#9FB3C8]">
                Tap Share &rarr; Add To Home Screen (iOS) Or Menu &rarr; Add To Home Screen (Android) To Keep This Pass Ready On Your Lock Screen.
              </p>
            </div>
          )}

          {passData?.valid && qrDataUrl && (
            <p className="text-center text-xs text-[#9FB3C8] px-2">
              Increase Screen Brightness And Present This QR Code At The Front Desk, Cashier Cage, Cash Table, Or Tournament Registration. Valid At {passData.venue_name || 'Issuing Club'} Only.
            </p>
          )}
        </div>
      </main>
    </>
  );
}
