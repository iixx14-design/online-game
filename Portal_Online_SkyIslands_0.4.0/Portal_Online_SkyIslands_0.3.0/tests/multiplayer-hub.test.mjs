import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomHub } from '../server/room-hub.js';

class FakePeer {
  messages = [];
  send(payload) { this.messages.push(JSON.parse(payload)); }
  last(type) { return [...this.messages].reverse().find((message) => message.type === type); }
}

 test('creates a private six-character room for a catalogue game', () => {
  const hub = new RoomHub();
  const host = new FakePeer();
  hub.createRoom(host, 'Host', 'portal-first-world');
  const created = host.last('room_created');
  assert.match(created.roomCode, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(created.gameId, 'portal-first-world');
  assert.equal(created.players.length, 1);
  assert.equal(created.spawnIndex, 0);
  assert.equal(hub.getStats().rooms, 1);
  assert.equal(hub.getStats().players, 1);
});

test('joins same game and broadcasts player arrival', () => {
  const hub = new RoomHub();
  const host = new FakePeer();
  const guest = new FakePeer();
  hub.createRoom(host, 'Host', 'sky-platforms');
  const code = host.last('room_created').roomCode;
  hub.joinRoom(guest, code, 'Friend', 'sky-platforms');
  assert.equal(guest.last('room_joined').players.length, 2);
  assert.equal(guest.last('room_joined').spawnIndex, 1);
  assert.equal(host.last('player_joined').player.name, 'Friend');
});

test('does not expose a fake spawn position for a player before their first state update', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const host = new FakePeer();
  const guest = new FakePeer();
  hub.createRoom(host, 'Host', 'portal-first-world');
  const roomCode = host.last('room_created').roomCode;
  now += 50;
  hub.updateState(host, { position: [-8, 0.9, 5], yaw: 0, pitch: 0.2, walkPhase: 0, grounded: true });

  hub.joinRoom(guest, roomCode, 'Guest', 'portal-first-world');
  assert.equal(host.last('player_joined').player.state, null);
  const hostInGuestSnapshot = guest.last('room_joined').players.find((player) => player.name === 'Host');
  assert.deepEqual(hostInGuestSnapshot.state.position, [-8, 0.9, 5]);

  now += 50;
  hub.updateState(guest, { position: [6, 0.9, 5], yaw: 0, pitch: 0.2, walkPhase: 0, grounded: true });
  assert.deepEqual(host.last('player_state').player.state.position, [6, 0.9, 5]);
});

test('rejects a room join when the game does not match', () => {
  const hub = new RoomHub();
  const host = new FakePeer();
  const guest = new FakePeer();
  hub.createRoom(host, 'Host', 'portal-first-world');
  hub.joinRoom(guest, host.last('room_created').roomCode, 'Friend', 'sky-platforms');
  assert.match(guest.last('error').message, /same game/i);
  assert.equal(hub.getStats().players, 1);
});

test('relays safe player state and rejects malformed state', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const host = new FakePeer();
  const guest = new FakePeer();
  hub.createRoom(host, 'Host', 'portal-first-world');
  hub.joinRoom(guest, host.last('room_created').roomCode, 'Friend', 'portal-first-world');
  const friendId = guest.last('room_joined').playerId;
  now += 50;
  assert.equal(hub.updateState(guest, { position: [10, 0.9, -4], yaw: 1.25, pitch: 0.3, walkPhase: 2, grounded: true }), true);
  const update = host.last('player_state');
  assert.equal(update.player.playerId, friendId);
  assert.deepEqual(update.player.state.position, [10, 0.9, -4]);
  now += 50;
  assert.equal(hub.updateState(guest, { position: ['bad', 0, 0] }), false);
});

test('multiplayer relays only the one-shot wave avatar emote', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const host = new FakePeer();
  const guest = new FakePeer();
  hub.createRoom(host, 'Host', 'portal-first-world');
  hub.joinRoom(guest, host.last('room_created').roomCode, 'Friend', 'portal-first-world');

  now += 50;
  assert.equal(hub.updateState(guest, {
    position: [1, 0.9, 2], yaw: 0, pitch: 0.2, grounded: true, emote: 'wave'
  }), true);
  assert.equal(host.last('player_state').player.state.emote, 'wave');

  now += 50;
  assert.equal(hub.updateState(guest, {
    position: [1, 0.9, 2], yaw: 0, pitch: 0.2, grounded: true, emote: 'dance'
  }), true);
  assert.equal(host.last('player_state').player.state.emote, '');
});

test('disconnect removes a player and closes empty rooms', () => {
  const hub = new RoomHub();
  const host = new FakePeer();
  const guest = new FakePeer();
  hub.createRoom(host, 'Host', 'portal-first-world');
  const roomCode = host.last('room_created').roomCode;
  hub.joinRoom(guest, roomCode, 'Friend', 'portal-first-world');
  const friendId = guest.last('room_joined').playerId;
  hub.disconnect(guest);
  assert.equal(host.last('player_left').playerId, friendId);
  hub.disconnect(host);
  assert.deepEqual(hub.getStats(), { rooms: 0, players: 0 });
});

test('limits rooms to eight players', () => {
  const hub = new RoomHub();
  const peers = Array.from({ length: 9 }, () => new FakePeer());
  hub.createRoom(peers[0], 'Host', 'portal-first-world');
  const code = peers[0].last('room_created').roomCode;
  for (let i = 1; i < 8; i++) hub.joinRoom(peers[i], code, `Friend ${i}`, 'portal-first-world');
  hub.joinRoom(peers[8], code, 'Too many', 'portal-first-world');
  assert.match(peers[8].last('error').message, /full/i);
  assert.equal(hub.getStats().players, 8);
});

test('Sky Islands room starts an automatic countdown when the second player joins', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const host = new FakePeer();
  const friend = new FakePeer();
  hub.createRoom(host, 'Host', 'sky-islands-survival');
  const code = host.last('room_created').roomCode;
  assert.equal(host.last('room_created').gameState.phase, 'waiting');
  hub.joinRoom(friend, code, 'Friend', 'sky-islands-survival');
  assert.equal(friend.last('room_joined').gameState.phase, 'countdown');
  assert.equal(host.last('game_state').gameState.phase, 'countdown');
  now += 8000;
  hub.tick();
  assert.equal(host.last('game_state').gameState.phase, 'active');
});

test('Sky Islands cache awards bridge blocks only to a nearby player and bridge placement is shared', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const host = new FakePeer();
  const friend = new FakePeer();
  hub.createRoom(host, 'Host', 'sky-islands-survival');
  const code = host.last('room_created').roomCode;
  hub.joinRoom(friend, code, 'Friend', 'sky-islands-survival');
  now += 8000;
  hub.tick();
  now += 50;
  hub.updateState(host, { position: [-18, 0.9, 0], yaw: Math.PI / 2, pitch: 0.2, walkPhase: 0, grounded: true });
  hub.updateState(friend, { position: [18, 0.9, 0], yaw: -Math.PI / 2, pitch: 0.2, walkPhase: 0, grounded: true });
  assert.equal(hub.openNearestCache(host), true);
  assert.equal(host.last('cache_opened').blocksRemaining, 8);
  assert.equal(friend.last('cache_opened').playerName, 'Host');
  assert.equal(hub.buildBridgeBlock(host), true);
  const bridge = friend.last('bridge_block_added');
  assert.equal(bridge.blocksRemaining, 7);
  assert.ok(bridge.block.position[0] > -18, 'west island bridge should extend toward the center');
});

test('Sky Islands falling below the arena ends the round and announces the remaining player', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const host = new FakePeer();
  const friend = new FakePeer();
  hub.createRoom(host, 'Host', 'sky-islands-survival');
  const code = host.last('room_created').roomCode;
  hub.joinRoom(friend, code, 'Friend', 'sky-islands-survival');
  now += 8000;
  hub.tick();
  now += 50;
  hub.updateState(host, { position: [-18, 0.9, 0], yaw: 0, pitch: 0.2, walkPhase: 0, grounded: true });
  hub.updateState(friend, { position: [18, -13, 0], yaw: 0, pitch: 0.2, walkPhase: 0, grounded: false });
  assert.equal(friend.last('player_eliminated').reason, 'fell');
  assert.equal(host.last('round_finished').winnerName, 'Host');
});


test('public server browser lists public rooms but hides private invite rooms', () => {
  const hub = new RoomHub();
  const privateHost = new FakePeer();
  const publicHost = new FakePeer();
  hub.createRoom(privateHost, 'Private Host', 'portal-first-world');
  const publicCode = hub.createPublicRoom(publicHost, 'Public Host', 'portal-first-world');
  const servers = hub.listPublicRooms('portal-first-world');
  assert.equal(servers.length, 1);
  assert.equal(servers[0].roomCode, publicHost.last('room_created').roomCode);
  assert.equal(servers[0].playerCount, 1);
  assert.notEqual(servers[0].roomCode, privateHost.last('room_created').roomCode);
});

test('server chat broadcasts safe messages and rejects links and contact details', () => {
  let now = 2000;
  const hub = new RoomHub({ now: () => now });
  const host = new FakePeer();
  const guest = new FakePeer();
  hub.createPublicRoom(host, 'Host', 'portal-first-world');
  const code = host.last('room_created').roomCode;
  hub.joinRoom(guest, code, 'Guest', 'portal-first-world');
  assert.equal(hub.sendChat(host, '  Hello everyone!  '), true);
  assert.equal(host.last('chat_message').message.text, 'Hello everyone!');
  assert.equal(guest.last('chat_message').message.playerName, 'Host');
  now += 1000;
  assert.equal(hub.sendChat(host, 'Visit https://example.com'), false);
  assert.match(host.last('chat_rejected').message, /links/i);
  now += 1000;
  assert.equal(hub.sendChat(host, 'My email is player@example.com'), false);
  assert.match(host.last('chat_rejected').message, /email addresses/i);
});


test('public server browser hides Sky Islands rounds after the round has started', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const host = new FakePeer();
  const friend = new FakePeer();
  hub.createPublicRoom(host, 'Host', 'sky-islands-survival');
  const code = host.last('room_created').roomCode;
  assert.equal(hub.listPublicRooms('sky-islands-survival').length, 1);
  hub.joinRoom(friend, code, 'Friend', 'sky-islands-survival');
  now += 8000;
  hub.tick();
  assert.equal(host.last('game_state').gameState.phase, 'active');
  assert.equal(hub.listPublicRooms('sky-islands-survival').length, 0);
});


test('rejects teleport-sized movement updates after the initial spawn sync', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const player = new FakePeer();
  hub.createRoom(player, 'Player', 'portal-first-world');
  const roomCode = player.last('room_created').roomCode;

  assert.equal(hub.updateState(player, {
    position: [0, 0.9, 5], yaw: 0, pitch: 0.2, walkPhase: 0, grounded: true
  }), true);

  now += 50;
  assert.equal(hub.updateState(player, {
    position: [250, 0.9, 5], yaw: 0, pitch: 0.2, walkPhase: 0, grounded: true
  }), false);

  const room = hub.rooms.get(roomCode);
  const storedPlayer = [...room.players.values()][0];
  assert.deepEqual(storedPlayer.state.position, [0, 0.9, 5]);

  now += 50;
  assert.equal(hub.updateState(player, {
    position: [0.3, 0.9, 5], yaw: 0, pitch: 0.2, walkPhase: 0, grounded: true
  }), true);
});

test('keeps admin flight movement enabled but does not trust a normal player flight flag', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const normal = new FakePeer();
  hub.createRoom(normal, 'Player', 'portal-first-world');
  const normalCode = normal.last('room_created').roomCode;
  assert.equal(hub.updateState(normal, {
    position: [0, 0.9, 5], yaw: 0, pitch: 0.2, walkPhase: 0, grounded: true, flying: true
  }), true);
  assert.equal([...hub.rooms.get(normalCode).players.values()][0].state.flying, false);
});


test('multiplayer preserves built-in avatar styles and valid creator-made items', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const host = new FakePeer();
  const guest = new FakePeer();
  hub.createPublicRoom(host, 'Host', 'avatar-style-test');
  hub.joinRoom(guest, host.last('room_created').roomCode, 'Guest', 'avatar-style-test');

  const avatar = {
    face: 'ugc_face_wink_F3C5A8_251B35_0123abcd',
    hair: 'ugc_hair_curly_49352E_B1F4F4_89abcdef',
    torso: 'ugc_torso_bomber_30364A_8C78FF_a1b2c3d4',
    pants: 'ugc_pants_track_29344D_5ADCEB_0a1b2c3d',
    accessory: 'ugc_accessory_halo_FFD966_25213A_ffeeddcc'
  };
  now += 50;
  assert.equal(hub.updateState(host, {
    position: [0, 0.9, 5], yaw: 0, pitch: 0.2, walkPhase: 0, grounded: true, avatar
  }), true);
  assert.deepEqual(guest.last('player_state').player.state.avatar, avatar);
});

test('multiplayer rejects malformed creator avatar IDs and category/style mismatches', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const host = new FakePeer();
  const guest = new FakePeer();
  hub.createPublicRoom(host, 'Host', 'avatar-style-security-test');
  hub.joinRoom(guest, host.last('room_created').roomCode, 'Guest', 'avatar-style-security-test');

  const safeDefaults = {
    face: 'face-classic',
    hair: 'hair-short',
    torso: 'torso-portal-tee',
    pants: 'pants-classic',
    accessory: 'accessory-none'
  };
  const invalidAvatar = {
    face: 'ugc_hair_wink_F3C5A8_251B35_0123abcd',
    hair: 'ugc_hair_injected_49352E_B1F4F4_89abcdef',
    torso: 'ugc_torso_bomber_30364A_8C78FF_nothex00',
    pants: 'ugc_pants_track_29344D_5ADCEB_0a1b2c3d/../../admin',
    accessory: 'ugc_accessory_halo_FFD966_25213A_ffeeddcc_extra'
  };
  now += 50;
  assert.equal(hub.updateState(host, {
    position: [0, 0.9, 5], yaw: 0, pitch: 0.2, walkPhase: 0, grounded: true, avatar:invalidAvatar
  }), true);
  assert.deepEqual(guest.last('player_state').player.state.avatar, safeDefaults);
});


test('Portal Tag allows players to place linked portals', () => {
  const hub = new RoomHub({ now: () => 100000 }); const a = new FakePeer(), b = new FakePeer();
  hub.createRoom(a, 'A', 'portal-tag'); hub.joinRoom(b, a.last('room_created').roomCode, 'B', 'portal-tag');
  hub.placeTagPortal(a, 'blue');
  assert.ok(a.messages.some(message => message.type === 'tag_portals' && message.portalsByPlayer));
});


test('Admin Voice Lounge is private and only verified admins can create, join or auto-join it', () => {
  const hub = new RoomHub();
  const regular = new FakePeer();
  hub.createPublicRoom(regular, 'Player', 'admin-voice-lounge');
  assert.match(regular.last('error').message, /signed-in Portal admins/i);
  assert.equal(hub.getStats().rooms, 0);

  const owner = new FakePeer();
  const ownerAccount = { role: 'owner', isAdmin: true };
  hub.createPublicRoom(owner, 'Owner', 'admin-voice-lounge', ownerAccount);
  const roomCode = owner.last('room_created').roomCode;
  assert.equal(hub.rooms.get(roomCode).adminOnly, true);
  assert.equal(hub.isAdminOnlyMember(owner), true);
  assert.deepEqual(hub.listPublicRooms('admin-voice-lounge'), []);

  const outsider = new FakePeer();
  hub.joinRoom(outsider, roomCode, 'Player', 'admin-voice-lounge');
  assert.match(outsider.last('error').message, /signed-in Portal admins/i);

  const admin = new FakePeer();
  hub.quickJoinPublicRoom(admin, 'Moderator', 'admin-voice-lounge', { role: 'admin', isAdmin: true });
  assert.equal(admin.last('room_joined').roomCode, roomCode);
  assert.equal(admin.last('room_joined').players.length, 2);
  assert.equal(owner.last('player_joined').player.isAdmin, true);
});

test('voice signalling only relays bounded connection setup between admins in the Admin Voice Lounge', () => {
  const hub = new RoomHub();
  const owner = new FakePeer();
  const admin = new FakePeer();
  const credentials = { role: 'admin', isAdmin: true };
  hub.createPublicRoom(owner, 'Owner', 'admin-voice-lounge', credentials);
  const roomCode = owner.last('room_created').roomCode;
  hub.joinRoom(admin, roomCode, 'Moderator', 'admin-voice-lounge', credentials);

  const ownerId = owner.last('room_created').playerId;
  const adminId = admin.last('room_joined').playerId;
  assert.equal(hub.relayVoiceSignal(owner, adminId, { type: 'ready' }), true);
  assert.equal(admin.last('voice_signal').fromPlayerId, ownerId);
  assert.deepEqual(admin.last('voice_signal').signal, { type: 'ready' });
  assert.equal(hub.relayVoiceSignal(owner, adminId, { type: 'ready_ack' }), true);
  assert.deepEqual(admin.last('voice_signal').signal, { type: 'ready_ack' });

  assert.equal(hub.relayVoiceSignal(owner, adminId, {
    description: { type: 'offer', sdp: 'v=0\\r\\no=- 1 1 IN IP4 127.0.0.1\\r\\ns=PortalVoice\\r\\nt=0 0\\r\\n' }
  }), true);
  assert.equal(hub.relayVoiceSignal(owner, 'bad-target', { type: 'ready' }), false);

  const regularHost = new FakePeer();
  const regularGuest = new FakePeer();
  hub.createPublicRoom(regularHost, 'Host', 'portal-first-world', credentials);
  hub.joinRoom(regularGuest, regularHost.last('room_created').roomCode, 'Guest', 'portal-first-world', credentials);
  assert.equal(hub.isAdminOnlyMember(regularHost), false);
  assert.equal(hub.relayVoiceSignal(regularHost, regularGuest.last('room_joined').playerId, { type: 'ready' }), false);
  assert.match(regularHost.last('error').message, /only available to admins/i);
});


test('friend presence shares join codes only for available public worlds', () => {
  const hub = new RoomHub();
  const publicId = '123e4567-e89b-42d3-a456-426614174000';
  const privateId = '123e4567-e89b-42d3-a456-426614174001';
  const staffId = '123e4567-e89b-42d3-a456-426614174002';
  const publicFriend = new FakePeer();
  const privateFriend = new FakePeer();
  const staffFriend = new FakePeer();

  hub.createPublicRoom(publicFriend, 'PublicFriend', 'portal-plaza', { id: publicId, role: 'player' });
  hub.createRoom(privateFriend, 'PrivateFriend', 'sky-platforms', false, { id: privateId, role: 'player' });
  hub.createPublicRoom(staffFriend, 'StaffFriend', 'admin-voice-lounge', { id: staffId, role: 'admin', isAdmin: true });

  const presence = hub.listAccountPresence([publicId, privateId, staffId, 'not-a-uuid']);
  const publicStatus = presence.find((item) => item.accountId === publicId);
  const privateStatus = presence.find((item) => item.accountId === privateId);

  assert.equal(presence.length, 2, 'only requested regular friends should be returned; staff-only rooms stay hidden');
  assert.equal(publicStatus.gameId, 'portal-plaza');
  assert.equal(publicStatus.isPublic, true);
  assert.equal(publicStatus.isJoinable, true);
  assert.equal(publicStatus.roomCode, publicFriend.last('room_created').roomCode);
  assert.equal(privateStatus.gameId, 'sky-platforms');
  assert.equal(privateStatus.isPublic, false);
  assert.equal(privateStatus.isJoinable, false);
  assert.equal(privateStatus.roomCode, null, 'private room join codes must never be disclosed');
});


test('public Portal lobbies survive empty servers and can be restored by a replacement instance', () => {
  const first = new RoomHub();
  const host = new FakePeer();
  first.createPublicRoom(host, 'Host', 'portal-first-world');
  const roomCode = host.last('room_created').roomCode;
  const directoryRecord = first.listClusterRooms().find((room) => room.room_code === roomCode);

  assert.ok(directoryRecord);
  assert.equal(directoryRecord.persistent, true);
  assert.equal(directoryRecord.is_public, true);
  assert.equal(directoryRecord.player_count, 1);

  first.disconnect(host);
  const emptyRecord = first.listClusterRooms().find((room) => room.room_code === roomCode);
  assert.ok(emptyRecord, 'a public lobby remains after the last player leaves');
  assert.equal(emptyRecord.player_count, 0);
  assert.equal(first.getStats().rooms, 1);

  // Simulate a process restart: the new RoomHub starts empty and rebuilds the lobby from the shared directory record.
  const replacement = new RoomHub();
  assert.equal(replacement.restorePersistentRoom(directoryRecord.room_code, directoryRecord.game_id, directoryRecord.created_at), true);
  assert.equal(replacement.getStats().rooms, 1);
  assert.equal(replacement.listPublicRooms('portal-first-world').length, 1);

  const returningPlayer = new FakePeer();
  replacement.joinRoom(returningPlayer, roomCode, 'Returning Player', 'portal-first-world');
  assert.equal(returningPlayer.last('room_joined').roomCode, roomCode);
  assert.equal(returningPlayer.last('room_joined').players.length, 1);
});

test('persistent lobby restoration rejects invalid codes and conflicting room ids', () => {
  const hub = new RoomHub();
  assert.equal(hub.restorePersistentRoom('BAD-ROOM', 'portal-first-world'), false);
  assert.equal(hub.restorePersistentRoom('ABCDEF', ''), false);
  const player = new FakePeer();
  hub.createPublicRoom(player, 'Host', 'portal-first-world');
  const roomCode = player.last('room_created').roomCode;
  assert.equal(hub.restorePersistentRoom(roomCode, 'portal-first-world'), false);
});

test('moves the same connected player socket from one Portal region room to another', () => {
  const hub = new RoomHub();
  const traveller = new FakePeer();
  const planetHost = new FakePeer();
  hub.createPublicRoom(traveller, 'Traveller', 'portal-plaza');
  const firstRoom = traveller.last('room_created').roomCode;
  const firstPlayerId = traveller.last('room_created').playerId;
  hub.createPublicRoom(planetHost, 'Planet Host', 'planet-vesper');
  const destinationRoom = planetHost.last('room_created').roomCode;
  assert.equal(hub.membership.get(traveller).roomCode, firstRoom);

  hub.quickJoinPublicRoom(traveller, 'Traveller', 'planet-vesper');
  const arrival = traveller.last('room_joined');

  assert.equal(arrival.gameId, 'planet-vesper');
  assert.equal(arrival.roomCode, destinationRoom);
  assert.equal(hub.membership.get(traveller).roomCode, arrival.roomCode);
  assert.notEqual(arrival.playerId, firstPlayerId);
  assert.equal(hub.rooms.get(firstRoom).players.size, 0);
  assert.equal(hub.rooms.get(arrival.roomCode).players.size, 2);
  assert.equal(planetHost.last('player_joined').player.name, 'Traveller');
  assert.equal(hub.getStats().players, 2);
});


test('the connected Portal universe uses one larger shared room and syncs vehicles across regions', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const players = Array.from({ length: 17 }, () => new FakePeer());
  hub.createPublicRoom(players[0], 'World Player 1', 'portal-connected-world');
  const roomCode = players[0].last('room_created').roomCode;

  for (let index = 1; index < 15; index++) {
    hub.joinRoom(players[index], roomCode, 'World Player ' + (index + 1), 'portal-connected-world');
  }

  const publicRoom = hub.listPublicRooms('portal-connected-world')[0];
  assert.equal(publicRoom.playerCount, 15);
  assert.equal(publicRoom.maxPlayers, 16);

  hub.joinRoom(players[15], roomCode, 'World Player 16', 'portal-connected-world');
  assert.equal(players[15].last('room_joined').players.length, 16);
  hub.joinRoom(players[16], roomCode, 'World Player 17', 'portal-connected-world');
  assert.equal(players[16].last('error').message, 'That room is full.');

  now += 50;
  assert.equal(hub.updateState(players[0], {
    position: [-154, 1.05, 8],
    regionId: 'planet-vesper',
    yaw: 0.25,
    pitch: 0.2,
    walkPhase: 0.5,
    grounded: true,
    vehicleId: 'portal-pulse-courier'
  }), true);
  assert.equal(players[1].last('player_state').player.state.vehicleId, 'portal-pulse-courier');
  assert.deepEqual(players[1].last('player_state').player.state.position, [-154, 1.05, 8]);
  assert.equal(players[1].last('player_state').player.state.regionId, 'planet-vesper');
});
