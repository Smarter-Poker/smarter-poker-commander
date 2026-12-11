/**
 * DealerTicker - Shared scrolling ticker for dealer push/break + club promos
 * 
 * Drop into any display page (waitlist desk, tournament clock, etc.)
 * Fetches dealer rotation data AND club promos/announcements, rendering
 * a scrolling marquee showing:
 *   - Dealers at tables with time elapsed and push status
 *   - Dealers on break with time elapsed
 *   - Next push due (countdown)
 *   - Active club promotions & announcements
 *   - Custom ticker messages from venue settings
 * 
 * Props:
 *   accentColor: string (hex) - ticker text color (default: #2D53D3)
 *   bgColor: string (hex) - background color (default: transparent)
 *   fontSize: number - font size in px (default: 18)
 *   borderColor: string - top border color (default: #333)
 *   speed: number - scroll speed in seconds (default: 25)
 *   showBorder: boolean - show top border (default: true)
 */
import { useState, useEffect, useCallback } from 'react';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getVenueId } from '../../../lib/commander/clientAuth';
import { legibleText } from '../../../lib/commander/sdBlue';

const PUSH_THRESHOLD = 30; // minutes

function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function apiData(json) {
    return isPlainObject(json) && isPlainObject(json.data) ? json.data : {};
}

function asArray(v) {
    return Array.isArray(v) ? v : [];
}

function extractList(json, key) {
    const payload = apiData(json);
    if (Array.isArray(payload[key])) return payload[key];
    if (isPlainObject(json) && Array.isArray(json.data)) return json.data;
    if (isPlainObject(json) && Array.isArray(json[key])) return json[key];
    return [];
}

function minutesSince(dateStr) {
    if (!dateStr) return 0;
    const ms = new Date(dateStr).getTime();
    if (Number.isNaN(ms)) return 0;
    return Math.max(0, Math.floor((Date.now() - ms) / 60000));
}

export default function DealerTicker({
    accentColor = '#2D53D3',
    bgColor = 'transparent',
    fontSize = 18,
    borderColor = '#333',
    speed = 25,
    showBorder = true,
}) {
    const [dealers, setDealers] = useState([]);
    const [rotations, setRotations] = useState([]);
    const [promotions, setPromotions] = useState([]);
    const [announcements, setAnnouncements] = useState([]);
    const [tickerMessage, setTickerMessage] = useState('');

    const fetchAllData = useCallback(async (signal) => {
        try {
            const activeVenueId = getVenueId();
            if (!activeVenueId) return;
            const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
            const safeJson = (url) =>
                commanderFetch(url, fetchOpts)
                    .then(r => (r.ok ? r.json().catch(() => null) : null))
                    .catch(() => null);

            const [dRes, rRes, pRes, aRes, sRes] = await Promise.all([
                safeJson(`/api/commander/dealers?venue_id=${encodeURIComponent(activeVenueId)}`),
                safeJson(`/api/commander/dealers/rotations?venue_id=${encodeURIComponent(activeVenueId)}`),
                safeJson(`/api/commander/promotions?venue_id=${encodeURIComponent(activeVenueId)}`),
                safeJson(`/api/commander/announcements?venue_id=${encodeURIComponent(activeVenueId)}`),
                safeJson('/api/commander/settings'),
            ]);

            if (signal instanceof AbortSignal && signal.aborted) return;

            // Dealers
            const dealersArr = asArray(extractList(dRes, 'dealers'));
            setDealers(dealersArr.filter(d => d && d.is_active !== false));
            const rotationsArr = asArray(extractList(rRes, 'rotations'));
            setRotations(rotationsArr.filter(r => r && !r.ended_at));

            // Promotions - only active ones
            const promosArr = asArray(extractList(pRes, 'promotions'));
            const promos = promosArr.filter(
                p => p && p.is_active !== false && p.status !== 'ended' && p.status !== 'expired'
            );
            setPromotions(promos);

            // Announcements - only non-expired
            const now = new Date();
            const annsArr = asArray(extractList(aRes, 'announcements'));
            const anns = annsArr.filter(a => {
                if (!a) return false;
                if (!a.expires_at) return true;
                const exp = new Date(a.expires_at);
                return Number.isNaN(exp.getTime()) || exp > now;
            });
            setAnnouncements(anns);

            // Custom ticker message from settings
            const settingsPayload = apiData(sRes);
            const customMsg =
                isPlainObject(settingsPayload.desk_customization) &&
                typeof settingsPayload.desk_customization.tickerMessage === 'string'
                    ? settingsPayload.desk_customization.tickerMessage
                    : '';
            setTickerMessage(customMsg);
        } catch (err) {
            if (err?.name !== 'AbortError') {
                console.warn('[App] Handled exception:', err?.message || err);
            }
        }
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        fetchAllData(controller.signal);
        const poll = setInterval(() => fetchAllData(), 60000); // fallback - real-time sync handles instant updates
        return () => {
            controller.abort();
            clearInterval(poll);
        };
    }, [fetchAllData]);

    // Real-time sync - instant updates for dealer rotations, announcements, settings
    const [venueId] = useState(() => getVenueId());
    const handleSync = useCallback(() => {
        fetchAllData();
    }, [fetchAllData]);
    useCommanderSync(venueId, handleSync, { entities: ['dealers', 'settings', 'announcements'] });

    // Build ticker message parts
    const parts = [];

    // ── DEALER ROTATION INFO ──────────────────────────────────────
    // Dealers at tables
    const dealingParts = [];
    rotations.forEach(r => {
        const dealer = r.commander_dealers || dealers.find(d => d.id === r.dealer_id);
        const name = dealer?.display_name || dealer?.name || r.dealer_name || 'Dealer';
        const tableNum = r.commander_tables?.table_number || r.table_number || '?';
        const mins = minutesSince(r.started_at);
        const pushFlag = mins >= PUSH_THRESHOLD ? ' - PUSH' : mins >= 25 ? ' - DUE SOON' : '';
        dealingParts.push(`${name} -> T${tableNum} (${mins}m${pushFlag})`);
    });
    if (dealingParts.length > 0) {
        parts.push(`DEALING: ${dealingParts.join('  •  ')}`);
    }

    // Dealers on break
    const breakDealers = dealers.filter(d => d.current_status === 'on_break');
    if (breakDealers.length > 0) {
        const breakParts = breakDealers.map(d => {
            const name = d.display_name || d.name;
            const mins = d.break_started_at ? minutesSince(d.break_started_at) : 0;
            return `${name} (${mins}m)`;
        });
        parts.push(`BREAK: ${breakParts.join('  •  ')}`);
    }

    // Next push due
    if (rotations.length > 0) {
        const oldest = rotations.reduce((max, r) => {
            const mins = minutesSince(r.started_at);
            return mins > max.mins ? { mins, r } : max;
        }, { mins: 0, r: null });
        if (oldest.r && oldest.mins < PUSH_THRESHOLD) {
            const remaining = PUSH_THRESHOLD - oldest.mins;
            parts.push(`Next Push In ${remaining}m`);
        } else if (oldest.r) {
            parts.push('PUSH OVERDUE');
        }
    }

    // ── CLUB PROMOTIONS ───────────────────────────────────────────
    promotions.forEach(p => {
        const name = p.name || p.title || '';
        const amount = p.prize_value || p.prize_amount || p.jackpot_amount || 0;
        const type = p.promotion_type || p.type || 'promotion';
        const typeLabels = {
            high_hand: 'HIGH HAND',
            bad_beat: 'BAD BEAT JACKPOT',
            bad_beat_jackpot: 'BAD BEAT JACKPOT',
            splash_pot: 'SPLASH POT',
            bonus: 'BONUS',
            freeroll: 'FREEROLL',
            progressive: 'PROGRESSIVE',
            mystery_bounty: 'MYSTERY BOUNTY',
        };
        const label = typeLabels[type] || 'PROMO';
        if (amount > 0) {
            parts.push(`${label}: ${name} - $${Number(amount).toLocaleString()}`);
        } else if (name) {
            parts.push(`${label}: ${name}`);
        }
    });

    // ── CLUB ANNOUNCEMENTS ────────────────────────────────────────
    announcements.forEach(a => {
        const msg = a.message || a.title || a.content || '';
        if (!msg) return;
        const priority = a.priority || 'normal';
        const prefix = priority === 'urgent' ? 'URGENT:' : priority === 'high' ? 'NOTICE:' : 'ANNOUNCEMENT:';
        parts.push(`${prefix} ${msg}`);
    });

    // ── CUSTOM TICKER MESSAGE ─────────────────────────────────────
    if (tickerMessage) {
        parts.push(tickerMessage);
    }

    // If no data at all, don't render
    if (parts.length === 0) return null;

    const message = parts.join('   \u00A0\u00A0\u00A0•\u00A0\u00A0\u00A0   ');

    return (
        <>
            <div style={{
                padding: '16px 0',
                borderTop: showBorder ? `2px solid ${borderColor}55` : 'none',
                background: bgColor,
                overflow: 'hidden',
                position: 'relative',
                height: `${fontSize + 64}px`, // Increased fixed height to accommodate double lines
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
            }}>
                <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    animation: `dealerTickerScroll ${speed}s linear infinite`,
                    position: 'absolute',
                    top: 0,
                }}>
                    <span style={{
                        fontSize: `${fontSize}px`,
                        color: legibleText(accentColor),
                        fontWeight: 700,
                        letterSpacing: '0.5px',
                        paddingBottom: '120px',
                        whiteSpace: 'normal',
                        wordBreak: 'break-word',
                        textAlign: 'center',
                        width: '100%',
                        padding: '0 16px 120px 16px', // Replace paddingBottom
                    }}>{message}</span>
                    <span style={{
                        fontSize: `${fontSize}px`,
                        color: legibleText(accentColor),
                        fontWeight: 700,
                        letterSpacing: '0.5px',
                        whiteSpace: 'normal',
                        wordBreak: 'break-word',
                        textAlign: 'center',
                        width: '100%',
                        padding: '0 16px 120px 16px',
                    }}>{message}</span>
                </div>
            </div>
            <style dangerouslySetInnerHTML={{ __html: `
        @keyframes dealerTickerScroll {
          0% { transform: translateY(-50%); }
          100% { transform: translateY(0); }
        }
      ` }} />
        </>
    );
}
