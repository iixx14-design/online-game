const MAX_SCRIPT_LENGTH = 4000;
const MAX_COMMANDS = 160;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function splitArguments(source) {
  const values = [];
  let quoted = false;
  let escaped = false;
  let start = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      values.push(source.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (quoted || escaped) throw new Error('Unclosed string in script command.');
  const last = source.slice(start).trim();
  if (last || values.length) values.push(last);
  return values;
}

function readValue(raw) {
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try { return JSON.parse(raw); } catch { throw new Error('Invalid quoted string.'); }
  }
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (NUMBER.test(raw)) {
    const value = Number(raw);
    if (Number.isFinite(value) && Math.abs(value) <= 100000) return value;
  }
  throw new Error('Use a quoted string, true/false, or a number in script commands.');
}

const COMMANDS = {
  log: { count: 1, types: ['string'], events: ['onStart'] },
  setColor: { count: 1, types: ['string'], events: ['onStart', 'onUpdate'], check: (a) => /^#[0-9a-f]{6}$/i.test(a[0]) },
  moveTo: { count: 3, types: ['number', 'number', 'number'], events: ['onStart'] },
  moveBy: { count: 3, types: ['number', 'number', 'number'], events: ['onStart', 'onUpdate'] },
  spin: { count: 3, types: ['number', 'number', 'number'], events: ['onUpdate'] },
  setScale: { count: 3, types: ['number', 'number', 'number'], events: ['onStart'] },
  setVisible: { count: 1, types: ['boolean'], events: ['onStart', 'onUpdate'] }
};

export function parsePortalScript(source) {
  const text = String(source || '');
  if (text.length > MAX_SCRIPT_LENGTH) throw new Error('Scripts must be 4,000 characters or less.');
  const events = { onStart: [], onUpdate: [] };
  let activeEvent = null;
  let commandCount = 0;
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line || line.startsWith('//') || line.startsWith('#')) continue;
    if (line === '}') {
      if (!activeEvent) throw new Error('Line ' + (index + 1) + ': unexpected closing brace.');
      activeEvent = null;
      continue;
    }
    const eventMatch = line.match(/^(onStart|onUpdate)\s*\{$/);
    if (eventMatch) {
      if (activeEvent) throw new Error('Line ' + (index + 1) + ': event blocks cannot be nested.');
      activeEvent = eventMatch[1];
      continue;
    }
    if (!activeEvent) throw new Error('Line ' + (index + 1) + ': put commands inside onStart { } or onUpdate { }.');
    const commandMatch = line.match(/^([A-Za-z][A-Za-z0-9]*)\s*\((.*)\)\s*;?$/);
    if (!commandMatch) throw new Error('Line ' + (index + 1) + ': expected a command such as log("Hello");');
    const [, name, rawArgs] = commandMatch;
    const definition = COMMANDS[name];
    if (!definition) throw new Error('Line ' + (index + 1) + ': unknown command "' + name + '".');
    if (!definition.events.includes(activeEvent)) throw new Error('Line ' + (index + 1) + ': ' + name + ' is not available in ' + activeEvent + '.');
    const rawValues = splitArguments(rawArgs);
    if (rawValues.length !== definition.count) throw new Error('Line ' + (index + 1) + ': ' + name + ' needs ' + definition.count + ' argument(s).');
    const args = rawValues.map(readValue);
    if (args.some((value, argumentIndex) => typeof value !== definition.types[argumentIndex])) {
      throw new Error('Line ' + (index + 1) + ': check the argument types for ' + name + '.');
    }
    if (definition.check && !definition.check(args)) throw new Error('Line ' + (index + 1) + ': ' + name + ' needs a #RRGGBB colour.');
    events[activeEvent].push({ name, args });
    commandCount++;
    if (commandCount > MAX_COMMANDS) throw new Error('Scripts may contain at most 160 commands.');
  }
  if (activeEvent) throw new Error('The ' + activeEvent + ' block is missing its closing brace.');
  return events;
}

export function validatePortalScript(source) {
  try { parsePortalScript(source); return true; } catch { return false; }
}

export class PortalScriptRuntime {
  constructor(scene, { onLog = () => {} } = {}) {
    this.scene = scene;
    this.onLog = onLog;
    this.scripts = [];
    for (const entity of scene?.entities || []) {
      if (!entity.active || !String(entity.scriptSource || '').trim()) continue;
      try {
        this.scripts.push({ entityId: entity.id, events: parsePortalScript(entity.scriptSource) });
      } catch (error) {
        this.onLog(entity.name + ': ' + (error.message || 'Script error.'), true);
      }
    }
    this.start();
  }

  target(entityId) {
    return this.scene.entities.find((entity) => entity.id === entityId);
  }

  apply(script, command, deltaSeconds, eventName) {
    const entity = this.target(script.entityId);
    if (!entity) return;
    const [a, b, c] = command.args;
    switch (command.name) {
      case 'log':
        this.onLog(entity.name + ': ' + a, false);
        break;
      case 'setColor':
        entity.color = a.toLowerCase();
        break;
      case 'moveTo':
        entity.position = [a, b, c];
        break;
      case 'moveBy': {
        const multiplier = eventName === 'onUpdate' ? deltaSeconds : 1;
        entity.position = entity.position.map((value, axis) => value + command.args[axis] * multiplier);
        break;
      }
      case 'spin':
        entity.rotation = entity.rotation.map((value, axis) => value + command.args[axis] * Math.PI / 180 * deltaSeconds);
        break;
      case 'setScale':
        entity.scale = [a, b, c].map((value) => Math.max(0.05, Math.min(1000, value)));
        break;
      case 'setVisible':
        entity.active = a;
        break;
    }
  }

  runEvent(eventName, deltaSeconds = 0) {
    for (const script of this.scripts) {
      const entity = this.target(script.entityId);
      if (!entity) continue;
      for (const command of script.events[eventName]) {
        try { this.apply(script, command, deltaSeconds, eventName); }
        catch (error) { this.onLog(entity.name + ': ' + (error.message || 'Script command failed.'), true); }
      }
    }
  }

  start() {
    this.runEvent('onStart');
  }

  step(deltaSeconds) {
    const dt = Math.max(0, Math.min(Number(deltaSeconds) || 0, 0.05));
    this.runEvent('onUpdate', dt);
  }
}
