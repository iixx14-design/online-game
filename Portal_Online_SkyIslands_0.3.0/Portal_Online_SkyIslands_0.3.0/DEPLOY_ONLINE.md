# Put Portal online for remote friends

This prototype is preconfigured for Render as a single Node.js Web Service. The browser site and WebSocket game server are deployed together.

## Before deployment

Have an adult manage the hosting account and check the provider's age, safety and usage requirements. The prototype is intended for a small private test only. Don't attach payment details or upgrade to paid hosting for this playtest.

## 1. Upload this project to a private Git repository

Upload the **contents** of this folder to the repository root. The root must contain:

- `render.yaml`
- `package.json`
- `server/`
- `portal-web/`
- `tests/`

Do not put the entire project inside an extra nested folder in the repository.

## 2. Deploy the Blueprint

In Render, choose **New → Blueprint**, connect the private repository, and review `render.yaml` before deployment. The configuration chooses Node, the Frankfurt region, the free web plan, `npm test` for build verification, `npm start` for startup, and `/healthz` for health checks.

## 3. Open it on both phones

After deployment, Render provides an HTTPS address ending in `.onrender.com`. Open that same address in the browser on both phones. Open **Sky Islands Survival**, create a room on one phone and send the friend the invite link.

The WebSocket URL is derived from the page address automatically: HTTPS pages use secure `wss://` connections.

## Free service behavior

- A free Render web service sleeps after 15 minutes without inbound HTTP or WebSocket messages. The next visit can take about one minute to wake it.
- Portal sends a WebSocket heartbeat every 20 seconds while connected.
- The service uses in-memory room state. Active rooms and matches are lost when the service restarts, sleeps/restarts or redeploys.
- This is not a permanent public service, production matchmaking service or secure account system.

See the Render documentation for current free-service limitations and WebSocket behavior:

- https://render.com/docs/free
- https://render.com/docs/websocket
- https://render.com/docs/blueprint-spec
