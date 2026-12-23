/**
 * Feeder move alerts for the waitlist desk and floor screens.
 *
 * When a main seat opens and a feeder has a movable player, this names the
 * next player by time seated, the seat they leave and the table and seat they
 * are due. It draws the `move_alerts` the screen already holds from
 * GET /api/commander/games/must-move-status (one alert per open seat, never
 * more players than seats), so it adds no request and no timer. Staff make
 * every move: the key calls the screen's own move action (onReview).
 *
 * `textEnabled` (the room's Settings switch feeder_move_text_enabled, OFF by
 * default) adds a Text Player key. Staff press it; it posts to the existing
 * must-move notice route, which applies the room's switches, the SMS consent
 * and suppression rules and its own supervisor permission, and never texts the
 * same player twice for the same seat. No text is sent without that press.
 */
import { useState } from 'react';
import { ArrowRightLeft, MessageSquare } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';

export function feederAlertLine(alert) {
  if (!alert) return '';
  const seat = alert.suggested_seat != null ? ` Seat ${alert.suggested_seat}` : '';
  return `${alert.player_name || 'Player'}: Table ${alert.from_table} Seat ${alert.from_seat} To Table ${alert.to_table}${seat}`;
}

export const feederAlertKey = alert => [alert?.must_move_game_id, alert?.target_game_id, alert?.seat?.id ?? alert?.from_seat, alert?.suggested_seat].join(':');

/** The Text Player request for one alert: [url, body] for the existing must-move notice route. */
export function feederTextRequest(alert) {
  return [`/api/commander/games/${encodeURIComponent(alert.must_move_game_id)}/must-move-notify`, {
    source: 'feeder_alert',
    ...(alert.seat?.id ? { seat_id: alert.seat.id } : { seat_number: alert.from_seat }),
    destination_table: alert.to_table,
    ...(alert.suggested_seat != null ? { destination_seat: alert.suggested_seat } : {}),
  }];
}

/** What the key reads after a press, from the route's answer. */
export function feederTextOutcome(status, json) {
  if (status >= 200 && status < 300 && json?.success) {
    const data = json.data || {};
    if (data.sms_sent || data.already_notified) return { done: true, label: 'Texted' };
    return { done: true, label: data.reason || 'Not Sent' };
  }
  const message = typeof json?.error === 'string' ? json.error : json?.error?.message;
  return { done: false, label: message || 'Text Not Sent' };
}

export default function FeederMoveAlerts({ alerts, onReview, actionLabel = 'Move Player', busyKey = null, max = 3, textEnabled = false, send = commanderFetch }) {
  const [texts, setTexts] = useState({});
  const list = (Array.isArray(alerts) ? alerts : []).filter(alert => alert?.must_move_game_id && alert.target_game_id);
  if (!list.length) return null;
  const textPlayer = async (alert, key) => {
    if (texts[key]?.busy || texts[key]?.done) return;
    setTexts(prev => ({ ...prev, [key]: { busy: true, label: 'Sending...' } }));
    let outcome = { done: false, label: 'Text Not Sent' };
    try {
      const [url, body] = feederTextRequest(alert);
      const res = await send(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      outcome = feederTextOutcome(res.status, await res.json().catch(() => null));
    } catch { /* the key reads Text Not Sent and can be pressed again */ }
    setTexts(prev => ({ ...prev, [key]: outcome }));
  };
  return (
    <SatinPanel as="section" depth="raised" role="status" aria-live="polite" aria-label="Feeder Moves Ready" data-feeder-move-alerts="true"
      className="no-print" style={{ margin: '8px auto', maxWidth: 1600, width: 'calc(100% - 16px)', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      {list.slice(0, max).map(alert => {
        const key = feederAlertKey(alert);
        return (
          <SatinPanel key={key} as="div" depth="row" data-feeder-move={key}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, padding: '6px 8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0, flex: '1 1 220px' }}>
              <ArrowRightLeft size={18} color="#F2F7FF" aria-hidden="true" />
              <strong style={{ color: '#BDD0E2', fontSize: 13, fontWeight: 800 }}>Next To Move</strong>
              <span style={{ color: '#F2F7FF', fontSize: 15, fontWeight: 800 }}>{feederAlertLine(alert)}</span>
            </div>
            {textEnabled && (
              <SatinButton size="lg" variant="secondary" disabled={Boolean(texts[key]?.busy || texts[key]?.done)} onClick={() => textPlayer(alert, key)}
                aria-label={`Text ${alert.player_name || 'Player'} That A Seat Is Open`} style={{ gap: 6, padding: '0 14px', fontWeight: 800 }}>
                <MessageSquare size={16} aria-hidden="true" />
                {texts[key]?.label || 'Text Player'}
              </SatinButton>
            )}
            {onReview && (
              <SatinButton size="lg" variant="primary" disabled={busyKey === key} onClick={() => onReview(alert)}
                aria-label={`${actionLabel}: ${alert.player_name || 'Player'}`} style={{ gap: 6, padding: '0 14px', fontWeight: 800 }}>
                {busyKey === key ? 'Moving...' : actionLabel}
              </SatinButton>
            )}
          </SatinPanel>
        );
      })}
      {list.length > max && (
        <span style={{ color: '#BDD0E2', fontSize: 13, fontWeight: 700, padding: '0 8px' }}>{list.length - max} More Ready</span>
      )}
    </SatinPanel>
  );
}
