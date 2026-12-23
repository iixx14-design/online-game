import { PortalRenderer } from './renderer.js';
import { parseScene } from './scene.js';
import { validatePortalScript, validatePortalLua } from './script-runtime.js';

const STORAGE_KEY = 'portal.studio.draft.v1';
const DEFAULT_GRID_SIZE = 17;

export function radiansToDegrees(value) {
  return Number(value) * 180 / Math.PI;
}

export function degreesToRadians(value) {
  return Number(value) * Math.PI / 180;
}

function defaultStudioColor(name) {
  const value = String(name || '').toLowerCase();
  if (value.includes('base') || value.includes('ground')) return '#596b85';
  if (value.includes('purple')) return '#7d54db';
  if (value.includes('blue')) return '#3b9ce6';
  if (value.includes('treasure cache')) return '#d18429';
  if (value.includes('cache lid')) return '#f5b941';
  if (value.includes('finish')) return '#40c896';
  if (value.includes('platform')) return '#598cc7';
  const palette = ['#56a6d9', '#9274db', '#4dbb9a', '#dd9255'];
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  return palette[hash % palette.length];
}

export function createStudioScene() {
  const row = Array(DEFAULT_GRID_SIZE).fill('0').join(' ');
  const heights = Array(DEFAULT_GRID_SIZE).fill(row).join('\n');
  const scene = parseScene([
    'CODEPILOT_SCENE 2',
    '2',
    '1 1 "Spawn" 0 0 5 0 0 0 1 1 1',
    '2 1 "Baseplate" 0 -0.5 0 0 0 0 64 1 64',
    'TERRAIN 0 17 17 2',
    heights
  ].join('\n'));
  scene.folders = [];
  scene.terrain.color = '#4f956b';
  for (const entity of scene.entities) { entity.parentId = 0; entity.scriptSource = ''; }
  return scene;
}

export function serializeStudioScene(scene) {
  if (!scene || !Array.isArray(scene.entities) || scene.entities.length > 20000) {
    throw new Error('This Studio project contains an invalid object list.');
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
    throw new Error('The Studio terrain settings are invalid.');
  }
  const heights = Array.isArray(terrain.heights) ? terrain.heights : [];
  if (heights.length !== width * depth || heights.some((value) => !Number.isFinite(Number(value)))) {
    throw new Error('The Studio terrain height map is invalid.');
  }
  const folders = Array.isArray(scene.folders) ? scene.folders : [];
  if (folders.length > 5000) throw new Error('A project can contain at most 5,000 folders.');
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

function copyScene(scene) {
  return parseScene(serializeStudioScene(scene));
}

function safeName(value) {
  const name = String(value || '').trim().slice(0, 60);
  return name || 'Untitled world';
}

function makeEntity(id, name, position, scale) {
  return { id, active: true, name, shape: 'block', color: defaultStudioColor(name), material: 'plastic', parentId: 0, scriptSource: '', position: [...position], rotation: [0, 0, 0], scale: [...scale] };
}

export function initPortalStudio({ onPlaytest = () => {}, onRequestPublish = async () => {
  throw new Error('Studio publishing is not connected yet.');
} } = {}) {
  const root = document.querySelector('#studioView');
  if (!root) return { setVisible() {} };
  const canvas = root.querySelector('#studioCanvas');
  const capturedCursor = root.querySelector('#studioCapturedCursor');
  const gizmo = root.querySelector('#studioGizmo');
  const hierarchy = root.querySelector('#studioHierarchy');
  const inspector = root.querySelector('#studioInspectorForm');
  const noSelection = root.querySelector('#studioNoSelection');
  const nameField = root.querySelector('#studioProjectName');
  const descriptionField = root.querySelector('#studioProjectDescription');
  const publishButton = root.querySelector('#studioPublishRequestButton');
  const undoButton = root.querySelector('#studioUndoButton');
  const redoButton = root.querySelector('#studioRedoButton');
  const snapField = root.querySelector('#studioSnapSize');
  const hierarchySearch = root.querySelector('#studioHierarchySearch');
  const resetViewButton = root.querySelector('#studioResetViewButton');
  const resetViewQuickButton = root.querySelector('#studioResetViewQuickButton');
  const mouseLockButton = root.querySelector('#studioMouseLockButton');
  const toolboxSearch = root.querySelector('#studioToolboxSearch');
  const workspace = root.querySelector('#studioWorkspace');
  const status = root.querySelector('#studioStatus');
  const viewportStatus = root.querySelector('#studioViewportStatus');
  const countLabel = root.querySelector('#studioObjectCount');
  const selectedType = root.querySelector('#studioSelectedType');
  const shapeField = root.querySelector('#studioObjectShape');
  const colorField = root.querySelector('#studioObjectColor');
  const materialField = root.querySelector('#studioObjectMaterial');
  const parentFolderField = root.querySelector('#studioObjectFolder');
  const scriptField = root.querySelector('#studioObjectScript');
  const scriptStatus = root.querySelector('#studioScriptStatus');
  const scriptApplyButton = root.querySelector('#studioApplyScriptButton');
  const scriptExampleButton = root.querySelector('#studioScriptExampleButton');
  const terrainEnableButton = root.querySelector('#studioTerrainEnableButton');
  const terrainRadiusField = root.querySelector('#studioTerrainRadius');
  const terrainStrengthField = root.querySelector('#studioTerrainStrength');
  const terrainColorField = root.querySelector('#studioTerrainColor');
  const terrainModeLabel = root.querySelector('#studioTerrainModeLabel');
  let scene = createStudioScene();
  let title = 'Untitled world';
  let selectedId = 1;
  let renderer = null;
  let visible = false;
  let frameId = 0;
  let previousFrame = 0;
  let cameraYaw = 0.62;
  let cameraPitch = 0.34;
  let cameraDistance = 13;
  let dragPointer = null;
  let lastPointer = null;
  let capturedCursorPosition = { x: 0, y: 0 };
  let saveTimer = 0;
  let dirty = false;
  let history = [];
  let historyIndex = -1;
  let applyingHistory = false;
  let snapSize = Number(snapField?.value ?? 1);
  let transformMode = 'move';
  let gizmoDrag = null;
  let cameraFocus = null;
  let selectedFolderId = null;
  const collapsedFolderIds = new Set();
  let terrainTool = 'raise';
  let terrainMode = false;
  let terrainStroke = false;
  let terrainRadius = Number(terrainRadiusField?.value || 4);
  let terrainStrength = Number(terrainStrengthField?.value || 0.8);

  function updateHistoryControls() {
    if (undoButton) undoButton.disabled = historyIndex <= 0;
    if (redoButton) redoButton.disabled = historyIndex < 0 || historyIndex >= history.length - 1;
  }

  function captureHistory() {
    if (applyingHistory) return;
    let snapshot;
    try {
      snapshot = serializeStudioScene(scene);
    } catch {
      return;
    }
    if (historyIndex >= 0 && history[historyIndex] === snapshot) return;
    history = history.slice(0, historyIndex + 1);
    history.push(snapshot);
    if (history.length > 80) history.shift();
    historyIndex = history.length - 1;
    updateHistoryControls();
  }

  function travelHistory(offset) {
    const nextIndex = historyIndex + offset;
    if (nextIndex < 0 || nextIndex >= history.length) return;
    applyingHistory = true;
    try {
      scene = parseScene(history[nextIndex]);
      historyIndex = nextIndex;
      selectedId = scene.entities[0]?.id ?? null;
      refreshHierarchy();
      dirty = true;
      setStatus(offset < 0 ? 'Undo complete.' : 'Redo complete.');
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => saveDraft(false), 650);
    } catch (error) {
      setStatus(error.message || 'Could not restore this edit.', true);
    } finally {
      applyingHistory = false;
      updateHistoryControls();
    }
  }

  function selectedEntity() {
    return scene.entities.find((entity) => entity.id === selectedId) || null;
  }

  function folderById(id) {
    return scene.folders.find((folder) => folder.id === Number(id)) || null;
  }

  function setStatus(message, isError = false) {
    status.textContent = message;
    status.classList.toggle('error', isError);
    viewportStatus.textContent = isError ? 'Check project' : 'Editing';
  }

  function createHierarchyButton(label, className, depth, selected, iconText) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.style.paddingLeft = (6 + depth * 14) + 'px';
    button.classList.toggle('selected', Boolean(selected));
    const icon = document.createElement('span');
    icon.className = 'studio-tree-icon';
    icon.textContent = iconText;
    const text = document.createElement('span');
    text.textContent = label;
    button.append(icon, text);
    return button;
  }

  function refreshFolderSelect(entity) {
    if (!parentFolderField) return;
    parentFolderField.replaceChildren();
    const rootOption = document.createElement('option');
    rootOption.value = '0';
    rootOption.textContent = 'Workspace (root)';
    parentFolderField.append(rootOption);
    const sorted = [...scene.folders].sort((a, b) => a.name.localeCompare(b.name));
    for (const folder of sorted) {
      const option = document.createElement('option');
      option.value = String(folder.id);
      option.textContent = folder.name;
      parentFolderField.append(option);
    }
    parentFolderField.value = String(entity.parentId || 0);
  }

  function refreshHierarchy() {
    hierarchy.replaceChildren();
    countLabel.textContent = scene.entities.length + (scene.entities.length === 1 ? ' object' : ' objects')
      + ' · ' + scene.folders.length + (scene.folders.length === 1 ? ' folder' : ' folders');
    if (terrainColorField && /^#[0-9a-f]{6}$/i.test(String(scene.terrain.color || ''))) terrainColorField.value = scene.terrain.color;
    if (terrainEnableButton) terrainEnableButton.textContent = scene.terrain.enabled ? 'Disable terrain' : 'Enable terrain';
    const filter = String(hierarchySearch?.value || '').trim().toLocaleLowerCase();

    function renderEntity(entity, depth, parent) {
      const matches = !filter || entity.name.toLocaleLowerCase().includes(filter);
      const button = createHierarchyButton(entity.name, 'studio-tree-item studio-tree-object', depth, entity.id === selectedId, '◇');
      button.hidden = !matches;
      button.dataset.entityId = String(entity.id);
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', String(entity.id === selectedId));
      parent.append(button);
      return matches;
    }

    function renderFolder(folder, depth, parent) {
      const wrapper = document.createElement('div');
      wrapper.className = 'studio-tree-folder';
      const collapsed = collapsedFolderIds.has(folder.id);
      const row = document.createElement('div');
      row.className = 'studio-tree-folder-row';
      row.style.paddingLeft = (6 + depth * 14) + 'px';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'studio-tree-expander';
      toggle.textContent = collapsed ? '▸' : '▾';
      toggle.setAttribute('aria-label', collapsed ? 'Expand folder' : 'Collapse folder');
      toggle.addEventListener('click', () => {
        if (collapsedFolderIds.has(folder.id)) collapsedFolderIds.delete(folder.id);
        else collapsedFolderIds.add(folder.id);
        refreshHierarchy();
      });
      const select = document.createElement('button');
      select.type = 'button';
      select.className = 'studio-tree-item studio-tree-folder-label';
      select.classList.toggle('selected', selectedFolderId === folder.id && !selectedId);
      const icon = document.createElement('span');
      icon.className = 'studio-tree-icon';
      icon.textContent = '▰';
      const label = document.createElement('span');
      label.textContent = folder.name;
      select.append(icon, label);
      select.addEventListener('click', () => {
        selectedFolderId = folder.id;
        selectedId = null;
        refreshHierarchy();
        setStatus('Selected folder ' + folder.name + '. New folders will be created inside it.');
      });
      row.append(toggle, select);
      wrapper.append(row);
      let matched = !filter || folder.name.toLocaleLowerCase().includes(filter);
      if (!collapsed) {
        const children = document.createElement('div');
        children.className = 'studio-tree-children';
        for (const child of scene.folders.filter((item) => item.parentId === folder.id)) {
          if (renderFolder(child, depth + 1, children)) matched = true;
        }
        for (const entity of scene.entities.filter((item) => (item.parentId || 0) === folder.id)) {
          if (renderEntity(entity, depth + 1, children)) matched = true;
        }
        wrapper.append(children);
      }
      wrapper.hidden = Boolean(filter) && !matched;
      parent.append(wrapper);
      return matched;
    }

    for (const folder of scene.folders.filter((item) => !item.parentId)) renderFolder(folder, 0, hierarchy);
    for (const entity of scene.entities.filter((item) => !(item.parentId || 0))) renderEntity(entity, 0, hierarchy);
    refreshInspector();
  }

  function refreshInspector() {
    const entity = selectedEntity();
    noSelection.hidden = Boolean(entity);
    inspector.hidden = !entity;
    if (!entity) {
      selectedType.textContent = selectedFolderId ? 'FOLDER' : '—';
      return;
    }
    selectedType.textContent = 'OBJECT';
    root.querySelector('#studioObjectName').value = entity.name;
    root.querySelector('#studioObjectActive').checked = entity.active !== false;
    if (shapeField) shapeField.value = ['block', 'sphere', 'cylinder', 'wedge'].includes(entity.shape) ? entity.shape : 'block';
    if (colorField) colorField.value = /^#[0-9a-f]{6}$/i.test(String(entity.color || '')) ? entity.color : defaultStudioColor(entity.name);
    if (materialField) materialField.value = ['plastic', 'smoothplastic', 'metal', 'neon'].includes(entity.material) ? entity.material : 'plastic';
    refreshFolderSelect(entity);
    if (scriptField) scriptField.value = String(entity.scriptSource || '');
    if (scriptStatus) scriptStatus.textContent = String(entity.scriptSource || '').trim()
      ? 'Lua script attached. It runs during Playtest.' : 'No Lua script attached yet.';
    for (const input of inspector.querySelectorAll('[data-transform]')) {
      const [key, index] = input.dataset.transform.split('.');
      const rawValue = entity[key][Number(index)];
      input.value = String(key === 'rotation'
        ? Math.round(radiansToDegrees(rawValue) * 10) / 10
        : rawValue);
    }
  }

  function markDirty(message = 'Unsaved changes') {
    captureHistory();
    dirty = true;
    setStatus(message);
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => saveDraft(false), 650);
  }

  function saveDraft(announce = true) {
    title = safeName(nameField.value);
    nameField.value = title;
    try {
      const text = serializeStudioScene(scene);
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        version: 1,
        title,
        description: descriptionField.value.slice(0, 2000),
        scene: JSON.parse(JSON.stringify(parseScene(text))),
        savedAt: new Date().toISOString()
      }));
      dirty = false;
      if (announce) setStatus('Draft saved on this device. It has not been published.');
      return true;
    } catch (error) {
      setStatus(error.message || 'Could not save this draft.', true);
      return false;
    }
  }

  function loadSavedDraft() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      const restored = parseScene(serializeStudioScene(saved.scene));
      scene = restored;
      title = safeName(saved.title);
      nameField.value = title;
      descriptionField.value = typeof saved.description === 'string' ? saved.description.slice(0, 2000) : '';
      selectedId = scene.entities[0]?.id ?? null;
      refreshHierarchy();
      setStatus('Restored the draft saved on this device.');
    } catch (error) {
      setStatus('The saved Studio draft could not be opened: ' + (error.message || 'invalid project'), true);
    }
  }

  function updateScene(mutator, message) {
    const entity = selectedEntity();
    if (!entity) return;
    mutator(entity);
    markDirty(message || 'Object updated.');
    refreshHierarchy();
  }

  function resetView() {
    cameraYaw = 0.62;
    cameraPitch = 0.34;
    cameraDistance = 13;
    cameraFocus = null;
    renderer?.resetCamera();
    setStatus('Viewport camera reset.');
  }


  function normalizeVector(value) {
    const length = Math.hypot(value[0], value[1], value[2]) || 1;
    return value.map((part) => part / length);
  }

  function dotVector(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  function crossVector(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0]
    ];
  }

  function cameraBasis() {
    if (!renderer?.cameraEye || !renderer?.cameraTarget) return null;
    const forward = normalizeVector(renderer.cameraTarget.map((value, index) => value - renderer.cameraEye[index]));
    const right = normalizeVector(crossVector(forward, [0, 1, 0]));
    const up = normalizeVector(crossVector(right, forward));
    return { forward, right, up };
  }

  function projectWorldPoint(point) {
    const basis = cameraBasis();
    if (!basis) return null;
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    const relative = point.map((value, index) => value - renderer.cameraEye[index]);
    const depth = dotVector(relative, basis.forward);
    if (depth <= 0.08) return null;
    const tangent = Math.tan(52 * Math.PI / 360);
    const aspect = width / height;
    const ndcX = dotVector(relative, basis.right) / (depth * tangent * aspect);
    const ndcY = dotVector(relative, basis.up) / (depth * tangent);
    return { x: (ndcX + 1) * width * 0.5, y: (1 - ndcY) * height * 0.5, depth };
  }

  function updateGizmo() {
    if (!gizmo) return;
    const entity = selectedEntity();
    if (!visible || !entity || gizmoDrag || document.pointerLockElement === canvas || !renderer?.cameraEye) {
      gizmo.hidden = true;
      return;
    }
    const center = projectWorldPoint(entity.position);
    if (!center) {
      gizmo.hidden = true;
      return;
    }
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    gizmo.hidden = false;
    gizmo.style.left = canvas.offsetLeft + 'px';
    gizmo.style.top = canvas.offsetTop + 'px';
    gizmo.style.width = width + 'px';
    gizmo.style.height = height + 'px';
    gizmo.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    gizmo.replaceChildren();
    const ns = 'http://www.w3.org/2000/svg';
    const colors = ['#ff5b62', '#64e18d', '#5da8ff'];
    const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const add = (tag, attributes) => {
      const node = document.createElementNS(ns, tag);
      for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
      gizmo.append(node);
      return node;
    };
    add('circle', { cx: center.x, cy: center.y, r: 5, fill: '#f4f6fb', stroke: '#171b23', 'stroke-width': 2, 'pointer-events': 'none' });
    if (transformMode === 'rotate') {
      const rings = [
        { axis: 0, rx: 46, ry: 18, rotate: -22 },
        { axis: 1, rx: 18, ry: 46, rotate: 22 },
        { axis: 2, rx: 35, ry: 35, rotate: 0 }
      ];
      for (const ring of rings) {
        const color = colors[ring.axis];
        const transform = 'rotate(' + ring.rotate + ' ' + center.x + ' ' + center.y + ')';
        add('ellipse', { cx: center.x, cy: center.y, rx: ring.rx, ry: ring.ry, fill: 'none', stroke: color, 'stroke-width': 2.5, transform, 'pointer-events': 'none' });
        const hit = add('ellipse', {
          cx: center.x, cy: center.y, rx: ring.rx, ry: ring.ry,
          fill: 'none', stroke: 'transparent', 'stroke-width': 14, transform,
          'pointer-events': 'stroke', 'data-gizmo-axis': ring.axis,
          'data-gizmo-mode': 'rotate', tabindex: 0
        });
        hit.style.cursor = 'grab';
      }
      return;
    }
    for (let axis = 0; axis < 3; axis++) {
      const endpoint = projectWorldPoint(entity.position.map((value, index) => value + axes[axis][index] * 3.2));
      if (!endpoint) continue;
      const dx = endpoint.x - center.x;
      const dy = endpoint.y - center.y;
      const length = Math.hypot(dx, dy);
      if (length < 7) continue;
      const color = colors[axis];
      add('line', { x1: center.x, y1: center.y, x2: endpoint.x, y2: endpoint.y, stroke: color, 'stroke-width': 3, 'stroke-linecap': 'round', 'pointer-events': 'none' });
      if (transformMode === 'move') {
        add('circle', { cx: endpoint.x, cy: endpoint.y, r: 5, fill: color, stroke: '#111722', 'stroke-width': 1.5, 'pointer-events': 'none' });
      } else {
        add('rect', { x: endpoint.x - 5, y: endpoint.y - 5, width: 10, height: 10, fill: color, stroke: '#111722', 'stroke-width': 1.5, 'pointer-events': 'none' });
      }
      const hit = add('line', {
        x1: center.x, y1: center.y, x2: endpoint.x, y2: endpoint.y,
        stroke: 'transparent', 'stroke-width': 16, 'stroke-linecap': 'round',
        'pointer-events': 'stroke', 'data-gizmo-axis': axis,
        'data-gizmo-mode': transformMode, tabindex: 0
      });
      hit.style.cursor = transformMode === 'move' ? 'grab' : 'nwse-resize';
    }
  }

  function setTransformMode(mode) {
    if (!['move', 'rotate', 'scale'].includes(mode)) return;
    if (terrainMode) stopTerrainMode();
    transformMode = mode;
    root.querySelectorAll('[data-studio-tool-mode]').forEach((button) => {
      const active = button.dataset.studioToolMode === mode;
      button.classList.toggle('is-pressed', active);
      button.setAttribute('aria-pressed', String(active));
    });
    updateGizmo();
    setStatus(mode[0].toUpperCase() + mode.slice(1) + ' tool selected · ' + ({ move: 'W', rotate: 'E', scale: 'R' })[mode] + ' key.');
  }

  function inverseRotateAndScale(vector, entity) {
    let [x, y, z] = vector;
    const [rx, ry, rz] = entity.rotation;
    const cy = Math.cos(ry), sy = Math.sin(ry);
    [x, z] = [cy * x - sy * z, sy * x + cy * z];
    const cx = Math.cos(rx), sx = Math.sin(rx);
    [y, z] = [cx * y + sx * z, -sx * y + cx * z];
    const cz = Math.cos(rz), sz = Math.sin(rz);
    [x, y] = [cz * x + sz * y, -sz * x + cz * y];
    return [x / entity.scale[0], y / entity.scale[1], z / entity.scale[2]];
  }

  function boxRayDistance(origin, direction) {
    let near = 0;
    let far = Infinity;
    for (let axis = 0; axis < 3; axis++) {
      if (Math.abs(direction[axis]) < 1e-8) {
        if (origin[axis] < -0.5 || origin[axis] > 0.5) return null;
        continue;
      }
      const inverse = 1 / direction[axis];
      let first = (-0.5 - origin[axis]) * inverse;
      let second = (0.5 - origin[axis]) * inverse;
      if (first > second) [first, second] = [second, first];
      near = Math.max(near, first);
      far = Math.min(far, second);
      if (far < near) return null;
    }
    return far >= 0 ? Math.max(near, 0) : null;
  }

  function sphereRayDistance(origin, direction) {
    const a = dotVector(direction, direction);
    const b = 2 * dotVector(origin, direction);
    const c = dotVector(origin, origin) - 0.25;
    const discriminant = b * b - 4 * a * c;
    if (discriminant < 0 || a < 1e-10) return null;
    const root = Math.sqrt(discriminant);
    const first = (-b - root) / (2 * a);
    const second = (-b + root) / (2 * a);
    return first > 0 ? first : second > 0 ? second : null;
  }

  function cylinderRayDistance(origin, direction) {
    const hits = [];
    const a = direction[0] ** 2 + direction[2] ** 2;
    const b = 2 * (origin[0] * direction[0] + origin[2] * direction[2]);
    const c = origin[0] ** 2 + origin[2] ** 2 - 0.25;
    const discriminant = b * b - 4 * a * c;
    if (a > 1e-10 && discriminant >= 0) {
      const root = Math.sqrt(discriminant);
      for (const distance of [(-b - root) / (2 * a), (-b + root) / (2 * a)]) {
        const y = origin[1] + direction[1] * distance;
        if (distance > 0 && y >= -0.5 && y <= 0.5) hits.push(distance);
      }
    }
    if (Math.abs(direction[1]) > 1e-10) {
      for (const capY of [-0.5, 0.5]) {
        const distance = (capY - origin[1]) / direction[1];
        const x = origin[0] + direction[0] * distance;
        const z = origin[2] + direction[2] * distance;
        if (distance > 0 && x * x + z * z <= 0.25) hits.push(distance);
      }
    }
    return hits.length ? Math.min(...hits) : null;
  }

  function rayTriangleDistance(origin, direction, a, b, c) {
    const subtract = (left, right) => left.map((value, index) => value - right[index]);
    const cross = (left, right) => [
      left[1] * right[2] - left[2] * right[1],
      left[2] * right[0] - left[0] * right[2],
      left[0] * right[1] - left[1] * right[0]
    ];
    const dot = (left, right) => left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
    const edge1 = subtract(b, a);
    const edge2 = subtract(c, a);
    const h = cross(direction, edge2);
    const determinant = dot(edge1, h);
    if (Math.abs(determinant) < 1e-8) return null;
    const inverse = 1 / determinant;
    const offset = subtract(origin, a);
    const u = inverse * dot(offset, h);
    if (u < 0 || u > 1) return null;
    const q = cross(offset, edge1);
    const v = inverse * dot(direction, q);
    if (v < 0 || u + v > 1) return null;
    const distance = inverse * dot(edge2, q);
    return distance > 0 ? distance : null;
  }

  function wedgeRayDistance(origin, direction) {
    const A = [-0.5, -0.5, -0.5], B = [0.5, -0.5, -0.5];
    const C = [0.5, -0.5, 0.5], D = [-0.5, -0.5, 0.5];
    const E = [-0.5, 0.5, -0.5], F = [0.5, 0.5, -0.5];
    const triangles = [
      [A, B, C], [A, C, D], [A, E, F], [A, F, B],
      [A, D, E], [B, F, C], [E, C, F], [E, D, C]
    ];
    let nearest = Infinity;
    for (const [a, b, c] of triangles) {
      const distance = rayTriangleDistance(origin, direction, a, b, c);
      if (distance !== null && distance < nearest) nearest = distance;
    }
    return Number.isFinite(nearest) ? nearest : null;
  }

  function raycastEntity(clientX, clientY) {
    const basis = cameraBasis();
    if (!basis) return null;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const tangent = Math.tan(52 * Math.PI / 360);
    const ndcX = (px / width) * 2 - 1;
    const ndcY = 1 - (py / height) * 2;
    const direction = normalizeVector([
      basis.forward[0] + basis.right[0] * ndcX * tangent * width / height + basis.up[0] * ndcY * tangent,
      basis.forward[1] + basis.right[1] * ndcX * tangent * width / height + basis.up[1] * ndcY * tangent,
      basis.forward[2] + basis.right[2] * ndcX * tangent * width / height + basis.up[2] * ndcY * tangent
    ]);
    const origin = renderer.cameraEye;
    let nearest = Infinity;
    let picked = null;
    for (const entity of scene.entities) {
      if (!entity.active || (entity.name === 'Spawn' || entity.name.startsWith('Spawn ')) || entity.name.startsWith('Player ')) continue;
      const offset = origin.map((value, index) => value - entity.position[index]);
      const localOrigin = inverseRotateAndScale(offset, entity);
      const localDirection = inverseRotateAndScale(direction, entity);
      let hitDistance;
      if (entity.shape === 'sphere') hitDistance = sphereRayDistance(localOrigin, localDirection);
      else if (entity.shape === 'cylinder') hitDistance = cylinderRayDistance(localOrigin, localDirection);
      else if (entity.shape === 'wedge') hitDistance = wedgeRayDistance(localOrigin, localDirection);
      else hitDistance = boxRayDistance(localOrigin, localDirection);
      if (hitDistance !== null && hitDistance < nearest) {
        nearest = hitDistance;
        picked = entity;
      }
    }
    return picked;
  }

  function focusSelected() {
    const entity = selectedEntity();
    if (!entity) {
      setStatus('Select an object before focusing the camera.', true);
      return;
    }
    cameraFocus = [...entity.position];
    cameraDistance = Math.max(5, Math.min(16, Math.max(...entity.scale) * 2.1 + 3));
    setStatus('Focused camera on ' + entity.name + '.');
  }

  function beginGizmoDrag(event) {
    const handle = event.target.closest?.('[data-gizmo-axis]');
    if (!handle || !selectedEntity()) return;
    event.preventDefault();
    event.stopPropagation();
    const axis = Number(handle.dataset.gizmoAxis);
    const mode = handle.dataset.gizmoMode;
    const entity = selectedEntity();
    const center = projectWorldPoint(entity.position);
    if (!center) return;
    const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const endpoint = projectWorldPoint(entity.position.map((value, index) => value + axes[axis][index] * 3.2));
    const dx = endpoint ? endpoint.x - center.x : 0;
    const dy = endpoint ? endpoint.y - center.y : 0;
    const projectedLength = Math.hypot(dx, dy);
    const rect = canvas.getBoundingClientRect();
    gizmoDrag = {
      pointerId: event.pointerId, axis, mode, center,
      startX: event.clientX, startY: event.clientY,
      startAngle: Math.atan2(event.clientY - (rect.top + center.y), event.clientX - (rect.left + center.x)),
      screenDirection: projectedLength > 1 ? [dx / projectedLength, dy / projectedLength] : [1, 0],
      pixelsPerStud: Math.max(4, projectedLength / 3.2),
      startPosition: [...entity.position],
      startRotation: [...entity.rotation],
      startScale: [...entity.scale]
    };
    try { gizmo.setPointerCapture(event.pointerId); } catch {}
  }

  function moveGizmoDrag(event) {
    if (!gizmoDrag || event.pointerId !== gizmoDrag.pointerId) return;
    event.preventDefault();
    const drag = gizmoDrag;
    const entity = selectedEntity();
    if (!entity) return;
    if (drag.mode === 'rotate') {
      const rect = canvas.getBoundingClientRect();
      const angle = Math.atan2(event.clientY - (rect.top + drag.center.y), event.clientX - (rect.left + drag.center.x));
      let delta = angle - drag.startAngle;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      entity.rotation[drag.axis] = drag.startRotation[drag.axis] + delta;
    } else {
      const deltaX = event.clientX - drag.startX;
      const deltaY = event.clientY - drag.startY;
      const worldDelta = (deltaX * drag.screenDirection[0] + deltaY * drag.screenDirection[1]) / drag.pixelsPerStud;
      if (drag.mode === 'move') {
        let next = drag.startPosition[drag.axis] + worldDelta;
        if (snapSize > 0) next = Math.round(next / snapSize) * snapSize;
        entity.position[drag.axis] = next;
      } else {
        let next = drag.startScale[drag.axis] + worldDelta;
        if (snapSize > 0) next = drag.startScale[drag.axis] + Math.round(worldDelta / snapSize) * snapSize;
        entity.scale[drag.axis] = Math.max(0.05, Math.min(1000, next));
      }
    }
    refreshInspector();
  }

  function finishGizmoDrag(event) {
    if (!gizmoDrag || (event && event.pointerId !== gizmoDrag.pointerId)) return;
    const mode = gizmoDrag.mode;
    gizmoDrag = null;
    markDirty(mode[0].toUpperCase() + mode.slice(1) + ' transform applied.');
    refreshHierarchy();
  }

  function rotateSelected(degrees) {
    updateScene((entity) => {
      entity.rotation[1] += degreesToRadians(degrees);
    }, 'Rotated ' + (selectedEntity()?.name || 'object') + ' by ' + degrees + '°.');
  }

  function scaleSelected(factor) {
    updateScene((entity) => {
      entity.scale = entity.scale.map((value) => Math.max(0.05, Math.min(1000, value * factor)));
    }, factor > 1 ? 'Scaled object up.' : 'Scaled object down.');
  }

  function resetSelectedTransform() {
    updateScene((entity) => {
      entity.position = [0, 0, 0];
      entity.rotation = [0, 0, 0];
      entity.scale = [1, 1, 1];
    }, 'Reset object transform.');
  }

  function addObject(kind) {
    const nextId = scene.entities.reduce((maximum, entity) => Math.max(maximum, entity.id), 0) + 1;
    const current = selectedEntity();
    const basePosition = current ? current.position : [0, 0, 0];
    let entity;
    if (kind === 'spawn') {
      entity = makeEntity(nextId, 'Spawn ' + nextId, [basePosition[0] + 3, 0, basePosition[2]], [1, 1, 1]);
    } else if (kind === 'platform') {
      entity = makeEntity(nextId, 'Platform ' + nextId, [basePosition[0] + 4, 0, basePosition[2]], [8, 1, 8]);
    } else {
      const partNames = { sphere: 'Sphere', cylinder: 'Cylinder', wedge: 'Wedge' };
      const partName = partNames[kind] || 'Part';
      entity = makeEntity(nextId, partName + ' ' + nextId, [basePosition[0] + 3, basePosition[1] + 2, basePosition[2]], [2, 2, 2]);
      entity.shape = ['sphere', 'cylinder', 'wedge'].includes(kind) ? kind : 'block';
      entity.color = defaultStudioColor(partName);
    }
    entity.parentId = selectedFolderId || 0;
    scene.entities.push(entity);
    selectedId = entity.id;
    markDirty('Added ' + entity.name + '.');
    refreshHierarchy();
  }

  function duplicateSelected() {
    const current = selectedEntity();
    if (!current) return;
    const nextId = scene.entities.reduce((maximum, entity) => Math.max(maximum, entity.id), 0) + 1;
    const copy = JSON.parse(JSON.stringify(current));
    copy.id = nextId;
    copy.name = current.name + ' Copy';
    copy.position[0] += 2.5;
    scene.entities.push(copy);
    selectedId = nextId;
    markDirty('Duplicated ' + current.name + '.');
    refreshHierarchy();
  }

  function deleteSelected() {
    const current = selectedEntity();
    if (!current) return;
    scene.entities = scene.entities.filter((entity) => entity.id !== selectedId);
    selectedId = null;
    selectedFolderId = current.parentId || null;
    markDirty('Deleted ' + current.name + '.');
    refreshHierarchy();
  }


  function createFolder() {
    if (scene.folders.length >= 5000) { setStatus('This project already has 5,000 folders.', true); return; }
    let depth = 0;
    let ancestor = folderById(selectedFolderId);
    while (ancestor) {
      if (++depth >= 32) { setStatus('Folder nesting cannot exceed 32 levels.', true); return; }
      ancestor = folderById(ancestor.parentId);
    }
    const nextId = scene.folders.reduce((maximum, folder) => Math.max(maximum, folder.id), 0) + 1;
    const name = window.prompt('Name this folder:', 'New Folder');
    if (name === null) return;
    const safeName = String(name).trim().slice(0, 60);
    if (!safeName) { setStatus('Folder names cannot be empty.', true); return; }
    const parentId = selectedFolderId || 0;
    scene.folders.push({ id: nextId, parentId, name: safeName });
    selectedFolderId = nextId;
    selectedId = null;
    collapsedFolderIds.delete(nextId);
    markDirty('Created folder ' + safeName + '.');
    refreshHierarchy();
  }

  function renameSelectedFolder() {
    const folder = folderById(selectedFolderId);
    if (!folder) { setStatus('Select a folder in Explorer first.', true); return; }
    const name = window.prompt('Rename folder:', folder.name);
    if (name === null) return;
    const nextName = String(name).trim().slice(0, 60);
    if (!nextName) { setStatus('Folder names cannot be empty.', true); return; }
    folder.name = nextName;
    markDirty('Renamed folder to ' + nextName + '.');
    refreshHierarchy();
  }

  function deleteSelectedFolder() {
    const folder = folderById(selectedFolderId);
    if (!folder) { setStatus('Select a folder in Explorer first.', true); return; }
    const parentId = folder.parentId || 0;
    for (const entity of scene.entities) if (entity.parentId === folder.id) entity.parentId = parentId;
    for (const child of scene.folders) if (child.parentId === folder.id) child.parentId = parentId;
    scene.folders = scene.folders.filter((item) => item.id !== folder.id);
    collapsedFolderIds.delete(folder.id);
    selectedFolderId = parentId || null;
    selectedId = null;
    markDirty('Removed folder ' + folder.name + '. Its contents were kept.');
    refreshHierarchy();
  }

  function moveSelectedToFolder(folderId) {
    const entity = selectedEntity();
    const parentId = Number(folderId) || 0;
    if (!entity) return;
    if (parentId && !folderById(parentId)) { refreshInspector(); return; }
    entity.parentId = parentId;
    selectedFolderId = parentId || null;
    markDirty('Moved ' + entity.name + ' to ' + (folderById(parentId)?.name || 'Workspace') + '.');
    refreshHierarchy();
  }

  async function applySelectedScript() {
    const entity = selectedEntity();
    if (!entity || !scriptField) { setStatus('Select an object before editing its Lua script.', true); return; }
    const source = String(scriptField.value || '');
    if (scriptApplyButton) scriptApplyButton.disabled = true;
    if (scriptStatus) scriptStatus.textContent = 'Checking Lua syntax…';
    try {
      if (!validatePortalScript(source)) throw new Error('Lua scripts must be 4,000 characters or less.');
      const validation = await validatePortalLua(source);
      if (!validation.valid) throw new Error(validation.error || 'Lua syntax check failed.');
      entity.scriptSource = source;
      markDirty(source.trim() ? 'Lua script saved on ' + entity.name + '.' : 'Lua script removed from ' + entity.name + '.');
      if (scriptStatus) scriptStatus.textContent = source.trim() ? 'Lua script saved. It will run in Playtest.' : 'No Lua script attached.';
    } catch (error) {
      if (scriptStatus) scriptStatus.textContent = error.message || 'Lua validation failed.';
      setStatus(error.message || 'Could not save this Lua script.', true);
    } finally {
      if (scriptApplyButton) scriptApplyButton.disabled = false;
    }
  }

  function useScriptExample() {
    if (!selectedEntity() || !scriptField) { setStatus('Select an object before adding a Lua script.', true); return; }
    scriptField.value = 'local spinSpeed = math.rad(35)\\n\\nfunction onStart()\\n  print("Portal Lua started")\\n  part:SetColor("#f4b942")\\nend\\n\\nfunction onUpdate(dt)\\n  part:Rotate(0, spinSpeed * dt, 0)\\nend';
    if (scriptStatus) scriptStatus.textContent = 'Lua example loaded. Click Apply script to compile and save it.';
  }

  function newProject() {
    if (dirty && !window.confirm('Start a new world? Unsaved changes in this draft will be replaced.')) return;
    scene = createStudioScene();
    selectedFolderId = null;
    collapsedFolderIds.clear();
    captureHistory();
    title = 'Untitled world';
    nameField.value = title;
    descriptionField.value = '';
    selectedId = 1;
    dirty = false;
    renderer?.resetCamera();
    refreshHierarchy();
    saveDraft(false);
    setStatus('New world created. Add parts from the Explorer.');
  }

  async function importProject(file) {
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) {
      setStatus('Project files must be 12 MB or smaller.', true);
      return;
    }
    try {
      const text = await file.text();
      const imported = parseScene(text);
      serializeStudioScene(imported);
      scene = imported;
      selectedFolderId = null;
      collapsedFolderIds.clear();
      title = safeName(file.name.replace(/\.(cpworld|world)$/i, ''));
      nameField.value = title;
      selectedId = scene.entities[0]?.id ?? null;
      dirty = true;
      renderer?.resetCamera();
      refreshHierarchy();
      markDirty('Imported ' + file.name + '.');
    } catch (error) {
      setStatus(error.message || 'Could not import that project file.', true);
    }
  }

  function exportProject() {
    try {
      const text = serializeStudioScene(scene);
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = safeName(nameField.value).replace(/[^A-Za-z0-9_-]+/g, '-') + '.cpworld';
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus('Exported ' + link.download + '.');
    } catch (error) {
      setStatus(error.message || 'Could not export this project.', true);
    }
  }

  function renderFrame(timestamp) {
    if (!visible) return;
    const dt = previousFrame === 0 ? 1 / 60 : Math.min((timestamp - previousFrame) / 1000, 0.05);
    previousFrame = timestamp;
    try {
      if (!renderer) renderer = new PortalRenderer(canvas);
      renderer.render(scene, {
        position: cameraFocus || [0, 0, 0],
        yaw: -cameraYaw,
        pitch: cameraPitch,
        facingYaw: 0,
        grounded: true
      }, dt, [], {
        targetHeight: cameraFocus ? 0 : 0.8,
        cameraDistance,
        fieldOfView: 52,
        smoothTime: 0.12,
        showLocalAvatar: false,
        clearColor: [0.055, 0.075, 0.12, 1]
      });
    } catch (error) {
      setStatus('The Studio viewport could not start: ' + (error.message || 'WebGL error'), true);
      visible = false;
      return;
    }
    updateGizmo();
    frameId = window.requestAnimationFrame(renderFrame);
  }

  function setVisible(nextVisible) {
    visible = Boolean(nextVisible);
    if (!visible) {
      if (document.pointerLockElement === canvas) document.exitPointerLock?.();
      if (frameId) window.cancelAnimationFrame(frameId);
      frameId = 0;
      previousFrame = 0;
      return;
    }
    if (!renderer) {
      try {
        renderer = new PortalRenderer(canvas);
      } catch (error) {
        setStatus(error.message || 'WebGL could not start.', true);
        visible = false;
        return;
      }
    }
    previousFrame = 0;
    if (!frameId) frameId = window.requestAnimationFrame(renderFrame);
  }

  hierarchy.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-entity-id]');
    if (!button) return;
    selectedId = Number(button.dataset.entityId);
    selectedFolderId = selectedEntity()?.parentId || null;
    refreshHierarchy();
  });

  root.querySelectorAll('[data-studio-add]').forEach((button) => {
    button.addEventListener('click', () => addObject(button.dataset.studioAdd));
  });
  root.querySelectorAll('[data-studio-ribbon-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.studioRibbonTab;
      root.querySelectorAll('[data-studio-ribbon-tab]').forEach((item) => {
        const active = item === tab;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-selected', String(active));
      });
      root.querySelectorAll('[data-studio-ribbon-panel]').forEach((panel) => {
        const active = panel.dataset.studioRibbonPanel === target;
        panel.hidden = !active;
        panel.classList.toggle('is-active', active);
      });
    });
  });
  const panels = {
    toolbox: root.querySelector('#studioToolbox'),
    explorer: root.querySelector('#studioExplorerPanel'),
    properties: root.querySelector('#studioPropertiesPanel')
  };
  function syncPanelButtons() {
    root.querySelectorAll('[data-studio-panel-toggle]').forEach((button) => {
      const panel = panels[button.dataset.studioPanelToggle];
      const isVisible = Boolean(panel && !panel.hidden);
      button.setAttribute('aria-pressed', String(isVisible));
      button.classList.toggle('is-pressed', isVisible);
    });
  }
  root.querySelectorAll('[data-studio-panel-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      const name = button.dataset.studioPanelToggle;
      const panel = panels[name];
      if (!panel) return;
      panel.hidden = !panel.hidden;
      workspace.classList.toggle(name + '-hidden', panel.hidden);
      workspace.classList.toggle('toolbox-hidden', Boolean(panels.toolbox?.hidden));
      workspace.classList.toggle('explorer-hidden', Boolean(panels.explorer?.hidden));
      workspace.classList.toggle('properties-hidden', Boolean(panels.properties?.hidden));
      syncPanelButtons();
    });
  });
  toolboxSearch?.addEventListener('input', () => {
    const query = toolboxSearch.value.trim().toLocaleLowerCase();
    root.querySelectorAll('[data-studio-tool]').forEach((tool) => {
      tool.hidden = Boolean(query) && !tool.dataset.studioTool.includes(query);
    });
  });
  undoButton?.addEventListener('click', () => travelHistory(-1));
  redoButton?.addEventListener('click', () => travelHistory(1));
  snapField?.addEventListener('change', () => {
    snapSize = Number(snapField.value);
    for (const input of inspector.querySelectorAll('[data-transform^="position."]')) {
      input.step = snapSize > 0 ? String(snapSize) : '0.1';
    }
    setStatus(snapSize > 0 ? 'Position snapping: ' + snapSize + ' studs.' : 'Position snapping disabled.');
  });
  hierarchySearch?.addEventListener('input', refreshHierarchy);
  resetViewButton?.addEventListener('click', resetView);
  resetViewQuickButton?.addEventListener('click', resetView);
  root.querySelector('#studioRotateLeftButton')?.addEventListener('click', () => rotateSelected(-90));
  root.querySelector('#studioRotateRightButton')?.addEventListener('click', () => rotateSelected(90));
  root.querySelector('#studioScaleDownButton')?.addEventListener('click', () => scaleSelected(0.5));
  root.querySelector('#studioScaleUpButton')?.addEventListener('click', () => scaleSelected(2));
  root.querySelector('#studioResetTransformButton')?.addEventListener('click', resetSelectedTransform);
  root.querySelector('#studioRenameSelectedButton')?.addEventListener('click', () => {
    const nameInput = root.querySelector('#studioObjectName');
    if (!inspector.hidden && nameInput) { nameInput.focus(); nameInput.select(); }
    else setStatus('Select an object in Explorer first.', true);
  });
  root.querySelector('#studioDeleteSelectedButton')?.addEventListener('click', deleteSelected);
  root.querySelector('#studioNewFolderButton')?.addEventListener('click', createFolder);
  root.querySelector('#studioRenameFolderButton')?.addEventListener('click', renameSelectedFolder);
  root.querySelector('#studioDeleteFolderButton')?.addEventListener('click', deleteSelectedFolder);
  parentFolderField?.addEventListener('change', () => moveSelectedToFolder(parentFolderField.value));
  scriptApplyButton?.addEventListener('click', applySelectedScript);
  scriptExampleButton?.addEventListener('click', useScriptExample);
  terrainEnableButton?.addEventListener('click', () => {
    scene.terrain.enabled = !scene.terrain.enabled;
    terrainEnableButton.textContent = scene.terrain.enabled ? 'Disable terrain' : 'Enable terrain';
    renderer?.invalidateTerrain?.(scene.terrain);
    markDirty(scene.terrain.enabled ? 'Terrain enabled.' : 'Terrain disabled.');
  });
  const terrainRadiusOutput = root.querySelector('#studioTerrainRadiusValue');
  const terrainStrengthOutput = root.querySelector('#studioTerrainStrengthValue');
  terrainRadiusField?.addEventListener('input', () => {
    terrainRadius = Math.max(1, Math.min(24, Number(terrainRadiusField.value) || 4));
    if (terrainRadiusOutput) terrainRadiusOutput.value = String(terrainRadius);
  });
  terrainStrengthField?.addEventListener('input', () => {
    terrainStrength = Math.max(0.1, Math.min(3, Number(terrainStrengthField.value) || 0.8));
    if (terrainStrengthOutput) terrainStrengthOutput.value = terrainStrength.toFixed(1);
  });
  if (terrainRadiusOutput) terrainRadiusOutput.value = String(terrainRadius);
  if (terrainStrengthOutput) terrainStrengthOutput.value = terrainStrength.toFixed(1);
  root.querySelectorAll('[data-studio-terrain-tool]').forEach((button) => {
    button.addEventListener('click', () => setTerrainTool(button.dataset.studioTerrainTool));
  });
  root.querySelector('#studioTerrainStopButton')?.addEventListener('click', stopTerrainMode);
  root.querySelector('#studioDuplicateButton').addEventListener('click', duplicateSelected);
  root.querySelector('#studioDeleteButton').addEventListener('click', deleteSelected);
  root.querySelector('#studioNewButton').addEventListener('click', newProject);
  root.querySelector('#studioSaveButton').addEventListener('click', () => saveDraft(true));
  root.querySelector('#studioExportButton').addEventListener('click', exportProject);
  root.querySelector('#studioImportButton').addEventListener('click', () => root.querySelector('#studioImportInput').click());
  root.querySelector('#studioImportInput').addEventListener('change', (event) => {
    void importProject(event.target.files?.[0]);
    event.target.value = '';
  });
  root.querySelector('#studioPlaytestButton').addEventListener('click', () => {
    try {
      const sceneCopy = copyScene(scene);
      onPlaytest(sceneCopy, safeName(nameField.value));
    } catch (error) {
      setStatus(error.message || 'Could not start this playtest.', true);
    }
  });
  publishButton.addEventListener('click', async () => {
    publishButton.disabled = true;
    try {
      const sceneCopy = copyScene(scene);
      const message = await onRequestPublish(sceneCopy, safeName(nameField.value), descriptionField.value.trim());
      setStatus(message || 'Your game is waiting for review.');
    } catch (error) {
      setStatus(error.message || 'Could not submit this publishing request.', true);
    } finally {
      publishButton.disabled = false;
    }
  });
  descriptionField.addEventListener('input', () => markDirty('Project description changed.'));
  nameField.addEventListener('change', () => {
    title = safeName(nameField.value);
    nameField.value = title;
    markDirty('Project name changed.');
  });
  root.querySelector('#studioObjectName').addEventListener('change', (event) => {
    updateScene((entity) => { entity.name = String(event.target.value || '').trim().slice(0, 80) || 'Unnamed object'; }, 'Object renamed.');
  });
  root.querySelector('#studioObjectActive').addEventListener('change', (event) => {
    updateScene((entity) => { entity.active = event.target.checked; }, 'Object visibility updated.');
  });
  shapeField?.addEventListener('change', () => {
    if (!['block', 'sphere', 'cylinder', 'wedge'].includes(shapeField.value)) return refreshInspector();
    updateScene((entity) => { entity.shape = shapeField.value; }, 'Part shape updated.');
  });
  colorField?.addEventListener('change', () => {
    if (!/^#[0-9a-f]{6}$/i.test(colorField.value)) return refreshInspector();
    updateScene((entity) => { entity.color = colorField.value.toLowerCase(); }, 'Part colour updated.');
  });
  materialField?.addEventListener('change', () => {
    if (!['plastic', 'smoothplastic', 'metal', 'neon'].includes(materialField.value)) return refreshInspector();
    updateScene((entity) => { entity.material = materialField.value; }, 'Part material updated.');
  });
  inspector.addEventListener('change', (event) => {
    const input = event.target.closest('[data-transform]');
    if (!input) return;
    const [key, indexText] = input.dataset.transform.split('.');
    const index = Number(indexText);
    const value = Number(input.value);
    if (!Number.isFinite(value)) {
      refreshInspector();
      setStatus('Enter a valid number.', true);
      return;
    }
    if (key === 'scale' && Math.abs(value) < 0.05) {
      refreshInspector();
      setStatus('Object size must be at least 0.05.', true);
      return;
    }
    const snappedValue = key === 'position' && snapSize > 0
      ? Math.round(value / snapSize) * snapSize
      : value;
    const storedValue = key === 'rotation' ? degreesToRadians(snappedValue) : snappedValue;
    updateScene((entity) => { entity[key][index] = storedValue; }, 'Object transform updated.');
  });

  function terrainHeightAt(x, z) {
    const terrain = scene.terrain;
    const gx = x / terrain.cellSize + (terrain.width - 1) * 0.5;
    const gz = z / terrain.cellSize + (terrain.depth - 1) * 0.5;
    if (gx < 0 || gz < 0 || gx > terrain.width - 1 || gz > terrain.depth - 1) return -Infinity;
    const x0 = Math.floor(gx), z0 = Math.floor(gz);
    const tx = gx - x0, tz = gz - z0;
    const at = (ix, iz) => terrain.heights[iz * terrain.width + ix] ?? 0;
    const x1 = Math.min(terrain.width - 1, x0 + 1);
    const z1 = Math.min(terrain.depth - 1, z0 + 1);
    const a = at(x0, z0) * (1 - tx) + at(x1, z0) * tx;
    const b = at(x0, z1) * (1 - tx) + at(x1, z1) * tx;
    return a * (1 - tz) + b * tz;
  }

  function raycastTerrain(clientX, clientY) {
    const basis = cameraBasis();
    if (!basis) return null;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, rect.width), height = Math.max(1, rect.height);
    const px = clientX - rect.left, py = clientY - rect.top;
    const tangent = Math.tan(52 * Math.PI / 360);
    const ndcX = (px / width) * 2 - 1, ndcY = 1 - (py / height) * 2;
    const direction = normalizeVector([
      basis.forward[0] + basis.right[0] * ndcX * tangent * width / height + basis.up[0] * ndcY * tangent,
      basis.forward[1] + basis.right[1] * ndcX * tangent * width / height + basis.up[1] * ndcY * tangent,
      basis.forward[2] + basis.right[2] * ndcX * tangent * width / height + basis.up[2] * ndcY * tangent
    ]);
    const origin = renderer.cameraEye;
    if (!scene.terrain.enabled) {
      if (Math.abs(direction[1]) < 1e-6) return null;
      const distance = -origin[1] / direction[1];
      if (distance <= 0) return null;
      return [origin[0] + direction[0] * distance, origin[2] + direction[2] * distance];
    }
    for (let distance = 0.2; distance <= 250; distance += 0.3) {
      const x = origin[0] + direction[0] * distance;
      const y = origin[1] + direction[1] * distance;
      const z = origin[2] + direction[2] * distance;
      const heightAtPoint = terrainHeightAt(x, z);
      if (Number.isFinite(heightAtPoint) && y <= heightAtPoint + 0.05) return [x, z];
    }
    return null;
  }

  function applyTerrainBrush(event) {
    const point = raycastTerrain(event.clientX, event.clientY);
    if (!point) return;
    const terrain = scene.terrain;
    terrain.enabled = true;
    if (terrainTool === 'paint') {
      terrain.color = String(terrainColorField?.value || '#4f956b').toLowerCase();
      renderer?.invalidateTerrain?.(terrain);
      return;
    }
    const width = terrain.width, depth = terrain.depth, cellSize = terrain.cellSize;
    const centerX = point[0] / cellSize + (width - 1) * 0.5;
    const centerZ = point[1] / cellSize + (depth - 1) * 0.5;
    const minX = Math.max(0, Math.floor(centerX - terrainRadius / cellSize));
    const maxX = Math.min(width - 1, Math.ceil(centerX + terrainRadius / cellSize));
    const minZ = Math.max(0, Math.floor(centerZ - terrainRadius / cellSize));
    const maxZ = Math.min(depth - 1, Math.ceil(centerZ + terrainRadius / cellSize));
    const centerCellX = Math.max(0, Math.min(width - 1, Math.round(centerX)));
    const centerCellZ = Math.max(0, Math.min(depth - 1, Math.round(centerZ)));
    const flattenTarget = terrain.heights[centerCellZ * width + centerCellX] || 0;
    const previous = terrain.heights.slice();
    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        const distance = Math.hypot(x - centerX, z - centerZ) * cellSize;
        if (distance > terrainRadius) continue;
        const linearFalloff = Math.max(0, 1 - distance / terrainRadius);
        const falloff = linearFalloff * linearFalloff * (3 - 2 * linearFalloff);
        const index = z * width + x;
        let next = previous[index];
        if (terrainTool === 'raise') next += terrainStrength * falloff;
        else if (terrainTool === 'lower') next -= terrainStrength * falloff;
        else if (terrainTool === 'flatten') next += (flattenTarget - next) * Math.min(1, terrainStrength * 0.35 * falloff);
        else if (terrainTool === 'smooth') {
          let sum = 0, count = 0;
          for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, nz = z + dz;
            if (nx < 0 || nz < 0 || nx >= width || nz >= depth) continue;
            sum += previous[nz * width + nx];
            count++;
          }
          next += (sum / Math.max(1, count) - next) * Math.min(1, terrainStrength * 0.3 * falloff);
        }
        terrain.heights[index] = Math.max(-40, Math.min(100, next));
      }
    }
    renderer?.invalidateTerrain?.(terrain);
  }

  function finishTerrainStroke() {
    if (!terrainStroke) return;
    terrainStroke = false;
    markDirty(terrainTool === 'paint' ? 'Terrain colour painted.' : 'Terrain sculpting applied.');
  }

  function setTerrainTool(tool) {
    if (!['raise', 'lower', 'smooth', 'flatten', 'paint'].includes(tool)) return;
    terrainTool = tool;
    terrainMode = true;
    root.querySelectorAll('[data-studio-terrain-tool]').forEach((button) => {
      const active = button.dataset.studioTerrainTool === tool;
      button.classList.toggle('is-pressed', active);
      button.setAttribute('aria-pressed', String(active));
    });
    if (terrainModeLabel) terrainModeLabel.textContent = 'Sculpting: ' + tool;
    canvas.classList.add('is-terrain-mode');
    setStatus(tool === 'paint' ? 'Terrain paint tool · click to apply the selected colour to the whole terrain.' : 'Terrain ' + tool + ' brush · click and drag in the viewport.');
  }

  function stopTerrainMode() {
    terrainMode = false;
    finishTerrainStroke();
    canvas.classList.remove('is-terrain-mode');
    root.querySelectorAll('[data-studio-terrain-tool]').forEach((button) => {
      button.classList.remove('is-pressed');
      button.setAttribute('aria-pressed', 'false');
    });
    if (terrainModeLabel) terrainModeLabel.textContent = 'Selection mode';
    setStatus('Terrain editing stopped. Viewport selection is active.');
  }

  function orbitCamera(dx, dy) {
    cameraYaw += dx * 0.008;
    cameraPitch = Math.max(-0.2, Math.min(1.05, cameraPitch + dy * 0.006));
  }

  function setCapturedCursorPosition(x, y) {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    capturedCursorPosition = {
      x: Math.max(0, Math.min(width, x)),
      y: Math.max(0, Math.min(height, y))
    };
    if (capturedCursor) {
      capturedCursor.style.left = (canvas.offsetLeft + capturedCursorPosition.x) + 'px';
      capturedCursor.style.top = (canvas.offsetTop + capturedCursorPosition.y) + 'px';
    }
  }

  function updateMouseLockButton(locked) {
    if (!mouseLockButton) return;
    if (capturedCursor) capturedCursor.hidden = !locked;
    mouseLockButton.textContent = locked ? 'Release mouse' : 'Lock mouse';
    mouseLockButton.setAttribute('aria-pressed', String(locked));
    mouseLockButton.title = locked
      ? 'Release mouse capture (Esc also releases it)'
      : 'Capture mouse for Studio camera controls';
    canvas.classList.toggle('is-pointer-locked', locked);
  }

  function requestStudioMouseLock() {
    if (!visible) {
      setStatus('Open Studio before capturing the mouse.', true);
      return;
    }
    if (document.pointerLockElement === canvas) {
      document.exitPointerLock?.();
      return;
    }
    if (typeof canvas.requestPointerLock !== 'function') {
      setStatus('Mouse capture is not supported in this browser.', true);
      return;
    }
    try {
      const result = canvas.requestPointerLock();
      if (result && typeof result.catch === 'function') {
        result.catch((error) => setStatus(error?.message || 'The browser could not capture the mouse.', true));
      }
    } catch (error) {
      setStatus(error?.message || 'The browser could not capture the mouse.', true);
    }
  }

  mouseLockButton?.addEventListener('click', requestStudioMouseLock);
  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === canvas;
    updateMouseLockButton(locked);
    if (locked) {
      if (gizmo) gizmo.hidden = true;
      setCapturedCursorPosition(canvas.clientWidth / 2, canvas.clientHeight / 2);
      setStatus('Mouse captured · visible cursor follows movement · press Esc to release.');
    } else if (visible && mouseLockButton) {
      updateGizmo();
      setStatus('Mouse released. Click Lock mouse to capture it again.');
    }
  });
  document.addEventListener('pointerlockerror', () => {
    updateMouseLockButton(false);
    if (visible) setStatus('Mouse capture was blocked by the browser.', true);
  });

  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  canvas.addEventListener('pointerdown', (event) => {
    if (document.pointerLockElement === canvas) return;
    if (terrainMode && event.button === 0) {
      event.preventDefault();
      terrainStroke = true;
      captureHistory();
      try { canvas.setPointerCapture(event.pointerId); } catch {}
      applyTerrainBrush(event);
      return;
    }
    if (event.button === 0 && !event.altKey) {
      const picked = raycastEntity(event.clientX, event.clientY);
      selectedId = picked?.id ?? null;
      selectedFolderId = picked?.parentId || null;
      refreshHierarchy();
      setStatus(picked ? 'Selected ' + picked.name + '. Press W, E or R to transform it.' : 'Selection cleared.');
      return;
    }
    if (event.button !== 1 && event.button !== 2 && !(event.button === 0 && event.altKey)) return;
    dragPointer = event.pointerId;
    lastPointer = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add('is-dragging');
  });
  canvas.addEventListener('pointermove', (event) => {
    if (terrainStroke) {
      event.preventDefault();
      applyTerrainBrush(event);
      return;
    }
    if (document.pointerLockElement === canvas) {
      const dx = Number(event.movementX) || 0;
      const dy = Number(event.movementY) || 0;
      orbitCamera(dx, dy);
      setCapturedCursorPosition(capturedCursorPosition.x + dx, capturedCursorPosition.y + dy);
      return;
    }
    if (event.pointerId !== dragPointer || !lastPointer) return;
    const dx = event.clientX - lastPointer.x;
    const dy = event.clientY - lastPointer.y;
    orbitCamera(dx, dy);
    lastPointer = { x: event.clientX, y: event.clientY };
  });
  const releasePointer = (event) => {
    if (terrainStroke) {
      finishTerrainStroke();
      return;
    }
    if (event.pointerId !== dragPointer) return;
    dragPointer = null;
    lastPointer = null;
    canvas.classList.remove('is-dragging');
  };
  canvas.addEventListener('pointerup', releasePointer);
  gizmo?.addEventListener('pointerdown', beginGizmoDrag);
  gizmo?.addEventListener('pointermove', moveGizmoDrag);
  gizmo?.addEventListener('pointerup', finishGizmoDrag);
  gizmo?.addEventListener('pointercancel', finishGizmoDrag);
  gizmo?.addEventListener('lostpointercapture', finishGizmoDrag);
  root.querySelectorAll('[data-studio-tool-mode]').forEach((button) => {
    button.addEventListener('click', () => setTransformMode(button.dataset.studioToolMode));
  });
  canvas.addEventListener('pointercancel', releasePointer);
  canvas.addEventListener('lostpointercapture', releasePointer);
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    cameraDistance = Math.max(4, Math.min(16, cameraDistance + event.deltaY * 0.012));
  }, { passive: false });

  window.addEventListener('keydown', (event) => {
    if (!visible || event.defaultPrevented) return;
    const target = event.target;
    if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    const modifier = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (modifier && key === 'z') {
      event.preventDefault();
      travelHistory(event.shiftKey ? 1 : -1);
      return;
    }
    if (modifier && key === 'y') {
      event.preventDefault();
      travelHistory(1);
      return;
    }
    if (modifier && key === 'd') {
      event.preventDefault();
      duplicateSelected();
      return;
    }
    if (modifier && key === 's') {
      event.preventDefault();
      saveDraft(true);
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      deleteSelected();
      return;
    }
    if (key === 'w' || key === 'e' || key === 'r') {
      event.preventDefault();
      setTransformMode(key === 'w' ? 'move' : key === 'e' ? 'rotate' : 'scale');
      return;
    }
    if (key === 'f') {
      event.preventDefault();
      focusSelected();
      return;
    }
    if (event.key === 'F2') {
      event.preventDefault();
      const nameInput = root.querySelector('#studioObjectName');
      if (nameInput && !nameInput.disabled && !inspector.hidden) {
        nameInput.focus();
        nameInput.select();
      }
    }
  });

  if (terrainEnableButton) terrainEnableButton.textContent = scene.terrain.enabled ? 'Disable terrain' : 'Enable terrain';
  workspace?.classList.toggle('toolbox-hidden', Boolean(panels.toolbox?.hidden));
  workspace?.classList.toggle('explorer-hidden', Boolean(panels.explorer?.hidden));
  workspace?.classList.toggle('properties-hidden', Boolean(panels.properties?.hidden));
  syncPanelButtons();
  refreshHierarchy();
  loadSavedDraft();
  captureHistory();
  updateHistoryControls();

  return {
    setVisible,
    getScene: () => copyScene(scene),
    save: () => saveDraft(true)
  };
}
