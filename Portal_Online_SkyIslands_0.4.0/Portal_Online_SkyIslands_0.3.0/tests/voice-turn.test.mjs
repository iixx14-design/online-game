import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateVoiceTurnCredentials } from '../server/voice-turn.js';

const validIceServers = [
  { urls: ['stun:stun.turnix.io:3478'] },
  {
    urls: [
      'turn:eu.turnix.io:3478?transport=udp',
      'turn:eu.turnix.io:3478?transport=tcp',
      'turns:eu.turnix.io:443?transport=tcp'
    ],
    username: 'portal-test-user',
    credential: 'portal-test-password'
  }
];

test('Turnix ICE credentials are requested server-side with the project Bearer token', async () => {
  let request;
  const apiToken = 'server-only-turnix-test-token';
  const expiresAt = '2026-12-25T19:00:00.000Z';
  const result = await generateVoiceTurnCredentials(apiToken, {
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, status: 200, json: async () => ({ iceServers: validIceServers, expiresAt }) };
    }
  });

  assert.equal(result.ok, true);
  assert.equal(request.url, 'https://turnix.io/api/v1/credentials/ice');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers.Authorization, `Bearer ${apiToken}`);
  assert.equal(request.options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(request.options.body), { ttl: 3600 });
  assert.equal(result.expiresAt, expiresAt);
  assert.equal(result.iceServers.length, 2);
  assert.ok(result.iceServers[1].urls.some((url) => url.startsWith('turns:')));
  assert.equal(JSON.stringify(result).includes(apiToken), false, 'provider API token must not be returned to the browser');
});

test('missing or malformed Turnix settings fail without contacting the provider', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; throw new Error('should not call'); };
  const missing = await generateVoiceTurnCredentials('', { fetchImpl });
  const invalid = await generateVoiceTurnCredentials('short', { fetchImpl });
  assert.equal(called, false);
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 503);
  assert.match(missing.error, /TURNIX_API_TOKEN/);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.status, 503);
});

test('Turnix authentication failures do not expose provider details', async () => {
  const result = await generateVoiceTurnCredentials('server-token-example', {
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: 'private-provider-message' }) })
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 502);
  assert.match(result.error, /rejected the API token/);
  assert.equal(JSON.stringify(result).includes('private-provider-message'), false);
});

test('Turnix free allowance exhaustion is handled without retrying or leaking provider data', async () => {
  const result = await generateVoiceTurnCredentials('server-token-example', {
    fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: 'secret-provider-metadata' }) })
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.match(result.error, /free relay allowance/);
  assert.equal(JSON.stringify(result).includes('secret-provider-metadata'), false);
});

test('invalid Turnix responses without authenticated TURN URLs are rejected', async () => {
  const result = await generateVoiceTurnCredentials('server-token-example', {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ iceServers: [{ urls: ['stun:stun.turnix.io:3478', 'javascript:alert(1)'] }] })
    })
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 502);
});

test('the voice endpoint remains POST-only and authenticates a Portal admin before returning ICE data', async () => {
  const source = await readFile(new URL('../server/server.js', import.meta.url), 'utf8');
  const start = source.indexOf("if (pathname === '/api/voice/ice-servers')");
  assert.notEqual(start, -1);
  const end = source.indexOf("if (pathname === '/api/games'", start);
  const route = source.slice(start, end);
  assert.match(route, /req\.method !== 'POST'/);
  assert.match(route, /authenticateMultiplayerToken\(sessionToken\)/);
  assert.match(route, /account\.isAdmin/);
  assert.match(route, /\['admin', 'owner'\]/);
  assert.match(route, /generateVoiceTurnCredentials\(process\.env\.TURNIX_API_TOKEN\)/);
  assert.match(route, /iceServers: turn\.iceServers/);
});
