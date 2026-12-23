import { PortalRenderer } from './renderer.js';
import { parseScene } from './scene.js';

const STORAGE_KEY = 'portal.studio.draft.v1';
const DEFAULT_GRID_SIZE = 17;

export function radiansToDegrees(value) {
  return Number(value) * 180 / Math.PI;
}

export function degreesToRadians(value) {
  return Number(value) * Math.PI / 180;
}

export function createStudioScene() {
  const row = Array(DEFAULT_GRID_SIZE).fill('0').join(' ');
  const heights = Array(DEFAULT_GRID_SIZE).fill(row).join('\n');
  return parseScene([
    'CODEPILOT_SCENE 2',
    '2',
    '1 1 "Spawn" 0 0 5 0 0 0 1 1 1',
    '2 1 "Baseplate" 0 -0.5 0 0 0 0 64 1 64',
    'TERRAIN 0 17 17 2',
    heights
  ].join('\n'));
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
    return [id, active, quote(name), ...vectors.flat()].join(' ');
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
  const lines = [
    'CODEPILOT_SCENE 2',
    String(entities.length),
    ...entities,
    ['TERRAIN', terrain.enabled ? 1 : 0, width, depth, cellSize].join(' ')
  ];
  for (let z = 0; z < depth; z++) {
    lines.push(heights.slice(z * width, (z + 1) * width).map(Number).join(' '));
  }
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
  return { id, active: true, name, position: [...position], rotation: [0, 0, 0], scale: [...scale] };
}

export function initPortalStudio({ onPlaytest = () => {}, onRequestPublish = async () => {
  throw new Error('Studio publishing is not connected yet.');
} } = {}) {
  const root = document.querySelector('#studioView');
  if (!root) return { setVisible() {} };
  const canvas = root.querySelector('#studioCanvas');
  const capturedCursor = root.querySelector('#studioCapturedCursor');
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

  function setStatus(message, isError = false) {
    status.textContent = message;
    status.classList.toggle('error', isError);
    viewportStatus.textContent = isError ? 'Check project' : 'Editing';
  }

  function refreshHierarchy() {
    hierarchy.replaceChildren();
    countLabel.textContent = scene.entities.length + (scene.entities.length === 1 ? ' object' : ' objects');
    const filter = String(hierarchySearch?.value || '').trim().toLocaleLowerCase();
    for (const entity of scene.entities) {
      const button = document.createElement('button');
      button.hidden = Boolean(filter) && !entity.name.toLocaleLowerCase().includes(filter);
      button.type = 'button';
      button.dataset.entityId = String(entity.id);
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', String(entity.id === selectedId));
      button.classList.toggle('selected', entity.id === selectedId);
      const label = document.createElement('span');
      label.textContent = entity.name;
      button.append(label);
      hierarchy.append(button);
    }
    refreshInspector();
  }

  function refreshInspector() {
    const entity = selectedEntity();
    noSelection.hidden = Boolean(entity);
    inspector.hidden = !entity;
    if (!entity) {
      selectedType.textContent = '—';
      return;
    }
    selectedType.textContent = 'OBJECT';
    root.querySelector('#studioObjectName').value = entity.name;
    root.querySelector('#studioObjectActive').checked = entity.active !== false;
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
    renderer?.resetCamera();
    setStatus('Viewport camera reset.');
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
      entity = makeEntity(nextId, 'Part ' + nextId, [basePosition[0] + 3, basePosition[1] + 2, basePosition[2]], [2, 2, 2]);
    }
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
    selectedId = scene.entities[0]?.id ?? null;
    markDirty('Deleted ' + current.name + '.');
    refreshHierarchy();
  }

  function newProject() {
    if (dirty && !window.confirm('Start a new world? Unsaved changes in this draft will be replaced.')) return;
    scene = createStudioScene();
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
        position: [0, 0, 0],
        yaw: -cameraYaw,
        pitch: cameraPitch,
        facingYaw: 0,
        grounded: true
      }, dt, [], {
        targetHeight: 0.8,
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
      setCapturedCursorPosition(canvas.clientWidth / 2, canvas.clientHeight / 2);
      setStatus('Mouse captured · visible cursor follows movement · press Esc to release.');
    } else if (visible && mouseLockButton) {
      setStatus('Mouse released. Click Lock mouse to capture it again.');
    }
  });
  document.addEventListener('pointerlockerror', () => {
    updateMouseLockButton(false);
    if (visible) setStatus('Mouse capture was blocked by the browser.', true);
  });

  canvas.addEventListener('pointerdown', (event) => {
    if (document.pointerLockElement === canvas) return;
    if (event.button !== 0) return;
    dragPointer = event.pointerId;
    lastPointer = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add('is-dragging');
  });
  canvas.addEventListener('pointermove', (event) => {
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
    if (event.pointerId !== dragPointer) return;
    dragPointer = null;
    lastPointer = null;
    canvas.classList.remove('is-dragging');
  };
  canvas.addEventListener('pointerup', releasePointer);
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
    if (event.key === 'F2') {
      event.preventDefault();
      const nameInput = root.querySelector('#studioObjectName');
      if (nameInput && !nameInput.disabled && !inspector.hidden) {
        nameInput.focus();
        nameInput.select();
      }
    }
  });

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
