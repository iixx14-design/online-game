# Portal platform foundation

This branch introduces Portal's first persistent account data model, browser registration/login UI, and initial authentication API. It is platform infrastructure; Sky Islands remains only one sample game in the Portal catalogue.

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

## Current implementation status

Implemented on this branch:
- PostgreSQL schema for accounts, sessions, profiles, friend relationships, blocks, reports, games and game servers.
- POST /api/auth/register, POST /api/auth/login, GET /api/auth/me, POST /api/auth/logout, GET/DELETE /api/auth/sessions and POST /api/auth/logout-all.
- Argon2id password hashing, random session tokens stored as SHA-256 hashes, HttpOnly/SameSite cookies, request-size checks, basic per-IP attempt limits and same-origin checks for production POST requests.
- Portal browser-player account dialog wired to the account API, with login, registration and logout.

Not implemented yet:
- Email verification and password-reset delivery; the API explicitly tells newly registered users verification is not enabled.
- Two-factor authentication, account deletion, email verification/password-reset delivery and production-grade distributed rate limiting.
- Live online presence, public matchmaking, server allocation and private-server management.
- Publishing workflow, moderation console, Bytes wallet/purchases, achievements, developer earnings or the native Portal Player iOS/Android app.

This branch has not been merged into main, deployed to Render, or verified against the live database. Run the test suite and complete a security review before deployment. The existing anonymous WebSocket room prototype remains separate and must not be treated as an authenticated platform multiplayer service.
