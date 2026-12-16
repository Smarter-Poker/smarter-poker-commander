/**
 * Self-Serve Distribution Health, Atomic Club Page Sync & Fill-This-Table Panel
 * Lazy-loaded inside /commander/system-info via next/dynamic({ ssr: false }).
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import {
  Globe, CheckCircle2, AlertTriangle, RefreshCw, Copy, Check, ExternalLink,
  Megaphone, Loader2, Code, Users, Bell, Calendar, FlaskConical, QrCode,
} from 'lucide-react';
import { commanderFetch } from '../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../lib/commander/apiShape';

const SandboxPreviewModal = dynamic(
  () => import('./SandboxPreviewModal'),
  { ssr: false }
);

export default function DistributionHealthCard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [copiedEmbed, setCopiedEmbed] = useState(false);
  const [copiedCalendar, setCopiedCalendar] = useState(false);
  const [copiedPnmPublic, setCopiedPnmPublic] = useState(false);
  const [copiedWaitlistQr, setCopiedWaitlistQr] = useState(false);
  const [embedTheme, setEmbedTheme] = useState('dark');
  const [embedView, setEmbedView] = useState('both');
  const [embedLimit, setEmbedLimit] = useState(6);
  const [showEmbedPreview, setShowEmbedPreview] = useState(false);
  const [copiedPnmWidget, setCopiedPnmWidget] = useState(false);
  const [notice, setNotice] = useState(null);

  // Fill-This-Table quick composer
  const [gameType, setGameType] = useState('NLH');
  const [stakes, setStakes] = useState('1/3');
  const [playersNeeded, setPlayersNeeded] = useState(3);
  const [blastNote, setBlastNote] = useState('');
  const [sendingBlast, setSendingBlast] = useState(false);

  // Wave V: Live VAPID diagnostics + Test Push + Weekly Recap + 60s Sandbox
  const [vapidConfigured, setVapidConfigured] = useState(null);
  const [testingPush, setTestingPush] = useState(false);
  const [recapPreview, setRecapPreview] = useState(null);
  const [loadingRecap, setLoadingRecap] = useState(false);
  const [publishingRecap, setPublishingRecap] = useState(false);
  const [sandboxOpen, setSandboxOpen] = useState(false);
  const healthSeqRef = useRef(0);

  const loadHealth = useCallback(async (signal = undefined) => {
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    const seq = ++healthSeqRef.current;
    const isCurrent = () => !validSignal?.aborted && seq === healthSeqRef.current;
    setLoading(true);
    try {
      const res = await commanderFetch(
        '/api/commander/distribution/health',
        validSignal ? { signal: validSignal } : {}
      );
      const json = await readJson(res);
      if (!isCurrent()) return;
      if (res.ok && json?.success) {
        setData(apiData(json));
      } else {
        setNotice({ type: 'error', text: json?.error?.message || 'Could Not Load Distribution Health' });
      }
    } catch (err) {
      if (err?.name === 'AbortError' || !isCurrent()) return;
      setNotice({ type: 'error', text: 'Connection Error Loading Distribution Health' });
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    loadHealth(signal);
    fetch('/api/commander/health', { signal, cache: 'no-store' })
      .then((r) => readJson(r))
      .then((j) => {
        if (!signal.aborted && typeof j?.webpush_configured === 'boolean') {
          setVapidConfigured(j.webpush_configured);
        }
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
      });
    return () => {
      controller.abort();
    };
  }, [loadHealth]);

  const handleTestPush = async () => {
    setTestingPush(true);
    setNotice(null);
    try {
      const res = await commanderFetch('/api/commander/notifications/test-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json?.success === false) {
        setNotice({ type: 'error', text: json?.error?.message || 'Could Not Run Test Push' });
        return;
      }
      if (typeof json.webpush_configured === 'boolean') {
        setVapidConfigured(json.webpush_configured);
      }
      setNotice({
        type: json.webpush_configured ? 'success' : 'error',
        text:
          json.message ||
          (json.sent > 0
            ? `Test Push Sent To ${json.sent} Device`
            : `WebPush Status: ${json.reason || 'Ready'}`),
      });
    } catch {
      setNotice({ type: 'error', text: 'Connection Error Sending Test Push' });
    } finally {
      setTestingPush(false);
    }
  };

  const handlePreviewRecap = async () => {
    setLoadingRecap(true);
    setNotice(null);
    try {
      const res = await commanderFetch('/api/commander/broadcasts/weekly-recap');
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setNotice({ type: 'error', text: json?.error?.message || 'Could Not Load Weekly Recap Preview' });
        return;
      }
      setRecapPreview(apiData(json));
    } catch {
      setNotice({ type: 'error', text: 'Connection Error Loading Weekly Recap' });
    } finally {
      setLoadingRecap(false);
    }
  };

  const handlePublishRecap = async () => {
    setPublishingRecap(true);
    setNotice(null);
    try {
      const res = await commanderFetch('/api/commander/broadcasts/weekly-recap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ week_key: recapPreview?.week_key || undefined }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setNotice({ type: 'error', text: json?.error?.message || 'Could Not Publish Weekly Recap' });
        return;
      }
      setNotice({ type: 'success', text: json.message || 'Weekly Room Recap Published!' });
    } catch {
      setNotice({ type: 'error', text: 'Connection Error Publishing Weekly Recap' });
    } finally {
      setPublishingRecap(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    setNotice(null);
    try {
      const res = await commanderFetch('/api/commander/distribution/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setNotice({ type: 'error', text: json?.error?.message || 'Could Not Sync Venue Distribution' });
        return;
      }
      setNotice({ type: 'success', text: 'Venue Enabled On Poker Near Me & Club Page Synced!' });
      await loadHealth();
    } catch {
      setNotice({ type: 'error', text: 'Connection Error Syncing Distribution' });
    } finally {
      setSyncing(false);
    }
  };

  const handleCopyEmbed = async () => {
    const html = data?.embed?.html || '';
    if (!html) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(html);
        setCopiedEmbed(true);
        setTimeout(() => setCopiedEmbed(false), 2500);
        setNotice({ type: 'success', text: 'Embed Widget HTML Copied To Clipboard!' });
      }
    } catch {
      setNotice({ type: 'error', text: 'Unable To Copy Embed Code Automatically' });
    }
  };

  const handleFillTableBlast = async (e) => {
    e.preventDefault();
    if (!stakes.trim() || !gameType.trim()) return;
    setSendingBlast(true);
    setNotice(null);
    try {
      const res = await commanderFetch('/api/commander/broadcasts/fill-table', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          game_type: gameType.trim(),
          stakes: stakes.trim(),
          players_needed: Number(playersNeeded) || 2,
          note: blastNote.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setNotice({ type: 'error', text: json?.error?.message || 'Could Not Send Fill-This-Table Alert' });
        return;
      }
      const result = apiData(json);
      setBlastNote('');
      setNotice({
        type: 'success',
        text: `Alert Sent: ${result.headline || 'Fill-This-Table Broadcast Live!'}`,
      });
    } catch {
      setNotice({ type: 'error', text: 'Connection Error Sending Fill-This-Table Alert' });
    } finally {
      setSendingBlast(false);
    }
  };

  const score = Number(data?.health?.score) || 0;
  const status = data?.health?.status || 'not_synced';
  const checks = Array.isArray(data?.health?.checks) ? data.health.checks : [];

  return (
    <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
      <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-[#1054AE]/15 rounded-lg flex items-center justify-center">
            <Globe className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <h2 className="font-semibold text-white">Distribution &amp; Visibility Health</h2>
            <p className="text-xs text-[#BDD0E2]">
              Poker Near Me Listing, Club Social Feed &amp; Website Embed Widget
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`px-2.5 py-1 rounded-full text-xs font-bold ${
              status === 'healthy'
                ? 'bg-[#0C55C0]/15 text-[#F2F7FF] border border-[#1054AE]/40'
                : 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40'
            }`}
          >
            {loading ? 'Checking...' : `${score}% Ready`}
          </span>
          <button
            type="button"
            onClick={handleSync}
            disabled={syncing || loading}
            className="px-3.5 py-2 rounded-xl bg-[#0C55C0] hover:bg-[#1054AE] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
          >
            {syncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Sync Now
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`mx-4 mt-4 rounded-xl px-3.5 py-2.5 text-xs font-medium border ${
            notice.type === 'success'
              ? 'bg-[#0C55C0]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              : 'bg-[#2A0A0A] border-[#EF4444]/40 text-[#EF4444]'
          }`}
        >
          {notice.text}
        </div>
      )}

      <div className="p-4 space-y-4">
        {/* Health Checklist */}
        {checks.length > 0 && (
          <div className="grid sm:grid-cols-2 gap-2">
            {checks.map((c) => (
              <div
                key={c.key}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#040D18] border border-[#2A4560] text-xs"
              >
                <span className="text-[#F2F7FF] font-medium">{c.label}</span>
                {c.passed ? (
                  <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] shrink-0" />
                ) : (
                  <div className="flex items-center gap-2 shrink-0">
                    {c.action_url ? (
                      <a
                        href={c.action_url}
                        className="text-[11px] font-semibold text-[#F2F7FF] hover:underline"
                      >
                        {c.action_label || 'Fix'}
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={handleSync}
                        disabled={syncing}
                        className="text-[11px] font-semibold text-[#F2F7FF] hover:underline disabled:opacity-50"
                      >
                        {c.action_label || 'Sync Now'}
                      </button>
                    )}
                    <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Poker Near Me Directory Completeness */}
        {data?.health?.directory_completeness && (
          <div
            className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3 space-y-2.5"
            data-testid="pnm-directory-completeness"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white">
                Directory Listing Completeness
              </span>
              <span className="text-xs font-semibold text-[#F2F7FF]">
                {data.health.directory_completeness.score}% ({data.health.directory_completeness.filled}/{data.health.directory_completeness.total})
              </span>
            </div>
            <div className="h-2 rounded-full bg-[#132A42] overflow-hidden">
              <div
                className="h-full rounded-full bg-[#0C55C0] transition-all"
                style={{ width: `${Math.min(100, Math.max(0, Number(data.health.directory_completeness.score) || 0))}%` }}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              {(data.health.directory_completeness.items || []).map((item) => (
                item.filled ? (
                  <span
                    key={item.key}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0C55C0]/15 border border-[#1054AE]/40 text-[11px] font-medium text-[#F2F7FF]"
                  >
                    <CheckCircle2 className="w-3 h-3 text-[#F2F7FF]" />
                    {item.label}
                  </span>
                ) : (
                  <a
                    key={item.key}
                    href={item.action_url || '/commander/settings#room-profile'}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#2A0A0A] border border-[#EF4444]/40 text-[11px] font-medium text-[#FCA5A5] hover:border-[#F2F7FF]"
                  >
                    <AlertTriangle className="w-3 h-3 text-[#EF4444]" />
                    {item.label}
                  </a>
                )
              ))}
            </div>
          </div>
        )}

        {/* Canonical Links & Follower Stats */}
        {data && (
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {data.venue?.poker_near_me_url ? (
              <a
                href={data.venue.poker_near_me_url}
                target="_blank"
                rel="noopener noreferrer"
                className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] hover:border-[#1054AE]/50 transition-colors flex items-center justify-between"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white">Poker Near Me</p>
                  <p className="text-[11px] text-[#9FB3C8] truncate">{data.venue.poker_near_me_url}</p>
                </div>
                <ExternalLink className="w-4 h-4 text-[#F2F7FF] shrink-0" />
              </a>
            ) : (
              <div className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] flex items-center justify-between opacity-75">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white">Poker Near Me</p>
                  <p className="text-[11px] text-[#9FB3C8] truncate">Not Linked Yet</p>
                </div>
              </div>
            )}

            {data.social_page?.url ? (
              <a
                href={data.social_page.url}
                target="_blank"
                rel="noopener noreferrer"
                className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] hover:border-[#1054AE]/50 transition-colors flex items-center justify-between"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white">Club Social Page</p>
                  <p className="text-[11px] text-[#9FB3C8] truncate">{data.social_page.url}</p>
                </div>
                <ExternalLink className="w-4 h-4 text-[#F2F7FF] shrink-0" />
              </a>
            ) : (
              <button
                type="button"
                onClick={handleSync}
                disabled={syncing}
                className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] hover:border-[#1054AE]/50 transition-colors flex items-center justify-between text-left disabled:opacity-50"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white">Club Social Page</p>
                  <p className="text-[11px] text-[#F2F7FF] truncate">Click Sync Now To Provision</p>
                </div>
                <RefreshCw className={`w-4 h-4 text-[#F2F7FF] shrink-0 ${syncing ? 'animate-spin' : ''}`} />
              </button>
            )}

            <div className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-white">Club Followers</p>
                <p className="text-sm font-bold text-[#F2F7FF]">
                  {(data.social_page?.follower_count ?? 0).toLocaleString()}
                </p>
              </div>
              <Users className="w-4 h-4 text-[#F2F7FF]" />
            </div>

            <div className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-white">Broadcast Tournaments</p>
                <p className="text-sm font-bold text-[#F2F7FF]">
                  {(data.floor?.tournaments_broadcast_count ?? 0).toLocaleString()}
                </p>
              </div>
              <Calendar className="w-4 h-4 text-[#F2F7FF]" />
            </div>

            <div className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-white">Active Promotions</p>
                <p className="text-sm font-bold text-[#F2F7FF]">
                  {(data.floor?.active_promotions_count ?? 0).toLocaleString()}
                </p>
              </div>
              <Megaphone className="w-4 h-4 text-[#F2F7FF]" />
            </div>

            <div className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-white">Active High Hands</p>
                <p className="text-sm font-bold text-[#F2F7FF]">
                  {(data.floor?.active_high_hands_count ?? 0).toLocaleString()}
                </p>
              </div>
              <Globe className="w-4 h-4 text-[#F2F7FF]" />
            </div>

            <div className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-white">Schedule Templates</p>
                <p className="text-sm font-bold text-[#F2F7FF]">
                  {(data.floor?.tournament_templates_count ?? 0).toLocaleString()}
                </p>
              </div>
              <Calendar className="w-4 h-4 text-[#F2F7FF]" />
            </div>

            <a
              href="/commander/register?existing=1"
              className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560] hover:border-[#1054AE]/50 transition-colors flex items-center justify-between"
            >
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white">Add Another Room</p>
                <p className="text-xs text-[#9FB3C8] truncate">Claim Or Register Venue</p>
              </div>
              <ExternalLink className="w-4 h-4 text-[#F2F7FF] shrink-0" />
            </a>
          </div>
        )}

        {/* Customizable Poker Near Me Embed Widget With Live Preview */}
        {data?.embed?.pnm_widget_url && (() => {
          const customSrc = `${data.embed.pnm_widget_url}?theme=${encodeURIComponent(embedTheme)}&view=${encodeURIComponent(embedView)}&limit=${encodeURIComponent(String(embedLimit))}`;
          const safeTitle = String(data.venue?.name || 'Poker Room').replace(/["<>]/g, '');
          const customHtml = `<iframe src="${customSrc}" title="${safeTitle} Live Games & Tournaments" width="100%" height="520" style="border:0;border-radius:12px;" loading="lazy"></iframe>`;
          return (
            <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3 space-y-2.5" data-testid="pnm-embed-customizer">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Globe className="w-4 h-4 text-[#F2F7FF]" /> Poker Near Me Schedule Widget
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowEmbedPreview((v) => !v)}
                    className="min-h-[44px] px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1054AE]/30 border border-[#445E77] text-xs font-semibold text-[#F2F7FF]"
                  >
                    {showEmbedPreview ? 'Hide Live Preview' : 'Preview Widget'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!navigator?.clipboard?.writeText) return;
                      try {
                        await navigator.clipboard.writeText(customHtml);
                        setCopiedPnmWidget(true);
                        setTimeout(() => setCopiedPnmWidget(false), 2000);
                      } catch { /* clipboard unavailable */ }
                    }}
                    className="min-h-[44px] px-3 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#1054AE] text-xs font-semibold text-white flex items-center gap-1.5"
                  >
                    {copiedPnmWidget ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedPnmWidget ? 'Copied' : 'Copy Widget HTML'}
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor="pnm-embed-theme" className="block text-xs text-[#9FB3C8] mb-1">Theme</label>
                  <select
                    id="pnm-embed-theme"
                    value={embedTheme}
                    onChange={(e) => setEmbedTheme(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
                  >
                    <option value="dark">Dark</option>
                    <option value="light">Light</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="pnm-embed-view" className="block text-xs text-[#9FB3C8] mb-1">Sections</label>
                  <select
                    id="pnm-embed-view"
                    value={embedView}
                    onChange={(e) => setEmbedView(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
                  >
                    <option value="both">Cash &amp; Tournaments</option>
                    <option value="cash">Cash Games Only</option>
                    <option value="tournaments">Tournaments Only</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="pnm-embed-limit" className="block text-xs text-[#9FB3C8] mb-1">Rows</label>
                  <select
                    id="pnm-embed-limit"
                    value={embedLimit}
                    onChange={(e) => setEmbedLimit(Number(e.target.value))}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
                  >
                    <option value={6}>6 Rows</option>
                    <option value={10}>10 Rows</option>
                    <option value={15}>15 Rows</option>
                  </select>
                </div>
              </div>
              <pre className="text-xs font-mono text-[#BDD0E2] overflow-x-auto whitespace-pre-wrap break-all bg-[#0A1829] p-2.5 rounded-lg border border-[#2A4560]">
                {customHtml}
              </pre>
              {showEmbedPreview && (
                <div className="rounded-xl overflow-hidden border border-[#445E77] bg-[#0A1829]">
                  <iframe
                    src={customSrc}
                    title={`${safeTitle} Live Preview`}
                    className="w-full h-[420px] border-0"
                    loading="lazy"
                  />
                </div>
              )}
            </div>
          );
        })()}

        {/* Ready-To-Copy Website Embed Widget */}
        {data?.embed?.html && (
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                <Code className="w-4 h-4 text-[#F2F7FF]" /> Live Floor Embed Widget HTML
              </span>
              <button
                type="button"
                onClick={handleCopyEmbed}
                className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1054AE]/30 border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5"
              >
                {copiedEmbed ? <Check className="w-3.5 h-3.5 text-[#F2F7FF]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedEmbed ? 'Copied' : 'Copy Embed Code'}
              </button>
            </div>
            <pre className="text-[11px] font-mono text-[#BDD0E2] overflow-x-auto whitespace-pre-wrap break-all bg-[#0A1829] p-2.5 rounded-lg border border-[#2A4560]">
              {data.embed.html}
            </pre>
          </div>
        )}

        {/* Quick Share & QR Links (Phase 38/39) */}
        {(data?.embed?.pnm_public_url || data?.embed?.waitlist_qr_url) && (
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                <QrCode className="w-4 h-4 text-[#F2F7FF]" /> Quick Share &amp; QR Links
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href="/commander/qr-code?mode=pnm_listing"
                  className="px-2.5 py-1 rounded-lg bg-[#132A42] hover:bg-[#1054AE]/30 border border-[#445E77] text-xs font-semibold text-[#F2F7FF]"
                >
                  Open Room QR Poster
                </a>
                <a
                  href="/commander/qr-code?mode=waitlist"
                  className="px-2.5 py-1 rounded-lg bg-[#132A42] hover:bg-[#1054AE]/30 border border-[#445E77] text-xs font-semibold text-[#F2F7FF]"
                >
                  Open Waitlist QR Poster
                </a>
              </div>
            </div>
            <div className="grid sm:grid-cols-2 gap-2">
              {data.embed.pnm_public_url && (
                <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#2A4560] space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[#BDD0E2]">Poker Near Me QR URL</span>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!navigator?.clipboard?.writeText) return;
                        try {
                          await navigator.clipboard.writeText(data.embed.pnm_public_url);
                          setCopiedPnmPublic(true);
                          setTimeout(() => setCopiedPnmPublic(false), 2000);
                        } catch { /* clipboard unavailable */ }
                      }}
                      className="min-h-[36px] px-2.5 py-1 rounded-lg bg-[#132A42] hover:bg-[#1054AE]/30 border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1"
                    >
                      {copiedPnmPublic ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedPnmPublic ? 'Copied' : 'Copy Link'}
                    </button>
                  </div>
                  <p className="text-[11px] font-mono text-[#9FB3C8] truncate">{data.embed.pnm_public_url}</p>
                </div>
              )}
              {data.embed.waitlist_qr_url && (
                <div className="p-2.5 rounded-lg bg-[#0A1829] border border-[#2A4560] space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[#BDD0E2]">Live Waitlist QR URL</span>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!navigator?.clipboard?.writeText) return;
                        try {
                          await navigator.clipboard.writeText(data.embed.waitlist_qr_url);
                          setCopiedWaitlistQr(true);
                          setTimeout(() => setCopiedWaitlistQr(false), 2000);
                        } catch { /* clipboard unavailable */ }
                      }}
                      className="min-h-[36px] px-2.5 py-1 rounded-lg bg-[#132A42] hover:bg-[#1054AE]/30 border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1"
                    >
                      {copiedWaitlistQr ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedWaitlistQr ? 'Copied' : 'Copy Link'}
                    </button>
                  </div>
                  <p className="text-[11px] font-mono text-[#9FB3C8] truncate">{data.embed.waitlist_qr_url}</p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Subscribeable Tournament Calendar Feed */}
        {data?.embed?.calendar_feed_url && (
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                <Calendar className="w-4 h-4 text-[#F2F7FF]" /> Tournament Calendar Feed
              </span>
              <button
                type="button"
                onClick={async () => {
                  if (!navigator?.clipboard?.writeText) return;
                  try {
                    await navigator.clipboard.writeText(data.embed.calendar_feed_url);
                    setCopiedCalendar(true);
                    setTimeout(() => setCopiedCalendar(false), 2000);
                  } catch { /* clipboard unavailable */ }
                }}
                className="min-h-[44px] px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1054AE]/30 border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5"
              >
                {copiedCalendar ? <Check className="w-3.5 h-3.5 text-[#F2F7FF]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedCalendar ? 'Copied' : 'Copy Calendar URL'}
              </button>
            </div>
            <pre className="text-xs font-mono text-[#BDD0E2] overflow-x-auto whitespace-pre-wrap break-all bg-[#0A1829] p-2.5 rounded-lg border border-[#2A4560]">
              {data.embed.calendar_feed_url}
            </pre>
          </div>
        )}

        {/* Fill-This-Table Instant Composer */}
        <form onSubmit={handleFillTableBlast} className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3.5 space-y-3">
          <div className="flex items-center gap-2">
            <Megaphone className="w-4 h-4 text-[#F2F7FF]" />
            <h3 className="text-xs font-bold text-white uppercase tracking-wide">Fill-This-Table Instant Broadcast</h3>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label htmlFor="fill-table-stakes" className="block text-[11px] font-semibold text-[#9FB3C8] mb-1">Stakes</label>
              <input
                id="fill-table-stakes"
                type="text"
                value={stakes}
                onChange={(e) => setStakes(e.target.value)}
                placeholder="1/3"
                className="w-full px-2.5 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
                required
              />
            </div>
            <div>
              <label htmlFor="fill-table-game" className="block text-[11px] font-semibold text-[#9FB3C8] mb-1">Game Type</label>
              <select
                id="fill-table-game"
                value={gameType}
                onChange={(e) => setGameType(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
              >
                <option value="NLH">NLH</option>
                <option value="PLO">PLO</option>
                <option value="PLO5">PLO5</option>
                <option value="MIXED">Mixed</option>
                <option value="LIMIT">Limit</option>
              </select>
            </div>
            <div>
              <label htmlFor="fill-table-players" className="block text-[11px] font-semibold text-[#9FB3C8] mb-1">Players Needed</label>
              <input
                id="fill-table-players"
                type="number"
                min={1}
                max={9}
                value={playersNeeded}
                onChange={(e) => setPlayersNeeded(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
                required
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={blastNote}
              onChange={(e) => setBlastNote(e.target.value)}
              placeholder="Optional Note (E.G. High Hand Active Now)"
              aria-label="Optional Note"
              className="flex-1 min-w-[200px] px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-white"
            />
            <button
              type="submit"
              disabled={sendingBlast}
              className="px-4 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#0C55C0]/90 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
            >
              {sendingBlast ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Megaphone className="w-3.5 h-3.5" />}
              Broadcast Alert
            </button>
          </div>
        </form>
        {/* WebPush VAPID Diagnostics, Weekly Recap Publisher & 60-Second Sandbox */}
        <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#F2F7FF]" />
              <h3 className="text-xs font-bold text-white uppercase tracking-wide">
                WebPush VAPID, Weekly Recap &amp; Guided Sandbox
              </h3>
              <span
                className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                  vapidConfigured === true
                    ? 'bg-[#0C55C0]/15 text-[#F2F7FF] border border-[#1054AE]/40'
                    : vapidConfigured === false
                      ? 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40'
                      : 'bg-[#132A42] text-[#9FB3C8] border border-[#445E77]'
                }`}
              >
                {vapidConfigured === true
                  ? 'VAPID Configured'
                  : vapidConfigured === false
                    ? 'VAPID Not Configured'
                    : 'Checking VAPID...'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleTestPush}
              disabled={testingPush}
              className="px-3.5 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#1054AE] text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
            >
              {testingPush ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bell className="w-3.5 h-3.5" />}
              Send Test Push
            </button>
            <button
              type="button"
              onClick={handlePreviewRecap}
              disabled={loadingRecap}
              className="px-3.5 py-2 rounded-lg bg-[#132A42] hover:bg-[#1054AE]/30 border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
            >
              {loadingRecap ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Calendar className="w-3.5 h-3.5" />}
              Preview &amp; Publish Weekly Recap
            </button>
            <button
              type="button"
              onClick={() => setSandboxOpen(true)}
              className="px-3.5 py-2 rounded-lg bg-[#132A42] hover:bg-[#1054AE]/20 border border-[#1054AE]/50 text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              Launch 60-Second Sandbox
            </button>
          </div>

          {recapPreview && (
            <div className="rounded-lg bg-[#0A1829] border border-[#2A4560] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white">
                  Weekly Recap Preview ({recapPreview.week_key})
                </span>
                <button
                  type="button"
                  onClick={handlePublishRecap}
                  disabled={publishingRecap}
                  className="px-3 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#285681] text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
                >
                  {publishingRecap ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Megaphone className="w-3.5 h-3.5" />}
                  Publish Recap Now
                </button>
              </div>
              <pre className="text-xs font-mono text-[#BDD0E2] whitespace-pre-wrap break-words">
                {recapPreview.preview_copy}
              </pre>
            </div>
          )}
        </div>
      </div>

      {sandboxOpen && (
        <SandboxPreviewModal
          isOpen={sandboxOpen}
          onClose={() => setSandboxOpen(false)}
          venueName={data?.venue?.name || 'Demo Poker Room'}
        />
      )}
    </section>
  );
}
