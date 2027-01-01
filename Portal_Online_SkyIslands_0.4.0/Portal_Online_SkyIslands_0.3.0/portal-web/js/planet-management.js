const $ = (selector, root = document) => root.querySelector(selector);
const formatBytes = (value) => Number(value || 0).toLocaleString('en-US') + ' B';

export function initPortalPlanetManagement({
  getToken = () => '',
  onSignInRequired = () => {},
  onWalletChanged = () => {}
} = {}) {
  const grid = $('#planetOwnershipGrid');
  const status = $('#planetOwnershipStatus');
  const refreshButton = $('#refreshPlanetOwnershipButton');
  if (!grid || !status) return { refresh: async () => [] };

  let planets = [];
  let loading = false;

  function setStatus(message, isError = false) {
    status.textContent = message;
    status.classList.toggle('planet-ownership-error', Boolean(isError));
  }

  async function api(url, options = {}) {
    const token = getToken();
    const headers = { ...(options.headers || {}) };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const response = await fetch(url, { ...options, headers, cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Portal could not complete that planet request.');
    return data;
  }

  function makeCard(planet) {
    const card = document.createElement('article');
    card.className = 'planet-ownership-card';
    card.dataset.planetId = planet.id;

    const top = document.createElement('div');
    top.className = 'planet-ownership-card-top';
    const identity = document.createElement('div');
    const eyebrow = document.createElement('p');
    eyebrow.className = 'eyebrow';
    eyebrow.textContent = 'PORTAL PLANET';
    const title = document.createElement('h3');
    title.textContent = planet.title;
    identity.append(eyebrow, title);
    const statusPill = document.createElement('span');
    statusPill.className = 'planet-ownership-pill' + (planet.ownedByYou ? ' is-yours' : '');
    statusPill.textContent = planet.ownedByYou ? 'YOUR PLANET' : planet.owner ? 'OWNED' : 'AVAILABLE';
    top.append(identity, statusPill);

    const ownerLine = document.createElement('p');
    ownerLine.className = 'planet-ownership-owner';
    ownerLine.textContent = planet.ownedByYou
      ? 'You own this planet.'
      : planet.owner ? 'Owned by ' + planet.owner : 'No owner yet. Become the first owner.';

    const description = document.createElement('p');
    description.className = 'creator-muted';
    description.textContent = 'Models, placements and planet permissions are managed separately for this world.';
    card.append(top, ownerLine, description);

    if (planet.ownedByYou) {
      const settings = document.createElement('div');
      settings.className = 'planet-model-permission';
      const label = document.createElement('label');
      label.className = 'planet-model-permission-label';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = Boolean(planet.allowCommunityModels);
      const copy = document.createElement('span');
      const strong = document.createElement('strong');
      strong.textContent = 'Allow approved community models';
      const hint = document.createElement('small');
      hint.textContent = 'Other players may add their own approved models to this planet.';
      copy.append(strong, hint);
      label.append(checkbox, copy);
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'button button-secondary planet-model-save';
      save.textContent = 'Save model permissions';
      save.addEventListener('click', async () => {
        if (!getToken()) { onSignInRequired(); return; }
        save.disabled = true;
        setStatus('Saving ' + planet.title + ' permissions…');
        try {
          await api('/api/universe/planets/' + encodeURIComponent(planet.id) + '/settings', {
            method: 'POST',
            body: JSON.stringify({ allowCommunityModels: checkbox.checked })
          });
          planet.allowCommunityModels = checkbox.checked;
          setStatus(planet.title + ' model permissions saved.');
        } catch (error) {
          checkbox.checked = Boolean(planet.allowCommunityModels);
          setStatus(error.message, true);
        } finally {
          save.disabled = false;
        }
      });
      settings.append(label, save);
      card.append(settings);
    } else {
      const footer = document.createElement('div');
      footer.className = 'planet-ownership-footer';
      const price = document.createElement('strong');
      price.textContent = formatBytes(planet.purchasePriceBytes);
      const buy = document.createElement('button');
      buy.type = 'button';
      buy.className = 'button button-primary';
      buy.textContent = planet.owner ? 'Already purchased' : 'Purchase planet';
      buy.disabled = Boolean(planet.owner);
      buy.addEventListener('click', async () => {
        if (!getToken()) { onSignInRequired(); return; }
        if (buy.disabled) return;
        buy.disabled = true;
        setStatus('Purchasing ' + planet.title + '…');
        try {
          const result = await api('/api/universe/planets/' + encodeURIComponent(planet.id) + '/purchase', {
            method: 'POST',
            body: JSON.stringify({})
          });
          setStatus(result.message || 'Planet purchased.');
          await refresh();
          onWalletChanged();
        } catch (error) {
          setStatus(error.message, true);
          buy.disabled = false;
        }
      });
      footer.append(price, buy);
      card.append(footer);
      if (!planet.owner && !getToken()) {
        const note = document.createElement('small');
        note.className = 'planet-ownership-signin';
        note.textContent = 'Sign in is required to purchase.';
        card.append(note);
      }
    }
    return card;
  }

  function render() {
    grid.replaceChildren();
    for (const planet of planets) grid.append(makeCard(planet));
    if (!planets.length) {
      const empty = document.createElement('p');
      empty.className = 'creator-muted';
      empty.textContent = 'No planets are available right now.';
      grid.append(empty);
    }
  }

  async function refresh() {
    if (loading) return planets;
    loading = true;
    if (refreshButton) refreshButton.disabled = true;
    try {
      const data = await api('/api/universe/planets');
      planets = Array.isArray(data.planets) ? data.planets : [];
      render();
      setStatus('Planet ownership is up to date.');
      return planets;
    } catch (error) {
      setStatus(error.message, true);
      return planets;
    } finally {
      loading = false;
      if (refreshButton) refreshButton.disabled = false;
    }
  }

  refreshButton?.addEventListener('click', () => void refresh());
  return { refresh };
}
