import { validatePortalScript } from './script-runtime.js';

const MAX_ENTITIES = 20000;
const MAX_TERRAIN_CELLS = 256 * 256;

function tokenize(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (i >= text.length) break;
    if (text[i] === '"') {
      i++;
      let value = '';
      let closed = false;
      while (i < text.length) {
        const ch = text[i++];
        if (ch === '"') { closed = true; break; }
        if (ch === '\\') {
          if (i >= text.length) throw new Error('Scene has an incomplete quoted escape.');
          const escaped = text[i++];
          if (escaped === 'n') value += '\n';
          else if (escaped === 'r') value += '\r';
          else if (escaped === 't') value += '\t';
          else value += escaped;
        } else value += ch;
      }
      if (!closed) throw new Error('Scene contains an unterminated quoted name.');
      tokens.push(value);
    } else {
      const start = i;
      while (i < text.length && !/\s/.test(text[i])) i++;
      tokens.push(text.slice(start, i));
    }
  }
  return tokens;
}

function finiteNumber(token, label) {
  const value = Number(token);
  if (!Number.isFinite(value)) throw new Error(`Invalid ${label} in scene file.`);
  return value;
}

export function parseScene(text) {
  if (typeof text !== 'string' || text.length > 12 * 1024 * 1024) {
    throw new Error('Scene file is empty or larger than the 12 MB browser-preview limit.');
  }
  const t = tokenize(text);
  let i = 0;
  const take = (label) => {
    if (i >= t.length) throw new Error(`Scene ended while reading ${label}.`);
    return t[i++];
  };
  if (take('scene header') !== 'CODEPILOT_SCENE') throw new Error('This is not a Portal-compatible .cpworld scene.');
  const version = Number(take('scene version'));
  if (![1, 2, 3, 4].includes(version)) throw new Error(`Unsupported scene version ${version}.`);
  const count = Number(take('entity count'));
  if (!Number.isInteger(count) || count < 0 || count > MAX_ENTITIES) throw new Error('Scene contains an invalid or excessively large object count.');
  const entities = [];
  for (let n = 0; n < count; n++) {
    const id = Number(take('object ID'));
    const active = Number(take('object active flag'));
    const name = take('object name');
    const values = [];
    for (let k = 0; k < 9; k++) values.push(finiteNumber(take('object transform'), 'object transform'));
    const shape = version >= 3 ? take('object shape') : 'block';
    const color = version >= 3 ? take('object colour') : 'auto';
    const material = version >= 3 ? take('object material') : 'plastic';
    const parentId = version >= 4 ? Number(take('object parent folder')) : 0;
    const scriptSource = version >= 4 ? take('object script source') : '';
    if (!Number.isSafeInteger(id) || id <= 0 || (active !== 0 && active !== 1) || !name) throw new Error(`Object ${n + 1} has invalid data.`);
    if (values.slice(6).some((v) => Math.abs(v) < 0.0001)) throw new Error(`Object "${name}" has a zero or invalid scale.`);
    if (!Number.isSafeInteger(parentId) || parentId < 0 || typeof scriptSource !== 'string'
      || scriptSource.length > 4000 || !validatePortalScript(scriptSource)) {
      throw new Error(`Object "${name}" has an invalid folder or script setting.`);
    }
    if (!['block', 'sphere', 'cylinder', 'wedge'].includes(shape)
      || !(color === 'auto' || /^#[0-9a-f]{6}$/i.test(color))
      || !['plastic', 'smoothplastic', 'metal', 'neon'].includes(material)) {
      throw new Error(`Object "${name}" has an unsupported appearance setting.`);
    }
    entities.push({
      id, active: active === 1, name, shape, color: color.toLowerCase(), material, parentId, scriptSource,
      position: values.slice(0, 3), rotation: values.slice(3, 6), scale: values.slice(6, 9)
    });
  }
  const terrain = { enabled: false, width: 17, depth: 17, cellSize: 2, heights: new Array(17 * 17).fill(0) };
  if (version >= 2) {
    if (take('terrain marker') !== 'TERRAIN') throw new Error('Scene terrain section is missing.');
    const enabled = Number(take('terrain enabled flag'));
    const width = Number(take('terrain width'));
    const depth = Number(take('terrain depth'));
    const cellSize = finiteNumber(take('terrain cell size'), 'terrain cell size');
    if ((enabled !== 0 && enabled !== 1) || !Number.isInteger(width) || !Number.isInteger(depth)
      || width < 2 || depth < 2 || width > 256 || depth > 256 || width * depth > MAX_TERRAIN_CELLS
      || cellSize <= 0.01 || cellSize > 1000) throw new Error('Scene terrain settings are invalid.');
    terrain.enabled = enabled === 1;
    terrain.width = width;
    terrain.depth = depth;
    terrain.cellSize = cellSize;
    terrain.heights = [];
    for (let n = 0; n < width * depth; n++) terrain.heights.push(finiteNumber(take('terrain heightmap'), 'terrain height'));
  }
  const folders = [];
  if (version >= 4) {
    if (take('terrain colour marker') !== 'TERRAIN_COLOR') throw new Error('Scene terrain colour section is missing.');
    terrain.color = take('terrain colour');
    if (!/^#[0-9a-f]{6}$/i.test(terrain.color)) throw new Error('Scene terrain colour is invalid.');
    if (take('folder marker') !== 'FOLDERS') throw new Error('Scene folder section is missing.');
    const folderCount = Number(take('folder count'));
    if (!Number.isInteger(folderCount) || folderCount < 0 || folderCount > 5000) throw new Error('Scene contains an invalid folder count.');
    const folderIds = new Set();
    for (let n = 0; n < folderCount; n++) {
      const id = Number(take('folder ID'));
      const parentId = Number(take('folder parent ID'));
      const name = take('folder name');
      if (!Number.isSafeInteger(id) || id <= 0 || folderIds.has(id) || !Number.isSafeInteger(parentId) || parentId < 0
        || !name || name.length > 60) throw new Error('Folder ' + (n + 1) + ' has invalid data.');
      folderIds.add(id);
      folders.push({ id, parentId, name });
    }
    const folderById = new Map(folders.map((folder) => [folder.id, folder]));
    for (const folder of folders) {
      if (folder.parentId && !folderById.has(folder.parentId)) throw new Error('Folder ' + folder.name + ' has a missing parent.');
      const visited = new Set([folder.id]);
      let parent = folder.parentId;
      let depth = 0;
      while (parent) {
        if (visited.has(parent)) throw new Error('Scene folder hierarchy contains a cycle.');
        if (++depth >= 32) throw new Error('Scene folder nesting cannot exceed 32 levels.');
        visited.add(parent);
        parent = folderById.get(parent)?.parentId || 0;
      }
    }
    for (const entity of entities) {
      if (entity.parentId && !folderById.has(entity.parentId)) throw new Error('Object ' + entity.name + ' belongs to a missing folder.');
    }
  } else {
    terrain.color = '#4f956b';
    for (const entity of entities) { entity.parentId = 0; entity.scriptSource = ''; }
  }
  if (i !== t.length) throw new Error('Scene contains unexpected trailing data.');
  return { version, entities, terrain, folders };
}

export function makeDemoScene() {
  return parseScene(`CODEPILOT_SCENE 2
8
1 1 "Spawn" 0 0 5 0 0 0 1 1 1
2 1 "Baseplate" 0 -0.5 0 0 0 0 64 1 64
3 1 "Blue Block" 0 1.5 -4 0 0.2 0 3 3 3
4 1 "Purple Platform" -5 1 -2 0 0 0 4 1 4
5 1 "Tall Tower" 5 3 -8 0 0.15 0 2.5 6 2.5
6 1 "Jump Platform A" -2 2 -10 0 0 0 3 1 3
7 1 "Jump Platform B" 2 3.5 -15 0 0 0 3 1 3
8 1 "Finish Platform" 0 5 -20 0 0 0 6 1 6
TERRAIN 0 17 17 2
${Array.from({ length: 17 }, () => Array(17).fill('0').join(' ')).join('\n')}
`);
}

export function formatBytesBalance(bytes) {
  const amount = Math.max(0, Number(bytes) || 0);
  if (amount >= 1e12) return `${trim(amount / 1e12)} TB`;
  if (amount >= 1e9) return `${trim(amount / 1e9)} GB`;
  if (amount >= 1e6) return `${trim(amount / 1e6)} MB`;
  if (amount >= 1e3) return `${trim(amount / 1e3)} kB`;
  return `${Math.floor(amount)} B`;
}
function trim(value) { return Number(value.toFixed(2)).toString(); }
