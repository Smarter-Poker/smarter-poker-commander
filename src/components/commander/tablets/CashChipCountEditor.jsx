import React, { useEffect, useId, useRef, useState } from 'react';
import { Coins, Loader2 } from 'lucide-react';
import { apiData, apiError, isPlainObject } from '../../../lib/commander/apiShape';
import { SatinButton } from '../shared/Satin';

const MAX_CASH_CHIPS = 2_000_000_000;

function chipCount(value) {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null;
    const count = Number(value);
    return Number.isSafeInteger(count) && count >= 0 && count <= MAX_CASH_CHIPS ? count : null;
}

function savedPlayer(result, player) {
    if (!isPlainObject(result) || result.success === false || result.error != null) {
        throw new Error(apiError(result, 'Could Not Save Chip Count'));
    }
    const saved = isPlainObject(result.data) ? apiData(result) : result;
    const count = chipCount(saved.current_chips);
    if (count === null) throw new Error('The Saved Chip Count Could Not Be Confirmed');
    for (const field of ['session_id', 'occupancy_id', 'member_id']) {
        if (player[field] != null && saved[field] != null && String(player[field]) !== String(saved[field])) {
            throw new Error('The Player Session Changed. Reopen The Player Menu.');
        }
    }
    return { ...saved, current_chips: count };
}

/**
 * onSave(count) must return the persisted player (or its API data envelope),
 * including current_chips. Rejections and error envelopes stay in the editor.
 * Session/occupancy/member keys isolate drafts and late replies when a seat changes.
 */
export default function CashChipCountEditor({ player = {}, ...props }) {
    const identity = JSON.stringify([player.session_id ?? null, player.occupancy_id ?? null, player.member_id ?? null]);
    return <CashChipCountForm key={identity} player={player} {...props} />;
}

function CashChipCountForm({ player, onSave, onSaved, disabled = false }) {
    const inputId = useId();
    const errorId = `${inputId}-error`;
    const incomingCount = chipCount(player.current_chips);
    const [currentCount, setCurrentCount] = useState(incomingCount);
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [savedMessage, setSavedMessage] = useState('');
    const submittingRef = useRef(false);
    const mountedRef = useRef(true);
    const hasIdentity = player.session_id != null || player.occupancy_id != null || player.member_id != null;
    const unavailable = disabled || !hasIdentity || typeof onSave !== 'function';

    useEffect(() => {
        setCurrentCount(incomingCount);
    }, [incomingCount]);

    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const beginEditing = () => {
        setDraft(currentCount === null ? '' : String(currentCount));
        setError('');
        setSavedMessage('');
        setEditing(true);
    };

    const submit = async (event) => {
        event.preventDefault();
        // React state may not have rendered between two submit events.
        if (submittingRef.current || unavailable) return;
        const count = chipCount(draft);
        if (count === null) {
            setError('Enter A Whole Chip Count From 0 To 2,000,000,000.');
            return;
        }
        submittingRef.current = true;
        setSaving(true);
        setError('');
        setSavedMessage('');
        try {
            const result = await onSave(count);
            const saved = savedPlayer(result, player);
            if (!mountedRef.current) return;
            setCurrentCount(saved.current_chips);
            setDraft(String(saved.current_chips));
            setEditing(false);
            setSavedMessage('Chip Count Saved');
            onSaved?.(saved);
        } catch (err) {
            if (mountedRef.current) setError(err?.message || 'Could Not Save Chip Count');
        } finally {
            submittingRef.current = false;
            if (mountedRef.current) setSaving(false);
        }
    };

    return (
        <div className="cmd-cash-chip-editor" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {currentCount !== null && (
                <p style={{ margin: 0, color: '#F2F7FF', fontSize: 13, fontVariantNumeric: 'tabular-nums' }}>
                    Current Chip Count: <strong>{currentCount.toLocaleString()} Chips</strong>
                </p>
            )}
            {editing ? (
                <form aria-label="Cash Chip Count" onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <label htmlFor={inputId} style={{ color: '#F2F7FF', fontSize: 14, fontWeight: 700 }}>Chip Count</label>
                    <input
                        id={inputId}
                        className="cmd-satin-input"
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={MAX_CASH_CHIPS}
                        step={1}
                        autoFocus
                        value={draft}
                        disabled={saving || unavailable}
                        aria-invalid={Boolean(error)}
                        aria-describedby={error ? errorId : undefined}
                        onChange={(event) => { setDraft(event.target.value); setError(''); }}
                        style={{ width: '100%', minHeight: 48, fontSize: 20, fontVariantNumeric: 'tabular-nums' }}
                    />
                    <div style={{ display: 'flex', gap: 8 }}>
                        <SatinButton type="submit" variant="primary" disabled={saving || unavailable} aria-busy={saving} style={{ flex: 1, minHeight: 44 }}>
                            {saving && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
                            {saving ? 'Saving...' : 'Save Chip Count'}
                        </SatinButton>
                        <SatinButton disabled={saving} onClick={() => { setEditing(false); setError(''); }} style={{ minHeight: 44 }}>
                            Cancel Edit
                        </SatinButton>
                    </div>
                </form>
            ) : (
                <SatinButton variant="secondary" disabled={unavailable} onClick={beginEditing} style={{ width: '100%', minHeight: 50, justifyContent: 'flex-start', padding: '14px 16px', gap: 10, fontSize: 15, fontWeight: 700 }}>
                    <Coins size={16} aria-hidden="true" />
                    {currentCount === null ? 'Add Chip Count' : 'Update Chip Count'}
                </SatinButton>
            )}
            {error && <p id={errorId} role="alert" style={{ margin: 0, color: '#F2F7FF', fontSize: 13 }}>{error}</p>}
            {savedMessage && <p role="status" style={{ margin: 0, color: '#F2F7FF', fontSize: 13 }}>{savedMessage}</p>}
        </div>
    );
}
