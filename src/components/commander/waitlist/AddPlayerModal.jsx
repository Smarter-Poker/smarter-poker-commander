/**
 * AddPlayerModal - Lazy-loaded Multi-Game Waitlist Signup Modal
 * Supports Walk-In, Call-In, Phone, App, and Table Change signups across multiple games/stakes.
 */
import { useState, useMemo, useId, useEffect, useRef } from 'react';
import { X, Check, UserPlus, PhoneCall, Smartphone, ArrowRightLeft, Footprints, Loader2 } from 'lucide-react';

import { isSamePlayer, normalizePlayerPhone } from '../../../lib/commander/playerIdentity';

import { choiceKey as gameKey, parseGameLabel, gameChoiceTitles, gameLabelFromParts } from '../../../lib/commander/waitlistGameChoices';

const SIGNUP_SOURCES = [
  { id: 'walk_in', label: 'Walk-In', icon: Footprints, hint: 'In-Room Arrival' },
  { id: 'call_in', label: 'Call-In', icon: PhoneCall },
  { id: 'phone', label: 'Phone', icon: PhoneCall, hint: 'Phone Call Signup' },
  { id: 'app', label: 'App', icon: Smartphone, hint: 'Mobile App Signup' },
  { id: 'table_change', label: 'Table Change', icon: ArrowRightLeft, hint: 'Seated Transfer Request' }
];

export default function AddPlayerModal({
  onSubmit,
  onClose,
  boardGames,
  excludedGameKeys,
  submittingRef,
  venueGameTypes = [],
  custom = {},
  entries = [],
  onOpenEntry,
  holdMinutes,
  defaultGame = '',
  deskFilter,
  defaultSource = 'walk_in',
  initialName = '',
  initialPhone = '',
}) {
  const [name, setName] = useState(() => String(initialName || ''));
  const [phone, setPhone] = useState(() => String(initialPhone || ''));
  const nameEditedRef = useRef(false);
  const phoneEditedRef = useRef(false);

  useEffect(() => {
    const nextName = String(initialName || '').trim();
    if (!nameEditedRef.current && nextName) {
      setName((prev) => prev || nextName);
    }
  }, [initialName]);

  useEffect(() => {
    const nextPhone = String(initialPhone || '').trim();
    if (!phoneEditedRef.current && nextPhone) {
      setPhone((prev) => prev || nextPhone);
    }
  }, [initialPhone]);
  const [signupMethod, setSignupMethod] = useState(defaultSource || 'walk_in');
  const [fromTable, setFromTable] = useState('');
  const [fromSeat, setFromSeat] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [outcomes, setOutcomes] = useState(null);
  const fieldId = useId();

  // Build deduplicated game+stakes options (always includes stakes, never bare "NLH")
  const gameOptions = useMemo(() => {
    const seen = new Map();
    const addOpt = (label) => {
      const clean = String(label || '').trim();
      const { gameType, stakes } = parseGameLabel(clean);
      if (!gameType || !stakes) return;
      const normKey = gameKey(clean);
      if (!excludedGameKeys.includes(normKey) && !seen.has(normKey)) seen.set(normKey, clean);
    };

    boardGames.forEach(addOpt);
    if (Array.isArray(venueGameTypes)) {
      venueGameTypes.forEach(gt => {
        if (gt && gt.is_active !== false) {
          const code = String(gt.short_code || gt.game_type || gt.name || '').trim().toUpperCase();
          const st = String(gt.stakes || '').trim();
          if (code && st) addOpt(gameLabelFromParts(code, st));
        }
      });
    }
    return Array.from(seen.values());
  }, [boardGames, excludedGameKeys, venueGameTypes]);

  const choiceTitles = useMemo(() => gameChoiceTitles(gameOptions, venueGameTypes), [gameOptions, venueGameTypes]);
  const [chosenGames, setSelectedGames] = useState(() => defaultGame ? [defaultGame] : gameOptions.slice(0, 1));
  const selectedGames = chosenGames.filter(label => gameOptions.includes(label));

  const toggleGame = (label) => {
    setSelectedGames(prev => {
      prev = prev.filter(game => gameOptions.includes(game));
      if (prev.includes(label)) {
        return prev.length > 1 ? prev.filter(g => g !== label) : prev;
      }
      return [...prev, label];
    });
  };

  const accent = custom.accentColor || '#1054AE';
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
  const availableKeys = new Set(gameOptions.map(gameKey));
  const retryableAttempts = outcomes?.filter(row => row.status === 'Failed' && availableKeys.has(gameKey(row.label))) || [];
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
    if (outcomes) return signup(retryableAttempts.map(row => row.label), retryableAttempts);
    return signup(possibleMatches.length ? unmatchedGames : selectedGames);
  };

  const inputStyle = {
    width: '100%',
    height: '40px',
    padding: '0 12px',
    background: '#0F2236',
    border: `1px solid ${border}`,
    borderRadius: '6px',
    color: text,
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
            <UserPlus size={18} color={accent} />
            <h3 style={{ fontSize: '17px', fontWeight: 700, color: accent, margin: 0 }}>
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

        {deskFilter}
        <form onSubmit={handleSubmit}>
          <fieldset disabled={submitting || Boolean(outcomes)} style={{ border: 0, margin: 0, padding: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div>
            <label htmlFor={fieldId + '-name'} style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: text, marginBottom: '4px' }}>
              Player Name *
            </label>
            <input id={fieldId + '-name'}
              type="text"
              value={name}
              onChange={e => { nameEditedRef.current = true; setName(e.target.value); }}
              placeholder="Enter Player Name"
              autoFocus
              required
              style={inputStyle}
            />
          </div>

          <div>
            <label htmlFor={fieldId + '-phone'} style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: text, marginBottom: '4px' }}>
              Phone Number <span style={{ color: '#9FB3C8', fontWeight: 400 }}>(For SMS Alerts)</span>
            </label>
            <input id={fieldId + '-phone'}
              type="tel"
              value={phone}
              onChange={e => { phoneEditedRef.current = true; setPhone(e.target.value); }}
              placeholder="(555) 123-4567"
              style={inputStyle}
            />
          </div>

          {/* Signup Source Selector */}
          <div>
            <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: text, marginBottom: '6px' }}>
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
                    aria-pressed={active}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px',
                      padding: '8px 6px', borderRadius: '6px', fontSize: '12px', fontWeight: 700,
                      cursor: 'pointer',
                      background: active ? accent : '#0F2236',
                      color: active ? '#040D18' : '#BDD0E2',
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
              border: '1px solid rgba(16, 84, 174,0.35)'
            }}>
              <div>
                <label htmlFor={fieldId + '-table'} style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#F2F7FF', marginBottom: '4px' }}>
                  Current Table
                </label>
                <input id={fieldId + '-table'}
                  type="number"
                  min="1"
                  value={fromTable}
                  onChange={e => setFromTable(e.target.value)}
                  placeholder="Table Number"
                  style={inputStyle}
                />
              </div>
              <div>
                <label htmlFor={fieldId + '-seat'} style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#F2F7FF', marginBottom: '4px' }}>
                  Current Seat
                </label>
                <input id={fieldId + '-seat'}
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
              <label style={{ fontSize: '13px', fontWeight: 600, color: text }}>
                Games &amp; Stakes ({selectedGames.length} Selected)
              </label>
              <span style={{ fontSize: '11px', color: '#9FB3C8' }}>
                Tap Multiple To Add All At Once
              </span>
            </div>
            {!gameOptions.length && <p role="status">No Games Yet</p>}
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
                      color: isOn ? '#040D18' : text,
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
            <label htmlFor={fieldId + '-notes'} style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: text, marginBottom: '4px' }}>
              Floor Notes <span style={{ color: '#9FB3C8', fontWeight: 400 }}>(Optional)</span>
            </label>
            <input id={fieldId + '-notes'}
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
                <div key={row.label}><strong>{choiceTitles.get(row.label) || row.label}</strong> · {row.status}{row.status === 'Failed' && row.error ? ` · ${row.error}` : ''}{row.status === 'Failed' && !availableKeys.has(gameKey(row.label)) && <> · <span>Unavailable</span></>}</div>
              ))}
            </div>
          )}
          {!outcomes && possibleMatches.length && !unmatchedGames.length ? null : outcomes && !retryableAttempts.length ? (
            <button type="button" className="wl-signup-submit" onClick={onClose}>Done</button>
          ) : (
            <button type="submit" className="wl-signup-submit" disabled={submitting || !name.trim() || (!outcomes && !selectedGames.length)}>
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
