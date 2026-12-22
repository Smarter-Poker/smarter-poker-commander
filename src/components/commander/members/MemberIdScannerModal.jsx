/**
 * MEMBER ID - PLUGGED-IN SCANNER OR BY HAND (2026-12-22)
 *
 * The window a member's page opens for "Scan / Update ID" when the computer
 * has no camera, and the window the camera capture hands over to for "Use USB
 * ID Scanner" and "Enter By Hand". Before this window existed the member page
 * had neither a scanner box nor a by-hand form, so on a camera-less desk
 * computer every button on the camera capture led nowhere
 * (src/lib/commander/memberIdScannerEntry.js records the three causes).
 *
 * - The scanner box holds the keyboard focus when the window opens, so a
 *   USB / Bluetooth ID scanner that types the licence barcode is read without
 *   a click. What it reads fills the boxes below for staff to check.
 * - The same boxes are the by-hand form.
 * - "Check For A Camera Again" really looks for a camera and says what it
 *   found; a camera plugged in while the window is open is noticed by itself.
 * - Nothing fails silently: every refusal is written in the window.
 *
 * No ID image is made here, so nothing touches this device's storage.
 * NO EMOJIS - Lucide icons only.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Camera, Check, Keyboard, Loader2, ScanLine, ShieldCheck, X } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { SatinInput, SatinSelect, SatinTextarea } from '../shared/SatinForms';
import {
  MEMBER_ID_TYPE_OPTIONS,
  SCANNER_BURST_SETTLE_MS,
  buildMemberIdDetailsPatch,
  readIdScannerPayload,
} from '../../../lib/commander/memberIdScannerEntry';

const EMPTY_FORM = { id_type: 'drivers_license', id_number: '', id_state: '', id_expiry: '', date_of_birth: '' };

export default function MemberIdScannerModal({
  isOpen,
  onClose,
  onSave,
  onCheckCamera,
  onUseCamera,
  cameraAvailable = false,
  openedBecauseNoCamera = false,
  currentIdType = '',
  hasIdNumberOnFile = false,
  memberName = '',
}) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [notice, setNotice] = useState(null); // { tone: 'ok' | 'warn' | 'error', text }
  const [saving, setSaving] = useState(false);
  const [checkingCamera, setCheckingCamera] = useState(false);
  const [scannerHasFocus, setScannerHasFocus] = useState(false);

  const scannerRef = useRef(null);
  const burstTimerRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (burstTimerRef.current) clearTimeout(burstTimerRef.current);
    };
  }, []);

  // A fresh window every time it opens, with the scanner box holding focus.
  useEffect(() => {
    if (!isOpen) return undefined;
    setForm({ ...EMPTY_FORM, id_type: currentIdType || EMPTY_FORM.id_type });
    setNotice(null);
    setSaving(false);
    setCheckingCamera(false);
    const t = setTimeout(() => {
      // Focus only. Never clear here: a scan that lands in the first moments
      // after the window opens must not be thrown away.
      if (scannerRef.current) scannerRef.current.focus();
    }, 60);
    return () => clearTimeout(t);
  }, [isOpen, currentIdType]);

  const applyScan = useCallback((raw) => {
    const result = readIdScannerPayload(raw);
    if (scannerRef.current) scannerRef.current.value = '';
    if (!result.ok) {
      setNotice({ tone: 'error', text: result.error });
      return;
    }
    setForm((prev) => ({ ...prev, ...result.fields }));
    setNotice({
      tone: 'ok',
      text: result.name
        ? `Details Filled In From The ID Of ${result.name}. Check Them, Then Save.`
        : 'Details Filled In From The ID. Check Them, Then Save.',
    });
  }, []);

  // A scanner types the whole barcode in one burst; read it once it pauses.
  const handleScannerInput = useCallback((value) => {
    if (burstTimerRef.current) {
      clearTimeout(burstTimerRef.current);
      burstTimerRef.current = null;
    }
    if (!value) return;
    burstTimerRef.current = setTimeout(() => {
      burstTimerRef.current = null;
      const current = scannerRef.current ? scannerRef.current.value : value;
      if (current && current.trim()) applyScan(current);
    }, SCANNER_BURST_SETTLE_MS);
  }, [applyScan]);

  const setField = (key) => (e) => {
    const value = e?.target?.value ?? '';
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSave = useCallback(async () => {
    if (saving) return;
    const built = buildMemberIdDetailsPatch(form);
    if (!built.ok) {
      setNotice({ tone: 'error', text: built.error });
      return;
    }
    const keys = Object.keys(built.patch);
    if (keys.length === 1 && keys[0] === 'id_type' && built.patch.id_type === (currentIdType || '')) {
      setNotice({ tone: 'error', text: 'Scan The ID Or Fill In At Least One Detail Before Saving.' });
      return;
    }
    if (typeof onSave !== 'function') {
      setNotice({ tone: 'error', text: 'Saving Is Not Available On This Screen. Reload The Page And Try Again.' });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const outcome = await onSave(built.patch);
      if (!mountedRef.current) return;
      if (!outcome || outcome.ok !== true) {
        setNotice({ tone: 'error', text: outcome?.error || 'The ID Details Could Not Be Saved. Try Again.' });
      }
    } catch (err) {
      if (mountedRef.current) {
        setNotice({ tone: 'error', text: err?.message || 'The ID Details Could Not Be Saved. Try Again.' });
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [saving, form, currentIdType, onSave]);

  const handleCheckCamera = useCallback(async () => {
    if (checkingCamera) return;
    if (typeof onCheckCamera !== 'function') {
      setNotice({ tone: 'error', text: 'This Browser Cannot Look For A Camera. Use The ID Scanner Or Enter The Details By Hand.' });
      return;
    }
    setCheckingCamera(true);
    try {
      const count = await onCheckCamera();
      if (!mountedRef.current) return;
      if (count === null || count === undefined) {
        setNotice({ tone: 'warn', text: 'This Browser Could Not Say Whether A Camera Is Connected. Use The ID Scanner Or Enter The Details By Hand.' });
      } else if (count > 0) {
        setNotice({ tone: 'ok', text: 'Camera Found. Choose Use Camera To Photograph The ID.' });
      } else {
        setNotice({ tone: 'warn', text: 'Still No Camera Found On This Computer. Plug One In, Or Use The ID Scanner Or The Boxes Below.' });
      }
    } catch (err) {
      if (mountedRef.current) {
        setNotice({ tone: 'error', text: err?.message || 'Could Not Look For A Camera. Use The ID Scanner Or Enter The Details By Hand.' });
      }
    } finally {
      if (mountedRef.current) setCheckingCamera(false);
    }
  }, [checkingCamera, onCheckCamera]);

  if (!isOpen) return null;

  const noticeColor = notice?.tone === 'error' ? '#EF4444' : '#DCE8F5';

  return (
    <SatinDialog
      id="member-id-scanner-entry"
      open
      onDismiss={saving ? undefined : onClose}
      disableEscape={saving}
      labelledBy="member-id-scanner-title"
      sheetClassName="p-0 max-w-lg w-full"
    >
      <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[#294763]">
        <div className="flex items-center gap-3 min-w-0">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#0C55C0]/20 border border-[#1054AE]/50 shrink-0">
            <ScanLine className="w-5 h-5 text-[#F2F7FF]" />
          </span>
          <div className="min-w-0">
            <h2 id="member-id-scanner-title" className="text-base font-bold text-[#F2F7FF]">Scan Or Enter ID</h2>
            <p className="text-xs text-[#9FB3C8] truncate">
              {memberName ? `For ${memberName}` : 'Plugged-In ID Scanner Or By Hand'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          aria-label="Close"
          className="p-2 rounded-lg hover:bg-[#132A42] disabled:opacity-50"
        >
          <X className="w-5 h-5 text-[#BDD0E2]" />
        </button>
      </div>

      <div className="px-5 py-4 space-y-4">
        {openedBecauseNoCamera && !cameraAvailable && (
          <div
            data-testid="member-id-no-camera-note"
            className="p-3 rounded-lg bg-[#132A42] border border-[#445E77] flex flex-wrap items-center justify-between gap-2"
          >
            <p className="text-xs text-[#BDD0E2] min-w-0">
              No Camera Is Connected To This Computer, So The ID Scanner And By-Hand Entry Are Open Instead.
            </p>
            <SatinButton
              size="sm"
              variant="secondary"
              data-testid="member-id-check-camera"
              disabled={checkingCamera || saving}
              onClick={handleCheckCamera}
              className="text-xs shrink-0"
            >
              {checkingCamera ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
              {checkingCamera ? 'Looking For A Camera...' : 'Check For A Camera Again'}
            </SatinButton>
          </div>
        )}

        {cameraAvailable && typeof onUseCamera === 'function' && (
          <div className="p-3 rounded-lg bg-[#0C55C0]/10 border border-[#1054AE]/40 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-[#BDD0E2] min-w-0">A Camera Is Connected. It Can Photograph The Front And Back Of The ID.</p>
            <SatinButton
              size="sm"
              variant="primary"
              data-testid="member-id-use-camera"
              disabled={saving}
              onClick={onUseCamera}
              className="text-xs shrink-0"
            >
              <Camera className="w-3.5 h-3.5" /> Use Camera
            </SatinButton>
          </div>
        )}

        <section className="p-3 rounded-lg bg-[#0A1829] border border-[#1054AE]/60 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ScanLine className="w-4 h-4 text-[#F2F7FF]" />
              <h3 className="text-sm font-semibold text-[#F2F7FF]">Use Plugged-In ID Scanner</h3>
            </div>
            <span
              data-testid="member-id-scanner-state"
              className="text-[11px] font-semibold"
              style={{ color: scannerHasFocus ? '#FFFFFF' : '#BDD0E2' }}
            >
              {scannerHasFocus ? 'Ready - Scan The ID Now' : 'Click The Box To Scan'}
            </span>
          </div>
          <p className="text-xs text-[#BDD0E2]">
            Scan The Barcode On The Back Of The ID With The USB Or Bluetooth Scanner. The Details Fill In Below.
          </p>
          <SatinTextarea
            ref={scannerRef}
            rows={2}
            data-testid="member-id-scanner-input"
            aria-label="ID Scanner Input"
            placeholder="Waiting For The ID Scanner..."
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            disabled={saving}
            onChange={(e) => handleScannerInput(e.target.value)}
            onFocus={() => setScannerHasFocus(true)}
            onBlur={() => setScannerHasFocus(false)}
            className="w-full text-xs font-mono resize-none"
          />
        </section>

        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-[#F2F7FF]" />
            <h3 className="text-sm font-semibold text-[#F2F7FF]">ID Details</h3>
            <span className="text-[11px] text-[#9FB3C8]">Filled By The Scanner Or Typed By Hand</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-[#BDD0E2] space-y-1">
              <span>ID Type</span>
              <SatinSelect data-testid="member-id-type" value={form.id_type} onChange={setField('id_type')} disabled={saving} className="w-full">
                {MEMBER_ID_TYPE_OPTIONS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </SatinSelect>
            </label>
            <label className="block text-xs text-[#BDD0E2] space-y-1">
              <span>ID Number</span>
              <SatinInput
                data-testid="member-id-number"
                value={form.id_number}
                onChange={setField('id_number')}
                disabled={saving}
                autoComplete="off"
                spellCheck={false}
                maxLength={64}
                placeholder={hasIdNumberOnFile ? 'Already On File' : 'Number On The ID'}
                className="w-full"
              />
            </label>
            <label className="block text-xs text-[#BDD0E2] space-y-1">
              <span>State</span>
              <SatinInput
                data-testid="member-id-state"
                value={form.id_state}
                onChange={setField('id_state')}
                disabled={saving}
                autoComplete="off"
                maxLength={3}
                placeholder="IL"
                className="w-full uppercase"
              />
            </label>
            <label className="block text-xs text-[#BDD0E2] space-y-1">
              <span>Expiry Date</span>
              <SatinInput data-testid="member-id-expiry" type="date" value={form.id_expiry} onChange={setField('id_expiry')} disabled={saving} className="w-full" />
            </label>
            <label className="block text-xs text-[#BDD0E2] space-y-1 sm:col-span-2">
              <span>Date Of Birth</span>
              <SatinInput data-testid="member-id-dob" type="date" value={form.date_of_birth} onChange={setField('date_of_birth')} disabled={saving} className="w-full" />
            </label>
          </div>
        </section>

        {notice && (
          <div
            role={notice.tone === 'error' ? 'alert' : 'status'}
            data-testid="member-id-scanner-notice"
            data-tone={notice.tone}
            className="p-3 rounded-lg border flex items-start gap-2"
            style={{ borderColor: `${noticeColor}66`, background: `${noticeColor}1A` }}
          >
            {notice.tone === 'ok'
              ? <Check className="w-4 h-4 flex-shrink-0 mt-0.5" style={{ color: noticeColor }} />
              : <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" style={{ color: noticeColor }} />}
            <p className="text-xs text-[#F2F7FF]">{notice.text}</p>
          </div>
        )}

        <div className="flex items-start gap-2 text-[11px] text-[#9FB3C8]">
          <ShieldCheck className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
          <p>Saved To Your Club's Smarter.Poker Database Only. Photographs Of The ID Still Need A Camera.</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-4 border-t border-[#294763]">
        <SatinButton variant="secondary" onClick={onClose} disabled={saving} data-testid="member-id-scanner-cancel">
          Cancel
        </SatinButton>
        <SatinButton variant="primary" onClick={handleSave} disabled={saving} data-testid="member-id-scanner-save">
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
          {saving ? 'Saving...' : 'Save ID Details'}
        </SatinButton>
      </div>
    </SatinDialog>
  );
}
