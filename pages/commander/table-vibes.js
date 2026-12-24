/**
 * Table Vibes & Player Ratings Dashboard
 * /commander/table-vibes
 * #SMARTERDESIGN Dark staff dashboard for aggregated player atmosphere ratings,
 * room-wide vibe summary bar, Hottest Action Table highlight, live table links,
 * zero-dependency CSV export, and TV Vibe Badge publication toggle.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Loader2, MessageSquare, Flame, Smile, Snowflake, Zap, Clock, TrendingUp,
  Spade, Download, ExternalLink, Tv, RefreshCw, Star
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import PageBar from '../../src/components/commander/shared/PageBar';
import { apiData, apiError, apiFailed, asArray, asNumber } from '../../src/lib/commander/apiShape';
import { downloadCsv } from '../../src/lib/commander/reportExport';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton } from '../../src/components/commander/shared/Satin';

const VIBE_STYLES = {
  'Action Game': { bg: 'rgba(239, 68, 68, 0.16)', text: '#EF4444', border: 'rgba(239, 68, 68, 0.5)', icon: Flame },
  'Social Game': { bg: 'rgba(16, 84, 174, 0.16)', text: '#1054AE', border: 'rgba(16, 84, 174, 0.5)', icon: Smile },
  'Grinder Table': { bg: 'rgba(16, 84, 174, 0.14)', text: '#1054AE', border: 'rgba(16, 84, 174, 0.45)', icon: Snowflake },
  'Fast Game': { bg: 'rgba(16, 84, 174, 0.18)', text: '#1054AE', border: 'rgba(16, 84, 174, 0.5)', icon: Zap },
  'Relaxed Pace': { bg: 'rgba(16, 84, 174, 0.14)', text: '#1054AE', border: 'rgba(16, 84, 174, 0.45)', icon: Clock },
  'Aggressive Game': { bg: 'rgba(239, 68, 68, 0.16)', text: '#EF4444', border: 'rgba(239, 68, 68, 0.5)', icon: TrendingUp },
  'Standard Game': { bg: 'rgba(189, 208, 226, 0.12)', text: '#BDD0E2', border: 'rgba(68, 94, 119, 0.7)', icon: Spade },
};

const VIBE_STEPS = [
  {
    title: 'Track Room Atmosphere',
    body: 'Players Rate Action, Friendliness, And Pace After Each Session. Scores Aggregate Per Table Over 7 To 90 Days.',
  },
  {
    title: 'Publish To Room TVs',
    body: 'Toggle TV Vibe Badges On To Show Live Action Game And Social Game Tags On Your Table Status Displays.',
  },
  {
    title: 'Export Reports',
    body: 'Use Export CSV To Download Table Atmosphere Data For Floor Management Review.',
  },
];

export default function TableVibes() {
  useEffect(() => { busEmit.sessionStart('commander-table-vibes'); }, []);
  const router = useRouter();

  const [staff, setStaff] = useState(null);
  const [vibes, setVibes] = useState([]);
  const [totalRatings, setTotalRatings] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [days, setDays] = useState(30);
  const [publishToTv, setPublishToTv] = useState(false);
  const [savingTvFlag, setSavingTvFlag] = useState(false);
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  // Auth & local preferences on mount
  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch(e => console.warn('[table-vibes]', e?.message || e));
      return;
    }
    try {
      const s = JSON.parse(stored);
      if (!s?.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[table-vibes]', e?.message || e));
        return;
      }
      setStaff(s);
    } catch {
      router.push('/commander/login').catch(e => console.warn('[table-vibes]', e?.message || e));
      return;
    }
  }, [router]);

  // Load persisted room-wide TV vibe badge flag from /api/commander/settings
  useEffect(() => {
    if (!staff?.venue_id) return undefined;
    const controller = new AbortController();
    commanderFetchJSON(`/api/commander/settings?venue_id=${staff.venue_id}`, { signal: controller.signal })
      .then((json) => {
        if (json?.success) {
          const sd = apiData(json);
          if (typeof sd.show_vibe_badges === 'boolean') {
            setPublishToTv(sd.show_vibe_badges);
          }
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [staff?.venue_id]);

  // Memoized fetch with strict null guard & AbortSignal forwarding
  const fetchVibes = useCallback(async (signal) => {
    if (!staff?.venue_id) return;
    setLoading(true);
    try {
      const opts = signal ? { signal } : {};
      const json = await commanderFetchJSON(`/api/commander/table-ratings?venue_id=${staff.venue_id}&days=${days}`, opts);
      if (apiFailed(null, json)) {
        setLoadError(apiError(null, json, 'Table Vibes'));
        return;
      }
      setLoadError('');
      const d = apiData(json);
      setVibes(asArray(d.vibes));
      setTotalRatings(asNumber(d.total_ratings));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setLoadError('Could Not Load Table Vibes');
        console.warn('[table-vibes]', err);
      }
    } finally {
      setLoading(false);
    }
  }, [staff?.venue_id, days]);

  useEffect(() => {
    if (!staff?.venue_id) return;
    const controller = new AbortController();
    fetchVibes(controller.signal);
    return () => controller.abort();
  }, [staff?.venue_id, fetchVibes]);

  useCommanderSync(staff?.venue_id || '', () => fetchVibes(), { entities: ['tables'] });

  // Room-wide aggregates + Hottest Action Table
  const summary = useMemo(() => {
    if (vibes.length === 0) {
      return { avgAction: 0, avgFriendly: 0, avgPace: 0, hottest: null };
    }
    let wAction = 0;
    let wFriendly = 0;
    let wPace = 0;
    let weight = 0;
    let hottest = null;
    vibes.forEach(v => {
      const count = Math.max(1, asNumber(v.rating_count, 1));
      const act = asNumber(v.avg_action, 0);
      wAction += act * count;
      wFriendly += asNumber(v.avg_friendliness, 0) * count;
      wPace += asNumber(v.avg_pace, 0) * count;
      weight += count;
      if (!hottest || act > asNumber(hottest.avg_action, 0)) {
        hottest = v;
      }
    });
    return {
      avgAction: weight > 0 ? Math.round((wAction / weight) * 10) / 10 : 0,
      avgFriendly: weight > 0 ? Math.round((wFriendly / weight) * 10) / 10 : 0,
      avgPace: weight > 0 ? Math.round((wPace / weight) * 10) / 10 : 0,
      hottest,
    };
  }, [vibes]);

  const togglePublishToTv = async () => {
    if (!staff?.venue_id || savingTvFlag) return;
    const next = !publishToTv;
    setSavingTvFlag(true);
    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: staff.venue_id,
          show_vibe_badges: next,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setToast({
          type: 'error',
          text: json?.error?.message || json?.error || 'Could Not Save Room TV Vibe Setting',
        });
        return;
      }
      setPublishToTv(next);
      broadcastChange(staff.venue_id, 'settings');
      setToast({
        type: 'success',
        text: next
          ? 'Table Vibe Badges Published To Room TV Displays'
          : 'Table Vibe Badges Hidden From Room TV Displays',
      });
    } catch {
      setToast({ type: 'error', text: 'Network Error Saving Room TV Vibe Setting' });
    } finally {
      setSavingTvFlag(false);
    }
  };

  const handleExportCsv = () => {
    if (vibes.length === 0) return;
    downloadCsv({
      filename: `table-vibes-${days}d.csv`,
      headers: ['Table Number', 'Vibe', 'Ratings', 'Avg Action', 'Avg Friendliness', 'Avg Pace'],
      rows: vibes.map(v => [
        v.table_number,
        String(v.vibe || 'Standard Game'),
        asNumber(v.rating_count, 0),
        asNumber(v.avg_action, 0),
        asNumber(v.avg_friendliness, 0),
        asNumber(v.avg_pace, 0),
      ]),
    });
    setToast({ type: 'success', text: `Exported ${vibes.length} Table Vibe Rows` });
  };

  const renderBar = (value, label, color) => {
    const num = Math.max(0, Math.min(5, asNumber(value, 0)));
    return (
      <div className="flex items-center gap-3">
        <span className="text-xs font-semibold text-[#BDD0E2] w-16 text-right">{label}</span>
        <div className="flex-1 h-3 bg-[#040D18] border border-[#445E77]/60 rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{ width: `${(num / 5) * 100}%`, backgroundColor: color }}
          />
        </div>
        <span className="text-xs font-bold text-[#F2F7FF] w-7 text-right font-mono">{num.toFixed(1)}</span>
      </div>
    );
  };

  return (
    <CommanderLayout title="Table Vibes" backHref="/commander/dashboard?card=floor">
      <SEOHead
        title="Commander - Table Vibes"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Table Vibes"
          summary="Aggregated Player Atmosphere Ratings Across Cash Tables."
          steps={VIBE_STEPS}
          status={`${totalRatings.toLocaleString()} Ratings`}
          className="px-4 pt-2 pb-1"
          innerClassName="max-w-3xl mx-auto"
          actions={
            <SatinButton variant="secondary"
              onClick={() => fetchVibes()}
              aria-label="Refresh Table Vibes"
              className="w-11 h-11 sm:w-10 sm:h-10 rounded-xl border border-[#445E77] flex items-center justify-center text-[#BDD0E2] active:bg-[#1B3753]"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </SatinButton>
          }
        />

        <div className="max-w-3xl mx-auto px-4 py-4 space-y-4">
          {toast && (
            <div className={`rounded-xl px-4 py-3 text-sm font-semibold border ${
              toast.type === 'error'
                ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                : 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
            }`}>
              {toast.text}
            </div>
          )}

          {/* Controls Bar: Period + TV Publish + Export CSV */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-1.5 flex-1 min-w-[200px]">
              {[{ v: 7, l: '7 Days' }, { v: 14, l: '14 Days' }, { v: 30, l: '30 Days' }, { v: 90, l: '90 Days' }].map(r => (
                <SatinButton variant={days === r.v ? 'primary' : 'secondary'}
                  key={r.v}
                  onClick={() => setDays(r.v)}
                  className={`flex-1 min-h-[44px] sm:min-h-[40px] px-2 rounded-xl border text-xs font-bold transition-colors ${
                    days === r.v
                      ? 'border-[#1054AE] text-white'
                      : 'border-[#445E77] text-[#BDD0E2]'
                  }`}
                >
                  {r.l}
                </SatinButton>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <SatinButton variant={publishToTv ? 'primary' : 'secondary'}
                onClick={togglePublishToTv}
                className={`min-h-[44px] sm:min-h-[40px] px-3 rounded-xl border text-xs font-bold flex items-center gap-1.5 ${
                  publishToTv
                    ? 'border-[#1054AE] text-[#F2F7FF]'
                    : 'border-[#445E77] text-[#BDD0E2]'
                }`}
              >
                <Tv className="w-4 h-4" />
                {publishToTv ? 'TV Badges On' : 'Publish To TV'}
              </SatinButton>

              <SatinButton variant="secondary"
                onClick={handleExportCsv}
                disabled={vibes.length === 0}
                className="min-h-[44px] sm:min-h-[40px] px-3 rounded-xl border border-[#445E77] text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5 disabled:opacity-40"
              >
                <Download className="w-4 h-4 text-[#F2F7FF]" />
                Export CSV
              </SatinButton>
            </div>
          </div>

          {/* Room-Wide Summary Bar */}
          {!loading && !loadError && (
            <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-[#040D18] border border-[#445E77]/60 rounded-xl p-3">
                  <p className="text-xs font-semibold text-[#BDD0E2]">Total Ratings</p>
                  <p className="text-2xl font-black text-white mt-0.5 font-mono">{totalRatings.toLocaleString()}</p>
                </div>
                <div className="bg-[#040D18] border border-[#445E77]/60 rounded-xl p-3">
                  <p className="text-xs font-semibold text-[#BDD0E2]">Avg Action</p>
                  <p className="text-2xl font-black text-[#EF4444] mt-0.5 font-mono">{summary.avgAction.toFixed(1)}</p>
                </div>
                <div className="bg-[#040D18] border border-[#445E77]/60 rounded-xl p-3">
                  <p className="text-xs font-semibold text-[#BDD0E2]">Avg Friendly</p>
                  <p className="text-2xl font-black text-[#F2F7FF] mt-0.5 font-mono">{summary.avgFriendly.toFixed(1)}</p>
                </div>
                <div className="bg-[#040D18] border border-[#445E77]/60 rounded-xl p-3">
                  <p className="text-xs font-semibold text-[#BDD0E2]">Avg Pace</p>
                  <p className="text-2xl font-black text-[#F2F7FF] mt-0.5 font-mono">{summary.avgPace.toFixed(1)}</p>
                </div>
              </div>

              {summary.hottest && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#445E77]/50">
                  <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-bold text-[#EF4444]">
                    <Flame className="w-4 h-4" />
                    Hottest Action Table: Table {summary.hottest.table_number} ({asNumber(summary.hottest.avg_action, 0).toFixed(1)}/5 Action)
                  </div>
                  <Link
                    href="/commander/tables"
                    className="text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1 hover:underline"
                  >
                    Open Live Floor <ExternalLink className="w-3.5 h-3.5" />
                  </Link>
                </div>
              )}
            </div>
          )}

          {/* Table Cards */}
          {loading ? (
            <div className="text-center py-16">
              <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin mx-auto" />
            </div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchVibes()} />
          ) : vibes.length === 0 ? (
            <div className="text-center py-14 px-6 bg-[#0A1829] border border-[#445E77] rounded-2xl">
              <Star className="w-10 h-10 text-[#7F97B0] mx-auto mb-3" />
              <p className="text-base font-bold text-white">No Table Ratings Yet</p>
              <p className="text-sm text-[#BDD0E2] mt-1">
                Players Rate Tables After Sessions. Ratings Will Appear Here Automatically.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {vibes.map(v => {
                const vc = VIBE_STYLES[v.vibe] || VIBE_STYLES['Standard Game'];
                const VibeIcon = vc.icon;
                const comments = Array.isArray(v.recent_comments) ? v.recent_comments : [];
                return (
                  <div key={v.table_number} className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
                          style={{ background: vc.bg, border: `1px solid ${vc.border}` }}
                        >
                          <VibeIcon className="w-5 h-5" style={{ color: vc.text }} />
                        </div>
                        <div className="min-w-0">
                          <div className="font-bold text-base text-white">Table {v.table_number}</div>
                          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                            <span
                              className="text-xs font-bold px-2.5 py-0.5 rounded-full"
                              style={{ background: vc.bg, color: vc.text, border: `1px solid ${vc.border}` }}
                            >
                              {v.vibe || 'Standard Game'}
                            </span>
                            <span className="text-xs text-[#BDD0E2]">
                              {asNumber(v.rating_count, 0)} {asNumber(v.rating_count, 0) === 1 ? 'Rating' : 'Ratings'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <Link
                        href="/commander/tables"
                        className="px-3 py-2 rounded-xl bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1.5 shrink-0"
                      >
                        Floor <ExternalLink className="w-3.5 h-3.5" />
                      </Link>
                    </div>

                    {/* Rating Bars */}
                    <div className="space-y-2">
                      {renderBar(v.avg_action, 'Action', '#EF4444')}
                      {renderBar(v.avg_friendliness, 'Friendly', '#1054AE')}
                      {renderBar(v.avg_pace, 'Pace', '#1054AE')}
                    </div>

                    {/* Comments */}
                    {comments.length > 0 && (
                      <div className="pt-2.5 border-t border-[#445E77]/50 space-y-1">
                        <div className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5 uppercase tracking-wider">
                          <MessageSquare className="w-3.5 h-3.5" /> Recent Comments
                        </div>
                        {comments.map((c, i) => (
                          <p key={i} className="text-sm text-[#BDD0E2] italic pl-1">
                            &ldquo;{c}&rdquo;
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </CommanderLayout>
  );
}
