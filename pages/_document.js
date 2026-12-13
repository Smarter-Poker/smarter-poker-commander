/**
 * Document shell. Exists to declare the page language: without `lang`, screen
 * readers guess the pronunciation and browsers cannot offer translation
 * reliably (accessibility pass, 2026-12-06). The kiosk, lobby and player
 * pages switch their own text between English, Spanish, Chinese and
 * Vietnamese; the document default stays English.
 */
import { Html, Head, Main, NextScript } from 'next/document';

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
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
