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
      <Head />
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
