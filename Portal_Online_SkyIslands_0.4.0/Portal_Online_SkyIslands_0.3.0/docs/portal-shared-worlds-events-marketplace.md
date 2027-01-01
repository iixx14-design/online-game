# Portal universe, locations, events and marketplace

This document describes the current implementation and the steps required to operate it safely.

## 1. One universe, many locations

Portal has one canonical fictional universe: `portal`. Its Nexus city, planets, stations, districts and activities are places inside that same universe. The catalogue's `universeId` identifies this shared universe; a location's existing `gameId` is only the API/runtime identifier for the scene and simulation region.

Activities such as Sky Isles Survival or Portal Tag Arena are attached to a parent location. They do not create another player identity, wallet or fictional universe. The player's Portal account, character, Byte balance, inventory, friends and Passport remain the same while travelling.

The connected free-roam scene now contains eleven Portal destinations in one global coordinate system: Portal Nexus, Nexus Training District, Vesper, Verdant Reach, Cryostation, Cloudwalk Park, Solara Dunes, Aetheris, Cinderfall, Meridian Prime and Lumen Station. The new authored worlds add an ocean archipelago, volcanic frontier, dense megacity and orbital interchange. Each is a real Portal-compatible 3D scene, with arrival space and both planetary vehicles.

The regions are joined by the physical Starway network. Its raised driveable causeways use aligned diagonal routes, repeating runway lights, beacon pylons and gate markers. The Atlas shows the shortest linked route as Starway legs and distance. Players can walk or drive the Drift Skiff and Pulse Courier along the actual roads; the Pulse Courier has the faster sublight handling and a separate lightspeed route option.

A lightspeed booking requires the Pulse Courier to be boarded and saved as the player's current vehicle. It plays a visible FTL transit sequence, then completes the authenticated server travel operation. Normal planet teleport remains Byte-priced; Pulse Courier lightspeed uses the existing free route method. New destinations are included in the server's allowlist and pricing table.

Walking across a region border does not replace the scene or reconnect the player's WebSocket. The client keeps global player coordinates, activates nearby region entities for rendering and collision within a 225-unit radius, and updates the active region used for the player's saved location and region-specific inventory. Atlas travel can move the player to a region's arrival point without loading a second scene. All roaming players use the shared `portal-connected-world` multiplayer room (16 players per room). If that room fills, public matchmaking creates another room with the same world ID; those rooms are separate prototype shards and do not yet share proximity presence. Players inside a room share global coordinates and vehicle state across region boundaries.

Sky Isles Survival and Portal Tag remain separate activity instances because their round rules, world objects and match state are not part of the free-roaming world. They still use the same Portal account, character, wallet, inventory, friends and Passport.

This is an expanded but finite connected region network, not an infinite universe or fully simulated spherical planets. All eleven built-in region files are downloaded and combined when entering the connected world; the current 225-unit streaming step activates or deactivates region entities locally. Network-level chunk delivery, spatially-aware multiplayer shards, higher player capacity and durable live-world object persistence remain later scalability milestones.

Portal Studio has been removed. Community locations are contributed as files for review; approved locations are added to the same Portal universe.

The shared free-roam room is deliberately distinct from a region's saved-location ID. All connected-world clients join `portal-connected-world` and exchange global player coordinates without switching rooms at physical region boundaries. This first shared room admits up to 16 players; standard rooms retain the existing eight-player limit, and Sky Isles Survival keeps its four-player match limit.

## 2. Region-server cluster inside the shared universe

Portal keeps live WebSocket connections and active player simulation in a RoomHub on each Node process. The PostgreSQL cluster directory coordinates which process owns each public room.

### PostgreSQL tables

- `portal_server_instances`: one heartbeat lease per running Node process, including its current connection and room counts.
- `portal_cluster_rooms`: public room directory, ownership, player count, phase and player account-presence metadata.
- `portal_live_events` and `portal_live_event_attendees`: durable event schedule and RSVP records.
- `portal_experience_products` and `portal_experience_inventory`: creator listings and buyer entitlements.

Account initialization creates these tables and indexes. Existing accounts, Bytes wallets and balances are not reset.

### WebSocket routing

A browser connects to one Portal web process. If its requested public room belongs to a different process, the entry process forwards the join to that room's owner through PostgreSQL `LISTEN/NOTIFY`. Player state, chat and supported multiplayer actions are relayed through the same owner. The room owner remains authoritative for simulation, capacity, game rules and admin permissions.

The cluster listener reconnects after a database connection interruption. A heartbeat lease is refreshed every four seconds; hosts older than the 15-second lease are considered stale. A replacement process claims orphaned public lobby records using row locks and restores the public room code as an empty lobby. An abandoned remote proxy is expired after 65 seconds without a client heartbeat.

### Configure each instance

Every instance must use the same PostgreSQL database URL:

- `DATABASE_URL`: required for account persistence and shared-world routing.
- `PORTAL_MAX_WEBSOCKET_CONNECTIONS`: optional per-process WebSocket limit. The current default is 250, with a supported range of 10–1,000.

The `/healthz` endpoint reports `cluster: "connected"` when the shared database listener is active or `"single-instance"` when it is not. Keep the existing Render health check pointed at `/healthz`.

Do not point different instances at separate databases. That creates independent player accounts, room directories and Byte ledgers rather than one universe.

### Current recovery guarantee and limits

Public room codes and empty public lobbies can survive a process restart and be re-hosted by another instance. Active player connections are not kept alive through a host crash. Players must reconnect. Active match state (positions, round progress, temporary objects, chat history and game-specific simulation state) is not written as a durable snapshot, so a failed host restores the lobby rather than the in-progress round.

The current relay uses PostgreSQL notifications and deliberately rejects messages above 7,800 bytes. Room-directory snapshots are only rewritten when they change or at a periodic refresh, while process leases and connection counts update separately. This is a practical multi-instance foundation for Portal's present traffic, not a high-throughput MMO transport. PostgreSQL should not become the hot path for every movement packet at large scale.

For a much larger fleet, migrate the realtime relay to a dedicated low-latency transport such as NATS or Redis Pub/Sub, partition rooms into explicit shards, add dedicated simulation workers, and persist game state snapshots/events only where each game's recovery model requires it. Keep PostgreSQL as the system of record for accounts, marketplace transactions, events, and the room directory.

## 3. Live events

The Universe home page loads `GET /api/events` and refreshes the schedule periodically. Signed-in users can RSVP or cancel an RSVP. The server serializes capacity checks by locking the event row, so simultaneous RSVP requests cannot exceed the configured capacity.

Only OWNER and ADMIN 2 can create or cancel events. An event must target a built-in non-staff world or a published experience with approved publishing status. Start times must be at least one minute in the future, event start must be within one year, duration must be between one minute and six hours, and capacity is 2–10,000.

The web service advances scheduled events to live and ended every 30 seconds. The API also computes a live status from timestamps when it returns the schedule, so a delayed status-maintenance tick does not block the UI.

## 4. Location marketplace

Creators can submit a pass or item for one of their own approved published experiences. New entries remain private drafts until submitted. Only moderator-approved products appear in `GET /api/marketplace`. Rejected and draft products can be edited and resubmitted.

Marketplace purchases are a single PostgreSQL transaction:

1. Lock and validate the approved product.
2. Reject a purchase by the product's creator.
3. Check whether the player already owns it.
4. Lock buyer and creator wallets and debit the buyer only if the balance is sufficient.
5. Record an idempotent Byte transaction.
6. Credit 80% to the creator, record 20% as the platform share, write both ledger entries and add buyer inventory.
7. Commit the entire purchase together.

The OWNER's existing unlimited administrative purchase capability is retained and audited. Normal ADMIN 2 and player purchases still use their actual Byte balance.

The buyer's inventory is available through `GET /api/marketplace/inventory` and the player bridge's `loadExperienceInventory(gameId)`. Games can use that data to decide what an owned pass or item unlocks. The current system records entitlement; a common, enforced entitlement contract for every custom game has not yet been added.

Bytes marketplace purchases are internal credits only. This release does not add real-money Byte top-ups, payment-provider setup, creator cashout, refunds or tax handling.

## 5. Operations and rollout

Before enabling more than one live instance:

1. Verify `DATABASE_URL` is set and points to the same production database on every instance.
2. Confirm `/healthz` reports `cluster: "connected"` on each instance.
3. Join the same public world through two different instance endpoints and confirm both players appear in the same room.
4. Stop the host process in a staging environment; after the stale-host lease expires, confirm the room code is restored and a player can rejoin.
5. Confirm the deployment plan and database connection limits can support the desired replica count. Do not scale beyond PostgreSQL's available connection budget.

The current Portal Render service has not been moved off its existing single Free instance by this code change. The shared-world code is cluster-ready, but this deployment currently has one web process; cross-instance traffic only becomes active when additional instances run this same code against the same database. Actual replica count, paid compute capacity, high-availability PostgreSQL, dedicated realtime transport and load testing must be configured before describing Portal as a large-scale always-on universe.

### Use entitlements in Portal Lua scripts

Creators can copy the product ID shown in their Creator product list and check ownership from a world's Lua scripts:

```lua
local VIP_PASS_ID = "paste-your-product-uuid"

function onStart()
  if experience:HasPass(VIP_PASS_ID) then
    print("This player owns the VIP pass.")
    part:SetColor("#d6b3ff")
  end
end
```

Use `experience:HasItem(productId)` for an item and `experience:HasProduct(productId)` for either product type. The functions return a boolean, are read-only and use only the signed-in player's inventory for the currently loaded experience. They do not award, remove or transfer ownership.

## 9. Planet ownership and community model permissions

Portal's four built-in planets (Vesper, Verdant Reach, Cryostation and Solara Dunes) can be purchased as places inside the one shared Portal universe. The first beta price is 1,000 Bytes per planet, matching the current one-time beta wallet grant. These are test-credit prices only: real-money Byte top-ups and planet resale/transfer are not enabled.

Ownership is stored in \`portal_planet_ownership\`, separately from player travel and Passport records. A planet has at most one owner. Ownership is not a separate game account or universe. If an account is deleted, its planet becomes unowned and its community-model permission is reset.

Community model use is opt-in per planet. \`allow_community_models\` defaults to \`false\`. Only the recorded planet owner can change it. The model-placement policy is centralised in \`server/planet-ownership.js\` and enforced by the placement route through \`authorizePortalModelPlacement\` in \`server/accounts.js\`:
- Every community model must be approved by a Portal moderator before it can be placed, including on its creator's own planet.
- A planet owner can place any approved model on their own planet, even when community access is disabled.
- Another creator can place only their own approved model when the planet owner has enabled community models.
- Players cannot place another creator's model on a planet they do not own, even when community access is enabled.
- The owner or the player who added a placement can remove it. Only the planet owner can change the planet-wide permission.

## 10. Restricted 3D model library

The Creator page accepts self-contained glTF 2.0 binary \`.glb\` files only. Uploads are stored in PostgreSQL (not temporary web-service storage), remain private while pending and are never executable code. Creators must confirm that they own or have permission to share the model and embedded textures; that confirmation is recorded for moderator review. Every uploaded file is capped at 12 MB; accounts are capped at 20 models and 60 MB total.

Allowed categories are human characters, NPCs, creatures, vehicles, buildings, furniture and props. Character, NPC and creature categories require a skinned mesh with \`JOINTS_0\`, \`WEIGHTS_0\` and a referenced skeleton. Animation clips remain embedded in the GLB and the planet renderer plays the first clip for placed rigged models. Approved human-character uploads can also be selected as the uploader's own Portal account avatar from the Avatar Editor. The server requires the selected model to belong to that account, have moderator approval and contain its own skinned rig and animation clips. The renderer uses the imported character's native rig and embedded textures without retargeting animations from a different skeleton. NPCs and creatures remain placeable world models, not player account avatars.

The server checks the GLB container, geometry buffers, node/skin references, mesh accessors, texture embedding, model counts and upload limits. External texture and buffer URLs are rejected, as are Draco and KTX2 compression extensions. Embedded PNG, JPEG and WebP textures are accepted. Pending uploads are visible only to the creator and moderators. Moderators can preview, approve or reject them; only approved assets are served to planet clients.

Planet placement records store a model ID and transform rather than copying the binary into scene files. The renderer fetches the same-origin approved-model endpoint, preserves the GLB's materials and first animation clip, and limits active visible placements to the nearest 12 within 100 metres. Each planet is capped at 250 placements. The browser-side UI is not a security boundary: the server rechecks model approval, creator identity, planet ownership and community permission on every placement request.
