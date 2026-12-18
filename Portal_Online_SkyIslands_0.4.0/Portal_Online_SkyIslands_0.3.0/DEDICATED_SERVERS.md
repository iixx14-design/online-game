# Portal dedicated game-server deployment

This branch adds a separate dedicated game-server process. The Portal web service remains the authentication, catalogue, matchmaking and database control plane; game-server instances host live WebSocket rooms.

## Services

- `portal-friends-play`: the existing Portal website and API, backed by PostgreSQL.
- `portal-game-server`: a separately deployed Node.js WebSocket game process. It registers itself with the Portal API, receives one-use player reservations, runs rooms, and reports health and player counts.

The Render Blueprint now declares both services. This is a deployment definition, not proof that the service is deployed. The branch must be deployed through Render before clients can use the dedicated-server allocation path.

## Required configuration

On the Portal web service:
- `DATABASE_URL`: its PostgreSQL connection string.
- `PORTAL_SERVER_REGISTRATION_TOKEN`: a long random secret, at least 32 characters.

On each `portal-game-server` service:
- `PORTAL_PUBLIC_API_URL`: the HTTPS URL of the Portal web/API service.
- `PORTAL_ALLOWED_ORIGIN`: the exact HTTPS website origin that players use.
- `PORTAL_SERVER_REGISTRATION_TOKEN`: the exact same secret as the Portal web service.
- `PORTAL_GAME_ID`: the ID of an approved, public game in the Portal catalogue.
- `PORTAL_SERVER_REGION`: for example `frankfurt`.
- `PORTAL_SERVER_CAPACITY`: maximum registered concurrent players, up to 100. The current RoomHub still limits a room to 8 (4 for Sky Islands Survival).
- `PORTAL_SERVER_PUBLIC_URL`: optional explicit public HTTPS URL. Render's `RENDER_EXTERNAL_URL` is used when this is not supplied.

Do not put the shared server token in source control or send it in chat. Generate a fresh random secret locally and enter it into both services' secret environment fields.

## How a join works

1. A signed-in player can browse healthy public servers with `GET /api/games/:gameId/servers`, and join a selected instance with `POST /api/games/:gameId/servers/:serverId/allocate`. Quick Play instead uses `POST /api/matchmaking/allocate`; private-room joining uses `POST /api/matchmaking/rooms/:roomCode/allocate`.
2. Portal selects a healthy registered server in the selected region and creates a short-lived, single-use reservation. The raw reservation token is only returned to the intended player; its hash is stored in PostgreSQL.
3. The client connects to that server's secure WebSocket endpoint and sends `server_auth` with the reservation ID and token.
4. The dedicated server validates the reservation with Portal's server-only API credential. The account ID and username are obtained from the database, not accepted from the client.
5. The process creates or joins a room, writes the active room membership to PostgreSQL, broadcasts game state, and sends a heartbeat every 10 seconds.
6. On disconnect, the process removes that membership. On restart, it clears stale room memberships/reservations because the actual RoomHub room state is process-local.

The Portal server control plane also exposes room-code allocation for friend joins. The friendship/block relationship is checked before the member receives a reservation for the room's dedicated server.

## Multiple games and capacity

Each deployed dedicated-server service is configured for one `PORTAL_GAME_ID`. To host more games, create a separate dedicated game-server service for each approved game ID, using the same API URL and server registration token but a unique service name and region/capacity configuration. Do not blindly scale a single Render service to multiple instances with one shared external URL: each instance must have its own stable, reachable endpoint so reservations are directed to the correct process.

The current implementation is a first dedicated-server allocation path, not a fully elastic fleet manager. It does not automatically create new service instances when capacity is exhausted. Capacity is selected from already registered, healthy processes. The included sample migration creates the public `sky-islands-survival` test world, and the Render Blueprint points its first dedicated-server service at that ID. Further games require separate game-server services and published game IDs.

## Render plan limitations

The Blueprint uses Render's Free plan to avoid enabling paid infrastructure without the owner's permission. Free web services can spin down when idle; the matchmaking API pings a stale server's health URL to wake it and returns a retry message while it starts. This is suitable for a preview, not guaranteed 24/7 hosting. Use an always-on paid service before promising players that game servers are continuously available.

The web service and dedicated server must both be deployed from this branch. Merely adding the YAML service does not create it until Render syncs/deploys the Blueprint.

## Validation

- `server/game-server.js` starts the dedicated process, registers the server and exposes `/healthz`.
- `tests/game-server.test.mjs` runs the process against a local mock control plane, authenticates a one-use ticket, creates a room, confirms the registered account username, checks membership recording, heartbeats, and disconnect cleanup.
- GitHub Actions runs `npm test` on this branch. Do not treat deployment or production traffic as verified until the latest CI is green and the Render service has been smoke-tested.
