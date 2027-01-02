/**
 * Venue Onboarding Page
 * /commander/onboarding
 *
 * Wave 5E fixes & upgrades:
 *  - Reads ?email= and ?plan= via useRouter, prefills email/plan & jumps to form
 *  - Parses JSON error responses cleanly (handles { error: { code, message } } & 429)
 *  - Populates all 50 US states + DC
 *  - Dual-track CTA: "Start Free Right Now (Self-Serve)" (/commander/register) alongside "Request A Demo"
 *  - Live promo code validation (/api/promo/validate-promo-code) + AsYouType('US') phone formatting
 *  - Standardized SEOHead + responsive stepper grid
 */
import { useState, useEffect } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { AsYouType } from 'libphonenumber-js';
import SEOHead from '../../src/components/seo/SEOHead';

const LaunchReadinessChecklist = dynamic(
  () => import('../../src/components/commander/LaunchReadinessChecklist'),
  { ssr: false }
);
import {
  Building2, MapPin, Phone, Mail, User, Check, Loader2, ArrowRight,
  ChevronLeft, Clock, Users, BarChart3, Shield, Smartphone, Zap, Tag, Rocket, Layers,
  Award, CheckSquare, Square, PlayCircle, RotateCcw, Moon, Sun,
} from 'lucide-react';
import {
  THEME_CHANGE_EVENT,
  normalizeThemeChoice,
  readStoredThemeMode,
  writeStoredThemeMode,
  syncCurrentDocumentTheme,
} from '@smarter-poker/commander-shared/lib/commander/themeMode';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import {
  ROOM_STARTER_BLUEPRINTS,
  CERTIFICATION_DRILLS,
  evaluateCertificationDrill,
  setSandboxMode,
} from '../../src/lib/commander/sandboxMode';
import {
  readTabProspectContext,
  readOutreachCookieToken,
  resolveTrialFastTrackPrefill,
  resolveStarterBlueprintKey,
  buildSelfServeTrialRegisterHref,
  notifyWorldHubTrialStarted,
} from '../../src/lib/commander/clubJaqkDemoProspect';
import { SatinButton } from '../../src/components/commander/shared/Satin';

const BLUEPRINT_LIST = Object.values(ROOM_STARTER_BLUEPRINTS);
const DRILL_PROGRESS_STORAGE_KEY = 'commander_cert_drills_v1';

const FEATURES = [
  { icon: Users, title: 'Digital Waitlist', description: 'Let Players Join From Anywhere With Real-Time Position Updates' },
  { icon: Clock, title: 'AI Wait Predictions', description: 'Smart Predictions Help Players Plan Their Visit' },
  { icon: BarChart3, title: 'Analytics Dashboard', description: 'Track Player Traffic, Table Utilization, And Trends' },
  { icon: Shield, title: 'Responsible Gaming', description: 'Built-In Tools For Player Protection And Compliance' },
  { icon: Smartphone, title: 'Mobile-First', description: 'Works On Any Device - No App Download Required' },
  { icon: Zap, title: 'Real-Time Updates', description: 'Instant Notifications Keep Players Informed' },
];

const STEPS = [
  { id: 1, label: 'Submit Request' },
  { id: 2, label: 'Demo Call' },
  { id: 3, label: 'Agreement' },
  { id: 4, label: 'Setup' },
  { id: 5, label: 'Go Live' },
];

const ALL_US_STATES = [
  ['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'],
  ['CA', 'California'], ['CO', 'Colorado'], ['CT', 'Connecticut'], ['DE', 'Delaware'],
  ['DC', 'District Of Columbia'], ['FL', 'Florida'], ['GA', 'Georgia'], ['HI', 'Hawaii'],
  ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'], ['IA', 'Iowa'],
  ['KS', 'Kansas'], ['KY', 'Kentucky'], ['LA', 'Louisiana'], ['ME', 'Maine'],
  ['MD', 'Maryland'], ['MA', 'Massachusetts'], ['MI', 'Michigan'], ['MN', 'Minnesota'],
  ['MS', 'Mississippi'], ['MO', 'Missouri'], ['MT', 'Montana'], ['NE', 'Nebraska'],
  ['NV', 'Nevada'], ['NH', 'New Hampshire'], ['NJ', 'New Jersey'], ['NM', 'New Mexico'],
  ['NY', 'New York'], ['NC', 'North Carolina'], ['ND', 'North Dakota'], ['OH', 'Ohio'],
  ['OK', 'Oklahoma'], ['OR', 'Oregon'], ['PA', 'Pennsylvania'], ['RI', 'Rhode Island'],
  ['SC', 'South Carolina'], ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'],
  ['UT', 'Utah'], ['VT', 'Vermont'], ['VA', 'Virginia'], ['WA', 'Washington'],
  ['WV', 'West Virginia'], ['WI', 'Wisconsin'], ['WY', 'Wyoming'], ['OTHER', 'Other / International'],
];

export default function VenueOnboardingPage() {
  const router = useRouter();
  const [step, setStep] = useState('info');
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const [promoStatus, setPromoStatus] = useState(null);
  const [promoMessage, setPromoMessage] = useState('');
  const [selectedPlan, setSelectedPlan] = useState('');
  const [selectedBlueprintId, setSelectedBlueprintId] = useState('');
  const [outreachToken, setOutreachToken] = useState(null);
  const [linkedVenueId, setLinkedVenueId] = useState(null);
  const [prospectVertical, setProspectVertical] = useState('');
  const [rawTablesPrefill, setRawTablesPrefill] = useState('');
  const [drillProgress, setDrillProgress] = useState({});
  const [sandboxActivated, setSandboxActivated] = useState(false);
  const [formData, setFormData] = useState({
    venueName: '',
    contactName: '',
    email: '',
    phone: '',
    city: '',
    state: '',
    tableCount: '',
    currentSystem: '',
    notes: '',
    promoCode: '',
    preferredTheme: 'dark',
    carrySetup: false,
    stakes: '',
  });

  // Hydrate preferredTheme from active appearance mode (including Auto) and stay synced with menu toggles.
  useEffect(() => {
    const syncTheme = () => {
      const saved = readStoredThemeMode();
      const resolved = saved === 'light' || saved === 'dark'
        ? saved
        : (typeof document !== 'undefined' && document.documentElement.dataset.sdTheme === 'light' ? 'light' : 'dark');
      setFormData((prev) => (prev.preferredTheme === resolved ? prev : { ...prev, preferredTheme: resolved }));
    };
    syncTheme();
    window.addEventListener(THEME_CHANGE_EVENT, syncTheme);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, syncTheme);
  }, []);

  // Hydrate saved staff certification drill progress from sessionStorage
  useEffect(() => {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    try {
      const raw = window.sessionStorage.getItem(DRILL_PROGRESS_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        setDrillProgress(parsed);
      }
    } catch {
      // ignore storage parse errors
    }
  }, []);

  function saveDrillProgress(next) {
    setDrillProgress(next);
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.setItem(DRILL_PROGRESS_STORAGE_KEY, JSON.stringify(next));
      }
    } catch {
      // ignore storage quota errors
    }
  }

  function handleToggleDrillStep(drillId, stepId) {
    const current = Array.isArray(drillProgress[drillId]) ? drillProgress[drillId] : [];
    const exists = current.includes(stepId);
    const updatedSteps = exists
      ? current.filter((id) => id !== stepId)
      : [...current, stepId];
    saveDrillProgress({ ...drillProgress, [drillId]: updatedSteps });
  }

  function handleResetDrill(drillId) {
    const next = { ...drillProgress };
    delete next[drillId];
    saveDrillProgress(next);
  }

  function handleEnableTrainingSandbox() {
    setSandboxMode(true);
    setSandboxActivated(true);
  }

  // Hydrate zero-touch prospect pre-fill (?org=, ?city=, ?state=, ?tables=, ?email=, ?phone=, ?venue_id=, ?vertical=, ?blueprint=, ?outreach=, ?plan=)
  // plus readTabProspectContext() / readOutreachCookieToken() fallback & auto-matched starter blueprint.
  useEffect(() => {
    if (!router.isReady) return;
    const qEmail = typeof router.query.email === 'string' ? router.query.email.trim() : '';
    const qPlan = typeof router.query.plan === 'string' ? router.query.plan.trim() : '';
    const prefill = resolveTrialFastTrackPrefill(router.query, readTabProspectContext());
    const resolvedEmail = prefill.email || qEmail;

    setOutreachToken(prefill.outreachToken || null);
    if (prefill.venueId) setLinkedVenueId(prefill.venueId);
    if (prefill.vertical) setProspectVertical(prefill.vertical);
    if (prefill.tables) setRawTablesPrefill(prefill.tables);
    if (qPlan) setSelectedPlan(qPlan);

    const autoBlueprintKey =
      prefill.blueprintKey
      || resolveStarterBlueprintKey({
        vertical: prefill.vertical,
        tables: prefill.tables,
        orgName: prefill.name,
      });
    const matchedBp = prefill.hasBlueprintContext
      ? ROOM_STARTER_BLUEPRINTS[autoBlueprintKey] || null
      : null;

    if (matchedBp) {
      setSelectedBlueprintId((prev) => prev || matchedBp.id);
      try {
        if (typeof window !== 'undefined' && window.sessionStorage) {
          window.sessionStorage.setItem('commander_starter_blueprint', JSON.stringify(matchedBp));
        }
      } catch {
        // ignore storage errors
      }
    }

    const summary = matchedBp
      ? `Starter Blueprint: ${matchedBp.title} | Default Games: ${matchedBp.defaultGames.join(', ')} | Billing: ${matchedBp.billingLabel} | Call Timer: ${matchedBp.callTimeoutMinutes} Min`
      : '';
    const formattedPhone = prefill.phone ? new AsYouType('US').input(prefill.phone) : '';

    if (
      prefill.hasClubPrefill
      || prefill.hasContactPrefill
      || prefill.carrySetup
      || Boolean(prefill.stakes)
      || resolvedEmail
      || matchedBp
      || qPlan
    ) {
      setFormData((prev) => ({
        ...prev,
        venueName: prev.venueName || prefill.name || '',
        email: prev.email || resolvedEmail || '',
        phone: prev.phone || formattedPhone || '',
        city: prev.city || prefill.city || '',
        state: prev.state || prefill.state || '',
        tableCount:
          prev.tableCount || prefill.tableCountRange || matchedBp?.tableCountRange || '',
        notes: prev.notes
          ? prev.notes
          : qPlan
            ? summary || `Interested In Plan: ${qPlan}`
            : summary,
        carrySetup: prev.carrySetup || Boolean(prefill.carrySetup || prefill.stakes),
        stakes: prev.stakes || prefill.stakes || '',
      }));
    }

    if (qPlan || resolvedEmail || prefill.hasClubPrefill || prefill.hasContactPrefill || prefill.venueId || prefill.carrySetup) {
      setStep('form');
    }
  }, [router.isReady, router.query]);

  function handleApplyBlueprint(bp, openForm = false) {
    if (!bp) return;
    setSelectedBlueprintId(bp.id);
    const summary = `Starter Blueprint: ${bp.title} | Default Games: ${bp.defaultGames.join(', ')} | Billing: ${bp.billingLabel} | Call Timer: ${bp.callTimeoutMinutes} Min`;
    setFormData((prev) => ({
      ...prev,
      tableCount: bp.tableCountRange || prev.tableCount,
      notes: summary,
    }));
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.setItem('commander_starter_blueprint', JSON.stringify(bp));
      }
    } catch {
      // ignore storage errors
    }
    if (openForm) setStep('form');
  }

  function handleChange(e) {
    const { name, value } = e.target;
    if (name === 'phone') {
      setFormData((prev) => ({ ...prev, phone: new AsYouType('US').input(value) }));
    } else {
      setFormData((prev) => ({ ...prev, [name]: value }));
    }
  }

  async function handleValidatePromo() {
    const code = formData.promoCode.trim();
    if (!code) {
      setPromoStatus(null);
      setPromoMessage('');
      return;
    }
    setPromoStatus('checking');
    setPromoMessage('');
    try {
      const res = await commanderFetch('/api/promo/validate-promo-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.valid) {
        setPromoStatus('valid');
        setPromoMessage(data.description || 'Promo Code Accepted!');
      } else {
        setPromoStatus('invalid');
        setPromoMessage(typeof data?.error === 'string' ? data.error : 'Invalid Promo Code');
      }
    } catch {
      setPromoStatus('invalid');
      setPromoMessage('Could Not Validate Code');
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setLoading(true);
    setError('');

    const resolvedOutreachToken =
      outreachToken
      || resolveTrialFastTrackPrefill(router.query, readTabProspectContext()).outreachToken
      || readOutreachCookieToken()
      || null;

    if (resolvedOutreachToken) {
      void notifyWorldHubTrialStarted({
        outreachToken: resolvedOutreachToken,
        organizationName: formData.venueName,
        surface: 'trial_started',
      });
    }

    try {
      const requestPayload = resolvedOutreachToken
        ? { ...formData, outreachToken: resolvedOutreachToken }
        : formData;
      const res = await commanderFetch('/api/commander/onboarding/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestPayload),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        const msg =
          data?.error?.message ||
          (typeof data?.error === 'string' ? data.error : null) ||
          data?.message ||
          `Failed To Submit Request (${res.status})`;
        setError(msg);
        return;
      }

      setSubmitted(true);
    } catch (err) {
      console.warn('Submit failed:', err);
      setError(err?.message || 'Failed To Submit. Please Try Again.');
    } finally {
      setLoading(false);
    }
  }

  const selfServeRegisterHref = (() => {
    const baseHref = buildSelfServeTrialRegisterHref({
      venueId: linkedVenueId,
      organizationName: formData.venueName,
      city: formData.city,
      state: formData.state,
      tables: rawTablesPrefill || ROOM_STARTER_BLUEPRINTS[selectedBlueprintId]?.tableCount || null,
      vertical: prospectVertical || undefined,
      email: formData.email || undefined,
      outreachToken: outreachToken || undefined,
      carrySetup: formData.carrySetup || Boolean(formData.stakes) || undefined,
      stakes: formData.stakes || undefined,
    });
    return selectedBlueprintId
      ? `${baseHref}&blueprint=${encodeURIComponent(selectedBlueprintId)}`
      : baseHref;
  })();

  if (submitted) {
    return (
      <>
        <SEOHead
          title="Club Commander - Onboarding"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />

        <main className="cmd-page flex items-center justify-center px-4 py-12">
          <div className="max-w-md w-full text-center">
            <div className="w-16 h-16 bg-[#0C55C0] rounded-full flex items-center justify-center mx-auto mb-6">
              <Check className="w-8 h-8 text-white" />
            </div>
            <h1 className="text-2xl font-bold text-white mb-2">Request Submitted</h1>
            <p className="text-[#BDD0E2] mb-6">
              Thank You For Your Interest In Club Commander. Our Team Will Contact You Within 1 Business Day To Schedule A Demo.
            </p>

            <div className="cmd-panel p-4 mb-6">
              <h3 className="font-medium text-white mb-3">What Happens Next?</h3>
              <div className="space-y-3 text-left">
                {STEPS.map((s, i) => (
                  <div key={s.id} className="flex items-center gap-3">
                    <div
                      className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium ${
                        i === 0 ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2]'
                      }`}
                    >
                      {i === 0 ? <Check className="w-3 h-3" /> : s.id}
                    </div>
                    <span className={i === 0 ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'}>{s.label}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <Link href={selfServeRegisterHref} className="cmd-btn cmd-btn-primary inline-flex items-center justify-center gap-2">
                <Rocket className="w-4 h-4" />
                Start Self-Serve Setup Now
              </Link>
              <Link href="/commander" className="inline-flex items-center justify-center gap-2 px-4 py-2 text-[#F2F7FF] hover:underline">
                <ChevronLeft className="w-4 h-4" />
                Return To Commander
              </Link>
            </div>
          </div>
        </main>
      </>
    );
  }

  return (
    <>
      <SEOHead
        title="Get Started | Club Commander"
        description="Request A Demo Or Launch Club Commander Self-Serve For Your Poker Room."
        noindex={true}
      />

      <div className="cmd-page min-h-screen font-sans">
        <main className="max-w-5xl mx-auto px-4 py-8">
          <div className="flex items-center justify-between mb-6">
            <Link href="/commander" className="inline-flex items-center gap-2 text-[#F2F7FF] hover:underline text-sm font-medium">
              <Building2 className="w-5 h-5" />
              Club Commander
            </Link>
            <Link href="/commander/login" className="text-sm text-[#BDD0E2] hover:text-white">
              Staff Sign In
            </Link>
          </div>

          {step === 'info' ? (
            <div className="space-y-8">
              <div className="text-center max-w-2xl mx-auto">
                <h1 className="text-3xl font-bold text-white mb-4">Modern Poker Room Management</h1>
                <p className="text-lg text-[#BDD0E2]">
                  Replace Outdated Waitlist Systems With A Digital-First Platform That Players Love And Staff Find Easy To Use.
                </p>
              </div>

              <div className="grid md:grid-cols-3 gap-4">
                {FEATURES.map((feature) => {
                  const Icon = feature.icon;
                  return (
                    <div key={feature.title} className="cmd-panel p-5">
                      <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-lg flex items-center justify-center mb-3">
                        <Icon className="w-5 h-5 text-[#F2F7FF]" />
                      </div>
                      <h3 className="font-semibold text-white mb-1">{feature.title}</h3>
                      <p className="text-sm text-[#BDD0E2]">{feature.description}</p>
                    </div>
                  );
                })}
              </div>

              {/* 1-Click Room Starter Blueprints */}
              <div className="cmd-panel p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#F2F7FF] mb-1">
                      <Layers className="w-4 h-4" />
                      <span>Instant Room Configuration</span>
                    </div>
                    <h2 className="text-xl font-bold text-[#F2F7FF]">Room Starter Blueprints</h2>
                    <p className="text-sm text-[#BDD0E2]">
                      Choose A Pre-Built Club Template To Preconfigure Tables, Games, Billing Rates, And Call Timers In Seconds.
                    </p>
                  </div>
                  {selectedBlueprintId && (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold self-start sm:self-center">
                      <Check className="w-3.5 h-3.5" /> Blueprint Ready
                    </span>
                  )}
                </div>

                <div className="grid md:grid-cols-3 gap-4">
                  {BLUEPRINT_LIST.map((bp) => {
                    const isSelected = selectedBlueprintId === bp.id;
                    return (
                      <div
                        key={bp.id}
                        className={`rounded-xl p-4 border flex flex-col justify-between gap-4 transition-colors ${
                          isSelected
                            ? 'bg-[#0C55C0]/20 border-[#1054AE]'
                            : 'bg-[#040D18] border-[#445E77] hover:border-[#1054AE]'
                        }`}
                      >
                        <div className="space-y-3">
                          <div>
                            <h3 className="text-base font-bold text-[#F2F7FF]">{bp.title}</h3>
                            <p className="text-xs text-[#BDD0E2] mt-1">{bp.subtitle}</p>
                          </div>

                          <div className="flex flex-wrap gap-1.5">
                            <span className="px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]">
                              {bp.tableCount} Tables
                            </span>
                            <span className="px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]">
                              {bp.billingLabel}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#BDD0E2]">
                              {bp.callTimeoutMinutes} Min Call Timer
                            </span>
                          </div>

                          <ul className="space-y-1.5">
                            {bp.highlights.map((item) => (
                              <li key={item} className="text-xs text-[#BDD0E2] flex items-start gap-1.5">
                                <Check className="w-3.5 h-3.5 text-[#F2F7FF] shrink-0 mt-0.5" />
                                <span>{item}</span>
                              </li>
                            ))}
                          </ul>
                        </div>

                        <SatinButton variant="primary"
                          type="button"
                          onClick={() => handleApplyBlueprint(bp, true)}
                          aria-pressed={isSelected}
                          className={`w-full py-2.5 px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors ${
                            isSelected
                              ? 'text-white'
                              : 'hover:bg-[#1054AE] text-[#F2F7FF]'
                          }`}
                        >
                          {isSelected ? (
                            <>
                              <Check className="w-4 h-4" /> Blueprint Applied
                            </>
                          ) : (
                            <>
                              <span>Use This Blueprint</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </>
                          )}
                        </SatinButton>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Guided Staff Certification Drills Launchpad */}
              {(() => {
                const drillEvaluations = CERTIFICATION_DRILLS.map((drill) => ({
                  drill,
                  result: evaluateCertificationDrill(drill.id, drillProgress[drill.id] || []),
                }));
                const certifiedCount = drillEvaluations.filter((d) => d.result.passed).length;
                const overallPercent = CERTIFICATION_DRILLS.length > 0
                  ? Math.round((certifiedCount / CERTIFICATION_DRILLS.length) * 100)
                  : 0;

                return (
                  <section className="cmd-panel p-6 space-y-5">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div>
                        <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#F2F7FF] mb-1">
                          <Award className="w-4 h-4" />
                          <span>Zero-Risk Sandbox Certification</span>
                        </div>
                        <h2 className="text-xl font-bold text-[#F2F7FF]">Guided Staff Certification Drills</h2>
                        <p className="text-sm text-[#BDD0E2]">
                          Train New Brush, Cashier, Floor, And Tournament Staff Across All 4 Operational Drills Before Opening Night.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 self-start sm:self-center">
                        <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${
                          certifiedCount === CERTIFICATION_DRILLS.length
                            ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                            : 'bg-[#132A42] border-[#445E77] text-[#F2F7FF]'
                        }`}>
                          <Award className="w-3.5 h-3.5" />
                          {certifiedCount} / {CERTIFICATION_DRILLS.length} Certified
                        </span>
                        <SatinButton variant="primary"
                          type="button"
                          onClick={handleEnableTrainingSandbox}
                          className="px-3 py-1.5 rounded-lg hover:bg-[#1054AE] text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
                        >
                          <PlayCircle className="w-3.5 h-3.5" />
                          {sandboxActivated ? 'Training Sandbox Active' : 'Enable Training Sandbox'}
                        </SatinButton>
                      </div>
                    </div>

                    <div className="w-full h-2 rounded-full bg-[#040D18] border border-[#132A42] overflow-hidden">
                      <div
                        className="h-full bg-[#0C55C0] transition-all duration-300"
                        style={{ width: `${overallPercent}%` }}
                      />
                    </div>

                    <div className="grid md:grid-cols-2 gap-4">
                      {drillEvaluations.map(({ drill, result }) => {
                        const completedList = Array.isArray(drillProgress[drill.id]) ? drillProgress[drill.id] : [];
                        return (
                          <div
                            key={drill.id}
                            className={`rounded-xl p-4 border flex flex-col justify-between gap-4 transition-colors ${
                              result.passed
                                ? 'bg-[#0D192E] border-[#1054AE]/60'
                                : 'bg-[#040D18] border-[#445E77]'
                            }`}
                          >
                            <div className="space-y-3">
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <h3 className="text-base font-bold text-[#F2F7FF]">{drill.title}</h3>
                                  <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                    <span className="px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]">
                                      {drill.role}
                                    </span>
                                    <span className="px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#BDD0E2]">
                                      ~{drill.estimatedMinutes} Min
                                    </span>
                                  </div>
                                </div>
                                {result.passed ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/50 text-[#F2F7FF] text-xs font-bold shrink-0">
                                    <Award className="w-3.5 h-3.5" /> Certified
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF] text-xs font-bold tabular-nums shrink-0">
                                    {result.completedCount}/{result.totalSteps} ({result.percentComplete}%)
                                  </span>
                                )}
                              </div>

                              <p className="text-xs text-[#BDD0E2]">{drill.description}</p>

                              <div className="w-full h-1.5 rounded-full bg-[#0A1829] overflow-hidden">
                                <div
                                  className={`h-full transition-all duration-300 ${result.passed ? 'bg-[#0C55C0]' : 'bg-[#1054AE]'}`}
                                  style={{ width: `${result.percentComplete}%` }}
                                />
                              </div>

                              <div className="space-y-1.5">
                                {drill.steps.map((drillStep) => {
                                  const isDone = completedList.includes(drillStep.id);
                                  return (
                                    <SatinButton variant={isDone ? 'primary' : 'secondary'}
                                      key={drillStep.id}
                                      type="button"
                                      role="checkbox"
                                      aria-checked={isDone}
                                      onClick={() => handleToggleDrillStep(drill.id, drillStep.id)}
                                      className={`w-full text-left font-normal px-2.5 py-2 rounded-lg border flex items-start gap-2 transition-colors ${
                                        isDone
                                          ? 'border-[#1054AE]/40 text-[#F2F7FF]'
                                          : 'border-[#132A42] hover:border-[#445E77] text-[#BDD0E2]'
                                      }`}
                                    >
                                      {isDone ? (
                                        <CheckSquare className="w-4 h-4 text-[#F2F7FF] shrink-0 mt-0.5" />
                                      ) : (
                                        <Square className="w-4 h-4 text-[#7F97B0] shrink-0 mt-0.5" />
                                      )}
                                      <span className="min-w-0">
                                        <span className={`block text-xs font-semibold ${isDone ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                                          {drillStep.label}
                                        </span>
                                        <span className="block text-xs text-[#7F97B0] mt-0.5">
                                          {drillStep.instruction}
                                        </span>
                                      </span>
                                    </SatinButton>
                                  );
                                })}
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#132A42]">
                              <Link
                                href={drill.routeHint}
                                onClick={handleEnableTrainingSandbox}
                                className="px-3 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#0C55C0] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] hover:text-white inline-flex items-center gap-1.5 transition-colors"
                              >
                                <PlayCircle className="w-3.5 h-3.5" />
                                Practice In Sandbox
                              </Link>
                              {result.completedCount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => handleResetDrill(drill.id)}
                                  className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#7F97B0] hover:text-[#F2F7FF] inline-flex items-center gap-1 transition-colors"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  Reset Drill
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })()}

              {/* Dual-Track Self-Serve + Demo CTAs */}
              <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
                <Link
                  href={selfServeRegisterHref}
                  className="cmd-btn cmd-btn-primary inline-flex items-center justify-center gap-2 px-8 py-4 text-base w-full sm:w-auto"
                >
                  <Rocket className="w-5 h-5" />
                  Start Free Right Now (Self-Serve)
                </Link>
                <button
                  type="button"
                  onClick={() => setStep('form')}
                  className="cmd-btn cmd-btn-secondary inline-flex items-center justify-center gap-2 px-8 py-4 text-base w-full sm:w-auto"
                >
                  Request A Demo
                  <ArrowRight className="w-5 h-5" />
                </button>
              </div>
              <p className="text-sm text-[#BDD0E2] text-center">
                Launch Your Room Immediately Or Schedule A Guided Walkthrough With Our Team.
              </p>

              {/* Responsive Stepper Grid */}
              <div className="cmd-panel p-6">
                <h2 className="font-semibold text-white mb-4 text-center">Onboarding Process</h2>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 max-w-3xl mx-auto">
                  {STEPS.map((s) => (
                    <div key={s.id} className="flex flex-col items-center text-center p-2 rounded-lg bg-[#132A42]/40">
                      <div className="w-10 h-10 bg-[#0C55C0]/20 border border-[#1054AE]/30 rounded-full flex items-center justify-center text-[#F2F7FF] font-semibold">
                        {s.id}
                      </div>
                      <span className="text-xs text-[#BDD0E2] mt-2 font-medium">{s.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="max-w-xl mx-auto">
              <div className="flex items-center justify-between mb-6">
                <button
                  type="button"
                  onClick={() => setStep('info')}
                  className="flex items-center gap-2 text-[#BDD0E2] hover:text-white text-sm"
                >
                  <ChevronLeft className="w-4 h-4" />
                  Back
                </button>
                <Link
                  href={selfServeRegisterHref}
                  className="text-xs text-[#F2F7FF] hover:underline font-medium"
                >
                  Prefer Instant Setup? Launch Self-Serve
                </Link>
              </div>

              <div className="cmd-panel p-6">
                <div className="flex items-center justify-between gap-2 mb-4">
                  <h2 className="text-xl font-bold text-white">Request A Demo</h2>
                  {selectedPlan && (
                    <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-[#0C55C0]/20 text-[#F2F7FF] capitalize">
                      Plan: {selectedPlan}
                    </span>
                  )}
                </div>

                {/* Quick Room Starter Blueprint Selector Inside Form */}
                <div className="mb-5 p-3 rounded-xl bg-[#040D18] border border-[#2A4560] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                      Room Starter Blueprints
                    </span>
                    <span className="text-xs text-[#9FB3C8]">1-Click Pre-Fill</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {BLUEPRINT_LIST.map((bp) => {
                      const active = selectedBlueprintId === bp.id;
                      return (
                        <SatinButton variant="primary"
                          key={bp.id}
                          type="button"
                          onClick={() => handleApplyBlueprint(bp, false)}
                          aria-pressed={active}
                          className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                            active
                              ? 'border-[#1054AE] text-[#F2F7FF]'
                              : 'border-[#445E77] text-[#BDD0E2] hover:border-[#1054AE]'
                          }`}
                        >
                          {bp.title}
                        </SatinButton>
                      );
                    })}
                  </div>
                </div>

                <form onSubmit={handleSubmit} className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-white mb-1">Venue Name *</label>
                    <div className="relative">
                      <Building2 className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#7F97B0]" />
                      <input
                        type="text"
                        name="venueName"
                        value={formData.venueName}
                        onChange={handleChange}
                        required
                        placeholder="Bellagio Poker Room"
                        className="cmd-input w-full pl-10"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-white mb-1">Your Name *</label>
                    <div className="relative">
                      <User className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#7F97B0]" />
                      <input
                        type="text"
                        name="contactName"
                        value={formData.contactName}
                        onChange={handleChange}
                        required
                        placeholder="John Smith"
                        className="cmd-input w-full pl-10"
                      />
                    </div>
                  </div>

                  <div className="grid md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-white mb-1">Email *</label>
                      <div className="relative">
                        <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#7F97B0]" />
                        <input
                          type="email"
                          name="email"
                          value={formData.email}
                          onChange={handleChange}
                          required
                          placeholder="john@venue.com"
                          className="cmd-input w-full pl-10"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-white mb-1">Phone *</label>
                      <div className="relative">
                        <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#7F97B0]" />
                        <input
                          type="tel"
                          name="phone"
                          value={formData.phone}
                          onChange={handleChange}
                          required
                          placeholder="(555) 123-4567"
                          className="cmd-input w-full pl-10"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="grid md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-white mb-1">City *</label>
                      <div className="relative">
                        <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#7F97B0]" />
                        <input
                          type="text"
                          name="city"
                          value={formData.city}
                          onChange={handleChange}
                          required
                          placeholder="Las Vegas"
                          className="cmd-input w-full pl-10"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-white mb-1">State *</label>
                      <select
                        name="state"
                        value={formData.state}
                        onChange={handleChange}
                        required
                        className="cmd-input w-full"
                      >
                        <option value="">Select State...</option>
                        {ALL_US_STATES.map(([code, name]) => (
                          <option key={code} value={code}>{name}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-white mb-1">Number Of Poker Tables</label>
                    <select name="tableCount" value={formData.tableCount} onChange={handleChange} className="cmd-input w-full">
                      <option value="">Select Range...</option>
                      <option value="1-5">1-5 Tables</option>
                      <option value="6-10">6-10 Tables</option>
                      <option value="11-20">11-20 Tables</option>
                      <option value="21-40">21-40 Tables</option>
                      <option value="40+">40+ Tables</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-white mb-1">Current Waitlist System</label>
                    <select name="currentSystem" value={formData.currentSystem} onChange={handleChange} className="cmd-input w-full">
                      <option value="">Select Current System...</option>
                      <option value="poker_atlas">PokerAtlas</option>
                      <option value="bravo">Bravo Poker Live</option>
                      <option value="paper">Paper/Whiteboard</option>
                      <option value="custom">Custom Solution</option>
                      <option value="none">None</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-white mb-1.5">Preferred Room Appearance</label>
                    <div className="grid grid-cols-2 gap-2.5" role="radiogroup" aria-label="Preferred Room Appearance">
                      {[
                        { value: 'dark', label: 'Dark Mode (Default)', Icon: Moon },
                        { value: 'light', label: 'Light Mode', Icon: Sun },
                      ].map(({ value, label, Icon }) => {
                        const active = formData.preferredTheme === value;
                        return (
                          <SatinButton
                            key={value}
                            type="button"
                            variant={active ? 'primary' : 'secondary'}
                            role="radio"
                            aria-checked={active}
                            onClick={() => {
                              const next = normalizeThemeChoice(value);
                              setFormData((prev) => ({ ...prev, preferredTheme: next }));
                              writeStoredThemeMode(next);
                              syncCurrentDocumentTheme({ pathname: '/commander/onboarding' });
                            }}
                            className="min-h-[44px] px-3 py-2 rounded-lg text-sm font-semibold flex items-center justify-center gap-2"
                          >
                            <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                            <span>{label}</span>
                          </SatinButton>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-white mb-1">Additional Notes</label>
                    <textarea
                      name="notes"
                      value={formData.notes}
                      onChange={handleChange}
                      rows={3}
                      placeholder="Tell Us About Your Needs Or Questions..."
                      className="cmd-input w-full resize-none"
                    />
                  </div>

                  {/* Live Promo Code Validation */}
                  <div>
                    <label className="block text-sm font-medium text-white mb-1">
                      Promo Code <span className="text-[#BDD0E2] font-normal">(Optional)</span>
                    </label>
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <Tag className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#7F97B0]" />
                        <input
                          type="text"
                          name="promoCode"
                          value={formData.promoCode}
                          onChange={(e) => {
                            setFormData((prev) => ({ ...prev, promoCode: e.target.value.toUpperCase() }));
                            setPromoStatus(null);
                            setPromoMessage('');
                          }}
                          placeholder="ENTER CODE"
                          maxLength={30}
                          className="cmd-input w-full pl-10 uppercase font-mono tracking-widest"
                        />
                      </div>
                      <SatinButton variant="primary"
                        type="button"
                        onClick={handleValidatePromo}
                        disabled={!formData.promoCode.trim() || promoStatus === 'checking'}
                        className="px-4 py-2 rounded-lg hover:bg-[#0A4AA8] text-white text-sm font-semibold disabled:opacity-40"
                      >
                        {promoStatus === 'checking' ? 'Checking...' : 'Apply'}
                      </SatinButton>
                    </div>
                    {promoMessage && (
                      <p className={`text-xs mt-1.5 ${promoStatus === 'valid' ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                        {promoMessage}
                      </p>
                    )}
                  </div>

                  {error && (
                    <div className="p-3 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/30 text-[#FCA5A5] text-sm">
                      {error}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={loading}
                    className="cmd-btn cmd-btn-primary w-full h-12 flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {loading ? (
                      <Loader2 className="w-5 h-5 animate-spin" />
                    ) : (
                      <>
                        Submit Request
                        <ArrowRight className="w-5 h-5" />
                      </>
                    )}
                  </button>

                  <p className="text-xs text-[#BDD0E2] text-center">
                    By Submitting, You Agree To Be Contacted About Club Commander.
                  </p>
                </form>

                <div
                  data-testid="onboarding-training-simulator-card"
                  className="mt-6 rounded-xl border border-[#445E77] bg-[#0A1829] p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                >
                  <div className="flex items-start gap-3">
                    <PlayCircle className="w-5 h-5 text-[#F2F7FF] shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <h3 className="text-sm font-bold text-white">Staff Training Simulator</h3>
                      <p className="text-xs text-[#BDD0E2]">
                        Practice Waitlist Seating, Cage Buy-Ins, And Tournament Payouts In An Isolated Sandbox Before Going Live.
                      </p>
                    </div>
                  </div>
                  <Link
                    href="/commander/training-simulator"
                    data-testid="onboarding-training-simulator-link"
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1054AE] hover:bg-[#0A4AA8] px-4 py-2.5 text-xs font-semibold text-[#F2F7FF] shrink-0"
                  >
                    Launch Training Simulator
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </Link>
                </div>

                <div className="mt-6">
                  <LaunchReadinessChecklist compact={true} />
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </>
  );
}
