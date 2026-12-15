import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const guard = resolve(__dirname, '../setup/noExternalNetwork.cjs');

describe('Synthetic unit-test network boundary', () => {
  it('refuses fetch and socket egress before connection while allowing a real loopback fixture', () => {
    const output = execFileSync(process.execPath, ['--require', guard, '-e', `
      const assert = require('node:assert/strict');
      const net = require('node:net');
      (async () => {
        await assert.rejects(fetch('https://example.invalid/test'), { code: 'UNIT_EXTERNAL_NETWORK_BLOCKED' });
        assert.throws(() => new net.Socket().connect({ host: 'example.invalid', port: 443 }), { code: 'UNIT_EXTERNAL_NETWORK_BLOCKED' });
        assert.throws(() => new net.Socket().connect(443, 'example.invalid'), { code: 'UNIT_EXTERNAL_NETWORK_BLOCKED' });
        const server = net.createServer(socket => socket.end('local-only'));
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const client = net.connect(server.address().port, '127.0.0.1');
        let value = '';
        await new Promise((resolve, reject) => {
          client.on('data', chunk => value += chunk);
          client.on('end', resolve);
          client.on('error', reject);
        });
        await new Promise(resolve => server.close(resolve));
        assert.equal(value, 'local-only');
        console.log('External Requests Blocked; Loopback Fixture Passed');
      })().catch(error => { console.error(error.message); process.exitCode = 1; });
    `], { encoding: 'utf8', timeout: 5000 });
    expect(output.trim()).toBe('External Requests Blocked; Loopback Fixture Passed');
  });
});
