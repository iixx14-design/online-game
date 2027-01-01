import { randomBytes } from 'node:crypto';

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_NAME_LENGTH = 20;
const MAX_PLAYERS_PER_ROOM = 8;
const MAX_ROOMS = 512;
const STATE_INTERVAL_MS = 40;
const WORLD_LIMIT = 5000;
const SKY_GAME_ID = 'sky-islands-survival';
const PORTAL_TAG_GAME_ID = 'portal-tag';
const ADMIN_VOICE_GAME_ID = 'admin-voice-lounge';
const PORTAL_CONNECTED_WORLD_GAME_ID = 'portal-connected-world';
const PORTAL_CONNECTED_WORLD_MAX_PLAYERS = 16;
const CONNECTED_WORLD_PLANET_OFFSETS = Object.freeze({
  'planet-vesper': [-150, 0],
  'planet-verdant': [0, -150],
  'planet-cryostation': [150, 0],
  'planet-solara': [0, -300],
  'planet-aetheris': [-300, -300],
  'planet-cinderfall': [-300, -150],
  'planet-meridian': [150, -300],
  'planet-lumen': [300, -300]
});
const TAG_ROUND_MS = 150_000;
const TAG_TOUCH_DISTANCE = 2.35;
const TAG_COOLDOWN_MS = 1100;
const SKY_COUNTDOWN_MS = 8000;
const SKY_STORM_DELAY_MS = 90_000;
const SKY_ROUND_LIMIT_MS = 300_000;
const SKY_CACHE_REWARD = 8;
const SKY_MAX_BRIDGE_BLOCKS = 40;
const MAX_CHAT_LENGTH = 180;
const MAX_CHAT_HISTORY = 40;
const AVATAR_DEFAULTS = Object.freeze({ face: 'face-classic', hair: 'hair-short', torso: 'torso-portal-tee', pants: 'pants-classic', accessory: 'accessory-none' });
const AVATAR_ALLOWED = Object.freeze({
  face: new Set(['face-classic', 'face-wink', 'face-cool', 'face-sleepy']),
  hair: new Set(['hair-short', 'hair-swept', 'hair-spiky', 'hair-curly', 'hair-swept-starter']),
  torso: new Set(['torso-portal-tee', 'torso-hoodie', 'torso-bomber', 'torso-sky-tee']),
  pants: new Set(['pants-classic', 'pants-cargo', 'pants-track', 'pants-olive-starter']),
  accessory: new Set(['accessory-none', 'accessory-cap', 'accessory-headphones', 'accessory-halo', 'accessory-headband'])
});
const AVATAR_UGC_STYLES = Object.freeze({
  face: new Set(['smile','wink','cool','sleepy']),
  hair: new Set(['short','swept','spiky','curly']),
  torso: new Set(['tee','hoodie','bomber']),
  pants: new Set(['classic','cargo','track']),
  accessory: new Set(['cap','headphones','halo','headband'])
});
function isAllowedAvatarSelection(category, selected) {
  if (AVATAR_ALLOWED[category].has(selected)) return true;
  const match = typeof selected === 'string'
    ? selected.match(/^ugc_(face|hair|torso|pants|accessory)_([a-z]+)_([0-9a-f]{6})_([0-9a-f]{6})_([0-9a-f]{8})$/i)
    : null;
  return Boolean(match
    && match[1].toLowerCase() === category
    && AVATAR_UGC_STYLES[category].has(match[2].toLowerCase()));
}
const SKY_CACHE_LOCATIONS = Object.freeze([
  { id: 'west', position: [-20, 0.7, 3] },
  { id: 'east', position: [20, 0.7, -3] },
  { id: 'north', position: [3, 0.7, -20] },
  { id: 'south', position: [0, 0.7, 16] }
]);

function cleanName(value) {
  const name = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, MAX_NAME_LENGTH);
  return name || 'Player';
}

function safeGameId(value) {
  const id = String(value ?? '').trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id) ? id : '';
}

function safeAvatar(value) {
  const avatar = {};
  for (const [category, fallback] of Object.entries(AVATAR_DEFAULTS)) {
    const selected = typeof value?.[category] === 'string' ? value[category] : fallback;
    avatar[category] = isAllowedAvatarSelection(category, selected) ? selected : fallback;
  }
  const customModelId = typeof value?.customModelId === 'string' ? value.customModelId.toLowerCase() : '';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(customModelId)) {
    avatar.customModelId = customModelId;
  }
  return avatar;
}

function roomPlayerLimit(room, defaultMaxPlayers) {
  if (room?.gameId === PORTAL_CONNECTED_WORLD_GAME_ID) return PORTAL_CONNECTED_WORLD_MAX_PLAYERS;
  return room?.sky ? Math.min(defaultMaxPlayers, 4) : defaultMaxPlayers;
}

function safeState(value, gameId = '') {
  if (!value || typeof value !== 'object') return null;
  const position = value.position;
  if (!Array.isArray(position) || position.length !== 3 || !position.every(Number.isFinite)) return null;
  const bounded = position.map((n) => Math.max(-WORLD_LIMIT, Math.min(WORLD_LIMIT, Number(n))));
  const yaw = Number(value.yaw);
  const pitch = Number(value.pitch);
  const walkPhase = Number(value.walkPhase);
  return {
    position: bounded,
    yaw: Number.isFinite(yaw) ? Math.max(-1000, Math.min(1000, yaw)) : 0,
    pitch: Number.isFinite(pitch) ? Math.max(-1.4, Math.min(1.4, pitch)) : 0.22,
    walkPhase: Number.isFinite(walkPhase) ? Math.max(-1e6, Math.min(1e6, walkPhase)) : 0,
    facingYaw: Number.isFinite(Number(value.facingYaw)) ? Math.max(-1000, Math.min(1000, Number(value.facingYaw))) : (Number.isFinite(yaw) ? yaw : 0),
    grounded: Boolean(value.grounded),
    flying: Boolean(value.flying),
    vehicleId: (gameId.startsWith('planet-') || gameId === PORTAL_CONNECTED_WORLD_GAME_ID) && ['nexus-drift-skiff', 'portal-pulse-courier'].includes(value.vehicleId) ? value.vehicleId : '',
    regionId: gameId === PORTAL_CONNECTED_WORLD_GAME_ID && Object.hasOwn(CONNECTED_WORLD_PLANET_OFFSETS, value.regionId) ? value.regionId : '',
    emote: value.emote === 'wave' ? 'wave' : '',
    avatar: safeAvatar(value.avatar)
  };
}

function makeRoomCode() {
  const bytes = randomBytes(6);
  return [...bytes].map((byte) => ROOM_ALPHABET[byte % ROOM_ALPHABET.length]).join('');
}

function makePlayerId() { return randomBytes(8).toString('hex'); }
function cleanChatText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_CHAT_LENGTH);
}
function distanceXZ(a, b) { return Math.hypot(a[0] - b[0], a[2] - b[2]); }
function isPortalAdminAccount(account) { return Boolean(account?.isAdmin || account?.role === 'admin' || account?.role === 'owner'); }
function cleanVoiceSignal(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.type === 'ready' || value.type === 'ready_ack' || value.type === 'left') return { type: value.type };
  if (value.description && typeof value.description === 'object') {
    const { type, sdp } = value.description;
    if (!['offer', 'answer'].includes(type) || typeof sdp !== 'string' || sdp.length < 20 || sdp.length > 6000) return null;
    return { description: { type, sdp } };
  }
  if (value.candidate && typeof value.candidate === 'object') {
    const c = value.candidate;
    if (typeof c.candidate !== 'string' || c.candidate.length < 4 || c.candidate.length > 2048) return null;
    const sdpMid = c.sdpMid == null ? null : String(c.sdpMid).slice(0,128);
    const sdpMLineIndex = c.sdpMLineIndex == null ? null : Number(c.sdpMLineIndex);
    const usernameFragment = c.usernameFragment == null ? null : String(c.usernameFragment).slice(0,128);
    if (sdpMLineIndex !== null && (!Number.isInteger(sdpMLineIndex) || sdpMLineIndex < 0 || sdpMLineIndex > 64)) return null;
    return { candidate: { candidate: c.candidate, sdpMid, sdpMLineIndex, usernameFragment } };
  }
  return null;
}

function playerView(player) {
  return {
    playerId: player.playerId,
    name: player.name,
    colorIndex: player.colorIndex,
    spawnIndex: player.spawnIndex,
    state: player.hasReceivedState ? player.state : null,
    alive: player.alive,
    blocks: player.blocks,
    isAdmin: player.isAdmin,
    isOwner: player.isOwner,
    adminRole: player.adminRole,
    rank: player.adminRole === 'owner' ? 1 : player.adminRole === 'admin' ? 2 : 5,
    rankName: player.adminRole === 'owner' ? 'OWNER' : player.adminRole === 'admin' ? 'ADMIN 2' : 'PLAYER',
    canFly: player.canFly,
    immortal: player.immortal,
    staffControlled: Boolean(player.staffControlled),
    staffOperatorName: player.staffControlled ? player.staffOperatorName : ''
  };
}

function newSkyState(now) {
  return {
    mode: 'sky-islands-survival',
    phase: 'waiting',
    countdownEndsAt: null,
    startedAt: null,
    stormRadius: 30,
    stormStartsAt: null,
    openedCaches: [],
    bridgeBlocks: [],
    winnerId: null,
    winnerName: null,
    finishedAt: null,
    roundLimitAt: null,
    createdAt: now
  };
}

export class RoomHub {
  constructor({ maxRooms = MAX_ROOMS, maxPlayers = MAX_PLAYERS_PER_ROOM, now = () => Date.now() } = {}) {
    this.maxRooms = maxRooms;
    this.maxPlayers = maxPlayers;
    this.now = now;
    this.rooms = new Map();
    this.membership = new Map();
    this.nextColor = 0;
  }

  createRoom(socket, rawName, rawGameId, isPublic = false, portalAccount = null) {
    if (this.rooms.size >= this.maxRooms) return this.#error(socket, 'The Portal room service is full. Try again later.');
    const gameId = safeGameId(rawGameId);
    if (!gameId) return this.#error(socket, 'Choose a game from the Portal catalogue first.');
    if (gameId === ADMIN_VOICE_GAME_ID && !isPortalAdminAccount(portalAccount)) return this.#error(socket, 'The Admin Voice Lounge is restricted to signed-in Portal admins.');
    if (this.membership.has(socket)) this.disconnect(socket);

    let roomCode = makeRoomCode();
    while (this.rooms.has(roomCode)) roomCode = makeRoomCode();
    const now = this.now();
    const room = {
      roomCode, gameId, createdAt: now, isPublic: Boolean(isPublic), persistent: Boolean(isPublic), adminOnly: gameId === ADMIN_VOICE_GAME_ID, chat: [], players: new Map(), nextSpawnIndex: 0,
      sky: gameId === SKY_GAME_ID ? newSkyState(now) : null,
      tag: gameId === PORTAL_TAG_GAME_ID ? { mode: 'portal-tag', phase: 'waiting', taggedPlayerId: null, taggedPlayerName: null, startedAt: null, endsAt: null, lastTagAt: 0, tagCount: 0, portalsByPlayer: {}, portalCooldowns: new Map() } : null
    };
    this.rooms.set(roomCode, room);
    const player = this.#newPlayer(socket, rawName, portalAccount);
    player.spawnIndex = this.#nextSpawnIndex(room);
    room.players.set(player.playerId, player);
    this.membership.set(socket, { roomCode, playerId: player.playerId });
    this.#send(socket, {
      type: 'room_created', roomCode, gameId, playerId: player.playerId, spawnIndex: player.spawnIndex,
      players: [...room.players.values()].map(playerView), gameState: this.#gameView(room)
    });
    if (player.staffControlled) this.#systemMessage(room, player.name + ' is being controlled by Portal staff (' + player.staffOperatorName + ').', 'Portal Staff');
    return roomCode;
  }

  createPublicRoom(socket, rawName, rawGameId, portalAccount = null) {
    return this.createRoom(socket, rawName, rawGameId, true, portalAccount);
  }

  quickJoinPublicRoom(socket, rawName, rawGameId, portalAccount = null) {
    const gameId = safeGameId(rawGameId);
    if (!gameId) return this.#error(socket, 'Choose a game from the Portal catalogue first.');
    if (gameId === ADMIN_VOICE_GAME_ID && !isPortalAdminAccount(portalAccount)) return this.#error(socket, 'The Admin Voice Lounge is restricted to signed-in Portal admins.');
    if (portalAccount?.isStaffSupportSession) {
      const alreadyPlaying = [...this.rooms.values()].some((room) => [...room.players.values()].some((player) => player.accountId === portalAccount.id));
      if (alreadyPlaying) return this.#error(socket, 'This player is already in a live Portal game. Use “Take over their current game” from the support view instead.');
    }
    if (this.membership.has(socket)) this.disconnect(socket);

    const availableRoom = [...this.rooms.values()]
      .filter((room) => room.isPublic && room.gameId === gameId)
      .filter((room) => room.adminOnly === (gameId === ADMIN_VOICE_GAME_ID))
      .filter((room) => !room.sky || room.sky.phase === 'waiting' || room.sky.phase === 'countdown')
      .filter((room) => room.players.size < roomPlayerLimit(room, this.maxPlayers))
      .sort((a, b) => b.players.size - a.players.size || a.createdAt - b.createdAt)[0];

    if (availableRoom) return this.joinRoom(socket, availableRoom.roomCode, rawName, gameId, portalAccount);
    return this.createPublicRoom(socket, rawName, gameId, portalAccount);
  }

  listPublicRooms(gameId = '') {
    const wantedGame = safeGameId(gameId);
    return [...this.rooms.values()]
      .filter((room) => room.isPublic && !room.adminOnly && (!wantedGame || room.gameId === wantedGame))
      .filter((room) => !room.sky || room.sky.phase === 'waiting' || room.sky.phase === 'countdown')
      .filter((room) => room.players.size < roomPlayerLimit(room, this.maxPlayers))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((room) => ({
        roomCode: room.roomCode,
        gameId: room.gameId,
        playerCount: room.players.size,
        maxPlayers: roomPlayerLimit(room, this.maxPlayers),
        createdAt: room.createdAt
      }));
  }

  listAccountPresence(accountIds = []) {
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const wanted = new Set(Array.isArray(accountIds) ? accountIds.filter((id) => typeof id === 'string' && uuidPattern.test(id)) : []);
    if (!wanted.size) return [];
    const presence = new Map();
    for (const room of this.rooms.values()) {
      if (room.adminOnly) continue;
      for (const player of room.players.values()) {
        if (!player.accountId || !wanted.has(player.accountId)) continue;
        const previous = presence.get(player.accountId);
        if (previous && previous.createdAt >= room.createdAt) continue;
        presence.set(player.accountId, {
          accountId: player.accountId,
          gameId: room.gameId,
          isPublic: Boolean(room.isPublic),
          roomCode: room.isPublic ? room.roomCode : null,
          playerCount: room.players.size,
          maxPlayers: roomPlayerLimit(room, this.maxPlayers),
          isJoinable: Boolean(room.isPublic
            && (!room.sky || room.sky.phase === 'waiting' || room.sky.phase === 'countdown')
            && room.players.size < roomPlayerLimit(room, this.maxPlayers)),
          createdAt: room.createdAt
        });
      }
    }
    return [...presence.values()].map(({ createdAt, ...item }) => item);
  }


  restorePersistentRoom(rawRoomCode, rawGameId, createdAt = this.now()) {
    const roomCode = typeof rawRoomCode === 'string' && /^[A-HJ-NP-Z2-9]{6}$/.test(rawRoomCode) ? rawRoomCode : '';
    const gameId = safeGameId(rawGameId);
    if (!roomCode || !gameId || this.rooms.has(roomCode) || this.rooms.size >= this.maxRooms) return false;
    const now = this.now();
    const room = {
      roomCode, gameId, createdAt: Number.isFinite(new Date(createdAt).getTime()) ? new Date(createdAt).getTime() : now,
      isPublic: true, persistent: true, adminOnly: gameId === ADMIN_VOICE_GAME_ID,
      chat: [], players: new Map(), nextSpawnIndex: 0,
      sky: gameId === SKY_GAME_ID ? newSkyState(now) : null,
      tag: gameId === PORTAL_TAG_GAME_ID
        ? { mode: 'portal-tag', phase: 'waiting', taggedPlayerId: null, taggedPlayerName: null,
            startedAt: null, endsAt: null, lastTagAt: 0, tagCount: 0, portalsByPlayer: {}, portalCooldowns: new Map() }
        : null
    };
    this.rooms.set(roomCode, room);
    return true;
  }

  listClusterRooms() {
    return [...this.rooms.values()].map((room) => ({
      room_code: room.roomCode,
      game_id: room.gameId,
      is_public: Boolean(room.isPublic),
      admin_only: Boolean(room.adminOnly),
      persistent: Boolean(room.persistent),
      player_count: room.players.size,
      max_players: roomPlayerLimit(room, this.maxPlayers),
      phase: room.sky?.phase || room.tag?.phase || 'waiting',
      created_at: new Date(room.createdAt).toISOString(),
      players: [...room.players.values()].map((player) => ({
        playerId: player.playerId,
        accountId: player.accountId || null,
        name: player.name
      }))
    }));
  }

  sendChat(socket, rawText) {
    const context = this.#getMember(socket);
    if (!context) return false;
    const { room, player } = context;
    const text = cleanChatText(rawText);
    if (!text) {
      this.#send(socket, { type: 'chat_rejected', message: 'Type a message first.' });
      return false;
    }
    if (/(https?:\/\/|www\.)/i.test(text)
      || /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text)
      || /(?:\+?\d[\d ()-]{7,}\d)/.test(text)) {
      this.#send(socket, { type: 'chat_rejected', message: 'For safety, Portal chat does not allow links, email addresses or phone numbers.' });
      return false;
    }
    const now = this.now();
    player.chatTimes = (player.chatTimes || []).filter((time) => now - time < 10_000);
    if (now - (player.lastChatAt || 0) < 800 || player.chatTimes.length >= 6) {
      this.#send(socket, { type: 'chat_rejected', message: 'You are sending messages too quickly. Please slow down.' });
      return false;
    }
    player.lastChatAt = now;
    player.chatTimes.push(now);
    if (text.startsWith('/')) return this.#runAdminCommand(room, player, socket, text);
    const message = {
      id: randomBytes(6).toString('hex'),
      playerId: player.playerId,
      playerName: player.staffControlled ? player.name + ' · STAFF' : player.name,
      staffControlled: Boolean(player.staffControlled),
      staffOperatorName: player.staffControlled ? player.staffOperatorName : '',
      text,
      sentAt: now
    };
    room.chat.push(message);
    if (room.chat.length > MAX_CHAT_HISTORY) room.chat.splice(0, room.chat.length - MAX_CHAT_HISTORY);
    this.#broadcast(room, { type: 'chat_message', message });
    return true;
  }

  refreshPlayerPermissions(socket, account) {
    const membership = this.membership.get(socket);
    if (!membership) return false;
    const room = this.rooms.get(membership.roomCode);
    const player = room?.players.get(membership.playerId);
    if (!room || !player) return false;
    const role = account?.role === 'owner' || account?.role === 'admin' ? account.role : 'player';
    const changed = player.adminRole !== role;
    player.adminRole = role;
    player.isAdmin = role === 'owner' || role === 'admin';
    player.isOwner = role === 'owner';
    player.canFly = player.isAdmin;
    if (changed) player.immortal = player.isOwner;
    if (!player.isOwner) player.immortal = false;
    const update = { type: 'player_permissions', player: playerView(player) };
    this.#send(socket, update);
    this.#broadcast(room, update, player.playerId);
    return true;
  }

  #commandResult(socket, success, message, details = {}) {
    this.#send(socket, { type: 'admin_command_result', success: Boolean(success), message, ...details });
    return Boolean(success);
  }

  #systemMessage(room, text, playerName = 'Portal') {
    const message = {
      id: randomBytes(6).toString('hex'),
      playerId: '',
      playerName,
      text: cleanChatText(text),
      sentAt: this.now(),
      system: true
    };
    room.chat.push(message);
    if (room.chat.length > MAX_CHAT_HISTORY) room.chat.splice(0, room.chat.length - MAX_CHAT_HISTORY);
    this.#broadcast(room, { type: 'chat_message', message });
  }

  #runAdminCommand(room, player, socket, text) {
    if (!player.isAdmin) {
      this.#send(socket, { type: 'chat_rejected', message: 'Admin commands are only available to Portal administrators.' });
      return false;
    }
    const [rawName, ...args] = text.slice(1).trim().split(/\s+/);
    const command = String(rawName || '').toLowerCase();
    const isOwner = player.adminRole === 'owner';
    const label = isOwner ? 'OWNER' : 'ADMIN 2';
    const usage = (message) => this.#commandResult(socket, false, message);
    const reply = (message, details = {}) => this.#commandResult(socket, true, message, details);

    if (command === 'help' || command === 'commands') {
      const common = '/help, /players, /kick <username>, /ban <username> <reason>, /unban <username>, /bytes <username> <amount>, /password <username>, /account <username>, /announce <message>';
      const ownerOnly = ' /god [on|off]';
      return reply(label + ' commands: ' + common + (isOwner ? ownerOnly : '') +
        (isOwner ? '. OWNER can also grant/remove ADMIN 2 and permanently delete accounts from the Admin dashboard.' :
          '. ADMIN 2 can moderate player accounts, reset their passwords and adjust their Bytes. Admin ranks and account deletion remain OWNER-only.'));
    }

    if (command === 'players') {
      const players = [...room.players.values()].map((item) => {
        const roleText = item.adminRole === 'owner' ? ' [OWNER]' : item.adminRole === 'admin' ? ' [ADMIN 2]' : '';
        const stateText = item.alive === false ? ' (out)' : '';
        return item.name + roleText + stateText;
      });
      return reply('Players (' + players.length + '): ' + players.join(', '));
    }

    if (command === 'god') {
      if (!isOwner) return usage('Only the OWNER can use /god.');
      const setting = String(args[0] || 'toggle').toLowerCase();
      if (!['toggle', 'on', 'off'].includes(setting)) return usage('Usage: /god [on|off]');
      player.immortal = setting === 'toggle' ? !player.immortal : setting === 'on';
      const update = { type: 'player_permissions', player: playerView(player) };
      this.#send(socket, update);
      this.#broadcast(room, update, player.playerId);
      return reply('God mode ' + (player.immortal ? 'enabled' : 'disabled') + '.', { godEnabled: player.immortal });
    }

    if (command === 'kick') {
      const targetName = args.join(' ').trim();
      if (!targetName) return usage('Usage: /kick <username>');
      const targets = [...room.players.values()].filter((item) => item.name.toLowerCase() === targetName.toLowerCase());
      if (targets.length !== 1) return usage(targets.length ? 'More than one player has that name. Use their exact Portal username.' : 'Player "' + targetName + '" was not found in this server.');
      const target = targets[0];
      if (target.playerId === player.playerId || target.adminRole === 'owner' || (!isOwner && target.isAdmin)) {
        return usage(isOwner ? 'You cannot kick the OWNER account or yourself.' : 'ADMIN 2 can only kick regular players, not other administrators.');
      }
      this.#send(target.socket, { type: 'admin_kicked', message: 'You were removed from this server by ' + player.name + '.' });
      this.#systemMessage(room, target.name + ' was removed from the server by ' + player.name + '.', label);
      this.disconnect(target.socket);
      try { target.socket.close?.(4003, 'Removed by a Portal administrator'); } catch { /* closing is best-effort */ }
      return reply(target.name + ' was removed from this server.');
    }

    if (command === 'announce') {
      const announcement = cleanChatText(args.join(' '));
      if (!announcement) return usage('Usage: /announce <message>');
      if (/(https?:\/\/|www\.)/i.test(announcement)
        || /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(announcement)
        || /(?:\+?\d[\d ()-]{7,}\d)/.test(announcement)) {
        return usage('Announcements cannot contain links, email addresses or phone numbers.');
      }
      this.#systemMessage(room, announcement, label + ' · ' + player.name);
      return reply('Announcement sent.');
    }

    return usage('Unknown admin command. Type /help to see commands for your rank.');
  }
  isAdminOnlyMember(socket) {
    const member = this.membership.get(socket);
    return Boolean(member && this.rooms.get(member.roomCode)?.adminOnly);
  }

  relayVoiceSignal(socket, rawTargetPlayerId, rawSignal) {
    const context = this.#getMember(socket);
    if (!context) return false;
    const { room, player } = context;
    if (!room.adminOnly || room.gameId !== ADMIN_VOICE_GAME_ID || !player.isAdmin) return this.#error(socket, 'Voice chat is only available to admins inside the Admin Voice Lounge.');
    const targetId = String(rawTargetPlayerId ?? '');
    if (!/^[a-f0-9]{16}$/i.test(targetId) || targetId === player.playerId) return this.#error(socket, 'That voice chat participant is invalid.');
    const target = room.players.get(targetId);
    if (!target || !target.isAdmin) return this.#error(socket, 'That admin is no longer in this lounge.');
    const signal = cleanVoiceSignal(rawSignal);
    if (!signal) return this.#error(socket, 'The voice connection message was invalid.');
    this.#send(target.socket, { type: 'voice_signal', fromPlayerId: player.playerId, signal });
    return true;
  }

  takeOverSupportPlayer(socket, supportAccount) {
    if (!supportAccount?.isStaffSupportSession || !supportAccount.id) {
      return this.#error(socket,'A valid staff play session is required.');
    }
    if (this.membership.has(socket)) this.disconnect(socket);
    for (const [roomCode,room] of this.rooms) {
      for (const [playerId,player] of room.players) {
        if (player.accountId !== supportAccount.id) continue;
        const previousSocket = player.socket;
        this.membership.delete(previousSocket);
        player.socket = socket;
        player.staffControlled = true;
        player.staffOperatorName = supportAccount.staffActorName || 'Portal staff';
        this.membership.set(socket,{roomCode,playerId});
        this.#send(previousSocket,{
          type:'support_session_taken_over',
          message:'Portal staff has taken control of your active game session. Your account is still secure.'
        });
        try { previousSocket.close?.(4005,'Portal staff support takeover'); } catch { /* old connection may already be closed */ }
        this.#broadcast(room,{
          type:'player_support_status',
          player:playerView(player),
          message:player.name+' is now being controlled by Portal staff.'
        });
        this.#send(socket,{
          type:'support_takeover_ready',
          roomCode,gameId:room.gameId,playerId,spawnIndex:player.spawnIndex,
          players:[...room.players.values()].map(playerView),
          gameState:this.#gameView(room),
          chatHistory:[...room.chat],
          supportOperatorName:player.staffOperatorName
        });
        return true;
      }
    }
    return this.#error(socket,'This player is not currently in a Portal multiplayer game. They must be in a game before you can take control of their live character.');
  }

  joinRoom(socket, rawRoomCode, rawName, rawGameId, portalAccount = null) {
    if (this.membership.has(socket)) this.disconnect(socket);
    const roomCode = String(rawRoomCode ?? '').trim().toUpperCase();
    const room = this.rooms.get(roomCode);
    if (!room) return this.#error(socket, 'That room code was not found. Ask your friend for a fresh invite.');
    const gameId = safeGameId(rawGameId);
    if (!gameId || room.gameId !== gameId) return this.#error(socket, 'Open the same game as the room creator.');
    if (portalAccount?.isStaffSupportSession) {
      if (!room.isPublic) return this.#error(socket, 'Staff play sessions can only enter public Portal game servers.');
      const alreadyPlaying = [...this.rooms.values()].some((candidate) => [...candidate.players.values()].some((player) => player.accountId === portalAccount.id));
      if (alreadyPlaying) return this.#error(socket, 'This player is already in a live Portal game. Use “Take over their current game” from the support view instead.');
    }
    if ((room.adminOnly || gameId === ADMIN_VOICE_GAME_ID) && !isPortalAdminAccount(portalAccount)) return this.#error(socket, 'The Admin Voice Lounge is restricted to signed-in Portal admins.');
    const roomCapacity = roomPlayerLimit(room, this.maxPlayers);
    if (room.players.size >= roomCapacity) return this.#error(socket, 'That room is full.');
    if (room.sky && room.sky.phase !== 'waiting' && room.sky.phase !== 'countdown') {
      return this.#error(socket, 'That Sky Islands round has already started. Create a new room for another round.');
    }

    const player = this.#newPlayer(socket, rawName, portalAccount);
    player.spawnIndex = this.#nextSpawnIndex(room);
    room.players.set(player.playerId, player);
    this.membership.set(socket, { roomCode, playerId: player.playerId });
    if (room.sky) this.#beginCountdown(room);
    if (room.tag) this.#beginTagRound(room);
    this.#send(socket, {
      type: 'room_joined', roomCode, gameId, playerId: player.playerId, spawnIndex: player.spawnIndex,
      players: [...room.players.values()].map(playerView), gameState: this.#gameView(room),
      chatHistory: [...room.chat]
    });
    this.#broadcast(room, { type: 'player_joined', player: playerView(player) }, player.playerId);
    if (player.staffControlled) this.#systemMessage(room, player.name + ' is being controlled by Portal staff (' + player.staffOperatorName + ').', 'Portal Staff');
    return player.playerId;
  }

  updateState(socket, rawState) {
    const member = this.membership.get(socket);
    if (!member) return false;
    const room = this.rooms.get(member.roomCode);
    const player = room?.players.get(member.playerId);
    if (!room || !player || player.alive === false) return false;
    const now = this.now();
    if (now - player.lastStateAt < STATE_INTERVAL_MS) return false;
    const state = safeState(rawState, room.gameId);
    if (!state) return false;
    const boardingVehicle = Boolean(state.vehicleId && state.vehicleId !== player.state?.vehicleId);
    if (boardingVehicle) {
      const seatX = state.vehicleId === 'portal-pulse-courier' ? -4 : 4;
      const regionOffset = room.gameId === PORTAL_CONNECTED_WORLD_GAME_ID
        ? CONNECTED_WORLD_PLANET_OFFSETS[state.regionId]
        : [0, 0];
      const seat = regionOffset ? [seatX + regionOffset[0], 8 + regionOffset[1]] : null;
      const isAtSeat = Boolean(seat
        && Math.hypot(state.position[0] - seat[0], state.position[2] - seat[1]) <= 3.2
        && Math.abs(state.position[1] - 1.05) <= 2.2);
      const approachedSeat = !player.hasReceivedState || distanceXZ(player.state.position, seat) <= 8;
      if (!isAtSeat || !approachedSeat) return false;
    }
    const authorizedFlight = Boolean(player.canFly && state.flying);
    if (player.hasReceivedState) {
      const elapsedSeconds = Math.max(STATE_INTERVAL_MS / 1000, Math.min(2, (now - player.lastStateAt) / 1000));
      const horizontalLimit = (authorizedFlight ? 18 : 12) * elapsedSeconds + 0.45;
      const verticalLimit = (authorizedFlight ? 18 : 24) * elapsedSeconds + 0.65;
      const horizontalTravel = distanceXZ(player.state.position, state.position);
      const verticalTravel = Math.abs(player.state.position[1] - state.position[1]);
      const portalPairs = Object.values(room.tag?.portalsByPlayer || {});
      const nearGate = (position, gate) => gate && distanceXZ(position, [gate.x, gate.y, gate.z]) < 3.8;
      const usedPortal = portalPairs.some((pair) => (nearGate(player.state.position, pair.blue) && nearGate(state.position, pair.orange)) || (nearGate(player.state.position, pair.orange) && nearGate(state.position, pair.blue)));
      if (!usedPortal && !boardingVehicle && (horizontalTravel > horizontalLimit || verticalTravel > verticalLimit)) return false;
    }
    state.flying = authorizedFlight;
    player.state = state;
    player.lastStateAt = now;
    player.hasReceivedState = true;
    this.#broadcast(room, { type: 'player_state', player: playerView(player) }, player.playerId);
    if (room.sky?.phase === 'active' && state.position[1] < -12 && !player.immortal) this.#eliminate(room, player, 'fell');
    if (room.tag?.phase === 'active' && room.tag.taggedPlayerId !== player.playerId && now - room.tag.lastTagAt >= TAG_COOLDOWN_MS) { const tagged = room.players.get(room.tag.taggedPlayerId); if (tagged && distanceXZ(tagged.state.position, state.position) < TAG_TOUCH_DISTANCE && Math.abs(tagged.state.position[1] - state.position[1]) < 2.2) { room.tag.taggedPlayerId = player.playerId; room.tag.taggedPlayerName = player.name; room.tag.lastTagAt = now; room.tag.tagCount += 1; this.#broadcast(room, { type: 'tag_passed', taggedPlayerId: player.playerId, taggedPlayerName: player.name, previousPlayerId: tagged.playerId, tagCount: room.tag.tagCount, gameState: this.#tagView(room) }); } }
    return true;
  }

  placeTagPortal(socket, rawColor) {
    const context = this.#getMember(socket);
    if (!context) return false;
    const { room, player } = context;
    if (!room.tag || room.tag.phase !== 'active') return this.#error(socket, 'Portals can only be placed during an active Portal Tag round.');
    const color = rawColor === 'blue' || rawColor === 'orange' ? rawColor : '';
    if (!color) return this.#error(socket, 'Choose a blue or orange portal.');
    const now = this.now();
    if (now - (room.tag.portalCooldowns.get(player.playerId) || 0) < 1200) return this.#error(socket, 'Your portal launcher is recharging.');
    const [x,y,z] = player.state.position; const yaw = Number(player.state.yaw) || 0;
    const portal = { x: Math.round((x + Math.sin(yaw) * 3.6) * 10) / 10, y: Math.max(1.6, Math.min(5, y + .7)), z: Math.round((z + Math.cos(yaw) * 3.6) * 10) / 10, yaw };
    if (Math.abs(portal.x) > 18 || Math.abs(portal.z) > 18) return this.#error(socket, 'Aim at a surface inside the arena.');
    room.tag.portalsByPlayer[player.playerId] ||= { blue: null, orange: null };
    room.tag.portalsByPlayer[player.playerId][color] = portal;
    room.tag.portalCooldowns.set(player.playerId, now);
    this.#broadcast(room, { type: 'tag_portals', portalsByPlayer: room.tag.portalsByPlayer, placedBy: player.playerId, color, gameState: this.#tagView(room) });
    return true;
  }

  openNearestCache(socket) {
    const context = this.#getMember(socket);
    if (!context) return false;
    const { room, player } = context;
    if (!room.sky || room.sky.phase !== 'active') return this.#error(socket, 'Treasure caches open when the round begins.');
    if (!player.alive) return this.#error(socket, 'You are out of this round.');
    if (room.sky.openedCaches.length >= SKY_CACHE_LOCATIONS.length) return this.#error(socket, 'All treasure caches have already been opened.');

    const available = SKY_CACHE_LOCATIONS
      .filter((cache) => !room.sky.openedCaches.includes(cache.id))
      .map((cache) => ({ ...cache, distance: distanceXZ(player.state.position, cache.position) }))
      .sort((a, b) => a.distance - b.distance)[0];
    if (!available || available.distance > 5.6) return this.#error(socket, 'Move closer to a treasure cache first.');

    room.sky.openedCaches.push(available.id);
    player.blocks = Math.min(24, player.blocks + SKY_CACHE_REWARD);
    this.#broadcast(room, {
      type: 'cache_opened', cacheId: available.id, playerId: player.playerId,
      playerName: player.name, blocksAwarded: SKY_CACHE_REWARD, blocksRemaining: player.blocks,
      gameState: this.#skyView(room)
    });
    return true;
  }

  buildBridgeBlock(socket) {
    const context = this.#getMember(socket);
    if (!context) return false;
    const { room, player } = context;
    if (!room.sky || room.sky.phase !== 'active') return this.#error(socket, 'Build bridges once the round begins.');
    if (!player.alive) return this.#error(socket, 'You are out of this round.');
    if (player.blocks <= 0) return this.#error(socket, 'Open a treasure cache to collect bridge blocks.');
    if (room.sky.bridgeBlocks.length >= SKY_MAX_BRIDGE_BLOCKS) return this.#error(socket, 'This island world has reached its bridge-block limit.');

    const [x, y, z] = player.state.position;
    const yaw = player.state.yaw;
    const position = [x + Math.sin(yaw) * 2.8, y - 1.2, z - Math.cos(yaw) * 2.8];
    if (Math.abs(position[0]) > 42 || Math.abs(position[2]) > 42 || position[1] < -4 || position[1] > 45) {
      return this.#error(socket, 'That bridge position is outside the build area.');
    }
    if (room.sky.bridgeBlocks.some((block) => distanceXZ(block.position, position) < 2.1 && Math.abs(block.position[1] - position[1]) < 1.3)) {
      return this.#error(socket, 'There is already a bridge step there.');
    }

    player.blocks -= 1;
    const block = {
      id: randomBytes(6).toString('hex'), ownerId: player.playerId,
      position, scale: [2.6, 0.6, 2.6]
    };
    room.sky.bridgeBlocks.push(block);
    this.#broadcast(room, {
      type: 'bridge_block_added', block, playerId: player.playerId,
      blocksRemaining: player.blocks, gameState: this.#skyView(room)
    });
    return true;
  }

  tick() {
    const now = this.now();
    for (const room of this.rooms.values()) {
      if (room.tag) { this.#tickTag(room, now); continue; }
      if (!room.sky) continue;
      const sky = room.sky;
      if (sky.phase === 'waiting') {
        this.#beginCountdown(room);
        continue;
      }
      if (sky.phase === 'countdown') {
        if (room.players.size < 2) {
          sky.phase = 'waiting';
          sky.countdownEndsAt = null;
          this.#broadcastSkyState(room);
          continue;
        }
        if (now >= sky.countdownEndsAt) {
          sky.phase = 'active';
          sky.startedAt = now;
          sky.stormStartsAt = now + SKY_STORM_DELAY_MS;
          sky.roundLimitAt = now + SKY_ROUND_LIMIT_MS;
          this.#broadcastSkyState(room);
        } else {
          this.#broadcastSkyState(room);
        }
        continue;
      }
      if (sky.phase !== 'active') continue;

      const alive = [...room.players.values()].filter((player) => player.alive);
      if (alive.length <= 1) {
        this.#finishRound(room, alive[0] || null);
        continue;
      }

      const elapsed = now - sky.startedAt;
      if (now >= sky.stormStartsAt) {
        const stormElapsed = now - sky.stormStartsAt;
        sky.stormRadius = Math.max(7, 30 - stormElapsed / 6500);
        for (const player of alive) {
          const distance = Math.hypot(player.state.position[0], player.state.position[2]);
          if (distance > sky.stormRadius && !player.immortal) {
            if (player.outsideSince == null) player.outsideSince = now;
            else if (now - player.outsideSince >= 12_000) this.#eliminate(room, player, 'storm');
          } else player.outsideSince = null;
        }
      }

      if (now >= sky.roundLimitAt) {
        const survivors = [...room.players.values()].filter((player) => player.alive);
        if (survivors.length === 1) this.#finishRound(room, survivors[0]);
        else this.#finishRound(room, null, 'Time is up — the round is a draw.');
      } else {
        this.#broadcastSkyState(room);
      }
    }
  }

  disconnect(socket) {
    const member = this.membership.get(socket);
    if (!member) return;
    this.membership.delete(socket);
    const room = this.rooms.get(member.roomCode);
    if (!room) return;
    const leaving = room.players.get(member.playerId);
    room.players.delete(member.playerId);
    if (room.tag?.portalsByPlayer) delete room.tag.portalsByPlayer[member.playerId];
    if (room.tag?.portalsByPlayer) delete room.tag.portalsByPlayer[member.playerId];
    if (room.players.size === 0) {
      if (room.persistent) {
        room.chat = [];
        room.nextSpawnIndex = 0;
        if (room.sky) room.sky = newSkyState(this.now());
        if (room.tag) {
          room.tag = {
            mode: 'portal-tag', phase: 'waiting', taggedPlayerId: null, taggedPlayerName: null,
            startedAt: null, endsAt: null, lastTagAt: 0, tagCount: 0, portalsByPlayer: {}, portalCooldowns: new Map()
          };
        }
        return;
      }
      this.rooms.delete(member.roomCode);
      return;
    }
    this.#broadcast(room, { type: 'player_left', playerId: member.playerId });
    if (room.sky?.phase === 'active') {
      const survivors = [...room.players.values()].filter((player) => player.alive);
      if (survivors.length <= 1 && room.players.size >= 1) this.#finishRound(room, survivors[0] || null, leaving ? `${leaving.name} disconnected.` : 'A player disconnected.');
    } else if (room.sky?.phase === 'countdown' && room.players.size < 2) {
      room.sky.phase = 'waiting';
      room.sky.countdownEndsAt = null;
      this.#broadcastSkyState(room);
    }
  }

  getStats() {
    let players = 0;
    for (const room of this.rooms.values()) players += room.players.size;
    return { rooms: this.rooms.size, players };
  }

  #beginTagRound(room) {
    if (!room.tag || room.tag.phase !== 'waiting' || room.players.size < 2) return;
    const players = [...room.players.values()]; const first = players[Math.floor(Math.random() * players.length)]; const now = this.now();
    room.tag.phase = 'active'; room.tag.taggedPlayerId = first.playerId; room.tag.taggedPlayerName = first.name; room.tag.startedAt = now; room.tag.endsAt = now + TAG_ROUND_MS; room.tag.lastTagAt = now;
    this.#broadcast(room, { type: 'tag_state', gameState: this.#tagView(room) });
  }
  #tickTag(room, now) {
    if (room.tag.phase === 'waiting') { this.#beginTagRound(room); return; }
    if (room.tag.phase !== 'active') return;
    if (room.players.size < 2) { room.tag.phase = 'waiting'; room.tag.taggedPlayerId = null; room.tag.taggedPlayerName = null; this.#broadcast(room, { type: 'tag_state', gameState: this.#tagView(room) }); return; }
    if (now >= room.tag.endsAt) { room.tag.phase = 'finished'; this.#broadcast(room, { type: 'tag_finished', taggedPlayerId: room.tag.taggedPlayerId, taggedPlayerName: room.tag.taggedPlayerName, tagCount: room.tag.tagCount, gameState: this.#tagView(room) }); return; }
    this.#broadcast(room, { type: 'tag_timer', gameState: this.#tagView(room) });
  }
  #tagView(room) { const tag = room.tag; if (!tag) return null; return { mode: tag.mode, phase: tag.phase, taggedPlayerId: tag.taggedPlayerId, taggedPlayerName: tag.taggedPlayerName, remainingSeconds: tag.endsAt ? Math.max(0, Math.ceil((tag.endsAt - this.now()) / 1000)) : TAG_ROUND_MS / 1000, tagCount: tag.tagCount, totalPlayers: room.players.size, portalsByPlayer: tag.portalsByPlayer || {} }; }
  #gameView(room) { return room.tag ? this.#tagView(room) : this.#skyView(room); }

  #beginCountdown(room) {
    if (!room.sky || room.sky.phase !== 'waiting' || room.players.size < 2) return;
    room.sky.phase = 'countdown';
    room.sky.countdownEndsAt = this.now() + SKY_COUNTDOWN_MS;
    this.#broadcastSkyState(room);
  }

  #eliminate(room, player, reason) {
    if (!room.sky || room.sky.phase !== 'active' || !player.alive || player.immortal) return;
    player.alive = false;
    player.blocks = 0;
    this.#broadcast(room, { type: 'player_eliminated', playerId: player.playerId, reason, playerName: player.name });
    const survivors = [...room.players.values()].filter((entry) => entry.alive);
    if (survivors.length <= 1) this.#finishRound(room, survivors[0] || null);
    else this.#broadcastSkyState(room);
  }

  #finishRound(room, winner, message = '') {
    if (!room.sky || room.sky.phase === 'finished') return;
    room.sky.phase = 'finished';
    room.sky.finishedAt = this.now();
    room.sky.winnerId = winner?.playerId || null;
    room.sky.winnerName = winner?.name || null;
    this.#broadcast(room, {
      type: 'round_finished', winnerId: room.sky.winnerId,
      winnerName: room.sky.winnerName, message: message || (winner ? `${winner.name} is the last player on the sky islands!` : 'The round ended in a draw.'),
      gameState: this.#skyView(room)
    });
  }

  #skyView(room) {
    if (!room.sky) return null;
    const now = this.now();
    const sky = room.sky;
    const countdown = sky.phase === 'countdown' ? Math.max(0, Math.ceil((sky.countdownEndsAt - now) / 1000)) : 0;
    const elapsed = sky.startedAt ? Math.max(0, now - sky.startedAt) : 0;
    return {
      mode: sky.mode, phase: sky.phase, countdown,
      alivePlayers: [...room.players.values()].filter((player) => player.alive).length,
      totalPlayers: room.players.size, maxPlayers: roomPlayerLimit(room, this.maxPlayers),
      stormRadius: Math.round(sky.stormRadius * 10) / 10,
      stormActive: Boolean(sky.stormStartsAt && now >= sky.stormStartsAt),
      remainingSeconds: sky.roundLimitAt ? Math.max(0, Math.ceil((sky.roundLimitAt - now) / 1000)) : null,
      openedCaches: [...sky.openedCaches],
      bridgeBlocks: sky.bridgeBlocks.map((block) => ({ ...block })),
      winnerId: sky.winnerId, winnerName: sky.winnerName, elapsedSeconds: Math.floor(elapsed)
    };
  }

  #broadcastSkyState(room) {
    if (!room.sky) return;
    this.#broadcast(room, {
      type: 'game_state', gameState: this.#skyView(room),
      players: [...room.players.values()].map(playerView)
    });
  }

  #nextSpawnIndex(room) {
    const occupied = new Set([...room.players.values()].map((player) => player.spawnIndex));
    let index = 0;
    while (occupied.has(index)) index++;
    return index;
  }

  #newPlayer(socket, name, portalAccount = null) {
    const playerId = makePlayerId();
    const role = portalAccount?.role === 'owner' || portalAccount?.role === 'admin' ? portalAccount.role : 'player';
    const elevated = role === 'owner' || role === 'admin';
    return {
      socket, playerId, accountId: portalAccount?.id || null, name: cleanName(name), colorIndex: this.nextColor++ % 6,
      spawnIndex: 0, adminRole: role, isAdmin: elevated, isOwner: role === 'owner',
      canFly: elevated, immortal: role === 'owner',
      staffControlled: Boolean(portalAccount?.isStaffSupportSession),
      staffOperatorName: portalAccount?.staffActorName || '',
      state: { position: [0, 0.9, 5], yaw: 0, pitch: 0.22, walkPhase: 0, grounded: true, flying: false },
      lastStateAt: 0, hasReceivedState: false, alive: true, blocks: 0, outsideSince: null, lastChatAt: 0, chatTimes: []
    };
  }

  #getMember(socket) {
    const member = this.membership.get(socket);
    if (!member) { this.#error(socket, 'Join a Portal room first.'); return null; }
    const room = this.rooms.get(member.roomCode);
    const player = room?.players.get(member.playerId);
    if (!room || !player) { this.#error(socket, 'Your Portal room is no longer available.'); return null; }
    return { room, player };
  }

  #send(socket, data) {
    try { socket.send(JSON.stringify(data)); } catch { this.disconnect(socket); }
  }

  #broadcast(room, data, exceptPlayerId = null) {
    const message = JSON.stringify(data);
    for (const [playerId, player] of room.players) {
      if (playerId === exceptPlayerId) continue;
      try { player.socket.send(message); } catch { this.disconnect(player.socket); }
    }
  }

  #error(socket, message) {
    this.#send(socket, { type: 'error', message });
    return false;
  }
}

export const roomLimits = Object.freeze({ maxPlayers: MAX_PLAYERS_PER_ROOM, maxRooms: MAX_ROOMS });
export const skyIslandsRules = Object.freeze({
  gameId: SKY_GAME_ID, minPlayers: 2, maxPlayers: MAX_PLAYERS_PER_ROOM,
  countdownMs: SKY_COUNTDOWN_MS, cacheReward: SKY_CACHE_REWARD,
  maxBridgeBlocks: SKY_MAX_BRIDGE_BLOCKS, stormDelayMs: SKY_STORM_DELAY_MS
});
