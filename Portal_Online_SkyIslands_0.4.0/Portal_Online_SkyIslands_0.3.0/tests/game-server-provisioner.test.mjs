import test from 'node:test';
import assert from 'node:assert/strict';
import { buildServicePayload, provisionGameServers } from '../scripts/provision-game-servers.mjs';

const config = {
  apiKey: 'render-secret-for-test',
  ownerId: 'owner-test',
  repo: 'https://github.com/iixx14-design/online-game',
  branch: 'portal-platform-foundation',
  rootDir: 'Portal_Online_SkyIslands_0.4.0/Portal_Online_SkyIslands_0.3.0',
  publicApi: 'https://portal.example.test',
  allowedOrigin: 'https://portal.example.test',
  serverToken: 'unit-test-server-registration-token-0123456789',
  region: 'frankfurt',
  capacity: 16,
  instances: 2
};

function env(overrides = {}) {
  return {
    PORTAL_RENDER_API_KEY: config.apiKey,
    PORTAL_RENDER_OWNER_ID: config.ownerId,
    PORTAL_RENDER_REPO_URL: config.repo,
    PORTAL_RENDER_BRANCH: config.branch,
    PORTAL_PUBLIC_API_URL: config.publicApi,
    PORTAL_ALLOWED_ORIGIN: config.allowedOrigin,
    PORTAL_SERVER_REGISTRATION_TOKEN: config.serverToken,
    PORTAL_GAME_SERVER_CAPACITY: String(config.capacity),
    ...overrides
  };
}

test('builds one isolated free Render service configuration per game-server process', () => {
  const payload = buildServicePayload(config, { id: 'my-game_2', title: 'My Game' }, 2);
  assert.equal(payload.type, 'web_service');
  assert.equal(payload.name, 'portal-game-my-game-2-02');
  assert.equal(payload.ownerId, config.ownerId);
  assert.equal(payload.rootDir, config.rootDir);
  assert.equal(payload.serviceDetails.plan, 'free');
  assert.equal(payload.serviceDetails.numInstances, 1);
  assert.equal(payload.serviceDetails.envSpecificDetails.startCommand, 'npm run game-server');
  const vars = Object.fromEntries(payload.envVars.map((item) => [item.key, item.value]));
  assert.equal(vars.PORTAL_GAME_ID, 'my-game_2');
  assert.equal(vars.PORTAL_SERVER_PROCESS_ID, 'portal-my-game-2-02');
  assert.equal(vars.PORTAL_SERVER_REGISTRATION_TOKEN, config.serverToken);
});

test('preview provisioning uses names that cannot collide with production servers', () => {
  const payload = buildServicePayload({ ...config, environment: 'preview' }, { id: 'sky-islands-survival', title: 'Sky Islands' }, 1);
  assert.equal(payload.name, 'portal-game-sky-islands-survival-preview-01');
  const vars = Object.fromEntries(payload.envVars.map((item) => [item.key, item.value]));
  assert.equal(vars.PORTAL_SERVER_PROCESS_ID, 'portal-sky-islands-survival-preview-01');
  assert.equal(vars.PORTAL_PUBLIC_API_URL, config.publicApi);
});

test('provisioning defaults to dry-run and never sends the Render create request', async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET' });
    if (String(url).startsWith(config.publicApi)) {
      return new Response(JSON.stringify({ games: [{ id: 'sky-islands-survival', title: 'Sky Islands' }] }), { status: 200 });
    }
    if (String(url).includes('/services?')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    throw new Error('Unexpected fetch: ' + url);
  };
  const result = await provisionGameServers({
    env: env({ PORTAL_GAME_SERVER_INSTANCES: '1' }),
    argv: [],
    fetchImpl,
    log: () => {}
  });
  assert.equal(result.dryRun, true);
  assert.equal(result.planned.length, 1);
  assert.equal(result.created.length, 0);
  assert.equal(calls.some((call) => call.method === 'POST' && call.url.endsWith('/services')), false);
});

test('apply creates only missing approved games as separate free services', async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const value = String(url);
    calls.push({ url: value, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    if (value.startsWith(config.publicApi)) {
      return new Response(JSON.stringify({ games: [
        { id: 'world-one', title: 'World One' },
        { id: 'world-two', title: 'World Two' }
      ] }), { status: 200 });
    }
    if (value.includes('/services?')) {
      const firstPage = [{ service: { id: 'existing', name: 'portal-game-world-one-01' }, cursor: 'next' }];
      for (let i = 0; i < 99; i++) {
        firstPage.push({ service: { id: 'placeholder-' + i, name: 'placeholder-' + i }, cursor: 'next' });
      }
      return new Response(JSON.stringify(firstPage), { status: 200 });
    }
    if (value.includes('cursor=next')) return new Response(JSON.stringify([]), { status: 200 });
    if (value.endsWith('/services') && options.method === 'POST') {
      return new Response(JSON.stringify({ service: { id: 'new-service', name: options.body ? JSON.parse(options.body).name : '' } }), { status: 201 });
    }
    throw new Error('Unexpected fetch: ' + value);
  };
  const result = await provisionGameServers({
    env: env({ PORTAL_GAME_SERVER_INSTANCES: '1' }),
    argv: ['--apply'],
    fetchImpl,
    log: () => {}
  });
  assert.equal(result.dryRun, false);
  assert.equal(result.planned.length, 1);
  assert.equal(result.created.length, 1);
  assert.equal(result.skipped.length, 1);
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1);
  assert.equal(calls.find((call) => call.method === 'POST').body.serviceDetails.plan, 'free');
});

test('rejects paid Render plans before calling the external API', async () => {
  await assert.rejects(() => provisionGameServers({
    env: env({ PORTAL_GAME_SERVER_PLAN: 'starter' }),
    argv: [],
    fetchImpl: async () => { throw new Error('fetch should not run'); },
    log: () => {}
  }), /restricted to Render Free/);
});

test('rejects service-name collisions instead of silently assigning one game to another service', async () => {
  const fetchImpl = async (url) => {
    if (String(url).startsWith(config.publicApi)) {
      return new Response(JSON.stringify({ games: [
        { id: 'same_id', title: 'One' },
        { id: 'same-id', title: 'Two' }
      ] }), { status: 200 });
    }
    if (String(url).includes('/services?')) return new Response(JSON.stringify([]), { status: 200 });
    throw new Error('Unexpected fetch: ' + url);
  };
  await assert.rejects(() => provisionGameServers({
    env: env({ PORTAL_GAME_SERVER_INSTANCES: '1' }),
    argv: [],
    fetchImpl,
    log: () => {}
  }), /same Render service name/);
});
