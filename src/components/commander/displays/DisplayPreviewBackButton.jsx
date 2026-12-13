import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { ArrowLeft } from 'lucide-react';
import { SatinButton } from '../shared/Satin';

/**
 * Compact inline Back control shown only when staff preview or manage a TV
 * display page (?preview=1 / ?manage=1). Automatically suppresses itself when
 * embedded inside an iframe (e.g. TD Clock Mirror) so mirror views stay clean.
 * Display pages never mount CommanderLayout or the global header.
 */
export default function DisplayPreviewBackButton({
  fallbackHref = '/commander/dashboard?card=displays',
  label = 'Back',
}) {
  const router = useRouter();
  const [inIframe, setInIframe] = useState(false);

  useEffect(() => {
    try {
      setInIframe(window.self !== window.top);
    } catch {
      setInIframe(true);
    }
  }, []);

  if (inIframe) return null;

  const handleBack = (event) => {
    event.stopPropagation();
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back();
    } else {
      router.push(fallbackHref).catch(() => {});
    }
  };

  return (
    <SatinButton
      variant="secondary"
      onClick={handleBack}
      aria-label={label}
      style={{
        minHeight: 40,
        minWidth: 40,
        padding: '0 12px',
        gap: 6,
        fontSize: 14,
        fontWeight: 700,
        color: '#F2F7FF',
        flexShrink: 0,
      }}
    >
      <ArrowLeft className="w-4 h-4" aria-hidden="true" />
      <span>{label}</span>
    </SatinButton>
  );
}
