/**
 * AddPlayerModal - Lazy-loaded Multi-Game Waitlist Signup Modal
 * Supports Walk-In, Call-In, Phone, App, and Table Change signups across multiple games/stakes.
 */
import { useState, useMemo, useRef } from 'react';
import { X, Check, UserPlus, PhoneCall, Smartphone, ArrowRightLeft, Footprints, Loader2 } from 'lucide-react';

import { isSamePlayer, normalizePlayerPhone } from '../../../lib/commander/playerIdentity';

import { choiceKey as gameKey, parseGameLabel, gameChoiceTitles, gameLabelFromParts } from '../../../lib/commander/waitlistGameChoices';
import { legibleText } from '../../../lib/commander/sdBlue';

const SIGNUP_SOURCES = [
  { id: 'walk_in', label: 'Walk-In', icon: Footprints, hint: 'In-Room Arrival' },
  { id: 'call_in', label: 'Call-In', icon: PhoneCall },
  { id: 'phone', label: 'Phone', icon: PhoneCall, hint: 'Phone Call Signup' },
  { id: 'app', label: 'App', icon: Smartphone, hint: 'Mobile App Signup' },
  { id: 'table_change', label: 'Table Change', icon: ArrowRightLeft, hint: 'Seated Transfer Request' }
];

function extractTableGameLabel(table) {
  const games = Array.isArray(table?.commander_games) ? table.commander_games : [];
  const activeGame = games.find(g => g && g.status !== 'closed') || games[0];
  const gt = String(table?.game_type || table?.current_game_type || activeGame?.game_type || '').trim().toUpperCase();
  const st = String(table?.stakes || table?.current_stakes || activeGame?.stakes || '').trim();
  if (!gt) return null;
  return st ? gameLabelFromParts(gt, st) : null;
}

export default function AddPlayerModal({
  onSubmit,
  onClose,
  activeTables = [],
  venueGameTypes = [],
  custom = {},
  entries = [],
  onOpenEntry,
  holdMinutes,
  defaultGame = '',
  defaultSource = 'walk_in'
}) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [signupMethod, setSignupMethod] = useState(defaultSource || 'walk_in');
  const [fromTable, setFromTable] = useState('');
  const [fromSeat, setFromSeat] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [outcomes, setOutcomes] = useState(null);
  const submittingRef = useRef(false);

  // Build deduplicated game+stakes options (always includes stakes, never bare "NLH")
  const gameOptions = useMemo(() => {
    const seen = new Map();
    const addOpt = (label) => {
      const clean = String(label || '').trim();
      const { gameType, stakes } = parseGameLabel(clean);
      if (!gameType || !stakes) return;
      const normKey = gameKey(clean);
      if (!seen.has(normKey)) seen.set(normKey, clean);
    };

    if (defaultGame) addOpt(defaultGame);
    if (Array.isArray(custom.gameTypes)) {
      custom.gameTypes.forEach(addOpt);
    }
    for (const entry of entries) {
      if (entry?.game_type) addOpt(gameLabelFromParts(entry.game_type, entry.stakes));
    }
    if (Array.isArray(venueGameTypes)) {
      venueGameTypes.forEach(gt => {
        if (gt && gt.is_active !== false) {
          const code = String(gt.short_code || gt.game_type || gt.name || '').trim().toUpperCase();
          const st = String(gt.stakes || '').trim();
          if (code && st) addOpt(gameLabelFromParts(code, st));
        }
      });
    }
    if (Array.isArray(activeTables)) {
      activeTables.forEach(t => {
        const lbl = extractTableGameLabel(t);
        if (lbl) addOpt(lbl);
      });
    }
    if (seen.size === 0) {
      addOpt('NLH $1/$3');
      addOpt('NLH $2/$5');
      addOpt('PLO $1/$2');
    }
    return Array.from(seen.values());
  }, [activeTables, venueGameTypes, custom.gameTypes, defaultGame, entries]);

  const choiceTitles = useMemo(() => gameChoiceTitles(gameOptions, venueGameTypes), [gameOptions, venueGameTypes]);

  const initialSelected = useMemo(() => {
    if (defaultGame) return gameOptions.includes(defaultGame) ? [defaultGame] : [];
    return gameOptions.slice(0, 1);
  }, [defaultGame, gameOptions]);

  const [selectedGames, setSelectedGames] = useState(initialSelected);

  const toggleGame = (label) => {
    setSelectedGames(prev => {
      if (prev.includes(label)) {
        return prev.length > 1 ? prev.filter(g => g !== label) : prev;
      }
      return [...prev, label];
    });
  };

  const accent = custom.accentColor || '#2D53D3';
  const border = custom.borderColor || '#2A4560';
  const text = custom.textColor || '#F2F7FF';

  const possibleMatches = entries.filter(row => {
    if (!selectedGames.some(label => gameKey(label) === gameKey(gameLabelFromParts(row.game_type, row.stakes)))) return false;
    if (!['waiting', 'called'].includes(row.status)) return false;
    const digits = normalizePlayerPhone(phone);
    return isSamePlayer({ player_name: name, player_phone: phone }, row) ||
      (digits.length >= 10 && digits === normalizePlayerPhone(row.player_phone));
  });
  const matchedKeys = new Set(possibleMatches.map(row => gameKey(gameLabelFromParts(row.game_type, row.stakes))));
  const unmatchedGames = selectedGames.filter(label => !matchedKeys.has(gameKey(label)));
  const failedAttempts = outcomes?.filter(row => row.status === 'Failed') || [];
  const signup = async (labels, attempts) => {
    if (submittingRef.current || !name.trim() || !labels.length) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      let combinedNotes = notes.trim();
      if (signupMethod === 'table_change' && fromTable.trim()) {
        const tcPrefix = fromSeat.trim() ? `[TC:T${fromTable.trim()} S${fromSeat.trim()}]` : `[TC:T${fromTable.trim()}]`;
        combinedNotes = [tcPrefix, combinedNotes].filter(Boolean).join(' ');
      }
      const requests = attempts || labels.map(label => ({ label, id: crypto.randomUUID() }));
      const results = await onSubmit({
        player_name: name.trim(), phone: phone.trim(), signup_method: signupMethod,
        notes: combinedNotes || null, partial: Boolean(outcomes) || labels.length !== selectedGames.length,
      }, requests);
      setOutcomes(prior => {
        const previous = prior || selectedGames.filter(label => !labels.includes(label)).map(label => ({ label, status: 'Already Listed' }));
        return [...previous.filter(row => !labels.includes(row.label)), ...results];
      });
    } finally {
      setSubmitting(false);
      submittingRef.current = false;
    }
  };

  const handleSubmit = e => {
    e.preventDefault();
    if (outcomes) return signup(failedAttempts.map(row => row.label), failedAttempts);
    return signup(possibleMatches.length ? unmatchedGames : selectedGames);
  };

  const inputStyle = {
    width: '100%',
    height: '40px',
    padding: '0 12px',
    background: '#0F2236',
    border: `1px solid ${border}`,
    borderRadius: '6px',
    color: legibleText(text),
    fontSize: '14px',
    outline: 'none',
    boxSizing: 'border-box'
  };

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 55, background: 'rgba(4,13,24,0.85)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px'
      }}
      onClick={submitting ? undefined : onClose}
    >
      <div
        role="dialog"
        aria-label="Add Player To Waitlist"
        style={{
          background: '#0A1829', border: `1px solid ${border}`, borderRadius: '12px',
          width: '100%', maxWidth: '500px', maxHeight: '90vh', overflowY: 'auto', padding: '20px'
        }}
        onClick={e => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <UserPlus size={18} color={legibleText(accent)} />
            <h3 style={{ fontSize: '17px', fontWeight: 700, color: legibleText(accent), margin: 0 }}>
              Add Player To Waitlist
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close Modal"
            style={{
              width: '32px', height: '32px', borderRadius: '6px', background: '#132A42',
              border: `1px solid ${border}`, display: 'flex', alignItems: 'center',
              justifyContent: 'center', cursor: 'pointer', color: '#BDD0E2'
            }}
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <fieldset disabled={submitting || Boolean(outcomes)} style={{ border: 0, margin: 0, padding: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div>
            <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: legibleText(text), marginBottom: '4px' }}>
              Player Name *
            </label>
            <input
              type="text"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="Enter Player Name"
              autoFocus
              required
              style={inputStyle}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: legibleText(text), marginBottom: '4px' }}>
              Phone Number <span style={{ color: '#9FB3C8', fontWeight: 400 }}>(For SMS Alerts)</span>
            </label>
            <input
              type="tel"
              value={phone}
              onChange={e => setPhone(e.target.value)}
              placeholder="(555) 123-4567"
              style={inputStyle}
            />
          </div>

          {/* Signup Source Selector */}
          <div>
            <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: legibleText(text), marginBottom: '6px' }}>
              Signup Source
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(90px, 1fr))', gap: '6px' }}>
              {SIGNUP_SOURCES.map(src => {
                const Icon = src.icon;
                const active = signupMethod === src.id;
                return (
                  <button
                    key={src.id}
                    type="button"
                    onClick={() => setSignupMethod(src.id)}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px',
                      padding: '8px 6px', borderRadius: '6px', fontSize: '12px', fontWeight: 700,
                      cursor: 'pointer',
                      background: active ? accent : '#0F2236',
                      color: legibleText(active ? '#040D18' : '#BDD0E2'),
                      border: `1px solid ${active ? accent : border}`
                    }}
                  >
                    <Icon size={13} />
                    {src.label}
                  </button>
                );
              })}
            </div>
          </div>

          {['phone', 'call_in'].includes(signupMethod) && holdMinutes && (
            <small>Arrival Hold · {holdMinutes} Min From Signup</small>
          )}
          {/* Current Table / Seat if Table Change */}
          {signupMethod === 'table_change' && (
            <div style={{
              display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px',
              padding: '10px', borderRadius: '8px', background: '#0F2236',
              border: '1px solid rgba(45,83,211,0.35)'
            }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#F2F7FF', marginBottom: '4px' }}>
                  Current Table
                </label>
                <input
                  type="number"
                  min="1"
                  value={fromTable}
                  onChange={e => setFromTable(e.target.value)}
                  placeholder="Table Number"
                  style={inputStyle}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#F2F7FF', marginBottom: '4px' }}>
                  Current Seat
                </label>
                <input
                  type="number"
                  min="1"
                  max="10"
                  value={fromSeat}
                  onChange={e => setFromSeat(e.target.value)}
                  placeholder="Seat Number"
                  style={inputStyle}
                />
              </div>
            </div>
          )}

          {/* Multi-Game Selection */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
              <label style={{ fontSize: '13px', fontWeight: 600, color: legibleText(text) }}>
                Games &amp; Stakes ({selectedGames.length} Selected)
              </label>
              <span style={{ fontSize: '11px', color: '#9FB3C8' }}>
                Tap Multiple To Add All At Once
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {gameOptions.map(g => {
                const isOn = selectedGames.includes(g);
                return (
                  <button
                    key={choiceTitles.get(g)}
                    type="button"
                    onClick={() => toggleGame(g)}
                    aria-pressed={isOn}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: '5px',
                      padding: '8px 12px', borderRadius: '6px', fontSize: '13px', fontWeight: 700,
                      cursor: 'pointer',
                      background: isOn ? accent : '#0F2236',
                      color: legibleText(isOn ? '#040D18' : text),
                      border: `1px solid ${isOn ? accent : border}`
                    }}
                  >
                    {isOn && <Check size={13} />}
                    {choiceTitles.get(g)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Notes */}
          <div>
            <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: legibleText(text), marginBottom: '4px' }}>
              Floor Notes <span style={{ color: '#9FB3C8', fontWeight: 400 }}>(Optional)</span>
            </label>
            <input
              type="text"
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="Seat Preference Or VIP Note"
              style={inputStyle}
            />
          </div>

          </fieldset>

          {!outcomes && possibleMatches.length > 0 && (
            <div className="wl-signup-result" aria-label="Possible Matches">
              <strong>Possible Same-Game Match</strong>
              {possibleMatches.map(row => (
                <button type="button" key={row.id} disabled={submitting} onClick={() => onOpenEntry(row)}>
                  Open {row.player_name} · {row.game_type} {row.stakes}{row.player_phone ? ` · •••• ${String(row.player_phone).replace(/\D/g, '').slice(-4)}` : ''}
                </button>
              ))}
              <button type="button" disabled={submitting || !name.trim()} onClick={() => signup(selectedGames)}>
                Add As Different Player
              </button>
            </div>
          )}
          {outcomes && (
            <div role="status" className="wl-signup-result">
              {outcomes.map(row => (
                <div key={row.label}><strong>{choiceTitles.get(row.label) || row.label}</strong> · {row.status}{row.status === 'Failed' && row.error ? ` · ${row.error}` : ''}</div>
              ))}
            </div>
          )}
          {!outcomes && possibleMatches.length && !unmatchedGames.length ? null : outcomes && !failedAttempts.length ? (
            <button type="button" className="wl-signup-submit" onClick={onClose}>Done</button>
          ) : (
            <button type="submit" className="wl-signup-submit" disabled={!name.trim() || !selectedGames.length || submitting}>
              {submitting && <Loader2 size={16} className="animate-spin" />}
              {submitting ? 'Adding Player...' : outcomes ? 'Retry Failed Lists' : possibleMatches.length ? 'Add To Other Selected Lists' :
                selectedGames.length > 1 ? `Add To ${selectedGames.length} Waitlists` : 'Add To Waitlist'}
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
