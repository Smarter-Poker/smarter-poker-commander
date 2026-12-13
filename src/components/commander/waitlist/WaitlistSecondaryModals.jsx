/**
 * Lazy-Loaded Secondary Modals & Action Bar for /commander/waitlist/desk
 *
 * Extracted via next/dynamic({ ssr: false }) to keep /commander/waitlist/desk
 * comfortably below its First-Load JS performance budget while preserving
 * exact keyboard, customization, logo upload, and #SMARTERDESIGN contracts.
 */
import { useState, useEffect, useRef } from 'react';
import {
  Loader2, PhoneCall, Armchair, SkipForward, Trash2, X, Settings,
  Upload, Plus, Trash, GripVertical, CheckCircle, ArrowUp, ArrowDown,
  Clock, UserX, Volume2,
} from 'lucide-react';
import { lighten } from '../../../lib/commander/colorUtils';
import { titleCase } from '../../../lib/commander/formatters';
import { SMARTERDESIGN_WAITLIST_COLORS as SD_STD, applySmarterDesignWaitlistColors, isSmarterDesignWaitlistColors } from '../../../lib/commander/waitlistBoardPreset';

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
  onClose,
}) {
  return (
    <div onClick={onClose} style={overlayStyle}>
      <div onClick={(e) => e.stopPropagation()} style={{ ...modalStyle(c), maxWidth: '400px' }}>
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
          <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
            <button type="button" onClick={onClose} style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: '#132A42', color: '#F2F7FF', border: `1px solid ${c.borderColor}` }}>Cancel</button>
            <button type="button" disabled={busy} onClick={onSave} style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: c.accentColor, color: '#040D18', fontWeight: 800 }}>Save</button>
          </div>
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
}) {
  return (
    <div onClick={busy ? undefined : onClose} style={overlayStyle}>
      <div onClick={(e) => e.stopPropagation()} style={{ ...modalStyle(c), maxWidth: '400px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
          <h3 style={{ fontSize: '18px', fontWeight: 700, color: c.accentColor, margin: 0 }}>Add Game / Interest List</h3>
          <button type="button" disabled={busy} onClick={onClose} aria-label="Close Add Game Modal" style={modalCloseStyle(c)}><X size={16} /></button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div>
            <label style={{ fontSize: '13px', color: '#BDD0E2', marginBottom: '4px', display: 'block' }}>Game Type</label>
            <input
              disabled={busy}
              value={newGameType}
              onChange={(e) => setNewGameType(e.target.value)}
              placeholder="NLH, PLO, Etc."
              style={{ ...formInputStyle(c), textTransform: 'uppercase' }}
              autoFocus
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
          <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
            <button type="button" disabled={busy} onClick={onClose} style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: '#132A42', color: '#F2F7FF', border: `1px solid ${c.borderColor}` }}>Cancel</button>
            <button type="button" onClick={onSubmit} disabled={busy || !newGameType.trim() || !newGameStakes.trim()} style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: c.accentColor, color: '#040D18', fontWeight: 800, opacity: (!newGameType.trim() || !newGameStakes.trim()) ? 0.5 : 1 }}>Add Game</button>
          </div>
        </div>
      </div>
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
  const [newGame, setNewGame] = useState('');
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
    { id: 'games', label: 'Game Types' },
  ];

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
      <div style={{ background: '#0A1829', border: '1px solid #2A4560', borderRadius: '12px', width: '100%', maxWidth: '520px', maxHeight: '85vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} onClick={(e) => e.stopPropagation()}>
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

          {activeTab === 'games' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <p style={{ fontSize: '13px', color: '#9FB3C8', margin: 0 }}>
                Add Custom Game Types. If Empty, Games Auto-Detect From Your Active Tables.
              </p>
              {(draft.gameTypes || []).map((g, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <GripVertical size={16} color="#445E77" />
                  <span style={{ flex: 1, padding: '8px 12px', background: '#0F2236', border: '1px solid #2A4560', borderRadius: '6px', color: '#F2F7FF', fontSize: '14px' }}>{g}</span>
                  <button type="button" aria-label={`Remove ${g}`} onClick={() => {
                    const next = draft.gameTypes.filter((_, idx) => idx !== i);
                    update('gameTypes', next);
                  }} style={{ width: '32px', height: '32px', borderRadius: '6px', background: 'rgba(239,68,68,0.15)', border: '1px solid #EF4444', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#F87171' }}>
                    <Trash size={14} />
                  </button>
                </div>
              ))}
              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  type="text"
                  value={newGame}
                  onChange={(e) => setNewGame(e.target.value)}
                  placeholder="NLH $5/$10"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newGame.trim()) {
                      update('gameTypes', [...(draft.gameTypes || []), newGame.trim()]);
                      setNewGame('');
                    }
                  }}
                  style={{ flex: 1, padding: '8px 12px', background: '#0F2236', border: '1px solid #2A4560', borderRadius: '6px', color: '#F2F7FF', fontSize: '14px' }}
                />
                <button type="button" onClick={() => {
                  if (newGame.trim()) {
                    update('gameTypes', [...(draft.gameTypes || []), newGame.trim()]);
                    setNewGame('');
                  }
                }} style={{ padding: '8px 14px', background: '#1054AE', color: '#FFFFFF', borderRadius: '6px', border: 'none', fontWeight: 700, fontSize: '13px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <Plus size={14} /> Add
                </button>
              </div>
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
          onSubmit={() => submit(props.onAddGame)}
          onClose={props.onCloseAddGame}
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
