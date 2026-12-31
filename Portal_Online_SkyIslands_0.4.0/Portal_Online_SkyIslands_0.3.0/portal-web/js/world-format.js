import { parseScene } from './scene.js';
import { validatePortalScript } from './script-runtime.js';

const DEFAULT_GRID_SIZE = 17;

export function serializeWorldScene(scene) {
  if (!scene || !Array.isArray(scene.entities) || scene.entities.length > 20000) {
    throw new Error('This Portal location contains an invalid object list.');
  }
  const ids = new Set();
  const quote = (value) => '"' + String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t') + '"';
  const entities = scene.entities.map((entity, index) => {
    const id = Number(entity?.id);
    const name = String(entity?.name || '').trim().slice(0, 80);
    const active = entity?.active === false ? 0 : 1;
    const shape = String(entity?.shape || 'block').toLowerCase();
    const color = String(entity?.color || 'auto').toLowerCase();
    const material = String(entity?.material || 'plastic').toLowerCase();
    if (!['block', 'sphere', 'cylinder', 'wedge'].includes(shape)
      || !(color === 'auto' || /^#[0-9a-f]{6}$/i.test(color))
      || !['plastic', 'smoothplastic', 'metal', 'neon'].includes(material)) {
      throw new Error('Object ' + (index + 1) + ' has invalid appearance settings.');
    }
    const parentId = Number(entity?.parentId || 0);
    const scriptSource = String(entity?.scriptSource || '');
    if (!Number.isSafeInteger(parentId) || parentId < 0 || scriptSource.length > 4000 || !validatePortalScript(scriptSource)) {
      throw new Error('Object ' + (index + 1) + ' has an invalid folder or script setting.');
    }
    const vectors = ['position', 'rotation', 'scale'].map((key) => {
      const values = entity?.[key];
      if (!Array.isArray(values) || values.length !== 3 || values.some((value) => !Number.isFinite(Number(value)))) {
        throw new Error('Object ' + (index + 1) + ' has an invalid ' + key + ' value.');
      }
      return values.map(Number);
    });
    if (!Number.isSafeInteger(id) || id <= 0 || ids.has(id) || !name) {
      throw new Error('Object ' + (index + 1) + ' has an invalid ID or name.');
    }
    if (vectors[2].some((value) => Math.abs(value) < 0.0001)) {
      throw new Error('Object "' + name + '" cannot have a zero size.');
    }
    ids.add(id);
    return [id, active, quote(name), ...vectors.flat(), shape, color, material, parentId, quote(scriptSource)].join(' ');
  });
  const terrain = scene.terrain || {};
  const width = Number(terrain.width || DEFAULT_GRID_SIZE);
  const depth = Number(terrain.depth || DEFAULT_GRID_SIZE);
  const cellSize = Number(terrain.cellSize || 2);
  if (!Number.isInteger(width) || !Number.isInteger(depth) || width < 2 || depth < 2 || width > 256 || depth > 256
    || !Number.isFinite(cellSize) || cellSize <= 0.01 || cellSize > 1000) {
    throw new Error('The Portal terrain settings are invalid.');
  }
  const heights = Array.isArray(terrain.heights) ? terrain.heights : [];
  if (heights.length !== width * depth || heights.some((value) => !Number.isFinite(Number(value)))) {
    throw new Error('The Portal terrain height map is invalid.');
  }
  const folders = Array.isArray(scene.folders) ? scene.folders : [];
  if (folders.length > 5000) throw new Error('A location can contain at most 5,000 folders.');
  const folderIds = new Set();
  for (const [index, folder] of folders.entries()) {
    const id = Number(folder?.id);
    const parentId = Number(folder?.parentId || 0);
    const name = String(folder?.name || '').trim().slice(0, 60);
    if (!Number.isSafeInteger(id) || id <= 0 || folderIds.has(id) || !Number.isSafeInteger(parentId) || parentId < 0 || !name) {
      throw new Error('Folder ' + (index + 1) + ' has invalid data.');
    }
    folderIds.add(id);
  }
  const folderById = new Map(folders.map((folder) => [Number(folder.id), folder]));
  for (const folder of folders) {
    if (folder.parentId && !folderById.has(Number(folder.parentId))) throw new Error('Folder ' + folder.name + ' has a missing parent.');
    const visited = new Set([Number(folder.id)]);
    let parentId = Number(folder.parentId || 0);
    let depth = 0;
    while (parentId) {
      if (visited.has(parentId)) throw new Error('Folder hierarchy cannot contain a cycle.');
      if (++depth >= 32) throw new Error('Folder nesting cannot exceed 32 levels.');
      visited.add(parentId);
      parentId = Number(folderById.get(parentId)?.parentId || 0);
    }
  }
  for (const entity of scene.entities) {
    if (entity.parentId && !folderIds.has(Number(entity.parentId))) throw new Error('Object ' + entity.name + ' belongs to a missing folder.');
  }
  const terrainColor = String(terrain.color || '#4f956b').toLowerCase();
  if (!/^#[0-9a-f]{6}$/i.test(terrainColor)) throw new Error('The terrain colour is invalid.');
  const lines = [
    'CODEPILOT_SCENE 4',
    String(entities.length),
    ...entities,
    ['TERRAIN', terrain.enabled ? 1 : 0, width, depth, cellSize].join(' ')
  ];
  for (let z = 0; z < depth; z++) {
    lines.push(heights.slice(z * width, (z + 1) * width).map(Number).join(' '));
  }
  lines.push('TERRAIN_COLOR ' + terrainColor);
  lines.push('FOLDERS ' + folders.length);
  for (const folder of folders) lines.push([Number(folder.id), Number(folder.parentId || 0), quote(String(folder.name).trim())].join(' '));
  const result = lines.join('\n') + '\n';
  parseScene(result);
  return result;
}

