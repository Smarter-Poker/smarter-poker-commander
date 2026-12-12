/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/**/*.{js,ts,jsx,tsx,mdx}',
    './node_modules/@smarter-poker/commander-shared/src/**/*.{js,ts,jsx,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        // Commander brand palette
        'cmd-bg': '#18191A',
        'cmd-surface': '#242526',
        'cmd-border': '#3A3B3C',
        'cmd-text': '#E4E6EB',
        'cmd-muted': '#B0B3B8',
        'cmd-subtle': '#8A8D91',
        'cmd-accent': '#2D53D3',
        'cmd-danger': '#F02849',
        'cmd-success': '#2D53D3',
        'cmd-gold': '#F5A623',
        'cmd-cyan': '#2D53D3',
        // The Add Table key face (2026-12-11). No baby blue: tests/unit/noBabyBlue.law.test.js
        'cmd-blue': '#2D53D3',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'monospace'],
      },
    },
  },
  plugins: [],
};
