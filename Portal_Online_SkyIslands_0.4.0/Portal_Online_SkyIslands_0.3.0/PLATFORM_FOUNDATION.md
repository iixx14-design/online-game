# Portal platform services — development branch

Portal is the multi-game platform project. Sky Islands Survival remains one sample game. This branch is an implementation foundation and has **not** been merged or deployed to the live Render service.

## Implemented code on this branch

### Accounts and security
- PostgreSQL-backed registration, browser login, native bearer-token login, logout, device sessions, per-session revocation and global logout.
- Argon2id password hashing; opaque random browser/native session tokens are stored as SHA-256 hashes.
- Browser sessions use HttpOnly/SameSite cookies; native tokens are stored by Portal Player using Expo SecureStore.
- TOTP authenticator setup with AES-256-GCM encrypted secrets, login verification, and password+code checks to disable.
- Email verification and password-reset token APIs with one-use, expiring tokens.
- Account deletion soft-disables and anonymizes account access, revokes sessions and removes profile/friend data.
- Browser and native clients share the account system. Native WebView hand-off creates a short-lived HttpOnly session and revokes it on app sign-out/reopen.

### Friends and multiplayer prototype
- Friend requests, accept/decline/cancel, remove and block.
- In-process live presence for players in the existing WebSocket room service; a friend list can show their active game/room and call a friend-only join endpoint.
- Public Quick Play and private rooms.
- Production browser WebSocket upgrades require a same-origin HTTPS request and valid account session.
- The current RoomHub remains process-memory based. It is not a distributed room service and loses rooms on restart.

### Creator and moderation services
- Developer draft creation and versioning through JSON scene documents.
- Submit-for-review workflow; new/updated worlds are private/pending until moderator approval.
- Moderator/admin game queue with approve/reject/disable decisions and an audit log.
- Player reports and moderator report decisions.
- PORTAL_ADMIN_EMAILS can bootstrap explicitly configured moderator/admin emails on their next authenticated platform request.

### Bytes and marketplace
- Wallet and ledger tables with a separate buyer balance and developer earnings balance.
- Stripe Checkout session creation and signed webhook processing to credit Bytes idempotently.
- Game purchase transaction checks buyer balance, prevents self-purchases/duplicate ownership, deducts the price, credits 80% to developer earnings and records the remaining 20% as platform revenue.
- The checkout pack catalogue is controlled by PORTAL_BYTES_PACKS_JSON.
- The game scene endpoint enforces ownership for paid games.

Bytes are purchased with money; there is no gameplay-earned currency and no developer cashout implementation in this branch.

### Dedicated game processes and Render provisioning
- A separate Node.js WebSocket game-server process lives in server/game-server.js. It registers its public endpoint, consumes one-use hashed join tickets, hosts its own rooms, records membership and sends heartbeats.
- The Portal API uses PostgreSQL as the shared control plane for server discovery, capacity, short-lived reservations, player membership and room-code routing. The actual live RoomHub simulation remains local to each dedicated process; clients are assigned to the exact process that owns their room.
- Quick Play selects an available healthy process. Friend-room joining uses the stored room membership to direct the friend to the same process.
- scripts/provision-game-servers.mjs lists approved public catalogue games, checks existing Render services and can create one isolated service per game-server process. It defaults to a dry run and refuses paid Render plans.
- A manual GitHub Actions workflow can run the same provisioner. The Render Blueprint declares the Portal API and the first Sky Islands server process.
- The dedicated server /healthz endpoint reports 503 until it has successfully registered with the Portal control plane.

This is a functioning dedicated-process and provisioning path, but it is not yet a production fleet: the branch has not been deployed to Render, no new services have been provisioned from it, and server creation is manual rather than automatic autoscaling. PostgreSQL stores routing/control-plane records, not replicated live simulation state. Render Free services can sleep when idle, so this is a preview/hobby deployment rather than guaranteed 24/7 hosting.

### Portal Studio
- A Windows/macOS/Linux Electron desktop app under portal-studio/.
- Local editable version 3 `.cpworld` project files; object hierarchy, add/duplicate/delete, a WebGL 3D viewport, selection outline and X/Y/Z move gizmo; blocks, spheres, cylinders and wedges; per-object colour and standard/matte/metal/glass/neon materials; numeric transform inspector; heightmap terrain raise/lower brush; open/save and moderated publishing. Portal Player's parser, renderer and the publish-to-CPWORLD conversion also preserve these new properties.
- One-time code pairing connects Studio to a verified Portal account without entering the Portal password into the desktop app.
- The Play button opens a separate local playtest using Portal Player's renderer and movement physics; it does not publish or start multiplayer. Rotation and scale gizmos, terrain smoothing/painting, advanced material rendering, asset import, scripting/debugging, animation tools and full production engine workflows remain future work. Round-part player collisions now use a rounded footprint; wedge and other advanced collision behaviour still needs refinement.

### Portal Player
- Native Expo app in the separate iixx14-design/Poral-Player repository and branch portal-native-account-integration.
- Account login with optional authenticator code, secure token storage, friends and Quick Play/private-room entry points.
- The authenticated WebView session exchange lets the existing browser game client share the signed-in account.
- GitHub Actions validates TypeScript and creates an Expo web export. A signed Android/iOS release build has not yet been produced.

## API outline

Browser/native auth:
- POST /api/auth/register, POST /api/auth/login, GET /api/auth/me, POST /api/auth/logout
- POST /api/auth/native-login, POST /api/auth/native-logout, GET /api/auth/native-webview
- GET /api/auth/sessions, DELETE /api/auth/sessions/:id, POST /api/auth/logout-all

Account security:
- POST /api/security/email/resend, POST /api/security/email/verify
- POST /api/security/password/forgot, POST /api/security/password/reset
- POST /api/security/2fa/setup, POST /api/security/2fa/enable, POST /api/security/2fa/disable
- POST /api/security/account/delete

Social:
- GET /api/friends, POST /api/friends/requests
- POST /api/friends/requests/:id/accept|decline|cancel
- DELETE /api/friends/:id, POST /api/friends/:id/join
- POST /api/blocks/:id, DELETE /api/blocks/:id

Creator/moderation:
- GET /api/catalog, GET /api/games/:id/scene
- GET|POST /api/developer/games, POST /api/developer/games/:id/submit
- POST /api/developer/games/:id/versions
- GET /api/moderation/games, POST /api/moderation/games/:id/decision
- POST /api/reports/users, GET /api/moderation/reports, POST /api/moderation/reports/:id/decision

Bytes:
- GET /api/bytes/packs, GET /api/bytes/wallet, POST /api/bytes/checkout
- POST /api/webhooks/stripe, POST /api/games/:id/purchase

Server control plane:
- POST /api/servers/register, POST /api/servers/:id/heartbeat
- POST /api/matchmaking/allocate, POST /api/matchmaking/reservations/consume, POST /api/matchmaking/leave

Studio pairing:
- POST /api/studio/pair, POST /api/studio/connect

## Render environment configuration

The server runs migration 002 idempotently at service startup (alongside migration 001). Configure these values under the Render web service's Environment tab. Keep credentials in Render's secret environment fields; never put them in the repository or send them in chat.

Required for persistent account/services:
- DATABASE_URL: Render PostgreSQL internal connection string.
- PORTAL_DB_SCHEMA: optional lowercase PostgreSQL schema name. When set, every application connection is scoped to this schema and the app creates it before running migrations. The preview Blueprint uses `portal_preview`; it is a separate logical namespace, not a separate database.

Required for email verification and password resets:
- PORTAL_PUBLIC_URL: the public HTTPS address of the Portal website.
- SMTP_HOST, SMTP_PORT, SMTP_FROM; plus SMTP_USER and SMTP_PASS when the provider requires authentication.
- SMTP_SECURE: true for direct TLS, otherwise false when using STARTTLS on the configured port.

Required to activate two-factor setup:
- PORTAL_TOTP_ENCRYPTION_KEY: base64 encoding of exactly 32 random bytes. Generate it on a trusted local machine and store it as a secret in Render.

Required to activate Bytes checkout:
- STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET.
- PORTAL_BYTES_PACKS_JSON: JSON array of operator-defined packs. Example format:
  [{"id":"starter","name":"500 Portal Bytes","bytes":500,"priceMinor":499,"currency":"eur"}]
- Configure the Stripe webhook destination as https://<your-portal-host>/api/webhooks/stripe for checkout completion and expiry events.

Required for moderation administration:
- PORTAL_ADMIN_EMAILS: comma-separated email addresses of the initial trusted administrator accounts.

Required for dedicated-server registration:
- PORTAL_SERVER_REGISTRATION_TOKEN: a long random secret shared only with game-server agents.

The render.yaml declares these settings as manual environment entries; it does not invent or store service credentials. Stripe, SMTP and game-server hosting providers must be separately configured by the account owner.

## Remaining production work and limitations

- The branch has not been merged or deployed to Render; database migrations, account emails, checkout, WebSocket auth and UI have not been smoke-tested against the live service.
- Email/password flows depend on a working SMTP provider and public URL.
- Stripe code depends on a Stripe account, configured products/pack policy, secret keys and a real webhook setup. No real-money charge has been executed or verified here.
- The Bytes ledger has no developer cashout system, chargeback/dispute automation or financial reconciliation UI.
- The dedicated-server registry has no running isolated game fleet, process orchestrator, Redis/shared room state, health scheduler, or multi-region infrastructure. Current rooms and direct joins are process-local.
- Portal Studio is an early desktop object editor, not a complete 3D engine or full game-authoring suite.
- Portal Player needs an EAS/Expo signed Android/iOS build, device testing, store metadata and platform review before public distribution.
- Security review, distributed rate limiting, abuse detection, moderation staffing, backups, observability and restore tests are still required before public launch.

## Verification

GitHub Actions runs the server test suite and the Studio Windows installer build on this branch. Portal Player has a separate CI workflow for TypeScript checking and Expo web export. Passing CI does not equal a production deployment or real payment/email verification.
