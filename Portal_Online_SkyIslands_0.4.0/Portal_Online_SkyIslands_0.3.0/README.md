# Portal — Platform Development

Portal is the multi-game platform project. The browser player, account system, social layer and multiplayer services are shared platform infrastructure; **Sky Islands Survival is only a sample/test game**, not the identity or purpose of Portal.

## What's included

- Portal browser game catalogue and responsive game screen.
- Browser-owned WebGL renderer with smoother third-person camera follow, improved lighting/fog and touch controls.
- Existing Portal First World and Sky Platforms sample scenes.
- New **Sky Islands Survival** game: four floating island starts, reachable cloud stepping stones, treasure caches, collectible bridge blocks, shared cloud-step construction, a closing storm and a last-survivor round.
- Private room codes for up to eight players in standard sample worlds; Sky Islands Survival supports up to four players so each player gets a dedicated island start.
- Portal accounts with PostgreSQL persistence, Argon2id password hashing, secure browser sessions, session revocation and device/session management.
- Friend requests, incoming/outgoing request management, friend removal and blocking.
- Public quick play that joins an available public room for the selected game or creates one if none is available.
- Server-managed Sky Islands round phase, countdown, cache rewards, bridge placement, storm timer and elimination/winner messages.
- Camera-relative player movement, smooth avatar turning and corrected forward/back limb animation.
- Player movement replication over WebSockets.
- Application-level 20-second heartbeat for hosted services.
- Node.js HTTP + WebSocket server with PostgreSQL-backed platform services.
- Render Blueprint (`render.yaml`) for an online prototype deployment in Frankfurt.

## Current platform scope

The development branch contains substantially more than the original sample-game prototype:

- Browser account registration/login, PostgreSQL sessions, device revocation and global logout.
- Native Portal Player account integration with secure token storage, friends and Quick Play.
- Email verification, password recovery, authenticator-based two-factor security and account deletion APIs.
- Online friend presence and direct joining for rooms hosted by the current single-process WebSocket service.
- Portal Studio desktop app with editable world files, hierarchy, transform inspector, save/open and account-paired publishing.
- Creator drafts/versioning, submission for moderation, moderator decisions and player reports.
- Bytes wallet/ledger, Stripe Checkout integration points, paid-game ownership checks and the developer 80% revenue share.
- Dedicated-server registration/heartbeat, capacity allocation and reservations as a server control-plane foundation.

These features are in active development and CI-tested in their respective projects, but the development branch has **not** been merged or deployed to the live Render service. External mail, Stripe and server hosting still require provider credentials and production configuration.

The desktop editor is an early object editor with an isometric canvas preview, not a complete 3D engine. The native app currently passes TypeScript and Expo web-export CI, but a signed iOS/Android release build and physical-device validation are still required.

The dedicated-hosting path now includes a separate WebSocket game-server process, PostgreSQL server registry/reservations/membership, direct friend-room routing, a Render Free-only provisioner, and a manual GitHub Actions workflow that can create one isolated service per approved public game process. Each service runs its own in-memory RoomHub; PostgreSQL is the shared control plane, not a replicated simulation store. Provisioning is manual, not automatic autoscaling. The development branch has not been deployed or used to create additional live Render services yet. Render Free services can sleep when idle, so this is not guaranteed 24/7 hosting. Player movement is still client-reported and is not suitable for competitive anti-cheat or public ranked play. Complete a security review, production smoke test, backup/restore test and load test before public launch.

## Run locally

Requirements: Node.js 20+ (Node 22 recommended) and PostgreSQL for account, friend and session APIs. Install dependencies with `npm install`. Set `DATABASE_URL` in the server environment to the PostgreSQL connection string; never commit or share that secret.

1. Extract the ZIP.
2. Double-click `START_PORTAL_MOBILE_SERVER_WINDOWS.bat`.
3. For local testing, keep the PC and both phones on the same Wi-Fi and allow Node.js on Private networks only if Windows Firewall asks.
4. Open the LAN URL printed by the server on both phones.
5. Open **Sky Islands Survival** on both devices.
6. On one phone, tap **Friends**, enter a nickname, and create a room.
7. Share the invite link or six-character room code with your friend.
8. The game starts an eight-second countdown after the second player joins.

Alternatively, from a terminal in this folder:

```sh
npm test
npm start
```

## Play Sky Islands Survival

- Move with the left mobile joystick (or WASD on desktop).
- Drag the right side of the game view to look around.
- Tap **JUMP** (or press Space).
- Once the round starts, move near a treasure cache and tap **OPEN CACHE** (desktop: `E`).
- Each cache awards eight bridge blocks, shared to everyone in the room.
- Aim toward the centre and tap **BUILD STEP** (desktop: `Q`) to place a cloud bridge block in front of your character.
- Stay on the islands and move toward the centre before the storm closes in.
- Last surviving player wins.

There are four island starts and four one-use caches. A cache can only be opened by a player standing near it. The server checks the player's latest reported position before awarding blocks or accepting a bridge placement.

## Deploy online with Render

The project includes `render.yaml`. It defines one Node web service in Frankfurt, uses `npm test` as the deploy build check, starts the server with `npm start`, and checks `/healthz`. The same service serves the website and its `/multiplayer` WebSocket endpoint, so browsers automatically use `wss://` when the website is loaded over HTTPS.

An adult should own/manage the hosting account and review any service settings and usage limits. Do not enter payment details or upgrade a plan for this prototype.

### Publish the source repository

1. Create a **private** Git repository for this project (or use an existing private repository).
2. Upload the contents of this folder to the repository root. `package.json`, `render.yaml`, `server/`, `portal-web/`, and `tests/` must be at the root level.
3. Commit the files to the repository's default branch.

### Create the Render service

1. Sign in to Render with the adult managing the hosting account.
2. Choose **New → Blueprint**.
3. Connect the private repository containing this `render.yaml`.
4. Review the proposed service. It should be named `portal-friends-play`, use Node, region `Frankfurt`, and plan `Free`.
5. Deploy the Blueprint.
6. When deployment succeeds, open the assigned `https://....onrender.com` address.
7. Open that same address on both phones. Because the player uses the current page's origin, its WebSocket automatically connects to the hosted server over secure WebSockets.

Render's free web services support WebSockets, but they sleep after 15 minutes without inbound HTTP or WebSocket messages and can take about a minute to wake. The client sends a heartbeat every 20 seconds while connected. Render free services have an ephemeral filesystem and may restart; all active rooms and matches are held in memory and will be lost after a restart, sleep/restart cycle or redeploy. Free hosting is for testing only, not reliable production hosting.

If the first page load shows a host wake-up screen, wait for the service to start and refresh once. If the deployment fails, check the Render deploy logs; the `npm test` command must pass before the service starts.

## ## Health check

`GET /healthz` returns basic service health, uptime, active room count and player count. Account and social endpoints are under `/api/auth/*`, `/api/friends*` and `/api/blocks/*`.

## Tests

Run:

```sh
npm test
```

Tests cover account registration/login/session lifecycle, friend requests/acceptance/blocking, browser UI syntax, scene parsing, movement/collision basics, Bytes display formatting, private room creation/joining, public quick-play matchmaking, rate-limited state relay, heartbeat, server HTTP/WebSocket flow, Sky Islands countdown, cache distance checks, bridge-block rewards, shared bridge placement, falling elimination and winner announcement.

## Safe preview deployment

For the separate non-production Render setup, use [PREVIEW_DEPLOYMENT.md](./PREVIEW_DEPLOYMENT.md) and the dedicated `render.preview.yaml` Blueprint. Do not deploy the production `render.yaml` to create a preview.
