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
  if (version !== 1 && version !== 2 && version !== 3) throw new Error(`Unsupported scene version ${version}.`);
  const count = Number(take('entity count'));
  if (!Number.isInteger(count) || count < 0 || count > MAX_ENTITIES) throw new Error('Scene contains an invalid or excessively large object count.');
  const entities = [];
  for (let n = 0; n < count; n++) {
    const id = Number(take('object ID'));
    const active = Number(take('object active flag'));
    const name = take('object name');
    const values = [];
    for (let k = 0; k < 9; k++) values.push(finiteNumber(take('object transform'), 'object transform'));
    if (!Number.isSafeInteger(id) || id <= 0 || (active !== 0 && active !== 1) || !name) throw new Error(`Object ${n + 1} has invalid data.`);
    if (values.slice(6).some((v) => Math.abs(v) < 0.0001)) throw new Error(`Object "${name}" has a zero or invalid scale.`);
    let shape='box',color=null,material='standard';
    if(version>=3) {
      shape=take('object shape');
      color=[finiteNumber(take('object red channel'),'object colour'),finiteNumber(take('object green channel'),'object colour'),finiteNumber(take('object blue channel'),'object colour')];
      material=take('object material');
      if(!['box','sphere','cylinder','wedge'].includes(shape)) throw new Error(`Object "${name}" has an unsupported shape.`);
      if(!((color.every(v=>v===-1)) || color.every(v=>v>=0&&v<=1))) throw new Error(`Object "${name}" has an invalid colour.`);
      if(!['standard','matte','metal','glass','neon'].includes(material)) throw new Error(`Object "${name}" has an unsupported material.`);
      if(color.every(v=>v===-1)) color=null;
    }
    entities.push({
      id, active: active === 1, name,
      position: values.slice(0, 3), rotation: values.slice(3, 6), scale: values.slice(6, 9),
      shape,color,material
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
  if (i !== t.length) throw new Error('Scene contains unexpected trailing data.');
  return { version, entities, terrain };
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
