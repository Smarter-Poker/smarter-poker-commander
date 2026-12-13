/**
 * Proxy-Safe Zero-Touch TV Pairing Alias (/commander/tv)
 *
 * Re-exports the canonical /tv pairing board so both commander.smarter.poker/tv
 * AND smarter.poker/commander/tv (proxied through World Hub's /commander/*
 * rewrite) resolve identically with zero global header and always-desktop TV layout.
 */
export { default } from '../tv';
