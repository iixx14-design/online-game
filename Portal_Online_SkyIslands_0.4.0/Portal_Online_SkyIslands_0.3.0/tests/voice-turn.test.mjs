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
    username: 'ephemeral-user',
    credential: 'ephemeral-secret'
  }
];

test('TURN credentials are requested server-side with short-lived room-scoped credentials', async () => {
  let request;
  const token = 'server-only-test-token';
  const result = await generateVoiceTurnCredentials(token, {
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, status: 200, json: async () => ({ iceServers: validIceServers, expiresAt: '2026-12-25T18:00:00.000Z' }) };
    }
  });

  assert.equal(result.ok, true);
  assert.equal(request.url, 'https://turnix.io/api/v1/credentials/ice');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers.Authorization, 'Bearer ' + token);
  assert.deepEqual(JSON.parse(request.options.body), { ttl: 3600, room: 'portal-admin-voice-lounge' });
  assert.equal(result.iceServers.length, 2);
  assert.ok(result.iceServers[1].urls.some((url) => url.startsWith('turns:')));
  assert.equal(JSON.stringify(result).includes(token), false, 'provider API token must not be returned to the browser');
});

test('missing TURNIX_API_TOKEN produces a clear setup response without contacting provider', async () => {
  let called = false;
  const result = await generateVoiceTurnCredentials('', {
    fetchImpl: async () => { called = true; throw new Error('should not call'); }
  });
  assert.equal(called, false);
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.match(result.error, /TURNIX_API_TOKEN/);
});

test('provider usage cap is reported as unavailable rather than exposing provider details', async () => {
  const result = await generateVoiceTurnCredentials('server-token-example', {
    fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: 'Usage limit exceeded', used: 'private-provider-metadata' }) })
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.match(result.error, /monthly limit/);
  assert.equal(JSON.stringify(result).includes('private-provider-metadata'), false);
});

test('invalid provider responses without authenticated TURN URLs are rejected', async () => {
  const result = await generateVoiceTurnCredentials('server-token-example', {
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({
      iceServers: [{ urls: ['stun:stun.turnix.io:3478', 'javascript:alert(1)'] }]
    }) })
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 502);
});

test('voice ICE endpoint is POST-only and authenticates a Portal admin before returning ICE data', async () => {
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
