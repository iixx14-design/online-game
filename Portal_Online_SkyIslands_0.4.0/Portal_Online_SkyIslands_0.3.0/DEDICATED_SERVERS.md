# Portal dedicated game-server deployment

Portal uses a shared PostgreSQL control plane and separate WebSocket game-server processes. Each game-server process runs its own RoomHub and reports its own endpoint, capacity, heartbeats, and room memberships to the Portal API. The API can then place a player on the correct process and route a friend back to the same room.

## What is in this branch

- server/game-server.js: dedicated WebSocket process. It registers itself, validates short-lived one-use join reservations against the Portal API, hosts rooms, records memberships and sends heartbeats.
- server/platform-services.js: shared server registry, matchmaking, reservations, and membership control-plane routes.
- portal-web/js/multiplayer.js: web client that asks Portal for a server assignment and then connects to that process.
- scripts/provision-game-servers.mjs: Render service provisioner. It finds published/approved games from /api/catalog, checks existing Render services, and creates one isolated Render Web Service per game-server process.
- tests/game-server.test.mjs: starts the real game-server process against a local mock control plane and checks registration, authenticated one-use joining, room creation, membership recording, heartbeats and disconnect cleanup.
- tests/game-server-provisioner.test.mjs: tests Render service generation and checks that dry-run never sends a create request.

The production `render.yaml` and the separate `render.preview.yaml` are source configuration, not proof of a live deployment. For the safe, non-production setup, follow `PREVIEW_DEPLOYMENT.md`.

## Provisioning more games

The provisioner reads only approved public games from the Portal catalogue. Each generated Render service uses a unique service name and process ID; it is not a multi-replica Render service sharing one endpoint.

**Dry run first** (the default, no Render resources are created):

    npm run provision:game-servers

Limit the dry run to one game:

    npm run provision:game-servers -- --game=sky-islands-survival

After the configuration is in place, create the Free services:

    npm run provision:game-servers -- --apply

To add another separate process for each game, raise the requested total. Existing services are skipped, so running this later with instances=2 adds only the second process:

    npm run provision:game-servers -- --apply --instances=2

You can also run the manual **Provision Portal game servers** workflow in GitHub Actions. It uses the same script and creates Free services only. The optional game ID limits the run to one published world; the instances choice is the total desired per game.

### Render/API configuration for the provisioner

The provisioner runs locally or in GitHub Actions, not inside the public Portal web process. Never put a Render API key in browser code or in the Portal web service.

For local use, set these environment variables in the trusted terminal that runs the script:

- PORTAL_RENDER_API_KEY: a Render API key.
- PORTAL_RENDER_OWNER_ID: the workspace ID from Render workspace settings.
- PORTAL_PUBLIC_API_URL: the HTTPS Portal API URL that exposes the current /api/catalog endpoint.
- PORTAL_ALLOWED_ORIGIN: the HTTPS website origin that players use.
- PORTAL_SERVER_REGISTRATION_TOKEN: the same long random secret configured on the Portal API service. Keep it secret.
- Optional: PORTAL_RENDER_REPO_URL, PORTAL_RENDER_BRANCH, PORTAL_GAME_SERVER_REGION, PORTAL_GAME_SERVER_CAPACITY, PORTAL_GAME_SERVER_INSTANCES.

For GitHub Actions, add repository secrets PORTAL_RENDER_API_KEY, PORTAL_RENDER_OWNER_ID, and PORTAL_SERVER_REGISTRATION_TOKEN. The repository workflow hard-codes the preview API/origin and preview server-name suffix; no Actions variables are needed. See `PREVIEW_DEPLOYMENT.md`.

The script is deliberately locked to Render's **Free** plan. It will refuse a paid-plan setting rather than create billable compute. Provisioning a service still consumes workspace free-service quota and can be rejected by Render if the workspace reaches its limits. The script first lists existing Render services and skips matching service names. It defaults to a dry-run; --apply is required for actual creation.

The production Blueprint's initial Sky Islands service uses the production name `portal-game-sky-islands-survival-01`. The preview Blueprint uses `portal-game-sky-islands-survival-preview-01`; the provisioner has a separate preview suffix so it will not confuse production and preview processes.

## Required configuration

On the Portal web/API service:

- DATABASE_URL: PostgreSQL connection string.
- PORTAL_DB_SCHEMA: optional lowercase schema identifier used to isolate a preview database namespace (the schema is created automatically). For the preview Blueprint this is `portal_preview`.
- PORTAL_SERVER_REGISTRATION_TOKEN: a long random secret, at least 32 characters.

On every dedicated game-server service:

- PORTAL_PUBLIC_API_URL: HTTPS URL of the Portal web/API service.
- PORTAL_ALLOWED_ORIGIN: exact HTTPS website origin used by players.
- PORTAL_SERVER_REGISTRATION_TOKEN: **exactly the same secret** as on the Portal API service.
- PORTAL_GAME_ID: ID of an approved, public Portal game.
- PORTAL_SERVER_REGION: for example frankfurt.
- PORTAL_SERVER_PROCESS_ID: unique stable ID for this process.
- PORTAL_SERVER_CAPACITY: maximum concurrent players registered by the process (up to 100). A room is still limited to 8 players (4 for Sky Islands Survival).
- PORTAL_SERVER_PUBLIC_URL: optional explicit public HTTPS URL. Render's RENDER_EXTERNAL_URL is used when this is not supplied.

For a service created by the provisioner, these variables are generated automatically. For a manually created service, keep the process ID unique for every service.

## How a join works

1. A signed-in player can browse healthy public servers with GET /api/games/:gameId/servers. Quick Play uses POST /api/matchmaking/allocate; a private-room join uses POST /api/matchmaking/rooms/:roomCode/allocate.
2. Portal picks a healthy registered process and issues a short-lived, single-use reservation. The raw token is returned only to the intended player; PostgreSQL stores its hash.
3. The client connects to that process's secure WebSocket endpoint and sends server_auth with the reservation ID and token.
4. The dedicated process validates the reservation using its server-only API credential. The account ID and username are obtained from PostgreSQL, not trusted from the client.
5. The process creates or joins a room, stores its active room membership and room code in PostgreSQL, broadcasts game state, and sends a heartbeat every 10 seconds.
6. On disconnect, the process removes that membership. On restart it clears stale memberships/reservations because the actual RoomHub room state is in that process's memory.

The Portal server control plane also exposes room-code allocation for friend joins. Friendship and block relationships are checked before a friend receives a reservation for the room's process.

## Capacity and limitations

Each game-server process has its own in-memory room state. PostgreSQL is shared for the service directory, short-lived reservations, and routing memberships; it does not store or replicate live world simulation state. A room is hosted by one process and friend joins are routed back to that process. Do not configure multiple Render replicas behind one shared service URL: the client must connect to the exact process that owns the room.

The provisioner can create additional isolated processes on demand, but this is **manual provisioning**, not automatic autoscaling. Portal currently does not watch queue depth and create new services automatically. The configured Free plan does not provide an always-on production fleet; separate services can spin down while idle. Render documents that a free web service spins down after 15 minutes without inbound traffic and takes about a minute to start again. Active WebSocket message traffic can keep it awake. See https://render.com/docs/free.

For stable, always-on public hosting, the game-server services will eventually need an always-on deployment plan, operational monitoring, backup/restore and load testing. The provisioner is intentionally not allowed to select a paid plan.

## Validation

- Run npm test from the Portal project directory.
- tests/game-server.test.mjs starts the separate process locally and tests the actual websocket join flow against a mock control plane.
- tests/game-server-provisioner.test.mjs tests the provisioning dry run and mocked Render API create requests.
- GitHub Actions runs the Portal platform tests. A passing test run is not evidence that a Render service is deployed or publicly reachable; check the Render dashboard and test /healthz after deploying.
