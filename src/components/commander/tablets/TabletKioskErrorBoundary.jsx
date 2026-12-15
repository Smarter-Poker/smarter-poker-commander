import React from 'react';
import { SatinButton } from '../shared/Satin';

/**
 * Self-healing crash recovery ErrorBoundary for locked table kiosks.
 * Preserves local table lock & device credentials and automatically reloads
 * after a 5-second countdown so a transient Safari/WebView glitch never leaves
 * a table stuck mid-shift.
 */
export default class TabletKioskErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, secondsLeft: 5 };
    this._timer = null;
  }

  static getDerivedStateFromError() {
    return { hasError: true, secondsLeft: 5 };
  }

  componentDidCatch(err) {
    console.warn('[TabletKioskErrorBoundary] Recovering locked tablet view:', err?.message || err);
    this._startCountdown();
  }

  componentWillUnmount() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  _startCountdown() {
    if (this._timer) clearInterval(this._timer);
    this._timer = setInterval(() => {
      this.setState((prev) => {
        if (prev.secondsLeft <= 1) {
          clearInterval(this._timer);
          this._timer = null;
          if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
            window.location.reload();
          }
          return { ...prev, secondsLeft: 0 };
        }
        return { ...prev, secondsLeft: prev.secondsLeft - 1 };
      });
    }, 1000);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div
        role="alert"
        data-testid="tablet-kiosk-crash-recovery"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 2147483600,
          background: '#061321',
          color: '#F2F7FF',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 14,
          padding: 24,
          textAlign: 'center',
        }}
      >
        <div style={{ fontSize: 22, fontWeight: 900 }}>Recovering Table Display</div>
        <div style={{ fontSize: 14, color: '#BDD0E2' }}>
          Reconnecting Automatically In {this.state.secondsLeft}s...
        </div>
        <SatinButton
          variant="primary"
          size="lg"
          onClick={() => {
            if (typeof window !== 'undefined') window.location.reload();
          }}
          style={{ minHeight: 48 }}
        >
          Reload Table Now
        </SatinButton>
      </div>
    );
  }
}
