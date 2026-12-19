const $ = (selector) => document.querySelector(selector);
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

export function initAvatarCreator({ getToken, onAvatarChanged = () => {} }) {
  const modal = $('#avatarModal');
  const tabs = $('#avatarSlotTabs');
  const options = $('#avatarOptionGrid');
  const preview = $('#avatarPreview');
  const saveButton = $('#saveCharacterButton');
  let catalog = null;
  let selections = { ...DEFAULTS };
  let savedSelections = null;
  let activeCategory = 'face';
  let busy = false;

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
        && entry.category === category && entry.unlockedByDefault);
      normalized[category] = item?.id || DEFAULTS[category];
    }
    return normalized;
  }

  async function ensureCatalog() {
    if (catalog) return catalog;
    const response = await fetch('./avatar-items.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error('The character item catalogue could not be loaded.');
    const data = await response.json();
    if (!Array.isArray(data.categories) || !Array.isArray(data.items)) throw new Error('The character item catalogue is invalid.');
    catalog = data;
    renderTabs();
    renderOptions();
    renderPreview();
    return catalog;
  }

  async function refresh() {
    if (!getToken()) {
      savedSelections = null;
      selections = { ...DEFAULTS };
      onAvatarChanged({ ...selections });
      return false;
    }
    const response = await fetch('/api/avatars/me', {
      headers: { Authorization: `Bearer ${getToken()}` },
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load your character.');
    await ensureCatalog();
    savedSelections = data.avatar ? normalize(data.avatar) : null;
    selections = savedSelections ? { ...savedSelections } : { ...DEFAULTS };
    onAvatarChanged({ ...selections });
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
    options.replaceChildren();
    const items = catalog.items.filter((item) => item.category === activeCategory);
    for (const item of items) {
      const unlocked = Boolean(item.unlockedByDefault);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'avatar-item-option';
      button.classList.toggle('selected', selections[activeCategory] === item.id);
      button.classList.toggle('locked', !unlocked);
      button.disabled = !unlocked || busy;
      button.setAttribute('aria-pressed', String(selections[activeCategory] === item.id));
      const swatch = document.createElement('span');
      swatch.className = 'avatar-item-swatch';
      swatch.style.background = item.color;
      const name = document.createElement('strong');
      name.textContent = item.name;
      const price = document.createElement('small');
      price.textContent = unlocked ? 'Starter item · Free' : `${item.priceBytes} Bytes · Locked`;
      button.append(swatch, name, price);
      if (unlocked) button.addEventListener('click', () => {
        selections[activeCategory] = item.id;
        setStatus('Preview updated. Save your character when you are ready.');
        renderOptions();
        renderPreview();
      });
      options.append(button);
    }
  }

  function renderPreview() {
    if (!catalog) return;
    const selected = {};
    for (const category of Object.keys(DEFAULTS)) {
      selected[category] = catalog.items.find((item) => item.id === selections[category]) || null;
    }
    preview.style.setProperty('--skin-color', selected.face?.color || '#D9A780');
    preview.style.setProperty('--hair-color', selected.hair?.color || '#30263B');
    preview.style.setProperty('--shirt-color', selected.torso?.color || '#735BEE');
    preview.style.setProperty('--pants-color', selected.pants?.color || '#29344D');
    preview.style.setProperty('--accessory-color', selected.accessory?.color || '#000000');
    preview.dataset.faceStyle = selected.face?.style || 'smile';
    preview.dataset.hairStyle = selected.hair?.style || 'short';
    preview.dataset.torsoStyle = selected.torso?.style || 'tee';
    preview.dataset.pantsStyle = selected.pants?.style || 'classic';
    preview.dataset.accessoryStyle = selected.accessory?.style || 'none';
    const name = Object.values(selected).filter(Boolean).map((item) => item.name).join(' · ');
    $('#avatarPreviewCaption').textContent = name;
  }

  async function open({ refreshProfile = true } = {}) {
    modal.hidden = false;
    setStatus('Loading your character creator…');
    try {
      await ensureCatalog();
      if (refreshProfile) await refresh();
      renderTabs();
      renderOptions();
      renderPreview();
      setStatus(savedSelections ? 'Choose any starter item and save your changes.' : 'Build your first character using the free starter items.');
      $('#closeAvatarButton').focus({ preventScroll: true });
    } catch (error) {
      setStatus(error.message || 'The character creator could not open.', 'error');
    }
  }

  function close() {
    modal.hidden = true;
    if (savedSelections) selections = { ...savedSelections };
    else selections = { ...DEFAULTS };
    renderOptions();
    renderPreview();
  }

  async function save() {
    if (busy) return;
    if (!getToken()) {
      setStatus('Sign in before saving a character.', 'error');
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
        body: JSON.stringify({ selections })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Your character could not be saved.');
      savedSelections = normalize(data.avatar || selections);
      selections = { ...savedSelections };
      onAvatarChanged({ ...selections });
      setStatus('Character saved to your account.', 'success');
      renderOptions();
      renderPreview();
    } catch (error) {
      setStatus(error.message || 'Could not save your character. Try again.', 'error');
    } finally {
      busy = false;
      saveButton.disabled = false;
      saveButton.textContent = 'Save character';
      renderOptions();
    }
  }

  $('#editCharacterButton').addEventListener('click', () => { void open(); });
  $('#closeAvatarButton').addEventListener('click', close);
  document.querySelectorAll('[data-close-avatar]').forEach((el) => el.addEventListener('click', close));
  saveButton.addEventListener('click', save);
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
      selections = { ...DEFAULTS };
      onAvatarChanged({ ...selections });
    }
  };
}
