/**
 * Branded, Theme-Aware 404 Recovery Page (Dark & Light Mode)
 */
import Link from 'next/link';
import { AlertTriangle, Home, LogIn } from 'lucide-react';
import SEOHead from '../src/components/seo/SEOHead';
import { SatinButton, SatinPanel } from '../src/components/commander/shared/Satin';

export default function CommanderNotFoundPage() {
  return (
    <>
      <SEOHead title="Page Not Found - Club Commander" description="Club Commander Poker Room Management." noindex={true} />
      <main
        className="cmd-page min-h-screen flex items-center justify-center p-4"
        data-commander-error-page="404"
      >
        <SatinPanel className="w-full max-w-md rounded-2xl p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-xl bg-[#1054AE]/20 border border-[#1054AE]/40 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <p className="text-xs font-bold uppercase tracking-widest text-[#9FB3C8]">Error 404</p>
          <h1 className="text-2xl font-bold text-white">Page Not Found</h1>
          <p className="text-sm text-[#BDD0E2]">
            This Club Commander Screen Could Not Be Found Or Has Moved. Return To Your Dashboard Or Sign In Again.
          </p>
          <div className="flex flex-col sm:flex-row gap-2.5 pt-2 justify-center">
            <Link href="/commander/dashboard" legacyBehavior passHref>
              <SatinButton as="a" variant="primary" className="min-h-[44px] px-4 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2">
                <Home className="w-4 h-4" aria-hidden="true" />
                Dashboard
              </SatinButton>
            </Link>
            <Link href="/commander/login" legacyBehavior passHref>
              <SatinButton as="a" variant="secondary" className="min-h-[44px] px-4 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2">
                <LogIn className="w-4 h-4" aria-hidden="true" />
                Staff Sign In
              </SatinButton>
            </Link>
          </div>
        </SatinPanel>
      </main>
    </>
  );
}
