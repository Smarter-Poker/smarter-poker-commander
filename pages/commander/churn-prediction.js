/**
 * Player Churn Prediction
 * /commander/churn-prediction
 * AI-powered view of players at risk of not returning, with actionable Win-Back Outreach.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  AlertTriangle, Users, TrendingDown, Loader2, ChevronDown, ChevronUp,
  Clock, Calendar, RefreshCw, Search, Download, Send, Gift, BellOff, CheckCircle2, X,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../src/lib/commander/apiShape';
import { businessDateKey } from '../../src/lib/commander/businessDate';

const RoomEconomicsWinBackPanel = dynamic(
  () => import('../../src/components/commander/analytics/RoomEconomicsWinBackPanel'),
  { ssr: false }
);

function extractErrorMsg(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

function csvCell(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  let safe = str;
  if (/^[=+\-@\t\r]/.test(safe)) safe = `'${safe}`;
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe !== str) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const COME_BACK_AMOUNTS = [15, 25, 50];

const RISK_STYLES = {
  high: {
    badgeBg: 'bg-[#EF4444]/15',
    badgeText: 'text-[#EF4444]',
    border: 'border-[#EF4444]/40',
    bar: '#EF4444',
    label: 'High Risk',
  },
  medium: {
    badgeBg: 'bg-[#22D3EE]/15',
    badgeText: 'text-[#22D3EE]',
    border: 'border-[#22D3EE]/40',
    bar: '#22D3EE',
    label: 'Medium Risk',
  },
  low: {
    badgeBg: 'bg-[#10B981]/15',
    badgeText: 'text-[#10B981]',
    border: 'border-[#445E77]',
    bar: '#10B981',
    label: 'Low Risk',
  },
};

export default function ChurnPrediction() {
  useEffect(() => { busEmit.sessionStart('commander-churn-prediction'); }, []);
  const router = useRouter();
  const [staff, setStaff] = useState(null);
  const [predictions, setPredictions] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [filter, setFilter] = useState('all'); // all | high | medium | low | needs_outreach
  const [sortBy, setSortBy] = useState('risk'); // risk | days | visits
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedId, setExpandedId] = useState(null);
  const [toast, setToast] = useState(null);
  const [showRoomEconomics, setShowRoomEconomics] = useState(false);

  // Win-Back Outreach Modal state
  const [outreachPlayer, setOutreachPlayer] = useState(null);
  const [outreachTab, setOutreachTab] = useState('message'); // message | comp
  const [channelSms, setChannelSms] = useState(true);
  const [channelPush, setChannelPush] = useState(true);
  const [outreachTitle, setOutreachTitle] = useState('We Miss You At The Tables');
  const [outreachMessage, setOutreachMessage] = useState('');
  const [outreachPhone, setOutreachPhone] = useState('');
  const [compAmount, setCompAmount] = useState('25');
  const [compReason, setCompReason] = useState('Welcome-Back Offer');
  const [submittingOutreach, setSubmittingOutreach] = useState(false);

  // 1-Tap Send Come-Back Offer Drawer/Modal state
  const [comeBackPlayer, setComeBackPlayer] = useState(null);
  const [comeBackAmount, setComeBackAmount] = useState(25);
  const [comeBackPhone, setComeBackPhone] = useState('');
  const [comeBackSendSms, setComeBackSendSms] = useState(true);
  const [comeBackMessage, setComeBackMessage] = useState('');
  const [submittingComeBack, setSubmittingComeBack] = useState(false);
  const [offerSentIds, setOfferSentIds] = useState({});

  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      setLoading(false);
      return;
    }
    try {
      const s = JSON.parse(stored);
      if (!s?.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        setLoading(false);
        return;
      }
      setStaff(s);
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const fetchPredictions = useCallback(async (maybeSignal) => {
    if (!staff?.venue_id) return;
    setLoading(true);
    try {
      // Guard: only treat arg 1 as AbortSignal when it actually IS an AbortSignal
      // (never pass 'members' entity string or React SyntheticEvent to fetch!)
      const validSignal = maybeSignal && typeof maybeSignal === 'object' && 'aborted' in maybeSignal
        ? maybeSignal
        : undefined;
      const json = await commanderFetchJSON(
        `/api/commander/ai/churn-prediction?venue_id=${staff.venue_id}&limit=100`,
        validSignal ? { signal: validSignal } : {}
      );
      if (apiFailed(null, json)) {
        setLoadError(apiError(null, json, 'Churn Predictions'));
        return;
      }
      setLoadError('');
      const payload = apiData(json);
      setPredictions(asArray(payload.predictions));
      setSummary(asObject(payload.summary));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadError('Could Not Load Churn Predictions');
      console.warn(err);
    } finally {
      setLoading(false);
    }
  }, [staff?.venue_id]);

  useEffect(() => {
    if (!staff?.venue_id) return;
    const controller = new AbortController();
    fetchPredictions(controller.signal);
    return () => controller.abort();
  }, [staff?.venue_id, fetchPredictions]);

  // Wrap callback so useCommanderSync entity string ('members') is NEVER forwarded as AbortSignal
  useCommanderSync(staff?.venue_id || '', () => fetchPredictions(), { entities: ['members'] });

  const openOutreachModal = (player, initialTab = 'message') => {
    setOutreachPlayer(player);
    setOutreachTab(initialTab);
    setOutreachPhone(player.phone || '');
    setChannelSms(Boolean(player.phone));
    setChannelPush(Boolean(player.profile_id));
    setOutreachTitle('We Miss You At The Tables');
    setOutreachMessage(`Hi ${player.player_name}, we have not seen you in ${player.days_since_visit} days. Stop by this week for a special welcome-back seat!`);
    setCompAmount('25');
    setCompReason('Welcome-Back Offer');
  };

  const openComeBackDrawer = (player) => {
    const defaultAmt = 25;
    setComeBackPlayer(player);
    setComeBackAmount(defaultAmt);
    setComeBackPhone(player.phone || '');
    setComeBackSendSms(Boolean(player.phone || player.profile_id));
    setComeBackMessage(
      `Hi ${player.player_name}, We Added $${defaultAmt} In Come-Back Comps To Your Account. Come Back To The Tables Soon!`
    );
  };

  const selectComeBackAmount = (amt) => {
    setComeBackAmount(amt);
    if (comeBackPlayer) {
      setComeBackMessage(
        `Hi ${comeBackPlayer.player_name}, We Added $${amt} In Come-Back Comps To Your Account. Come Back To The Tables Soon!`
      );
    }
  };

  const handleSendComeBackOffer = async () => {
    if (!comeBackPlayer || !staff?.venue_id || submittingComeBack) return;
    const amt = Number(comeBackAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setToast({ type: 'error', text: 'Select A Valid Come-Back Comp Amount' });
      return;
    }

    const targetPlayerId = comeBackPlayer.profile_id || comeBackPlayer.member_id || comeBackPlayer.player_id;
    if (!targetPlayerId) {
      setToast({ type: 'error', text: 'Player Identifier Required For Come-Back Offer' });
      return;
    }

    setSubmittingComeBack(true);
    try {
      const compRes = await commanderFetch('/api/commander/comps/transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: staff.venue_id,
          player_id: targetPlayerId,
          member_id: comeBackPlayer.member_id || undefined,
          amount: amt,
          description: `Come-Back Offer ($${amt} Comp Credit)`,
        }),
      });
      const compJson = await readJson(compRes);
      if (!compRes.ok || compJson?.success === false) {
        setToast({ type: 'error', text: extractErrorMsg(compJson, 'Failed To Issue Come-Back Comp') });
        return;
      }

      let smsSent = false;
      const targetPhone = comeBackPhone.trim() || comeBackPlayer.phone || '';
      if (comeBackSendSms && (targetPhone || comeBackPlayer.profile_id)) {
        const smsText = comeBackMessage.trim()
          || `Hi ${comeBackPlayer.player_name}, We Added $${amt} In Come-Back Comps To Your Account. Come Back To The Tables Soon!`;
        try {
          const smsRes = await commanderFetch('/api/commander/notifications/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              venue_id: staff.venue_id,
              player_id: comeBackPlayer.profile_id || undefined,
              phone: targetPhone || undefined,
              type: 'promotion',
              channels: targetPhone ? ['sms', 'in_app'] : ['in_app'],
              title: 'Special Come-Back Offer',
              message: smsText,
              metadata: {
                source: 'churn_come_back_offer',
                comp_amount: amt,
                risk_score: comeBackPlayer.risk_score,
              },
            }),
          });
          const smsJson = await readJson(smsRes);
          if (smsRes.ok && smsJson?.success !== false) {
            smsSent = true;
          }
        } catch (smsErr) {
          console.warn('Come-back SMS dispatch failed:', smsErr);
        }
      }

      await logOutreachActivity(
        comeBackPlayer,
        'win_back_outreach',
        `Come-Back Offer ($${amt.toFixed(2)}) Sent To ${comeBackPlayer.player_name}`,
        smsSent ? 'Comp Credit + SMS Invitation' : 'Comp Credit Issued'
      );
      setOfferSentIds((prev) => ({ ...prev, [comeBackPlayer.player_id]: amt }));
      updateLocalOutreachStatus(comeBackPlayer.player_id, 'contacted');
      setToast({
        type: 'success',
        text: smsSent
          ? `Sent $${amt} Come-Back Comp & SMS To ${comeBackPlayer.player_name}`
          : `Issued $${amt} Come-Back Comp To ${comeBackPlayer.player_name}`,
      });
      setComeBackPlayer(null);
    } catch {
      setToast({ type: 'error', text: 'Failed To Send Come-Back Offer' });
    } finally {
      setSubmittingComeBack(false);
    }
  };

  const updateLocalOutreachStatus = (playerId, status) => {
    const nowIso = new Date().toISOString();
    setPredictions(prev => prev.map(p => (
      p.player_id === playerId
        ? {
            ...p,
            outreach_status: status,
            last_outreach_at: status === 'contacted' ? nowIso : p.last_outreach_at,
            snoozed_at: status === 'snoozed' ? nowIso : p.snoozed_at,
          }
        : p
    )));
  };

  const logOutreachActivity = async (player, eventType, message, detail) => {
    if (!staff?.venue_id) return;
    try {
      await commanderFetch('/api/commander/activity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: staff.venue_id,
          event_type: eventType,
          message,
          detail,
          member_id: player.member_id || null,
          metadata: {
            player_id: player.profile_id || null,
            risk_score: player.risk_score,
          },
        }),
      });
    } catch (err) {
      console.warn('Log outreach activity failed:', err);
    }
  };

  const handleSendOutreach = async () => {
    if (!outreachPlayer || !staff?.venue_id) return;
    const channels = [];
    if (channelSms) channels.push('sms');
    if (channelPush) channels.push('push');
    if (channels.length === 0) channels.push('in_app');

    const targetPhone = outreachPhone.trim() || outreachPlayer.phone || null;
    if (!outreachPlayer.profile_id && !targetPhone) {
      setToast({ type: 'error', text: 'Enter A Phone Number Or Select A Linked Member' });
      return;
    }
    if (!outreachMessage.trim()) {
      setToast({ type: 'error', text: 'Win-Back Message Is Required' });
      return;
    }

    setSubmittingOutreach(true);
    try {
      const res = await commanderFetch('/api/commander/notifications/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: staff.venue_id,
          player_id: outreachPlayer.profile_id || undefined,
          phone: targetPhone || undefined,
          type: 'promotion',
          channels,
          title: outreachTitle.trim() || 'We Miss You At The Tables',
          message: outreachMessage.trim(),
          metadata: { source: 'churn_win_back', risk_score: outreachPlayer.risk_score },
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: extractErrorMsg(json, 'Failed To Send Win-Back Message') });
        return;
      }

      await logOutreachActivity(
        outreachPlayer,
        'win_back_outreach',
        `Win-Back Outreach Sent To ${outreachPlayer.player_name}`,
        `Channels: ${channels.join(', ').toUpperCase()}`
      );
      updateLocalOutreachStatus(outreachPlayer.player_id, 'contacted');
      setToast({ type: 'success', text: `Win-Back Message Sent To ${outreachPlayer.player_name}` });
      setOutreachPlayer(null);
    } catch {
      setToast({ type: 'error', text: 'Failed To Send Win-Back Message' });
    } finally {
      setSubmittingOutreach(false);
    }
  };

  const handleIssueComp = async () => {
    if (!outreachPlayer || !staff?.venue_id) return;
    if (!outreachPlayer.member_id) {
      setToast({ type: 'error', text: 'Player Requires A Club Member Record For Comps' });
      return;
    }
    const amt = parseFloat(compAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setToast({ type: 'error', text: 'Enter A Valid Comp Amount' });
      return;
    }

    setSubmittingOutreach(true);
    try {
      const res = await commanderFetch('/api/commander/comps/balances', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          member_id: outreachPlayer.member_id,
          amount: amt,
          reason: compReason.trim() || 'Welcome-Back Offer',
          type: 'award',
          notes: `Churn Win-Back Offer (Risk Score ${outreachPlayer.risk_score})`,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: extractErrorMsg(json, 'Failed To Issue Welcome-Back Comp') });
        return;
      }

      await logOutreachActivity(
        outreachPlayer,
        'win_back_outreach',
        `Welcome-Back Comp ($${amt.toFixed(2)}) Issued To ${outreachPlayer.player_name}`,
        compReason.trim() || 'Welcome-Back Offer'
      );
      updateLocalOutreachStatus(outreachPlayer.player_id, 'contacted');
      setToast({ type: 'success', text: `Issued $${amt.toFixed(2)} Comp To ${outreachPlayer.player_name}` });
      setOutreachPlayer(null);
    } catch {
      setToast({ type: 'error', text: 'Failed To Issue Welcome-Back Comp' });
    } finally {
      setSubmittingOutreach(false);
    }
  };

  const handleMarkStatus = async (player, status) => {
    const isSnooze = status === 'snoozed';
    await logOutreachActivity(
      player,
      isSnooze ? 'churn_snoozed' : 'win_back_outreach',
      isSnooze
        ? `Snoozed Churn Alert For ${player.player_name}`
        : `Marked ${player.player_name} Contacted`,
      `Risk Score ${player.risk_score}`
    );
    updateLocalOutreachStatus(player.player_id, status);
    setToast({
      type: 'success',
      text: isSnooze ? `Snoozed ${player.player_name}` : `Marked ${player.player_name} As Contacted`,
    });
  };

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = predictions.filter(p => {
      if (filter === 'high' && p.risk !== 'high') return false;
      if (filter === 'medium' && p.risk !== 'medium') return false;
      if (filter === 'low' && p.risk !== 'low') return false;
      if (filter === 'needs_outreach' && (p.outreach_status === 'contacted' || p.outreach_status === 'snoozed')) return false;
      if (q) {
        const hay = `${p.player_name || ''} ${p.phone || ''} ${p.email || ''} ${asArray(p.factors).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'days') return (b.days_since_visit || 0) - (a.days_since_visit || 0);
      if (sortBy === 'visits') return (b.total_sessions_90d || 0) - (a.total_sessions_90d || 0);
      return (b.risk_score || 0) - (a.risk_score || 0);
    });
  }, [predictions, filter, sortBy, searchQuery]);

  const handleExportCSV = () => {
    const header = [
      'Player Name', 'Risk Level', 'Risk Score', 'Days Since Visit',
      'Avg Gap Days', 'Visits Last 30d', 'Visits Prev 30d', '90d Sessions',
      'Avg Session Mins', 'Outreach Status', 'Risk Factors',
    ];
    const rows = filtered.map(p => [
      p.player_name || '',
      p.risk || '',
      p.risk_score ?? 0,
      p.days_since_visit ?? 0,
      p.avg_gap_days ?? 0,
      p.visits_last_30 ?? 0,
      p.visits_prev_30 ?? 0,
      p.total_sessions_90d ?? 0,
      p.avg_session_minutes ?? 0,
      p.outreach_status || 'pending',
      asArray(p.factors).join('; '),
    ].map(csvCell).join(','));
    const csv = [header.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `churn_predictions_${businessDateKey(new Date())}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setToast({ type: 'success', text: 'Churn Predictions CSV Downloaded' });
  };

  return (
    <CommanderLayout title="Churn Prediction" backHref="/commander/reports">
      <SEOHead
        title="Commander - Churn Prediction"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-['Inter']">
        <PageBar
          title="Player Churn Prediction"
          summary="AI Analysis Of At-Risk Players. Each Player Gets A Risk Level From Their Recent Visit Pattern, With Direct Win-Back Outreach And Welcome-Back Comps."
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <button
            type="button"
            onClick={() => setShowRoomEconomics((prev) => !prev)}
            className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 border transition-colors ${
              showRoomEconomics
                ? 'bg-[#0C55C0] border-[#1981EC] text-white'
                : 'bg-[#132A42] border-[#445E77] text-[#F2F7FF] hover:border-[#1981EC]'
            }`}
          >
            <Gift className="w-4 h-4 text-[#86DAFF]" />
            Room Economics &amp; VIP Win-Back
          </button>
          <button
            type="button"
            onClick={handleExportCSV}
            disabled={filtered.length === 0}
            className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 disabled:opacity-50"
            aria-label="Export CSV"
          >
            <Download className="w-4 h-4 text-[#86DAFF]" />
            CSV
          </button>
          <button
            type="button"
            onClick={() => fetchPredictions()}
            className="w-10 h-10 rounded-lg bg-[#132A42] border border-[#445E77] flex items-center justify-center"
            aria-label="Refresh Predictions"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
          </button>
        </PageBar>

        {toast && (
          <div className="max-w-4xl mx-auto px-4 pt-3">
            <div className={`px-4 py-2.5 rounded-xl text-sm font-medium ${
              toast.type === 'success'
                ? 'bg-[#31A24C]/15 text-[#31A24C] border border-[#31A24C]/30'
                : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/30'
            }`}>
              {toast.text}
            </div>
          </div>
        )}

        <div className="max-w-4xl mx-auto px-4 py-4 space-y-4">
          {showRoomEconomics && staff?.venue_id && (
            <RoomEconomicsWinBackPanel
              venueId={staff.venue_id}
              defaultTab="winback"
              compact
              onClose={() => setShowRoomEconomics(false)}
              onCampaignQueued={(campaign) => {
                const count = Number(campaign?.total_targeted) || 0;
                setToast({
                  type: 'success',
                  text: `Queued VIP Win-Back Campaign For ${count} Players`,
                });
              }}
            />
          )}
          {/* Summary KPI Strip */}
          {summary && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[
                { label: 'Analyzed', val: summary.total_players_analyzed ?? 0, color: '#1981EC', icon: Users },
                { label: 'High Risk', val: summary.high_risk ?? 0, color: '#EF4444', icon: AlertTriangle },
                { label: 'Medium Risk', val: summary.medium_risk ?? 0, color: '#22D3EE', icon: TrendingDown },
                { label: 'Low Risk', val: summary.low_risk ?? 0, color: '#10B981', icon: Users },
              ].map(c => (
                <div key={c.label} className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 text-center">
                  <c.icon className="w-4 h-4 mx-auto mb-1.5" style={{ color: c.color }} />
                  <div className="text-xl font-bold text-white">{c.val}</div>
                  <div className="text-xs text-[#BDD0E2]">{c.label}</div>
                </div>
              ))}
            </div>
          )}

          {/* Search, Sort & Risk Filter */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-[#93A9C0] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search Players Or Risk Factors..."
                aria-label="Search Players"
                className="w-full pl-9 pr-3 py-2 bg-[#0A1829] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] placeholder-[#93A9C0] focus:border-[#1981EC] focus:outline-none"
              />
            </div>
            <select
              value={sortBy}
              onChange={e => setSortBy(e.target.value)}
              aria-label="Sort Players"
              className="px-3 py-2 bg-[#0A1829] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] focus:border-[#1981EC] focus:outline-none"
            >
              <option value="risk">Sort By Risk Score</option>
              <option value="days">Sort By Days Away</option>
              <option value="visits">Sort By 90d Sessions</option>
            </select>
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {[
              { v: 'all', l: 'All Players' },
              { v: 'high', l: 'High Risk' },
              { v: 'medium', l: 'Medium Risk' },
              { v: 'low', l: 'Low Risk' },
              { v: 'needs_outreach', l: 'Needs Outreach' },
            ].map(f => (
              <button
                key={f.v}
                type="button"
                onClick={() => setFilter(f.v)}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap border ${
                  filter === f.v
                    ? 'bg-[#0C55C0] text-white border-[#1981EC]'
                    : 'bg-[#0A1829] text-[#BDD0E2] border-[#445E77] hover:bg-[#132A42]'
                }`}
              >
                {f.l}
              </button>
            ))}
          </div>

          {/* List */}
          {loading ? (
            <div className="flex justify-center py-16">
              <Loader2 className="w-8 h-8 text-[#86DAFF] animate-spin" />
            </div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchPredictions()} />
          ) : filtered.length === 0 ? (
            <div className="text-center py-14 px-4 bg-[#0A1829] border border-[#445E77] rounded-2xl text-sm text-[#BDD0E2]">
              {filter === 'all'
                ? 'No Player Data To Analyze. Need At Least 2 Sessions Per Player.'
                : 'No Players Match The Selected Filter.'}
            </div>
          ) : (
            <div className="space-y-2.5">
              {filtered.map(p => {
                const rc = RISK_STYLES[p.risk] || RISK_STYLES.low;
                const factors = asArray(p.factors);
                const isExpanded = expandedId === p.player_id;
                const offerSentAmt = offerSentIds[p.player_id];
                const isAtRisk = p.risk === 'high' || p.risk === 'medium';
                return (
                  <div
                    key={p.player_id}
                    className={`bg-[#0A1829] rounded-xl border ${rc.border} overflow-hidden`}
                  >
                    <div className="p-3.5 flex flex-wrap sm:flex-nowrap items-center gap-3 hover:bg-[#132A42]/40 transition-colors">
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : p.player_id)}
                        className="flex-1 min-w-0 flex items-center gap-3 text-left"
                      >
                        <div className={`w-11 h-11 rounded-full ${rc.badgeBg} flex items-center justify-center shrink-0`}>
                          <span className={`text-sm font-extrabold ${rc.badgeText}`}>{p.risk_score}</span>
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-sm text-white truncate">{p.player_name}</span>
                            {offerSentAmt !== undefined && (
                              <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-[#10B981]/15 border border-[#10B981]/40 text-[#10B981] font-semibold">
                                <CheckCircle2 className="w-3 h-3" />
                                Offer Sent (${offerSentAmt})
                              </span>
                            )}
                            {offerSentAmt === undefined && p.outreach_status === 'contacted' && (
                              <span className="text-xs px-2 py-0.5 rounded-full bg-[#31A24C]/15 text-[#31A24C] font-semibold">
                                Contacted
                              </span>
                            )}
                            {p.outreach_status === 'snoozed' && (
                              <span className="text-xs px-2 py-0.5 rounded-full bg-[#132A42] text-[#BDD0E2] font-semibold">
                                Snoozed
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[#BDD0E2] flex flex-wrap gap-3 mt-0.5">
                            <span>{p.days_since_visit}d Ago</span>
                            <span>{p.visits_last_30} Visits/30d</span>
                            {p.membership_tier && <span className="text-[#86DAFF] capitalize">{p.membership_tier}</span>}
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-2 shrink-0 ml-auto">
                        {isAtRisk && (
                          <button
                            type="button"
                            onClick={() => openComeBackDrawer(p)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 border transition-colors ${
                              offerSentAmt !== undefined
                                ? 'bg-[#10B981]/15 border-[#10B981]/40 text-[#10B981]'
                                : 'bg-[#0C55C0] hover:bg-[#1981EC] border-[#1981EC] text-[#F2F7FF]'
                            }`}
                          >
                            <Gift className="w-3.5 h-3.5" />
                            <span>{offerSentAmt !== undefined ? 'Offer Sent' : 'Send Come-Back Offer'}</span>
                          </button>
                        )}
                        <span className={`text-xs font-bold px-2.5 py-1 rounded-lg ${rc.badgeBg} ${rc.badgeText}`}>
                          {rc.label}
                        </span>
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : p.player_id)}
                          aria-label={isExpanded ? 'Collapse Player Details' : 'Expand Player Details'}
                          className="p-1.5 rounded-lg hover:bg-[#132A42] text-[#BDD0E2]"
                        >
                          {isExpanded
                            ? <ChevronUp className="w-4 h-4 shrink-0" />
                            : <ChevronDown className="w-4 h-4 shrink-0" />}
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="px-4 pb-4 pt-3 border-t border-[#445E77]/60 space-y-3">
                        {/* Risk progress bar */}
                        <div className="h-2 bg-[#132A42] rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{ width: `${Math.min(100, p.risk_score || 0)}%`, backgroundColor: rc.bar }}
                          />
                        </div>

                        {/* Metric tiles */}
                        <div className="grid grid-cols-3 gap-2">
                          {[
                            { label: 'Last Visit', val: `${p.days_since_visit}d Ago`, icon: Calendar },
                            { label: 'Avg Gap', val: `${p.avg_gap_days}d`, icon: Clock },
                            { label: '90d Sessions', val: p.total_sessions_90d, icon: Users },
                          ].map(s => (
                            <div key={s.label} className="text-center p-2.5 bg-[#132A42]/60 rounded-lg">
                              <s.icon className="w-3.5 h-3.5 text-[#86DAFF] mx-auto mb-1" />
                              <div className="text-sm font-bold text-white">{s.val}</div>
                              <div className="text-xs text-[#BDD0E2]">{s.label}</div>
                            </div>
                          ))}
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          <div className={`p-2.5 rounded-lg text-center ${
                            p.visits_last_30 < p.visits_prev_30 ? 'bg-[#EF4444]/10' : 'bg-[#10B981]/10'
                          }`}>
                            <div className="text-xs text-[#BDD0E2]">Last 30d</div>
                            <div className={`text-lg font-extrabold ${
                              p.visits_last_30 < p.visits_prev_30 ? 'text-[#EF4444]' : 'text-[#10B981]'
                            }`}>
                              {p.visits_last_30}
                            </div>
                          </div>
                          <div className="p-2.5 bg-[#132A42]/60 rounded-lg text-center">
                            <div className="text-xs text-[#BDD0E2]">Prev 30d</div>
                            <div className="text-lg font-extrabold text-white">{p.visits_prev_30}</div>
                          </div>
                          <div className="p-2.5 bg-[#132A42]/60 rounded-lg text-center">
                            <div className="text-xs text-[#BDD0E2]">Avg Session</div>
                            <div className="text-lg font-extrabold text-white">{p.avg_session_minutes}m</div>
                          </div>
                        </div>

                        {/* Risk factors */}
                        {factors.length > 0 && (
                          <div className="space-y-1">
                            <div className="text-xs font-bold text-[#BDD0E2]">Risk Factors</div>
                            {factors.map((f, i) => (
                              <div key={i} className="flex items-center gap-2 text-sm text-[#F2F7FF]">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" style={{ color: rc.bar }} />
                                <span>{f}</span>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Actionable Win-Back Bar */}
                        <div className="pt-2 border-t border-[#445E77]/50 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => openComeBackDrawer(p)}
                            className="px-3.5 py-2 rounded-lg bg-[#1981EC] hover:bg-[#0C55C0] text-white text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Gift className="w-3.5 h-3.5" />
                            Send Come-Back Offer
                          </button>
                          <button
                            type="button"
                            onClick={() => openOutreachModal(p, 'message')}
                            className="px-3.5 py-2 rounded-lg bg-[#0C55C0] hover:bg-[#0A4AA8] text-white text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Send className="w-3.5 h-3.5" />
                            Send Win-Back Message
                          </button>
                          <button
                            type="button"
                            onClick={() => openOutreachModal(p, 'comp')}
                            className="px-3.5 py-2 rounded-lg bg-[#10B981]/15 border border-[#10B981]/40 text-[#10B981] text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Gift className="w-3.5 h-3.5" />
                            Issue Welcome-Back Comp
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMarkStatus(p, 'contacted')}
                            className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] text-xs font-semibold flex items-center gap-1.5"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 text-[#31A24C]" />
                            Mark Contacted
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMarkStatus(p, 'snoozed')}
                            className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] text-xs font-semibold flex items-center gap-1.5"
                          >
                            <BellOff className="w-3.5 h-3.5" />
                            Snooze
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Win-Back Outreach & Welcome-Back Comp Modal */}
        {outreachPlayer && (
          <div className="fixed inset-0 bg-black/75 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Win-Back Outreach">
            <div className="bg-[#0A1829] border border-[#445E77] w-full max-w-lg rounded-t-2xl sm:rounded-2xl overflow-hidden">
              <div className="px-4 py-3.5 border-b border-[#445E77] flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-white">Win-Back Outreach</h2>
                  <p className="text-xs text-[#BDD0E2]">
                    {outreachPlayer.player_name} • Risk Score {outreachPlayer.risk_score}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOutreachPlayer(null)}
                  className="p-2 rounded-lg hover:bg-[#132A42]"
                  aria-label="Close Modal"
                >
                  <X className="w-5 h-5 text-[#BDD0E2]" />
                </button>
              </div>

              {/* Tabs */}
              <div className="px-4 pt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => setOutreachTab('message')}
                  className={`flex-1 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
                    outreachTab === 'message' ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2]'
                  }`}
                >
                  <Send className="w-3.5 h-3.5" />
                  SMS & Push Message
                </button>
                <button
                  type="button"
                  onClick={() => setOutreachTab('comp')}
                  className={`flex-1 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
                    outreachTab === 'comp' ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2]'
                  }`}
                >
                  <Gift className="w-3.5 h-3.5" />
                  Welcome-Back Comp
                </button>
              </div>

              {outreachTab === 'message' ? (
                <div className="p-4 space-y-3">
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">Delivery Channels</label>
                    <div className="flex gap-2">
                      <label className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#132A42] text-xs font-medium text-white cursor-pointer">
                        <input
                          type="checkbox"
                          checked={channelSms}
                          onChange={e => setChannelSms(e.target.checked)}
                        />
                        SMS
                      </label>
                      <label className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#132A42] text-xs font-medium text-white cursor-pointer">
                        <input
                          type="checkbox"
                          checked={channelPush}
                          onChange={e => setChannelPush(e.target.checked)}
                        />
                        Push Notification
                      </label>
                    </div>
                  </div>

                  {channelSms && (
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1">Phone Number</label>
                      <input
                        type="tel"
                        value={outreachPhone}
                        onChange={e => setOutreachPhone(e.target.value)}
                        placeholder="(555) 123-4567"
                        className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1981EC] focus:outline-none"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">Title</label>
                    <input
                      type="text"
                      value={outreachTitle}
                      onChange={e => setOutreachTitle(e.target.value)}
                      className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1981EC] focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">Message</label>
                    <textarea
                      rows={3}
                      value={outreachMessage}
                      onChange={e => setOutreachMessage(e.target.value)}
                      className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1981EC] focus:outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={handleSendOutreach}
                    disabled={submittingOutreach}
                    className="w-full py-3 rounded-xl bg-[#0C55C0] hover:bg-[#0A4AA8] text-white font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {submittingOutreach ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    Send Win-Back Outreach
                  </button>
                </div>
              ) : (
                <div className="p-4 space-y-3">
                  {!outreachPlayer.member_id ? (
                    <div className="p-4 rounded-xl bg-[#132A42] text-sm text-[#BDD0E2] space-y-2">
                      <p>This Player Is Not Linked To A Club Member Profile Yet.</p>
                      <Link
                        href="/commander/comps"
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#86DAFF] underline"
                      >
                        Open Comps Desk
                      </Link>
                    </div>
                  ) : (
                    <>
                      <div>
                        <label className="block text-xs text-[#BDD0E2] mb-1">Comp Amount ($)</label>
                        <input
                          type="number"
                          min="1"
                          step="1"
                          value={compAmount}
                          onChange={e => setCompAmount(e.target.value)}
                          className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1981EC] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#BDD0E2] mb-1">Reason</label>
                        <input
                          type="text"
                          value={compReason}
                          onChange={e => setCompReason(e.target.value)}
                          className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1981EC] focus:outline-none"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={handleIssueComp}
                        disabled={submittingOutreach}
                        className="w-full py-3 rounded-xl bg-[#10B981] hover:bg-[#31A24C] text-[#040D18] font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
                      >
                        {submittingOutreach ? <Loader2 className="w-4 h-4 animate-spin" /> : <Gift className="w-4 h-4" />}
                        Issue Welcome-Back Comp
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        {/* 1-Tap Send Come-Back Offer Drawer / Modal */}
        {comeBackPlayer && (
          <div
            className="fixed inset-0 bg-black/75 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Send Come-Back Offer"
          >
            <div className="bg-[#0A1829] border border-[#445E77] w-full max-w-lg rounded-t-2xl sm:rounded-2xl overflow-hidden">
              <div className="px-4 py-3.5 border-b border-[#445E77] flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-[#F2F7FF]">Send Come-Back Offer</h2>
                  <p className="text-xs text-[#BDD0E2]">
                    {comeBackPlayer.player_name} • Risk Score {comeBackPlayer.risk_score}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setComeBackPlayer(null)}
                  className="p-2 rounded-lg hover:bg-[#132A42]"
                  aria-label="Close Offer Drawer"
                >
                  <X className="w-5 h-5 text-[#BDD0E2]" />
                </button>
              </div>

              <div className="p-4 space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-[#BDD0E2] mb-2">
                    Quick Come-Back Comp Credit
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {COME_BACK_AMOUNTS.map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => selectComeBackAmount(amt)}
                        className={`py-3 rounded-xl text-sm font-bold border transition-colors ${
                          comeBackAmount === amt
                            ? 'bg-[#1981EC] border-[#86DAFF] text-[#F2F7FF]'
                            : 'bg-[#132A42] border-[#2A4560] text-[#BDD0E2] hover:text-[#F2F7FF]'
                        }`}
                      >
                        ${amt}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs font-medium text-[#F2F7FF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={comeBackSendSms}
                    onChange={(e) => setComeBackSendSms(e.target.checked)}
                  />
                  <span>Include Personalized SMS Invitation</span>
                </label>

                {comeBackSendSms && (
                  <>
                    <div>
                      <label htmlFor="come-back-phone" className="block text-xs text-[#BDD0E2] mb-1">
                        Player Phone Number
                      </label>
                      <input
                        id="come-back-phone"
                        type="tel"
                        value={comeBackPhone}
                        onChange={(e) => setComeBackPhone(e.target.value)}
                        placeholder="(555) 123-4567"
                        className="w-full px-3 py-2 bg-[#132A42] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1981EC] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="come-back-sms-msg" className="block text-xs text-[#BDD0E2] mb-1">
                        Personalized SMS Invitation
                      </label>
                      <textarea
                        id="come-back-sms-msg"
                        rows={3}
                        value={comeBackMessage}
                        onChange={(e) => setComeBackMessage(e.target.value)}
                        className="w-full px-3 py-2 bg-[#132A42] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] focus:border-[#1981EC] focus:outline-none"
                      />
                    </div>
                  </>
                )}

                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setComeBackPlayer(null)}
                    disabled={submittingComeBack}
                    className="px-4 py-3 rounded-xl bg-[#132A42] text-[#BDD0E2] text-sm font-semibold disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSendComeBackOffer}
                    disabled={submittingComeBack}
                    className="flex-1 py-3 rounded-xl bg-[#10B981] hover:bg-[#31A24C] text-[#040D18] font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {submittingComeBack ? <Loader2 className="w-4 h-4 animate-spin" /> : <Gift className="w-4 h-4" />}
                    <span>Send ${comeBackAmount} Come-Back Offer</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </CommanderLayout>
  );
}
