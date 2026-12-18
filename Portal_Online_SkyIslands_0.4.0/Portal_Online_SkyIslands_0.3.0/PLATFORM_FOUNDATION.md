# Portal platform foundation

This branch introduces the first persistent data model for Portal's account, profile, friend, moderation, game and server systems.

## Database

Production requires PostgreSQL configured through the `DATABASE_URL` environment variable. Never commit the connection string or paste it into source files.

The server applies `migrations/001_platform_foundation.sql` automatically on its first account-service initialization. The migration uses PostgreSQL's built-in `gen_random_uuid()`. Keep the migration idempotent and review future schema changes before deploying them.

## Security requirements for the API implementation

- Hash passwords with Argon2id; never store or log plaintext passwords.
- Generate high-entropy random session tokens and store only a cryptographic hash of each token.
- Enforce HTTPS in production; use Secure, HttpOnly, SameSite cookies for browser sessions and an equivalent protected token flow for native clients.
- Validate Origin/CSRF protections for browser state-changing requests and reject missing or untrusted origins where appropriate.
- Rate-limit registration, login, verification, reset, friend-request and report endpoints.
- Use parameterized SQL for every database query.
- Verify email before enabling social and publishing features.
- Enforce authorization in the server for every user-owned resource.
- Do not expose email addresses, password hashes, session hashes, verification tokens, or report details to other users.
- Keep moderation actions auditable and restrict administrative actions to explicitly authorized staff.

## Multiplayer rollout

The existing prototype's WebSocket rooms are anonymous and in-memory. Do not treat the schema alone as authentication or matchmaking. The next implementation step must authenticate WebSocket upgrades and associate each peer with a verified user session. Public matchmaking must allocate capacity transactionally; a database row alone does not run a game process. Presence should be treated as short-lived heartbeat data, not a permanent account attribute.

## Current status

This is a schema foundation only. It does not yet add registration/login routes, email delivery, authenticated WebSockets, friend APIs, or public matchmaking. Those require application code, configured database connectivity, and tests before deployment.
