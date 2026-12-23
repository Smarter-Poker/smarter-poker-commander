/**
 * Lazy-Loaded Secondary Modals & Action Bar for /commander/waitlist/desk
 *
 * Extracted via next/dynamic({ ssr: false }) to keep /commander/waitlist/desk
 * comfortably below its First-Load JS performance budget while preserving
 * exact keyboard, customization, logo upload, and #SMARTERDESIGN contracts.
 */
import { useState, useEffect, useRef, useMemo } from 'react';
import {
  Loader2, PhoneCall, Armchair, SkipForward, Trash2, X, Settings,
  Upload, Trash, CheckCircle, ArrowUp, ArrowDown,
  Clock, UserX, Volume2, Combine, Crown,
} from 'lucide-react';
import { isEnterableStaffPin, STAFF_PIN_ENTRY_MAX } from '../../../lib/commander/staffPinRules';
import { lighten } from '../../../lib/commander/colorUtils';
import { titleCase } from '../../../lib/commander/formatters';
import { SMARTERDESIGN_WAITLIST_COLORS as SD_STD, applySmarterDesignWaitlistColors, isSmarterDesignWaitlistColors } from '../../../lib/commander/waitlistBoardPreset';
import { choiceKey, gameChoiceTitles, gameLabelFromParts, waitlistGameKey } from '../../../lib/commander/waitlistGameChoices';
import { likelySameGame } from '../../../lib/commander/waitlistGameMatch';
import { SatinButton } from '../shared/Satin';
import InlineStyle from '../shared/InlineStyle';
import { MERGE_ROLE_CHOICES, chosenMergeRoles, mergeRoleTitle } from '../../../lib/commander/waitlistMergeRoles';
import FeederOrderSetting from './FeederOrderSetting';

function makeBtn(c) {
  return {
    display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 14px',
    background: `linear-gradient(180deg, ${lighten(c.cardBgColor, 10)} 0%, ${c.cardBgColor} 12%, ${c.cardBgColor} 88%, #040C18 100%)`,
    border: `2px solid ${c.accentColor}`, borderRadius: '6px', color: c.accentColor,
    fontSize: '14px', fontWeight: 700, cursor: 'pointer',
    boxShadow: `var(--sd-key-depth), 0 2px 8px ${c.accentColor}33`,
    textTransform: 'uppercase', letterSpacing: '0.4px',
  };
}

function makeActionBtn(c) {
  return {
    display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '7px 11px',
    borderRadius: '6px', border: `1px solid ${c.borderColor}`, fontSize: '13px',
    fontWeight: 700, cursor: 'pointer',
    background: '#132A42', color: '#F2F7FF',
  };
}

function makeActionBtnGreen() {
  return {
    display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '7px 11px',
    borderRadius: '6px', border: '1px solid #1054AE', fontSize: '13px',
    fontWeight: 700, cursor: 'pointer',
    background: 'rgba(16, 84, 174,0.2)', color: '#F2F7FF',
  };
}

function makeActionBtnRed() {
  return {
    display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '7px 11px',
    borderRadius: '6px', border: '1px solid #EF4444', fontSize: '13px',
    fontWeight: 700, cursor: 'pointer',
    background: 'rgba(239,68,68,0.16)', color: '#F87171',
  };
}

const overlayStyle = {
  position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(4,13,24,0.85)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px',
};

function modalStyle(c) {
  return {
    background: '#0A1829', border: `1px solid ${c.borderColor}`, borderRadius: '10px',
    width: '100%', maxWidth: '420px', padding: '20px',
  };
}

function modalCloseStyle(c) {
  return {
    width: '30px', height: '30px', borderRadius: '6px', background: '#132A42',
    border: `1px solid ${c.borderColor}`, display: 'flex', alignItems: 'center',
    justifyContent: 'center', cursor: 'pointer', color: '#BDD0E2',
  };
}

function formInputStyle(c) {
  return {
    width: '100%', height: '40px', padding: '0 10px', background: '#0F2236',
    border: `1px solid ${c.borderColor}`, borderRadius: '6px', color: '#F2F7FF',
    fontSize: '14px', outline: 'none', boxSizing: 'border-box',
  };
}

// Edit Game, Add Game and Desk Settings size their keys by padding (39 to 43px, and 30 to 32px close keys). On a
// phone every key in these windows takes the 44px touch height the satin keys use (styles/commander-satin-primitives.css).
const MERGE_ROLE_CSS = `
  .wl-mrole { --wmr-on-text:#F2F7FF; --wmr-off-text:#F2F7FF; --wmr-on-line:#4C8FE6; --wmr-off-line:#2A4560; --wmr-head:#F2F7FF; --wmr-note:#BDD0E2;
    --wmr-on-face:linear-gradient(180deg, #2A74D6 0%, #1054AE 14%, #1054AE 86%, #0A3A7C 100%);
    --wmr-off-face:linear-gradient(180deg, #1B3653 0%, #0F2236 14%, #0F2236 86%, #06101C 100%); }
  @media screen {
    html[data-sd-theme="light"] .wl-mrole { --wmr-on-text:#ffffff; --wmr-off-text:var(--sd-text, #0b1c2e); --wmr-off-line:var(--sd-line, #8ea7c0);
      --wmr-head:var(--sd-text, #0b1c2e); --wmr-note:var(--sd-silver, #334d68); --wmr-off-face:var(--sd-control); }
  }
`;

const GAME_SHEET_CSS = `
  @media (max-width: 639px) {
    .wl-game-sheet button { min-height:44px; min-width:44px; }
  }
`;

export function WaitlistPlayerActionBar({
  entry,
  entries,
  entryIdx,
  isCheckedIn,
  isCalled,
  custom: c,
  actionLock,
  callLoading,
  canMoveUp,
  canMoveDown,
  onCheckIn,
  onCall,
  onHoldExtend,
  onSeat,
  onPass,
  onAnnouncePa,
  onReorder,
  onNoShow,
  onRemove,
}) {
  return (
    <div style={{
      display: 'flex', padding: '8px 10px', gap: '6px',
      background: '#0A1829', borderBottom: `2px solid ${c.borderColor}`,
      flexWrap: 'wrap',
    }}>
      {!isCheckedIn && (
        <button
          type="button"
          disabled={actionLock === entry.id}
          onClick={(e) => { e.stopPropagation(); onCheckIn(entry); }}
          style={makeActionBtnGreen()}
        >
          <CheckCircle size={14} /> Mark Arrived
        </button>
      )}
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onCall(entry); }}
        disabled={callLoading === entry.id || actionLock === entry.id}
        style={makeActionBtn(c)}
      >
        {callLoading === entry.id ? <Loader2 size={14} className="animate-spin" /> : <PhoneCall size={14} />}
        {isCalled ? 'Re-Call SMS' : 'Call SMS'}
      </button>
      {isCalled && (
        <button
          type="button"
          disabled={actionLock === entry.id}
          onClick={(e) => { e.stopPropagation(); onHoldExtend(entry, 5); }}
          style={makeActionBtn(c)}
        >
          <Clock size={14} /> Hold +5m
        </button>
      )}
      <button
        type="button"
        disabled={actionLock === entry.id}
        onClick={(e) => { e.stopPropagation(); onSeat(entry); }}
        style={makeActionBtnGreen()}
      >
        <Armchair size={14} /> Seat Player
      </button>
      <button
        type="button"
        disabled={actionLock === entry.id}
        onClick={(e) => { e.stopPropagation(); onPass(entry); }}
        style={makeActionBtn(c)}
      >
        <SkipForward size={14} /> Pass
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onAnnouncePa(entry, titleCase(entry.player_name));
        }}
        style={{ ...makeActionBtn(c), borderColor: '#1054AE', color: '#F2F7FF' }}
      >
        <Volume2 size={14} /> Announce PA
      </button>
      <button
        type="button"
        disabled={actionLock === entry.id || !canMoveUp}
        onClick={(e) => { e.stopPropagation(); onReorder(entry, 'up', entries); }}
        aria-label="Move Up"
        style={{ ...makeActionBtn(c), padding: '7px 10px', opacity: !canMoveUp ? 0.4 : 1 }}
      >
        <ArrowUp size={14} /> Move Up
      </button>
      <button
        type="button"
        disabled={actionLock === entry.id || !canMoveDown}
        onClick={(e) => { e.stopPropagation(); onReorder(entry, 'down', entries); }}
        aria-label="Move Down"
        style={{ ...makeActionBtn(c), padding: '7px 10px', opacity: !canMoveDown ? 0.4 : 1 }}
      >
        <ArrowDown size={14} /> Move Down
      </button>
      {isCalled && (
        <button
          type="button"
          disabled={actionLock === entry.id}
          onClick={(e) => { e.stopPropagation(); onNoShow(entry); }}
          style={makeActionBtnRed()}
        >
          <UserX size={14} /> No-Show
        </button>
      )}
      <button
        type="button"
        disabled={actionLock === entry.id}
        onClick={(e) => { e.stopPropagation(); onRemove(entry); }}
        aria-label="Remove Player"
        style={makeActionBtnRed()}
      >
        <Trash2 size={14} /> Remove
      </button>
    </div>
  );
}

export function WaitlistEditGameModal({
  busy,
  editGame,
  setEditGame,
  custom: c,
  onSave,
  onRemove,
  onMerge,
  onClose,
}) {
  return (
    <div onClick={onClose} style={overlayStyle}>
      <div onClick={(e) => e.stopPropagation()} className="wl-game-sheet" style={{ ...modalStyle(c), maxWidth: '400px' }}>
        <InlineStyle css={GAME_SHEET_CSS} />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
          <h3 style={{ fontSize: '18px', fontWeight: 700, color: c.accentColor, margin: 0 }}>Edit Game</h3>
          <button type="button" onClick={onClose} aria-label="Close Edit Game Modal" style={modalCloseStyle(c)}><X size={16} /></button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div>
            <label style={{ fontSize: '13px', color: '#BDD0E2', marginBottom: '4px', display: 'block' }}>Game Type</label>
            <input
              value={editGame.gameType}
              onChange={(e) => setEditGame((prev) => ({ ...prev, gameType: e.target.value }))}
              placeholder="NLH, PLO, Etc."
              style={{ ...formInputStyle(c), textTransform: 'uppercase' }}
              autoFocus
            />
          </div>
          <div>
            <label style={{ fontSize: '13px', color: '#BDD0E2', marginBottom: '4px', display: 'block' }}>Stakes</label>
            <input
              value={editGame.stakes}
              onChange={(e) => setEditGame((prev) => ({ ...prev, stakes: e.target.value }))}
              placeholder="$1/$3, $2/$5, Etc."
              style={formInputStyle(c)}
            />
          </div>
          {editGame.running && (
            <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.4, color: '#BDD0E2' }}>
              This Game Is Running. The New Name Goes To Its Tables, Its Tablets And Everyone Waiting, Together.
            </p>
          )}
          <div>
            <label style={{ fontSize: '13px', color: '#BDD0E2', marginBottom: '4px', display: 'block' }}>Staff PIN</label>
            <input
              type="password" inputMode="numeric" autoComplete="off" maxLength={STAFF_PIN_ENTRY_MAX}
              aria-label="Staff PIN"
              value={editGame.pin || ''}
              onChange={(e) => setEditGame((prev) => ({ ...prev, pin: e.target.value }))}
              style={formInputStyle(c)}
            />
          </div>
          <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
            <button type="button" onClick={onClose} style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: '#132A42', color: '#F2F7FF', border: `1px solid ${c.borderColor}` }}>Cancel</button>
            <button type="button" disabled={busy || !isEnterableStaffPin(editGame.pin || '')} onClick={onSave} style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: c.accentColor, color: '#040D18', fontWeight: 800 }}>Save</button>
          </div>
          {onMerge && (editGame.canMerge || editGame.canSetMain) && (
            <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
              {editGame.canMerge && (
                <button type="button" onClick={() => onMerge(editGame.oldLabel, 'merge')}
                  style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: '#132A42', color: '#F2F7FF', border: `1px solid ${c.borderColor}` }}>
                  <Combine size={15} /> Merge Game
                </button>
              )}
              {editGame.canSetMain && (
                <button type="button" onClick={() => onMerge(editGame.oldLabel, 'main')}
                  style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: '#132A42', color: '#F2F7FF', border: `1px solid ${c.borderColor}` }}>
                  <Crown size={15} /> Main Game
                </button>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={() => onRemove(editGame.oldLabel)}
            style={{ ...makeBtn(c), width: '100%', justifyContent: 'center', background: 'rgba(239,68,68,0.15)', border: '1px solid #EF4444', color: '#F87171', fontWeight: 700, marginTop: '6px' }}
          >
            <Trash size={15} /> Remove This Game
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The room's own games, as Add Game offers them: active catalog games that
 * have a code and stakes, once each, under the name the room gave them.
 */
export function addGameCatalog(venueGameTypes) {
  const seen = new Set();
  const games = [];
  for (const game of Array.isArray(venueGameTypes) ? venueGameTypes : []) {
    const gameType = String(game?.short_code || '').trim().toUpperCase();
    const stakes = String(game?.stakes || '').trim();
    if (!gameType || !stakes || game.is_active === false) continue;
    const key = waitlistGameKey(gameType, stakes);
    if (seen.has(key)) continue;
    seen.add(key);
    games.push({ key, gameType, stakes, label: gameLabelFromParts(gameType, stakes) });
  }
  const titles = gameChoiceTitles(games.map(game => game.label), Array.isArray(venueGameTypes) ? venueGameTypes : []);
  return games.map(game => ({ ...game, title: (titles.get(game.label) || game.label).replace('::', ' ').trim() }));
}

const boardLine = column => {
  if (!column) return 'Not On The Board';
  const tables = Array.isArray(column.tables) ? column.tables : [];
  return tables.length ? 'Running At ' + tables.map(number => 'T' + number).join(' · ') : 'Interest List On The Board';
};

/**
 * Add Game / Interest List.
 *
 * 2026-12-22: a list typed by hand ("PL 2/5/10") beside the running game it
 * was meant for ("PLO2510 2/5") is how one game became two columns. When the
 * desk passes the room's game list (`venueGameTypes`) the room's games are
 * offered first and choosing one fills the exact code and stakes; typing is
 * the "Other Game" fallback. With `boardColumns` a typed entry that is
 * probably a game already on the board, or in the game list, is named before
 * it is added. Without either prop the form is the free-typed one it was.
 */
export function WaitlistAddGameModal({
  busy,
  newGameType,
  setNewGameType,
  newGameStakes,
  setNewGameStakes,
  newGameTable,
  setNewGameTable,
  custom: c,
  onSubmit,
  onClose,
  venueGameTypes,
  boardColumns,
}) {
  const [pin, setPin] = useState('');
  const [other, setOther] = useState(false);
  const operation = useRef(null);
  const typeInput = useRef(null);
  const catalog = useMemo(() => addGameCatalog(venueGameTypes), [venueGameTypes]);
  const typedKey = waitlistGameKey(newGameType, newGameStakes);
  const typed = Boolean(newGameType.trim() || newGameStakes.trim());
  const picked = typed ? catalog.find(game => game.key === typedKey) || null : null;
  const offersCatalog = catalog.length > 0;
  const showFields = !offersCatalog || other || (typed && !picked);
  const onBoard = useMemo(() => {
    const columns = new Map();
    for (const column of Array.isArray(boardColumns) ? boardColumns : []) {
      if (column?.label) columns.set(choiceKey(column.label), column);
    }
    return columns;
  }, [boardColumns]);
  const same = useMemo(() => likelySameGame(newGameType, newGameStakes, boardColumns, venueGameTypes),
    [newGameType, newGameStakes, boardColumns, venueGameTypes]);
  // The room's spelling is the one to keep: a catalog pick is never swapped for a hand-typed list.
  const canUse = Boolean(same) && !picked;
  useEffect(() => { if (other) typeInput.current?.focus(); }, [other]);

  const choose = game => {
    setOther(false);
    setNewGameType(game.gameType);
    setNewGameStakes(game.stakes);
  };
  const chooseOther = () => {
    if (picked) { setNewGameType(''); setNewGameStakes(''); }
    setOther(true);
  };
  const adoptSame = () => {
    setNewGameType(same.gameType);
    setNewGameStakes(same.stakes);
    setOther(!catalog.some(game => game.key === waitlistGameKey(same.gameType, same.stakes)));
  };
  const submit = () => {
    const signature = JSON.stringify([newGameType.trim().toUpperCase(), newGameStakes.trim(), newGameTable.trim()]);
    if (operation.current?.signature !== signature) operation.current = { signature, id: crypto.randomUUID() };
    onSubmit(pin, operation.current.id);
  };
  return (
    <div onClick={busy ? undefined : onClose} style={overlayStyle}>
      <div onClick={(e) => e.stopPropagation()} className="wl-game-sheet wl-addgame" style={{ ...modalStyle(c), maxWidth: offersCatalog ? '440px' : '400px', maxHeight: 'calc(100dvh - 32px)', overflowY: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
          <h3 style={{ fontSize: '18px', fontWeight: 700, color: c.accentColor, margin: 0 }}>Add Game / Interest List</h3>
          <button type="button" disabled={busy} onClick={onClose} aria-label="Close Add Game Modal" style={modalCloseStyle(c)}><X size={16} /></button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {offersCatalog && (
            <fieldset className="wl-addgame-group" disabled={busy}>
              <legend>Room Games</legend>
              <div className="wl-addgame-list">
                {catalog.map(game => (
                  <SatinButton key={game.key} variant="card" pressed={picked?.key === game.key && !other}
                    className="wl-addgame-choice" onClick={() => choose(game)}>
                    <strong>{game.title}</strong>
                    <span>{boardLine(onBoard.get(game.key))}</span>
                  </SatinButton>
                ))}
                <SatinButton variant="card" pressed={showFields} className="wl-addgame-choice" onClick={chooseOther}>
                  <strong>Other Game</strong>
                  <span>Type A Game That Is Not In The Room List</span>
                </SatinButton>
              </div>
            </fieldset>
          )}
          {showFields && (
            <>
              <div>
                <label style={{ fontSize: '13px', color: '#BDD0E2', marginBottom: '4px', display: 'block' }}>Game Type</label>
                <input
                  ref={typeInput}
                  disabled={busy}
                  value={newGameType}
                  onChange={(e) => setNewGameType(e.target.value)}
                  placeholder="NLH, PLO, Etc."
                  style={{ ...formInputStyle(c), textTransform: 'uppercase' }}
                  autoFocus={!offersCatalog}
                />
              </div>
              <div>
                <label style={{ fontSize: '13px', color: '#BDD0E2', marginBottom: '4px', display: 'block' }}>Stakes</label>
                <input
                  disabled={busy}
                  value={newGameStakes}
                  onChange={(e) => setNewGameStakes(e.target.value)}
                  placeholder="$1/$3, $2/$5, Etc."
                  style={formInputStyle(c)}
                />
              </div>
            </>
          )}
          {same && (
            <div role="status" className="wl-addgame-same">
              <p>{same.message}. {picked ? 'Opening This Leaves Two Lists For One Game Until They Are Merged.' : 'Adding This Makes A Second List For The Same Game.'}</p>
              {canUse && <SatinButton variant="primary" disabled={busy} className="wl-addgame-use" onClick={adoptSame}>Use {same.title}</SatinButton>}
            </div>
          )}
          <div>
            <label style={{ fontSize: '13px', color: '#BDD0E2', marginBottom: '4px', display: 'block' }}>Table Number (Optional)</label>
            <input
              disabled={busy}
              value={newGameTable}
              onChange={(e) => setNewGameTable(e.target.value)}
              placeholder="Table Number"
              type="number"
              min="1"
              style={formInputStyle(c)}
            />
          </div>
          <label style={{ fontSize: '13px', color: '#BDD0E2' }}>
            Staff PIN
            <input disabled={busy} type="password" inputMode="numeric" autoComplete="off" maxLength={STAFF_PIN_ENTRY_MAX}
              value={pin} onChange={event => setPin(event.target.value.replace(/\D/g, ''))} style={formInputStyle(c)} />
          </label>
          <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
            <button type="button" disabled={busy} onClick={onClose} style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: '#132A42', color: '#F2F7FF', border: `1px solid ${c.borderColor}` }}>Cancel</button>
            <button type="button" onClick={submit} disabled={busy || !newGameType.trim() || !newGameStakes.trim() || !isEnterableStaffPin(pin)} style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: c.accentColor, color: '#040D18', fontWeight: 800, opacity: (!newGameType.trim() || !newGameStakes.trim()) ? 0.5 : 1 }}>Add Game</button>
          </div>
        </div>
      </div>
      <InlineStyle css={GAME_SHEET_CSS + `
        .wl-addgame-group { margin:0; padding:0; border:0; min-width:0; display:grid; gap:8px; }
        .wl-addgame-group legend { padding:0; font-size:12px; font-weight:800; letter-spacing:.08em; text-transform:uppercase; color:var(--sd-silver, #bdd0e2); }
        .wl-addgame-list { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px; max-height:min(40dvh, 300px); overflow-y:auto; padding:2px; }
        .wl-addgame-choice.wl-addgame-choice { display:grid; gap:2px; align-content:center; justify-items:start; justify-content:start; text-align:left; width:100%; height:auto; min-height:60px; padding:9px 12px; }
        /* The chosen key is cobalt with white words in both themes; the extra class outranks the light theme's frost face for card keys. */
        .wl-addgame .wl-addgame-choice.wl-addgame-choice[aria-pressed="true"] { border-color:#8fc0ff; background-color:#1054ae; background-image:var(--sd-cobalt); box-shadow:var(--sd-key-depth), 0 0 16px #1672e666; }
        .wl-addgame-choice strong { font-size:16px; font-weight:800; line-height:1.15; color:var(--sd-text, #f2f7ff); overflow-wrap:anywhere; }
        .wl-addgame-choice span { font-size:12px; font-weight:650; line-height:1.25; color:var(--sd-silver, #bdd0e2); }
        .wl-addgame-choice[aria-pressed="true"] :is(strong, span) { color:#ffffff; }
        .wl-addgame-same { display:grid; gap:10px; padding:12px 14px; border:1px solid var(--sd-blue, #1054ae); border-radius:10px; background-color:var(--sd-surface-inset, #040d18); box-shadow:var(--sd-field-depth); }
        .wl-addgame-same p { margin:0; font-size:13.5px; font-weight:700; line-height:1.4; color:var(--sd-text, #f2f7ff); }
        .wl-addgame-use.wl-addgame-use { width:100%; height:auto; min-height:44px; white-space:normal; }
        @media (max-width: 380px) { .wl-addgame-list { grid-template-columns:minmax(0, 1fr); } }
      `} />
    </div>
  );
}

export function WaitlistDeskSettingsModal({
  busy,
  custom,
  defaultCustom,
  onSave,
  onClose,
  onUpdate,
  onUploadLogo,
  renderColorPicker,
}) {
  const snapshotRef = useRef({ ...defaultCustom, ...custom });
  const [draft, setDraft] = useState({ ...defaultCustom, ...custom });
  const [activeTab, setActiveTab] = useState('colors');
  const [uploading, setUploading] = useState(false);
  const [toast, setToast] = useState(null);
  const logoInputRef = useRef(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const handleCancel = () => {
    onUpdate(snapshotRef.current);
    onClose();
  };

  const update = (field, value) => {
    const next = { ...draft, [field]: value };
    setDraft(next);
    onUpdate(next);
  };

  const handleLogoFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setToast({ type: 'error', text: 'File Too Large. Maximum 5MB.' });
      return;
    }
    setUploading(true);
    try {
      const result = await onUploadLogo(file);
      if (result?.ok && result?.url) {
        update('logoUrl', result.url);
        setToast({ type: 'success', text: 'Club Logo Uploaded' });
      } else {
        setToast({ type: 'error', text: result?.error || 'Upload Failed' });
      }
    } catch (err) {
      console.warn('Logo upload error:', err);
      setToast({ type: 'error', text: 'Upload Failed' });
    } finally {
      setUploading(false);
      if (logoInputRef.current) logoInputRef.current.value = '';
    }
  };

  const tabs = [
    { id: 'colors', label: 'Colors' },
    { id: 'branding', label: 'Logo & Branding' },
    { id: 'permissions', label: 'Merge Games' },
  ];

  // Who may sign Merge Game, Set Main Game and Undo Merge with their PIN. Saved with the
  // rest of this dialog (desk_customization.mergeRoles); the server reads the same list.
  const mergeRolesOn = chosenMergeRoles(draft);
  const toggleMergeRole = (role) => update('mergeRoles', MERGE_ROLE_CHOICES
    .filter(choice => (choice === role ? !mergeRolesOn.includes(choice) : mergeRolesOn.includes(choice))));
  // The faces are variables (MERGE_ROLE_CSS): the approved dark values, and in the light theme a light key for a
  // role that is off. Written as fixed dark colours, the light theme darkened the words and left the key dark.
  const roleKey = (on, locked) => ({
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', width: '100%',
    padding: '12px 14px', borderRadius: '8px', fontSize: '14px', fontWeight: 700, color: on ? 'var(--wmr-on-text)' : 'var(--wmr-off-text)',
    cursor: locked ? 'default' : 'pointer', textAlign: 'left',
    backgroundImage: on ? 'var(--wmr-on-face)' : 'var(--wmr-off-face)',
    border: on ? '1px solid var(--wmr-on-line)' : '1px solid var(--wmr-off-line)',
    boxShadow: 'var(--sd-key-depth, inset 0 1px 0 rgba(255,255,255,0.14), 0 2px 6px rgba(0,0,0,0.5))',
    opacity: locked ? 0.85 : 1,
  });

  const colorFields = [
    { key: 'headerColor', label: 'Column Header' },
    { key: 'accentColor', label: 'Accent' },
    { key: 'bgColor', label: 'Background' },
    { key: 'cardBgColor', label: 'Bar Background' },
    { key: 'textColor', label: 'Player Text' },
    { key: 'borderColor', label: 'Borders' },
  ];

  return (
    <div style={overlayStyle} onClick={handleCancel}>
      <div className="wl-game-sheet" style={{ background: '#0A1829', border: '1px solid #2A4560', borderRadius: '12px', width: '100%', maxWidth: '520px', maxHeight: '85vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
        <InlineStyle css={GAME_SHEET_CSS} />
        {/* Header */}
        <div style={{ padding: '16px 20px', borderBottom: '1px solid #2A4560', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <Settings size={20} color="#F2F7FF" />
            <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#F2F7FF' }}>Desk Customization</h3>
          </div>
          <button type="button" onClick={handleCancel} aria-label="Close Settings" style={{ width: '32px', height: '32px', borderRadius: '6px', background: '#132A42', border: '1px solid #2A4560', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#BDD0E2' }}>
            <X size={16} />
          </button>
        </div>

        {/* Tabs */}
        <div style={{ display: 'flex', borderBottom: '1px solid #2A4560', background: '#040D18' }}>
          {tabs.map((t) => (
            <button key={t.id} type="button" onClick={() => setActiveTab(t.id)}
              style={{
                flex: 1, padding: '10px 8px', background: 'transparent', border: 'none',
                borderBottom: activeTab === t.id ? '2px solid #1054AE' : '2px solid transparent',
                color: activeTab === t.id ? '#F2F7FF' : '#9FB3C8', fontSize: '13px',
                fontWeight: 600, cursor: 'pointer',
              }}>
              {t.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '20px' }}>
          {activeTab === 'colors' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* 2026-12-11 (lane 2): one click sets the six board colours to the
                  SmarterDesign standard; logo, ticker, game types and font size are kept.
                  The desk behind this dialog previews it live; Save keeps it. */}
              <button type="button" data-testid="sd-standard-preset" aria-pressed={isSmarterDesignWaitlistColors(draft)} onClick={() => {
                const next = applySmarterDesignWaitlistColors(draft);
                setDraft(next);
                onUpdate(next);
                setToast({ type: 'success', text: 'SmarterDesign Standard Applied. Press Save To Keep It.' });
              }} style={{ padding: '10px 12px', background: '#0D192E', border: '1px solid #1054AE', borderRadius: '8px', color: '#F2F7FF', fontSize: '13px', fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '12px', textAlign: 'left' }}>
                <span aria-hidden="true" style={{ display: 'inline-flex', flexDirection: 'column', width: '64px', height: '40px', borderRadius: '4px', overflow: 'hidden', border: `1px solid ${SD_STD.borderColor}`, background: SD_STD.bgColor, flexShrink: 0 }}>
                  <span style={{ height: '10px', background: SD_STD.headerColor }} />
                  <span style={{ margin: '4px', height: '8px', borderRadius: '2px', background: SD_STD.cardBgColor, borderLeft: `3px solid ${SD_STD.accentColor}` }} />
                  <span style={{ margin: '0 4px', height: '3px', width: '60%', background: SD_STD.textColor }} />
                </span>
                <span>
                  <span style={{ display: 'block' }}>{isSmarterDesignWaitlistColors(draft) ? 'SmarterDesign Standard In Use' : 'Use SmarterDesign Standard'}</span>
                  <span style={{ display: 'block', fontSize: '12px', fontWeight: 500, color: '#BDD0E2' }}>Ink, Cobalt And Silver. Changes Colors Only.</span>
                </span>
              </button>
              {colorFields.map((cf) => (
                <div key={cf.key}>
                  <p style={{ margin: '0 0 2px', fontSize: '14px', fontWeight: 600, color: '#BDD0E2' }}>{cf.label}</p>
                  {renderColorPicker(cf.label, draft[cf.key], (hex) => update(cf.key, hex))}
                </div>
              ))}
              <button type="button" onClick={() => {
                // Reset ONLY colors — preserve gameTypes, logoUrl, tickerMessage, and playerFontSize
                const resetDraft = {
                  ...draft,
                  headerColor: defaultCustom.headerColor,
                  accentColor: defaultCustom.accentColor,
                  bgColor: defaultCustom.bgColor,
                  cardBgColor: defaultCustom.cardBgColor,
                  textColor: defaultCustom.textColor,
                  borderColor: defaultCustom.borderColor,
                };
                setDraft(resetDraft);
                onUpdate(resetDraft);
              }} style={{ marginTop: '8px', padding: '8px 16px', background: '#132A42', border: '1px solid #2A4560', borderRadius: '6px', color: '#BDD0E2', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}>
                Reset Colors To Defaults
              </button>
            </div>
          )}

          {activeTab === 'branding' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, color: '#BDD0E2', marginBottom: '8px' }}>Club Logo</label>
                <input type="file" ref={logoInputRef} accept="image/*" onChange={handleLogoFileChange} style={{ display: 'none' }} />
                <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                  <button
                    type="button"
                    onClick={() => logoInputRef.current?.click()}
                    disabled={uploading}
                    style={{
                      display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 20px',
                      background: '#0F2236', border: '2px solid #1054AE',
                      borderRadius: '8px', color: '#F2F7FF', fontSize: '14px', fontWeight: 700,
                      cursor: uploading ? 'wait' : 'pointer', opacity: uploading ? 0.6 : 1,
                    }}
                  >
                    {uploading ? <Loader2 size={18} className="animate-spin" /> : <Upload size={18} />}
                    {uploading ? 'Uploading...' : 'Upload Logo'}
                  </button>
                  {draft.logoUrl && (
                    <button type="button" onClick={() => update('logoUrl', '')} style={{ padding: '8px 12px', background: 'rgba(239,68,68,0.15)', border: '1px solid #EF4444', borderRadius: '6px', color: '#F87171', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
                      Remove
                    </button>
                  )}
                </div>
                {draft.logoUrl && (
                  <div style={{ marginTop: '12px', padding: '16px', background: '#040D18', borderRadius: '8px', border: '1px solid #2A4560', textAlign: 'center' }}>
                    <img src={draft.logoUrl} alt="Logo Preview" style={{ maxHeight: '80px', maxWidth: '240px', objectFit: 'contain' }} onError={(e) => { e.target.style.display = 'none'; }} />
                  </div>
                )}
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, color: '#BDD0E2', marginBottom: '8px' }}>Ticker Message</label>
                <input
                  type="text"
                  value={draft.tickerMessage}
                  onChange={(e) => update('tickerMessage', e.target.value)}
                  placeholder="Download The Smarter Poker App For Live Waitlist Updates"
                  style={{ width: '100%', padding: '10px 12px', background: '#0F2236', border: '1px solid #2A4560', borderRadius: '6px', color: '#F2F7FF', fontSize: '14px', boxSizing: 'border-box' }}
                />
              </div>
            </div>
          )}

          {activeTab === 'permissions' && (
            <div data-testid="merge-roles-settings" className="wl-mrole" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <InlineStyle css={MERGE_ROLE_CSS} />
              <div>
                <div style={{ fontSize: '14px', fontWeight: 700, color: 'var(--wmr-head)' }}>Who May Merge Games</div>
                <div style={{ fontSize: '12px', color: 'var(--wmr-note)', marginTop: '4px' }}>
                  These Roles May Sign Merge Game, Set Main Game And Undo Merge With Their PIN
                </div>
              </div>
              <button type="button" disabled aria-pressed="true" style={roleKey(true, true)}>
                <span>Owner And Manager</span>
                <span style={{ fontSize: '12px', fontWeight: 600 }}>Always</span>
              </button>
              {MERGE_ROLE_CHOICES.map((role) => {
                const on = mergeRolesOn.includes(role);
                return (
                  <button key={role} type="button" aria-pressed={on} data-testid={`merge-role-${role}`}
                    onClick={() => toggleMergeRole(role)} style={roleKey(on, false)}>
                    <span>{mergeRoleTitle(role)}</span>
                    <span style={{ fontSize: '12px', fontWeight: 600 }}>{on ? 'Allowed' : 'Not Allowed'}</span>
                  </button>
                );
              })}
              <FeederOrderSetting value={draft.feederOrder} onChange={(value) => update('feederOrder', value)} />
            </div>
          )}

        </div>

        {/* Footer */}
        <div style={{ padding: '16px 20px', borderTop: '1px solid #2A4560', display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
          <button type="button" onClick={handleCancel} style={{ padding: '10px 20px', background: '#132A42', border: '1px solid #2A4560', borderRadius: '6px', color: '#BDD0E2', fontSize: '14px', fontWeight: 600, cursor: 'pointer' }}>
            Cancel
          </button>
          <button type="button" disabled={busy || uploading} onClick={() => onSave(draft)} style={{ padding: '10px 24px', background: '#1054AE', border: 'none', borderRadius: '6px', color: '#FFFFFF', fontSize: '14px', fontWeight: 700, cursor: 'pointer' }}>
            Save Settings
          </button>
        </div>
      </div>

      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#0C55C0' : '#EF4444',
          color: '#FFFFFF', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.45)',
          display: 'flex', alignItems: 'center', gap: 8, maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss Toast" style={{
            background: 'none', border: 'none', color: '#FFFFFF',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
          }}>×</button>
        </div>
      )}
    </div>
  );
}

export default function WaitlistSecondaryModals(props) {
  if (props.section === 'playerActions') {
    return (
      <WaitlistPlayerActionBar
        entry={props.entry}
        entries={props.entries}
        entryIdx={props.entryIdx}
        isCheckedIn={props.isCheckedIn}
        isCalled={props.isCalled}
        custom={props.custom}
        actionLock={props.actionLock}
        callLoading={props.callLoading}
        canMoveUp={props.canMoveUp}
        canMoveDown={props.canMoveDown}
        onCheckIn={props.onCheckIn}
        onCall={props.onCall}
        onHoldExtend={props.onHoldExtend}
        onSeat={props.onSeat}
        onPass={props.onPass}
        onAnnouncePa={props.onAnnouncePa}
        onReorder={props.onReorder}
        onNoShow={props.onNoShow}
        onRemove={props.onRemove}
      />
    );
  }

  return <WaitlistDeskForms {...props} />;
}

function WaitlistDeskForms(props) {
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  async function submit(action) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try { await action(); }
    finally { submitting.current = false; setBusy(false); }
  }
  return (
    <>
      {props.editGame && (
        <WaitlistEditGameModal
          busy={busy}
          editGame={props.editGame}
          setEditGame={props.setEditGame}
          custom={props.custom}
          onSave={() => submit(props.onRenameGame)}
          onRemove={props.onRemoveGame}
          onMerge={props.onMergeGame}
          onClose={props.onCloseEditGame}
        />
      )}
      {props.showAddGame && (
        <WaitlistAddGameModal
          busy={busy}
          newGameType={props.newGameType}
          setNewGameType={props.setNewGameType}
          newGameStakes={props.newGameStakes}
          setNewGameStakes={props.setNewGameStakes}
          newGameTable={props.newGameTable}
          setNewGameTable={props.setNewGameTable}
          custom={props.custom}
          onSubmit={(pin, requestId) => submit(() => props.onAddGame(pin, requestId))}
          onClose={props.onCloseAddGame}
          venueGameTypes={props.venueGameTypes}
          boardColumns={props.boardColumns}
        />
      )}
      {props.showSettings && (
        <WaitlistDeskSettingsModal
          busy={busy}
          custom={props.custom}
          defaultCustom={props.defaultCustom}
          onSave={draft => submit(() => props.onSaveSettings(draft))}
          onClose={props.onCloseSettings}
          onUpdate={props.onUpdateCustom}
          onUploadLogo={props.onUploadLogo}
          renderColorPicker={props.renderColorPicker}
        />
      )}
    </>
  );
}
