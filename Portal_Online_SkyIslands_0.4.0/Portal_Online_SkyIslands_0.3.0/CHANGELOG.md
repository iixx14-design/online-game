# Portal Online Play 0.4.0

- Added a Render Blueprint for a public HTTPS + WebSocket Node service in Frankfurt.
- Added online-friendly service health output and hosted URL logging.
- Added 20-second client heartbeat messages to keep active hosted rooms alive.
- Added per-connection room-action rate limiting.
- Added Sky Islands Survival, a new floating-island game mode for private friend rooms.
- Added server-managed countdown, round phases, treasure cache rewards, bridge-block placement, storm shrink, fall/storm elimination and winner announcements.
- Added synchronized cloud bridge blocks and opened-cache state to clients.
- Added mobile cache and bridge buttons plus desktop E/Q shortcuts.
- Added separate indexed island spawn points and spawn-facing directions.
- Added hosted deployment instructions and documented free-host limits.
- Added automated tests for Sky Islands gameplay and hosted heartbeat behavior.


## 0.4.0 - Gameplay foundation upgrade
- Fixed the invisible global floor that prevented players from falling off floating islands.
- Added reachable cloud stepping stones between the outer islands and the core island; moved treasure caches off the main parkour routes.
- Increased jump capability and tuned gravity for the new parkour gaps.
- Made avatar facing turn smoothly toward camera-relative movement.
- Improved third-person camera follow smoothing and framing.
- Corrected limb swing to animate forward/backward instead of sideways.
- Added distance fog and improved lighting response in the WebGL renderer.
- Preserved fall distance long enough for the multiplayer server to register eliminations.
