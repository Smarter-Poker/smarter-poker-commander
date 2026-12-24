import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { steadyRead } from '../../src/lib/probe/steadyRead.mjs';

const answer = (status, mitigated) => ({ status, headers: new Headers(mitigated ? { 'x-vercel-mitigated': mitigated } : {}) });
const make = (...steps) => {
  const impl = vi.fn(async () => { const s = steps.shift(); if (s instanceof Error) throw s; return s; });
  return [impl, steadyRead(impl, { waitMs: 1, log: () => {} })];
};

describe('a probe asks a dropped read once more', () => {
  it('recovers from one dropped connection and from one firewall refusal', async () => {
    const [a, readA] = make(new TypeError('fetch failed'), answer(200));
    expect((await readA('https://x.test/a')).status).toBe(200);
    expect(a).toHaveBeenCalledTimes(2);
    const [b, readB] = make(answer(403, 'deny'), answer(200));
    expect((await readB('https://x.test/a')).status).toBe(200);
    expect(b).toHaveBeenCalledTimes(2);
  });

  it("never re-asks the app's own answer, so a real 403, 404 or 500 fails at once", async () => {
    for (const status of [403, 404, 500]) {
      const [impl, read] = make(answer(status));
      expect((await read('https://x.test/a')).status).toBe(status);
      expect(impl).toHaveBeenCalledTimes(1);
    }
  });

  it('a second failure is the answer, and the run does not wait again', async () => {
    const [impl, read] = make(new TypeError('1'), new TypeError('2'), new TypeError('3'));
    await expect(read('https://x.test/a')).rejects.toThrow('2');
    await expect(read('https://x.test/b')).rejects.toThrow('3');
    expect(impl).toHaveBeenCalledTimes(3);
  });

  it('never repeats a write', async () => {
    const [impl, read] = make(new TypeError('dropped'));
    await expect(read('https://x.test/a', { method: 'POST' })).rejects.toThrow('dropped');
    expect(impl).toHaveBeenCalledTimes(1);
  });

  it('both command-line probes use it', () => {
    for (const f of ['probe-login-bridge', 'probe-direct-and-proxy']) expect(readFileSync(`scripts/${f}.mjs`, 'utf8')).toContain('steadyRead()');
  });
});
