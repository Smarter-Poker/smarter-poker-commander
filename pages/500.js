/**
 * Branded, Theme-Aware 500 Recovery Page (Dark & Light Mode)
 */
import Link from 'next/link';
import { AlertTriangle, Home, RefreshCw } from 'lucide-react';
import SEOHead from '../src/components/seo/SEOHead';
import { SatinButton, SatinPanel } from '../src/components/commander/shared/Satin';

export default function CommanderServerErrorPage() {
  return (
    <>
      <SEOHead title="Unexpected Error - Club Commander" description="Club Commander Poker Room Management." noindex={true} />
      <main
        className="cmd-page min-h-screen flex items-center justify-center p-4"
        data-commander-error-page="500"
      >
        <SatinPanel className="w-full max-w-md rounded-2xl p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6 text-[#EF4444]" aria-hidden="true" />
          </div>
          <p className="text-xs font-bold uppercase tracking-widest text-[#9FB3C8]">Error 500</p>
          <h1 className="text-2xl font-bold text-white">Something Went Wrong</h1>
          <p className="text-sm text-[#BDD0E2]">
            Club Commander Hit An Unexpected Error Loading This Screen. Try Reloading Or Return To The Dashboard.
          </p>
          <div className="flex flex-col sm:flex-row gap-2.5 pt-2 justify-center">
            <SatinButton
              type="button"
              variant="primary"
              onClick={() => { if (typeof window !== 'undefined') window.location.reload(); }}
              className="min-h-[44px] px-4 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              Reload Screen
            </SatinButton>
            <Link href="/commander/dashboard" legacyBehavior passHref>
              <SatinButton as="a" variant="secondary" className="min-h-[44px] px-4 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2">
                <Home className="w-4 h-4" aria-hidden="true" />
                Dashboard
              </SatinButton>
            </Link>
          </div>
        </SatinPanel>
      </main>
    </>
  );
}
