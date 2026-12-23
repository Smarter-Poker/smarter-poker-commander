/**
 * Feeder Order setting for the desk customization sheet.
 *
 * Two raised keys: Original Time (a player keeps the time they first sat in
 * this game today across seat changes, breaks and table moves) and Time At
 * This Table (the time restarts on a table change). The value is
 * desk_customization.feederOrder; the rule is src/lib/commander/feederOrder.js
 * and, in the database, commander_seat_time_after_move.
 *
 * Props: value (the room's desk customization value, anything unknown reads as
 * the default), onChange('original' | 'reseat'), disabled.
 */
import { History, TimerReset } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import InlineStyle from '../shared/InlineStyle';
import { FEEDER_ORDER_CHOICES, FEEDER_ORDER_RESEAT, readFeederOrder } from '../../../lib/commander/feederOrder';

export default function FeederOrderSetting({ value, onChange, disabled = false }) {
  const current = readFeederOrder({ feederOrder: value });
  return (
    <fieldset className="wl-forder" disabled={disabled}>
      <legend>Feeder List Order</legend>
      <div className="wl-forder-keys">
        {FEEDER_ORDER_CHOICES.map(choice => (
          <SatinButton key={choice.value} variant="card" pressed={current === choice.value} className="wl-forder-key"
            onClick={() => { if (current !== choice.value) onChange?.(choice.value); }}>
            <span className="wl-forder-icon" aria-hidden="true">
              {choice.value === FEEDER_ORDER_RESEAT ? <TimerReset size={18} /> : <History size={18} />}
            </span>
            <span className="wl-forder-text">
              <strong>{choice.label}</strong>
              <small>{choice.detail}</small>
            </span>
          </SatinButton>
        ))}
      </div>
      <InlineStyle css={`
        /* The words on a key that is not chosen follow the theme; the chosen key is cobalt with white words in both. */
        .wl-forder { --wfo-text:#f2f7ff; margin:0; padding:0; border:0; min-width:0; display:grid; gap:8px; }
        @media screen { html[data-sd-theme="light"] .wl-forder { --wfo-text:var(--sd-text, #0b1c2e); } }
        .wl-forder legend { padding:0; font-size:12px; font-weight:800; letter-spacing:.08em; text-transform:uppercase; color:var(--sd-silver, #bdd0e2); }
        .wl-forder-keys { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:8px; }
        .wl-forder-key.wl-forder-key { display:grid; grid-template-columns:36px minmax(0, 1fr); align-items:center; gap:10px; justify-content:start; text-align:left;
          width:100%; height:auto; min-height:64px; padding:10px 14px; }
        .wl-forder .wl-forder-key.wl-forder-key[aria-pressed="true"] { border-color:#8fc0ff; background-color:#1054ae; background-image:var(--sd-cobalt); box-shadow:var(--sd-key-depth), 0 0 16px #1672e666; }
        .wl-forder-icon { display:grid; place-items:center; width:36px; height:36px; border-radius:50%; color:#f2f7ff; border:1px solid #6e93b8; background-color:#0e2236; box-shadow:var(--sd-key-depth); }
        .wl-forder-text { display:grid; gap:2px; min-width:0; }
        .wl-forder-text strong { font-size:16px; font-weight:800; color:var(--wfo-text); }
        .wl-forder-key[aria-pressed="true"] strong { color:#f2f7ff; }
        .wl-forder-text small { font-size:12.5px; font-weight:650; line-height:1.35; color:var(--sd-silver, #bdd0e2); white-space:normal; }
        .wl-forder-key[aria-pressed="true"] small { color:#e6f1ff; }
      `} />
    </fieldset>
  );
}
