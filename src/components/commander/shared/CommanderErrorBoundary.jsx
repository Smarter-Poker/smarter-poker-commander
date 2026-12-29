/**
 * Commander Global Error Boundary (Phase 8 - P8-10)
 *
 * Top-level #SMARTERDESIGN Cobalt recovery boundary mounted in pages/_app.js
 * (and re-used by CommanderLayout). Catches uncaught React render/lifecycle
 * errors, logs structured first-party diagnostics to console.error (zero
 * external error-telemetry SDKs), resets automatically when `resetKey`
 * (`router.asPath`) changes, and renders localized English / Spanish recovery
 * actions on #040D18 / #0A1628 dark slate with Cobalt #1054AE primary CTA.
 */
import React, { Component } from 'react';
import { STAFF_LANG_KEY, STAFF_LANG_EVENT } from '../../../lib/commander/staffTranslate';

export const ERROR_BOUNDARY_COPY = Object.freeze({
  en: Object.freeze({
    eyebrow: 'Club Commander Recovery',
    heading: 'Screen Interrupted',
    body: 'An Unexpected Error Interrupted This Screen. Reload The Screen Or Return To Dashboard.',
    reload: 'Reload Screen',
    dashboard: 'Return To Dashboard',
  }),
  es: Object.freeze({
    eyebrow: 'Recuperación De Club Commander',
    heading: 'Pantalla Interrumpida',
    body: 'Un Error Inesperado Interrumpió Esta Pantalla. Recargue La Pantalla O Vuelva Al Panel Principal.',
    reload: 'Recargar Pantalla',
    dashboard: 'Volver Al Panel Principal',
  }),
});

export function resolveBoundaryLang(explicitLang) {
  if (explicitLang === 'es' || explicitLang === 'en') return explicitLang;
  try {
    if (typeof window !== 'undefined' && window.localStorage?.getItem(STAFF_LANG_KEY) === 'es') {
      return 'es';
    }
  } catch {
    /* localStorage unavailable in private or sandboxed context */
  }
  return 'en';
}

export default class CommanderErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      lang: 'en',
    };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      error: error || new Error('Unexpected Render Error'),
      lang: resolveBoundaryLang(),
    };
  }

  componentDidMount() {
    if (typeof window !== 'undefined') {
      window.addEventListener(STAFF_LANG_EVENT, this.syncLanguage);
      window.addEventListener('storage', this.handleStorageEvent);
    }
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  componentWillUnmount() {
    if (typeof window !== 'undefined') {
      window.removeEventListener(STAFF_LANG_EVENT, this.syncLanguage);
      window.removeEventListener('storage', this.handleStorageEvent);
    }
  }

  componentDidCatch(error, errorInfo) {
    const pathname =
      typeof window !== 'undefined' && window.location ? window.location.pathname : null;
    console.error('[CommanderErrorBoundary]', {
      event: 'commander_render_error',
      name: error?.name || 'Error',
      message: error?.message || String(error),
      resetKey: this.props.resetKey ?? null,
      pathname,
      componentStack: errorInfo?.componentStack || null,
      timestamp: new Date().toISOString(),
    });
    if (typeof this.props.onError === 'function') {
      try {
        this.props.onError(error, errorInfo);
      } catch {
        /* listener errors must never break recovery UI */
      }
    }
  }

  handleStorageEvent = (event) => {
    if (!event || event.key === STAFF_LANG_KEY) {
      this.syncLanguage();
    }
  };

  syncLanguage = () => {
    const nextLang = resolveBoundaryLang(this.props.lang);
    if (nextLang !== this.state.lang) {
      this.setState({ lang: nextLang });
    }
  };

  handleReload = () => {
    this.setState({ hasError: false, error: null });
    if (typeof this.props.onReload === 'function') {
      this.props.onReload();
      return;
    }
    if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload();
    }
  };

  handleReturnDashboard = (event) => {
    this.setState({ hasError: false, error: null });
    if (typeof this.props.onReturnDashboard === 'function') {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      this.props.onReturnDashboard();
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const activeLang = resolveBoundaryLang(this.props.lang || this.state.lang);
    const copy = ERROR_BOUNDARY_COPY[activeLang] || ERROR_BOUNDARY_COPY.en;
    const message = this.props.fallbackMessage || copy.body;

    return (
      <main
        role="alert"
        aria-live="assertive"
        data-testid="commander-error-boundary"
        data-lang={activeLang}
        style={{
          minHeight: '100vh',
          width: '100%',
          backgroundColor: '#040D18',
          color: '#F2F7FF',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px 16px',
          boxSizing: 'border-box',
          fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: '460px',
            backgroundColor: '#0A1628',
            border: '1px solid #285681',
            borderRadius: '16px',
            padding: '28px 24px',
            boxShadow: '0 20px 50px rgba(4, 13, 24, 0.78)',
            textAlign: 'center',
            boxSizing: 'border-box',
          }}
        >
          <div
            aria-hidden="true"
            style={{
              width: '52px',
              height: '52px',
              margin: '0 auto 14px',
              borderRadius: '14px',
              backgroundColor: 'rgba(16, 84, 174, 0.2)',
              border: '1px solid #1054AE',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <svg
              width="26"
              height="26"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#EF4444"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
          </div>

          <p
            style={{
              margin: '0 0 6px',
              fontSize: '11px',
              fontWeight: 800,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: '#BDD0E2',
            }}
          >
            {copy.eyebrow}
          </p>

          <h1
            style={{
              margin: '0 0 10px',
              fontSize: '20px',
              fontWeight: 800,
              color: '#FFFFFF',
              lineHeight: 1.25,
            }}
          >
            {copy.heading}
          </h1>

          <p
            style={{
              margin: '0 0 22px',
              fontSize: '14px',
              lineHeight: 1.5,
              color: '#BDD0E2',
            }}
          >
            {message}
          </p>

          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '10px',
              justifyContent: 'center',
            }}
          >
            <button
              type="button"
              data-testid="commander-error-reload-btn"
              onClick={this.handleReload}
              style={{
                flex: '1 1 170px',
                minHeight: '44px',
                padding: '10px 18px',
                borderRadius: '10px',
                backgroundColor: '#1054AE',
                border: '1px solid #0C55C0',
                color: '#FFFFFF',
                fontSize: '14px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {copy.reload}
            </button>

            <a
              href="/commander/dashboard"
              data-testid="commander-error-dashboard-link"
              onClick={this.handleReturnDashboard}
              style={{
                flex: '1 1 170px',
                minHeight: '44px',
                padding: '10px 18px',
                borderRadius: '10px',
                backgroundColor: '#040D18',
                border: '1px solid #285681',
                color: '#F2F7FF',
                fontSize: '14px',
                fontWeight: 700,
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxSizing: 'border-box',
              }}
            >
              {copy.dashboard}
            </a>
          </div>
        </div>
      </main>
    );
  }
}
