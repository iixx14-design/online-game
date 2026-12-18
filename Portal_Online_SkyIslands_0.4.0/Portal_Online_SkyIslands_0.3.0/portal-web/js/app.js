import { parseScene, makeDemoScene } from './scene.js';
import { createPlayer, stepPlayer } from './player-runtime.js';
import { PortalRenderer } from './renderer.js';
import { PortalMultiplayer } from './multiplayer.js';

const $ = (selector) => document.querySelector(selector);
const browseView = $('#browseView');
const playerView = $('#playerView');
const gameGrid = $('#gameGrid');
const emptyState = $('#emptyState');
const toast = $('#toast');
const canvas = $('#gameCanvas');
const input = { moveX: 0, moveZ: 0, lookX: 0, lookY: 0, jump: false };
const keys = new Set();
let catalog = [];
let activeCategory = 'All';
let currentScene = null;
let currentPlayer = null;
let renderer = null;
let currentGame = null;
let multiplayerClient = null;
let multiplayerRoomCode = '';
let multiplayerQuickJoin = false;
let multiplayerPlayerId = '';
let remotePlayers = new Map();
let networkAccumulator = 0;
let currentSpawnIndex = 0;
let skyGameState = null;
let skyLocalAlive = true;
let skyBlocks = 0;
let animationId = 0;
let previousFrame = 0;
let joystickPointer = null;
let lookPointer = null;
let lastLook = null;
let toastTimer = 0;
let deferredInstallPrompt = null;
let joystickMoveX = 0;
let joystickMoveZ = 0;
let touchJumpPressed = false;

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2600);
}
function showMessage(message) {
  const box = $('#playerMessage');
  box.textContent = message;
  box.hidden = false;
}
function hideMessage() { $('#playerMessage').hidden = true; }

async function loadCatalog() {
  try {
    const [apiResponse, fileResponse] = await Promise.all([
      fetch('/api/catalog', { cache: 'no-store' }).catch(() => null),
      fetch('./games/catalog.json', { cache: 'no-cache' }).catch(() => null)
    ]);
    const liveData = apiResponse?.ok ? await apiResponse.json() : { games: [] };
    const fileData = fileResponse?.ok ? await fileResponse.json() : { games: [] };
    const merged = [...(Array.isArray(liveData.games) ? liveData.games.map((game) => ({ ...game, category: 'Community' })) : []),
      ...(Array.isArray(fileData.games) ? fileData.games : [])];
    const unique = new Map(merged.filter((game) => game && typeof game.id === 'string' && typeof game.title === 'string' && typeof game.scene === 'string').map((game) => [game.id, game]));
    catalog = [...unique.values()];
    if (!catalog.length) throw new Error('No Portal games are available in the catalog.');
  } catch (error) {
    catalog = [{
      id: 'portal-first-world', title: 'Portal First World', creator: 'Portal Team', category: 'Showcase',
      description: 'A small playground to try the Portal browser player.', scene: './games/first-world.cpworld',
      accent: 'linear-gradient(135deg,#5f55c9,#2d9eae)', symbol: '✦', status: 'preview'
    }];
    console.warn('Portal catalog could not be loaded:', error);
  }
  renderCatalog();
  const params = new URLSearchParams(location.search);
  const launchGameId = params.get('game');
  const inviteRoomCode = params.get('join');
  const shouldCreateRoom = params.get('createRoom') === '1';
  const shouldQuickJoin = params.get('quickJoin') === '1';
  if (launchGameId) {
    const launchGame = catalog.find((game) => game.id === launchGameId);
    if (launchGame) {
      await openCatalogGame(launchGame);
      if (shouldQuickJoin) {
        window.setTimeout(() => { void quickJoinGame(); }, 350);
      } else if (inviteRoomCode) {
        window.setTimeout(() => {
          $('#friendsModal').hidden = false;
          $('#joinRoomCode').value = inviteRoomCode.toUpperCase();
          setFriendsStatus('Joining your friend’s room…');
          void joinFriendRoom(inviteRoomCode);
        }, 350);
      } else if (shouldCreateRoom) {
        window.setTimeout(() => {
          $('#friendsModal').hidden = false;
          setFriendsStatus('Game opened. Choose a nickname and press Create Room to start a private room.');
        }, 350);
      }
    } else {
      showToast('That Portal game could not be found in the catalogue.');
    }
  }
}

function renderCatalog() {
  const query = $('#searchInput').value.trim().toLowerCase();
  const filtered = catalog.filter((game) => {
    const categoryMatch = activeCategory === 'All' || game.category === activeCategory;
    const text = `${game.title} ${game.creator || ''} ${game.description || ''}`.toLowerCase();
    return categoryMatch && text.includes(query);
  });
  gameGrid.replaceChildren();
  for (const game of filtered) {
    const card = document.createElement('article');
    card.className = 'game-card';
    const cover = document.createElement('div');
    cover.className = 'game-cover';
    cover.style.setProperty('--cover', game.accent || 'linear-gradient(135deg,#5f55c9,#2d9eae)');
    const symbol = document.createElement('span');
    symbol.className = 'cover-symbol';
    symbol.textContent = game.symbol || '◈';
    cover.append(symbol);
    const body = document.createElement('div');
    body.className = 'game-card-body';
    const title = document.createElement('h3'); title.textContent = game.title;
    const description = document.createElement('p'); description.textContent = game.description || 'A Portal world.';
    const footer = document.createElement('div'); footer.className = 'game-card-footer';
    const tag = document.createElement('span'); tag.className = 'game-tag'; tag.textContent = game.category || 'World';
    const price = Number(game.price_bytes || 0);
    const play = document.createElement('button'); play.className = 'play-card-button'; play.textContent = price > 0 && !game.owned ? 'BUY · ' + formatBytes(price) : 'PLAY';
    play.addEventListener('click', () => openCatalogGame(game));
    footer.append(tag, play); body.append(title, description, footer); card.append(cover, body); gameGrid.append(card);
  }
  emptyState.hidden = filtered.length !== 0;
}

async function openCatalogGame(game) {
  try {
    showToast('Loading world…');
    let response = await fetch(game.scene, { credentials: 'same-origin' });
    if (response.status === 401 && Number(game.price_bytes || 0) > 0) {
      $('#accountModal').hidden = false; $('#accountSignedOut').hidden = false;
      setAccountMessage('Sign in before purchasing or playing this paid Portal world.');
      throw new Error('Sign in to purchase this game.');
    }
    if (response.status === 403 && Number(game.price_bytes || 0) > 0) {
      const price = Number(game.price_bytes);
      if (!signedInUser) {
        await refreshAccount();
        if (!signedInUser) {
          $('#accountModal').hidden = false; $('#accountSignedOut').hidden = false;
          setAccountMessage('Sign in before purchasing this paid Portal world.');
          throw new Error('Sign in to purchase this game.');
        }
      }
      const accepted = window.confirm('Buy "' + game.title + '" for ' + formatBytes(price) + '?');
      if (!accepted) return;
      const purchase = await socialRequest('/api/games/' + encodeURIComponent(game.id) + '/purchase', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
      });
      game.owned = true;
      showToast('Purchased for ' + formatBytes(purchase.chargedBytes) + '. Loading world…');
      await loadBytesWallet().catch(() => {});
      response = await fetch(game.scene, { credentials: 'same-origin' });
    }
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'Could not load scene (' + response.status + ').');
    }
    const sceneText = await response.text();
    const scene = parseScene(sceneText);
    startGame(scene, game.title, game.creator || 'Portal creator', game.id, game.mode || '');
  } catch (error) {
    if (/Not enough Bytes/i.test(error.message || '')) {
      $('#accountModal').hidden = false;
      $('#accountSignedOut').hidden = !signedInUser;
      $('#accountSignedIn').hidden = !signedInUser;
      if (signedInUser) void loadAccountDashboard();
    }
    showToast(error.message || 'Could not open this game.');
  }
}

function startGame(scene, title = 'Imported Portal world', creator = 'Local file', gameId = '', mode = '') {
  stopGameLoop();
  try {
    if (!renderer) renderer = new PortalRenderer(canvas);
  } catch (error) {
    showToast(error.message || 'WebGL could not start.');
    return;
  }
  currentScene = scene;
  if (renderer) renderer.cameraEye = null;
  currentSpawnIndex = 0;
  currentPlayer = createPlayer(scene, currentSpawnIndex);
  currentGame = { title, creator, id: gameId, mode };
  skyGameState = null; skyLocalAlive = true; skyBlocks = 0;
  $('#skyModeHud').hidden = mode !== 'sky-islands';
  renderSkyHud();
  networkAccumulator = 0;
  $('#playingGameTitle').textContent = title;
  $('#playingGameSubtitle').textContent = `By ${creator} · Browser preview`;
  $('#worldInfo').textContent = `${scene.entities.length} objects · ${gameId ? 'Portal preview' : 'local file'}`;
  $('#gameStatus').textContent = multiplayerRoomCode ? `ROOM ${multiplayerRoomCode}` : 'RUNNING LOCALLY';
  $('#desktopHint').hidden = matchMedia('(pointer:coarse)').matches;
  browseView.hidden = true;
  playerView.hidden = false;
  $('.topbar').hidden = true;
  $('.mobile-nav').hidden = true;
  document.body.style.overflow = 'hidden';
  input.moveX = input.moveZ = input.lookX = input.lookY = 0; input.jump = false;
  joystickMoveX = joystickMoveZ = 0; touchJumpPressed = false;
  keys.clear();
  previousFrame = 0;
  hideMessage();
  animationId = requestAnimationFrame(frame);
}

function stopGameLoop() {
  if (animationId) cancelAnimationFrame(animationId);
  animationId = 0;
}
function leaveGame() {
  stopGameLoop();
  disconnectMultiplayer(false);
  currentScene = currentPlayer = currentGame = null;
  skyGameState = null; skyLocalAlive = true; skyBlocks = 0;
  $('#skyModeHud').hidden = true;
  playerView.hidden = true;
  browseView.hidden = false;
  $('.topbar').hidden = false;
  $('.mobile-nav').hidden = false;
  document.body.style.overflow = '';
  input.moveX = input.moveZ = input.lookX = input.lookY = 0; input.jump = false;
  joystickMoveX = joystickMoveZ = 0; touchJumpPressed = false;
  joystickPointer = lookPointer = null;
  resetJoystickVisual();
}
function frame(timestamp) {
  if (!currentScene || !currentPlayer || playerView.hidden) return;
  const dt = previousFrame === 0 ? 1 / 60 : Math.min((timestamp - previousFrame) / 1000, 0.05);
  previousFrame = timestamp;
  input.moveX = joystickMoveX; input.moveZ = joystickMoveZ;
  if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode && !skyLocalAlive) { input.moveX = 0; input.moveZ = 0; input.jump = false; }
  if (keys.has('KeyA') || keys.has('ArrowLeft')) input.moveX -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) input.moveX += 1;
  if (keys.has('KeyW') || keys.has('ArrowUp')) input.moveZ += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) input.moveZ -= 1;
  if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode && !skyLocalAlive) { input.moveX = 0; input.moveZ = 0; }
  input.moveX = Math.max(-1, Math.min(1, input.moveX));
  input.moveZ = Math.max(-1, Math.min(1, input.moveZ));
  input.jump = keys.has('Space') || touchJumpPressed;
  if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode && !skyLocalAlive) input.jump = false;
  currentPlayer = stepPlayer(currentScene, currentPlayer, input, dt);
  networkAccumulator += dt;
  if (multiplayerClient?.connected && multiplayerRoomCode && skyLocalAlive && networkAccumulator >= 0.066) {
    networkAccumulator = 0;
    multiplayerClient.sendState({ position: currentPlayer.position, yaw: currentPlayer.yaw, pitch: currentPlayer.pitch, facingYaw: currentPlayer.facingYaw ?? currentPlayer.yaw, walkPhase: currentPlayer.walkPhase || 0, grounded: currentPlayer.grounded });
  }
  const remotes = [];
  for (const remote of remotePlayers.values()) {
    if (!remote.renderPosition) remote.renderPosition = [...remote.state.position];
    const smoothing = 1 - Math.exp(-12 * dt);
    for (let axis = 0; axis < 3; axis++) remote.renderPosition[axis] += (remote.state.position[axis] - remote.renderPosition[axis]) * smoothing;
    const yawDelta = Math.atan2(Math.sin(remote.state.yaw - (remote.renderYaw ?? remote.state.yaw)), Math.cos(remote.state.yaw - (remote.renderYaw ?? remote.state.yaw)));
    remote.renderYaw = (remote.renderYaw ?? remote.state.yaw) + yawDelta * smoothing;
    remotes.push({ ...remote.state, position: remote.renderPosition, yaw: remote.renderYaw, colorIndex: remote.colorIndex, alive: remote.alive });
  }
  try {
    renderer.render(currentScene, currentPlayer, dt, remotes);
  } catch (error) {
    showMessage(`The browser player stopped: ${error.message}`);
    return;
  }
  input.lookX = 0; input.lookY = 0;
  animationId = requestAnimationFrame(frame);
}

function resetGame() {
  if (!currentScene) return;
  if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode) { showToast('Leave and create a new room to start another round.'); return; }
  currentPlayer = createPlayer(currentScene, currentSpawnIndex);
  input.moveX = input.moveZ = input.lookX = input.lookY = 0; input.jump = false;
  joystickMoveX = joystickMoveZ = 0; touchJumpPressed = false;
  keys.clear();
  hideMessage();
  showToast('World restarted.');
}

function setView(view) {
  $('#aboutSection').hidden = view !== 'about';
  $('#games').hidden = view === 'about';
  $('.creator-callout').hidden = view === 'about';
  $('#sectionTitle').textContent = view === 'library' ? 'Your library' : 'Discover games';
  document.querySelectorAll('[data-view]').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
  if (view === 'library') showToast('This preview lists sample and locally hosted worlds. Account sync is not connected yet.');
  if (view === 'about') $('#aboutSection').scrollIntoView({ behavior: 'smooth', block: 'center' });
  renderCatalog();
}


let accountMode = 'login';
let signedInUser = null;
let pendingResetToken = '';

function setAccountMessage(message, isError = false) {
  const node = $('#accountMessage');
  if (!node) return;
  node.textContent = message;
  node.classList.toggle('error', isError);
}
function setAccountMode(mode) {
  accountMode = mode;
  const registering = mode === 'register';
  $('#registerFields').hidden = !registering;
  $('#accountIdentity').name = registering ? 'unusedIdentity' : 'identity';
  $('#accountUsername').required = registering;
  $('#accountEmail').required = registering;
  $('#accountIdentity').required = !registering;
  $('#accountPassword').autocomplete = registering ? 'new-password' : 'current-password';
  $('#accountSubmit').textContent = registering ? 'Create account' : 'Log in';
  document.querySelectorAll('[data-account-mode]').forEach((button) => button.classList.toggle('active', button.dataset.accountMode === mode));
  setAccountMessage(registering ? 'Choose a unique username and use a password with at least 12 characters.' : '');
}
function renderAccount() {
  $('#accountSignedOut').hidden = Boolean(signedInUser);
  $('#accountSignedIn').hidden = !signedInUser;
  $('#accountTitle').textContent = signedInUser ? 'Your account' : 'Welcome to Portal';
  $('#accountButton').textContent = signedInUser ? signedInUser.username.slice(0, 1).toUpperCase() : 'P';
  $('#accountButton').title = signedInUser ? signedInUser.username : 'Account';
  if (signedInUser) {
    $('#accountUsernameLabel').textContent = signedInUser.username;
    const verified = Boolean(signedInUser.emailVerified);
    $('#emailVerificationStatus').textContent = verified ? 'Your email address is verified.' : 'Your email address is not verified yet.';
    $('#resendVerificationButton').hidden = verified;
  }
}
async function refreshAccount() {
  try {
    const response = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) { signedInUser = null; renderAccount(); return; }
    const data = await response.json();
    signedInUser = data.user || null;
    renderAccount();
    if (signedInUser) {
      if (signedInUser.emailVerified) {
        loadSocial().catch((error) => { $('#socialMessage').textContent = error.message; });
      } else {
        $('#socialMessage').textContent = 'Verify your email address to use Portal friends.';
      }
      loadSessions().catch((error) => { $('#socialMessage').textContent = error.message; });
      void loadAccountDashboard();
    }
  } catch { signedInUser = null; renderAccount(); }
}
async function submitAccount(event) {
  event.preventDefault();
  const submit = $('#accountSubmit');
  submit.disabled = true;
  setAccountMessage(accountMode === 'register' ? 'Creating your account…' : 'Signing in…');
  const password = $('#accountPassword').value;
  const payload = accountMode === 'register'
    ? { username: $('#accountUsername').value.trim(), email: $('#accountEmail').value.trim(), password }
    : { identity: $('#accountIdentity').value.trim(), password };
  if (accountMode === 'login' && !$('#twoFactorWrap').hidden) payload.twoFactorCode = $('#twoFactorLoginCode').value.trim();
  try {
    const response = await fetch(accountMode === 'register' ? '/api/auth/register' : '/api/auth/login', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Account request failed.');
    signedInUser = data.user || null;
    const profileResponse = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' }).catch(() => null);
    if (profileResponse?.ok) signedInUser = (await profileResponse.json()).user || signedInUser;
    $('#accountPassword').value = '';
    $('#twoFactorLoginCode').value = '';
    $('#twoFactorWrap').hidden = true;
    renderAccount();
    if (signedInUser) {
      if (signedInUser.emailVerified) loadSocial().catch((error) => { $('#socialMessage').textContent = error.message; });
      else {
        $('#socialMessage').textContent = 'Verify your email address before using friends, publishing or Bytes.';
        try {
          const verificationResponse = await fetch('/api/security/email/resend', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' });
          const verificationData = await verificationResponse.json().catch(() => ({}));
          $('#emailVerificationStatus').textContent = verificationResponse.ok ? verificationData.message : (verificationData.error || 'Email delivery is not configured on the Portal server yet.');
        } catch { $('#emailVerificationStatus').textContent = 'Could not contact email delivery.'; }
      }
      loadSessions().catch(() => {});
      void loadAccountDashboard();
    }
    setAccountMessage(data.message || 'You are signed in.');
    showToast(accountMode === 'register' ? 'Portal account created.' : 'Welcome back.');
    window.setTimeout(() => { $('#accountModal').hidden = true; }, 650);
  } catch (error) {
    if (accountMode === 'login' && /authenticator/i.test(error.message)) $('#twoFactorWrap').hidden = false;
    setAccountMessage(error.message || 'Could not connect to account services.', true);
  } finally { submit.disabled = false; }
}
async function socialRequest(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Social request failed.');
  return data;
}
function socialEntry(container, person, actions) {
  const row = document.createElement('div');
  row.className = 'social-entry';
  const nameWrap = document.createElement('span');
  const name = document.createElement('strong');
  name.textContent = person.display_name || person.username || 'Portal user';
  nameWrap.append(name);
  if (Object.hasOwn(person, 'online')) {
    const meta = document.createElement('small');
    const activeGame = person.game_id ? catalog.find((game) => game.id === person.game_id) : null;
    meta.textContent = person.room_code ? 'Playing ' + (activeGame?.title || person.game_title || 'a Portal game') : person.online ? 'Online' : 'Offline';
    meta.style.display = 'block'; meta.style.opacity = '.7'; meta.style.marginTop = '3px';
    nameWrap.append(meta);
  }
  row.append(nameWrap);
  for (const [label, run] of actions) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'text-button'; button.textContent = label;
    button.addEventListener('click', async () => {
      button.disabled = true;
      try { await run(); await loadSocial(); }
      catch (error) { $('#socialMessage').textContent = error.message; }
      finally { button.disabled = false; }
    });
    row.append(button);
  }
  container.append(row);
}
async function loadSessions() {
  if (!signedInUser) return;
  const data = await socialRequest('/api/auth/sessions');
  const list = $('#sessionList');
  list.replaceChildren();
  if (!data.sessions.length) { list.textContent = 'No active sessions.'; return; }
  for (const session of data.sessions) {
    const row = document.createElement('div');
    row.className = 'social-entry';
    const label = document.createElement('span');
    const device = session.user_agent ? session.user_agent.slice(0, 100) : 'Unknown browser';
    label.textContent = (session.is_current ? 'This device · ' : '') + device;
    const date = document.createElement('small');
    date.textContent = 'Last active ' + new Date(session.last_seen_at).toLocaleString();
    row.append(label, date);
    if (!session.is_current) {
      const revoke = document.createElement('button');
      revoke.type = 'button'; revoke.className = 'text-button'; revoke.textContent = 'Log out';
      revoke.addEventListener('click', async () => {
        revoke.disabled = true;
        try {
          await socialRequest('/api/auth/sessions/' + encodeURIComponent(session.id), { method: 'DELETE' });
          await loadSessions();
        } catch (error) { $('#socialMessage').textContent = error.message; }
      });
      row.append(revoke);
    }
    list.append(row);
  }
}
function formatBytes(raw) {
  let value;
  try { value = BigInt(raw || 0); } catch { value = 0n; }
  const units = ['B','kB','MB','GB','TB'];
  let unit = 0, divisor = 1n;
  while (value >= divisor * 1000n && unit < units.length - 1) { divisor *= 1000n; unit++; }
  const amount = Number(value) / Number(divisor);
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: unit === 0 ? 0 : 2 }).format(amount) + ' ' + units[unit];
}
function moneyLabel(minor, currency) {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: String(currency || 'eur').toUpperCase() }).format(Number(minor) / 100); }
  catch { return (Number(minor) / 100).toFixed(2) + ' ' + String(currency || 'eur').toUpperCase(); }
}
async function loadBytesWallet() {
  const [wallet, packData] = await Promise.all([
    socialRequest('/api/bytes/wallet'),
    socialRequest('/api/bytes/packs')
  ]);
  $('#bytesBalance').textContent = formatBytes(wallet.balanceBytes);
  $('#developerEarnings').textContent = 'Developer earnings: ' + formatBytes(wallet.developerEarningsBytes);
  const packs = $('#bytesPacks'); packs.replaceChildren();
  if (!packData.packs?.length) {
    const note = document.createElement('p'); note.className = 'friends-footnote';
    note.textContent = 'Bytes purchases are not configured on this Portal server yet.';
    packs.append(note);
  }
  for (const pack of (packData.packs || [])) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'bytes-pack';
    button.textContent = (pack.name || formatBytes(pack.bytes)) + ' · ' + moneyLabel(pack.priceMinor, pack.currency);
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const result = await socialRequest('/api/bytes/checkout', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ packId: pack.id })
        });
        if (!result.checkoutUrl || !/^https:\/\//i.test(result.checkoutUrl)) throw new Error('Payment provider did not return a secure checkout URL.');
        window.location.assign(result.checkoutUrl);
      } catch (error) { $('#socialMessage').textContent = error.message; button.disabled = false; }
    });
    packs.append(button);
  }
  const transactions = $('#bytesTransactions'); transactions.replaceChildren();
  if (!wallet.transactions?.length) { transactions.textContent = 'No Bytes activity yet.'; return; }
  for (const tx of wallet.transactions) {
    const row = document.createElement('div'); row.className = 'social-entry';
    const title = document.createElement('span'); title.textContent = String(tx.kind || 'transaction').replaceAll('_',' ');
    const amount = document.createElement('strong');
    const delta = BigInt(tx.balance_delta || 0);
    amount.textContent = (delta > 0n ? '+' : '') + formatBytes(delta.toString());
    row.append(title, amount); transactions.append(row);
  }
}
async function loadCreatorGames() {
  const host = $('#creatorGames'); host.replaceChildren();
  try {
    const data = await socialRequest('/api/developer/games');
    if (!data.games?.length) { host.textContent = 'No creator drafts yet. Use Portal Studio to create a world and submit it for review.'; return; }
    for (const game of data.games) {
      const row = document.createElement('div'); row.className = 'social-entry';
      const title = document.createElement('span'); title.textContent = game.title + ' · ' + game.moderation_status + ' · v' + game.current_version;
      row.append(title); host.append(row);
    }
  } catch (error) { host.textContent = error.message; }
}
async function loadModeration() {
  const panel = $('#moderationPanel');
  const gamesHost = $('#moderationGames'), reportsHost = $('#moderationReports');
  if (!signedInUser || !['moderator','admin'].includes(signedInUser.role)) { panel.hidden = true; return; }
  panel.hidden = false; gamesHost.textContent = 'Loading pending worlds…'; reportsHost.textContent = 'Loading reports…';
  try {
    const [gameData, reportData] = await Promise.all([
      socialRequest('/api/moderation/games'), socialRequest('/api/moderation/reports')
    ]);
    gamesHost.replaceChildren(); reportsHost.replaceChildren();
    if (!gameData.games?.length) gamesHost.textContent = 'No worlds are waiting for review.';
    for (const game of (gameData.games || [])) {
      const row = document.createElement('div'); row.className = 'social-entry';
      const title = document.createElement('span'); title.textContent = game.title + ' · by ' + game.creator;
      row.append(title);
      for (const [label, action] of [['Approve','approve'],['Reject','reject'],['Disable','disable']]) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'text-button'; button.textContent = label;
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            await socialRequest('/api/moderation/games/' + encodeURIComponent(game.id) + '/decision', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({action}) });
            await loadModeration();
          } catch (error) { $('#socialMessage').textContent = error.message; button.disabled = false; }
        });
        row.append(button);
      }
      gamesHost.append(row);
    }
    if (!reportData.reports?.length) reportsHost.textContent = 'No open player reports.';
    for (const report of (reportData.reports || [])) {
      const row = document.createElement('div'); row.className = 'social-entry';
      const title = document.createElement('span'); title.textContent = report.category + ' · ' + report.reported_user + ' · ' + report.details;
      row.append(title);
      for (const [label, action] of [['Warn','warn'],['Suspend','suspend'],['Restore','restore']]) {
        const accountButton = document.createElement('button');
        accountButton.type = 'button'; accountButton.className = 'text-button'; accountButton.textContent = label;
        accountButton.addEventListener('click', async () => {
          accountButton.disabled = true;
          try {
            await socialRequest('/api/moderation/users/' + encodeURIComponent(report.reported_user_id) + '/decision', {
              method: 'POST', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action, reason: report.category + ': ' + report.details })
            });
            if (action !== 'restore') {
              await socialRequest('/api/moderation/reports/' + encodeURIComponent(report.id) + '/decision', {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'actioned' })
              });
            }
            await loadModeration();
          } catch (error) { $('#socialMessage').textContent = error.message; accountButton.disabled = false; }
        });
        row.append(accountButton);
      }
      for (const [label, status] of [['Mark reviewed','reviewing'],['Dismiss','dismissed']]) {
        const button = document.createElement('button'); button.type='button';button.className='text-button';button.textContent=label;
        button.addEventListener('click',async()=>{
          button.disabled=true;
          try { await socialRequest('/api/moderation/reports/'+encodeURIComponent(report.id)+'/decision',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:status})}); await loadModeration(); }
          catch(error){$('#socialMessage').textContent=error.message;button.disabled=false;}
        });
        row.append(button);
      }
      reportsHost.append(row);
    }
  } catch (error) {
    gamesHost.textContent = error.message; reportsHost.textContent = 'Moderation access is restricted.';
  }
}
async function loadAccountDashboard() {
  if (!signedInUser) return;
  await Promise.allSettled([loadBytesWallet(), loadCreatorGames(), loadModeration()]);
}
async function loadSocial() {
  if (!signedInUser) return;
  const data = await socialRequest('/api/friends');
  const friends = $('#friendsList'), incoming = $('#incomingRequests'), outgoing = $('#outgoingRequests');
  friends.replaceChildren(); incoming.replaceChildren(); outgoing.replaceChildren();
  if (!data.friends.length) friends.textContent = 'No friends yet.';
  if (!data.incoming.length) incoming.textContent = 'No incoming requests.';
  if (!data.outgoing.length) outgoing.textContent = 'No sent requests.';
  for (const person of data.friends) {
    const actions = [];
    if (person.room_code && person.game_id) actions.push(['Join', async () => {
      const result = await socialRequest('/api/friends/' + encodeURIComponent(person.id) + '/join', { method: 'POST' });
      const game = catalog.find((item) => item.id === result.gameId);
      if (!game) throw new Error('Your friend’s game is not in the catalogue.');
      $('#friendsModal').hidden = false;
      $('#joinRoomCode').value = result.roomCode;
      await openCatalogGame(game);
      await joinFriendRoom(result.roomCode);
    }]);
    actions.push(['Remove', () => socialRequest('/api/friends/' + encodeURIComponent(person.id), { method: 'DELETE' })]);
    actions.push(['Block', () => socialRequest('/api/blocks/' + encodeURIComponent(person.id), { method: 'POST' })]);
    socialEntry(friends, person, actions);
  }
  for (const request of data.incoming) {
    socialEntry(incoming, request, [
      ['Accept', () => socialRequest('/api/friends/requests/' + encodeURIComponent(request.id) + '/accept', { method: 'POST' })],
      ['Decline', () => socialRequest('/api/friends/requests/' + encodeURIComponent(request.id) + '/decline', { method: 'POST' })]
    ]);
  }
  for (const request of data.outgoing) socialEntry(outgoing, request, [['Cancel', () => socialRequest('/api/friends/requests/' + encodeURIComponent(request.id) + '/cancel', { method: 'POST' })]]);
}
function wireAccount() {
  window.setInterval(() => {
    if (signedInUser && signedInUser.emailVerified && !$('#accountModal').hidden) {
      loadSocial().catch((error) => { $('#socialMessage').textContent = error.message; });
    }
  }, 20_000);
  $('#accountButton').addEventListener('click', () => { $('#accountModal').hidden = false; refreshAccount(); });
  $('#closeAccountButton').addEventListener('click', () => { $('#accountModal').hidden = true; });
  document.querySelectorAll('[data-close-account]').forEach((node) => node.addEventListener('click', () => { $('#accountModal').hidden = true; }));
  document.querySelectorAll('[data-account-mode]').forEach((button) => button.addEventListener('click', () => setAccountMode(button.dataset.accountMode)));
  $('#accountForm').addEventListener('submit', submitAccount);
  $('#forgotPasswordButton').addEventListener('click', async () => {
    const identity = $('#accountIdentity').value.trim();
    if (!identity) { setAccountMessage('Enter the email address or username on your account first.', true); return; }
    try {
      const result = await socialRequest('/api/security/password/forgot', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity }) });
      setAccountMessage(result.message || 'Check your email for a reset link.');
    } catch (error) { setAccountMessage(error.message, true); }
  });
  $('#passwordResetForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const result = await socialRequest('/api/security/password/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: pendingResetToken, password: $('#resetNewPassword').value }) });
      pendingResetToken = ''; $('#passwordResetForm').hidden = true; $('#accountForm').hidden = false; $('#accountModal').hidden = true;
      showToast(result.message || 'Password changed.'); history.replaceState(null, '', location.pathname);
    } catch (error) { setAccountMessage(error.message, true); }
  });
  $('#resendVerificationButton').addEventListener('click', async () => {
    try {
      const result = await socialRequest('/api/security/email/resend', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      $('#emailVerificationStatus').textContent = result.message;
    } catch (error) { $('#emailVerificationStatus').textContent = error.message; }
  });
  $('#setupTwoFactorButton').addEventListener('click', async () => {
    try {
      const result = await socialRequest('/api/security/2fa/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      $('#twoFactorSecret').textContent = result.secret; $('#twoFactorSetupPanel').hidden = false;
      showToast('Add the secret in your authenticator app.');
    } catch (error) { showToast(error.message); }
  });
  $('#enableTwoFactorButton').addEventListener('click', async () => {
    try {
      const result = await socialRequest('/api/security/2fa/enable', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: $('#twoFactorSetupCode').value.trim() }) });
      $('#twoFactorSetupPanel').hidden = true; $('#twoFactorSetupCode').value = '';
      showToast(result.enabled ? 'Two-factor authentication enabled.' : 'Could not enable two-factor.');
    } catch (error) { showToast(error.message); }
  });
  $('#disableTwoFactorButton').addEventListener('click', async () => {
    const password = window.prompt('Enter your Portal password to disable two-factor authentication.');
    if (password === null) return;
    const code = window.prompt('Enter the current six-digit authenticator code.');
    if (code === null) return;
    try {
      await socialRequest('/api/security/2fa/disable', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password, code }) });
      showToast('Two-factor authentication disabled.');
    } catch (error) { showToast(error.message); }
  });
  $('#pairStudioButton').addEventListener('click', async () => {
    try {
      const result = await socialRequest('/api/studio/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      $('#studioPairingCode').hidden = false; $('#studioPairingCode').textContent = result.pairingCode + ' · expires in ' + result.expiresInMinutes + ' min';
    } catch (error) { showToast(error.message); }
  });
  $('#deleteAccountButton').addEventListener('click', async () => {
    if (!window.confirm('Delete your Portal account? Your username and account access will be removed. This cannot be undone.')) return;
    const password = window.prompt('Enter your Portal password to confirm account deletion.');
    if (password === null) return;
    const confirmation = window.prompt('Type DELETE to confirm.');
    if (confirmation === null) return;
    try {
      await socialRequest('/api/security/account/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password, confirmation }) });
      signedInUser = null; renderAccount(); $('#accountModal').hidden = true; showToast('Portal account deleted.');
    } catch (error) { showToast(error.message); }
  });
  $('#logoutAllButton').addEventListener('click', async () => {
    try {
      await socialRequest('/api/auth/logout-all', { method: 'POST' });
      signedInUser = null; renderAccount(); $('#accountModal').hidden = true;
      showToast('All Portal sessions were logged out.');
    } catch (error) { $('#socialMessage').textContent = error.message; }
  });
  $('#friendRequestForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#friendUsername');
    try {
      await socialRequest('/api/friends/requests', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: input.value.trim() })
      });
      input.value = '';
      $('#socialMessage').textContent = 'Friend request sent.';
      await loadSocial();
    } catch (error) { $('#socialMessage').textContent = error.message; }
  });
  $('#accountLogoutButton').addEventListener('click', async () => {
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
      if (!response.ok) throw new Error('Logout failed.');
      signedInUser = null; renderAccount(); $('#accountModal').hidden = true; showToast('You are logged out.');
    } catch { showToast('Could not log out. Please try again.'); }
  });
  setAccountMode('login');
  refreshAccount();
}

function wireNavigation() {
  document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
  // Account button is wired by wireAccount().
  $('#searchInput').addEventListener('input', renderCatalog);
  $('#categoryRow').addEventListener('click', (event) => {
    const button = event.target.closest('[data-category]');
    if (!button) return;
    activeCategory = button.dataset.category;
    document.querySelectorAll('.category-chip').forEach((chip) => chip.classList.toggle('selected', chip === button));
    renderCatalog();
  });
}

function loadLocalFile(file) {
  if (!file) return;
  if (file.size > 12 * 1024 * 1024) { showToast('Scene files must be 12 MB or smaller in this preview.'); return; }
  file.text().then((text) => {
    const scene = parseScene(text);
    startGame(scene, file.name.replace(/\.(cpworld|world)$/i, ''), 'Your device');
  }).catch((error) => showToast(error.message || 'Could not read that scene file.'));
}
for (const selector of ['#sceneUpload', '#sceneUploadBottom']) {
  $(selector).addEventListener('change', (event) => { loadLocalFile(event.target.files?.[0]); event.target.value = ''; });
}

function renderSkyHud() {
  const hud = $('#skyModeHud');
  if (!hud || currentGame?.mode !== 'sky-islands') return;
  const state = skyGameState;
  const phase = state?.phase || 'waiting';
  const phaseLabels = {
    waiting: 'WAITING FOR FRIEND',
    countdown: `STARTING IN ${state?.countdown ?? 0}`,
    active: 'SURVIVE',
    finished: 'ROUND FINISHED'
  };
  $('#skyPhaseStatus').textContent = phaseLabels[phase] || 'WAITING';
  $('#skyAliveCount').textContent = `${state?.alivePlayers ?? (multiplayerRoomCode ? 1 : 0)} / ${state?.maxPlayers ?? 4}`;
  $('#skyStormStatus').textContent = state?.stormActive ? `${state.stormRadius}m` : 'CALM';
  $('#bridgeBlocksCount').textContent = String(skyBlocks);
  const active = Boolean(multiplayerRoomCode && phase === 'active' && skyLocalAlive);
  $('#openCacheButton').disabled = !active;
  $('#buildBridgeButton').disabled = !active || skyBlocks <= 0;
  let notice = 'Create a room and invite your friend. The round starts when two players are here.';
  if (phase === 'countdown') notice = `Round begins in ${state.countdown} seconds. Find your island cache!`;
  if (phase === 'active') notice = state.stormActive ? `The cloud storm is closing in. Safe radius: ${state.stormRadius}.` : 'Open an island cache, collect bridge blocks and reach the center island.';
  if (phase === 'finished') notice = state.winnerName ? `${state.winnerName} wins the round!` : 'Round over — it is a draw.';
  if (!skyLocalAlive && multiplayerRoomCode) notice = 'You are out of this round. Watch your friend or start a new room.';
  if (!multiplayerRoomCode && state?.phase !== 'active') notice = 'Open Friends and create a room to play this round online.';
  $('#skyNotice').textContent = notice;
}

function addSkyBridgeBlock(block) {
  if (!currentScene || !block?.id || !Array.isArray(block.position)) return;
  if (currentScene.entities.some((entity) => entity.portalBlockId === block.id)) return;
  const numericId = 100000 + (Number.parseInt(String(block.id).slice(0, 7), 16) % 1000000);
  currentScene.entities.push({
    id: numericId, active: true, name: 'Cloud Bridge', portalBlockId: block.id,
    position: block.position.map(Number), rotation: [0, 0, 0],
    scale: Array.isArray(block.scale) ? block.scale.map(Number) : [2.6, 0.6, 2.6]
  });
}

function applySkySnapshot(gameState, players = []) {
  skyGameState = gameState || skyGameState;
  if (Array.isArray(players)) {
    for (const player of players) {
      if (!player?.playerId) continue;
      if (player.playerId === multiplayerPlayerId) {
        skyLocalAlive = player.alive !== false;
        skyBlocks = Math.max(0, Number(player.blocks) || 0);
      } else {
        const existing = remotePlayers.get(player.playerId);
        remotePlayers.set(player.playerId, {
          ...existing, ...player,
          state: player.state || existing?.state || { position: [0, .9, 0], yaw: 0, facingYaw: 0, pitch: .28, walkPhase: 0, grounded: true },
          renderPosition: existing?.renderPosition || [...(player.state?.position || [0, .9, 0])],
          renderYaw: existing?.renderYaw ?? player.state?.yaw ?? 0
        });
      }
    }
  }
  for (const block of skyGameState?.bridgeBlocks || []) addSkyBridgeBlock(block);
  renderSkyHud();
}

function setFriendsStatus(message) {
  $('#friendsStatus').textContent = message;
}

function handleNetworkStatus(status) {
  setFriendsStatus(status);
  if (status === 'Connection lost' || status === 'Connection error') {
    multiplayerRoomCode = '';
    multiplayerPlayerId = '';
    remotePlayers.clear();
    skyGameState = null; skyLocalAlive = true; skyBlocks = 0;
    if ($('#roomResult')) updateRoomDisplay();
    if ($('#gameStatus') && currentGame) $('#gameStatus').textContent = 'RUNNING LOCALLY';
    if ($('#worldInfo') && currentScene) $('#worldInfo').textContent = `${currentScene.entities.length} objects · local preview`;
    renderSkyHud();
  }
}

function renderRoomPlayers() {
  const container = $('#roomPlayers');
  container.replaceChildren();
  const selfName = ($('#playerNickname').value.trim() || 'Player').slice(0, 18);
  const entries = [{ name: `${selfName} (you)${skyLocalAlive ? '' : ' · out'}`, colorIndex: 0, alive: skyLocalAlive }, ...remotePlayers.values()];
  for (const player of entries) {
    const chip = document.createElement('span');
    chip.className = 'room-player-chip';
    const dot = document.createElement('span');
    dot.className = 'room-player-dot';
    dot.style.background = ['#9b80ff','#55c8e8','#f08b9a','#e8b34f','#68c99a','#7f9cff'][player.colorIndex % 6] || '#9b80ff';
    const name = document.createElement('span');
    name.textContent = `${player.name}${player.alive === false ? ' · out' : ''}`;
    chip.append(dot, name);
    container.append(chip);
  }
}

function updateRoomDisplay() {
  const result = $('#roomResult');
  result.hidden = !multiplayerRoomCode;
  if (!multiplayerRoomCode) return;
  $('#roomCodeValue').textContent = multiplayerRoomCode;
  const invite = new URL(location.href);
  invite.hash = '';
  invite.search = '';
  invite.searchParams.set('game', currentGame?.id || '');
  invite.searchParams.set('join', multiplayerRoomCode);
  $('#inviteLink').value = invite.toString();
  renderRoomPlayers();
  $('#gameStatus').textContent = `ONLINE · ${multiplayerRoomCode} · ${remotePlayers.size + 1} PLAYER${remotePlayers.size ? 'S' : ''}`;
  $('#worldInfo').textContent = `${currentScene?.entities.length || 0} objects · ${remotePlayers.size + 1} players`;
  renderSkyHud();
}

function handleMultiplayerMessage(message) {
  if (message.type === 'error') {
    setFriendsStatus(message.message || 'Multiplayer error.');
    showToast(message.message || 'Multiplayer error.');
    return;
  }
  if (message.type === 'room_created' || message.type === 'room_joined') {
    multiplayerRoomCode = message.roomCode;
    currentSpawnIndex = Math.max(0, Number(message.spawnIndex) || 0);
    if (currentScene) currentPlayer = createPlayer(currentScene, currentSpawnIndex);
    multiplayerPlayerId = message.playerId;
    remotePlayers.clear();
    for (const player of message.players || []) {
      if (player.playerId !== multiplayerPlayerId) remotePlayers.set(player.playerId, {
        ...player, state: player.state || { position: [0, .9, 0], yaw: 0, facingYaw: 0, pitch: .28, walkPhase: 0, grounded: true }
      });
      else { skyLocalAlive = player.alive !== false; skyBlocks = Number(player.blocks) || 0; }
    }
    applySkySnapshot(message.gameState, message.players || []);
    updateRoomDisplay();
    setFriendsStatus(multiplayerQuickJoin ? 'Quick play connected you to a public game server.' : (message.type === 'room_created' ? 'Private room created! Share the invite link with your friend.' : 'Joined the private room!'));
    showToast(multiplayerQuickJoin ? 'Joined a public Portal server.' : (message.type === 'room_created' ? `Room ${multiplayerRoomCode} created.` : `Joined room ${multiplayerRoomCode}.`));
    multiplayerQuickJoin = false;
    return;
  }
  if (message.type === 'player_joined') {
    if (message.player?.playerId) remotePlayers.set(message.player.playerId, {
      ...message.player, state: message.player.state || { position: [0, .9, 0], yaw: 0, facingYaw: 0, pitch: .28, walkPhase: 0, grounded: true }
    });
    renderRoomPlayers(); updateRoomDisplay();
    showToast(`${message.player?.name || 'A friend'} joined the game.`);
    return;
  }
  if (message.type === 'player_state') {
    const player = message.player;
    if (!player?.playerId || player.playerId === multiplayerPlayerId) return;
    const existing = remotePlayers.get(player.playerId);
    remotePlayers.set(player.playerId, {
      ...existing, ...player,
      renderPosition: existing?.renderPosition || [...(player.state?.position || [0, .9, 0])],
      renderYaw: existing?.renderYaw ?? player.state?.yaw ?? 0
    });
    return;
  }
  if (message.type === 'game_state') {
    applySkySnapshot(message.gameState, message.players || []);
    renderRoomPlayers();
    return;
  }
  if (message.type === 'cache_opened') {
    const cacheEntity = currentScene?.entities.find((entity) => entity.name === `Treasure Cache ${String(message.cacheId || '').replace(/^./, (c) => c.toUpperCase())}`);
    if (cacheEntity) cacheEntity.active = false;
    if (message.playerId === multiplayerPlayerId) skyBlocks = Math.max(0, Number(message.blocksRemaining) || 0);
    else {
      const remote = remotePlayers.get(message.playerId);
      if (remote) remote.blocks = Math.max(0, Number(message.blocksRemaining) || 0);
    }
    renderSkyHud(); renderRoomPlayers();
    showToast(`${message.playerName || 'A player'} opened a cache (+${message.blocksAwarded} bridge blocks).`);
    return;
  }
  if (message.type === 'bridge_block_added') {
    addSkyBridgeBlock(message.block);
    if (message.playerId === multiplayerPlayerId) skyBlocks = Math.max(0, Number(message.blocksRemaining) || 0);
    else {
      const remote = remotePlayers.get(message.playerId);
      if (remote) remote.blocks = Math.max(0, Number(message.blocksRemaining) || 0);
    }
    renderSkyHud();
    return;
  }
  if (message.type === 'player_eliminated') {
    if (message.playerId === multiplayerPlayerId) skyLocalAlive = false;
    else {
      const remote = remotePlayers.get(message.playerId);
      if (remote) remote.alive = false;
    }
    renderSkyHud(); renderRoomPlayers();
    showToast(message.playerId === multiplayerPlayerId ? 'You are out of this round. Your friend can keep playing.' : `${message.playerName || 'A player'} fell from the islands.`);
    return;
  }
  if (message.type === 'round_finished') {
    applySkySnapshot(message.gameState, []);
    renderSkyHud();
    showToast(message.message || (message.winnerName ? `${message.winnerName} wins!` : 'Round finished.'));
    return;
  }
  if (message.type === 'player_left') {
    remotePlayers.delete(message.playerId);
    renderRoomPlayers(); updateRoomDisplay();
    showToast('A player left the room.');
  }
  if (message.type === 'left_room') {
    multiplayerRoomCode = ''; multiplayerPlayerId = ''; remotePlayers.clear();
    updateRoomDisplay();
  }
}

function disconnectMultiplayer(showStatus = true) {
  if (multiplayerClient) multiplayerClient.leave();
  if (currentScene && currentGame?.mode === 'sky-islands') {
    currentScene.entities = currentScene.entities.filter((entity) => !entity.portalBlockId);
    for (const entity of currentScene.entities) if (entity.name.startsWith('Treasure Cache')) entity.active = true;
  }
  multiplayerClient = null;
  multiplayerRoomCode = '';
  multiplayerPlayerId = '';
  remotePlayers.clear();
  skyGameState = null; skyLocalAlive = true; skyBlocks = 0;
  if ($('#roomResult')) updateRoomDisplay();
  if (showStatus && $('#friendsStatus')) setFriendsStatus('Disconnected from the room.');
  if ($('#gameStatus') && currentGame) $('#gameStatus').textContent = 'RUNNING LOCALLY';
  if ($('#worldInfo') && currentScene) $('#worldInfo').textContent = `${currentScene.entities.length} objects · local preview`;
  renderSkyHud();
}

function openFriendsDialog() {
  if (!currentScene) return;
  $('#friendsModal').hidden = false;
  $('#playerNickname').focus({ preventScroll: true });
  if (!currentGame?.id) setFriendsStatus('Open a game from the Portal catalogue first. Imported files are local to your device.');
  else setFriendsStatus(location.protocol === 'https:' ? 'Create a room and share the invite link. Your friend can join from another network.' : 'Create a private room or enter your friend’s six-character room code.');
  updateRoomDisplay();
}

function closeFriendsDialog() { $('#friendsModal').hidden = true; }

function requirePortalAccount() {
  if (signedInUser) return true;
  $('#accountModal').hidden = false;
  setAccountMode('login');
  setAccountMessage('Create a Portal account or log in before joining multiplayer.');
  $('#accountIdentity').focus({ preventScroll: true });
  return false;
}
async function quickJoinGame() {
  if (!requirePortalAccount()) return;
  if (!currentGame?.id) {
    setFriendsStatus('Open a game from the Portal catalogue first.');
    return;
  }
  disconnectMultiplayer(false);
  multiplayerQuickJoin = true;
  multiplayerClient = new PortalMultiplayer({ onMessage: handleMultiplayerMessage, onStatus: handleNetworkStatus });
  try {
    setFriendsStatus('Finding an available public server…');
    await multiplayerClient.quickJoin($('#playerNickname').value, currentGame.id);
  } catch (error) {
    multiplayerQuickJoin = false;
    setFriendsStatus(error.message);
  }
}

async function joinDedicatedServer(serverId) {
  if (!requirePortalAccount()) return;
  if (!currentGame?.id) { setFriendsStatus('Open a game from the Portal catalogue first.'); return; }
  disconnectMultiplayer(false);
  multiplayerQuickJoin = true;
  multiplayerClient = new PortalMultiplayer({ onMessage: handleMultiplayerMessage, onStatus: handleNetworkStatus });
  try {
    setFriendsStatus('Joining the selected dedicated server…');
    await multiplayerClient.joinServer(serverId, $('#playerNickname').value, currentGame.id);
  } catch (error) {
    multiplayerQuickJoin = false;
    setFriendsStatus(error.message);
  }
}
async function loadDedicatedServers() {
  if (!requirePortalAccount()) return;
  if (!currentGame?.id) { setFriendsStatus('Open a published Portal game before browsing servers.'); return; }
  const panel = $('#serverBrowser'), host = $('#serverBrowserList');
  panel.hidden = false;
  host.textContent = 'Loading available servers…';
  try {
    const data = await socialRequest('/api/games/' + encodeURIComponent(currentGame.id) + '/servers');
    host.replaceChildren();
    if (!data.servers?.length) {
      const empty = document.createElement('p'); empty.className = 'friends-footnote';
      empty.textContent = 'No dedicated servers are available right now. Quick Play can try to wake the configured server.';
      host.append(empty);
      return;
    }
    for (const server of data.servers) {
      const row = document.createElement('div'); row.className = 'server-browser-row';
      const details = document.createElement('span');
      const region = document.createElement('strong'); region.textContent = server.region.toUpperCase();
      const players = document.createElement('small'); players.textContent = server.currentPlayers + ' / ' + server.capacity + ' players';
      details.append(region, players);
      const join = document.createElement('button'); join.type = 'button'; join.className = 'button button-secondary'; join.textContent = 'Join';
      join.addEventListener('click', () => void joinDedicatedServer(server.id));
      row.append(details, join); host.append(row);
    }
    setFriendsStatus(data.servers.length + ' dedicated server(s) available.');
  } catch (error) {
    host.textContent = error.message || 'Could not load servers.';
  }
}

async function createFriendRoom() {
  if (!requirePortalAccount()) return;
  if (!currentGame?.id) {
    setFriendsStatus('Open a game from the Portal catalogue first. Both players need the same catalogue game.');
    return;
  }
  disconnectMultiplayer(false);
  multiplayerClient = new PortalMultiplayer({ onMessage: handleMultiplayerMessage, onStatus: handleNetworkStatus });
  try {
    setFriendsStatus('Connecting to the Portal server…');
    await multiplayerClient.createRoom($('#playerNickname').value, currentGame.id);
  } catch (error) {
    setFriendsStatus(error.message);
  }
}

async function joinFriendRoom(rawCode) {
  if (!requirePortalAccount()) return;
  if (!currentGame?.id) {
    setFriendsStatus('Open the same game from the Portal catalogue before joining your friend.');
    return;
  }
  const code = String(rawCode || $('#joinRoomCode').value).trim().toUpperCase();
  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
    setFriendsStatus('Enter the six-character room code from your friend.');
    return;
  }
  disconnectMultiplayer(false);
  multiplayerClient = new PortalMultiplayer({ onMessage: handleMultiplayerMessage, onStatus: handleNetworkStatus });
  try {
    setFriendsStatus('Connecting to your friend’s room…');
    await multiplayerClient.joinRoom(code, $('#playerNickname').value, currentGame.id);
  } catch (error) {
    setFriendsStatus(error.message);
  }
}

function wireFriends() {
  try {
    const savedNickname = localStorage.getItem('portal-player-nickname');
    if (savedNickname) $('#playerNickname').value = savedNickname.slice(0, 18);
  } catch { /* local storage may be unavailable in private browsing */ }
  $('#playerNickname').addEventListener('change', () => {
    try { localStorage.setItem('portal-player-nickname', $('#playerNickname').value.trim().slice(0, 18)); } catch { /* optional preference */ }
  });
  $('#friendsButton').addEventListener('click', openFriendsDialog);
  $('#closeFriendsButton').addEventListener('click', closeFriendsDialog);
  document.querySelectorAll('[data-close-friends]').forEach((el) => el.addEventListener('click', closeFriendsDialog));
  $('#quickJoinButton').addEventListener('click', quickJoinGame);
  $('#createRoomButton').addEventListener('click', createFriendRoom);
  $('#browseServersButton').addEventListener('click', loadDedicatedServers);
  $('#refreshServersButton').addEventListener('click', loadDedicatedServers);
  $('#joinRoomButton').addEventListener('click', () => joinFriendRoom());
  $('#joinRoomCode').addEventListener('input', (event) => { event.target.value = event.target.value.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, '').slice(0, 6); });
  $('#copyInviteButton').addEventListener('click', async () => {
    const invite = $('#inviteLink').value;
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite);
      setFriendsStatus('Invite link copied. Send it to your friend.');
    } catch {
      $('#inviteLink').focus(); $('#inviteLink').select();
      setFriendsStatus('Select and copy the invite link above.');
    }
  });
  $('#leaveRoomButton').addEventListener('click', () => {
    disconnectMultiplayer(true);
    showToast('You left the multiplayer room.');
  });
  window.addEventListener('beforeunload', () => multiplayerClient?.leave());
}

function wirePlayerButtons() {
  $('#backButton').addEventListener('click', leaveGame);
  $('#resetButton').addEventListener('click', resetGame);
  $('#openCacheButton').addEventListener('click', () => {
    if (!multiplayerClient?.connected) { showToast('Join an online Sky Islands room first.'); return; }
    try { multiplayerClient.openNearestCache(); } catch (error) { showToast(error.message); }
  });
  $('#buildBridgeButton').addEventListener('click', () => {
    if (!multiplayerClient?.connected) { showToast('Join an online Sky Islands room first.'); return; }
    try { multiplayerClient.buildBridgeBlock(); } catch (error) { showToast(error.message); }
  });
  $('#fullscreenButton').addEventListener('click', async () => {
    try {
      if (!document.fullscreenElement) await $('#gameStage').requestFullscreen?.();
      else await document.exitFullscreen?.();
    } catch { showToast('Fullscreen is not available in this browser.'); }
  });
  $('#helpButton').addEventListener('click', () => showToast(currentGame?.mode === 'sky-islands'
    ? (matchMedia('(pointer:coarse)').matches ? 'Use the joystick to move, drag to look, tap Jump. Open Cache and Build Step are in the game HUD.' : 'WASD move, Space jumps, E opens a nearby cache, Q builds a cloud step. Drag to look.')
    : (matchMedia('(pointer:coarse)').matches ? 'Move with the left joystick. Drag the right side to look. Tap JUMP to jump.' : 'Move with WASD or arrow keys. Space jumps. Drag the game view to look around.')));
}

function wireKeyboard() {
  window.addEventListener('keydown', (event) => {
    if (playerView.hidden) return;
    if (['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.code)) event.preventDefault();
    if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode && event.code === 'KeyE') { event.preventDefault(); try { multiplayerClient?.openNearestCache(); } catch (error) { showToast(error.message); } return; }
    if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode && event.code === 'KeyQ') { event.preventDefault(); try { multiplayerClient?.buildBridgeBlock(); } catch (error) { showToast(error.message); } return; }
    keys.add(event.code);
    if (event.code === 'Escape') leaveGame();
  });
  window.addEventListener('keyup', (event) => keys.delete(event.code));
  window.addEventListener('blur', () => { keys.clear(); input.jump = false; touchJumpPressed = false; joystickMoveX = joystickMoveZ = 0; });
}

function resetJoystickVisual() { $('#joystickKnob').style.transform = 'translate(0px,0px)'; }
function setJoystick(event) {
  const rect = $('#joystickZone').getBoundingClientRect();
  const centerX = rect.left + rect.width * 0.5;
  const centerY = rect.top + rect.height * 0.5;
  const dx = event.clientX - centerX, dy = event.clientY - centerY;
  const max = 43, length = Math.hypot(dx, dy), factor = length > max ? max / length : 1;
  const nx = dx * factor, ny = dy * factor;
  joystickMoveX = nx / max;
  joystickMoveZ = -ny / max;
  $('#joystickKnob').style.transform = `translate(${nx}px,${ny}px)`;
}
function wireTouchAndLook() {
  const zone = $('#joystickZone');
  zone.addEventListener('pointerdown', (event) => {
    event.preventDefault(); event.stopPropagation();
    joystickPointer = event.pointerId;
    zone.setPointerCapture(event.pointerId);
    setJoystick(event);
  });
  zone.addEventListener('pointermove', (event) => {
    if (event.pointerId === joystickPointer) { event.preventDefault(); setJoystick(event); }
  });
  const releaseJoystick = (event) => {
    if (event.pointerId !== joystickPointer) return;
    joystickPointer = null; joystickMoveX = 0; joystickMoveZ = 0; resetJoystickVisual();
  };
  zone.addEventListener('pointerup', releaseJoystick);
  zone.addEventListener('pointercancel', releaseJoystick);

  const jump = $('#jumpButton');
  jump.addEventListener('pointerdown', (event) => { event.preventDefault(); touchJumpPressed = true; jump.setPointerCapture(event.pointerId); });
  const releaseJump = () => { touchJumpPressed = false; };
  jump.addEventListener('pointerup', releaseJump); jump.addEventListener('pointercancel', releaseJump); jump.addEventListener('lostpointercapture', releaseJump);

  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  canvas.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.touch-controls, .sky-mode-hud')) return;
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 2) return;
    lookPointer = event.pointerId; lastLook = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (event.pointerId !== lookPointer || !lastLook) return;
    const dx = event.clientX - lastLook.x, dy = event.clientY - lastLook.y;
    input.lookX += dx * 0.32;
    input.lookY += dy * 0.32;
    lastLook = { x: event.clientX, y: event.clientY };
  });
  const releaseLook = (event) => { if (event.pointerId === lookPointer) { lookPointer = null; lastLook = null; } };
  canvas.addEventListener('pointerup', releaseLook); canvas.addEventListener('pointercancel', releaseLook);
}

function wireInstall() {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); deferredInstallPrompt = event; $('#installButton').hidden = false;
  });
  $('#installButton').addEventListener('click', async () => {
    if (!deferredInstallPrompt) { showToast('Use your browser menu and choose Add to Home Screen.'); return; }
    deferredInstallPrompt.prompt(); await deferredInstallPrompt.userChoice; deferredInstallPrompt = null; $('#installButton').hidden = true;
  });
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./service-worker.js').catch((error) => console.warn('Portal offline shell was not registered:', error));
  }
}

async function handleAccountLinks() {
  const params = new URLSearchParams(location.search);
  const verifyToken = params.get('verifyEmail');
  const resetToken = params.get('resetPassword');
  if (verifyToken) {
    try {
      const response = await fetch('/api/security/email/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: verifyToken }) });
      const result = await response.json().catch(() => ({}));
      showToast(response.ok ? 'Email verified.' : (result.error || 'Verification failed.'));
      if (response.ok) await refreshAccount();
    } catch { showToast('Could not verify the email address.'); }
    history.replaceState(null, '', location.pathname);
  }
  if (resetToken) {
    pendingResetToken = resetToken;
    $('#accountModal').hidden = false; $('#accountSignedOut').hidden = false; $('#accountSignedIn').hidden = true;
    $('#accountForm').hidden = true; $('#passwordResetForm').hidden = false;
    document.querySelectorAll('[data-account-mode]').forEach((button) => { button.hidden = true; });
    setAccountMessage('Choose a new password with at least 12 characters.');
  }
}
wireAccount();
void handleAccountLinks();
wireNavigation();
wirePlayerButtons();
wireKeyboard();
wireTouchAndLook();
wireFriends();
wireInstall();
$('#playDemo')?.addEventListener('click', () => startGame(makeDemoScene(), 'Portal First World', 'Portal Team'));
loadCatalog();
