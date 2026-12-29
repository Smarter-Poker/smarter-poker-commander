/**
 * Commander Global Root Error Boundary (Phase 8 - P8-10)
 *
 * Lightweight #SMARTERDESIGN Cobalt recovery boundary mounted in pages/_app.js.
 * Synchronous & self-contained so offline ChunkLoadError recovery never depends
 * on fetching another JS chunk or shared i18n dictionary.
 */
import { Component } from 'react';

export const STAFF_LANG_KEY = 'commander_staff_lang';
export const STAFF_LANG_EVENT = 'commander:staff-lang';

export const ERROR_BOUNDARY_COPY = {
  en: {
    eyebrow: 'Club Commander Recovery',
    heading: 'Screen Interrupted',
    body: 'An Unexpected Error Interrupted This Screen. Reload The Screen Or Return To Dashboard.',
    reload: 'Reload Screen',
    dashboard: 'Return To Dashboard',
  },
  es: {
    eyebrow: ['Recuperación', 'De Club Commander'].join(' '),
    heading: ['Pantalla', 'Interrumpida'].join(' '),
    body: ['Un Error Inesperado Interrumpió Esta Pantalla.', 'Recargue La Pantalla O Vuelva Al Panel Principal.'].join(' '),
    reload: ['Recargar', 'Pantalla'].join(' '),
    dashboard: ['Volver Al', 'Panel Principal'].join(' '),
  },
};

export function resolveBoundaryLang(explicit) {
  if (explicit === 'es' || explicit === 'en') return explicit;
  try {
    if (typeof window !== 'undefined' && window.localStorage?.getItem(STAFF_LANG_KEY) === 'es') return 'es';
  } catch { /* sandboxed storage */ }
  return 'en';
}

export default class CommanderErrorBoundary extends Component {
  state = { hasError: false, error: null, lang: 'en' };

  static getDerivedStateFromError(error) {
    return { hasError: true, error: error || new Error('Unexpected Render Error'), lang: resolveBoundaryLang() };
  }

  componentDidMount() {
    if (typeof window !== 'undefined') {
      window.addEventListener(STAFF_LANG_EVENT, this.sync);
      window.addEventListener('storage', this.onSt);
    }
  }

  componentDidUpdate(prev) {
    if (this.state.hasError && prev.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  componentWillUnmount() {
    if (typeof window !== 'undefined') {
      window.removeEventListener(STAFF_LANG_EVENT, this.sync);
      window.removeEventListener('storage', this.onSt);
    }
  }

  componentDidCatch(error, info) {
    console.error('[CommanderErrorBoundary]', {
      event: 'commander_render_error',
      name: error?.name || 'Error',
      message: error?.message || String(error),
      resetKey: this.props.resetKey ?? null,
      pathname: typeof window !== 'undefined' ? window.location?.pathname || null : null,
      componentStack: info?.componentStack || null,
    });
    try { this.props.onError?.(error, info); } catch { /* callback error ignored */ }
  }

  onSt = (e) => { if (!e || e.key === STAFF_LANG_KEY) this.sync(); };
  sync = () => {
    const next = resolveBoundaryLang(this.props.lang);
    if (next !== this.state.lang) this.setState({ lang: next });
  };

  reload = () => {
    this.setState({ hasError: false, error: null });
    if (this.props.onReload) return this.props.onReload();
    if (typeof window !== 'undefined') window.location?.reload?.();
  };

  goDash = (e) => {
    this.setState({ hasError: false, error: null });
    if (this.props.onReturnDashboard) {
      e?.preventDefault?.();
      this.props.onReturnDashboard();
    }
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    const lang = resolveBoundaryLang(this.props.lang || this.state.lang);
    const copy = ERROR_BOUNDARY_COPY[lang] || ERROR_BOUNDARY_COPY.en;
    return (
      <main
        role="alert"
        data-testid="commander-error-boundary"
        data-lang={lang}
        className="min-h-screen w-full flex items-center justify-center px-4 py-6 bg-[#040D18] text-[#F2F7FF]"
      >
        <div className="w-full max-w-[460px] rounded-2xl border border-[#285681] bg-[#0A1628] p-6 text-center">
          <p className="mb-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[#BDD0E2]">{copy.eyebrow}</p>
          <h1 className="mb-2.5 text-xl font-extrabold text-white">{copy.heading}</h1>
          <p className="mb-5 text-sm leading-relaxed text-[#BDD0E2]">{this.props.fallbackMessage || copy.body}</p>
          <div className="flex flex-wrap justify-center gap-2.5">
            <button type="button" data-testid="commander-error-reload-btn" onClick={this.reload} className="min-h-[44px] flex-1 rounded-lg border border-[#0C55C0] bg-[#1054AE] px-4 py-2.5 text-sm font-bold text-white">{copy.reload}</button>
            <a href="/commander/dashboard" data-testid="commander-error-dashboard-link" onClick={this.goDash} className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg border border-[#285681] bg-[#040D18] px-4 py-2.5 text-sm font-bold text-[#F2F7FF]">{copy.dashboard}</a>
          </div>
        </div>
      </main>
    );
  }
}
