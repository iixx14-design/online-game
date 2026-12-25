# Portal website and online play integration

The `portal-web/` directory contains the browser player and game catalogue. The `server/` directory serves the same website and its `/multiplayer` WebSocket endpoint. Deploy both together as the Render Node web service described in `render.yaml` and `DEPLOY_ONLINE.md`.

After deployment, the Render HTTPS address is both the game website and the multiplayer endpoint. The browser automatically opens a secure WebSocket (`wss://`) on the same host. You can put a link to this public Portal address on a Jimdo page. Jimdo Website Builder itself cannot run the Node server or host the full WebGL app.

This is a private friend-playtest prototype. It has no Portal accounts, chat, Bytes purchases or persistent room storage. Active rooms are in memory and disappear when the server restarts.
