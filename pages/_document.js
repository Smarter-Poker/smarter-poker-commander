/**
 * Document shell. Exists to declare the page language: without `lang`, screen
 * readers guess the pronunciation and browsers cannot offer translation
 * reliably (accessibility pass, 2026-12-06). The kiosk, lobby and player
 * pages switch their own text between English, Spanish, Chinese and
 * Vietnamese; the document default stays English.
 */
import { Html, Head, Main, NextScript } from 'next/document';

// Same-origin / commander-origin static boot scripts (zero inline scripts so
// production CSP `script-src 'self' https://commander.smarter.poker` runs them
// synchronously before first paint with zero theme or high-contrast flash).
const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';

export default function Document() {
  return (
    <Html lang="en">
      <Head>
        {/* Without an icon link every browser asks for /favicon.ico, which this
            app does not serve: one console 404 on every screen (QA 2026-12-07).
            Absolute so the World Hub proxy path loads it from this origin too. */}
        <link rel="icon" type="image/png" href="https://commander.smarter.poker/images/commander/icons/mg-floor-map.png" />
        <link rel="manifest" href="/manifest.json" />
        <meta name="theme-color" content="#040D18" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        {/* Synchronous external boot scripts (CSP script-src 'self' compliant,
            no 'unsafe-inline') apply saved Theme and High-Contrast before first paint. */}
        {/* eslint-disable-next-line @next/next/no-sync-scripts */}
        <script src={`${ASSET_PREFIX}/scripts/theme-boot.js`} />
        {/* eslint-disable-next-line @next/next/no-sync-scripts */}
        <script src={`${ASSET_PREFIX}/commander-boot.js`} />
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
