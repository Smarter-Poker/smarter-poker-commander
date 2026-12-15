/**
 * Unit tests exercise synthetic rooms. Reject external transport before a
 * request can leave the process, including a separately constructed SDK client.
 * Loopback stays available for the maintained local transport fixtures.
 * Also usable as a Node preload for the complete local `npm test` command.
 */
const net = require('node:net');
const { syncBuiltinESMExports } = require('node:module');
const installed = Symbol.for('commander.tests.externalNetworkBlocked');

function loopback(host) {
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(String(host || 'localhost').toLowerCase());
}
function refusal(host) {
  const error = new Error(`External Network Is Disabled In Unit Tests (${String(host).slice(0, 200)})`);
  error.code = 'UNIT_EXTERNAL_NETWORK_BLOCKED';
  return error;
}
function connectionHost(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === 'object') {
    if (first.path && !first.port) return null; // Local Unix socket.
    return first.hostname || first.host || 'localhost';
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return null; // Local Unix socket.
  return typeof args[1] === 'string' ? args[1] : 'localhost';
}

if (!globalThis[installed]) {
  globalThis[installed] = true;
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function isolatedConnect(...args) {
    const host = connectionHost(args);
    if (host !== null && !loopback(host)) throw refusal(host);
    return connect.apply(this, args);
  };
  if (typeof globalThis.fetch === 'function') {
    const fetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = function isolatedFetch(input, init) {
      try {
        const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
        if (!loopback(url.hostname)) return Promise.reject(refusal(url.hostname));
      } catch (error) {
        return Promise.reject(error);
      }
      return fetch(input, init);
    };
  }
  syncBuiltinESMExports();
}

module.exports = { loopback, connectionHost };
