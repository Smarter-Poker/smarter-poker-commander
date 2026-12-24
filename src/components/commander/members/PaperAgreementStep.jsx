/**
 * Add Member, step 3, when the player signs the club's printed form: print it
 * filled in, confirm the signature, and keep a photo of the signed page with
 * the member's private documents if the club wants one.
 */
import { useRef, useState } from 'react';
import { Camera, CheckCircle2, Loader2 } from 'lucide-react';
import { encodeEphemeralIdCanvas } from '@smarter-poker/commander-shared/lib/idscan/ephemeralIdImage.mjs';
import { SatinButton } from '../shared/Satin';
import MembershipFormButton from './MembershipFormButton';

const MAX_SIDE = 1700;

/** The photo as a payload the private document store takes, or null. */
async function readPagePhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return encodeEphemeralIdCanvas(canvas, { maxDim: MAX_SIDE, quality: 0.8 });
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function PaperAgreementStep({ member, version, signed, onSignedChange, hasPhoto, onPhoto }) {
  const input = useRef(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');

  const takePhoto = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setReading(true);
    setError('');
    const payload = await readPagePhoto(file);
    setReading(false);
    if (payload) onPhoto(payload);
    else setError('That Photo Could Not Be Read. Take It Again.');
  };

  return (
    <div className="space-y-3" data-testid="paper-agreement-step">
      <MembershipFormButton member={member} label="Print Form For This Player" className="w-full justify-center" />
      <label className="flex items-start gap-2.5 min-h-[44px] py-2 text-xs text-[#F2F7FF] cursor-pointer select-none">
        <input
          type="checkbox"
          checked={signed}
          onChange={(e) => onSignedChange(e.target.checked)}
          data-testid="paper-agreement-signed"
          className="w-5 h-5 rounded border-[#5A7590] bg-[#132A42] accent-[#1054AE]"
        />
        <span>The Player Signed The Printed Form, And It Shows Version {version}</span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input ref={input} type="file" accept="image/*" capture="environment" onChange={takePhoto} className="hidden" aria-label="Photo Of The Signed Page" data-testid="paper-agreement-photo-input" />
        <SatinButton type="button" variant="secondary" size="sm" disabled={reading} onClick={() => input.current?.click()} className="min-h-[44px] gap-1.5 px-3 text-xs">
          {reading ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Camera className="w-4 h-4" aria-hidden="true" />} {hasPhoto ? 'Retake Photo' : 'Photo Of Signed Page (Optional)'}
        </SatinButton>
        {hasPhoto && <span role="status" className="inline-flex items-center gap-1.5 text-xs text-[#F2F7FF]"><CheckCircle2 className="w-4 h-4" aria-hidden="true" /> Photo Ready</span>}
      </div>
      {error && <p role="alert" className="text-xs text-[#FCA5A5]">{error}</p>}
      <p className="text-[11px] text-[#BDD0E2]">Keep The Signed Paper On File At The Club.</p>
    </div>
  );
}
