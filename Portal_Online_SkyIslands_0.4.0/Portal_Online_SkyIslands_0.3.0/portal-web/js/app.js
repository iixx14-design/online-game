import { parseScene, makeDemoScene } from './scene.js';
import { createPlayer, stepPlayer } from './player-runtime.js';
import { PortalRenderer } from './renderer.js';
import { PortalMultiplayer } from './multiplayer.js';
import { initAvatarCreator } from './avatar-creator.js';

const $ = (selector) => document.querySelector(selector);
const browseView = $('#browseView');
const playerView = $('#playerView');
const avatarView = $('#avatarView');
const friendsView = $('#friendsView');
const serversView = $('#serversView');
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
let selectedServerGame = null;
let socialData = { friends: [], incoming: [], outgoing: [] };
let multiplayerClient = null;
let multiplayerRoomCode = '';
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
const cameraPointers = new Map();
let lastPinchDistance = 0;
let toastTimer = 0;
let deferredInstallPrompt = null;
let joystickMoveX = 0;
let joystickMoveZ = 0;
let touchJumpPressed = false;
let portalAccount = null;
let portalAccountToken = '';
let accountMode = 'login';
let accountBusy = false;
const ACCOUNT_TOKEN_KEY = 'portal.account.session';
const DEFAULT_AVATAR = Object.freeze({ face: 'face-classic', hair: 'hair-short', torso: 'torso-portal-tee', pants: 'pants-classic', accessory: 'accessory-none' });
let avatarSelections = { ...DEFAULT_AVATAR };
let avatarCreator = null;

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

function setAccountStatus(message = '', kind = '') {
  const status = $('#accountStatus');
  status.textContent = message;
  status.classList.toggle('error', kind === 'error');
  status.classList.toggle('success', kind === 'success');
}

function updateAccountButton() {
  const button = $('#accountButton');
  const label = portalAccount?.username || 'Sign in to Portal';
  button.textContent = portalAccount?.username?.slice(0, 1).toUpperCase() || 'P';
  button.title = portalAccount ? `Signed in as ${label}` : 'Sign in to Portal';
  button.setAttribute('aria-label', portalAccount ? `Portal account: ${label}` : 'Open Portal account');
}

function updateAccountCharacterButton() {
  const button = $('#editCharacterButton');
  const status = $('#accountCharacterStatus');
  if (!button || !status) return;
  const hasCharacter = Boolean(avatarCreator?.hasSaved());
  button.textContent = hasCharacter ? 'Edit character' : 'Create your character';
  status.textContent = hasCharacter ? 'Your character is saved to this account.' : 'You have not saved a character yet.';
}

function setAccountMode(mode) {
  accountMode = mode === 'register' ? 'register' : 'login';
  const register = accountMode === 'register';
  $('#loginTab').classList.toggle('active', !register);
  $('#registerTab').classList.toggle('active', register);
  $('#loginTab').setAttribute('aria-selected', String(!register));
  $('#registerTab').setAttribute('aria-selected', String(register));
  $('#accountUsernameWrap').hidden = !register;
  $('#accountTitle').textContent = register ? 'Create your Portal account' : 'Sign in to Portal';
  $('#accountIntro').textContent = register
    ? 'Choose a username and create a Portal account.'
    : 'Use your Portal username or email to sign in.';
  $('#accountIdentityLabel').textContent = register ? 'Email address' : 'Email or username';
  $('#accountIdentity').type = register ? 'email' : 'text';
  $('#accountIdentity').placeholder = register ? 'you@example.com' : 'Email or username';
  $('#accountIdentity').setAttribute('autocomplete', register ? 'email' : 'username');
  $('#accountPassword').setAttribute('autocomplete', register ? 'new-password' : 'current-password');
  $('#accountPassword').placeholder = register ? 'At least 10 characters' : 'Your password';
  $('#accountSubmit').textContent = register ? 'Create account' : 'Sign in';
  $('#accountPassword').value = '';
  setAccountStatus('');
}

function renderAccountDialog() {
  const signedIn = Boolean(portalAccount);
  $('#accountSignedOut').hidden = signedIn;
  $('#accountSignedIn').hidden = !signedIn;
  if (signedIn) {
    $('#accountTitle').textContent = 'Your Portal account';
    $('#accountIntro').textContent = 'You are signed in on this device.';
    $('#accountAvatarLarge').textContent = portalAccount.username.slice(0, 1).toUpperCase();
    $('#accountUsernameDisplay').textContent = portalAccount.username;
    $('#accountEmailDisplay').textContent = portalAccount.email;
    setAccountStatus('Your account session is active.');
  } else {
    setAccountMode(accountMode);
  }
  updateAccountButton();
  updateAccountCharacterButton();
}

function openAccountDialog() {
  $('#accountModal').hidden = false;
  renderAccountDialog();
  if (portalAccount) {
    $('#signOutButton').focus({ preventScroll: true });
  } else {
    window.setTimeout(() => {
      const field = accountMode === 'register' ? $('#accountUsername') : $('#accountIdentity');
      field.focus({ preventScroll: true });
    }, 60);
  }
}

function closeAccountDialog() {
  $('#accountModal').hidden = true;
  $('#accountPassword').value = '';
}

async function syncPortalCharacter(openCreatorWhenMissing = false) {
  if (!avatarCreator || !portalAccount) return false;
  try {
    const hasCharacter = await avatarCreator.refresh();
    updateAccountCharacterButton();
    if (openCreatorWhenMissing && !hasCharacter) openAvatarPage();
    return hasCharacter;
  } catch (error) {
    console.warn('Portal character profile could not be loaded:', error);
    if (!$('#accountModal').hidden) setAccountStatus('Signed in, but your character profile could not be loaded. Try again from Create your character.', 'error');
    return false;
  }
}

async function restorePortalAccount() {
  try {
    portalAccountToken = localStorage.getItem(ACCOUNT_TOKEN_KEY) || '';
  } catch {
    portalAccountToken = '';
    console.warn('Portal account storage is unavailable in this browser.');
    return;
  }
  if (!portalAccountToken) { updateAccountButton(); return; }
  try {
    const response = await fetch('/api/accounts/me', {
      headers: { Authorization: `Bearer ${portalAccountToken}` },
      cache: 'no-store'
    });
    if (response.status === 401) {
      localStorage.removeItem(ACCOUNT_TOKEN_KEY);
      portalAccountToken = '';
      return;
    }
    const data = await response.json();
    if (!response.ok || !data?.account?.id || !data?.account?.username) {
      throw new Error(data?.error || 'Could not restore your Portal session.');
    }
    portalAccount = data.account;
    updateAccountButton();
    await syncPortalCharacter(true);
    updateAccountCharacterButton();
  } catch (error) {
    console.warn('Portal account session could not be restored:', error);
    updateAccountButton();
  }
}

async function submitPortalAccount(event) {
  event.preventDefault();
  if (accountBusy) return;
  const username = $('#accountUsername').value.trim();
  const identity = $('#accountIdentity').value.trim();
  const password = $('#accountPassword').value;
  const registering = accountMode === 'register';

  if (registering && !/^[A-Za-z0-9_]{3,20}$/.test(username)) {
    setAccountStatus('Username must be 3–20 letters, numbers or underscores.', 'error');
    $('#accountUsername').focus();
    return;
  }
  if (registering && (identity.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identity))) {
    setAccountStatus('Enter a valid email address.', 'error');
    $('#accountIdentity').focus();
    return;
  }
  if (!registering && !identity) {
    setAccountStatus('Enter your email or username.', 'error');
    $('#accountIdentity').focus();
    return;
  }
  if (password.length < 10 || password.length > 128) {
    setAccountStatus('Password must be at least 10 characters and no more than 128.', 'error');
    $('#accountPassword').focus();
    return;
  }

  accountBusy = true;
  const submit = $('#accountSubmit');
  submit.disabled = true;
  submit.textContent = registering ? 'Creating account…' : 'Signing in…';
  setAccountStatus('Connecting securely to Portal…');

  try {
    const response = await fetch(registering ? '/api/accounts/register' : '/api/accounts/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(registering
        ? { username, email: identity, password }
        : { identity, password })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Portal could not complete this request.');
    if (typeof data?.session?.token !== 'string' || !data?.account?.id || !data?.account?.username) {
      throw new Error('Portal returned an incomplete account response. Please try again.');
    }

    try { localStorage.setItem(ACCOUNT_TOKEN_KEY, data.session.token); }
    catch { throw new Error('This browser blocked local storage, so Portal could not save your sign-in.'); }
    portalAccountToken = data.session.token;
    portalAccount = data.account;
    $('#accountPassword').value = '';
    renderAccountDialog();
    await syncPortalCharacter(true);
    renderAccountDialog();
    showToast(registering ? 'Portal account created.' : `Welcome back, ${portalAccount.username}.`);
  } catch (error) {
    setAccountStatus(error?.message || 'Account request failed. Check your connection and try again.', 'error');
  } finally {
    accountBusy = false;
    submit.disabled = false;
    if (!portalAccount) submit.textContent = registering ? 'Create account' : 'Sign in';
  }
}

async function signOutPortalAccount() {
  if (accountBusy) return;
  accountBusy = true;
  $('#signOutButton').disabled = true;
  try {
    if (portalAccountToken) {
      await fetch('/api/accounts/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${portalAccountToken}` }
      }).catch(() => null);
    }
    localStorage.removeItem(ACCOUNT_TOKEN_KEY);
    portalAccountToken = '';
    portalAccount = null;
    avatarCreator?.reset();
    updateAccountCharacterButton();
    renderAccountDialog();
    showToast('You have signed out of Portal.');
  } catch {
    setAccountStatus('This browser could not clear the saved session. Please try again.', 'error');
  } finally {
    accountBusy = false;
    if ($('#signOutButton')) $('#signOutButton').disabled = false;
  }
}

function wireAccount() {
  $('#accountButton').addEventListener('click', openAccountDialog);
  $('#closeAccountButton').addEventListener('click', closeAccountDialog);
  document.querySelectorAll('[data-close-account]').forEach((el) => el.addEventListener('click', closeAccountDialog));
  $('#loginTab').addEventListener('click', () => setAccountMode('login'));
  $('#registerTab').addEventListener('click', () => setAccountMode('register'));
  $('#accountForm').addEventListener('submit', submitPortalAccount);
  $('#signOutButton').addEventListener('click', signOutPortalAccount);
  avatarCreator = initAvatarCreator({
    getToken: () => portalAccountToken,
    onAvatarChanged: (avatar) => {
      avatarSelections = { ...DEFAULT_AVATAR, ...avatar };
      if (currentPlayer) currentPlayer.avatar = { ...avatarSelections };
      updateAccountCharacterButton();
    }
  });
  $('#editCharacterButton').addEventListener('click', () => {
    closeAccountDialog();
    openAvatarPage();
  });
  $('#closeAvatarButton').addEventListener('click', () => {
    avatarCreator?.close();
    setView('discover');
  });
  $('#accountModal').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeAccountDialog();
  });
  setAccountMode('login');
  updateAccountButton();
  void restorePortalAccount();
}

async function loadCatalog() {
  try {
    const response = await fetch('./games/catalog.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Catalog request returned ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data.games)) throw new Error('Catalog format is invalid.');
    catalog = data.games.filter((game) => game && typeof game.id === 'string' && typeof game.title === 'string' && typeof game.scene === 'string');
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
  if (launchGameId) {
    const launchGame = catalog.find((game) => game.id === launchGameId);
    if (launchGame) {
      await openCatalogGame(launchGame);
      if (inviteRoomCode || shouldCreateRoom) {
        window.setTimeout(() => {
          $('#friendsModal').hidden = false;
          if (inviteRoomCode) {
            $('#joinRoomCode').value = inviteRoomCode.toUpperCase();
            setFriendsStatus('Your friend invited you. Choose a nickname and press Join to enter their room.');
          } else {
            setFriendsStatus('Game opened. Choose a nickname and press Create Room to start a private room.');
          }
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
    const play = document.createElement('button'); play.className = 'play-card-button'; play.textContent = 'PLAY';
    play.addEventListener('click', () => openCatalogGame(game));
    footer.append(tag, play); body.append(title, description, footer); card.append(cover, body); gameGrid.append(card);
  }
  emptyState.hidden = filtered.length !== 0;
}

async function openCatalogGame(game) {
  try {
    showToast('Loading world…');
    const response = await fetch(game.scene);
    if (!response.ok) throw new Error(`Could not load scene (${response.status}).`);
    const sceneText = await response.text();
    const scene = parseScene(sceneText);
    startGame(scene, game.title, game.creator || 'Portal creator', game.id, game.mode || '');
  } catch (error) {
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
  if (renderer) renderer.resetCamera();
  currentSpawnIndex = 0;
  currentPlayer = createPlayer(scene, currentSpawnIndex);
  currentPlayer.avatar = { ...avatarSelections };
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
  cameraPointers.clear(); lastLook = null; lastPinchDistance = 0;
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
  currentPlayer.avatar = { ...avatarSelections };
  networkAccumulator += dt;
  if (multiplayerClient?.connected && multiplayerRoomCode && skyLocalAlive && networkAccumulator >= 0.066) {
    networkAccumulator = 0;
    multiplayerClient.sendState({ position: currentPlayer.position, yaw: currentPlayer.yaw, pitch: currentPlayer.pitch, facingYaw: currentPlayer.facingYaw ?? currentPlayer.yaw, walkPhase: currentPlayer.walkPhase || 0, grounded: currentPlayer.grounded, avatar: avatarSelections });
  }
  const remotes = [];
  for (const remote of remotePlayers.values()) {
    if (!remote.renderPosition) remote.renderPosition = [...remote.state.position];
    const smoothing = 1 - Math.exp(-12 * dt);
    for (let axis = 0; axis < 3; axis++) remote.renderPosition[axis] += (remote.state.position[axis] - remote.renderPosition[axis]) * smoothing;
    const yawDelta = Math.atan2(Math.sin(remote.state.yaw - (remote.renderYaw ?? remote.state.yaw)), Math.cos(remote.state.yaw - (remote.renderYaw ?? remote.state.yaw)));
    remote.renderYaw = (remote.renderYaw ?? remote.state.yaw) + yawDelta * smoothing;
    remotes.push({ ...remote.state, position: remote.renderPosition, yaw: remote.renderYaw, colorIndex: remote.colorIndex, alive: remote.alive, avatar: remote.state.avatar });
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
  currentPlayer.avatar = { ...avatarSelections };
  renderer?.resetCamera();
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
  if (view === 'library') showToast('Your saved worlds are stored on this device in this preview.');
  if (view === 'about') $('#aboutSection').scrollIntoView({ behavior: 'smooth', block: 'center' });
  renderCatalog();
}

function wireNavigation() {
  document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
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
    if (currentScene) {
      currentPlayer = createPlayer(currentScene, currentSpawnIndex);
      currentPlayer.avatar = { ...avatarSelections };
    }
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
    setFriendsStatus(message.type === 'room_created' ? 'Room created! Share the invite link with your friend.' : 'Joined the room! You can see each other in the game.');
    showToast(message.type === 'room_created' ? `Room ${multiplayerRoomCode} created.` : `Joined room ${multiplayerRoomCode}.`);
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

async function createFriendRoom() {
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
  $('#createRoomButton').addEventListener('click', createFriendRoom);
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
  $('#cameraZoomIn').addEventListener('click', () => renderer?.zoomBy(-1.1));
  $('#cameraZoomOut').addEventListener('click', () => renderer?.zoomBy(1.1));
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
    ? (matchMedia('(pointer:coarse)').matches ? 'Use the joystick to move, drag the right side to look, pinch or use +/− to zoom, and tap Jump. Open Cache and Build Step are in the game HUD.' : 'WASD move, Space jumps, E opens a nearby cache, Q builds a cloud step. Right-drag to look and scroll to zoom.')
    : (matchMedia('(pointer:coarse)').matches ? 'Move with the left joystick. Drag the right side to look. Pinch or use +/− to zoom. Tap JUMP to jump.' : 'Move with WASD or arrow keys. Space jumps. Hold right mouse and drag to look; use the scroll wheel to zoom.')));
}

function wireKeyboard() {
  window.addEventListener('keydown', (event) => {
    if (playerView.hidden) return;
    if (['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.code)) event.preventDefault();
    if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode && event.code === 'KeyE') { event.preventDefault(); try { multiplayerClient?.openNearestCache(); } catch (error) { showToast(error.message); } return; }
    if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode && event.code === 'KeyQ') { event.preventDefault(); try { multiplayerClient?.buildBridgeBlock(); } catch (error) { showToast(error.message); } return; }
    keys.add(event.code);
    if (event.code === 'Escape') leaveGame();
    if (event.code === 'Equal' || event.code === 'NumpadAdd') { event.preventDefault(); renderer?.zoomBy(-0.9); }
    if (event.code === 'Minus' || event.code === 'NumpadSubtract') { event.preventDefault(); renderer?.zoomBy(0.9); }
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
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    renderer?.zoomBy(event.deltaY * .012);
  }, { passive: false });

  canvas.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.touch-controls, .sky-mode-hud, .camera-zoom-controls')) return;
    if (event.pointerType === 'mouse' && event.button !== 2) return;
    if (event.pointerType === 'touch') {
      const rect = canvas.getBoundingClientRect();
      if (event.clientX < rect.left + rect.width * .42) return;
    }
    event.preventDefault();
    cameraPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    canvas.setPointerCapture(event.pointerId);
    if (cameraPointers.size === 1) {
      lookPointer = event.pointerId;
      lastLook = { x: event.clientX, y: event.clientY };
      lastPinchDistance = 0;
    } else if (cameraPointers.size === 2) {
      lookPointer = null;
      lastLook = null;
      const points = [...cameraPointers.values()];
      lastPinchDistance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
    }
  });

  canvas.addEventListener('pointermove', (event) => {
    if (!cameraPointers.has(event.pointerId)) return;
    const previous = cameraPointers.get(event.pointerId);
    cameraPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (cameraPointers.size >= 2 && event.pointerType === 'touch') {
      const points = [...cameraPointers.values()].slice(0, 2);
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      if (lastPinchDistance > 0) renderer?.zoomBy((lastPinchDistance - distance) * .035);
      lastPinchDistance = distance;
      return;
    }
    if (event.pointerId !== lookPointer || !lastLook) return;
    const dx = event.clientX - lastLook.x;
    const dy = event.clientY - lastLook.y;
    input.lookX += dx * .22;
    input.lookY += dy * .22;
    lastLook = { x: event.clientX, y: event.clientY };
  });

  const releaseLook = (event) => {
    cameraPointers.delete(event.pointerId);
    if (event.pointerId === lookPointer) {
      lookPointer = null;
      lastLook = null;
    }
    if (cameraPointers.size < 2) lastPinchDistance = 0;
    if (cameraPointers.size === 1) {
      const [pointerId, point] = [...cameraPointers.entries()][0];
      lookPointer = pointerId;
      lastLook = { ...point };
    }
  };
  canvas.addEventListener('pointerup', releaseLook);
  canvas.addEventListener('pointercancel', releaseLook);
  canvas.addEventListener('lostpointercapture', releaseLook);
}

function wireInstall() {
  const installButton = $('#installButton');
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches
    || navigator.standalone === true;

  if (isIOS && !isStandalone) {
    installButton.hidden = false;
    installButton.textContent = 'Add to Home';
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    installButton.textContent = 'Install';
    installButton.hidden = false;
  });

  installButton.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      installButton.hidden = true;
      return;
    }
    if (isIOS) {
      showToast('In Safari, tap Share, then choose Add to Home Screen to install Portal.');
    } else {
      showToast('Open your browser menu and choose Install app or Add to Home Screen.');
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    installButton.hidden = true;
    showToast('Portal has been added to your device.');
  });

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./service-worker.js')
      .catch((error) => console.warn('Portal offline shell was not registered:', error));
  }
}

wireNavigation();
wireAccount();
wirePlayerButtons();
wireKeyboard();
wireTouchAndLook();
wireFriends();
wireInstall();
$('#playDemo')?.addEventListener('click', () => startGame(makeDemoScene(), 'Portal First World', 'Portal Team'));
loadCatalog();
