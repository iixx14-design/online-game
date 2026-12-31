import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { RoomHub } from '../server/room-hub.js';
import { validatePublishProject } from '../server/accounts.js';
import { createPlayer, stepPlayer } from '../portal-web/js/player-runtime.js';

const root = new URL('../', import.meta.url);

class FakePeer {
  messages = [];
  send(payload) { this.messages.push(JSON.parse(payload)); }
  last(type) { return [...this.messages].reverse().find((message) => message.type === type); }
}


test('publish validation accepts v3 appearance fields and rejects unsupported shapes/materials', () => {
  const baseProject = {
    version: 3,
    entities: [{
      id: 1, active: true, name: 'Metal sphere',
      shape: 'sphere', color: '#b36cff', material: 'metal',
      position: [1, 2, 3], rotation: [0, 0, 0], scale: [2, 2, 2]
    }],
    terrain: { enabled: false, width: 2, depth: 2, cellSize: 2, heights: [0, 0, 0, 0] }
  };
  assert.equal(validatePublishProject(baseProject), true);
  assert.equal(validatePublishProject({
    ...baseProject,
    entities: [{ ...baseProject.entities[0], shape: 'unknown-shape' }]
  }), false);
  assert.equal(validatePublishProject({
    ...baseProject,
    entities: [{ ...baseProject.entities[0], material: 'unknown-material' }]
  }), false);
  const legacy = {
    version: 2,
    entities: [{ id: 1, active: true, name: 'Legacy part', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }],
    terrain: { enabled: false, width: 2, depth: 2, cellSize: 2, heights: [0, 0, 0, 0] }
  };
  assert.equal(validatePublishProject(legacy), true);
});


test('publish validation accepts v4 folders, terrain colour and bounded Lua source', () => {
  const project = {
    version: 4,
    entities: [{
      id: 1, active: true, name: 'Rotor',
      shape: 'block', color: '#9b7aff', material: 'plastic',
      parentId: 7, scriptSource: 'function onUpdate(dt)\n  part:Rotate(0, math.rad(45) * dt, 0)\nend',
      position: [0, 1, 0], rotation: [0, 0, 0], scale: [1, 1, 1]
    }],
    terrain: { enabled: true, width: 2, depth: 2, cellSize: 2, heights: [0, 0, 0, 0], color: '#4f956b' },
    folders: [{ id: 7, parentId: 0, name: 'Animated props' }]
  };
  assert.equal(validatePublishProject(project), true);
  assert.equal(validatePublishProject({
    ...project,
    entities: [{ ...project.entities[0], scriptSource: 'x'.repeat(4001) }]
  }), false);
  assert.equal(validatePublishProject({
    ...project,
    folders: [
      { id: 7, parentId: 8, name: 'One' },
      { id: 8, parentId: 7, name: 'Two' }
    ]
  }), false);
  assert.equal(validatePublishProject({ ...project, terrain: { ...project.terrain, color: 'green' } }), false);
});


test('publish validation caps nested folder depth', () => {
  const folders = Array.from({ length: 32 }, (_, index) => ({
    id: index + 1,
    parentId: index === 0 ? 0 : index,
    name: 'Folder ' + (index + 1)
  }));
  const project = {
    version: 4,
    entities: [{
      id: 1, active: true, name: 'Nested part', shape: 'block', color: '#ffffff', material: 'plastic',
      parentId: 32, scriptSource: '',
      position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1]
    }],
    terrain: { enabled: false, width: 2, depth: 2, cellSize: 2, heights: [0, 0, 0, 0], color: '#4f956b' },
    folders
  };
  assert.equal(validatePublishProject(project), true);
  assert.equal(validatePublishProject({ ...project, folders: [...folders, { id: 33, parentId: 32, name: 'Too deep' }] }), false);
});

test('Portal OWNER and ADMIN 2 receive different in-game powers; regular players do not', () => {
  const hub = new RoomHub();
  const owner = new FakePeer();
  const admin = new FakePeer();
  const player = new FakePeer();

  hub.createPublicRoom(owner, 'TheGlitchLord', 'admin-test-game', { id: 'owner-id', username: 'TheGlitchLord', role: 'owner' });
  hub.createPublicRoom(admin, 'Moderator', 'admin-test-game', { id: 'admin-id', username: 'Moderator', role: 'admin' });
  hub.createPublicRoom(player, 'Player', 'admin-test-game', { id: 'player-id', username: 'Player', role: 'player' });

  const ownerState = owner.last('room_created').players[0];
  const adminState = admin.last('room_created').players[0];
  const playerState = player.last('room_created').players[0];

  assert.equal(ownerState.isOwner, true);
  assert.equal(ownerState.isAdmin, true);
  assert.equal(ownerState.canFly, true);
  assert.equal(ownerState.immortal, true);
  assert.equal(adminState.isOwner, false);
  assert.equal(adminState.isAdmin, true);
  assert.equal(adminState.canFly, true);
  assert.equal(adminState.immortal, false, 'ADMIN 2 must not receive God mode');
  assert.equal(playerState.isAdmin, false);
  assert.equal(playerState.canFly, false);
  assert.equal(playerState.immortal, false);
});


test('OWNER and ADMIN 2 have separate server-enforced chat command permissions', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const owner = new FakePeer();
  const admin = new FakePeer();
  const player = new FakePeer();
  hub.createPublicRoom(owner, 'PortalOwner', 'admin-command-test', { id: 'owner-id', username: 'PortalOwner', role: 'owner' });
  const roomCode = owner.last('room_created').roomCode;
  hub.joinRoom(admin, roomCode, 'AdminTwo', 'admin-command-test', { id: 'admin-id', username: 'AdminTwo', role: 'admin' });
  hub.joinRoom(player, roomCode, 'RegularPlayer', 'admin-command-test', { id: 'player-id', username: 'RegularPlayer', role: 'player' });

  now += 900;
  hub.sendChat(admin, '/help');
  const adminHelp = admin.last('admin_command_result');
  assert.equal(adminHelp.success, true);
  assert.match(adminHelp.message, /ADMIN 2/);
  assert.doesNotMatch(adminHelp.message, /\/god/);
  assert.match(adminHelp.message, /\/ban/);
  assert.match(adminHelp.message, /\/bytes/);
  assert.match(adminHelp.message, /\/password/);
  assert.doesNotMatch(adminHelp.message, /\/fly/);

  now += 900;
  hub.sendChat(admin, '/god on');
  assert.equal(admin.last('admin_command_result').success, false);
  assert.equal(hub.rooms.get(roomCode).players.get(admin.last('room_joined').playerId).immortal, false);

  now += 900;
  hub.sendChat(admin, '/fly on');
  assert.match(admin.last('admin_command_result').message, /Unknown admin command/);

  now += 900;
  hub.sendChat(admin, '/kick PortalOwner');
  assert.match(admin.last('admin_command_result').message, /cannot kick|only kick/i);
  assert.equal(hub.rooms.get(roomCode).players.size, 3);

  now += 900;
  hub.sendChat(admin, '/announce Server rules are active.');
  assert.equal(admin.last('admin_command_result').success, true);
  assert.equal(player.last('chat_message').message.system, true);
  assert.match(player.last('chat_message').message.playerName, /ADMIN 2/);

  now += 900;
  hub.sendChat(player, '/god on');
  assert.equal(player.last('chat_rejected').type, 'chat_rejected');

  now += 900;
  hub.sendChat(owner, '/god off');
  assert.equal(owner.last('admin_command_result').godEnabled, false);
  assert.equal(owner.last('player_permissions').player.immortal, false);

  now += 900;
  hub.sendChat(owner, '/god on');
  assert.equal(owner.last('admin_command_result').godEnabled, true);

  now += 900;
  hub.sendChat(owner, '/kick AdminTwo');
  assert.equal(admin.last('admin_kicked').type, 'admin_kicked');
  assert.equal(hub.rooms.get(roomCode).players.size, 2);
});

test('OWNER-approved staff support takes over the same active player object and is visible to the room', () => {
  const hub = new RoomHub();
  const target = new FakePeer();
  const friend = new FakePeer();
  const staff = new FakePeer();
  hub.createPublicRoom(target,'TargetPlayer','support-takeover-game',{id:'target-id',username:'TargetPlayer',role:'player'});
  const roomCode = target.last('room_created').roomCode;
  hub.joinRoom(friend,roomCode,'Friend','support-takeover-game',{id:'friend-id',username:'Friend',role:'player'});
  const targetPlayerId = target.last('room_created').playerId;
  const originalPlayer = hub.rooms.get(roomCode).players.get(targetPlayerId);
  originalPlayer.state.position = [9,4,-3];
  originalPlayer.hasReceivedState = true;

  assert.equal(hub.takeOverSupportPlayer(staff,{
    id:'target-id',username:'TargetPlayer',role:'player',
    isStaffSupportSession:true,staffActorName:'PortalOwner'
  }),true);
  assert.equal(target.last('support_session_taken_over').type,'support_session_taken_over');
  assert.equal(staff.last('support_takeover_ready').type,'support_takeover_ready');
  assert.equal(staff.last('support_takeover_ready').gameId,'support-takeover-game');
  assert.equal(staff.last('support_takeover_ready').playerId,targetPlayerId);
  assert.equal(hub.rooms.get(roomCode).players.size,2,'takeover must reuse the existing player instead of creating a duplicate');
  assert.equal(hub.rooms.get(roomCode).players.get(targetPlayerId),originalPlayer);
  assert.equal(originalPlayer.socket,staff);
  assert.equal(originalPlayer.staffControlled,true);
  assert.equal(originalPlayer.staffOperatorName,'PortalOwner');
  assert.equal(friend.last('player_support_status').player.staffControlled,true);
  assert.equal(friend.last('player_support_status').player.staffOperatorName,'PortalOwner');
});

test('OWNER staff support can enter a public game as a player without receiving admin powers', () => {
  const hub = new RoomHub();
  const staff = new FakePeer();
  const supportAccount = {
    id:'target-id',username:'TargetPlayer',role:'player',
    isStaffSupportSession:true,staffActorName:'PortalOwner',staffActorRole:'owner'
  };

  hub.quickJoinPublicRoom(staff,'TargetPlayer','support-launch-game',supportAccount);
  const created = staff.last('room_created');
  assert.equal(created.gameId,'support-launch-game');
  const controlled = created.players.find((player) => player.playerId === created.playerId);
  assert.equal(controlled.name,'TargetPlayer');
  assert.equal(controlled.staffControlled,true);
  assert.equal(controlled.staffOperatorName,'PortalOwner');
  assert.equal(controlled.isAdmin,false);
  assert.equal(controlled.isOwner,false);
  assert.equal(controlled.canFly,false);
  assert.equal(controlled.immortal,false);
  assert.equal(controlled.rank,5);

  const friend = new FakePeer();
  hub.joinRoom(friend,created.roomCode,'Friend','support-launch-game',{id:'friend-id',username:'Friend',role:'player'});
  assert.equal(friend.last('room_joined').players.some((player) => player.staffControlled),true);
  assert.match(friend.last('room_joined').chatHistory[0].text,/controlled by Portal staff/);
});

test('staff support cannot create a duplicate target session or join a private room', () => {
  const hub = new RoomHub();
  const target = new FakePeer();
  const staff = new FakePeer();
  const supportAccount = {
    id:'target-id',username:'TargetPlayer',role:'player',
    isStaffSupportSession:true,staffActorName:'PortalOwner'
  };
  hub.createPublicRoom(target,'TargetPlayer','already-running',{id:'target-id',username:'TargetPlayer',role:'player'});
  assert.equal(hub.quickJoinPublicRoom(staff,'TargetPlayer','another-game',supportAccount),false);
  assert.match(staff.last('error').message,/already in a live Portal game/);

  const privateOwner = new FakePeer();
  const roomCode = hub.createRoom(privateOwner,'RoomOwner','private-game',false,{id:'owner-id',username:'RoomOwner',role:'owner'});
  const anotherSupport = new FakePeer();
  assert.equal(hub.joinRoom(anotherSupport,roomCode,'TargetPlayer','private-game',supportAccount),false);
  assert.match(anotherSupport.last('error').message,/only enter public Portal game servers/);
});

test('Portal admin flight moves vertically without gravity in the Player runtime', () => {
  const scene = { entities: [], terrain: { enabled: false } };
  const initial = createPlayer(scene);
  const flying = stepPlayer(scene, initial, { fly: true, flyVertical: 1 }, 0.05);
  assert.equal(flying.flying, true);
  assert.ok(flying.position[1] > initial.position[1], 'flight should move the player upward');
  assert.equal(flying.velocity[1], 0);
});

test('Portal admin immortality prevents Sky Islands fall and storm eliminations', () => {
  let now = 1000;
  const hub = new RoomHub({ now: () => now });
  const owner = new FakePeer();
  const regular = new FakePeer();
  hub.createPublicRoom(owner, 'TheGlitchLord', 'sky-islands-survival', { id: 'owner-id', role: 'owner' });
  const roomCode = owner.last('room_created').roomCode;
  hub.joinRoom(regular, roomCode, 'Player', 'sky-islands-survival', { id: 'player-id', role: 'player' });

  now += 8000;
  hub.tick();
  now += 50;
  assert.equal(hub.updateState(owner, {
    position: [0, -20, 0], yaw: 0, pitch: 0, walkPhase: 0, grounded: false
  }), true);
  assert.equal(owner.last('player_eliminated'), undefined, 'owner must not be eliminated for falling');
  assert.equal(owner.last('game_state').players.find((p) => p.name === 'TheGlitchLord').alive, true);
});

test('OWNER is Rank 1, ADMIN 2 is Rank 2, and regular players are Rank 5', async () => {
  const accounts = await readFile(new URL('server/accounts.js', root), 'utf8');
  const hub = await readFile(new URL('server/room-hub.js', root), 'utf8');
  const app = await readFile(new URL('portal-web/js/app.js', root), 'utf8');
  assert.match(accounts, /role === 'owner' \? 1 : role === 'admin' \? 2 : 5/);
  assert.match(accounts, /row\.admin_role === 'owner' \? 1 : row\.admin_role === 'admin' \? 2 : 5/);
  assert.match(accounts, /rank: isOwner \? 1 : 2/);
  assert.match(hub, /player\.adminRole === 'owner' \? 1 : player\.adminRole === 'admin' \? 2 : 5/);
  assert.match(app, /OWNER · Rank 1 · highest Portal rank/);
  assert.match(app, /ADMIN 2 · Rank 2 · second-highest rank/);
});

test('admin account APIs omit private email/password data and protect the configured owner', async () => {
  const accounts = await readFile(new URL('server/accounts.js', root), 'utf8');
  const adminListStart = accounts.indexOf("if (pathname === '/api/admin/accounts' && req.method === 'GET')");
  const actionStart = accounts.indexOf('const adminAccountAction');
  assert.ok(adminListStart >= 0 && actionStart > adminListStart);
  const adminList = accounts.slice(adminListStart, actionStart);

  assert.match(accounts, /CREATE TABLE IF NOT EXISTS portal_admin_roles/);
  assert.match(accounts, /CREATE TABLE IF NOT EXISTS portal_account_bans/);
  assert.match(accounts, /CREATE TABLE IF NOT EXISTS portal_admin_audit/);
  assert.match(accounts, /function configuredOwnerUsername\(\)/);
  assert.match(adminList, /a\.username_normalized <> \$1/);
  assert.doesNotMatch(adminList, /a\.email|email_normalized|password_hash/i);
  assert.match(accounts, /target\.username_normalized===configuredOwnerUsername\(\)/);
  assert.match(accounts, /target\.role === 'owner'/);
  assert.match(accounts, /const admin2Actions = \['ban','unban','bytes','password'\]/);
  assert.match(accounts, /canManageBytes: true, canResetPasswords: true/);
  assert.match(adminList, /\$3='owner' OR COALESCE\(ar\.role,'player'\)='player'/);
  assert.match(accounts, /actor\.role !== 'owner' && target\.role !== 'player'/);
  assert.match(accounts, /immortal: row\.admin_role === 'owner'/);
  assert.match(accounts, /target\.isSystemAccount/);
  assert.match(accounts, /DELETE FROM portal_sessions WHERE account_id=\$1/);
  assert.match(accounts, /portal_account_bans/);
  assert.match(accounts, /password_reset/);
  assert.match(accounts, /canManageAdmins: isOwner/);
  assert.match(accounts, /canDeleteAccounts: isOwner/);
  assert.match(accounts, /Only the Portal owner can permanently delete accounts/);
  assert.match(accounts, /action === 'delete'/);
  assert.match(accounts, /FOR UPDATE OF s, ar/);
  assert.match(accounts, /portal-deleted-account/);
  assert.doesNotMatch(accounts, /Only the Portal owner can delegate admin access/);
});


test('ADMIN 2 account commands use authenticated actions and keep passwords out of game chat', async () => {
  const app = await readFile(new URL('portal-web/js/app.js', root), 'utf8');
  const accounts = await readFile(new URL('server/accounts.js', root), 'utf8');
  const html = await readFile(new URL('portal-web/index.html', root), 'utf8');

  assert.match(app, /async function runAdminAccountChatCommand/);
  assert.match(app, /\/api\/admin\/accounts\?q=/);
  assert.match(app, /method: 'POST'/);
  assert.match(app, /window\.prompt\('New password for '/);
  assert.match(app, /This is sent securely and is not posted in chat/);
  assert.match(html, /\/bytes username amount/);
  assert.doesNotMatch(html, /\/fly \[on\|off\]/);
  assert.match(accounts, /const admin2Actions = \['ban','unban','bytes','password'\]/);
});

test('admin UI provides account moderation, Byte adjustment, password reset and game flight controls', async () => {
  const html = await readFile(new URL('portal-web/index.html', root), 'utf8');
  const app = await readFile(new URL('portal-web/js/app.js', root), 'utf8');
  const runtime = await readFile(new URL('portal-web/js/player-runtime.js', root), 'utf8');
  const hub = await readFile(new URL('server/room-hub.js', root), 'utf8');
  const server = await readFile(new URL('server/server.js', root), 'utf8');

  for (const id of ['adminView', 'adminAccountList', 'adminSearchInput', 'adminFlyToggle', 'adminImmortalStatus']) {
    assert.ok((html + app).includes('id="' + id + '"'), 'missing ' + id);
  }
  assert.match(app, /\/api\/admin\/accounts/);
  assert.match(app, /'ban'/);
  assert.match(app, /'bytes'/);
  assert.match(app, /'password'/);
  assert.match(app, /'grant-admin'/);
  assert.match(app, /if \(canManageBytes\)/);
  assert.match(app, /if \(canResetPasswords\)/);
  assert.match(app, /ADMIN 2 · Rank 2/);
  assert.match(hub, /Only the OWNER can use \/god/);
  assert.match(app, /'Delete account'/);
  assert.match(app, /canDeleteAccounts && info\.isOwner/);
  assert.match(app, /Type \$\{account\.username\} exactly/);
  assert.match(app, /flyVertical/);
  assert.match(runtime, /if \(input\.fly\)/);
  assert.match(hub, /Boolean\(player\.canFly && state\.flying\)/);
  assert.match(server, /peer\.portalAccount/);
});


test('non-admin browsers are not sent the Admin dashboard markup; the page mounts only after server verification', async () => {
  const html = await readFile(new URL('portal-web/index.html', root), 'utf8');
  const app = await readFile(new URL('portal-web/js/app.js', root), 'utf8');
  const accounts = await readFile(new URL('server/accounts.js', root), 'utf8');

  assert.ok(html.includes('<main id="adminView" class="browse-view portal-subpage admin-page" hidden aria-label="Admin dashboard"></main>'));
  assert.ok(!html.includes('id="adminAccountList"'));
  assert.ok(!html.includes('id="adminSearchInput"'));
  assert.ok(html.includes('id="adminNavButton" data-view="admin" hidden'));
  assert.ok(html.includes('id="adminMobileNavButton" data-view="admin" hidden'));
  assert.ok(app.includes('function mountAdminPage()'));
  const serverCheck = app.indexOf("await creatorApi('/api/admin/me')");
  const pageMount = app.indexOf('mountAdminPage();', serverCheck);
  assert.ok(serverCheck >= 0 && pageMount > serverCheck, 'dashboard markup must mount after the authenticated server check');
  assert.ok(app.includes('function clearAdminPage()'));
  assert.ok(app.includes("if (wasOnAdminPage) setView('discover')"));
  assert.ok(accounts.includes("const actor = await getAdminActor(db, req);"));
  assert.ok(accounts.includes("if (!actor) { send(res, 403, { error: 'Admin access is required.' }); return true; }"));
});


test('ADMIN 2 support access requires OWNER approval and live play takeover is multiplayer-only', async () => {
  const accounts = await readFile(new URL('server/accounts.js', root), 'utf8');
  const app = await readFile(new URL('portal-web/js/app.js', root), 'utf8');
  const server = await readFile(new URL('server/server.js', root), 'utf8');
  const hub = await readFile(new URL('server/room-hub.js', root), 'utf8');
  assert.match(accounts, /CREATE TABLE IF NOT EXISTS portal_admin_support_requests/);
  assert.match(accounts, /actor\.role !== 'admin'/);
  assert.match(accounts, /OWNER does not need to request support access/);
  assert.match(accounts, /Only OWNER can approve or reject support requests/);
  assert.match(accounts, /NOW\(\)\+INTERVAL '15 minutes'/);
  assert.match(accounts, /Only OWNER can open support views without approval/);
  assert.match(accounts, /r\.requested_by=\$2 AND r\.status='approved'/);
  assert.match(accounts, /r\.access_expires_at>NOW\(\)/);
  assert.match(accounts, /support_view_opened/);
  assert.match(accounts, /getAdminSupportAccount/);
  assert.match(app, /Request support access/);
  assert.match(app, /Open support view/);
  assert.match(app, /ADMIN 2 support requests awaiting approval/);
  assert.match(app, /Request support access/);
  assert.match(app, /Play as this player/);
  assert.match(app, /startAdminSupportGame/);
  assert.match(app, /quickJoinPublicRoom\(getPlayerDisplayName\(\), getMultiplayerRoomGameId\(game\.id\)\)/);
  assert.match(app, /takeOverSupportPlayer/);
  assert.match(app, /STAFF CONTROL/);
  assert.match(server, /\['quick_join_public','join'\]\.includes\(message\.type\)/);
  assert.match(hub, /alreadyPlaying/);
  assert.match(accounts, /CREATE TABLE IF NOT EXISTS portal_admin_support_sessions/);
  assert.match(accounts, /isStaffSupportSession/);
  assert.match(accounts, /portal_admin_support_sessions/);
  assert.match(server, /message.type === 'support_takeover'/);
  assert.match(hub, /takeOverSupportPlayer\(/);
});

test('account deletion is owner-only, confirmation-gated, and protects internal accounts', async () => {
  const accounts = await readFile(new URL('server/accounts.js', root), 'utf8');
  const app = await readFile(new URL('portal-web/js/app.js', root), 'utf8');
  const actionStart = accounts.indexOf('const adminAccountAction');
  const actionEnd = accounts.indexOf("if (pathname === '/api/bytes/wallet'", actionStart);
  const action = accounts.slice(actionStart, actionEnd);

  assert.match(action, /action === 'delete' && actor\.role !== 'owner'/);
  assert.match(action, /confirmation !== target\.username/);
  assert.match(action, /lockedTarget\.role === 'owner'/);
  assert.match(action, /lockedTarget\.isSystemAccount/);
  assert.match(action, /UPDATE portal_bytes_transactions/);
  assert.match(action, /UPDATE portal_publish_requests SET reviewed_by=NULL/);
  assert.match(action, /DELETE FROM portal_accounts WHERE id=\$1/);
  assert.match(action, /COMMIT/);
  assert.match(app, /if \(canDeleteAccounts\)/);
  assert.match(app, /window\.confirm\(warning\)/);
  assert.match(app, /window\.prompt\(\`Type \$\{account\.username\}/);
});


test('staff play mode shows a live expiry countdown and describes limited access accurately', async () => {
  const app = await readFile(new URL('portal-web/js/app.js', root), 'utf8');
  assert.match(app, /function formatSupportPlayTimeLeft/);
  assert.match(app, /ENDS IN/);
  assert.match(app, /supportPlayCountdownTimer/);
  assert.match(app, /Staff play is limited to the multiplayer game session/);
  assert.doesNotMatch(app, /Support views are read-only/);
  assert.doesNotMatch(app, /never sign in as the player/);
});
