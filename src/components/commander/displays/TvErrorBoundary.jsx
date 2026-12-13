/**
 * TvErrorBoundary
 *
 * Dark-themed, 10-foot-readable error boundary for wall TV displays.
 * Prevents white Next.js application-error screens on unattended poker room TVs:
 *  - Attempts up to 2 automatic in-place recoveries (after 5s each)
 *  - Falls back to a single rate-limited safe reload via triggerSafeReload
 *    so a broken TV never reload-loops.
 */
import React from 'react';
import { triggerSafeReload } from '../../../lib/commander/versionSkew';

const RECOVERY_DELAY_MS = 5000;
const MAX_IN_PLACE_RETRIES = 2;

export default class TvErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      retryCount: 0,
    };
    this._timer = null;
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error) {
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn(`[TvErrorBoundary:${this.props.screenName || 'tv'}]`, error?.message || error);
    }
    this.scheduleRecovery();
  }

  componentWillUnmount() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }

  scheduleRecovery() {
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      if (this.state.retryCount < MAX_IN_PLACE_RETRIES) {
        this.setState((prev) => ({
          hasError: false,
          retryCount: prev.retryCount + 1,
        }));
      } else if (typeof window !== 'undefined') {
        triggerSafeReload(window.sessionStorage, () => window.location.reload());
      }
    }, RECOVERY_DELAY_MS);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const title = this.props.screenName ? `${this.props.screenName} Display` : 'Room Display';
    return (
      <div
        role="alert"
        data-tv-error-boundary="1"
        style={{
          width: '100%',
          height: 'var(--commander-public-viewport, 100vh)',
          background: '#040D18',
          color: '#F2F7FF',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 32,
          fontFamily: "var(--font-inter), 'Segoe UI', sans-serif",
        }}
      >
        <div
          style={{
            maxWidth: 720,
            width: '100%',
            background: '#0A1829',
            border: '2px solid #445E77',
            borderRadius: 20,
            padding: '36px 40px',
            textAlign: 'center',
          }}
        >
          <p style={{ margin: '0 0 12px', fontSize: 32, fontWeight: 800, color: '#FFFFFF' }}>
            Reconnecting {title}
          </p>
          <p style={{ margin: 0, fontSize: 22, fontWeight: 600, color: '#BDD0E2', lineHeight: 1.4 }}>
            Recovering Live Board Automatically. No Action Required.
          </p>
        </div>
      </div>
    );
  }
}
