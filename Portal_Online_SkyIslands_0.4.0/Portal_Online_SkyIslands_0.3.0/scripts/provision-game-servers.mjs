#!/usr/bin/env node
import { pathToFileURL } from 'node:url';

const API_ROOT = 'https://api.render.com/v1';
const PROJECT_ROOT = 'Portal_Online_SkyIslands_0.4.0/Portal_Online_SkyIslands_0.3.0';

function parseArgs(argv) {
  const result = { apply: false, gameId: '', instances: null };
  for (const arg of argv) {
    if (arg === '--apply') result.apply = true;
    else if (arg.startsWith('--game=')) result.gameId = arg.slice(7).trim();
    else if (arg.startsWith('--instances=')) result.instances = Number(arg.slice(12));
    else if (arg === '--help' || arg === '-h') result.help = true;
    else throw new Error('Unknown argument: ' + arg);
  }
  return result;
}

function safeSlug(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

function required(env, key) {
  const value = String(env[key] || '').trim();
  if (!value) throw new Error('Missing environment variable ' + key + '.');
  return value;
}

function getConfig(env, args = {}) {
  const region = String(env.PORTAL_GAME_SERVER_REGION || 'frankfurt').trim().toLowerCase();
  if (!/^[a-z0-9-]{2,32}$/.test(region)) throw new Error('PORTAL_GAME_SERVER_REGION is invalid.');
  const instances = args.instances ?? Number(env.PORTAL_GAME_SERVER_INSTANCES || 1);
  if (!Number.isInteger(instances) || instances < 1 || instances > 10) {
    throw new Error('Use 1–10 instances per game. Instances are separate services, not replicas.');
  }
  const capacity = Number(env.PORTAL_GAME_SERVER_CAPACITY || 16);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100) throw new Error('PORTAL_GAME_SERVER_CAPACITY must be 1–100.');
  const environment = String(env.PORTAL_GAME_SERVER_ENVIRONMENT || '').trim().toLowerCase();
  if (environment && !/^[a-z0-9-]{1,16}$/.test(environment)) throw new Error('PORTAL_GAME_SERVER_ENVIRONMENT must be a short lowercase label.');
  const plan = String(env.PORTAL_GAME_SERVER_PLAN || 'free').toLowerCase();
  if (plan !== 'free') throw new Error('This provisioning tool is intentionally restricted to Render Free services. It will not create billable compute.');
  const publicApi = required(env, 'PORTAL_PUBLIC_API_URL').replace(/\/+$/, '');
  const allowedOrigin = required(env, 'PORTAL_ALLOWED_ORIGIN').replace(/\/+$/, '');
  if (!publicApi.startsWith('https://') || !allowedOrigin.startsWith('https://')) throw new Error('Portal API and allowed origin must use HTTPS.');
  return {
    apiKey: required(env, 'PORTAL_RENDER_API_KEY'),
    ownerId: required(env, 'PORTAL_RENDER_OWNER_ID'),
    repo: String(env.PORTAL_RENDER_REPO_URL || 'https://github.com/iixx14-design/online-game').trim(),
    branch: String(env.PORTAL_RENDER_BRANCH || 'portal-platform-foundation').trim(),
    rootDir: String(env.PORTAL_RENDER_ROOT_DIR || PROJECT_ROOT).replace(/^\/+|\/+$/g, ''),
    publicApi,
    allowedOrigin,
    serverToken: required(env, 'PORTAL_SERVER_REGISTRATION_TOKEN'),
    region,
    capacity,
    instances,
    environment
  };
}

function serviceName(gameId, instance, environment = '') {
  const slug = safeSlug(gameId);
  if (!slug) throw new Error('Game ID cannot be converted into a Render service name.');
  const environmentPart = environment ? '-' + environment : '';
  return ('portal-game-' + slug + environmentPart + '-' + String(instance).padStart(2, '0')).slice(0, 60);
}

export function buildServicePayload(config, game, instance) {
  const id = String(game.id || '');
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Error('Invalid public game ID.');
  const name = serviceName(id, instance, config.environment || '');
  const environmentPart = config.environment ? '-' + config.environment : '';
  const processId = ('portal-' + safeSlug(id) + environmentPart + '-' + String(instance).padStart(2, '0')).slice(0, 128);
  const envVars = [
    ['NODE_ENV', 'production'],
    ['PORTAL_PUBLIC_API_URL', config.publicApi],
    ['PORTAL_ALLOWED_ORIGIN', config.allowedOrigin],
    ['PORTAL_SERVER_REGION', config.region],
    ['PORTAL_SERVER_PROCESS_ID', processId],
    ['PORTAL_SERVER_CAPACITY', String(config.capacity)],
    ['PORTAL_GAME_ID', id],
    ['PORTAL_SERVER_REGISTRATION_TOKEN', config.serverToken]
  ].map(([key, value]) => ({ key, value }));
  return {
    type: 'web_service',
    name,
    ownerId: config.ownerId,
    repo: config.repo,
    branch: config.branch,
    rootDir: config.rootDir,
    autoDeployTrigger: 'commit',
    envVars,
    serviceDetails: {
      runtime: 'node',
      region: config.region,
      plan: 'free',
      numInstances: 1,
      healthCheckPath: '/healthz',
      envSpecificDetails: {
        buildCommand: 'npm install --no-audit --no-fund',
        startCommand: 'npm run game-server'
      }
    }
  };
}

async function renderRequest(config, pathname, options = {}, fetchImpl = fetch) {
  const response = await fetchImpl(API_ROOT + pathname, {
    ...options,
    headers: {
      authorization: 'Bearer ' + config.apiKey,
      'content-type': 'application/json',
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(20_000)
  });
  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { message: raw.slice(0, 500) }; }
  if (!response.ok) {
    const message = data.message || data.error || data.errors?.[0]?.message || ('HTTP ' + response.status);
    throw new Error('Render API ' + response.status + ': ' + message);
  }
  return data;
}

async function listServices(config, fetchImpl) {
  const services = [];
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const query = new URLSearchParams({ ownerId: config.ownerId, limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const response = await renderRequest(config, '/services?' + query.toString(), { method: 'GET' }, fetchImpl);
    if (!Array.isArray(response)) throw new Error('Unexpected Render service-list response.');
    services.push(...response.map((item) => item.service).filter(Boolean));
    const next = response.at(-1)?.cursor;
    if (!next || next === cursor || response.length < 100) return services;
    cursor = next;
  }
  throw new Error('Render service listing exceeded 20 pages; refusing to create services from an incomplete list.');
}

export async function provisionGameServers({
  env = process.env,
  argv = process.argv.slice(2),
  fetchImpl = fetch,
  log = console.log
} = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    log('Usage: npm run provision:game-servers -- [--game=GAME_ID] [--instances=1] [--apply]');
    log('Without --apply this prints a dry run. The tool creates Render Free services only.');
    return { created: [], planned: [], skipped: [], dryRun: true };
  }
  const config = getConfig(env, args);
  if (config.serverToken.length < 32) throw new Error('PORTAL_SERVER_REGISTRATION_TOKEN must be at least 32 characters.');
  const catalogResponse = await fetchImpl(config.publicApi + '/api/catalog', {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15_000)
  });
  if (!catalogResponse.ok) throw new Error('Portal catalogue request failed (' + catalogResponse.status + ').');
  const catalogue = await catalogResponse.json();
  if (!Array.isArray(catalogue.games)) throw new Error('Portal returned an invalid game catalogue.');
  const games = catalogue.games.filter((game) =>
    game && typeof game.id === 'string' && typeof game.title === 'string'
  );
  const selected = args.gameId ? games.filter((game) => game.id === args.gameId) : games;
  if (args.gameId && selected.length === 0) throw new Error('The requested game is not currently published and approved in the Portal catalogue.');
  if (selected.length === 0) {
    log('No approved public games are currently available to provision.');
    return { created: [], planned: [], skipped: [], dryRun: !args.apply };
  }

  const existing = await listServices(config, fetchImpl);
  const existingNames = new Set(existing.map((service) => service.name));
  const planned = [], skipped = [], created = [];
  const plannedNames = new Map();
  for (const game of selected) {
    for (let instance = 1; instance <= config.instances; instance++) {
      const payload = buildServicePayload(config, game, instance);
      const owner = plannedNames.get(payload.name);
      if (owner && owner !== game.id) {
        throw new Error('Two published game IDs map to the same Render service name: ' + owner + ' and ' + game.id + '. Rename one game ID before provisioning.');
      }
      plannedNames.set(payload.name, game.id);
      if (existingNames.has(payload.name)) {
        skipped.push({ gameId: game.id, name: payload.name, reason: 'service already exists' });
        continue;
      }
      planned.push({ gameId: game.id, title: game.title, name: payload.name, region: config.region, capacity: config.capacity });
      if (args.apply) {
        const response = await renderRequest(config, '/services', {
          method: 'POST',
          body: JSON.stringify(payload)
        }, fetchImpl);
        const service = response.service || response;
        created.push({ gameId: game.id, name: service.name || payload.name, serviceId: service.id || null, url: service.serviceDetails?.url || service.url || null });
        existingNames.add(payload.name);
        log('Created ' + payload.name + (service.id ? ' (' + service.id + ')' : '') + '.');
      }
    }
  }
  if (!args.apply) log('DRY RUN ONLY: no Render services were created. Re-run with --apply to create the listed Free services.');
  return { created, planned, skipped, dryRun: !args.apply };
}

async function main() {
  const result = await provisionGameServers();
  for (const item of result.planned) console.log('PLAN', item);
  for (const item of result.skipped) console.log('SKIP', item);
  for (const item of result.created) console.log('CREATED', item);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('Portal game-server provisioning failed:', error.message);
    process.exitCode = 1;
  });
}
