import { parseScene, makeDemoScene } from './scene.js';
import { createPlayer, restorePlayerLocation, stepPlayer } from './player-runtime.js';
import { PortalRenderer } from './renderer.js';
import { PortalVR } from './portal-vr.js';
import { PortalMultiplayer, PortalVoiceChat } from './multiplayer.js';
import { initAvatarCreator } from './avatar-creator.js';
import { initAvatarItemWorkshop } from './avatar-item-workshop.js';
import { initPortalPlanetManagement } from './planet-management.js';
import { initPortalModelLibrary } from './portal-model-library.js';
import { serializeWorldScene } from './world-format.js';
import {
  PORTAL_CONNECTED_REGION_LAYOUT,
  PORTAL_CONNECTED_WORLD_ROOM_ID,
  buildPortalConnectedWorld,
  getPortalConnectedRegion,
  getPortalConnectedRegionAt,
  getPortalConnectedWorldSpawn,
  isPortalConnectedWorldLocation,
  updatePortalConnectedWorldStreaming
} from './connected-universe.js';
import { PortalScriptRuntime } from './script-runtime.js';
import {
  addRecentlyPlayedGame, getFavoriteGames, getRecentlyPlayedGames,
  loadGameLibrary, saveGameLibrary, toggleFavoriteGame
} from './game-library.js';

const $ = (selector) => document.querySelector(selector);
const browseView = $('#browseView');
const playerView = $('#playerView');
const avatarView = $('#avatarView');
const friendsView = $('#friendsView');
const serversView = $('#serversView');
const marketplaceView = $('#marketplaceView');
const gameGrid = $('#gameGrid');
const emptyState = $('#emptyState');
const toast = $('#toast');
const canvas = $('#gameCanvas');
const input = { moveX: 0, moveZ: 0, lookX: 0, lookY: 0, jump: false };
const keys = new Set();
let catalog = [];
let builtInCatalog = [];
const LOCATION_SCENE_CACHE_LIMIT = 12;
const locationSceneCache = new Map();
const locationSceneRequests = new Map();
let activeCategory = 'All';
let currentScene = null;
let currentPlayer = null;
let renderer = null;
let portalVR = null;
// Native iPhone/Android motion bridge used by Portal Player's H1 Alpha mode.
// The phone supplies relative orientation only; WebXR remains the stereo path.
let nativeH1Motion = null;
window.addEventListener('portal:h1-motion-start', () => {
  nativeH1Motion = {
    baseYaw: Number(currentPlayer?.yaw) || 0,
    basePitch: Number(currentPlayer?.pitch) || 0,
    yaw: 0,
    pitch: 0,
    roll: 0
  };
});
window.addEventListener('portal:h1-motion', (event) => {
  const detail = event?.detail || {};
  const finite = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
  if (!nativeH1Motion) {
    nativeH1Motion = {
      baseYaw: Number(currentPlayer?.yaw) || 0,
      basePitch: Number(currentPlayer?.pitch) || 0,
      yaw: 0, pitch: 0, roll: 0
    };
  }
  nativeH1Motion.yaw = Math.atan2(Math.sin(finite(detail.yaw)), Math.cos(finite(detail.yaw)));
  nativeH1Motion.pitch = Math.max(-0.75, Math.min(1.45, finite(detail.pitch)));
  nativeH1Motion.roll = Math.atan2(Math.sin(finite(detail.roll)), Math.cos(finite(detail.roll)));
});
window.addEventListener('portal:h1-motion-stop', () => {
  nativeH1Motion = null;
});

// Browser-only sensor fallback for testing head-look on an iPhone.
// Full headset VR continues to use PortalVR/WebXR below.
let phoneMotionLookActive = false;
let phoneMotionBaseline = null;
let phoneHeldObjects = { left: null, right: null };
let phoneGripWasPressed = { left: false, right: false };

function wrapPhoneMotionDegrees(value) {
  return ((value + 540) % 360) - 180;
}

function handlePhoneDeviceOrientation(event) {
  if (!phoneMotionLookActive || !currentPlayer) return;
  if (event.alpha == null || event.gamma == null) return;
  const alpha = Number(event.alpha);
  const gamma = Number(event.gamma);
  if (!Number.isFinite(alpha) || !Number.isFinite(gamma)) return;

  // In landscape, gamma is the useful screen-vertical tilt axis. Its sign
  // reverses between the two landscape rotations, so account for screen angle.
  const screenAngle = Number(window.screen?.orientation?.angle ?? window.orientation ?? 0);
  const landscapeSign = screenAngle < 0 || screenAngle >= 180 ? -1 : 1;

  // The first valid reading establishes the neutral forward direction.
  if (!phoneMotionBaseline) {
    phoneMotionBaseline = { alpha, gamma, screenAngle };
    showToast('PHONE LOOK calibrated · move your phone to look around.');
    return;
  }

  // Device alpha increases opposite to the game camera's expected yaw.
  // Gamma tracks vertical tilt in landscape; keep its delta unwrapped.
  const yaw = -wrapPhoneMotionDegrees(alpha - phoneMotionBaseline.alpha) * Math.PI / 180;
  const pitch = Math.max(-1.45, Math.min(1.45,
    -(gamma - phoneMotionBaseline.gamma) * landscapeSign * Math.PI / 180));
  window.dispatchEvent(new CustomEvent('portal:h1-motion', {
    detail: { yaw, pitch, roll: 0 }
  }));
}

// Bluetooth Nintendo Joy-Con input for phone-based Portal VR.
function readPhoneJoyConInput() {
  const pads = Array.from(navigator.getGamepads?.() || []).filter(pad => pad?.connected);
  const joyCons = pads.filter(pad => /joy.?con|nintendo/i.test(pad.id || ""));
  if (!joyCons.length) return null;
  const left = joyCons.find(pad => /\(L\)|left/i.test(pad.id || ""));
  const right = joyCons.find(pad => /\(R\)|right/i.test(pad.id || ""));
  const combined = joyCons.find(pad => /L\s*\+\s*R|left.*right|right.*left/i.test(pad.id || ""));
  const unknown = joyCons.filter(pad => pad !== left && pad !== right && pad !== combined);
  const leftPad = left || combined || unknown[0] || null;
  const rightPad = right || combined || unknown[1] || null;
  if (!leftPad && !rightPad) return null;
  const readStick = (pad, offset = 0) => {
    if (!pad?.axes || pad.axes.length < offset + 2) return [0, 0];
    const shape = value => {
      const n = Number(value) || 0, magnitude = Math.abs(n);
      return magnitude < 0.18 ? 0 : Math.sign(n) * Math.min(1, (magnitude - 0.18) / 0.82);
    };
    return [shape(pad.axes[offset]), shape(pad.axes[offset + 1])];
  };
  const pressed = (pad, indexes) => indexes.some(index => {
    const button = pad?.buttons?.[index];
    return Boolean(button && (button.pressed || Number(button.value) > 0.72));
  });
  const [moveX, moveY] = readStick(leftPad, 0);
  const [handX, handY] = readStick(rightPad, combined === rightPad && rightPad.axes?.length >= 4 ? 2 : 0);
  return {
    moveX, moveZ: -moveY,
    jump: pressed(leftPad, [0, 1, 2, 3]) || pressed(rightPad, [0, 1, 2, 3]),
    hands: {
      left: { x: -0.24, y: -0.18, grab: pressed(leftPad, [4, 5, 6, 7]) },
      right: { x: 0.24 + handX * 0.2, y: -0.18 - handY * 0.2, grab: pressed(rightPad, [4, 5, 6, 7]) }
    }
  };
}

function updatePhoneJoyConObjectGrabs(joyCons) {
  if (!currentScene || !currentPlayer || !joyCons) {
    for (const side of ['left', 'right']) {
      if (phoneHeldObjects[side]) delete phoneHeldObjects[side].phoneHeldBy;
      phoneHeldObjects[side] = null;
      phoneGripWasPressed[side] = false;
    }
    return;
  }
  const yaw = Number(currentPlayer.yaw) || 0;
  const forward = [Math.sin(yaw), 0, -Math.cos(yaw)];
  const right = [Math.cos(yaw), 0, Math.sin(yaw)];
  const entities = Array.isArray(currentScene.entities) ? currentScene.entities : [];
  for (const side of ['left', 'right']) {
    const hand = joyCons.hands?.[side];
    const gripping = Boolean(hand?.grab);
    const handPosition = [
      currentPlayer.position[0] + forward[0] * 0.72 + right[0] * (Number(hand?.x) || 0),
      currentPlayer.position[1] + 0.76 + (Number(hand?.y) || 0),
      currentPlayer.position[2] + forward[2] * 0.72 + right[2] * (Number(hand?.x) || 0)
    ];
    if (gripping && !phoneGripWasPressed[side] && !phoneHeldObjects[side]) {
      let nearest = null;
      let nearestDistance = 1.35;
      for (const entity of entities) {
        if (!entity || entity.active === false || !Array.isArray(entity.position) || entity.position.length !== 3) continue;
        const name = String(entity.name || '');
        if (/spawn|player|vehicle|portal|terrain|ground|platform|floor|wall|ceiling|camera|light/i.test(name)) continue;
        const scale = Array.isArray(entity.scale) ? entity.scale.map(value => Math.abs(Number(value) || 0)) : [0.5, 0.5, 0.5];
        if (Math.max(...scale) > 1.45 || Math.max(...scale) < 0.04) continue;
        const distance = Math.hypot(
          entity.position[0] - handPosition[0],
          entity.position[1] - handPosition[1],
          entity.position[2] - handPosition[2]
        );
        if (distance < nearestDistance) {
          nearest = entity;
          nearestDistance = distance;
        }
      }
      phoneHeldObjects[side] = nearest;
      if (nearest) nearest.phoneHeldBy = side;
    }
    const held = phoneHeldObjects[side];
    if (held && gripping) {
      held.position[0] = handPosition[0] + forward[0] * 0.18;
      held.position[1] = handPosition[1] - 0.04;
      held.position[2] = handPosition[2] + forward[2] * 0.18;
    } else if (held && !gripping) {
      delete held.phoneHeldBy;
      phoneHeldObjects[side] = null;
    }
    phoneGripWasPressed[side] = gripping;
  }
}

function updatePhoneMotionButton() {
  const button = $('#phoneMotionButton');
  if (!button) return;
  button.textContent = phoneMotionLookActive ? 'STOP LOOK' : 'PHONE LOOK';
  button.classList.toggle('is-active', phoneMotionLookActive);
  button.setAttribute('aria-pressed', String(phoneMotionLookActive));
  button.title = phoneMotionLookActive
    ? 'Stop phone motion head-look'
    : 'Use this phone’s motion sensors for temporary head-look testing';
}

function stopPhoneMotionLook(quiet = false) {
  if (!phoneMotionLookActive) return;
  phoneMotionLookActive = false;
  phoneMotionBaseline = null;
  window.removeEventListener('deviceorientation', handlePhoneDeviceOrientation, true);
  window.dispatchEvent(new Event('portal:h1-motion-stop'));
  updatePhoneMotionButton();
  if (!quiet) showToast('Phone look stopped.');
}

async function togglePhoneMotionLook() {
  if (phoneMotionLookActive) {
    stopPhoneMotionLook();
    return;
  }
  if (!currentScene || !currentPlayer) {
    showToast('Enter a Portal world before enabling phone look.');
    return;
  }
  if (portalVR?.active) {
    showToast('Exit H1 VR before using phone look.');
    return;
  }

  const Orientation = window.DeviceOrientationEvent;
  if (!Orientation) {
    showToast('This browser does not expose device-orientation sensors.');
    return;
  }

  try {
    // iOS Safari requires this permission request to originate from a tap.
    if (typeof Orientation.requestPermission === 'function') {
      const permission = await Orientation.requestPermission();
      if (permission !== 'granted') {
        showToast('Motion access was not granted. Allow motion access and try again.');
        return;
      }
    }

    phoneMotionBaseline = null;
    // Remove any diagnostic panel created before phone look was activated.
    document.querySelector('#portalVehicleModelDiagnostic')?.remove();
    phoneMotionLookActive = true;
    window.addEventListener('deviceorientation', handlePhoneDeviceOrientation, true);
    window.dispatchEvent(new Event('portal:h1-motion-start'));
    updatePhoneMotionButton();
    showToast('Phone look enabled · hold your phone sideways and move it gently to calibrate.');
  } catch (error) {
    stopPhoneMotionLook(true);
    showToast(error?.message || 'Could not enable phone motion access.');
  }
}
let currentGame = null;
let currentExperienceInventory = [];
let connectedWorldState = null;
let connectedRegionHandoffPromise = null;
let preserveConnectedPositionOnRoomJoin = false;
let lastConnectedWorldStreamAt = 0;
let scriptRuntime = null;
let gamePaused = false;
let selectedServerGame = null;
let socialData = { friends: [], incoming: [], outgoing: [] };
let socialPresence = new Map();
let activeDirectMessageFriend = null;
let activeFriendPassportId = '';
let directMessages = [];
let directMessageLoading = false;
let directMessageReloadPending = false;
let multiplayerClient = null;
let multiplayerRoomCode = '';
let multiplayerPlayerId = '';
let remotePlayers = new Map();
const gameChatMessages = [];
let networkAccumulator = 0;
let currentSpawnIndex = 0;
let skyGameState = null;
let portalTagPortalCooldown = 0;
let portalTagLocalPortals = {};
let skyLocalAlive = true;
let skyBlocks = 0;
let animationId = 0;
let previousFrame = 0;
let joystickPointer = null;
let lookPointer = null;
let lastLook = null;
const cameraPointers = new Map();
let lastPinchDistance = 0;
let pointerLockRequestPending = false;
let toastTimer = 0;
let deferredInstallPrompt = null;
let joystickMoveX = 0;
let joystickMoveZ = 0;
let touchJumpPressed = false;
let portalAccount = null;
let portalAccountToken = '';
let supportPlaySession = null;
let supportPlayCountdownTimer = null;
let accountMode = 'login';
let accountBusy = false;
let accountRestorePromise = Promise.resolve();
let portalCatalogReady = false;
let accountAutoSpawned = false;
let accountAutoSpawnPromise = null;
let lastLocationSaveAt = 0;
let locationSavePromise = null;
let currentVehicle = null;
let vehicleBlueprints = new Map();
const remoteVehicleModels = new Map();
let planetTravelBusy = false;
const ACCOUNT_TOKEN_KEY = 'portal.account.session';
const ADMIN_VOICE_GAME_ID = 'admin-voice-lounge';
const DEFAULT_AVATAR = Object.freeze({ face: 'face-classic', hair: 'hair-short', torso: 'torso-portal-tee', pants: 'pants-classic', accessory: 'accessory-none' });
let avatarSelections = { ...DEFAULT_AVATAR };
let avatarCatalogItems = [];
let avatarCreator = null;
let avatarItemWorkshop = null;
let planetManagement = null;
let modelLibrary = null;
let adminFlyEnabled = false;
let adminImmortalEnabled = false;
let adminFlyUpPressed = false;
let adminFlyDownPressed = false;
let adminRoleInfo = null;
let adminVoiceChat = null;
let adminVoiceStatus = 'Join the lounge server to connect voice.';
let adminVoiceMicEnabled = false;
let adminVoiceMuted = false;
const adminVoicePlayers = new Map();
let adminPageReady = false;
let adminPageWired = false;
let activeView = 'discover';
let marketplaceSearchTimer = null;
let gameLibrary = loadGameLibrary();

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2600);
}

let portalVehicleRenderDiagnostic = null;
function appendPortalVehicleRenderDiagnostic(panel) {
  if (!panel || !portalVehicleRenderDiagnostic) return;
  const detail = portalVehicleRenderDiagnostic;
  const addLine = (message) => {
    const line = document.createElement('p');
    line.style.margin = '0 0 5px';
    line.textContent = message;
    panel.append(line);
  };
  addLine('GPU car pass: ' + String(detail.stage || 'unknown') + ' · '
    + (Number(detail.hullCount) || 0) + ' hull anchor(s), '
    + (Number(detail.groupCount) || 0) + ' group(s), '
    + (Number(detail.meshCount) || 0) + ' mesh(es), '
    + (Number(detail.drawCalls) || 0) + ' draw call(s)');
  addLine('Scene vehicle entities: ' + (Number(detail.vehicleEntityCount) || 0)
    + (Array.isArray(detail.vehicleEntityNames) && detail.vehicleEntityNames.length
      ? ' · ' + detail.vehicleEntityNames.join(', ') : ' · none found'));
  addLine('Texture inputs: UV0 ' + (Number(detail.uv0MeshCount) || 0) + '/'
    + (Number(detail.meshCount) || 0) + ' meshes, '
    + (Number(detail.paintMapCount) || 0) + ' paint map(s), '
    + (Number(detail.decodedPaintMapCount) || 0) + ' decoded');
  addLine('GPU: ' + (Number(detail.triangles) || 0) + ' triangles, '
    + (Number(detail.gpuTextureCount) || 0) + ' texture allocation(s), WebGL error: '
    + String(detail.glErrorName || 'not reported')
    + (detail.contextLost ? ' · context lost' : ''));
  if (detail.reason) addLine('GPU detail: ' + String(detail.reason).slice(0, 220));
  if (detail.glError && detail.glError !== 0 || detail.stage === 'threw') {
    panel.style.borderColor = 'rgba(255,154,120,.8)';
  }
}
window.addEventListener('portal:vehicle-model-status', (event) => {
  // The detailed vehicle diagnostics are developer-only; never cover the mobile game view.
  if (window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(max-width: 900px)').matches) return;
  const detail = event.detail || {};
  if (detail.status !== 'error' && detail.status !== 'loaded') return;
  const panel = (() => {
    let current = document.querySelector('#portalVehicleModelDiagnostic');
    if (!current) {
      current = document.createElement('section');
      current.id = 'portalVehicleModelDiagnostic';
      current.setAttribute('role', 'status');
      current.setAttribute('aria-live', 'polite');
      Object.assign(current.style, {
        position: 'fixed', zIndex: '10000', right: '12px', bottom: '12px',
        width: 'min(440px, calc(100vw - 24px))', padding: '12px 14px',
        border: '1px solid rgba(255,154,120,.55)', borderRadius: '12px',
        background: 'rgba(24,18,28,.96)', color: '#fff2ec',
        boxShadow: '0 12px 34px rgba(0,0,0,.4)', font: '12px/1.45 system-ui,sans-serif',
        overflowWrap: 'anywhere'
      });
      document.body.append(current);
    }
    current.replaceChildren();
    return current;
  })();

  const addLine = (message) => {
    const line = document.createElement('p');
    line.style.margin = '0 0 5px';
    line.textContent = message;
    panel.append(line);
  };

  if (detail.status === 'error') {
    const label = String(detail.key || 'vehicle').replace(/[^a-z0-9 -]/gi, '').slice(0, 30);
    const reason = String(detail.message || 'Unknown model loading error').slice(0, 180);
    showToast('Portal ' + label + ' model failed to load: ' + reason);
    panel.style.borderColor = 'rgba(255,154,120,.55)';
    addLine(label + ': ' + reason);
    return;
  }

  panel.style.borderColor = 'rgba(116,210,171,.55)';
  addLine('Portal vehicle texture check');
  if (detail.pipeline) addLine('Render path: ' + String(detail.pipeline).slice(0, 60));
  const stats = Array.isArray(detail.textureStats) ? detail.textureStats : [];
  if (!stats.length) {
    addLine('Model loaded, but no material texture report was supplied.');
    return;
  }
  for (const item of stats.slice(0, 3)) {
    const label = String(item.label || 'Vehicle');
    const mapCount = Number(item.baseColorTextureCount) || 0;
    const imageCount = Number(item.baseColorImageCount) || 0;
    const materialCount = Number(item.materialTextureCount) || 0;
    const decodedCount = Number(item.decodedMaterialTextureCount) || 0;
    const glbBaseColorCount = Number(item.glbBaseColorMaterialCount) || 0;
    const glbImageCount = Number(item.glbEmbeddedImageCount) || 0;
    const restoredCount = Number(item.restoredBaseColorMapCount) || 0;
    const pbr = item.pbrTextureCounts || {};
    const sizes = Array.isArray(item.baseColorTextureSizes) ? item.baseColorTextureSizes.join(', ') : '';
    addLine(label + ': GLB has ' + glbBaseColorCount + ' paint slot(s), ' + glbImageCount
      + ' embedded image(s); Three.js has ' + mapCount + ' map(s), ' + imageCount + ' decoded');
    addLine('  All material maps: ' + materialCount + ' (' + decodedCount + ' decoded)'
      + (restoredCount ? ' · restored ' + restoredCount + ' map(s)' : ''));
    if (materialCount > mapCount) {
      addLine('  Other PBR maps: normal ' + (Number(pbr.normal) || 0)
        + ', metal/rough ' + (Number(pbr.metallicRoughness) || 0)
        + ', occlusion ' + (Number(pbr.occlusion) || 0)
        + ', emissive ' + (Number(pbr.emissive) || 0));
    }
    if (sizes) addLine('  Base-colour image sizes: ' + sizes);
  }
  if (stats.some(item => Number(item.glbBaseColorMaterialCount) > 0)
    && stats.every(item => !(Number(item.baseColorTextureCount) > 0))) {
    panel.style.borderColor = 'rgba(255,154,120,.75)';
    addLine('The GLB contains paint maps, but Three.js could not attach them to the car materials.');
  } else if (stats.every(item => !(Number(item.glbBaseColorMaterialCount) > 0))) {
    panel.style.borderColor = 'rgba(255,154,120,.75)';
    addLine('The downloaded GLB material data contains no base-colour paint slot.');
  } else if (stats.some(item => Number(item.baseColorTextureCount) > 0)
    && stats.every(item => !(Number(item.baseColorImageCount) > 0))) {
    panel.style.borderColor = 'rgba(255,154,120,.75)';
    addLine('A base-colour map is assigned, but its image has not decoded.');
  } else {
    addLine('Base-colour images decoded. If paint still looks flat, the remaining fault is GPU rendering.');
  }
  // Another PortalRenderer may finish loading after the game renderer's GPU
  // report; preserve that report whenever the model panel is rebuilt.
  appendPortalVehicleRenderDiagnostic(panel);
});
window.addEventListener('portal:vehicle-render-status', (event) => {
  portalVehicleRenderDiagnostic = event.detail || {};
  appendPortalVehicleRenderDiagnostic(document.querySelector('#portalVehicleModelDiagnostic'));
});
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

function hasRenderablePlayerState(player) {
  const position = player?.state?.position;
  return Array.isArray(position) && position.length === 3 && position.every(Number.isFinite);
}

function getPlayerDisplayName() {
  const username = (supportPlaySession?.targetUsername || portalAccount?.username)?.trim();
  if (username) return username.slice(0, 20);
  return ($('#playerNickname')?.value?.trim() || 'Player').slice(0, 18);
}

function syncPlayerNameField() {
  const field = $('#playerNickname');
  if (!field) return;
  const label = $('#playerNicknameLabel');
  if (portalAccount?.username) {
    field.value = portalAccount.username;
    field.disabled = true;
    if (label) label.textContent = 'Your Portal username';
  } else {
    field.disabled = false;
    if (label) label.textContent = 'Your nickname';
  }
}

function updateAccountButton() {
  const button = $('#accountButton');
  const label = portalAccount?.username || 'Sign in to Portal';
  button.textContent = portalAccount?.username?.slice(0, 1).toUpperCase() || 'P';
  button.title = portalAccount ? `Signed in as ${label}` : 'Sign in to Portal';
  button.setAttribute('aria-label', portalAccount ? `Portal account: ${label}` : 'Open Portal account');
  updateAdminNavigation();
  renderCatalog();
}

function isPortalAdmin() {
  return !supportPlaySession && Boolean(portalAccount?.isAdmin || portalAccount?.role === 'admin' || portalAccount?.role === 'owner');
}

function updateAdminNavigation() {
  const enabled = isPortalAdmin();
  for (const selector of ['#adminNavButton','#adminMobileNavButton']) {
    const button = $(selector);
    if (button) button.hidden = !enabled;
  }
  const controls = $('#adminGameControls');
  if (controls) controls.hidden = !enabled;
  const fly = $('#adminFlyToggle');
  if (fly) fly.textContent = adminFlyEnabled ? 'Disable flight' : 'Enable flight';
  const immortal = $('#adminImmortalStatus');
  if (immortal) immortal.textContent = portalAccount?.role === 'owner'
    ? 'God mode: ' + (adminImmortalEnabled ? 'ON' : 'OFF')
    : 'God mode: OFF · OWNER only';
  const touchFlight = $('#adminFlyTouchControls');
  if (touchFlight) touchFlight.hidden = !(enabled && adminFlyEnabled);
  if (!enabled || !adminFlyEnabled) {
    adminFlyUpPressed = false;
    adminFlyDownPressed = false;
  }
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
  $('#closeAccountButton').hidden = !signedIn;
  updateAccountButton();
  syncPlayerNameField();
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
  if (!portalAccount) return;
  $('#accountModal').hidden = true;
  $('#accountPassword').value = '';
}

async function savePlayerLocation(force = false, keepalive = false) {
  if (!portalAccountToken || !currentGame?.id || !currentPlayer
    || currentGame.adminOnly || supportPlaySession) return false;
  const now = Date.now();
  if (!force && now - lastLocationSaveAt < 8000) return false;
  if (locationSavePromise) return locationSavePromise;
  const payload = {
    gameId: currentGame.id,
    position: [...currentPlayer.position],
    yaw: Number(currentPlayer.yaw) || 0,
    facingYaw: Number(currentPlayer.facingYaw) || 0,
    vehicleId: currentVehicle?.id || ''
  };
  lastLocationSaveAt = now;
  locationSavePromise = (async () => {
    try {
      const response = await fetch('/api/universe/location', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + portalAccountToken, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: Boolean(keepalive),
        cache: 'no-store'
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Portal could not save your location.');
      return true;
    } catch (error) {
      console.warn('Portal location save failed:', error?.message || error);
      return false;
    }
  })().finally(() => { locationSavePromise = null; });
  return locationSavePromise;
}

async function maybeSpawnPortalPlayer() {
  if (!portalAccountToken || !portalAccount || !portalCatalogReady || accountAutoSpawned
    || accountAutoSpawnPromise || !playerView.hidden || currentGame?.id) return;
  accountAutoSpawned = true;
  accountAutoSpawnPromise = (async () => {
    try {
      const response = await fetch('/api/universe/location', {
        headers: { Authorization: 'Bearer ' + portalAccountToken },
        cache: 'no-store'
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Portal could not restore your saved place.');
      const saved = data.location && typeof data.location.gameId === 'string' ? data.location : null;
      const game = (saved && catalog.find((entry) => entry.id === saved.gameId && !entry.adminOnly))
        || catalog.find((entry) => entry.id === 'portal-plaza');
      if (!game) throw new Error('The Portal Nexus is not available in the world catalogue.');
      const savedLocation = saved?.gameId === game.id ? saved : null;
      await playGame(game, { savedLocation });
      if (!currentGame?.id || playerView.hidden) accountAutoSpawned = false;
    } catch (error) {
      accountAutoSpawned = false;
      showToast(error?.message || 'Portal could not start your saved world.');
    }
  })().finally(() => { accountAutoSpawnPromise = null; });
  return accountAutoSpawnPromise;
}

function ensureVehicleHud() {
  let hud = $('#portalVehicleHud');
  if (!hud) {
    hud = document.createElement('div');
    hud.id = 'portalVehicleHud';
    hud.className = 'portal-vehicle-hud';
    hud.innerHTML = '<div class="portal-vehicle-caption" id="portalVehicleCaption">PLANETARY VEHICLES</div><button type="button" class="portal-vehicle-action" id="portalVehicleBoardButton">E · BOARD VEHICLE</button><button type="button" class="portal-vehicle-action portal-vehicle-warp" id="portalVehicleLightspeedButton">L · LIGHTSPEED ATLAS</button><button type="button" class="portal-vehicle-action portal-model-place-action" id="portalModelPlaceButton">＋ · PLACE MODEL</button>';
    playerView.append(hud);
    $('#portalVehicleBoardButton').addEventListener('click', togglePortalVehicle);
    $('#portalModelPlaceButton').addEventListener('click', () => void modelLibrary?.openPlacementPanel());
    $('#portalVehicleLightspeedButton').addEventListener('click', () => {
      if (!currentVehicle?.lightSpeed) { showToast('Board the Pulse Courier to plot a lightspeed route.'); return; }
      $('#worldGateButton')?.click();
    });
  }
  return hud;
}

function updateVehicleHud() {
  const hud = ensureVehicleHud();
  hud.hidden = !currentVehicle && currentGame?.mode !== 'planet';
  const board = $('#portalVehicleBoardButton');
  const lightspeed = $('#portalVehicleLightspeedButton');
  if (board) board.textContent = currentVehicle ? 'E · EXIT ' + currentVehicle.name.toUpperCase() : 'E · BOARD NEARBY VEHICLE';
  if (lightspeed) {
    lightspeed.disabled = !currentVehicle?.lightSpeed;
    lightspeed.textContent = currentVehicle?.lightSpeed ? 'L · LIGHTSPEED ATLAS' : 'LIGHTSPEED · PULSE COURIER REQUIRED';
  }
  const caption = $('#portalVehicleCaption');
  if (caption) caption.textContent = currentVehicle ? currentVehicle.name.toUpperCase() + (currentVehicle.lightSpeed ? ' · FTL DRIVE READY' : ' · SUBLIGHT DRIVE') : 'PLANETARY VEHICLES';
}

function attachPortalVehicle(seat) {
  const id = seat.name.slice('Player Vehicle Seat:'.length);
  const origin = [...seat.position];
  const parts = currentScene.entities.filter((entity) => entity.name.startsWith('Vehicle:' + id + ':'));
  if (!parts.length) return false;
  currentVehicle = {
    id,
    name: id === 'portal-pulse-courier' ? 'Pulse Courier' : 'Nexus Drift Skiff',
    lightSpeed: id === 'portal-pulse-courier',
    speedMultiplier: id === 'portal-pulse-courier' ? 2.35 : 1.7,
    seat,
    parts: parts.map((entity) => ({ entity, offset: entity.position.map((value, index) => value - origin[index]), rotation: [...entity.rotation] }))
  };
  updatePortalVehicleModel();
  updateVehicleHud();
  return true;
}

function togglePortalVehicle() {
  if (currentVehicle) {
    currentVehicle = null;
    updateVehicleHud();
    void savePlayerLocation(true);
    showToast('Vehicle parked. You are on foot.');
    return;
  }
  if (!currentScene || !currentPlayer || currentGame?.mode !== 'planet') return;
  const seats = currentScene.entities.filter((entity) => entity.active && entity.name.startsWith('Player Vehicle Seat:'));
  let nearest = null;
  let distance = Infinity;
  for (const seat of seats) {
    const next = Math.hypot(currentPlayer.position[0] - seat.position[0], currentPlayer.position[2] - seat.position[2]);
    if (next < distance) { nearest = seat; distance = next; }
  }
  if (!nearest || distance > 7) { showToast('Move closer to a parked vehicle to board it.'); return; }
  const origin = [...nearest.position];
  currentPlayer.position = [origin[0], origin[1] + 0.9, origin[2]];
  currentPlayer.velocity = [0, 0, 0];
  currentPlayer.grounded = true;
  if (!attachPortalVehicle(nearest)) { showToast('That vehicle is unavailable.'); return; }
  void savePlayerLocation(true);
  showToast(currentVehicle.lightSpeed ? 'Pulse Courier boarded. Lightspeed drive online.' : 'Drift Skiff boarded. Accelerated travel engaged.');
}

function updatePortalVehicleModel() {
  if (!currentVehicle || !currentPlayer) return;
  const yaw = Number(currentPlayer.yaw) || 0;
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const origin = [currentPlayer.position[0], currentPlayer.position[1] - 0.9, currentPlayer.position[2]];
  currentVehicle.seat.position = [...origin];
  for (const item of currentVehicle.parts) {
    const [x, y, z] = item.offset;
    item.entity.position = [origin[0] + x * cos - z * sin, origin[1] + y, origin[2] + x * sin + z * cos];
    item.entity.rotation = [item.rotation[0], item.rotation[1] + yaw, item.rotation[2]];
  }
}

function capturePlanetVehicleBlueprints(scene) {
  vehicleBlueprints = new Map();
  for (const model of remoteVehicleModels.values()) {
    for (const entity of model.entities || []) {
      const index = scene?.entities?.indexOf(entity) ?? -1;
      if (index >= 0) scene.entities.splice(index, 1);
    }
  }
  remoteVehicleModels.clear();
  if (!scene || (currentGame?.mode !== 'planet' && !scene.portalConnectedWorld)) return;
  // A shared-world client needs the vehicle blueprints for every streamed region,
  // not just the region currently shown in the location HUD.
  const seats = scene.entities.filter((entity) => entity.name.startsWith('Player Vehicle Seat:'));
  for (const seat of seats) {
    const id = seat.name.slice('Player Vehicle Seat:'.length);
    const origin = [...seat.position];
    const parts = scene.entities.filter((entity) => entity.name.startsWith('Vehicle:' + id + ':'));
    vehicleBlueprints.set(id, parts.map((entity) => ({
      name: entity.name.slice(('Vehicle:' + id + ':').length),
      offset: entity.position.map((value, index) => value - origin[index]),
      rotation: [...entity.rotation], scale: [...entity.scale],
      shape: entity.shape, color: entity.color, material: entity.material
    })));
  }
}

function syncRemoteVehicleModels() {
  if (!currentScene || (currentGame?.mode !== 'planet' && !currentGame?.connectedUniverse)) return;
  const active = new Set();
  for (const remote of remotePlayers.values()) {
    const vehicleId = remote.state?.vehicleId;
    const blueprint = vehicleBlueprints.get(vehicleId);
    if (!vehicleId || !blueprint?.length || !remote.renderPosition) continue;
    active.add(remote.playerId);
    let model = remoteVehicleModels.get(remote.playerId);
    if (!model || model.vehicleId !== vehicleId) {
      if (model) for (const entity of model.entities) {
        const index = currentScene.entities.indexOf(entity);
        if (index >= 0) currentScene.entities.splice(index, 1);
      }
      const entities = blueprint.map((part, index) => {
        const entity = {
          id: 900000 + remoteVehicleModels.size * 100 + index,
          active: true,
          name: 'Vehicle:remote:' + remote.playerId + ':' + part.name,
          position: [0, 0, 0],
          rotation: [...part.rotation],
          scale: [...part.scale],
          shape: part.shape,
          color: part.color,
          material: part.material
        };
        currentScene.entities.push(entity);
        return entity;
      });
      model = { vehicleId, entities };
      remoteVehicleModels.set(remote.playerId, model);
    }
    const [x, y, z] = remote.renderPosition;
    const yaw = Number(remote.renderYaw) || 0;
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    model.entities.forEach((entity, index) => {
      const [ox, oy, oz] = blueprint[index].offset;
      entity.position = [x + ox * cos - oz * sin, y - 0.9 + oy, z + ox * sin + oz * cos];
      entity.rotation = [blueprint[index].rotation[0], blueprint[index].rotation[1] + yaw, blueprint[index].rotation[2]];
    });
  }
  for (const [playerId, model] of remoteVehicleModels) {
    if (active.has(playerId)) continue;
    for (const entity of model.entities) {
      const index = currentScene.entities.indexOf(entity);
      if (index >= 0) currentScene.entities.splice(index, 1);
    }
    remoteVehicleModels.delete(playerId);
  }
}

function restorePortalVehicle(vehicleId) {
  if (!vehicleId || !currentScene || !currentPlayer) return;
  const seat = currentScene.entities.find((entity) => entity.active && entity.name === 'Player Vehicle Seat:' + vehicleId);
  if (!seat || !attachPortalVehicle(seat)) return;
  seat.position = [currentPlayer.position[0], currentPlayer.position[1] - 0.9, currentPlayer.position[2]];
  updatePortalVehicleModel();
}

async function syncPortalCharacter(openCreatorWhenMissing = false) {
  if (!avatarCreator || !portalAccount) return false;
  try {
    const hasCharacter = await avatarCreator.refresh();
    updateAccountCharacterButton();
    if (openCreatorWhenMissing && !hasCharacter) {
      closeAccountDialog();
      openAvatarPage();
    }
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
    openAccountDialog();
    return;
  }
  if (!portalAccountToken) { updateAccountButton(); openAccountDialog(); return; }
  try {
    const response = await fetch('/api/accounts/me', {
      headers: { Authorization: `Bearer ${portalAccountToken}` },
      cache: 'no-store'
    });
    if (response.status === 401) {
      localStorage.removeItem(ACCOUNT_TOKEN_KEY);
      portalAccountToken = '';
      portalAccount = null;
      accountAutoSpawned = false;
      window.dispatchEvent(new Event('portal:account-updated'));
      openAccountDialog();
      return;
    }
    const data = await response.json();
    if (!response.ok || !data?.account?.id || !data?.account?.username) {
      throw new Error(data?.error || 'Could not restore your Portal session.');
    }
    portalAccount = data.account;
    updateAccountButton();
    window.dispatchEvent(new Event('portal:account-updated'));
    syncPlayerNameField();
    await syncPortalCharacter(false);
    updateAccountCharacterButton();
    window.setTimeout(() => { void maybeSpawnPortalPlayer(); }, 0);
  } catch (error) {
    console.warn('Portal account session could not be restored:', error);
    updateAccountButton();
    if (!portalAccount) openAccountDialog();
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
    window.dispatchEvent(new Event('portal:account-updated'));
    updateAdminNavigation();
    $('#accountPassword').value = '';
    renderAccountDialog();
    await syncPortalCharacter(false);
    renderAccountDialog();
    closeAccountDialog();
    showToast(registering ? 'Portal account created.' : `Welcome back, ${portalAccount.username}.`);
    void maybeSpawnPortalPlayer();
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
    await savePlayerLocation(true);
    if (!playerView.hidden) leaveGame();
    if (portalAccountToken) {
      await fetch('/api/accounts/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${portalAccountToken}` }
      }).catch(() => null);
    }
    const wasOnAdminPage = activeView === 'admin';
    localStorage.removeItem(ACCOUNT_TOKEN_KEY);
    portalAccountToken = '';
    portalAccount = null;
    accountAutoSpawned = false;
    window.dispatchEvent(new Event('portal:account-updated'));
    socialPresence = new Map();
    activeDirectMessageFriend = null;
    activeFriendPassportId = '';
    $('#friendPassportPanel').hidden = true;
    directMessages = [];
    renderDirectMessageContacts();
    renderDirectMessages();
    adminFlyEnabled = false;
    adminRoleInfo = null;
    clearAdminPage();
    avatarCreator?.reset();
    updateAccountButton();
    updateAccountCharacterButton();
    if (wasOnAdminPage) setView('discover');
    renderAccountDialog();
    openAccountDialog();
    showToast('You have signed out of Portal. Sign in again to enter Portal.');
  } catch {
    setAccountStatus('This browser could not clear the saved session. Please try again.', 'error');
  } finally {
    accountBusy = false;
    if ($('#signOutButton')) $('#signOutButton').disabled = false;
  }
}

window.addEventListener('portal:account-updated', () => {
  void planetManagement?.refresh();
  void modelLibrary?.refresh();
  if (currentGame?.id && !currentGame.adminOnly && !supportPlaySession) {
    void loadExperienceInventoryFor(currentGame.id);
  } else {
    currentExperienceInventory = [];
  }
});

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
    },
    onCatalogLoaded: (items) => {
      avatarCatalogItems = Array.isArray(items) ? items : [];
      renderer?.setAvatarItemCatalog(avatarCatalogItems);
    },
    onBytesChanged: () => {
      if (!$('#creatorView').hidden) void loadCreatorDashboard();
    }
  });
  avatarItemWorkshop = initAvatarItemWorkshop({
    getToken: () => portalAccountToken,
    onChanged: () => { if (!$('#creatorView').hidden) void loadCreatorDashboard(); }
  });
  planetManagement = initPortalPlanetManagement({
    getToken: () => portalAccountToken,
    onSignInRequired: () => openAccountDialog(),
    onWalletChanged: () => { if (!$('#creatorView').hidden) void loadCreatorDashboard(); }
  });
  void planetManagement.refresh();
  modelLibrary = initPortalModelLibrary({
    getToken: () => portalAccountToken,
    canModerate: () => isPortalAdmin(),
    getCurrentPlanetId: () => catalog.find((game) => game.id === currentGame?.id)?.planetId || '',
    getPlayerTransform: () => currentPlayer ? { position:[...currentPlayer.position], yaw:Number(currentPlayer.yaw)||0 } : null,
    onPlacementsUpdated: (placements) => { if (currentScene) currentScene.portalModelPlacements = placements; }
  });
  void modelLibrary.refresh();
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
  accountRestorePromise = restorePortalAccount();
}

async function refreshPublishedCatalog() {
  try {
    const response = await fetch('/api/games', { cache: 'no-store' });
    if (!response.ok) throw new Error('Published locations could not be refreshed.');
    const data = await response.json();
    const published = Array.isArray(data.games)
      ? data.games
        .filter((location) => location && location.published === true
          && typeof location.id === 'string' && typeof location.title === 'string' && typeof location.scene === 'string')
        .map((location) => ({
          ...location,
          universeId: 'portal',
          locationType: typeof location.locationType === 'string' ? location.locationType : 'location'
        }))
      : [];
    const deletedIds = new Set(Array.isArray(data.deletedIds) ? data.deletedIds : []);
    catalog = [...builtInCatalog, ...published].filter((game) => !deletedIds.has(game.id));
  } catch (error) {
    catalog = [...builtInCatalog];
    console.warn('Portal community catalogue could not be refreshed:', error);
  }
  try {
    const avatarResponse = await fetch('/api/avatars/catalog', { cache:'no-store' });
    if (avatarResponse.ok) {
      const avatarData = await avatarResponse.json();
      avatarCatalogItems = Array.isArray(avatarData.items) ? avatarData.items : [];
      renderer?.setAvatarItemCatalog(avatarCatalogItems);
    }
  } catch (error) {
    console.warn('Portal community avatar items could not be refreshed:', error);
  }
  renderCatalog();
}

async function loadCatalog() {
  try {
    const response = await fetch('./games/catalog.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Catalog request returned ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data.games)) throw new Error('Catalog format is invalid.');
    if (data.universe?.id !== 'portal') throw new Error('Portal must load its single canonical universe.');
    builtInCatalog = data.games
      .filter((location) => location && typeof location.id === 'string'
        && typeof location.title === 'string' && typeof location.scene === 'string')
      .map((location) => ({
        ...location,
        universeId: 'portal',
        locationType: typeof location.locationType === 'string' ? location.locationType : 'location'
      }));
  } catch (error) {
    builtInCatalog = [{
      id: 'portal-first-world', title: 'Nexus Training District', creator: 'Portal Team', category: 'District',
      description: 'A quiet training district inside Portal Nexus. Learn movement and get comfortable in the shared universe.',
      scene: './games/first-world.cpworld', accent: 'linear-gradient(135deg,#5f55c9,#2d9eae)', symbol: '✦',
      status: 'preview', universeId: 'portal', locationType: 'district',
      parentLocationId: 'portal-plaza', parentLocationTitle: 'Portal Nexus'
    }];
    console.warn('Portal catalog could not be loaded:', error);
  }
  await refreshPublishedCatalog();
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
  portalCatalogReady = true;
  void maybeSpawnPortalPlayer();
}

function toggleGameFavorite(game) {
  const wasSaved = gameLibrary.favorites.includes(game.id);
  gameLibrary = toggleFavoriteGame(gameLibrary, game.id);
  const persisted = saveGameLibrary(gameLibrary);
  showToast(wasSaved ? 'Removed from your Library.' : 'Added to your Library.');
  if (!persisted) showToast('Browser storage is blocked, so this Library change will not survive a refresh.');
  renderCatalog();
}

function rememberRecentlyPlayed(gameId) {
  if (!gameId || supportPlaySession || gameId === ADMIN_VOICE_GAME_ID) return;
  gameLibrary = addRecentlyPlayedGame(gameLibrary, gameId);
  saveGameLibrary(gameLibrary);
  window.dispatchEvent(new Event('portal:library-updated'));
}

function renderCatalog() {
  const query = $('#searchInput').value.trim().toLowerCase();
  const isLibraryView = activeView === 'library';
  const recentGames = getRecentlyPlayedGames(catalog, gameLibrary);
  const recentIds = new Set(recentGames.map((game) => game.id));
  const recentOrder = new Map(recentGames.map((game, index) => [game.id, index]));
  const sourceGames = isLibraryView ? getFavoriteGames(catalog, gameLibrary) : catalog;
  const filtered = sourceGames
    .filter((game) => !game.adminOnly || isPortalAdmin())
    .filter((game) => {
      const categoryMatch = activeCategory === 'All'
        || (activeCategory === 'Recently played' ? recentIds.has(game.id)
          : (game.locationType || game.category) === activeCategory);
      const text = `${game.title} ${game.creator || ''} ${game.description || ''}`.toLowerCase();
      return categoryMatch && text.includes(query);
    });
  if (activeCategory === 'Recently played') {
    filtered.sort((a, b) => (recentOrder.get(a.id) ?? 999) - (recentOrder.get(b.id) ?? 999));
  }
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
    const saved = gameLibrary.favorites.includes(game.id);
    const libraryButton = document.createElement('button');
    libraryButton.type = 'button';
    libraryButton.className = 'game-library-toggle' + (saved ? ' saved' : '');
    libraryButton.textContent = saved ? '★' : '☆';
    libraryButton.title = saved ? 'Remove from Library' : 'Add to Library';
    libraryButton.setAttribute('aria-label', libraryButton.title + ': ' + game.title);
    libraryButton.setAttribute('aria-pressed', String(saved));
    libraryButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleGameFavorite(game);
    });
    cover.append(symbol, libraryButton);
    const body = document.createElement('div');
    body.className = 'game-card-body';
    const title = document.createElement('h3'); title.textContent = game.title;
    const description = document.createElement('p'); description.textContent = game.description || 'A place in the Portal universe.';
    const footer = document.createElement('div'); footer.className = 'game-card-footer';
    const tag = document.createElement('span'); tag.className = 'game-tag'; tag.textContent = game.adminOnly ? 'Admin only' : (game.locationType || game.category || 'Location');
    const actions = document.createElement('div'); actions.className = 'game-card-actions';
    const play = document.createElement('button'); play.className = 'play-card-button'; play.textContent = 'TRAVEL';
    play.addEventListener('click', () => playGame(game));
    if (!game.adminOnly) {
      const servers = document.createElement('button'); servers.className = 'server-card-button'; servers.textContent = 'SERVERS';
      servers.addEventListener('click', () => openServersForGame(game));
      actions.append(play, servers);
    } else actions.append(play);
    if (adminRoleInfo?.isOwner) {
      const remove = document.createElement('button'); remove.className = 'server-card-button'; remove.textContent = 'DELETE';
      remove.addEventListener('click', async () => {
        if (!window.confirm('Delete ' + game.title + ' from the Portal catalogue?')) return;
        const typed = window.prompt('Type ' + game.id + ' to confirm deletion.');
        if (typed !== game.id) { showToast('Game deletion cancelled.'); return; }
        try {
          const response = await fetch('/api/admin/games/' + encodeURIComponent(game.id) + '/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + portalAccountToken }, body: JSON.stringify({ confirmation: typed }) });
          const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Game could not be deleted.');
          catalog = catalog.filter((entry) => entry.id !== game.id); renderCatalog(); showToast('Game deleted from Portal.');
        } catch (error) { showToast(error.message || 'Game deletion failed.'); }
      });
      actions.append(remove);
    }
    footer.append(tag, actions); body.append(title, description, footer); card.append(cover, body); gameGrid.append(card);
  }
  const message = $('#emptyStateMessage');
  const browseButton = $('#browseFromLibraryButton');
  if (message) {
    message.textContent = isLibraryView && gameLibrary.favorites.length === 0
      ? 'Your Library is empty. Press ☆ on any game to save it here.'
      : activeCategory === 'Recently played' && recentGames.length === 0
        ? 'You have not played any Portal games yet.'
        : 'No games match that search.';
  }
  if (browseButton) browseButton.hidden = !isLibraryView;
  emptyState.hidden = filtered.length !== 0;
  window.dispatchEvent(new Event('portal:catalog-updated'));
}

async function loadLocationScenePayload(game) {
  const cacheKey = String(game?.id || '');
  if (!cacheKey || !game?.scene) throw new Error('This location has no published scene file.');
  if (locationSceneCache.has(cacheKey)) {
    const cached = locationSceneCache.get(cacheKey);
    locationSceneCache.delete(cacheKey);
    locationSceneCache.set(cacheKey, cached);
    return cached;
  }
  if (locationSceneRequests.has(cacheKey)) return locationSceneRequests.get(cacheKey);
  const request = (async () => {
    const response = await fetch(game.scene, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Could not load scene (${response.status}).`);
    const contentType = response.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json') || /\\.json(?:[?#]|$)/i.test(game.scene);
    const payload = isJson ? await response.json() : await response.text();
    const entry = { isJson, payload };
    locationSceneCache.set(cacheKey, entry);
    while (locationSceneCache.size > LOCATION_SCENE_CACHE_LIMIT) {
      const oldest = locationSceneCache.keys().next().value;
      locationSceneCache.delete(oldest);
    }
    return entry;
  })().finally(() => locationSceneRequests.delete(cacheKey));
  locationSceneRequests.set(cacheKey, request);
  return request;
}

async function prefetchLocationScenes(locationIds = []) {
  const uniqueIds = [...new Set(Array.isArray(locationIds) ? locationIds : [])].slice(0, LOCATION_SCENE_CACHE_LIMIT);
  await Promise.all(uniqueIds.map(async (id) => {
    const game = catalog.find((entry) => entry.id === id);
    // Prefetch only Portal-maintained scenes in the atlas. Community uploads can be
    // much larger, so they are fetched on demand when the player chooses them.
    if (!game || game.adminOnly || game.creator !== 'Portal Team' || !game.scene) return;
    try { await loadLocationScenePayload(game); }
    catch (error) { console.debug('Portal destination prefetch skipped:', error?.message || error); }
  }));
}

async function loadGameScene(game) {
  if (typeof game?.sceneData === 'string') return parseScene(game.sceneData);
  const entry = await loadLocationScenePayload(game);
  if (entry.isJson) {
    const payload = entry.payload;
    return parseScene(serializeWorldScene(payload.project || payload.scene || payload));
  }
  return parseScene(entry.payload);
}

async function loadConnectedWorldScene(startingRegionId) {
  if (!isPortalConnectedWorldLocation(startingRegionId)) {
    throw new Error('That location is not part of Portal’s connected world.');
  }
  const entries = await Promise.all(PORTAL_CONNECTED_REGION_LAYOUT.map(async (region) => {
    const game = catalog.find((entry) => entry.id === region.id);
    if (!game || game.adminOnly || !game.scene) {
      throw new Error('Portal could not find the ' + region.title + ' world region.');
    }
    return { id: region.id, scene: await loadGameScene(game) };
  }));
  return buildPortalConnectedWorld(entries, startingRegionId);
}

function getMultiplayerRoomGameId(gameId = currentGame?.id) {
  return isPortalConnectedWorldLocation(gameId)
    ? PORTAL_CONNECTED_WORLD_ROOM_ID
    : String(gameId || '');
}

function showConnectedWorldRegion(region) {
  if (!region || !currentGame) return;
  $('#playingGameTitle').textContent = region.title;
  $('#playingGameSubtitle').textContent = 'PORTAL UNIVERSE · CONNECTED REGION';
  $('#worldInfo').textContent = (currentScene?.entities.length || 0) + ' streamed world objects';
  $('#desktopHint').textContent = region.mode === 'planet'
    ? 'WASD move  •  E board / exit vehicle  •  Walk or use the Atlas to reach other regions  •  Space jump'
    : 'WASD move  •  Space jump  •  Right-drag to look  •  Walk between regions without loading screens';
  $('#skyModeHud').hidden = true;
  updateVehicleHud();
  window.dispatchEvent(new Event('portal:game-entered'));
}

function setConnectedWorldRegion(regionId) {
  const region = getPortalConnectedRegion(regionId);
  const game = catalog.find((entry) => entry.id === regionId);
  if (!region || !game || !connectedWorldState || !currentGame || !currentScene || !currentPlayer) return false;
  currentGame = {
    ...currentGame,
    title: game.title,
    creator: game.creator || 'Portal Team',
    id: game.id,
    mode: region.mode,
    connectedUniverse: true,
    adminOnly: false
  };
  connectedWorldState.activeRegionId = region.id;
  updatePortalConnectedWorldStreaming(currentScene, currentPlayer.position, region.id);
  capturePlanetVehicleBlueprints(currentScene);
  renderer?.setCameraMode(false);
  showConnectedWorldRegion(region);
  updateRoomDisplay();
  return true;
}

async function switchConnectedWorldRegion(regionId, options = {}) {
  if (connectedRegionHandoffPromise) return connectedRegionHandoffPromise;
  if (!connectedWorldState || !currentGame?.connectedUniverse || !currentPlayer) return false;
  const region = getPortalConnectedRegion(regionId);
  if (!region || region.id === currentGame.id) return true;
  connectedRegionHandoffPromise = (async () => {
    await savePlayerLocation(true);
    if (!setConnectedWorldRegion(region.id)) return false;
    if (options.spawnAtRegion) {
      currentVehicle = null;
      const spawn = getPortalConnectedWorldSpawn(currentScene, region.id);
      if (!spawn) throw new Error('The destination region has no safe arrival point.');
      currentPlayer.position = [spawn.position[0], spawn.position[1] + 0.9, spawn.position[2]];
      currentPlayer.velocity = [0, 0, 0];
      currentPlayer.grounded = true;
      currentPlayer.yaw = spawn.yaw;
      currentPlayer.facingYaw = spawn.yaw;
      currentPlayer.pitch = 0.02;
      updatePortalConnectedWorldStreaming(currentScene, currentPlayer.position, region.id);
    }
    void loadExperienceInventoryFor(region.id);
    // All connected locations share the same world room and global coordinates.
    // Moving between regions changes the active simulation area, not the socket.
    await savePlayerLocation(true);
    return true;
  })().catch((error) => {
    showToast(error?.message || 'Portal could not move to that region.');
    return false;
  }).finally(() => {
    connectedRegionHandoffPromise = null;
  });
  return connectedRegionHandoffPromise;
}

function updateConnectedWorldStreaming(timestamp) {
  if (!connectedWorldState || !currentGame?.connectedUniverse || !currentPlayer || !currentScene) return;
  const now = Number(timestamp) || performance.now();
  if (now - lastConnectedWorldStreamAt < 300) return;
  lastConnectedWorldStreamAt = now;
  const region = getPortalConnectedRegionAt(currentPlayer.position, currentGame.id);
  updatePortalConnectedWorldStreaming(currentScene, currentPlayer.position, currentGame.id);
  // A player-owned vehicle is a moving object, not scenery owned by its parking region.
  if (currentVehicle) {
    currentVehicle.seat.active = true;
    for (const part of currentVehicle.parts) part.entity.active = true;
  }
  if (region && region.id !== currentGame.id && !connectedRegionHandoffPromise) {
    void switchConnectedWorldRegion(region.id);
  }
}

function prepareRegionHandoff() {
  preserveConnectedPositionOnRoomJoin = false;
  connectedWorldState = null;
  adminVoiceChat?.stop({ notify: false });
  adminVoiceChat = null;
  adminVoicePlayers.clear();
  adminVoiceMicEnabled = false;
  adminVoiceMuted = false;
  adminVoiceStatus = 'Join the lounge server to connect voice.';
  multiplayerRoomCode = '';
  multiplayerPlayerId = '';
  remotePlayers.clear();
  skyGameState = null;
  skyLocalAlive = true;
  skyBlocks = 0;
  renderSkyHud();
  updateRoomDisplay();
}

async function playGame(game, options = {}, preparedScene = null) {
  if (!game?.id) return;
  const travelSession = Boolean(options.travelSession && currentGame?.id && !playerView.hidden && !supportPlaySession);
  try {
    await accountRestorePromise;
    if (!portalAccountToken || !portalAccount) { openAccountDialog(); setAccountStatus('Sign in or create a Portal account before entering the universe.'); return false; }
    if (game.adminOnly && !isPortalAdmin()) {
      showToast('The Admin Voice Lounge is restricted to signed-in Portal admins.');
      if (!portalAccount) openAccountDialog();
      return;
    }
    if (currentGame?.connectedUniverse && connectedWorldState && isPortalConnectedWorldLocation(game.id)) {
      if (game.id === currentGame.id) return true;
      return switchConnectedWorldRegion(game.id, { spawnAtRegion: true });
    }
    if (travelSession && !options.locationSaved) await savePlayerLocation(true);
    showToast(game.adminOnly ? 'Joining the Admin Lounge…' : travelSession ? 'Travelling to ' + game.title + '…' : 'Joining a public server…');
    // Load both the destination and its location-specific inventory before changing
    // regions. The transit overlay stays up while this handoff is in progress.
    const connectedUniverse = isPortalConnectedWorldLocation(game.id);
    const scene = preparedScene || (connectedUniverse ? await loadConnectedWorldScene(game.id) : await loadGameScene(game));
    if (game.mode === 'planet' && game.planetId) {
      try {
        const placementsResponse = await fetch('/api/universe/planets/' + encodeURIComponent(game.planetId) + '/models', { cache:'no-store' });
        const placementsData = await placementsResponse.json().catch(() => ({}));
        scene.portalModelPlacements = placementsResponse.ok && Array.isArray(placementsData.placements) ? placementsData.placements : [];
      } catch (placementError) {
        console.warn('Portal planet model placements could not be loaded:', placementError?.message || placementError);
        scene.portalModelPlacements = [];
      }
    } else {
      scene.portalModelPlacements = [];
    }
    await loadExperienceInventoryFor(game.id);
    if (travelSession) prepareRegionHandoff();
    else disconnectMultiplayer(false);
    startGame(scene, game.title, game.creator || 'Portal creator', game.id, game.mode || '', {
      ...options,
      connectedUniverse,
      activeRegionId: connectedUniverse ? game.id : '',
      pauseUntilJoined: travelSession
    });
    if (!currentScene || playerView.hidden) return;
    if (!multiplayerClient) {
      multiplayerClient = new PortalMultiplayer({
        onMessage: handleMultiplayerMessage,
        onStatus: handleNetworkStatus,
        getAuthToken: () => portalAccountToken
      });
    }
    if (travelSession) {
      // Re-use the already-open WebSocket. The server moves this socket from its
      // previous region room to the destination room without reconnecting transport.
      await multiplayerClient.quickJoinPublicRoomAndWait(getPlayerDisplayName(), getMultiplayerRoomGameId(game.id));
    } else {
      await multiplayerClient.quickJoinPublicRoom(getPlayerDisplayName(), getMultiplayerRoomGameId(game.id));
    }
  } catch (error) {
    if (travelSession && currentGame?.id && !playerView.hidden) {
      // If the destination server is unavailable, keep the destination playable
      // locally rather than leaving the player frozen behind the transit screen.
      gamePaused = false;
      previousFrame = 0;
    }
    if (!error?.reported) showToast(error.message || 'Could not join or create a server.');
  }
}

async function openCatalogGame(game) {
  return playGame(game);
}


async function loadExperienceInventoryFor(gameId) {
  currentExperienceInventory = [];
  await accountRestorePromise;
  if (!gameId || !portalAccountToken || gameId === ADMIN_VOICE_GAME_ID) return currentExperienceInventory;
  try {
    const response = await fetch('/api/marketplace/inventory?gameId=' + encodeURIComponent(gameId), {
      headers: { Authorization: 'Bearer ' + portalAccountToken },
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load experience inventory.');
    currentExperienceInventory = Array.isArray(data.inventory) ? data.inventory : [];
  } catch (error) {
    console.warn('Portal experience inventory is unavailable:', error?.message || error);
    currentExperienceInventory = [];
    showToast('Your owned passes and items could not be loaded for this world.');
  }
  return currentExperienceInventory;
}

function attachGameScripts(scene) {
  scriptRuntime?.stop();
  const runtime = new PortalScriptRuntime(scene, {
    getPlayerInventory: () => currentExperienceInventory,
    onLog: (message, isError) => {
      if (isError) showToast(message);
    }
  });
  scriptRuntime = runtime;
  return runtime;
}

function canLockGameMouse() {
  return matchMedia('(hover: hover) and (pointer: fine)').matches;
}

function isNonPortalFirstPerson() {
  return Boolean(currentGame && currentGame.mode !== 'portal-tag' && renderer?.isZoomedFirstPerson());
}

function requestGameMouseLock() {
  if (!currentGame || !canLockGameMouse() || document.pointerLockElement === canvas || pointerLockRequestPending) return;
  if (typeof canvas.requestPointerLock !== 'function') {
    showToast('Mouse lock is not supported in this browser.');
    return;
  }
  pointerLockRequestPending = true;
  try {
    const request = canvas.requestPointerLock();
    if (request && typeof request.then === 'function') {
      request.then(() => {
        pointerLockRequestPending = false;
        if (currentGame?.mode !== 'portal-tag' && !isNonPortalFirstPerson()) document.exitPointerLock?.();
      }).catch(() => {
        pointerLockRequestPending = false;
        if (currentGame && (currentGame.mode === 'portal-tag' || isNonPortalFirstPerson())) {
          showToast('Click the game to lock the mouse. Zoom back out to release it.');
        }
      });
    }
  } catch {
    pointerLockRequestPending = false;
    showToast('Click the game to lock the mouse. Zoom back out to release it.');
  }
}

function syncZoomMouseLock() {
  if (currentGame?.mode === 'portal-tag') return;
  if (isNonPortalFirstPerson()) {
    requestGameMouseLock();
  } else if (document.pointerLockElement === canvas) {
    document.exitPointerLock?.();
  }
}

function zoomCamera(amount) {
  renderer?.zoomBy(amount);
  syncZoomMouseLock();
}

function startGame(scene, title = 'Imported Portal world', creator = 'Local file', gameId = '', mode = '', options = {}) {
  stopPhoneMotionLook(true);
  scriptRuntime?.stop();
  scriptRuntime = null;
  stopGameLoop();
  try {
    if (!renderer) {
      renderer = new PortalRenderer(canvas);
      renderer.setAvatarItemCatalog(avatarCatalogItems);
    }
  } catch (error) {
    showToast(error.message || 'WebGL could not start.');
    return;
  }
  if (document.pointerLockElement === canvas) document.exitPointerLock?.();
  pointerLockRequestPending = false;
  $('#cameraCrosshair').hidden = true;
  $('#gameStage').classList.remove('camera-pointer-locked');
  currentScene = scene;
  connectedWorldState = options.connectedUniverse && scene.portalConnectedWorld ? scene.portalConnectedWorld : null;
  preserveConnectedPositionOnRoomJoin = false;
  if (!gameId || gameId === ADMIN_VOICE_GAME_ID) currentExperienceInventory = [];
  if (renderer) renderer.resetCamera();
  currentSpawnIndex = 0;
  currentPlayer = createPlayer(scene, currentSpawnIndex);
  if (options.savedLocation?.gameId === gameId) currentPlayer = restorePlayerLocation(scene, currentPlayer, options.savedLocation);
  currentPlayer.avatar = { ...avatarSelections };
  const activeConnectedRegion = connectedWorldState ? getPortalConnectedRegion(options.activeRegionId || gameId) : null;
  if (connectedWorldState) {
    connectedWorldState.activeRegionId = activeConnectedRegion?.id || gameId;
    updatePortalConnectedWorldStreaming(scene, currentPlayer.position, connectedWorldState.activeRegionId);
  }
  currentGame = { title: activeConnectedRegion?.title || title, creator, id: gameId, mode: activeConnectedRegion?.mode ?? mode, connectedUniverse: Boolean(connectedWorldState), adminOnly: gameId === ADMIN_VOICE_GAME_ID };
  currentVehicle = null;
  capturePlanetVehicleBlueprints(scene);
  if (options.savedLocation?.vehicleId && mode === 'planet') restorePortalVehicle(options.savedLocation.vehicleId);
  updateVehicleHud();
  rememberRecentlyPlayed(gameId);
  window.dispatchEvent(new Event('portal:game-entered'));
  renderer.setCameraMode(mode === 'portal-tag');
  gamePaused = Boolean(options.pauseUntilJoined);
  attachGameScripts(scene);
  adminFlyEnabled = false;
  adminFlyUpPressed = false;
  adminFlyDownPressed = false;
  updateAdminNavigation();
  updateAdminVoiceUI();
  skyGameState = null; skyLocalAlive = true; skyBlocks = 0;
  $('#skyModeHud').hidden = !['sky-islands', 'portal-tag'].includes(mode);
  renderSkyHud();
  networkAccumulator = 0;
  $('#playingGameTitle').textContent = currentGame.title;
  $('#playingGameSubtitle').textContent = currentGame.connectedUniverse
    ? 'PORTAL UNIVERSE · CONNECTED REGION'
    : gameId === 'portal-plaza' ? 'Portal Nexus · Shared universe' : `By ${creator} · Browser preview`;
  $('#worldInfo').textContent = `${scene.entities.length} objects · ${gameId ? 'Portal preview' : 'local file'}`;
  $('#gameStatus').textContent = multiplayerRoomCode ? `ROOM ${multiplayerRoomCode}` : 'RUNNING LOCALLY';
  const desktopHint = $('#desktopHint');
  desktopHint.hidden = matchMedia('(pointer:coarse)').matches;
  desktopHint.textContent = mode === 'portal-tag'
    ? 'WASD move  •  Space jump  •  Click game to lock mouse  •  Move mouse to look  •  Esc to unlock'
    : mode === 'planet'
      ? 'WASD move  •  E board / exit vehicle  •  L open planetary atlas in the Pulse Courier  •  Space jump'
      : 'WASD move  •  Space jump  •  Right-drag to look  •  Scroll / + / − to adjust view';
  gameChatMessages.length = 0;
  $('#gameMenuOverlay').hidden = true;
  $('#gameChatOverlay').hidden = true;
  browseView.hidden = true;
  avatarView.hidden = true;
  friendsView.hidden = true;
  serversView.hidden = true;
  playerView.hidden = false;
  $('.topbar').hidden = true;
  $('.mobile-nav').hidden = true;
  document.body.style.overflow = 'hidden';
  input.moveX = input.moveZ = input.lookX = input.lookY = 0; input.jump = false;
  joystickMoveX = joystickMoveZ = 0; touchJumpPressed = false;
  keys.clear();
  previousFrame = 0;
  hideMessage();
  portalVR?.setGameAvailable();
  if (!portalVR?.active) animationId = requestAnimationFrame(frame);
}

function stopGameLoop() {
  if (animationId) cancelAnimationFrame(animationId);
  animationId = 0;
}
function leaveGame() {
  if (supportPlaySession) {
    void finishAdminSupportPlay({message:'Staff play session ended.'});
    return;
  }
  void savePlayerLocation(true);
  currentVehicle = null;
  if (document.pointerLockElement === canvas) document.exitPointerLock?.();
  pointerLockRequestPending = false;
  $('#cameraCrosshair').hidden = true;
  $('#gameStage').classList.remove('camera-pointer-locked');
  stopGameLoop();
  if (portalVR?.active) void portalVR.exit();
  stopPhoneMotionLook(true);
  nativeH1Motion = null;
  disconnectMultiplayer(false);
  scriptRuntime?.stop();
  scriptRuntime = null;
  currentScene = currentPlayer = currentGame = null;
  connectedWorldState = null;
  connectedRegionHandoffPromise = null;
  preserveConnectedPositionOnRoomJoin = false;
  currentExperienceInventory = [];
  vehicleBlueprints.clear();
  remoteVehicleModels.clear();
  updateVehicleHud();
  window.dispatchEvent(new Event('portal:game-left'));
  gamePaused = false;
  adminFlyEnabled = false;
  adminFlyUpPressed = false;
  adminFlyDownPressed = false;
  updateAdminNavigation();
  skyGameState = null; skyLocalAlive = true; skyBlocks = 0;
  $('#skyModeHud').hidden = true;
  $('#gameMenuOverlay').hidden = true;
  playerView.hidden = true;
  setView('discover');
  input.moveX = input.moveZ = input.lookX = input.lookY = 0; input.jump = false;
  joystickMoveX = joystickMoveZ = 0; touchJumpPressed = false;
  joystickPointer = lookPointer = null;
  cameraPointers.clear(); lastLook = null; lastPinchDistance = 0;
  resetJoystickVisual();
}
function frame(timestamp, xrFrame = null, xrInput = null) {
  if (!currentScene || !currentPlayer || playerView.hidden) return;
  if (currentPlayer.emote === 'wave' && timestamp >= (Number(currentPlayer.emoteUntil) || 0)) {
    currentPlayer.emote = '';
    currentPlayer.emoteUntil = 0;
  }
  const dt = previousFrame === 0 ? 1 / 60 : Math.min((timestamp - previousFrame) / 1000, 0.05);
  previousFrame = timestamp;
  if (gamePaused) {
    input.moveX = input.moveZ = input.lookX = input.lookY = 0;
    input.jump = false;
    joystickMoveX = joystickMoveZ = 0;
    touchJumpPressed = false;
    if (xrFrame && portalVR?.active) {
      try {
        renderer.renderXRFrame(currentScene, currentPlayer, 1 / 60, [], {
          firstPerson: currentGame?.mode === 'portal-tag'
        }, xrFrame, portalVR.referenceSpace, portalVR.getOrigin(currentPlayer));
      } catch (error) {
        showMessage(`The H1 VR player stopped: ${error.message}`);
      }
    } else if (!portalVR?.active) {
      animationId = requestAnimationFrame(frame);
    }
    return;
  }
  if (!$('#gameMenuOverlay').hidden) {
    input.moveX = input.moveZ = input.lookX = input.lookY = 0;
    input.jump = false;
    joystickMoveX = joystickMoveZ = 0;
    touchJumpPressed = false;
    keys.clear();
  }
  const inVR = Boolean(xrFrame && xrInput && portalVR?.active);
  const phoneJoyCons = phoneMotionLookActive && !inVR ? readPhoneJoyConInput() : null;
  const vrInputBlocked = !$('#gameMenuOverlay').hidden || !$('#gameChatOverlay').hidden;
  updatePhoneJoyConObjectGrabs(vrInputBlocked ? null : phoneJoyCons);
  const vrControls = inVR && !vrInputBlocked;
  input.moveX = inVR
    ? (vrInputBlocked ? 0 : xrInput.moveX + joystickMoveX)
    : (phoneJoyCons?.moveX ?? joystickMoveX);
  input.moveZ = inVR
    ? (vrInputBlocked ? 0 : xrInput.moveZ + joystickMoveZ)
    : (phoneJoyCons?.moveZ ?? joystickMoveZ);
  if (inVR) {
    currentPlayer.yaw = xrInput.playerYaw;
    currentPlayer.pitch = 0;
    input.lookX = 0;
    input.lookY = 0;
    if (vrControls && xrInput.actionE) {
      if (currentGame?.mode === 'planet' || currentVehicle) togglePortalVehicle();
      else if (currentGame?.mode === 'sky-islands' && multiplayerClient?.connected) {
        try { multiplayerClient.openNearestCache(); } catch (error) { showToast(error.message); }
      } else if (currentGame?.mode === 'portal-tag' && multiplayerClient?.connected) {
        try { multiplayerClient.placeTagPortal('orange'); } catch (error) { showToast(error.message); }
      }
    }
    if (vrControls && xrInput.actionQ) {
      if (currentGame?.mode === 'sky-islands' && multiplayerClient?.connected) {
        try { multiplayerClient.buildBridgeBlock(); } catch (error) { showToast(error.message); }
      } else if (currentGame?.mode === 'portal-tag' && multiplayerClient?.connected) {
        try { multiplayerClient.placeTagPortal('blue'); } catch (error) { showToast(error.message); }
      }
    }
    if (vrControls && xrInput.actionL) $('#worldGateButton')?.click();
  }
  if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode && !skyLocalAlive) { input.moveX = 0; input.moveZ = 0; input.jump = false; }
  if (keys.has('KeyA') || keys.has('ArrowLeft')) input.moveX -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) input.moveX += 1;
  if (keys.has('KeyW') || keys.has('ArrowUp')) input.moveZ += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) input.moveZ -= 1;
  if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode && !skyLocalAlive) { input.moveX = 0; input.moveZ = 0; }
  input.moveX = Math.max(-1, Math.min(1, input.moveX));
  input.moveZ = Math.max(-1, Math.min(1, input.moveZ));
  const isPortalAdmin = !supportPlaySession && Boolean(portalAccount?.isAdmin || portalAccount?.role === 'admin' || portalAccount?.role === 'owner');
  const flying = isPortalAdmin && adminFlyEnabled;
  const flyVertical = (keys.has('Space') || adminFlyUpPressed ? 1 : 0)
    - (keys.has('ShiftLeft') || keys.has('ShiftRight') || adminFlyDownPressed ? 1 : 0);
  input.jump = !flying && (keys.has('Space') || touchJumpPressed || Boolean(phoneJoyCons?.jump) || (vrControls && xrInput.jump));
  if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode && !skyLocalAlive) input.jump = false;
  currentPlayer = stepPlayer(currentScene, currentPlayer, { ...input, fly: flying, flyVertical, speedMultiplier: currentVehicle?.speedMultiplier || (currentGame?.mode === 'portal-tag' ? 1.65 : 1) }, dt);
  if (inVR) {
    currentPlayer.yaw = xrInput.playerYaw;
    currentPlayer.pitch = 0;
  } else if (nativeH1Motion) {
    const yaw = nativeH1Motion.baseYaw + nativeH1Motion.yaw;
    currentPlayer.yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    currentPlayer.pitch = Math.max(
      -0.75,
      Math.min(1.45, nativeH1Motion.basePitch + nativeH1Motion.pitch)
    );
  }
  updateConnectedWorldStreaming(timestamp);
  updatePortalVehicleModel();
  if ((currentGame?.mode === 'planet' || currentGame?.connectedUniverse) && multiplayerClient?.connected) syncRemoteVehicleModels();
  if (portalAccountToken && currentGame?.id && Date.now() - lastLocationSaveAt > 8000) void savePlayerLocation();
  if (currentGame?.mode === 'portal-tag' && currentPlayer && currentScene) {
    portalTagPortalCooldown = Math.max(0, portalTagPortalCooldown - dt);
    if (portalTagPortalCooldown <= 0) {
      for (const pair of Object.values(portalTagLocalPortals)) {
        for (const [sourceKey,targetKey] of [['blue','orange'],['orange','blue']]) {
          const source=pair?.[sourceKey], target=pair?.[targetKey];
          if (!source || !target) continue;
          if (Math.hypot(currentPlayer.position[0]-source.x,currentPlayer.position[2]-source.z)<1.35 && Math.abs(currentPlayer.position[1]-source.y)<2.1) {
            const outX=Math.sin(target.yaw), outZ=Math.cos(target.yaw);
            currentPlayer.position=[target.x+outX*2.1,target.y-.7,target.z+outZ*2.1];
            currentPlayer.velocity=[outX*8,currentPlayer.velocity[1]||0,outZ*8];
            currentPlayer.yaw=target.yaw; currentPlayer.facingYaw=target.yaw;
            portalTagPortalCooldown=.9; showToast('PORTAL BOOST!'); break;
          }
        }
        if(portalTagPortalCooldown>0) break;
      }
    }
  }
  scriptRuntime?.step(dt);
  currentPlayer.avatar = { ...avatarSelections };
  networkAccumulator += dt;
  if (multiplayerClient?.connected && multiplayerRoomCode && skyLocalAlive && networkAccumulator >= 0.066) {
    networkAccumulator = 0;
    multiplayerClient.sendState({ position: currentPlayer.position, yaw: currentPlayer.yaw, pitch: currentPlayer.pitch, facingYaw: currentPlayer.facingYaw ?? currentPlayer.yaw, walkPhase: currentPlayer.walkPhase || 0, grounded: currentPlayer.grounded, flying: Boolean(currentPlayer.flying), vehicleId: currentVehicle?.id || '', regionId: currentGame?.connectedUniverse ? currentGame.id : '', avatar: avatarSelections, emote: currentPlayer.emote === 'wave' ? 'wave' : '' });
  }
  const remotes = [];
  for (const remote of remotePlayers.values()) {
    if (!remote.renderPosition) remote.renderPosition = [...remote.state.position];
    const smoothing = 1 - Math.exp(-12 * dt);
    for (let axis = 0; axis < 3; axis++) remote.renderPosition[axis] += (remote.state.position[axis] - remote.renderPosition[axis]) * smoothing;
    const yawDelta = Math.atan2(Math.sin(remote.state.yaw - (remote.renderYaw ?? remote.state.yaw)), Math.cos(remote.state.yaw - (remote.renderYaw ?? remote.state.yaw)));
    remote.renderYaw = (remote.renderYaw ?? remote.state.yaw) + yawDelta * smoothing;
    remotes.push({ ...remote.state, playerId: remote.playerId, position: remote.renderPosition, yaw: remote.renderYaw, colorIndex: remote.colorIndex, alive: remote.alive, avatar: remote.state.avatar });
  }
  try {
    const planetSky = currentGame?.connectedUniverse ? null : ({
      'planet-vesper': [0.12, 0.08, 0.2, 1],
      'planet-verdant': [0.11, 0.29, 0.23, 1],
      'planet-cryostation': [0.1, 0.23, 0.37, 1],
      'planet-solara': [0.37, 0.19, 0.1, 1]
    })[currentGame?.id];
    const renderOptions = {
      firstPerson: currentGame?.mode === 'portal-tag' || Boolean(nativeH1Motion),
      ...(phoneJoyCons ? { phoneJoyConHands: phoneJoyCons.hands } : {}),
      ...(planetSky ? { clearColor: planetSky } : {})
    };
    if (inVR) {
      renderer.renderXRFrame(
        currentScene, currentPlayer, dt, remotes, renderOptions,
        xrFrame, portalVR.referenceSpace, portalVR.getOrigin(currentPlayer)
      );
    } else {
      renderer.render(currentScene, currentPlayer, dt, remotes, renderOptions);
    }
  } catch (error) {
    showMessage(`The browser player stopped: ${error.message}`);
    return;
  }
  input.lookX = 0; input.lookY = 0;
  if (!portalVR?.active) animationId = requestAnimationFrame(frame);
}

function resetGame() {
  if (!currentScene) return;
  if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode && !skyLocalAlive) {
    showToast('You are out of this round. You cannot respawn until a new round starts.');
    return;
  }
  currentPlayer = createPlayer(currentScene, currentSpawnIndex);
  currentPlayer.avatar = { ...avatarSelections };
  attachGameScripts(currentScene);
  renderer?.resetCamera();
  renderer?.setCameraMode(currentGame?.mode === 'portal-tag');
  syncZoomMouseLock();
  input.moveX = input.moveZ = input.lookX = input.lookY = 0; input.jump = false;
  joystickMoveX = joystickMoveZ = 0; touchJumpPressed = false;
  keys.clear();
  hideMessage();
  showToast('World restarted.');
}


function openAvatarPage() {
  if (!portalAccount) {
    openAccountDialog();
    setAccountStatus('Sign in to save a character to your Portal account.');
    return;
  }
  setView('avatar');
}

async function openServersForGame(game) {
  if (game?.adminOnly) { showToast('The Admin Voice Lounge auto-joins admins and is not listed in public servers.'); return; }
  selectedServerGame = game;
  $('#serversPageTitle').textContent = game.title + ' servers';
  $('#serversPageDescription').textContent = 'Join an open ' + game.title + ' server or create a new public server.';
  setView('servers');
  await refreshPublicServers();
}

async function refreshPublicServers() {
  if (!selectedServerGame) {
    $('#serversStatus').textContent = 'Choose a game first.';
    return;
  }
  const status = $('#serversStatus');
  const list = $('#serverList');
  status.textContent = 'Finding public servers…';
  list.replaceChildren();
  try {
    const response = await fetch('/api/servers?gameId=' + encodeURIComponent(getMultiplayerRoomGameId(selectedServerGame.id)), { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load servers.');
    const servers = Array.isArray(data.servers) ? data.servers : [];
    status.textContent = servers.length
      ? servers.length + ' public server' + (servers.length === 1 ? '' : 's') + ' available.'
      : 'No public servers are open yet. Create one to start playing.';
    for (const server of servers) {
      const row = document.createElement('article');
      row.className = 'server-row';
      const details = document.createElement('div');
      details.className = 'server-row-details';
      const name = document.createElement('strong');
      name.textContent = 'Server ' + server.roomCode;
      const count = document.createElement('span');
      count.textContent = server.playerCount + ' / ' + server.maxPlayers + ' players';
      details.append(name, count);
      const join = document.createElement('button');
      join.type = 'button';
      join.className = 'button button-primary';
      join.textContent = 'Join';
      join.addEventListener('click', () => joinPublicServer(server.roomCode));
      row.append(details, join);
      list.append(row);
    }
  } catch (error) {
    status.textContent = error.message || 'Could not load public servers.';
  }
}

async function loadSelectedServerScene() {
  if (!selectedServerGame) throw new Error('Choose a game first.');
  return isPortalConnectedWorldLocation(selectedServerGame.id)
    ? loadConnectedWorldScene(selectedServerGame.id)
    : loadGameScene(selectedServerGame);
}

async function createPublicServer() {
  if (!selectedServerGame) return;
  try {
    await accountRestorePromise;
    const scene = await loadSelectedServerScene();
    await loadExperienceInventoryFor(selectedServerGame.id);
    startGame(scene, selectedServerGame.title, selectedServerGame.creator || 'Portal creator', selectedServerGame.id, selectedServerGame.mode || '', { connectedUniverse: isPortalConnectedWorldLocation(selectedServerGame.id), activeRegionId: selectedServerGame.id });
    disconnectMultiplayer(false);
    multiplayerClient = new PortalMultiplayer({ onMessage: handleMultiplayerMessage, onStatus: handleNetworkStatus, getAuthToken: () => portalAccountToken });
    await multiplayerClient.createPublicRoom(getPlayerDisplayName(), getMultiplayerRoomGameId(currentGame.id));
  } catch (error) {
    showToast(error.message || 'Could not create a public server.');
  }
}

async function joinPublicServer(roomCode) {
  if (!selectedServerGame) return;
  try {
    await accountRestorePromise;
    const scene = await loadSelectedServerScene();
    await loadExperienceInventoryFor(selectedServerGame.id);
    startGame(scene, selectedServerGame.title, selectedServerGame.creator || 'Portal creator', selectedServerGame.id, selectedServerGame.mode || '', { connectedUniverse: isPortalConnectedWorldLocation(selectedServerGame.id), activeRegionId: selectedServerGame.id });
    disconnectMultiplayer(false);
    multiplayerClient = new PortalMultiplayer({ onMessage: handleMultiplayerMessage, onStatus: handleNetworkStatus, getAuthToken: () => portalAccountToken });
    await multiplayerClient.joinRoom(roomCode, getPlayerDisplayName(), getMultiplayerRoomGameId(currentGame.id));
  } catch (error) {
    showToast(error.message || 'Could not join that server.');
  }
}

async function loadSocialData() {
  if (!portalAccount || !portalAccountToken) {
    $('#socialStatus').textContent = 'Sign in to send friend requests and manage your friends.';
    $('#incomingFriendRequests').replaceChildren();
    $('#outgoingFriendRequests').replaceChildren();
    $('#portalFriendList').replaceChildren();
    socialPresence = new Map();
    activeDirectMessageFriend = null;
    closeFriendPassport();
    directMessages = [];
    renderDirectMessageContacts();
    renderDirectMessages();
    return;
  }
  $('#socialStatus').textContent = 'Loading friends…';
  try {
    const response = await fetch('/api/social/friends', {
      headers: { Authorization: 'Bearer ' + portalAccountToken },
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load your friends.');
    socialData = {
      friends: Array.isArray(data.friends) ? data.friends : [],
      incoming: Array.isArray(data.incoming) ? data.incoming : [],
      outgoing: Array.isArray(data.outgoing) ? data.outgoing : []
    };
    await loadSocialPresence();
    renderSocialData();
  } catch (error) {
    $('#socialStatus').textContent = error.message || 'Could not load friends.';
  }
}

function socialRow(primary, secondary = '') {
  const row = document.createElement('div');
  row.className = 'social-row';
  const details = document.createElement('div');
  details.className = 'social-row-details';
  const title = document.createElement('strong'); title.textContent = primary;
  const subtitle = document.createElement('span'); subtitle.textContent = secondary;
  details.append(title, subtitle);
  row.append(details);
  return row;
}


async function loadSocialPresence() {
  if (!portalAccountToken) { socialPresence = new Map(); return; }
  try {
    const response = await fetch('/api/social/presence', {
      headers: { Authorization: 'Bearer ' + portalAccountToken },
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Friend activity is unavailable.');
    socialPresence = new Map(
      (Array.isArray(data.presence) ? data.presence : [])
        .filter((item) => item && typeof item.accountId === 'string')
        .map((item) => [item.accountId, item])
    );
  } catch (error) {
    socialPresence = new Map();
    console.warn('Portal friend presence could not be refreshed:', error);
  }
}

async function joinFriendPublicServer(presence) {
  if (!presence?.isPublic || !presence?.isJoinable || !presence.roomCode) {
    showToast('That friend server is no longer available to join.');
    return;
  }
  const game = catalog.find((item) => item.id === presence.gameId && !item.adminOnly);
  if (!game) {
    showToast('That Portal world is not available in the current catalogue.');
    return;
  }
  selectedServerGame = game;
  await joinPublicServer(presence.roomCode);
}


async function openFriendPassport(friend) {
  const panel = $('#friendPassportPanel');
  const content = $('#friendPassportContent');
  if (!friend?.id || !portalAccountToken) {
    $('#socialStatus').textContent = 'Sign in to view friend Passports.';
    return;
  }
  activeFriendPassportId = friend.id;
  panel.hidden = false;
  $('#friendPassportTitle').textContent = friend.username + ' · Player Passport';
  $('#friendPassportSubtitle').textContent = 'A friend-only look at their Portal identity and journey.';
  content.replaceChildren(emptySocialMessage('Loading player Passport…'));
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  try {
    const response = await fetch('/api/social/profile?friend=' + encodeURIComponent(friend.id), {
      headers: { Authorization: 'Bearer ' + portalAccountToken },
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.profile) throw new Error(data.error || 'Could not load this player Passport.');
    if (activeFriendPassportId !== friend.id) return;
    const profile = data.profile;
    content.replaceChildren();

    const identity = document.createElement('div');
    identity.className = 'friend-passport-identity';
    const orb = document.createElement('div');
    orb.className = 'friend-passport-orb';
    orb.textContent = String(profile.username || friend.username).slice(0, 1).toUpperCase();
    const copy = document.createElement('div');
    copy.className = 'friend-passport-identity-copy';
    const username = document.createElement('strong');
    username.textContent = profile.username || friend.username;
    const rank = document.createElement('span');
    rank.textContent = 'LEVEL ' + String(profile.level || 1) + ' · ' + String(profile.title || 'New Arrival').toUpperCase();
    const memberSince = document.createElement('small');
    const joined = new Date(profile.memberSince);
    memberSince.textContent = 'PORTAL MEMBER SINCE ' + (Number.isNaN(joined.getTime()) ? '—' : joined.toLocaleDateString());
    copy.append(username, rank, memberSince);
    identity.append(orb, copy);
    content.append(identity);

    const stats = document.createElement('div');
    stats.className = 'friend-passport-stats';
    for (const [label, value] of [
      ['XP', Number(profile.xp || 0).toLocaleString()],
      ['WORLDS', String(profile.uniqueWorlds || 0)],
      ['VISITS', String(profile.totalVisits || 0)]
    ]) {
      const item = document.createElement('div');
      const number = document.createElement('strong'); number.textContent = value;
      const name = document.createElement('span'); name.textContent = label;
      item.append(number, name); stats.append(item);
    }
    content.append(stats);

    const badgeSection = document.createElement('section');
    badgeSection.className = 'friend-passport-section';
    const badgeTitle = document.createElement('h3'); badgeTitle.textContent = 'Achievements';
    const badgeGrid = document.createElement('div'); badgeGrid.className = 'friend-passport-badges';
    for (const badge of profile.badges || []) {
      const item = document.createElement('div');
      item.className = 'friend-passport-badge' + (badge.unlocked ? ' unlocked' : '');
      const title = document.createElement('strong'); title.textContent = badge.name;
      const progress = document.createElement('span');
      progress.textContent = badge.unlocked ? 'UNLOCKED' : String(badge.progress || 0) + ' / ' + String(badge.goal || 1);
      const description = document.createElement('small'); description.textContent = badge.description || '';
      item.append(title, progress, description); badgeGrid.append(item);
    }
    badgeSection.append(badgeTitle, badgeGrid);
    content.append(badgeSection);

    const avatarSection = document.createElement('section');
    avatarSection.className = 'friend-passport-section';
    const avatarTitle = document.createElement('h3'); avatarTitle.textContent = 'Avatar loadout';
    const avatarGrid = document.createElement('div'); avatarGrid.className = 'friend-passport-avatar';
    const avatar = profile.avatar && typeof profile.avatar === 'object' ? profile.avatar : {};
    for (const category of ['face', 'hair', 'torso', 'pants', 'accessory']) {
      const rawId = typeof avatar[category] === 'string' ? avatar[category] : 'Not selected';
      const catalogItem = avatarCatalogItems.find((item) => item.id === rawId);
      const item = document.createElement('div');
      const label = document.createElement('span'); label.textContent = category.toUpperCase();
      const value = document.createElement('strong'); value.textContent = catalogItem?.name || rawId.replace(/^(face|hair|torso|pants|accessory)-/, '').replaceAll('-', ' ');
      item.append(label, value); avatarGrid.append(item);
    }
    avatarSection.append(avatarTitle, avatarGrid);
    content.append(avatarSection);

    const worldSection = document.createElement('section');
    worldSection.className = 'friend-passport-section';
    const worldTitle = document.createElement('h3'); worldTitle.textContent = 'Recently explored';
    const worldList = document.createElement('div'); worldList.className = 'friend-passport-worlds';
    for (const entry of profile.worlds || []) {
      const game = catalog.find((item) => item.id === entry.gameId);
      const row = document.createElement('div'); row.className = 'friend-passport-world';
      const title = document.createElement('strong'); title.textContent = game?.title || entry.gameId;
      const visits = document.createElement('span'); visits.textContent = String(entry.visitCount || 1) + ' VISIT' + (Number(entry.visitCount) === 1 ? '' : 'S');
      row.append(title, visits); worldList.append(row);
    }
    if (!worldList.children.length) worldList.append(emptySocialMessage('No world visits saved yet.'));
    worldSection.append(worldTitle, worldList);
    content.append(worldSection);
  } catch (error) {
    if (activeFriendPassportId === friend.id) content.replaceChildren(emptySocialMessage(error.message || 'Could not load this player Passport.'));
  }
}

function closeFriendPassport() {
  activeFriendPassportId = '';
  const panel = $('#friendPassportPanel');
  if (panel) panel.hidden = true;
}

function renderPortalFriendList() {
  const friends = $('#portalFriendList');
  friends.replaceChildren();
  for (const friend of socialData.friends) {
    const presence = socialPresence.get(friend.id);
    const game = presence ? catalog.find((item) => item.id === presence.gameId) : null;
    const gameTitle = game?.title || (presence ? 'a Portal world' : '');
    const detail = !presence
      ? 'Not currently in a live world'
      : presence.isPublic
        ? `Playing ${gameTitle} · Public server · ${presence.playerCount}/${presence.maxPlayers}`
        : `Playing ${gameTitle} · Private server`;
    const row = socialRow(friend.username, detail);
    const profile = document.createElement('button');
    profile.type = 'button'; profile.className = 'button button-secondary'; profile.textContent = 'Passport';
    profile.addEventListener('click', () => void openFriendPassport(friend));
    row.append(profile);
    if (presence?.isPublic && presence.isJoinable && presence.roomCode && game && !game.adminOnly) {
      const join = document.createElement('button');
      join.type = 'button'; join.className = 'button button-primary'; join.textContent = 'Join';
      join.addEventListener('click', () => joinFriendPublicServer(presence));
      row.append(join);
    }
    const message = document.createElement('button');
    message.type = 'button'; message.className = 'button button-secondary'; message.textContent = 'Message';
    message.addEventListener('click', () => selectDirectMessageFriend(friend));
    const remove = document.createElement('button');
    remove.type = 'button'; remove.className = 'button button-quiet'; remove.textContent = 'Remove';
    remove.addEventListener('click', () => removePortalFriend(friend.id));
    row.append(message, remove);
    friends.append(row);
  }
  if (!friends.children.length) friends.append(emptySocialMessage('Your friend list is empty for now.'));
}

function renderSocialData() {
  const incoming = $('#incomingFriendRequests');
  const outgoing = $('#outgoingFriendRequests');
  incoming.replaceChildren();
  outgoing.replaceChildren();
  $('#socialStatus').textContent = socialData.friends.length + ' friend' + (socialData.friends.length === 1 ? '' : 's')
    + ' · ' + socialData.incoming.length + ' incoming request' + (socialData.incoming.length === 1 ? '' : 's');
  for (const request of socialData.incoming) {
    const row = socialRow(request.username, 'Wants to be your friend');
    for (const [label, action] of [['Accept', 'accept'], ['Decline', 'decline']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = action === 'accept' ? 'button button-primary' : 'button button-quiet';
      button.textContent = label;
      button.addEventListener('click', () => respondFriendRequest(request.id, action));
      row.append(button);
    }
    incoming.append(row);
  }
  for (const request of socialData.outgoing) outgoing.append(socialRow(request.username, 'Request sent'));
  if (!incoming.children.length) incoming.append(emptySocialMessage('No incoming requests.'));
  if (!outgoing.children.length) outgoing.append(emptySocialMessage('No pending sent requests.'));
  if (activeDirectMessageFriend && !socialData.friends.some((friend) => friend.id === activeDirectMessageFriend.id)) {
    activeDirectMessageFriend = null;
    directMessages = [];
  }
  renderPortalFriendList();
  renderDirectMessageContacts();
  renderDirectMessages();
}

function renderDirectMessageContacts() {
  const host = $('#directMessageContacts');
  if (!host) return;
  host.replaceChildren();
  if (!portalAccount || !portalAccountToken) {
    host.append(emptySocialMessage('Sign in to message your Portal friends.'));
    return;
  }
  if (!socialData.friends.length) {
    host.append(emptySocialMessage('Add and accept a friend before starting a private conversation.'));
    return;
  }
  for (const friend of socialData.friends) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'direct-message-contact' + (activeDirectMessageFriend?.id === friend.id ? ' active' : '');
    button.setAttribute('aria-pressed', String(activeDirectMessageFriend?.id === friend.id));
    const avatar = document.createElement('span');
    avatar.className = 'direct-message-contact-avatar';
    avatar.textContent = friend.username.slice(0, 1).toUpperCase();
    const details = document.createElement('span');
    details.className = 'direct-message-contact-details';
    const name = document.createElement('strong');
    name.textContent = friend.username;
    const label = document.createElement('small');
    label.textContent = activeDirectMessageFriend?.id === friend.id ? 'Conversation selected' : 'Portal friend';
    details.append(name, label);
    button.append(avatar, details);
    button.addEventListener('click', () => selectDirectMessageFriend(friend));
    host.append(button);
  }
}

function selectDirectMessageFriend(friend) {
  if (!friend?.id || !portalAccountToken) return;
  activeDirectMessageFriend = { id: friend.id, username: friend.username };
  directMessages = [];
  renderDirectMessageContacts();
  renderDirectMessages();
  void loadDirectMessages();
}

function renderDirectMessages() {
  const host = $('#directMessageThread');
  const composer = $('#directMessageComposer');
  const title = $('#directMessageThreadTitle');
  const status = $('#directMessageThreadStatus');
  if (!host || !composer || !title || !status) return;
  const shouldStickToBottom = host.scrollHeight - host.scrollTop - host.clientHeight < 48;
  host.replaceChildren();
  if (!activeDirectMessageFriend || !portalAccountToken) {
    title.textContent = 'Choose a friend';
    status.textContent = 'Messages are visible only to the two friends.';
    composer.hidden = true;
    host.append(emptySocialMessage('Choose an accepted Portal friend to open your private conversation.'));
    return;
  }
  title.textContent = activeDirectMessageFriend.username;
  status.textContent = 'Friend-only conversation · Up to 100 recent messages';
  composer.hidden = false;
  if (!directMessages.length) {
    host.append(emptySocialMessage('No messages yet. Send the first hello.'));
    return;
  }
  for (const message of directMessages) {
    const mine = message.senderId === portalAccount?.id;
    const row = document.createElement('article');
    row.className = 'direct-message-bubble' + (mine ? ' mine' : '');
    const meta = document.createElement('div');
    meta.className = 'direct-message-meta';
    const timestamp = message.sentAt ? new Date(message.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    meta.textContent = (mine ? 'You' : message.senderUsername || activeDirectMessageFriend.username)
      + (timestamp ? ' · ' + timestamp : '')
      + (mine ? (message.readAt ? ' · Seen' : ' · Sent') : '');
    const text = document.createElement('p');
    text.textContent = message.text || '';
    row.append(meta, text);
    host.append(row);
  }
  if (shouldStickToBottom) host.scrollTop = host.scrollHeight;
}

async function loadDirectMessages(silent = false) {
  const friend = activeDirectMessageFriend;
  if (!friend || !portalAccountToken) return;
  if (directMessageLoading) {
    directMessageReloadPending = true;
    return;
  }
  directMessageLoading = true;
  const friendId = friend.id;
  const status = $('#directMessageThreadStatus');
  if (!silent && status) status.textContent = 'Loading private conversation…';
  try {
    const response = await fetch('/api/social/messages?with=' + encodeURIComponent(friendId), {
      headers: { Authorization: 'Bearer ' + portalAccountToken },
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load private messages.');
    if (activeDirectMessageFriend?.id === friendId && portalAccountToken) {
      directMessages = Array.isArray(data.messages) ? data.messages : [];
      renderDirectMessages();
    }
  } catch (error) {
    if (activeDirectMessageFriend?.id === friendId && status) status.textContent = error.message || 'Private messages could not be loaded.';
  } finally {
    directMessageLoading = false;
    if (directMessageReloadPending) {
      directMessageReloadPending = false;
      if (activeDirectMessageFriend && portalAccountToken) void loadDirectMessages(true);
    }
  }
}

async function sendDirectMessage(event) {
  event.preventDefault();
  if (!activeDirectMessageFriend || !portalAccountToken) return;
  const input = $('#directMessageInput');
  const button = $('#directMessageSendButton');
  const message = input.value.trim();
  if (!message) return;
  if (message.length > 500) {
    $('#directMessageThreadStatus').textContent = 'Messages are limited to 500 characters.';
    return;
  }
  button.disabled = true;
  try {
    await socialRequest('/api/social/messages', 'POST', {
      recipientId: activeDirectMessageFriend.id,
      text: message
    });
    input.value = '';
    await loadDirectMessages();
  } catch (error) {
    $('#directMessageThreadStatus').textContent = error.message || 'Your message could not be sent.';
  } finally {
    button.disabled = false;
  }
}

function emptySocialMessage(message) {
  const empty = document.createElement('p');
  empty.className = 'social-empty';
  empty.textContent = message;
  return empty;
}

async function socialRequest(url, method = 'POST', body = null) {
  if (!portalAccountToken) throw new Error('Sign in to use Portal Friends.');
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: 'Bearer ' + portalAccountToken,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Portal Friends could not complete that request.');
  return data;
}

async function sendPortalFriendRequest(event) {
  event.preventDefault();
  const username = $('#friendUsernameInput').value.trim();
  if (!username) { $('#socialStatus').textContent = 'Enter a Portal username.'; return; }
  const submit = $('#sendFriendRequestButton');
  submit.disabled = true;
  try {
    await socialRequest('/api/social/requests', 'POST', { username });
    $('#friendUsernameInput').value = '';
    $('#socialStatus').textContent = 'Friend request sent to ' + username + '.';
    await loadSocialData();
  } catch (error) {
    $('#socialStatus').textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

async function respondFriendRequest(requestId, action) {
  try {
    await socialRequest('/api/social/requests/' + encodeURIComponent(requestId) + '/' + action, 'POST', {});
    await loadSocialData();
  } catch (error) {
    $('#socialStatus').textContent = error.message;
  }
}

async function removePortalFriend(friendId) {
  if (activeFriendPassportId === friendId) closeFriendPassport();
  try {
    await socialRequest('/api/social/friends/' + encodeURIComponent(friendId), 'DELETE');
    await loadSocialData();
  } catch (error) {
    $('#socialStatus').textContent = error.message;
  }
}

function wireSocial() {
  $('#friendRequestForm').addEventListener('submit', sendPortalFriendRequest);
  $('#refreshFriendsButton').addEventListener('click', loadSocialData);
  $('#refreshServersButton').addEventListener('click', refreshPublicServers);
  $('#createPublicServerButton').addEventListener('click', createPublicServer);
  $('#directMessageComposer').addEventListener('submit', sendDirectMessage);
  $('#friendPassportClose').addEventListener('click', closeFriendPassport);

}

function formatByteBalance(value) {
  let amount = Math.max(0, Number(value) || 0);
  const units = ['B', 'kB', 'MB', 'GB', 'TB'];
  let unit = 0;
  while (amount >= 1000 && unit < units.length - 1) { amount /= 1000; unit += 1; }
  return `${amount.toLocaleString(undefined, { maximumFractionDigits: unit ? 2 : 0 })} ${units[unit]}`;
}

async function creatorApi(url, options = {}) {
  await accountRestorePromise;
  if (!portalAccountToken) throw new Error('Sign in to your Portal account first.');
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Authorization: `Bearer ${portalAccountToken}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {})
    },
    cache: 'no-store'
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

function renderMyPublishRequests(requests = []) {
  const host = $('#myPublishRequests');
  host.replaceChildren();
  if (!requests.length) {
    const empty = document.createElement('p');
    empty.className = 'creator-muted';
    empty.textContent = 'No publishing requests yet.';
    host.append(empty);
    return;
  }
  for (const request of requests) {
    const row = document.createElement('div');
    row.className = 'publish-request-row';
    const title = document.createElement('div');
    title.textContent = request.title;
    const note = document.createElement('small');
    note.textContent = request.moderatorNote || `Submitted ${new Date(request.submittedAt).toLocaleString()}`;
    title.append(note);
    const status = document.createElement('span');
    status.className = `publish-status ${request.status}`;
    status.textContent = request.status;
    row.append(title, status);
    host.append(row);
  }
}

function renderByteLedger(entries = []) {
  const host = $('#bytesLedger');
  host.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement('p');
    empty.className = 'creator-muted';
    empty.textContent = 'No Bytes activity yet.';
    host.append(empty);
    return;
  }
  for (const entry of entries) {
    const row = document.createElement('div');
    row.className = 'byte-ledger-row';
    const label = document.createElement('div');
    label.className = 'byte-ledger-description';
    label.textContent = entry.description || entry.type || 'Bytes activity';
    const date = document.createElement('small');
    date.textContent = new Date(entry.createdAt).toLocaleString();
    label.append(date);
    const amount = document.createElement('span');
    const value = Number(entry.amount) || 0;
    amount.className = value >= 0 ? 'byte-amount-positive' : 'byte-amount-negative';
    amount.textContent = `${value > 0 ? '+' : ''}${value.toLocaleString()} B`;
    row.append(label, amount);
    host.append(row);
  }
}

function renderModerationQueue(requests = []) {
  const panel = $('#creatorModerationPanel');
  const host = $('#moderationQueue');
  panel.hidden = false;
  host.replaceChildren();
  if (!requests.length) {
    const empty = document.createElement('p');
    empty.className = 'creator-muted';
    empty.textContent = 'No games are waiting for review.';
    host.append(empty);
    return;
  }
  for (const request of requests) {
    const card = document.createElement('article');
    card.className = 'moderation-request';
    const title = document.createElement('h3');
    title.textContent = request.title;
    const meta = document.createElement('p');
    meta.className = 'creator-muted';
    meta.textContent = `By ${request.creator} · Submitted ${new Date(request.submittedAt).toLocaleString()}`;
    const description = document.createElement('p');
    description.className = 'creator-muted';
    description.textContent = request.description || 'No description supplied.';
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Inspect submitted project data';
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(request.project, null, 2);
    details.append(summary, pre);
    const actions = document.createElement('div');
    actions.className = 'moderation-actions';
    for (const action of ['approve', 'reject']) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = action === 'approve' ? 'button button-primary' : 'button button-secondary';
      button.textContent = action === 'approve' ? 'Approve request' : 'Reject request';
      button.addEventListener('click', async () => {
        const note = window.prompt(action === 'approve' ? 'Optional approval note:' : 'Reason for rejection:') ?? '';
        if (action === 'reject' && !note.trim()) {
          showToast('Add a short reason before rejecting a game.');
          return;
        }
        button.disabled = true;
        try {
          await creatorApi(`/api/creator/moderation/publish-requests/${request.id}/${action}`, {
            method: 'POST', body: JSON.stringify({ note })
          });
          showToast(action === 'approve' ? 'Publishing request approved.' : 'Game request rejected.');
          await loadCreatorDashboard();
        } catch (error) {
          showToast(error.message || 'Could not review that request.');
          button.disabled = false;
        }
      });
      actions.append(button);
    }
    card.append(title, meta, description, details, actions);
    host.append(card);
  }
}


function populateExperienceSelect(select, games, placeholder, keepValue = true) {
  if (!select) return;
  const previous = keepValue ? select.value : '';
  select.replaceChildren();
  const first = document.createElement('option');
  first.value = '';
  first.textContent = placeholder;
  select.append(first);
  for (const game of games) {
    const option = document.createElement('option');
    option.value = game.id;
    option.textContent = game.title;
    select.append(option);
  }
  if (previous && games.some((game) => game.id === previous)) select.value = previous;
}

async function loadCreatorExperienceData() {
  if (!portalAccountToken) return;
  const host = $('#myExperienceProducts');
  const gameSelect = $('#experienceProductGame');
  try {
    const [products, games] = await Promise.all([
      creatorApi('/api/creator/experience-products'),
      creatorApi('/api/creator/experience-games')
    ]);
    renderMyExperienceProducts(products.products || []);
    populateExperienceSelect(gameSelect, games.games || [], 'Choose an approved experience');
    if (!games.games?.length) {
      $('#experienceProductStatus').textContent = 'Publish and receive approval for an experience before listing products.';
      $('#experienceProductSubmit').disabled = true;
    } else {
      $('#experienceProductSubmit').disabled = false;
    }
  } catch (error) {
    host.textContent = error.message || 'Could not load experience products.';
    if (gameSelect) {
      gameSelect.replaceChildren();
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No approved experiences available';
      gameSelect.append(option);
    }
  }
}

function renderMyExperienceProducts(products = []) {
  const host = $('#myExperienceProducts');
  if (!host) return;
  host.replaceChildren();
  if (!products.length) {
    const empty = document.createElement('p');
    empty.className = 'creator-muted';
    empty.textContent = 'No experience products yet. Make a pass or item for one of your approved worlds.';
    host.append(empty);
    return;
  }
  for (const product of products) {
    const row = document.createElement('div');
    row.className = 'experience-product-row';
    const details = document.createElement('div');
    details.className = 'experience-product-row-details';
    const title = document.createElement('strong');
    title.textContent = product.title;
    const productId = document.createElement('small');
    productId.className = 'experience-product-id';
    productId.textContent = 'PRODUCT ID · ' + product.id;
    const meta = document.createElement('small');
    const world = catalog.find((game) => game.id === product.gameId)?.title || 'Approved experience';
    meta.textContent = world + ' · ' + (product.productType === 'pass' ? 'PASS' : 'ITEM')
      + ' · ' + formatByteBalance(product.priceBytes) + ' · ' + Number(product.owners || 0) + ' owners'
      + ' · ' + Number(product.salesCount || 0) + ' sales'
      + ' · ' + formatByteBalance(product.totalEarned || 0) + ' earned';
    details.append(title, productId, meta);
    if (product.moderatorNote) {
      const note = document.createElement('small');
      note.className = 'experience-product-note';
      note.textContent = product.moderatorNote;
      details.append(note);
    }
    const status = document.createElement('span');
    status.className = 'publish-status ' + product.status;
    status.textContent = product.status;
    row.append(details, status);
    if (product.status === 'draft' || product.status === 'rejected') {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'button button-secondary';
      edit.textContent = 'Edit draft';
      edit.addEventListener('click', () => {
        $('#experienceProductId').value = product.id;
        $('#experienceProductGame').value = product.gameId;
        $('#experienceProductTitle').value = product.title;
        $('#experienceProductDescription').value = product.description || '';
        $('#experienceProductType').value = product.productType;
        $('#experienceProductPrice').value = String(product.priceBytes);
        $('#experienceProductSubmit').textContent = 'Save and resubmit for review';
        $('#experienceProductStatus').textContent = 'Editing a private ' + product.status + ' product.';
        $('#experienceProductForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      row.append(edit);
    }
    host.append(row);
  }
}

async function submitExperienceProduct(event) {
  event.preventDefault();
  const status = $('#experienceProductStatus');
  if (!portalAccountToken) {
    openAccountDialog();
    setAccountStatus('Sign in before creating a marketplace product.');
    status.textContent = 'Sign in to list experience products.';
    return;
  }
  const gameId = $('#experienceProductGame').value;
  const title = $('#experienceProductTitle').value.trim();
  const description = $('#experienceProductDescription').value.trim();
  const productType = $('#experienceProductType').value;
  const priceBytes = Number($('#experienceProductPrice').value);
  if (!gameId) { status.textContent = 'Choose one of your approved experiences.'; return; }
  if (title.length < 3 || title.length > 80) { status.textContent = 'Product name must be between 3 and 80 characters.'; return; }
  if (!Number.isSafeInteger(priceBytes) || priceBytes < 1 || priceBytes > 1_000_000) {
    status.textContent = 'Choose a price between 1 and 1,000,000 Bytes.';
    return;
  }
  const submit = $('#experienceProductSubmit');
  submit.disabled = true;
  status.textContent = 'Saving your listing and sending it for review…';
  try {
    const draft = await creatorApi('/api/creator/experience-products', {
      method: 'POST',
      body: JSON.stringify({
        id: $('#experienceProductId').value || undefined,
        gameId, title, description, productType, priceBytes
      })
    });
    const submitted = await creatorApi('/api/creator/experience-products/' + encodeURIComponent(draft.product.id) + '/submit', {
      method: 'POST',
      body: JSON.stringify({})
    });
    status.textContent = submitted.message || 'Product sent for moderation.';
    $('#experienceProductId').value = '';
    $('#experienceProductTitle').value = '';
    $('#experienceProductDescription').value = '';
    $('#experienceProductPrice').value = '100';
    $('#experienceProductSubmit').textContent = 'Submit product for review';
    await loadCreatorExperienceData();
  } catch (error) {
    status.textContent = error.message || 'Could not submit that experience product.';
  } finally {
    submit.disabled = false;
  }
}

async function loadExperienceProductModeration() {
  const panel = $('#experienceProductModerationPanel');
  const host = $('#experienceProductModerationQueue');
  if (!panel || !host) return;
  panel.hidden = !isPortalAdmin();
  if (!isPortalAdmin()) return;
  try {
    const data = await creatorApi('/api/creator/moderation/experience-products');
    host.replaceChildren();
    const products = data.products || [];
    if (!products.length) {
      const empty = document.createElement('p');
      empty.className = 'creator-muted';
      empty.textContent = 'No experience products are waiting for review.';
      host.append(empty);
      return;
    }
    for (const product of products) {
      const row = document.createElement('article');
      row.className = 'experience-review-card';
      const title = document.createElement('strong');
      title.textContent = product.title;
      const meta = document.createElement('small');
      meta.textContent = product.creator + ' · ' + (catalog.find((game) => game.id === product.gameId)?.title || 'Experience')
        + ' · ' + (product.productType === 'pass' ? 'Pass' : 'Item') + ' · ' + formatByteBalance(product.priceBytes);
      const description = document.createElement('p');
      description.textContent = product.description || 'No description supplied.';
      const note = document.createElement('input');
      note.type = 'text';
      note.maxLength = 500;
      note.placeholder = 'Reason required if rejecting';
      note.setAttribute('aria-label', 'Moderation note for ' + product.title);
      const actions = document.createElement('div');
      actions.className = 'experience-review-actions';
      const approve = document.createElement('button');
      approve.type = 'button'; approve.className = 'button button-primary'; approve.textContent = 'Approve';
      approve.addEventListener('click', () => void reviewExperienceProduct(product, 'approve', note.value));
      const reject = document.createElement('button');
      reject.type = 'button'; reject.className = 'button button-quiet'; reject.textContent = 'Reject';
      reject.addEventListener('click', () => void reviewExperienceProduct(product, 'reject', note.value));
      actions.append(approve, reject);
      row.append(title, meta, description, note, actions);
      host.append(row);
    }
  } catch (error) {
    host.textContent = error.message || 'The marketplace review queue is unavailable.';
  }
}

async function reviewExperienceProduct(product, action, note) {
  try {
    await creatorApi('/api/creator/moderation/experience-products/' + encodeURIComponent(product.id) + '/' + action, {
      method: 'POST',
      body: JSON.stringify({ note })
    });
    showToast(action === 'approve' ? 'Marketplace product approved.' : 'Marketplace product rejected.');
    await loadExperienceProductModeration();
  } catch (error) {
    showToast(error.message || 'Could not review that marketplace product.');
  }
}

function populateMarketplaceGameFilter() {
  const select = $('#marketplaceGameFilter');
  if (!select) return;
  const previous = select.value;
  select.replaceChildren();
  const all = document.createElement('option');
  all.value = '';
  all.textContent = 'All experiences';
  select.append(all);
  const added = new Set();
  for (const game of catalog.filter((entry) => !entry.adminOnly)) {
    if (added.has(game.id)) continue;
    added.add(game.id);
    const option = document.createElement('option');
    option.value = game.id;
    option.textContent = game.title;
    select.append(option);
  }
  if (added.has(previous)) select.value = previous;
}

async function loadMarketplace() {
  const host = $('#marketplaceGrid');
  const status = $('#marketplaceStatus');
  if (!host || !status) return;
  populateMarketplaceGameFilter();
  host.replaceChildren();
  status.textContent = 'Loading approved experience products…';
  const params = new URLSearchParams();
  const query = $('#marketplaceSearch')?.value.trim() || '';
  const gameId = $('#marketplaceGameFilter')?.value || '';
  if (query) params.set('q', query);
  if (gameId) params.set('gameId', gameId);
  try {
    const response = await fetch('/api/marketplace' + (params.size ? '?' + params.toString() : ''), { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'The Portal Marketplace could not be loaded.');
    const products = Array.isArray(data.products) ? data.products : [];
    status.textContent = products.length + ' approved product' + (products.length === 1 ? '' : 's');
    if (!products.length) {
      const empty = document.createElement('p');
      empty.className = 'creator-muted marketplace-empty';
      empty.textContent = 'No approved products match this search yet. Creators can submit passes and items for review from the Creator page.';
      host.append(empty);
      return;
    }
    for (const product of products) {
      const card = document.createElement('article');
      card.className = 'marketplace-product-card';
      const art = document.createElement('div');
      art.className = 'marketplace-product-art';
      art.textContent = product.productType === 'pass' ? '✦' : '◇';
      const category = document.createElement('span');
      category.className = 'marketplace-product-type';
      category.textContent = product.productType === 'pass' ? 'EXPERIENCE PASS' : 'IN-WORLD ITEM';
      const title = document.createElement('h2');
      title.textContent = product.title;
      const desc = document.createElement('p');
      desc.textContent = product.description || 'A creator-made product for this Portal experience.';
      const world = document.createElement('span');
      world.className = 'marketplace-product-world';
      world.textContent = catalog.find((game) => game.id === product.gameId)?.title || 'Portal experience';
      const creator = document.createElement('span');
      creator.className = 'marketplace-product-creator';
      creator.textContent = 'By ' + product.creator + ' · ' + Number(product.owners || 0) + ' owners';
      const footer = document.createElement('div');
      footer.className = 'marketplace-product-footer';
      const price = document.createElement('strong');
      price.textContent = formatByteBalance(product.priceBytes);
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'button ' + (product.owned ? 'button-secondary' : 'button-primary');
      if (product.owned) {
        action.textContent = 'Owned';
        action.disabled = true;
      } else if (portalAccount?.id && product.creatorAccountId === portalAccount.id) {
        action.textContent = 'Your listing';
        action.disabled = true;
      } else {
        action.textContent = portalAccountToken ? 'Buy with Bytes' : 'Sign in to buy';
        action.addEventListener('click', () => portalAccountToken
          ? void purchaseMarketplaceProduct(product)
          : openAccountDialog());
      }
      footer.append(price, action);
      card.append(art, category, title, desc, world, creator, footer);
      host.append(card);
    }
  } catch (error) {
    status.textContent = error.message || 'Marketplace unavailable.';
    const empty = document.createElement('p');
    empty.className = 'creator-muted marketplace-empty';
    empty.textContent = 'The Marketplace is temporarily unavailable. Please try again.';
    host.append(empty);
  }
}

async function purchaseMarketplaceProduct(product) {
  if (!portalAccountToken) { openAccountDialog(); return; }
  try {
    const requestId = 'experience_' + crypto.randomUUID().replaceAll('-', '');
    const result = await creatorApi('/api/marketplace/purchase', {
      method: 'POST',
      body: JSON.stringify({ productId: product.id, requestId: requestId.replace('experience_', '') })
    });
    showToast(result.alreadyOwned ? 'You already own this product.' : 'Purchased ' + (result.productTitle || product.title) + ' with Bytes.');
    await loadMarketplace();
    if (activeView === 'creator') await loadCreatorDashboard();
  } catch (error) {
    showToast(error.message || 'Marketplace purchase failed.');
  }
}

function localDateTimeValue(date) {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0,16);
}

function populateEventGameSelect() {
  const select = $('#eventGameId');
  if (!select) return;
  const previous = select.value;
  const options = catalog.filter((game) => !game.adminOnly);
  populateExperienceSelect(select, options, 'Choose an approved Portal world');
  if (previous && options.some((game) => game.id === previous)) select.value = previous;
}

async function loadEventManager() {
  const panel = $('#eventManagerPanel');
  const host = $('#eventManagerEvents');
  if (!panel || !host) return;
  panel.hidden = !isPortalAdmin();
  if (!isPortalAdmin()) return;
  populateEventGameSelect();
  const start = $('#eventStartsAt');
  const end = $('#eventEndsAt');
  if (start && !start.value) {
    const begins = new Date(Date.now() + 30 * 60_000);
    const finishes = new Date(begins.getTime() + 60 * 60_000);
    start.value = localDateTimeValue(begins);
    end.value = localDateTimeValue(finishes);
    start.min = localDateTimeValue(new Date(Date.now() + 60_000));
    end.min = start.value;
  }
  try {
    const response = await fetch('/api/events', { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load the event schedule.');
    host.replaceChildren();
    const events = Array.isArray(data.events) ? data.events : [];
    if (!events.length) {
      const empty = document.createElement('p'); empty.className = 'creator-muted';
      empty.textContent = 'No upcoming events are scheduled.';
      host.append(empty);
      return;
    }
    for (const event of events) {
      const row = document.createElement('div');
      row.className = 'event-manager-row';
      const details = document.createElement('div');
      const title = document.createElement('strong'); title.textContent = event.title;
      const meta = document.createElement('small');
      meta.textContent = new Date(event.startsAt).toLocaleString() + ' · ' + (catalog.find((game)=>game.id===event.gameId)?.title || 'Portal world') + ' · ' + event.attendeeCount + '/' + event.capacity;
      details.append(title, meta);
      const status = document.createElement('span');
      status.className = 'publish-status ' + event.status;
      status.textContent = event.status;
      row.append(details, status);
      if (event.status === 'scheduled' || event.status === 'live') {
        const cancel = document.createElement('button');
        cancel.type = 'button'; cancel.className = 'button button-quiet'; cancel.textContent = 'Cancel';
        cancel.addEventListener('click', () => void cancelPortalEvent(event));
        row.append(cancel);
      }
      host.append(row);
    }
  } catch (error) {
    host.textContent = error.message || 'Could not load the event schedule.';
  }
}

async function submitPortalEvent(event) {
  event.preventDefault();
  if (!portalAccountToken || !isPortalAdmin()) {
    openAccountDialog();
    $('#eventScheduleStatus').textContent = 'Sign in with a Portal moderator account to schedule events.';
    return;
  }
  const startValue = $('#eventStartsAt').value;
  const endValue = $('#eventEndsAt').value;
  const startsAt = new Date(startValue);
  const endsAt = new Date(endValue);
  if (!startValue || !endValue || !Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime())) {
    $('#eventScheduleStatus').textContent = 'Choose both a start time and an end time.';
    return;
  }
  const button = $('#eventScheduleButton');
  button.disabled = true;
  $('#eventScheduleStatus').textContent = 'Scheduling your event…';
  try {
    const result = await creatorApi('/api/events', {
      method: 'POST',
      body: JSON.stringify({
        gameId: $('#eventGameId').value,
        title: $('#eventTitle').value.trim(),
        description: $('#eventDescription').value.trim(),
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        capacity: Number($('#eventCapacity').value)
      })
    });
    $('#eventTitle').value = '';
    $('#eventDescription').value = '';
    $('#eventScheduleStatus').textContent = result.message || 'Event scheduled.';
    await loadEventManager();
    window.dispatchEvent(new Event('portal:events-updated'));
  } catch (error) {
    $('#eventScheduleStatus').textContent = error.message || 'Could not schedule this event.';
  } finally {
    button.disabled = false;
  }
}

async function cancelPortalEvent(event) {
  if (!isPortalAdmin()) return;
  try {
    await creatorApi('/api/events/' + encodeURIComponent(event.id) + '/cancel', {
      method: 'POST',
      body: JSON.stringify({})
    });
    showToast('Event cancelled.');
    await loadEventManager();
    window.dispatchEvent(new Event('portal:events-updated'));
  } catch (error) {
    showToast(error.message || 'Could not cancel this event.');
  }
}

async function loadCreatorDashboard() {
  const balance = $('#bytesBalance');
  const bytesStatus = $('#bytesStatus');
  if (!portalAccountToken) {
    balance.textContent = '— B';
    bytesStatus.textContent = 'Sign in to receive and manage your free beta credits.';
    $('#myPublishRequests').textContent = 'Sign in to view your requests.';
    $('#bytesLedger').textContent = 'Sign in to view wallet activity.';
    $('#creatorModerationPanel').hidden = true;
    $('#experienceProductModerationPanel').hidden = true;
    $('#eventManagerPanel').hidden = true;
    $('#myExperienceProducts').textContent = 'Sign in to manage your experience products.';
    $('#experienceProductGame').replaceChildren();
    $('#experienceProductStatus').textContent = 'Sign in to list a product.';
    return;
  }
  try {
    const [wallet, mine] = await Promise.all([
      creatorApi('/api/bytes/wallet'),
      creatorApi('/api/creator/publish-requests')
    ]);
    balance.textContent = wallet.unlimited ? '∞ B' : formatByteBalance(wallet.balance);
    bytesStatus.textContent = wallet.unlimited
      ? 'Portal owner wallet · unlimited Bytes. Real-money purchases and cashouts are disabled.'
      : 'Free beta test credits · no real-money purchases or cashouts.';
    renderByteLedger(wallet.ledger || []);
    renderMyPublishRequests(mine.requests || []);
  } catch (error) {
    bytesStatus.textContent = error.message || 'Could not load your Bytes wallet.';
    return;
  }
  try {
    const moderation = await creatorApi('/api/creator/moderation/publish-requests');
    renderModerationQueue(moderation.requests || []);
  } catch {
    $('#creatorModerationPanel').hidden = true;
  }
  await loadCreatorExperienceData();
  await loadExperienceProductModeration();
  await loadEventManager();
}

async function runAdminAction(account, action, body = {}) {
  await creatorApi(`/api/admin/accounts/${encodeURIComponent(account.id)}/${action}`, {
    method: 'POST', body: JSON.stringify(body)
  });
  showToast(action === 'delete' ? 'Deleted ' + account.username + '.' : 'Updated ' + account.username + '.');
  await loadAdminPanel();
}

function renderAdminAccounts(accounts, canManageAdmins, canDeleteAccounts, canManageBytes, canResetPasswords, supportRequests = [], isOwner = false) {
  const host = $('#adminAccountList');
  host.replaceChildren();
  if (!accounts.length) {
    const empty = document.createElement('p');
    empty.className = 'creator-muted';
    empty.textContent = 'No matching accounts were found.';
    host.append(empty);
    return;
  }
  for (const account of accounts) {
    const card = document.createElement('article');
    card.className = 'admin-account-row';
    const details = document.createElement('div');
    details.className = 'admin-account-details';
    const title = document.createElement('strong');
    title.textContent = account.username;
    const meta = document.createElement('p');
    meta.className = 'creator-muted';
    const roleLabel = account.role === 'owner' ? 'OWNER' : account.role === 'admin' ? 'ADMIN 2' : 'PLAYER';
    meta.textContent = `${roleLabel} · Joined ${new Date(account.createdAt).toLocaleDateString()} · ${Number(account.balance || 0).toLocaleString()} B`;
    const status = document.createElement('span');
    status.className = account.banned ? 'admin-account-status banned' : 'admin-account-status';
    status.textContent = account.banned ? 'BANNED' : 'ACTIVE';
    details.append(title, meta, status);
    const actions = document.createElement('div');
    actions.className = 'admin-account-actions';
    const addAction = (label, callback, danger = false) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = danger ? 'button button-danger' : 'button button-secondary';
      button.textContent = label;
      button.addEventListener('click', async () => {
        button.disabled = true;
        try { await callback(); }
        catch (error) { showToast(error.message || 'Admin action failed.'); button.disabled = false; }
      });
      actions.append(button);
    };
    if (account.banned) {
      addAction('Unban', () => runAdminAction(account, 'unban'));
    } else {
      addAction('Ban', async () => {
        const reason = window.prompt('Reason for banning ' + account.username + ':');
        if (reason === null) return;
        if (!reason.trim()) throw new Error('A ban reason is required.');
        await runAdminAction(account, 'ban', { reason });
      }, true);
    }
    if (canManageBytes) addAction('Set Bytes', async () => {
      const value = window.prompt('New Bytes balance for ' + account.username + ':', String(account.balance || 0));
      if (value === null) return;
      if (!/^[0-9]+$/.test(value.trim())) throw new Error('Enter a whole number.');
      await runAdminAction(account, 'bytes', { balance: Number(value) });
    });
    if (canResetPasswords) addAction('Reset password', async () => {
      const password = window.prompt('Set a new password for ' + account.username + ' (10–128 characters):');
      if (password === null) return;
      if (password.length < 10 || password.length > 128) throw new Error('Password must be 10–128 characters.');
      if (!window.confirm('This signs that account out on all devices. Continue?')) return;
      await runAdminAction(account, 'password', { password });
    });
    if (canManageAdmins) {
      if (account.role === 'admin') addAction('Remove admin', () => runAdminAction(account, 'revoke-admin'));
      else if (account.role === 'player') addAction('Make admin', () => runAdminAction(account, 'grant-admin'));
    }
    if (canDeleteAccounts) {
      addAction('Delete account', async () => {
        const warning = `Permanently delete ${account.username}? This removes their profile, avatar, wallet, friendships, sessions and creator submissions. Existing purchase records are retained with the deleted identity anonymised. This cannot be undone.`;
        if (!window.confirm(warning)) return;
        const confirmation = window.prompt(`Type ${account.username} exactly to permanently delete this account:`);
        if (confirmation === null) return;
        if (confirmation !== account.username) throw new Error('The username did not match. Nothing was deleted.');
        await runAdminAction(account, 'delete', { confirmation });
      }, true);
    }
    if (isOwner) {
      addAction('Open support view', () => openAdminOwnerSupportView(account.id));
    } else {
      const priorSupport = supportRequests.find((item) => item.targetId === account.id &&
        (item.status === 'pending' || (item.status === 'approved' && item.accessActive)));
      if (priorSupport?.status === 'pending') {
        const pending = document.createElement('span');
        pending.className = 'admin-account-status';
        pending.textContent = 'OWNER approval pending';
        actions.append(pending);
      } else if (priorSupport?.status === 'approved' && priorSupport.accessActive) {
        addAction('Open support view', () => openAdminApprovedSupportView(priorSupport.requestId));
      } else {
        addAction('Request support access', async () => {
          const reason = window.prompt('Why do you need to inspect ' + account.username + '’s account?');
          if (reason === null) return;
          if (!reason.trim()) throw new Error('Enter a reason for the request.');
          await creatorApi('/api/admin/support/requests/' + encodeURIComponent(account.id), {
            method:'POST',body:JSON.stringify({reason})
          });
          showToast('Support request sent to OWNER for approval.');
          await loadAdminPanel();
        });
      }
    }
    card.append(details, actions);
    host.append(card);
  }
}

async function openAdminOwnerSupportView(accountId) {
  const result = await creatorApi('/api/admin/support/accounts/' + encodeURIComponent(accountId));
  renderAdminSupportView(result);
}

async function openAdminApprovedSupportView(requestId) {
  const result = await creatorApi('/api/admin/support/requests/' + encodeURIComponent(requestId) + '/account');
  renderAdminSupportView(result);
}

function renderAdminSupportView(result) {
  const panel = $('#adminSupportViewPanel');
  const host = $('#adminSupportViewContent');
  if (!panel || !host || !result?.account) return;
  const account = result.account;
  host.replaceChildren();
  const intro = document.createElement('p');
  intro.className = 'creator-muted';
  intro.textContent = result.mode === 'owner_direct'
    ? 'OWNER direct access · Choose a game and enter it as this player, or take over their current live game.'
    : 'OWNER-approved ADMIN 2 access · Choose a game and enter it as this player, or take over their current live game.';
  host.append(intro);

  const gameLabel = document.createElement('label');
  gameLabel.className = 'creator-muted';
  gameLabel.textContent = 'Game to enter';
  const gameSelect = document.createElement('select');
  gameSelect.className = 'admin-support-game-select';
  gameSelect.setAttribute('aria-label', 'Choose a Portal game to enter as this player');
  const playableGames = catalog.filter((game) => game && typeof game.id === 'string' && !game.adminOnly);
  for (const game of playableGames) {
    const option = document.createElement('option');
    option.value = game.id;
    option.textContent = game.title || game.id;
    gameSelect.append(option);
  }
  if (!playableGames.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No published games are available';
    gameSelect.append(option);
    gameSelect.disabled = true;
  }
  gameLabel.append(gameSelect);
  host.append(gameLabel);

  const playButton = document.createElement('button');
  playButton.type = 'button';
  playButton.className = 'button button-primary';
  playButton.textContent = 'Play as this player';
  playButton.disabled = !playableGames.length;
  playButton.addEventListener('click', async () => {
    const game = playableGames.find((entry) => entry.id === gameSelect.value);
    if (!game) { showToast('Choose a published Portal game first.'); return; }
    playButton.disabled = true;
    takeoverButton.disabled = true;
    try { await startAdminSupportGame(result, game); }
    catch (error) { showToast(error.message || 'Could not enter the game as this player.'); }
    finally {
      if (!supportPlaySession) {
        playButton.disabled = !playableGames.length;
        takeoverButton.disabled = false;
      }
    }
  });
  const takeoverButton = document.createElement('button');
  takeoverButton.type = 'button';
  takeoverButton.className = 'button button-secondary';
  takeoverButton.textContent = 'Take over their current game';
  takeoverButton.addEventListener('click', async () => {
    takeoverButton.disabled = true;
    playButton.disabled = true;
    try { await startAdminSupportPlay(result); }
    catch (error) { showToast(error.message || 'Could not take over the player’s live game.'); }
    finally {
      if (!supportPlaySession) {
        takeoverButton.disabled = false;
        playButton.disabled = !playableGames.length;
      }
    }
  });
  host.append(playButton, takeoverButton);
  const fields = [
    ['Username', account.username],
    ['Account rank', account.role === 'admin' ? 'ADMIN 2 · Rank 2' : account.role === 'owner' ? 'OWNER · Rank 1' : 'PLAYER · Rank 5'],
    ['Created', new Date(account.createdAt).toLocaleString()],
    ['Account status', account.banned ? 'BANNED' : 'ACTIVE'],
    ['Ban reason', account.banReason || '—'],
    ['Bytes balance', Number(account.balance || 0).toLocaleString() + ' B'],
    ['Friends', String(account.friendCount || 0)],
    ['Active sessions', String(account.activeSessions || 0)],
    ['Avatar inventory items', String(account.avatarItemCount || 0)],
    ['Publish requests', String(account.publishRequestCount || 0)],
    ['Avatar selections', account.avatarSelections ? JSON.stringify(account.avatarSelections) : 'No saved avatar selections']
  ];
  for (const [label,value] of fields) {
    const row = document.createElement('div');
    row.className = 'admin-account-row';
    const name = document.createElement('strong');
    name.textContent = label;
    const detail = document.createElement('span');
    detail.textContent = String(value);
    row.append(name,detail);
    host.append(row);
  }
  const expiry = document.createElement('p');
  expiry.className = 'admin-privacy-note';
  expiry.textContent = result.accessExpiresAt
    ? 'Temporary access ends at ' + new Date(result.accessExpiresAt).toLocaleTimeString() + '. Refreshing after expiry will be denied.'
    : 'OWNER access is direct and does not require an approval request.';
  host.append(expiry);
  panel.hidden = false;
  panel.scrollIntoView({behavior:'smooth',block:'nearest'});
}

async function createAdminSupportPlaySession(supportView) {
  if (supportPlaySession) throw new Error('A staff play session is already active.');
  const account = supportView?.account;
  if (!account?.id) throw new Error('The player account could not be loaded.');
  const body = supportView.mode === 'owner_direct'
    ? {targetId:account.id}
    : {requestId:supportView.requestId};
  if (supportView.mode !== 'owner_direct' && !body.requestId) {
    throw new Error('The ADMIN 2 approval request is missing. Reopen the approved support request.');
  }
  const created = await creatorApi('/api/admin/support/sessions',{
    method:'POST',body:JSON.stringify(body)
  });
  supportPlaySession = {
    sessionId:created.sessionId,
    token:created.token,
    targetUsername:created.targetUsername,
    expiresAt:created.expiresAt,
    originalAvatarSelections:{...avatarSelections},
    pending:true
  };
  avatarSelections = {...DEFAULT_AVATAR,...(created.account?.avatarSelections || account.avatarSelections || {})};
  renderSupportPlayBanner();
  return created;
}

async function startAdminSupportGame(supportView, game) {
  if (!game?.id || game.adminOnly) throw new Error('Choose a published Portal game, not an admin-only room.');
  await createAdminSupportPlaySession(supportView);
  try {
    const connectedUniverse = isPortalConnectedWorldLocation(game.id);
    const scene = connectedUniverse ? await loadConnectedWorldScene(game.id) : await loadGameScene(game);
    if (!supportPlaySession) return;
    disconnectMultiplayer(false);
    startGame(scene, game.title, game.creator || 'Portal creator', game.id, game.mode || '', {
      connectedUniverse,
      activeRegionId: connectedUniverse ? game.id : ''
    });
    if (!currentScene || playerView.hidden) throw new Error('Portal could not open this game.');
    multiplayerClient = new PortalMultiplayer({
      onMessage:handleMultiplayerMessage,
      onStatus:handleNetworkStatus,
      getAuthToken:()=>supportPlaySession?.token || ''
    });
    await multiplayerClient.quickJoinPublicRoom(getPlayerDisplayName(), getMultiplayerRoomGameId(game.id));
    showToast('Joining ' + game.title + ' as ' + supportPlaySession.targetUsername + '…');
  } catch(error) {
    await finishAdminSupportPlay({message:error.message || 'Staff play session could not enter the game.'});
    throw error;
  }
}

async function startAdminSupportPlay(supportView) {
  await createAdminSupportPlaySession(supportView);
  try {
    disconnectMultiplayer(false);
    multiplayerClient = new PortalMultiplayer({
      onMessage:handleMultiplayerMessage,
      onStatus:handleNetworkStatus,
      getAuthToken:()=>supportPlaySession?.token || ''
    });
    await multiplayerClient.takeOverSupportPlayer();
    showToast('Staff session requested. Connecting to the player’s active game…');
  } catch(error) {
    await finishAdminSupportPlay({message:error.message || 'Staff play session could not connect.'});
    throw error;
  }
}

function formatSupportPlayTimeLeft(expiresAt) {
  const expiry = Date.parse(expiresAt);
  if (!Number.isFinite(expiry)) return 'TIME-LIMITED SESSION';
  const secondsLeft = Math.max(0, Math.ceil((expiry - Date.now()) / 1000));
  const minutes = Math.floor(secondsLeft / 60);
  const seconds = secondsLeft % 60;
  return 'ENDS IN ' + String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0');
}

function renderSupportPlayBanner() {
  if (!supportPlaySession) return;
  if (supportPlayCountdownTimer !== null) {
    clearInterval(supportPlayCountdownTimer);
    supportPlayCountdownTimer = null;
  }
  let banner = $('#supportPlayBanner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'supportPlayBanner';
    banner.style.cssText = 'position:fixed;z-index:10020;top:10px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:14px;max-width:calc(100% - 24px);padding:10px 14px;border:1px solid rgba(255,190,92,.7);border-radius:12px;background:rgba(35,25,15,.97);color:#fff3dc;box-shadow:0 12px 36px rgba(0,0,0,.4);font:700 12px/1.35 system-ui,sans-serif';
    document.body.append(banner);
  }
  banner.replaceChildren();
  const label = document.createElement('span');
  label.textContent = (supportPlaySession.pending ? 'STAFF SESSION · JOINING AS ' : 'STAFF CONTROL · PLAYING AS ') + supportPlaySession.targetUsername;
  const countdown = document.createElement('span');
  countdown.style.cssText = 'font:800 11px/1 system-ui,sans-serif;white-space:nowrap;color:#ffd69a';
  const sessionId = supportPlaySession.sessionId;
  const updateCountdown = () => {
    if (!supportPlaySession || supportPlaySession.sessionId !== sessionId) {
      if (supportPlayCountdownTimer !== null) clearInterval(supportPlayCountdownTimer);
      supportPlayCountdownTimer = null;
      return;
    }
    countdown.textContent = formatSupportPlayTimeLeft(supportPlaySession.expiresAt);
    const expiry = Date.parse(supportPlaySession.expiresAt);
    if (Number.isFinite(expiry) && expiry <= Date.now()) {
      if (supportPlayCountdownTimer !== null) clearInterval(supportPlayCountdownTimer);
      supportPlayCountdownTimer = null;
      void finishAdminSupportPlay({message:'The 15-minute staff play session expired.'});
    }
  };
  updateCountdown();
  if (supportPlaySession) supportPlayCountdownTimer = setInterval(updateCountdown, 1000);
  const end = document.createElement('button');
  end.type = 'button';
  end.textContent = 'END SESSION';
  end.style.cssText = 'border:1px solid rgba(255,255,255,.25);border-radius:8px;padding:8px 10px;background:#8b4b22;color:white;font:800 10px system-ui;cursor:pointer';
  end.addEventListener('click',()=>void finishAdminSupportPlay({message:'Staff play session ended.'}));
  banner.append(label,countdown,end);
  banner.hidden = false;
}

async function finishAdminSupportPlay({message='Staff play session ended.'}={}) {
  const session = supportPlaySession;
  if (!session) return;
  if (supportPlayCountdownTimer !== null) {
    clearInterval(supportPlayCountdownTimer);
    supportPlayCountdownTimer = null;
  }
  supportPlaySession = null;
  try {
    if (portalAccountToken && session.sessionId) {
      await creatorApi('/api/admin/support/sessions/'+encodeURIComponent(session.sessionId)+'/revoke',{
        method:'POST',body:JSON.stringify({})
      });
    }
  } catch (error) {
    console.warn('Support play session revoke request failed:',error);
  }
  if (currentScene) leaveGame();
  else disconnectMultiplayer(false);
  if (session.originalAvatarSelections) avatarSelections = {...DEFAULT_AVATAR,...session.originalAvatarSelections};
  $('#supportPlayBanner')?.remove();
  updateAdminNavigation();
  if (portalAccountToken && isPortalAdmin()) {
    setView('admin');
    void loadAdminPanel();
  }
  showToast(message);
}

async function loadAdminSupportRequests(info) {
  const data = await creatorApi('/api/admin/support/requests');
  const requests = data.requests || [];
  const host = $('#adminSupportRequestsList');
  const panel = $('#adminSupportRequestsPanel');
  const heading = $('#adminSupportRequestsHeading');
  if (!host || !panel) return requests;
  panel.hidden = false;
  heading.textContent = info.isOwner ? 'ADMIN 2 support requests awaiting approval' : 'Your support access requests';
  host.replaceChildren();
  if (!requests.length) {
    const empty = document.createElement('p');
    empty.className = 'creator-muted';
    empty.textContent = info.isOwner ? 'No pending support requests.' : 'You have no support requests yet.';
    host.append(empty);
    return requests;
  }
  for (const request of requests) {
    const row = document.createElement('article');
    row.className = 'admin-account-row';
    const details = document.createElement('div');
    details.className = 'admin-account-details';
    const title = document.createElement('strong');
    title.textContent = request.targetUsername;
    const description = document.createElement('p');
    description.className = 'creator-muted';
    description.textContent = info.isOwner
      ? request.requesterUsername + ' requested access · ' + request.reason
      : request.reason;
    const status = document.createElement('span');
    status.className = 'admin-account-status';
    status.textContent = info.isOwner ? 'WAITING FOR OWNER' :
      request.status === 'pending' ? 'WAITING FOR OWNER' :
      request.accessActive ? 'APPROVED · 15 MINUTES' : 'EXPIRED OR REJECTED';
    details.append(title,description,status);
    row.append(details);
    if (info.isOwner) {
      const actions = document.createElement('div');
      actions.className = 'admin-account-actions';
      const decide = (label,decision,danger=false) => {
        const button=document.createElement('button');
        button.type='button';
        button.className=danger?'button button-danger':'button button-secondary';
        button.textContent=label;
        button.addEventListener('click',async()=>{
          button.disabled=true;
          try {
            await creatorApi('/api/admin/support/requests/'+encodeURIComponent(request.requestId)+'/decision',{
              method:'POST',body:JSON.stringify({decision})
            });
            showToast(decision==='approve'?'Support access approved for 15 minutes.':'Support request rejected.');
            await loadAdminPanel();
          } catch(error) {
            button.disabled=false;
            showToast(error.message||'Could not update support request.');
          }
        });
        actions.append(button);
      };
      decide('Approve', 'approve');
      decide('Reject', 'reject', true);
      row.append(actions);
    } else if (request.status === 'approved' && request.accessActive) {
      const open=document.createElement('button');
      open.type='button';
      open.className='button button-secondary';
      open.textContent='Open support view';
      open.addEventListener('click',()=>openAdminApprovedSupportView(request.requestId)
        .catch(error=>showToast(error.message||'Support access is unavailable.')));
      row.append(open);
    }
    host.append(row);
  }
  return requests;
}

function clearAdminPage() {
  const view = $('#adminView');
  if (view) {
    view.replaceChildren();
    view.hidden = true;
  }
  adminPageReady = false;
  adminPageWired = false;
  adminRoleInfo = null;
}

function mountAdminPage() {
  const view = $('#adminView');
  if (view.childElementCount) {
    adminPageReady = true;
    return;
  }
  view.innerHTML = `
    <div class="page-heading">
      <div>
        <p class="eyebrow">PORTAL CONTROL ROOM</p>
        <h1>Admin dashboard</h1>
        <p class="page-description" id="adminIdentity">Manage Portal accounts, moderation and Bytes.</p>
      </div>
      <button class="button button-quiet" id="refreshAdminButton" type="button">Refresh</button>
    </div>
    <section class="creator-panel admin-panel">
      <div class="admin-search-row">
        <input class="friends-input" id="adminSearchInput" type="search" maxlength="40" placeholder="Search usernames">
        <button class="button button-primary" id="adminSearchButton" type="button">Search accounts</button>
      </div>
      <p class="creator-muted" id="adminStatus" role="status" aria-live="polite">Loading admin permissions…</p>
      <div class="admin-account-list" id="adminAccountList"></div>
      <p class="admin-privacy-note">Private information is deliberately excluded. Play-as uses a temporary, audited multiplayer-only session; it never reveals passwords or email addresses or grants access to wallet and account controls.</p>
    </section>
    <section class="creator-panel admin-panel" id="adminSupportRequestsPanel" hidden>
      <h2 id="adminSupportRequestsHeading">Support access</h2>
      <p class="creator-muted">ADMIN 2 requests need OWNER approval. Approved access lasts up to 15 minutes and allows restricted game support. OWNER can open support views directly. Every play-as session is recorded and visibly marked.</p>
      <div class="admin-account-list" id="adminSupportRequestsList"></div>
    </section>
    <section class="creator-panel admin-panel" id="adminSupportViewPanel" hidden>
      <div class="page-heading">
        <h2>Account support view</h2>
        <button class="button button-quiet" id="closeAdminSupportViewButton" type="button">Close support view</button>
      </div>
      <div id="adminSupportViewContent" class="admin-account-list"></div>
    </section>
  `;
  adminPageReady = true;
  wireAdminPage();
}

function wireAdminPage() {
  if (adminPageWired) return;
  $('#refreshAdminButton').addEventListener('click', () => void loadAdminPanel());
  $('#closeAdminSupportViewButton').addEventListener('click', () => {
    $('#adminSupportViewPanel').hidden = true;
    $('#adminSupportViewContent').replaceChildren();
  });
  $('#adminSearchButton').addEventListener('click', () => void loadAdminPanel());
  $('#adminSearchInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); void loadAdminPanel(); }
  });
  adminPageWired = true;
}

function wireAdminGameControls() {
  $('#adminFlyToggle').addEventListener('click', () => {
    if (!isPortalAdmin()) return;
    adminFlyEnabled = !adminFlyEnabled;
    updateAdminNavigation();
    showToast(adminFlyEnabled ? 'Flight enabled. Use Space/Shift or the on-screen UP/DOWN buttons.' : 'Flight disabled.');
  });
  const bindFlightButton = (selector, setPressed) => {
    const button = $(selector);
    if (!button) return;
    const release = (event) => {
      if (event) event.preventDefault();
      setPressed(false);
    };
    button.addEventListener('pointerdown', (event) => {
      if (!adminFlyEnabled || !isPortalAdmin()) return;
      event.preventDefault();
      setPressed(true);
      try { button.setPointerCapture(event.pointerId); } catch {}
    });
    for (const eventName of ['pointerup','pointercancel','lostpointercapture','blur']) {
      button.addEventListener(eventName, release);
    }
    button.addEventListener('contextmenu', (event) => event.preventDefault());
  };
  bindFlightButton('#adminFlyUpButton', (pressed) => { adminFlyUpPressed = pressed; });
  bindFlightButton('#adminFlyDownButton', (pressed) => { adminFlyDownPressed = pressed; });
}

async function loadAdminPanel() {
  const view = $('#adminView');
  if (!portalAccountToken || !isPortalAdmin()) {
    clearAdminPage();
    showToast('Admin access is required.');
    setView('discover');
    return;
  }
  try {
    // The server checks the current session and role before any dashboard markup is created.
    const info = await creatorApi('/api/admin/me');
    if (!info || !['admin', 'owner'].includes(info.role)) {
      throw new Error('Admin access is required.');
    }
    if (activeView !== 'admin' || !isPortalAdmin()) return;
    adminRoleInfo = info;
    mountAdminPage();
    renderCatalog();
    view.hidden = false;
    const status = $('#adminStatus');
    const query = $('#adminSearchInput').value.trim();
    status.textContent = 'Loading accounts…';
    $('#adminIdentity').textContent = info.isOwner
      ? 'OWNER · Rank 1 · highest Portal rank. God mode, unlimited Bytes, account and rank management, and full control.'
      : 'ADMIN 2 · Rank 2 · second-highest rank. Can ban/unban players, reset player passwords and adjust Bytes. Flight is in the game controls; God mode, rank management and account deletion are OWNER-only.';
    const [data, supportRequests] = await Promise.all([
      creatorApi('/api/admin/accounts?q=' + encodeURIComponent(query)),
      loadAdminSupportRequests(info)
    ]);
    if (activeView !== 'admin' || !adminPageReady) return;
    renderAdminAccounts(data.accounts || [], Boolean(info.canManageAdmins && info.isOwner),
      Boolean(info.canDeleteAccounts && info.isOwner), Boolean(info.canManageBytes),
      Boolean(info.canResetPasswords), supportRequests, Boolean(info.isOwner));
    status.textContent = `Showing ${(data.accounts || []).length} account(s). Staff play is limited to the multiplayer game session, is visible to players, and expires after 15 minutes. Passwords and email addresses remain hidden.`;
  } catch (error) {
    clearAdminPage();
    updateAdminNavigation();
    setView('discover');
    showToast(error.message || 'Could not load the admin dashboard.');
  }
}

async function submitPublishRequest(event) {
  event.preventDefault();
  const status = $('#publishRequestStatus');
  const file = $('#publishProjectFile').files?.[0];
  if (!file) { status.textContent = 'Choose a project export first.'; return; }
  if (file.size > 1500000) { status.textContent = 'Project files must be 1.5 MB or smaller for this review form.'; return; }
  status.textContent = 'Reading project…';
  try {
    await accountRestorePromise;
    if (!portalAccountToken) throw new Error('Sign in to Portal before submitting a game.');
    const projectText = await file.text();
    let project;
    try { project = JSON.parse(projectText); }
    catch { throw new Error('This export is not valid JSON. Export a JSON-based .cpworld or Portal project file.'); }
    if (!project || typeof project !== 'object' || Array.isArray(project)) throw new Error('The project file must contain a JSON object.');
    const result = await creatorApi('/api/creator/publish-requests', {
      method: 'POST',
      body: JSON.stringify({
        title: $('#publishTitle').value.trim(),
        description: $('#publishDescription').value.trim(),
        project
      })
    });
    status.textContent = result.message || 'Request sent for review.';
    $('#publishRequestForm').reset();
    await loadCreatorDashboard();
  } catch (error) {
    status.textContent = error.message || 'Could not send publishing request.';
  }
}

function setView(view) {
  if (view === 'admin' && !isPortalAdmin()) { showToast('Admin access is required.'); view = 'discover'; }
  if (view === 'discover' || view === 'library') {
    activeCategory = 'All';
    document.querySelectorAll('[data-category]').forEach((chip) => chip.classList.toggle('selected', chip.dataset.category === 'All'));
  }
  activeView = view;
  if (view !== 'admin' && adminPageReady) clearAdminPage();
  const browse = view === 'discover' || view === 'library';
  browseView.hidden = !browse;
  marketplaceView.hidden = view !== 'marketplace';
  avatarView.hidden = view !== 'avatar';
  friendsView.hidden = view !== 'friends';
  serversView.hidden = view !== 'servers';
  $('#adminView').hidden = view !== 'admin' || !adminPageReady;
  $('#creatorView').hidden = view !== 'creator';
  playerView.hidden = true;
  $('.topbar').hidden = false;
  $('.mobile-nav').hidden = false;
  document.body.style.overflow = '';
  $('#sectionTitle').textContent = view === 'library' ? 'Your library' : view === 'creator' ? 'Creator dashboard' : 'Explore Portal locations';
  document.querySelectorAll('[data-view]').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
  if (view === 'discover' || view === 'library') void refreshPublishedCatalog();
  if (view === 'avatar') void avatarCreator?.open();
  if (view === 'friends') void loadSocialData();
  if (view === 'creator') {
    void loadCreatorDashboard();
    void avatarItemWorkshop?.refresh();
    void planetManagement?.refresh();
    void modelLibrary?.refresh();
  }
  if (view === 'admin') void loadAdminPanel();
  if (view === 'marketplace') void loadMarketplace();
  if (browse) renderCatalog();
}

function wireNavigation() {
  document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
  wireAdminGameControls();
  $('#refreshCreatorButton').addEventListener('click', () => {
    void loadCreatorDashboard();
    void avatarItemWorkshop?.refresh();
    void planetManagement?.refresh();
    void modelLibrary?.refresh();
  });
  window.addEventListener('keydown', (event) => {
    if (event.code === 'KeyF' && !playerView.hidden
      && isPortalAdmin()
      && !event.repeat && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
      event.preventDefault();
      adminFlyEnabled = !adminFlyEnabled;
      updateAdminNavigation();
      showToast(adminFlyEnabled ? 'Flight enabled. Space up, Shift down.' : 'Flight disabled.');
    }
  });
  $('#publishRequestForm').addEventListener('submit', submitPublishRequest);
  $('#experienceProductForm').addEventListener('submit', submitExperienceProduct);
  $('#eventScheduleForm').addEventListener('submit', submitPortalEvent);
  $('#refreshMarketplaceButton').addEventListener('click', loadMarketplace);
  $('#marketplaceSearch').addEventListener('input', () => { if (marketplaceSearchTimer) clearTimeout(marketplaceSearchTimer); marketplaceSearchTimer = setTimeout(loadMarketplace, 220); });
  $('#marketplaceGameFilter').addEventListener('change', loadMarketplace);
  $('#searchInput').addEventListener('input', renderCatalog);
  $('#browseFromLibraryButton').addEventListener('click', () => setView('discover'));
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
  if (!hud || !['sky-islands', 'portal-tag'].includes(currentGame?.mode)) return;
  const state = skyGameState;
  if (currentGame?.mode === 'portal-tag') {
    $('#skyStatOneLabel').textContent = 'STATUS'; $('#skyStatTwoLabel').textContent = 'TIME LEFT'; $('#skyStatThreeLabel').textContent = 'TAGS';
    $('#skyPhaseStatus').textContent = state?.phase === 'finished' ? 'FINISHED' : state?.phase === 'active' ? (state.taggedPlayerId === multiplayerPlayerId ? 'YOU ARE IT!' : (state.taggedPlayerName || 'CHASE!').toUpperCase()) : 'WAITING FOR PLAYERS';
    $('#skyAliveCount').textContent = `${state?.remainingSeconds ?? 150}s`;
    $('#skyStormStatus').textContent = String(state?.tagCount ?? 0);
    $('#openCacheButton').hidden = true; $('#buildBridgeButton').hidden = true;
    $('#placeBluePortalButton').hidden = false; $('#placeOrangePortalButton').hidden = false;
    let notice = 'Find another player to start. If you are IT, catch someone to pass the tag!';
    if (state?.phase === 'active') notice = state.taggedPlayerId === multiplayerPlayerId ? 'YOU ARE IT! Chase someone and touch them to pass the tag. Use the glowing portals to escape or cut them off!' : `${state.taggedPlayerName || 'Someone'} is IT — keep moving and use the portals to escape!`;
    if (state?.phase === 'finished') notice = state.taggedPlayerName ? `${state.taggedPlayerName} was still IT when time ran out!` : 'Round finished.';
    $('#skyNotice').textContent = notice;
    return;
  }
  $('#skyStatOneLabel').textContent = 'ROUND'; $('#skyStatTwoLabel').textContent = 'PLAYERS'; $('#skyStatThreeLabel').textContent = 'STORM';
  $('#openCacheButton').hidden = false; $('#buildBridgeButton').hidden = false;
  $('#placeBluePortalButton').hidden = true; $('#placeOrangePortalButton').hidden = true;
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

function applyPortalTagPortals(portalsByPlayer = {}) {
  portalTagLocalPortals = portalsByPlayer && typeof portalsByPlayer === 'object' ? portalsByPlayer : {};
  if (!currentScene) return;
  currentScene.portalVisuals = [];
  for (const [playerId,pair] of Object.entries(portalTagLocalPortals)) {
    for (const [color,portal] of Object.entries(pair || {})) {
      if (!portal) continue;
      const blue=color==='blue', main=blue?'#29aaff':'#ff8b32', glow=blue?'#9ce7ff':'#ffd0a1';
      const sideX=Math.cos(portal.yaw), sideZ=-Math.sin(portal.yaw);
      const add=(name,ox,oy,sx,sy,shade=main)=>currentScene.portalVisuals.push({name,color:shade,material:'metal',position:[portal.x+sideX*ox,portal.y+oy,portal.z+sideZ*ox],rotation:[0,portal.yaw,0],scale:[sx,sy,.24]});
      add(color+' portal top',0,1.62,2.8,.22,glow);
      add(color+' portal bottom',0,-1.62,2.8,.22,glow);
      add(color+' portal left',-1.3,0,.22,3.2);
      add(color+' portal right',1.3,0,.22,3.2);
      const destination=pair?.[blue?'orange':'blue'] || null;
      currentScene.portalVisuals.push({
        name:color+' portal field',color:blue?'#155b91':'#8c461c',material:'plastic',
        position:[portal.x,portal.y,portal.z],rotation:[0,portal.yaw,0],scale:[2.35,2.85,.24],
        portalSurface:true,portalId:String(playerId)+':'+color,
        portalSource:{x:portal.x,y:portal.y,z:portal.z,yaw:portal.yaw},
        portalTarget:destination?{x:destination.x,y:destination.y,z:destination.z,yaw:destination.yaw}:null
      });
    }
  }
}

function applySkySnapshot(gameState, players = []) {
  skyGameState = gameState || skyGameState;
  if (currentGame?.mode === 'portal-tag' && skyGameState?.portalsByPlayer) applyPortalTagPortals(skyGameState.portalsByPlayer);
  if (Array.isArray(players)) {
    for (const player of players) {
      if (!player?.playerId) continue;
      if (player.playerId === multiplayerPlayerId) {
        skyLocalAlive = player.alive !== false;
        skyBlocks = Math.max(0, Number(player.blocks) || 0);
      } else {
        if (!hasRenderablePlayerState(player)) continue;
        const existing = remotePlayers.get(player.playerId);
        remotePlayers.set(player.playerId, {
          ...existing, ...player,
          state: player.state,
          renderPosition: existing?.renderPosition || [...player.state.position],
          renderYaw: existing?.renderYaw ?? player.state.yaw ?? 0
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
  if (supportPlaySession && (status === 'Connection lost' || status === 'Connection error')) {
    void finishAdminSupportPlay({message:'The staff play session disconnected or expired.'});
  }
  if (status === 'Connection lost' || status === 'Connection error') {
    adminVoiceChat?.stop({ notify: false }); adminVoiceChat = null; adminVoicePlayers.clear();
    adminVoiceMicEnabled = false; adminVoiceMuted = false; adminVoiceStatus = 'Voice disconnected because the Portal server connection was lost.'; updateAdminVoiceUI();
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

function renderGamePlayerList() {
  const list = $('#gamePlayerList');
  if (!list) return;
  list.replaceChildren();
  const self = document.createElement('div');
  self.className = 'game-player-row';
  const selfName = document.createElement('strong');
  selfName.textContent = getPlayerDisplayName() + ' (you)';
  const selfStatus = document.createElement('span');
  selfStatus.textContent = multiplayerRoomCode ? 'In this server' : 'Playing locally';
  self.append(selfName, selfStatus);
  list.append(self);
  for (const player of remotePlayers.values()) {
    const row = document.createElement('div');
    row.className = 'game-player-row';
    const name = document.createElement('strong');
    name.textContent = player.name || 'Player';
    const state = document.createElement('span');
    const rank = player.adminRole === 'owner' ? 'OWNER' : player.adminRole === 'admin' ? 'ADMIN 2' : '';
    state.textContent = (player.alive === false ? 'Out' : 'In this server') +
      (rank ? ' · ' + rank : '') +
      (player.staffControlled ? ' · STAFF CONTROL by ' + player.staffOperatorName : '');
    row.append(name, state);
    list.append(row);
  }
  if (!multiplayerRoomCode) {
    const note = document.createElement('p');
    note.className = 'game-menu-empty';
    note.textContent = 'Join a public server or invite a friend to see other players here.';
    list.append(note);
  }
}

function appendGameChatMessage(message) {
  if (!message || typeof message.text !== 'string') return;
  gameChatMessages.push(message);
  if (gameChatMessages.length > 40) gameChatMessages.shift();
  const log = $('#gameChatLog');
  if (!log) return;
  const row = document.createElement('div');
  row.className = message.system ? 'game-chat-message game-chat-system-message' : 'game-chat-message';
  const name = document.createElement('strong');
  name.textContent = message.playerName || 'Player';
  const text = document.createElement('span');
  text.textContent = message.text;
  row.append(name, text);
  log.append(row);
  log.scrollTop = log.scrollHeight;
}

function renderGameChatHistory() {
  $('#gameChatLog').replaceChildren();
  const commandHint = $('#adminCommandHint');
  if (commandHint) commandHint.hidden = !isPortalAdmin();
  if (!gameChatMessages.length) {
    const empty = document.createElement('p');
    empty.className = 'game-menu-empty';
    empty.textContent = multiplayerRoomCode
      ? 'No messages yet. Say hello to your server.'
      : 'Chat is available after you join a public or private server.';
    $('#gameChatLog').append(empty);
  }
  for (const message of gameChatMessages) {
    const row = document.createElement('div');
    row.className = message.system ? 'game-chat-message game-chat-system-message' : 'game-chat-message';
    const name = document.createElement('strong'); name.textContent = message.playerName || 'Player';
    const text = document.createElement('span'); text.textContent = message.text || '';
    row.append(name, text);
    $('#gameChatLog').append(row);
  }
  $('#gameChatLog').scrollTop = $('#gameChatLog').scrollHeight;
}

function openGameMenu() {
  if (!currentScene) return;
  $('#gameChatOverlay').hidden = true;
  $('#gameMenuOverlay').hidden = false;
  renderGamePlayerList();
  $('#closeGameMenuButton').focus({ preventScroll: true });
}

function closeGameMenu() {
  $('#gameMenuOverlay').hidden = true;
  $('#gameMenuButton').focus({ preventScroll: true });
}

function openGameChat() {
  if (!currentScene) return;
  $('#gameMenuOverlay').hidden = true;
  $('#gameChatOverlay').hidden = false;
  renderGameChatHistory();
  $('#gameChatInput').focus({ preventScroll: true });
}

function closeGameChat() {
  $('#gameChatOverlay').hidden = true;
  $('#gameChatButton').focus({ preventScroll: true });
}

async function runAdminAccountChatCommand(rawText) {
  if (!isPortalAdmin()) throw new Error('Admin access is required.');
  const parts = String(rawText).trim().slice(1).split(/\s+/);
  const command = String(parts.shift() || '').toLowerCase();
  const username = String(parts.shift() || '');
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
    throw new Error('Enter the exact Portal username (3–20 letters, numbers or underscores).');
  }

  const data = await creatorApi('/api/admin/accounts?q=' + encodeURIComponent(username));
  const account = (data.accounts || []).find((item) => String(item.username).toLowerCase() === username.toLowerCase());
  if (!account) throw new Error('That player account was not found or is protected from your rank.');

  if (command === 'account') {
    appendGameChatMessage({
      playerName: 'Portal Commands',
      text: account.username + ' · ' + (account.role === 'admin' ? 'ADMIN 2' : 'PLAYER') +
        ' · ' + (account.banned ? 'BANNED' : 'ACTIVE') +
        ' · ' + Number(account.balance || 0).toLocaleString() + ' B',
      system: true
    });
    return;
  }

  const action = command === 'setbytes' ? 'bytes' : command;
  let body = {};
  if (action === 'ban') {
    const reason = parts.join(' ').trim();
    if (!reason) throw new Error('Usage: /ban username reason');
    body = { reason };
  } else if (action === 'unban') {
    body = {};
  } else if (action === 'bytes') {
    const amount = String(parts[0] || '');
    if (!/^[0-9]+$/.test(amount) || !Number.isSafeInteger(Number(amount)) || parts.length !== 1) {
      throw new Error('Usage: /bytes username amount — amount must be a whole number of 0 or more.');
    }
    body = { balance: Number(amount) };
  } else if (action === 'password') {
    if (parts.length) throw new Error('For safety, use /password username and enter the new password in the private prompt.');
    const password = window.prompt('New password for ' + account.username + ' (10–128 characters). This is sent securely and is not posted in chat:');
    if (password === null) return;
    if (password.length < 10 || password.length > 128) throw new Error('Password must be 10–128 characters.');
    if (!window.confirm('Reset ' + account.username + '’s password and sign them out of all devices?')) return;
    body = { password };
  } else {
    throw new Error('Unknown account command.');
  }

  const result = await creatorApi('/api/admin/accounts/' + encodeURIComponent(account.id) + '/' + action, {
    method: 'POST',
    body: JSON.stringify(body)
  });
  const resultText = result.message || (action + ' completed for ' + account.username + '.');
  appendGameChatMessage({ playerName: 'Portal Commands', text: resultText, system: true });
  showToast(resultText);
  if (activeView === 'admin') await loadAdminPanel();
}

function sendGameChatMessage(event) {
  event.preventDefault();
  const field = $('#gameChatInput');
  const message = field.value.trim();
  if (!message) return;
  if (!multiplayerClient?.connected || !multiplayerRoomCode) {
    showToast('Join a server before using server chat.');
    return;
  }
  if (isPortalAdmin() && /^\/(?:ban|unban|bytes|setbytes|password|account)\b/i.test(message)) {
    field.value = '';
    runAdminAccountChatCommand(message).catch((error) => showToast(error.message || 'Admin command failed.'));
    return;
  }
  try {
    multiplayerClient.sendChat(message);
    field.value = '';
  } catch (error) {
    showToast(error.message || 'Chat is unavailable.');
  }
}

function wireGameMenu() {
  $('#gameMenuButton').addEventListener('click', openGameMenu);
  $('#gameChatButton').addEventListener('click', openGameChat);
  $('#closeGameMenuButton').addEventListener('click', closeGameMenu);
  $('#closeGameChatButton').addEventListener('click', closeGameChat);
  $('#invitePlayersButton').addEventListener('click', () => {
    closeGameMenu();
    openFriendsDialog();
  });
  $('#waveEmoteButton').addEventListener('click', () => {
    if (!currentPlayer) return;
    currentPlayer.emote = 'wave';
    currentPlayer.emoteUntil = performance.now() + 1500;
    closeGameMenu();
  });
  $('#gameMenuOverlay').addEventListener('click', (event) => {
    if (event.target === $('#gameMenuOverlay')) closeGameMenu();
  });
  $('#gameChatOverlay').addEventListener('click', (event) => {
    if (event.target === $('#gameChatOverlay')) closeGameChat();
  });
  $('#gameChatForm').addEventListener('submit', sendGameChatMessage);
  $('#resetCharacterButton').addEventListener('click', () => {
    resetGame();
    if (skyLocalAlive) closeGameMenu();
  });
  $('#leaveExperienceButton').addEventListener('click', () => {
    closeGameMenu();
    leaveGame();
  });
}

function renderRoomPlayers() {
  const container = $('#roomPlayers');
  container.replaceChildren();
  const selfName = getPlayerDisplayName();
  const entries = [{ name: `${selfName} (you)${skyLocalAlive ? '' : ' · out'}`, colorIndex: 0, alive: skyLocalAlive }, ...remotePlayers.values()];
  for (const player of entries) {
    const chip = document.createElement('span');
    chip.className = 'room-player-chip';
    const dot = document.createElement('span');
    dot.className = 'room-player-dot';
    dot.style.background = ['#9b80ff','#55c8e8','#f08b9a','#e8b34f','#68c99a','#7f9cff'][player.colorIndex % 6] || '#9b80ff';
    const name = document.createElement('span');
    name.textContent = `${player.name}${player.alive === false ? ' · out' : ''}${player.staffControlled ? ' · STAFF' : ''}`;
    chip.append(dot, name);
    container.append(chip);
  }
  renderGamePlayerList();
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

async function handleMultiplayerMessage(message) {
  if (message.type === 'support_session_taken_over') {
    showToast(message.message || 'Portal staff took over this game session.');
    if (currentGame) leaveGame();
    return;
  }
  if (message.type === 'support_takeover_ready') {
    try {
      const game = catalog.find((entry) => entry.id === message.gameId);
      if (!game) throw new Error('The player’s current game is no longer in the Portal catalogue.');
      const scene = await loadGameScene(game);
      if (!supportPlaySession) return;
      supportPlaySession.pending = false;
      remotePlayers.clear();
      currentExperienceInventory = [];
      startGame(scene,game.title,game.creator || 'Portal creator',game.id,game.mode || '', { connectedUniverse: isPortalConnectedWorldLocation(game.id), activeRegionId: game.id });
      await handleMultiplayerMessage({...message,type:'room_joined'});
      renderSupportPlayBanner();
      showToast('Now controlling ' + supportPlaySession.targetUsername + ' in their active game.');
    } catch (error) {
      await finishAdminSupportPlay({message:error.message || 'Could not load the player’s active game.'});
    }
    return;
  }
  if (message.type === 'player_support_status') {
    if (message.player?.playerId && message.player.playerId !== multiplayerPlayerId) {
      const player = message.player;
      const previous = remotePlayers.get(player.playerId);
      remotePlayers.set(player.playerId,{
        ...previous,...player,
        state:player.state,
        renderPosition:previous?.renderPosition || (player.state?.position ? [...player.state.position] : null),
        renderYaw:previous?.renderYaw ?? player.state?.yaw ?? 0
      });
      renderRoomPlayers();
    }
    return;
  }
  if (message.type === 'voice_signal') { void adminVoiceChat?.handleSignal(message.fromPlayerId, message.signal); return; }
  if (message.type === 'chat_message') {
    appendGameChatMessage(message.message);
    return;
  }
  if (message.type === 'admin_command_result') {
    if (typeof message.flyEnabled === 'boolean') {
      adminFlyEnabled = message.flyEnabled;
      updateAdminNavigation();
    }
    if (typeof message.godEnabled === 'boolean') {
      adminImmortalEnabled = message.godEnabled;
      updateAdminNavigation();
    }
    appendGameChatMessage({ playerName: 'Portal Commands', text: message.message || 'Command completed.', system: true });
    showToast(message.message || 'Command completed.');
    return;
  }
  if (message.type === 'admin_kicked') {
    showToast(message.message || 'You were removed from this server by an administrator.');
    leaveGame();
    return;
  }
  if (message.type === 'chat_rejected') {
    showToast(message.message || 'That chat message could not be sent.');
    return;
  }
  if (message.type === 'error' && supportPlaySession?.pending) {
    await finishAdminSupportPlay({message:message.message || 'The player is not currently in a game.'});
    return;
  }
  if (message.type === 'error') {
    setFriendsStatus(message.message || 'Multiplayer error.');
    showToast(message.message || 'Multiplayer error.');
    return;
  }
  if (message.type === 'room_created' || message.type === 'room_joined') {
    multiplayerRoomCode = message.roomCode;
    currentSpawnIndex = Math.max(0, Number(message.spawnIndex) || 0);
    const preserveWorldPosition = preserveConnectedPositionOnRoomJoin && Boolean(currentGame?.connectedUniverse && connectedWorldState);
    preserveConnectedPositionOnRoomJoin = false;
    if (currentScene) {
      if (!preserveWorldPosition) currentPlayer = createPlayer(currentScene, currentSpawnIndex);
      currentPlayer.avatar = { ...avatarSelections };
      const ownPlayer = (message.players || []).find((player) => player.playerId === message.playerId);
      if (!preserveWorldPosition && ownPlayer?.state) {
        currentPlayer.position = [...ownPlayer.state.position];
        currentPlayer.yaw = Number(ownPlayer.state.yaw) || 0;
        currentPlayer.pitch = Number(ownPlayer.state.pitch) || 0;
        currentPlayer.facingYaw = Number.isFinite(ownPlayer.state.facingYaw) ? ownPlayer.state.facingYaw : currentPlayer.yaw;
        currentPlayer.walkPhase = Number(ownPlayer.state.walkPhase) || 0;
        currentPlayer.grounded = ownPlayer.state.grounded !== false;
      }
    }
    multiplayerPlayerId = message.playerId;
    // The destination room has acknowledged the handoff; resume movement only now.
    gamePaused = false;
    previousFrame = 0;
    remotePlayers.clear(); adminVoicePlayers.clear();
    for (const player of message.players || []) {
      if (player.playerId && player.playerId !== multiplayerPlayerId) adminVoicePlayers.set(player.playerId, player);
      if (player.playerId !== multiplayerPlayerId && hasRenderablePlayerState(player)) {
        remotePlayers.set(player.playerId, {
          ...player, state: player.state, renderPosition: [...player.state.position], renderYaw: player.state.yaw ?? 0
        });
      } else if (player.playerId === multiplayerPlayerId) {
        skyLocalAlive = player.alive !== false; skyBlocks = Number(player.blocks) || 0;
        adminImmortalEnabled = Boolean(player.immortal);
      }
    }
    applySkySnapshot(message.gameState, message.players || []);
    updateAdminNavigation();
    if (Array.isArray(message.chatHistory)) gameChatMessages.splice(0, gameChatMessages.length, ...message.chatHistory.slice(-40));
    else gameChatMessages.length = 0;
    renderGameChatHistory();
    updateRoomDisplay(); startAdminVoiceForRoom([...adminVoicePlayers.values()]);
    setFriendsStatus(currentGame?.id === ADMIN_VOICE_GAME_ID ? 'Joined the private Admin Lounge. Enable your microphone to speak.' : (message.type === 'room_created' ? 'Room created! Share the invite link with your friend.' : 'Joined the room! You can see each other in the game.'));
    showToast(message.type === 'room_created' ? `Room ${multiplayerRoomCode} created.` : `Joined room ${multiplayerRoomCode}.`);
    window.dispatchEvent(new Event('portal:world-session-ready'));
    if (supportPlaySession?.pending) {
      supportPlaySession.pending = false;
      renderSupportPlayBanner();
      showToast('Now playing as ' + supportPlaySession.targetUsername + ' in ' + (currentGame?.title || 'this game') + '.');
    }
    return;
  }
  if (message.type === 'player_joined') {
    if (message.player?.playerId) adminVoicePlayers.set(message.player.playerId,message.player);
    if (message.player?.playerId && hasRenderablePlayerState(message.player)) remotePlayers.set(message.player.playerId, {
      ...message.player, state: message.player.state,
      renderPosition: [...message.player.state.position], renderYaw: message.player.state.yaw ?? 0
    });
    renderRoomPlayers(); updateRoomDisplay();
    showToast(`${message.player?.name || 'A friend'} joined the game.`);
    return;
  }
  if (message.type === 'player_permissions') {
    const player = message.player;
    if (!player?.playerId) return;
    if (player.playerId === multiplayerPlayerId) {
      adminImmortalEnabled = Boolean(player.immortal);
      updateAdminNavigation();
    } else {
      const existing = remotePlayers.get(player.playerId) || {};
      remotePlayers.set(player.playerId, { ...existing, ...player });
      renderGamePlayerList();
    }
    return;
  }
  if (message.type === 'player_state') {
    const player = message.player;
    if (!player?.playerId || player.playerId === multiplayerPlayerId || !hasRenderablePlayerState(player)) return;
    const existing = remotePlayers.get(player.playerId);
    remotePlayers.set(player.playerId, {
      ...existing, ...player,
      renderPosition: existing?.renderPosition || [...(player.state?.position || [0, .9, 0])],
      renderYaw: existing?.renderYaw ?? player.state?.yaw ?? 0
    });
    return;
  }
  if (message.type === 'tag_portals') { applyPortalTagPortals(message.portalsByPlayer || {}); if (message.placedBy === multiplayerPlayerId) showToast(String(message.color).toUpperCase() + ' PORTAL PLACED'); return; }
  if (message.type === 'tag_state' || message.type === 'tag_timer' || message.type === 'tag_passed') {
    applySkySnapshot(message.gameState, []); renderSkyHud();
    if (message.type === 'tag_passed') showToast(message.taggedPlayerId === multiplayerPlayerId ? 'YOU ARE IT! Tag someone!' : `${message.taggedPlayerName} is IT!`);
    return;
  }
  if (message.type === 'tag_finished') { applySkySnapshot(message.gameState, []); renderSkyHud(); showToast(message.taggedPlayerName ? `${message.taggedPlayerName} finished as IT.` : 'Portal Tag round finished.'); return; }
  if (message.type === 'tag_state' || message.type === 'tag_timer' || message.type === 'tag_passed') {
    applySkySnapshot(message.gameState, []); renderSkyHud();
    if (message.type === 'tag_passed') showToast(message.taggedPlayerId === multiplayerPlayerId ? 'YOU ARE IT! Tag someone!' : `${message.taggedPlayerName} is IT!`);
    return;
  }
  if (message.type === 'tag_finished') { applySkySnapshot(message.gameState, []); renderSkyHud(); showToast(message.taggedPlayerName ? `${message.taggedPlayerName} finished as IT.` : 'Portal Tag round finished.'); return; }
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
    adminVoicePlayers.delete(message.playerId); adminVoiceChat?.removePeer(message.playerId);
    remotePlayers.delete(message.playerId);
    renderRoomPlayers(); updateRoomDisplay();
    showToast('A player left the room.');
  }
  if (message.type === 'left_room') {
    adminVoiceChat?.stop({ notify: false }); adminVoiceChat = null; adminVoicePlayers.clear(); adminVoiceMicEnabled = false; adminVoiceMuted = false;
    adminVoiceStatus = 'You left the lounge server.'; updateAdminVoiceUI();
    multiplayerRoomCode = ''; multiplayerPlayerId = ''; remotePlayers.clear();
    updateRoomDisplay();
  }
}

function disconnectMultiplayer(showStatus = true) {
  adminVoiceChat?.stop({ notify: false }); adminVoiceChat = null; adminVoicePlayers.clear(); adminVoiceMicEnabled = false; adminVoiceMuted = false;
  adminVoiceStatus = 'Join the lounge server to connect voice.'; updateAdminVoiceUI();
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
  syncPlayerNameField();
  $('#friendsModal').hidden = false;
  if (portalAccount) $('#createRoomButton').focus({ preventScroll: true });
  else $('#playerNickname').focus({ preventScroll: true });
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
  multiplayerClient = new PortalMultiplayer({ onMessage: handleMultiplayerMessage, onStatus: handleNetworkStatus, getAuthToken: () => portalAccountToken });
  try {
    await accountRestorePromise;
    setFriendsStatus('Connecting to the Portal server…');
    await multiplayerClient.createRoom(getPlayerDisplayName(), getMultiplayerRoomGameId(currentGame.id));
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
  multiplayerClient = new PortalMultiplayer({ onMessage: handleMultiplayerMessage, onStatus: handleNetworkStatus, getAuthToken: () => portalAccountToken });
  try {
    await accountRestorePromise;
    setFriendsStatus('Connecting to your friend’s room…');
    await multiplayerClient.joinRoom(code, getPlayerDisplayName(), getMultiplayerRoomGameId(currentGame.id));
  } catch (error) {
    setFriendsStatus(error.message);
  }
}

function wireFriends() {
  try {
    const savedNickname = localStorage.getItem('portal-player-nickname');
    if (savedNickname) $('#playerNickname').value = savedNickname.slice(0, 18);
  } catch { /* local storage may be unavailable in private browsing */ }
  syncPlayerNameField();
  $('#playerNickname').addEventListener('change', () => {
    if (portalAccount) { syncPlayerNameField(); return; }
    try { localStorage.setItem('portal-player-nickname', $('#playerNickname').value.trim().slice(0, 18)); } catch { /* optional preference */ }
  });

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

function updateAdminVoiceUI() {
  const hud=$('#adminVoiceHud');if(!hud)return;
  const visible=currentGame?.id===ADMIN_VOICE_GAME_ID&&isPortalAdmin();hud.hidden=!visible;if(!visible)return;
  $('#adminVoiceStatus').textContent=adminVoiceStatus;
  const enable=$('#adminVoiceEnableButton'),mute=$('#adminVoiceMuteButton'),leave=$('#adminVoiceLeaveButton'),speaker=$('#adminVoiceSpeakerButton');
  enable.textContent=adminVoiceMicEnabled?(adminVoiceMuted?'Microphone muted':'Microphone on'):'Join voice + enable mic';
  enable.disabled=!multiplayerClient?.connected||!multiplayerRoomCode||adminVoiceMicEnabled;
  mute.textContent=adminVoiceMuted?'Unmute mic':'Mute mic';mute.disabled=!adminVoiceMicEnabled;
  speaker.disabled=!adminVoiceChat?.active;
  leave.disabled=!adminVoiceChat?.active;
}
function startAdminVoiceForRoom() {
  if(currentGame?.id!==ADMIN_VOICE_GAME_ID||!isPortalAdmin()||!multiplayerClient?.connected||!multiplayerRoomCode||!multiplayerPlayerId){
    adminVoiceStatus='Join the Admin Lounge server to use voice.';
  } else {
    adminVoiceStatus='Voice is off. Join voice when ready. Audio uses an encrypted relay connection.';
  }
  updateAdminVoiceUI();
}
async function enableAdminVoice() {
  if(!isPortalAdmin()||currentGame?.id!==ADMIN_VOICE_GAME_ID)return;
  if(!multiplayerClient?.connected||!multiplayerRoomCode||!multiplayerPlayerId){
    adminVoiceStatus='Connect to the Admin Lounge server before joining voice.';updateAdminVoiceUI();return;
  }
  if(!adminVoiceChat)adminVoiceChat=new PortalVoiceChat({
    client:multiplayerClient,
    getIceServers:async()=>{
      if(!portalAccountToken)throw new Error('Sign in to Portal before joining voice.');
      const response=await fetch('/api/voice/ice-servers',{method:'POST',headers:{Authorization:'Bearer '+portalAccountToken},cache:'no-store'});
      const payload=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(payload.error||'Could not load voice relay credentials.');
      return payload.iceServers;
    },
    onStatus:(status)=>{adminVoiceStatus=status;updateAdminVoiceUI();},
    onMicState:({enabled,muted})=>{adminVoiceMicEnabled=Boolean(enabled);adminVoiceMuted=Boolean(muted);updateAdminVoiceUI();}
  });
  try {
    await adminVoiceChat.enableMicrophone();
    await adminVoiceChat.start(multiplayerPlayerId,[...adminVoicePlayers.values()]);
    adminVoiceStatus='You joined voice. Your mic is on; use Mute mic to silence it.';
    showToast('Connected to Admin Lounge voice.');
  } catch(error) {
    adminVoiceChat.stop({notify:false});
    adminVoiceChat=null;adminVoiceMicEnabled=false;adminVoiceMuted=false;
    adminVoiceStatus=error?.message||'Could not join voice.';
  }
  updateAdminVoiceUI();
}
function toggleAdminVoiceMute() {
  if(!adminVoiceChat||!adminVoiceMicEnabled)return;
  adminVoiceChat.setMuted(!adminVoiceMuted);
  adminVoiceStatus=adminVoiceMuted?'Microphone muted. You can still hear other admins.':'Microphone on.';updateAdminVoiceUI();
}
function leaveAdminVoice() {
  if(!adminVoiceChat?.active)return;
  adminVoiceChat.stop({notify:true});adminVoiceStatus='Voice disconnected. You are still in the Admin Lounge.';updateAdminVoiceUI();
}
function wirePlayerButtons() {
  wireGameMenu();
  $('#adminVoiceEnableButton').addEventListener('click',()=>void enableAdminVoice());
  $('#adminVoiceMuteButton').addEventListener('click',toggleAdminVoiceMute);
  $('#adminVoiceSpeakerButton').addEventListener('click',()=>void adminVoiceChat?.resumeAudioOutput());
  $('#adminVoiceLeaveButton').addEventListener('click',leaveAdminVoice);
  $('#cameraZoomIn').addEventListener('click', () => zoomCamera(-1.1));
  $('#cameraZoomOut').addEventListener('click', () => zoomCamera(1.1));
  const phoneMotionButton = $('#phoneMotionButton');
  if (phoneMotionButton) {
    phoneMotionButton.hidden = typeof window.DeviceOrientationEvent === 'undefined';
    phoneMotionButton.addEventListener('click', () => void togglePhoneMotionLook());
    updatePhoneMotionButton();
  }
  $('#openCacheButton').addEventListener('click', () => {
    if (!multiplayerClient?.connected) { showToast('Join an online Sky Islands room first.'); return; }
    try { multiplayerClient.openNearestCache(); } catch (error) { showToast(error.message); }
  });
  $('#placeBluePortalButton').addEventListener('click', () => { multiplayerClient?.placeTagPortal('blue'); });
  $('#placeOrangePortalButton').addEventListener('click', () => { multiplayerClient?.placeTagPortal('orange'); });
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
  $('#helpButton').addEventListener('click', () => showToast(currentGame?.mode === 'portal-tag'
    ? (matchMedia('(pointer:coarse)').matches ? 'Move with the left joystick, swipe the right side to look, and tap BLUE PORTAL or ORANGE PORTAL in the top-right HUD to place or move your portals. Pinch or use +/− to adjust your view.' : 'Move with WASD, click the game to lock your mouse, then move the mouse to look. Press Esc to unlock. Press Q for blue or E for orange to place or move your portals. Scroll or use +/− to adjust your view.')
    : currentGame?.mode === 'sky-islands'
      ? (matchMedia('(pointer:coarse)').matches ? 'Use the left joystick to move, swipe the right side to orbit the camera, and pinch or use +/− to zoom all the way into first-person. Tap Jump. Open Cache and Build Step are in the game HUD.' : 'WASD move, Space jumps, E opens a nearby cache, Q builds a cloud step. Right-drag to orbit; scroll or use +/− to zoom all the way into first-person.')
      : (matchMedia('(pointer:coarse)').matches ? 'Move with the left joystick. Swipe the right side to orbit the camera. Pinch or use +/− to zoom all the way into first-person. Tap JUMP to jump.' : 'Move with WASD or arrow keys. Space jumps. Hold right mouse and drag to orbit the camera; use the scroll wheel or +/− to zoom all the way into first-person.')));
}

function wireKeyboard() {
  window.addEventListener('keydown', (event) => {
    if (playerView.hidden) return;
    if (event.code === 'Escape' && document.pointerLockElement === canvas) {
      if (currentGame?.mode === 'portal-tag') {
        event.preventDefault();
        document.exitPointerLock?.();
      }
      // Browsers reserve Escape to release Pointer Lock in all other games too.
      // Leave the key unhandled here so it does not also open the game menu.
      return;
    }
    if (event.target?.matches?.('input, textarea, select')) {
      if (event.code === 'Escape' && !$('#gameMenuOverlay').hidden) { event.preventDefault(); closeGameMenu(); }
      return;
    }
    if (['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.code)) event.preventDefault();
    if ((currentGame?.mode === 'planet' || currentVehicle) && event.code === 'KeyE') { event.preventDefault(); togglePortalVehicle(); return; }
    if (currentGame?.mode === 'planet' && event.code === 'KeyL') {
      event.preventDefault();
      if (!currentVehicle?.lightSpeed) { showToast('Board the Pulse Courier to use lightspeed.'); return; }
      $('#worldGateButton')?.click();
      return;
    }
    if (currentGame?.mode === 'portal-tag' && multiplayerRoomCode && ['KeyQ','KeyE'].includes(event.code)) { event.preventDefault(); try { multiplayerClient?.placeTagPortal(event.code === 'KeyQ' ? 'blue' : 'orange'); } catch (error) { showToast(error.message); } return; }
    if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode && event.code === 'KeyE') { event.preventDefault(); try { multiplayerClient?.openNearestCache(); } catch (error) { showToast(error.message); } return; }
    if (currentGame?.mode === 'sky-islands' && multiplayerRoomCode && event.code === 'KeyQ') { event.preventDefault(); try { multiplayerClient?.buildBridgeBlock(); } catch (error) { showToast(error.message); } return; }
    keys.add(event.code);
    if (event.code === 'Escape') {
      event.preventDefault();
      if (!$('#gameChatOverlay').hidden) closeGameChat();
      else if ($('#gameMenuOverlay').hidden) openGameMenu();
      else closeGameMenu();
      return;
    }
    if (event.code === 'Equal' || event.code === 'NumpadAdd') { event.preventDefault(); zoomCamera(-0.9); }
    if (event.code === 'Minus' || event.code === 'NumpadSubtract') { event.preventDefault(); zoomCamera(0.9); }
  });
  window.addEventListener('keyup', (event) => keys.delete(event.code));
  window.addEventListener('blur', () => {
    keys.clear();
    input.moveX = input.moveZ = input.lookX = input.lookY = 0;
    input.jump = false;
    clearTouchInputState();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    keys.clear();
    input.moveX = input.moveZ = input.lookX = input.lookY = 0;
    input.jump = false;
    clearTouchInputState();
  });
}

function clearTouchInputState() {
  joystickPointer = null;
  lookPointer = null;
  joystickMoveX = joystickMoveZ = 0;
  touchJumpPressed = false;
  cameraPointers.clear();
  lastLook = null;
  lastPinchDistance = 0;
  adminFlyUpPressed = false;
  adminFlyDownPressed = false;
  resetJoystickVisual();
}
function resetJoystickVisual() { $('#joystickKnob').style.transform = 'translate(0px,0px)'; }
function setJoystick(event) {
  const zone = $('#joystickZone');
  const base = zone.querySelector('.joystick-base');
  const knob = $('#joystickKnob');
  const rect = base.getBoundingClientRect();
  const centerX = rect.left + rect.width * 0.5;
  const centerY = rect.top + rect.height * 0.5;
  const dx = event.clientX - centerX, dy = event.clientY - centerY;
  const max = Math.max(1, (Math.min(base.clientWidth, base.clientHeight) - Math.max(knob.offsetWidth, knob.offsetHeight)) / 2);
  const length = Math.hypot(dx, dy), factor = length > max ? max / length : 1;
  const nx = dx * factor, ny = dy * factor;
  joystickMoveX = nx / max;
  joystickMoveZ = -ny / max;
  knob.style.transform = `translate(${nx}px,${ny}px)`;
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
  canvas.addEventListener('click', (event) => {
    if (event.button !== 0 || !canLockGameMouse() || document.pointerLockElement === canvas) return;
    const portalTag = currentGame?.mode === 'portal-tag';
    if (!portalTag && !isNonPortalFirstPerson()) return;
    requestGameMouseLock();
  });
  document.addEventListener('pointerlockchange', () => {
    pointerLockRequestPending = false;
    const locked = document.pointerLockElement === canvas;
    $('#cameraCrosshair').hidden = !locked;
    $('#gameStage').classList.toggle('camera-pointer-locked', locked);
    if (locked && currentGame?.mode !== 'portal-tag' && !isNonPortalFirstPerson()) {
      document.exitPointerLock?.();
      return;
    }
    if (!locked) {
      cameraPointers.clear();
      lookPointer = null;
      lastLook = null;
      lastPinchDistance = 0;
    }
  });
  document.addEventListener('pointerlockerror', () => {
    pointerLockRequestPending = false;
    if (currentGame?.mode === 'portal-tag' || isNonPortalFirstPerson()) {
      showToast('Click the game to lock the mouse. Zoom back out to release it.');
    }
  });
  document.addEventListener('mousemove', (event) => {
    if (!currentGame || document.pointerLockElement !== canvas) return;
    if (currentGame.mode !== 'portal-tag' && !isNonPortalFirstPerson()) return;
    input.lookX += (event.movementX || 0) * .40;
    input.lookY += (event.movementY || 0) * .40;
  });
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    zoomCamera(event.deltaY * .012);
  }, { passive: false });

  canvas.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.touch-controls, .sky-mode-hud, .camera-zoom-controls')) return;
    if (currentGame?.mode === 'portal-tag' && event.pointerType === 'mouse') return;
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
      if (lastPinchDistance > 0) zoomCamera((lastPinchDistance - distance) * .035);
      lastPinchDistance = distance;
      return;
    }
    if (event.pointerId !== lookPointer || !lastLook) return;
    const dx = event.clientX - lastLook.x;
    const dy = event.clientY - lastLook.y;
    input.lookX += dx * .40;
    input.lookY += dy * .40;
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

portalVR = new PortalVR({
  button: $('#portalVrButton'),
  getRenderer: () => renderer,
  getPlayer: () => currentPlayer,
  onFrame: (timestamp, xrFrame, controls) => frame(timestamp, xrFrame, controls),
  onEnter: () => {
    stopPhoneMotionLook(true);
    stopGameLoop();
    document.body.classList.add('portal-vr-active');
    renderer?.setCameraMode(true);
  },
  onExit: () => {
    document.body.classList.remove('portal-vr-active');
    if (currentScene && !playerView.hidden) {
      previousFrame = 0;
      animationId = requestAnimationFrame(frame);
    }
  },
  onStatus: (message) => {
    if (message) showToast(message);
  }
});

wireNavigation();
wireAccount();
wirePlayerButtons();
wireKeyboard();
wireTouchAndLook();
wireFriends();
wireSocial();
wireInstall();
$('#playDemo')?.addEventListener('click', () => startGame(makeDemoScene(), 'Portal First World', 'Portal Team'));

window.PortalExperienceBridge = Object.freeze({
  getSnapshot: () => ({
    games: catalog.filter((game) => !game.adminOnly || isPortalAdmin()),
    recentIds: [...gameLibrary.recentlyPlayed],
    favorites: [...gameLibrary.favorites],
    username: portalAccount?.username || '',
    isAdmin: isPortalAdmin(),
    currentGameId: currentGame?.id || '',
    currentGameTitle: currentGame?.title || '',
    playerPosition: Array.isArray(currentPlayer?.position) ? [...currentPlayer.position] : null,
    vehicle: currentVehicle ? { id: currentVehicle.id, lightSpeed: currentVehicle.lightSpeed } : null
  }),
  launchWorld: (gameId) => {
    const game = catalog.find((entry) => entry.id === gameId);
    if (!game) {
      showToast('That Portal location is no longer available.');
      return Promise.resolve(false);
    }
    return playGame(game, { travelSession: Boolean(currentGame?.id && !playerView.hidden) });
  },
  prefetchLocationScenes: (locationIds) => prefetchLocationScenes(locationIds),
  travelToPlanet: async (planetId, method = 'teleport') => {
    await accountRestorePromise;
    if (!portalAccountToken || !portalAccount) throw new Error('Sign in before travelling to another planet.');
    if (planetTravelBusy) throw new Error('A Portal travel request is already in progress.');
    if (method === 'lightspeed' && !currentVehicle?.lightSpeed) throw new Error('Board the Pulse Courier to make a lightspeed jump.');
    planetTravelBusy = true;
    try {
      const destination = catalog.find((entry) => entry.planetId === planetId && entry.mode === 'planet');
      if (!destination) throw new Error('The destination is not in the current Portal Atlas.');
      if (currentGame?.id) await savePlayerLocation(true);
      if (method === 'lightspeed') {
        showToast('Pulse Courier FTL drive engaged. Plotting Starway coordinates for ' + destination.title + '…');
        await new Promise((resolve) => window.setTimeout(resolve, 2400));
      }
      const response = await fetch('/api/universe/travel', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + portalAccountToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ planetId, method }),
        cache: 'no-store'
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Portal could not complete this journey.');
      showToast(method === 'lightspeed' ? 'LIGHTSPEED ENGAGED · Plotting ' + destination.title : 'Teleporting to ' + destination.title);
      await playGame(destination, { travelSession: Boolean(currentGame?.id && !playerView.hidden), locationSaved: true });
      return data;
    } finally {
      planetTravelBusy = false;
    }
  },
  navigate: (view) => {
    if (['discover', 'library', 'avatar', 'friends', 'creator', 'marketplace'].includes(view)) setView(view);
  },
  openAccount: () => openAccountDialog(),
  rsvpEvent: async (eventId) => {
    await accountRestorePromise;
    if (!portalAccountToken) throw new Error('Sign in to RSVP to Portal events.');
    return creatorApi('/api/events/' + encodeURIComponent(eventId) + '/rsvp', { method: 'POST', body: JSON.stringify({}) });
  },
  cancelEventRsvp: async (eventId) => {
    await accountRestorePromise;
    if (!portalAccountToken) throw new Error('Sign in to update your Portal event RSVP.');
    return creatorApi('/api/events/' + encodeURIComponent(eventId) + '/rsvp', { method: 'DELETE' });
  },
  loadExperienceInventory: async (gameId = '') => {
    await accountRestorePromise;
    if (!portalAccountToken) return [];
    const query = gameId ? '?gameId=' + encodeURIComponent(gameId) : '';
    const response = await fetch('/api/marketplace/inventory' + query, {
      headers: { Authorization: 'Bearer ' + portalAccountToken },
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load your experience inventory.');
    return Array.isArray(data.inventory) ? data.inventory : [];
  },
  loadPassport: async () => {
    await accountRestorePromise;
    if (!portalAccountToken) return null;
    const response = await fetch('/api/passport', {
      headers: { Authorization: 'Bearer ' + portalAccountToken },
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load your Portal Passport.');
    return data.passport || null;
  },
  recordWorldVisit: async (gameId) => {
    await accountRestorePromise;
    if (!portalAccountToken || !currentGame || currentGame.id !== gameId
      || currentGame.adminOnly || supportPlaySession) return null;
    const response = await fetch('/api/passport/visit', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + portalAccountToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ gameId })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not save this world visit.');
    return data;
  }
});
window.dispatchEvent(new Event('portal:bridge-ready'));
window.addEventListener('pagehide', () => { void savePlayerLocation(true, true); });

loadCatalog();
window.setInterval(() => {
  if (activeView === 'discover' && playerView.hidden) void refreshPublishedCatalog();
}, 30_000);
window.setInterval(() => {
  if (activeView === 'friends' && portalAccountToken) {
    void loadSocialPresence().then(() => renderPortalFriendList());
    if (activeDirectMessageFriend) void loadDirectMessages(true);
  }
}, 10_000);
window.setInterval(() => {
  if (!playerView.hidden && currentGame?.mode === 'planet' && portalAccountToken) {
    void modelLibrary?.refreshPlanetPlacements().catch((error) => {
      console.warn('Portal planet model placement refresh failed:', error?.message || error);
    });
  }
}, 15_000);
