import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateVoiceTurnCredentials } from '../server/voice-turn.js';

const validIceServers = [
  { urls: ['stun:stun.relay.metered.ca:80'] },
  {
    urls: [
      'turn:global.relay.metered.ca:80',
      'turn:global.relay.metered.ca:80?transport=tcp',
      'turn:global.relay.metered.ca:443',
      'turns:global.relay.metered.ca:443?transport=tcp'
    ],
    username: 'portal-test-user',
    credential: 'portal-test-password'
  }
];

test('Metered ICE credentials are fetched server-side from the configured app domain', async () => {
  let request;
  const apiKey = 'server-only-metered-test-key';
  const result = await generateVoiceTurnCredentials('portalgame.metered.live', apiKey, {
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, status: 200, json: async () => validIceServers };
    }
  });

  assert.equal(result.ok, true);
  const requestedUrl = new URL(request.url);
  assert.equal(requestedUrl.origin, 'https://portalgame.metered.live');
  assert.equal(requestedUrl.pathname, '/api/v1/turn/credentials');
  assert.equal(requestedUrl.searchParams.get('apiKey'), apiKey);
  assert.equal(requestedUrl.searchParams.get('region'), 'europe');
  assert.equal(request.options.method, 'GET');
  assert.equal(request.options.headers.Accept, 'application/json');
  assert.equal(result.iceServers.length, 2);
  assert.ok(result.iceServers[1].urls.some((url) => url.startsWith('turns:')));
  assert.equal(JSON.stringify(result).includes(apiKey), false, 'provider API key must not be returned to the browser');
});

test('missing or malformed Metered settings fail without contacting the provider', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; throw new Error('should not call'); };
  const missing = await generateVoiceTurnCredentials('', '', { fetchImpl });
  const invalidDomain = await generateVoiceTurnCredentials('https://portalgame.metered.live', 'valid-test-api-key', { fetchImpl });
  assert.equal(called, false);
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 503);
  assert.match(missing.error, /METERED_DOMAIN.*METERED_TURN_API_KEY/);
  assert.equal(invalidDomain.ok, false);
  assert.equal(invalidDomain.status, 503);
});

test('Metered usage or rate limits are reported without exposing provider response details', async () => {
  const result = await generateVoiceTurnCredentials('portalgame.metered.live', 'server-token-example', {
    fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: 'secret-provider-metadata' }) })
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.match(result.error, /monthly relay allowance/);
  assert.equal(JSON.stringify(result).includes('secret-provider-metadata'), false);
});

test('invalid Metered responses without authenticated TURN URLs are rejected', async () => {
  const result = await generateVoiceTurnCredentials('portalgame.metered.live', 'server-token-example', {
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => [
      { urls: ['stun:stun.relay.metered.ca:80', 'javascript:alert(1)'] }
    ] })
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
  assert.match(route, /req\\.method !== 'POST'/);
  assert.match(route, /authenticateMultiplayerToken\\(sessionToken\\)/);
  assert.match(route, /account\\.isAdmin/);
  assert.match(route, /\\['admin', 'owner'\\]/);
  assert.match(route, /generateVoiceTurnCredentials\\(process\\.env\\.METERED_DOMAIN, process\\.env\\.METERED_TURN_API_KEY\\)/);
  assert.match(route, /iceServers: turn\\.iceServers/);
});
