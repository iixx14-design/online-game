import { PortalRenderer } from './renderer.js';

const $ = (selector) => document.querySelector(selector);
const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULTS = Object.freeze({
  face: 'face-classic',
  hair: 'hair-short',
  torso: 'torso-portal-tee',
  pants: 'pants-classic',
  accessory: 'accessory-none'
});
const LABELS = Object.freeze({
  face: 'Face',
  hair: 'Hair',
  torso: 'Torso',
  pants: 'Pants',
  accessory: 'Accessory'
});

function svgNode(parent, tag, attrs = {}) {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  parent.append(element);
  return element;
}

function itemArtwork(item) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 84 72');
  svg.setAttribute('class', 'avatar-item-art');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${item.name} preview`);
  const primary = item.color || '#735BEE';
  const secondary = item.secondaryColor || '#D9A780';
  const dark = '#20283B';
  const skin = item.category === 'face' ? primary : '#D9A780';
  const rect = (x,y,width,height,fill,rx=4,extra={}) => svgNode(svg,'rect',{x,y,width,height,rx,fill,...extra});
  const circle = (cx,cy,r,fill,extra={}) => svgNode(svg,'circle',{cx,cy,r,fill,...extra});
  const path = (d,fill,extra={}) => svgNode(svg,'path',{d,fill,...extra});

  if (item.category === 'face') {
    rect(23,7,38,56,skin,13);
    if (item.style === 'cool') {
      rect(27,26,13,7,dark,3);
      rect(45,26,13,7,dark,3);
      rect(39,28,7,2,dark,1);
    } else {
      if (item.style === 'wink' || item.style === 'sleepy') rect(30,29,8,2,dark,1);
      else circle(34,29,2.4,dark);
      if (item.style === 'sleepy') rect(47,29,8,2,dark,1);
      else circle(50,29,2.4,dark);
    }
    path('M35 44 Q42 50 49 44','none',{stroke:'#6F3E3A','stroke-width':2.4,'stroke-linecap':'round'});
  } else if (item.category === 'hair') {
    rect(24,22,36,39,'#D9A780',11);
    if (item.style === 'spiky') {
      path('M22 29 L24 9 L34 20 L39 2 L46 19 L58 7 L62 31 Z',primary);
    } else if (item.style === 'curly') {
      circle(29,20,10,primary); circle(42,14,11,primary); circle(55,20,10,primary);
      rect(25,20,34,11,primary,7);
    } else if (item.style === 'swept') {
      path('M22 31 Q18 6 43 7 Q62 7 63 24 Q50 20 40 25 Q32 30 22 31 Z',primary);
    } else {
      path('M23 31 Q20 9 42 8 Q63 8 61 31 L54 25 L29 26 Z',primary);
    }
  } else if (item.category === 'torso') {
    rect(16,19,52,43,primary,10);
    rect(7,22,14,33,primary,6);
    rect(63,22,14,33,primary,6);
    if (item.style === 'hoodie') {
      path('M28 20 Q42 4 56 20 L52 27 Q42 20 32 27 Z',secondary);
      rect(30,43,24,12,secondary,4);
      rect(40,25,3,18,secondary,1);
    } else if (item.style === 'bomber') {
      rect(40,20,3,42,secondary,1);
      rect(17,25,12,4,secondary,2);
      rect(55,25,12,4,secondary,2);
      rect(18,54,10,3,secondary,1);
      rect(56,54,10,3,secondary,1);
    } else {
      path('M34 23 L50 23 L42 34 Z',secondary);
      rect(39,35,6,9,secondary,2);
    }
  } else if (item.category === 'pants') {
    rect(20,8,44,12,primary,4);
    path('M21 19 L41 19 L39 65 L20 65 Z',primary);
    path('M43 19 L63 19 L64 65 L45 65 Z',primary);
    if (item.style === 'cargo') {
      rect(20,36,12,12,secondary,3);
      rect(52,36,12,12,secondary,3);
    } else if (item.style === 'track') {
      rect(27,24,3,36,secondary,1);
      rect(54,24,3,36,secondary,1);
    }
  } else if (item.category === 'accessory') {
    if (item.style === 'cap') {
      path('M18 37 Q20 12 42 11 Q64 12 66 37 Z',primary);
      path('M13 37 Q42 31 72 39 Q46 49 13 40 Z',secondary);
    } else if (item.style === 'headphones') {
      path('M20 43 L20 29 Q20 7 42 7 Q64 7 64 29 L64 43', 'none',{stroke:primary,'stroke-width':9,'stroke-linecap':'round'});
      rect(13,32,14,20,secondary,5);
      rect(57,32,14,20,secondary,5);
    } else if (item.style === 'halo') {
      circle(42,36,23,'none',{stroke:primary,'stroke-width':7});
      path('M18 35 Q42 6 66 35','none',{stroke:secondary,'stroke-width':3});
    } else if (item.style === 'headband') {
      rect(18,29,48,9,primary,4);
      rect(24,38,36,25,'#D9A780',9);
    } else {
      circle(42,36,22,'none',{stroke:'#7D879D','stroke-width':2,'stroke-dasharray':'4 4'});
      path('M28 36 L56 36','none',{stroke:'#7D879D','stroke-width':2,'stroke-linecap':'round'});
    }
  }
  return svg;
}

export function initAvatarCreator({ getToken, onAvatarChanged = () => {}, onBytesChanged = () => {}, onCatalogLoaded = () => {} }) {
  const modal = $('#avatarView');
  const tabs = $('#avatarSlotTabs');
  const options = $('#avatarOptionGrid');
  const importedModelsHost = $('#portalAvatarCharacterModels');
  const preview = $('#avatarPreview');
  const previewCanvas = $('#avatarPreviewCanvas');
  const saveButton = $('#saveCharacterButton');
  let catalog = null;
  let selections = { ...DEFAULTS };
  let savedSelections = null;
  let activeCategory = 'face';
  let customModelId = '';
  let savedCustomModelId = '';
  let customCharacterModels = [];
  let busy = false;
  let previewRenderer = null;
  let previewFrame = 0;
  let previewLastTime = 0;
  let previewYaw = -.16;
  let previewDragging = false;
  let previewLastPointerX = 0;

  function ensurePreviewRenderer() {
    if (previewRenderer || !previewCanvas) return previewRenderer;
    try {
      previewRenderer = new PortalRenderer(previewCanvas);
    } catch (error) {
      setStatus(error.message || 'The 3D character preview could not start.', 'error');
    }
    return previewRenderer;
  }

  function drawPreviewFrame(now) {
    previewFrame = 0;
    if (modal.hidden || document.hidden) return;
    const renderer = ensurePreviewRenderer();
    if (renderer) {
      const dt = previewLastTime ? Math.min((now - previewLastTime) / 1000, .05) : 1 / 60;
      renderer.renderAvatarPreview(currentAvatar(), previewYaw, dt);
      previewLastTime = now;
    }
    previewFrame = requestAnimationFrame(drawPreviewFrame);
  }

  function startPreview() {
    if (!previewFrame) {
      previewLastTime = 0;
      previewFrame = requestAnimationFrame(drawPreviewFrame);
    }
  }

  function stopPreview() {
    if (previewFrame) cancelAnimationFrame(previewFrame);
    previewFrame = 0;
    previewLastTime = 0;
  }
  let ownedItemIds = new Set();

  function currentAvatar() {
    return { ...selections, customModelId: customModelId || null };
  }

  function renderImportedCharacters() {
    if (!importedModelsHost) return;
    importedModelsHost.replaceChildren();
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'button button-secondary portal-avatar-standard-button';
    reset.textContent = customModelId ? 'Use standard Portal avatar parts' : 'Using standard Portal avatar';
    reset.disabled = busy || !customModelId;
    reset.addEventListener('click', () => setCustomCharacter(''));
    importedModelsHost.append(reset);

    if (!customCharacterModels.length) {
      const note = document.createElement('p');
      note.className = 'creator-muted';
      note.textContent = customCharacterModels.pending
        ? 'Your character upload is waiting for moderator approval.'
        : 'No approved imported characters yet. Upload a rigged Human character in Creator and wait for approval.';
      importedModelsHost.append(note);
      return;
    }
    for (const model of customCharacterModels) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button button-secondary portal-avatar-model-choice';
      button.setAttribute('aria-pressed', String(customModelId === model.id));
      button.disabled = busy;
      button.textContent = customModelId === model.id
        ? model.name + ' · Selected'
        : model.name + ' · Use as my character';
      button.addEventListener('click', () => setCustomCharacter(model.id));
      importedModelsHost.append(button);
    }
  }

  function setCustomCharacter(modelId) {
    customModelId = typeof modelId === 'string' ? modelId : '';
    tabs.hidden = Boolean(customModelId);
    options.hidden = Boolean(customModelId);
    renderImportedCharacters();
    renderPreview();
    onAvatarChanged(currentAvatar());
    setStatus(customModelId
      ? 'Imported character selected. Its own rig, textures and animations will be used.'
      : 'Standard Portal avatar parts selected.');
  }

  async function loadImportedCharacters() {
    if (!getToken()) {
      customCharacterModels = [];
      customModelId = '';
      savedCustomModelId = '';
      tabs.hidden = false;
      options.hidden = false;
      renderImportedCharacters();
      return;
    }
    try {
      const response = await fetch('/api/creator/models', {
        headers: { Authorization: 'Bearer ' + getToken() },
        cache: 'no-store'
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Your imported character library could not be loaded.');
      const models = Array.isArray(data.models) ? data.models : [];
      customCharacterModels = models.filter((model) =>
        model && model.category === 'character' && model.status === 'approved'
        && typeof model.id === 'string'
      );
      customCharacterModels.pending = models.some((model) =>
        model && model.category === 'character' && model.status === 'pending'
      );
      if (customModelId && !customCharacterModels.some((model) => model.id === customModelId)) {
        customModelId = '';
        savedCustomModelId = '';
      }
    } catch (error) {
      customCharacterModels = [];
      customCharacterModels.pending = false;
      customModelId = '';
      savedCustomModelId = '';
      setStatus(error.message || 'Your imported character library could not be loaded.', 'error');
    }
    tabs.hidden = Boolean(customModelId);
    options.hidden = Boolean(customModelId);
    renderImportedCharacters();
  }

  function isItemUnlocked(item) {
    return Boolean(item?.unlockedByDefault || ownedItemIds.has(item?.id));
  }

  function setStatus(message = '', kind = '') {
    const status = $('#avatarStatus');
    status.textContent = message;
    status.classList.toggle('error', kind === 'error');
    status.classList.toggle('success', kind === 'success');
  }

  function normalize(value = {}) {
    const normalized = {};
    for (const category of Object.keys(DEFAULTS)) {
      const item = catalog?.items.find((entry) => entry.id === value?.[category]
        && entry.category === category && isItemUnlocked(entry));
      normalized[category] = item?.id || DEFAULTS[category];
    }
    return normalized;
  }

  function isSaveable() {
    return Boolean(catalog) && Object.entries(selections).every(([category,id]) =>
      catalog.items.some((item) => item.id === id && item.category === category && isItemUnlocked(item)));
  }

  function renderSaveState() {
    if (!saveButton) return;
    const valid = isSaveable();
    saveButton.disabled = busy || !valid;
    saveButton.textContent = busy ? 'Saving…' : valid ? 'Save character' : 'Preview only · Locked item selected';
  }

  async function ensureCatalog(force = false) {
    if (catalog && !force) return catalog;
    const response = await fetch('/api/avatars/catalog', { cache: 'no-store' });
    if (!response.ok) throw new Error('The character item catalogue could not be loaded.');
    const data = await response.json();
    if (!Array.isArray(data.categories) || !Array.isArray(data.items)) throw new Error('The character item catalogue is invalid.');
    catalog = data;
    onCatalogLoaded(catalog.items);
    previewRenderer?.setAvatarItemCatalog(catalog.items);
    renderTabs();
    renderOptions();
    renderPreview();
    return catalog;
  }

  async function refresh() {
    if (!getToken()) {
      savedSelections = null;
      selections = { ...DEFAULTS };
      ownedItemIds = new Set();
      customModelId = '';
      savedCustomModelId = '';
      customCharacterModels = [];
      tabs.hidden = false;
      options.hidden = false;
      renderImportedCharacters();
      $('#avatarBytesBalance').textContent = 'Sign in to view your Bytes balance.';
      onAvatarChanged(currentAvatar());
      return false;
    }
    const response = await fetch('/api/avatars/me', {
      headers: { Authorization: `Bearer ${getToken()}` },
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load your character.');
    await ensureCatalog(true);
    const walletResponse = await fetch('/api/bytes/wallet', {
      headers: { Authorization: `Bearer ${getToken()}` },
      cache: 'no-store'
    });
    const walletData = await walletResponse.json().catch(() => ({}));
    $('#avatarBytesBalance').textContent = walletResponse.ok
      ? (walletData.unlimited ? 'Available Bytes: ∞' : `Available Bytes: ${Number(walletData.balance || 0).toLocaleString()} B`)
      : 'Your Bytes balance could not be loaded.';
    ownedItemIds = new Set(Array.isArray(data.ownedItemIds) ? data.ownedItemIds : []);
    savedSelections = data.avatar ? normalize(data.avatar) : null;
    selections = savedSelections ? { ...savedSelections } : { ...DEFAULTS };
    customModelId = typeof data.avatar?.customModelId === 'string' ? data.avatar.customModelId : '';
    savedCustomModelId = customModelId;
    await loadImportedCharacters();
    onAvatarChanged(currentAvatar());
    renderOptions();
    renderPreview();
    return Boolean(savedSelections);
  }

  function renderTabs() {
    tabs.replaceChildren();
    for (const category of catalog.categories) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'avatar-slot-tab';
      button.dataset.category = category;
      button.textContent = LABELS[category] || category;
      button.setAttribute('aria-pressed', String(category === activeCategory));
      button.addEventListener('click', () => {
        activeCategory = category;
        renderTabs();
        renderOptions();
      });
      tabs.append(button);
    }
  }

  function renderOptions() {
    if (!catalog) return;
    tabs.hidden = Boolean(customModelId);
    options.hidden = Boolean(customModelId);
    options.replaceChildren();
    const items = catalog.items.filter((item) => item.category === activeCategory);
    for (const item of items) {
      const unlocked = isItemUnlocked(item);
      const card = document.createElement('div');
      card.className = 'avatar-item-card';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'avatar-item-option';
      button.classList.toggle('selected', selections[activeCategory] === item.id);
      button.classList.toggle('locked', !unlocked);
      button.classList.toggle('preview-only', !unlocked && selections[activeCategory] === item.id);
      button.disabled = busy;
      button.setAttribute('aria-pressed', String(selections[activeCategory] === item.id));
      button.append(itemArtwork(item));
      const details = document.createElement('span');
      details.className = 'avatar-item-details';
      const name = document.createElement('strong');
      name.textContent = item.name;
      const price = document.createElement('small');
      price.textContent = item.unlockedByDefault ? 'Starter item · Free'
        : unlocked ? 'Owned · No extra charge' : `${item.priceBytes} Bytes`;
      if (item.creator) price.textContent += ` · by ${item.creator}`;
      details.append(name, price);
      button.append(details);
      button.addEventListener('click', () => {
        selections[activeCategory] = item.id;
        setStatus(unlocked
          ? `${item.name} selected. Save your character when you are ready.`
          : `${item.name} preview — buy it for ${item.priceBytes} Bytes to equip it.`);
        renderOptions();
        renderPreview();
      });
      card.append(button);

      if (!item.unlockedByDefault && !unlocked) {
        const buy = document.createElement('button');
        buy.type = 'button';
        buy.className = 'button button-secondary avatar-buy-button';
        buy.textContent = `Buy · ${item.priceBytes} B`;
        buy.disabled = busy;
        buy.addEventListener('click', () => void purchaseItem(item));
        card.append(buy);
      }
      options.append(card);
    }
    renderSaveState();
  }

  async function purchaseItem(item) {
    if (busy) return;
    if (!getToken()) {
      setStatus('Sign in before buying avatar items with Bytes.', 'error');
      return;
    }
    if (!item || isItemUnlocked(item) || !Number.isSafeInteger(item.priceBytes) || item.priceBytes < 1) return;
    busy = true;
    renderOptions();
    setStatus(`Buying ${item.name} for ${item.priceBytes} Bytes…`);
    try {
      const response = await fetch(`/api/bytes/avatar-items/${encodeURIComponent(item.id)}/purchase`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${getToken()}`
        },
        body: JSON.stringify({ requestId: crypto.randomUUID() }),
        cache: 'no-store'
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'The avatar item could not be purchased.');
      ownedItemIds.add(item.id);
      selections[activeCategory] = item.id;
      $('#avatarBytesBalance').textContent = data.unlimited ? 'Available Bytes: ∞' : `Available Bytes: ${Number(data.balance || 0).toLocaleString()} B`;
      onBytesChanged({ balance: data.balance, itemId: item.id, spent: data.spent || 0 });
      renderOptions();
      renderPreview();
      setStatus(data.alreadyOwned
        ? `${item.name} is already in your inventory.`
        : `Purchased ${item.name} for ${data.spent} Bytes. You can now equip it.`, 'success');
    } catch (error) {
      setStatus(error.message || 'The purchase could not be completed.', 'error');
    } finally {
      busy = false;
      renderOptions();
      renderSaveState();
    }
  }

  function renderPreview() {
    if (!catalog) return;
    const selected = {};
    for (const category of Object.keys(DEFAULTS)) {
      selected[category] = catalog.items.find((item) => item.id === selections[category]) || null;
    }
    const selectedModel = customCharacterModels.find((model) => model.id === customModelId);
    const name = customModelId
      ? (selectedModel?.name || 'Imported character') + ' · Full character model'
      : Object.values(selected).filter(Boolean).map((item) => item.name).join(' · ');
    $('#avatarPreviewCaption').textContent = name;
    renderSaveState();
  }

  async function open({ refreshProfile = true } = {}) {
    modal.hidden = false;
    startPreview();
    setStatus('Loading your character creator…');
    try {
      if (refreshProfile) await refresh();
      else await ensureCatalog(true);
      renderTabs();
      renderOptions();
      renderPreview();
      const lockedSelection = !isSaveable();
      setStatus(lockedSelection
        ? 'Preview locked items, then buy the ones you want with Bytes.'
        : savedSelections ? 'Choose an owned item and save your changes.' : 'Build your first character using the free starter items.');
      $('#closeAvatarButton').focus({ preventScroll: true });
    } catch (error) {
      setStatus(error.message || 'The character creator could not open.', 'error');
    }
  }

  function close() {
    modal.hidden = true;
    stopPreview();
    if (savedSelections) selections = { ...savedSelections };
    else selections = { ...DEFAULTS };
    customModelId = savedCustomModelId;
    tabs.hidden = Boolean(customModelId);
    options.hidden = Boolean(customModelId);
    renderImportedCharacters();
    onAvatarChanged(currentAvatar());
    renderOptions();
    renderPreview();
    renderSaveState();
  }

  async function save() {
    if (busy) return;
    if (!getToken()) {
      setStatus('Sign in before saving a character.', 'error');
      return;
    }
    if (!isSaveable()) {
      setStatus('Locked items can be previewed, but need to be unlocked before you can equip and save them.', 'error');
      return;
    }
    busy = true;
    saveButton.disabled = true;
    saveButton.textContent = 'Saving…';
    renderOptions();
    setStatus('Saving your character to your Portal account…');
    try {
      const response = await fetch('/api/avatars/me', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${getToken()}`
        },
        body: JSON.stringify({ selections, customModelId: customModelId || null })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Your character could not be saved.');
      savedSelections = normalize(data.avatar || selections);
      selections = { ...savedSelections };
      savedCustomModelId = typeof data.avatar?.customModelId === 'string' ? data.avatar.customModelId : customModelId;
      customModelId = savedCustomModelId;
      renderImportedCharacters();
      onAvatarChanged(currentAvatar());
      setStatus('Character saved to your account.', 'success');
      renderOptions();
      renderPreview();
    } catch (error) {
      setStatus(error.message || 'Could not save your character. Try again.', 'error');
    } finally {
      busy = false;
      renderOptions();
      renderSaveState();
    }
  }

  $('#closeAvatarButton').addEventListener('click', close);
  document.querySelectorAll('[data-close-avatar]').forEach((el) => el.addEventListener('click', close));
  saveButton.addEventListener('click', save);
  previewCanvas?.addEventListener('pointerdown', (event) => {
    previewDragging = true;
    previewLastPointerX = event.clientX;
    previewCanvas.setPointerCapture?.(event.pointerId);
    previewCanvas.classList.add('is-dragging');
  });
  previewCanvas?.addEventListener('pointermove', (event) => {
    if (!previewDragging) return;
    const movement = event.clientX - previewLastPointerX;
    previewLastPointerX = event.clientX;
    previewYaw += movement * .012;
  });
  const endPreviewDrag = () => {
    previewDragging = false;
    previewCanvas?.classList.remove('is-dragging');
  };
  previewCanvas?.addEventListener('pointerup', endPreviewDrag);
  previewCanvas?.addEventListener('pointercancel', endPreviewDrag);
  previewCanvas?.addEventListener('lostpointercapture', endPreviewDrag);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopPreview();
    else if (!modal.hidden) startPreview();
  });

  modal.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });

  return {
    open,
    close,
    refresh,
    hasSaved: () => Boolean(savedSelections),
    reset: () => {
      savedSelections = null;
      savedCustomModelId = '';
      customModelId = '';
      selections = { ...DEFAULTS };
      ownedItemIds = new Set();
      tabs.hidden = false;
      options.hidden = false;
      renderImportedCharacters();
      onAvatarChanged(currentAvatar());
      renderOptions();
      renderPreview();
    }
  };
}
