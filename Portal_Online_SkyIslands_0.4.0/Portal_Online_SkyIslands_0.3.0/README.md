# Portal Online Play 0.4.0 — Sky Islands Survival

A mobile-friendly Portal browser game and WebSocket room server, prepared for a small remote friend playtest.

## What's included

- Portal browser game catalogue and responsive game screen.
- Browser-owned WebGL renderer with smoother third-person camera follow, improved lighting/fog and touch controls.
- Existing Portal First World and Sky Platforms sample scenes.
- New **Sky Islands Survival** game: four floating island starts, reachable cloud stepping stones, treasure caches, collectible bridge blocks, shared cloud-step construction, a closing storm and a last-survivor round.
- Private room codes for up to eight players in standard sample worlds; Sky Islands Survival supports up to four players so each player gets a dedicated island start.
- Server-managed Sky Islands round phase, countdown, cache rewards, bridge placement, storm timer and elimination/winner messages.
- Camera-relative player movement, smooth avatar turning and corrected forward/back limb animation.
- Player movement replication over WebSockets.
- Application-level 20-second heartbeat for hosted services.
- One-process HTTP + WebSocket server; no third-party npm packages.
- Render Blueprint (`render.yaml`) for an online prototype deployment in Frankfurt.

## Important scope

This is a **friend-playtest prototype**, not a production public game platform. The account API and Player sign-in screens are now present, but require a configured PostgreSQL database. It still has no email verification or recovery, no chat or voice chat, no Byte wallet or purchases, no public matchmaking, and no persistent room storage. Room codes are private invite links, but anyone who receives a code can join that room. Use nicknames, not real names or contact details.

Sky Islands Survival is a non-weapon island survival challenge. Players search caches for bridge blocks, build toward the centre and stay inside the shrinking safe area. Players who fall below the arena or remain outside the storm are eliminated. Floating-island maps no longer have an invisible world-wide floor. The server manages the round state and economy of bridge blocks, but player movement is still client-reported and is not suitable for competitive anti-cheat or public ranked play.

## Run locally

Requirements: Node.js 20+ (Node 22 recommended). There are no npm dependencies to install.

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

## Health check

`GET /healthz` returns basic service health, uptime, active room count and player count. Do not expose private player data; no real user accounts exist in this prototype.

## Tests

Run:

```sh
npm test
```

Tests cover scene parsing, movement/collision basics, Bytes display formatting, private room creation/joining, rate-limited state relay, heartbeat, server HTTP/WebSocket flow, Sky Islands countdown, cache distance checks, bridge-block rewards, shared bridge placement, falling elimination and winner announcement.

## Avatar-item upload fee policy

The configured submission fee is **10 Bytes per face or hair item** and **25 Bytes per torso, pants, or accessory item**. The fee applies to each individual avatar item. Draft uploads and previews are free. The applicable fee is reserved when a creator submits an item for moderation; approval captures the fee, while rejection or cancellation before review releases it. A submission must be refused when the account cannot cover the applicable fee.

This is policy configuration only at present. The live fee cannot be charged until Portal has authenticated accounts, a persistent Bytes ledger, transactional balance operations, upload storage, and a Portal Studio upload screen. Do not treat this configuration as a working payment or upload endpoint.


## Portal accounts (early implementation)

The backend now includes:
- `POST /api/accounts/register` with username, email and password.
- `POST /api/accounts/login` with email or username and password.
- `GET /api/accounts/me` using an `Authorization: Bearer <session-token>` header.
- `POST /api/accounts/logout` to revoke the current session.
- PostgreSQL tables for accounts and hashed, expiring sessions.
- Scrypt password hashing, SHA-256 session-token hashes, bounded JSON request bodies and per-IP registration/login rate limits.

### Required database configuration

Set the Render web service environment variable `DATABASE_URL` to the connection string of a PostgreSQL database you control. Keep the connection string private; never put it in the app source or send it in chat. On startup the backend creates the required account/session tables. Without `DATABASE_URL`, account routes intentionally return HTTP 503 and registration/login will not work.

The Player app now contains sign-in and account-creation screens and stores the returned session token in its private app storage. It restores the session on launch and can sign out.

### Not implemented yet

This is the first account foundation, not the finished identity system. Email verification, password reset/recovery, multi-factor authentication, account deletion, moderation/admin tools, and persistent Bytes wallets are not implemented. Do not treat email ownership as verified. Before public launch, add email verification and recovery through a properly configured mail provider, stronger abuse controls, monitoring, and a reviewed privacy policy.


### Admin Voice Lounge relay setup

The Admin Voice Lounge uses an authenticated TURN relay for reliable two-way WebRTC audio. Configure the Render service environment variable `TURNIX_API_TOKEN` with a project API token from the TURN provider. Keep this value in Render's environment settings only; never put it in browser JavaScript, the repository, or a chat message. Portal validates the signed-in admin session before issuing short-lived ICE credentials, and each peer connection requests its own credentials. Relay-only ICE is enabled so the browsers do not exchange direct peer connection candidates.

The provider's free tier currently includes 10 GB of relayed traffic per month with no credit card required; when the free allowance is exhausted, new credential requests are rejected rather than charged as overage. See the provider's current [usage limits](https://turnix.io/docs/concepts/usage-limits) and [API authentication guide](https://turnix.io/docs/api-reference/authentication).
