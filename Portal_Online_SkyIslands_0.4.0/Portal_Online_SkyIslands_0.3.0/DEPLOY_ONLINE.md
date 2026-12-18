# Deploy Portal's dedicated-server preview

Portal's current hosting design separates the platform API from the game processes:

- \`portal-friends-play\`: Portal website, accounts, catalogue, social, moderation, Bytes ledger and the PostgreSQL-backed matchmaking control plane.
- \`portal-game-sky-islands-survival-01\`: the first isolated WebSocket game-server process. Each additional approved game/process gets its own service URL.
- Render Postgres: persistent account, wallet and routing data. Live RoomHub state remains in the memory of the exact game-server process hosting that room.

**Important:** this branch is a development branch. It has passed its backend CI tests, but it has not been merged or deployed to the live Render service. Deploying it changes the API contract, so keep the existing live service untouched until the development deployment has been tested.

## 1. Select the development source

The GitHub repository is \`iixx14-design/online-game\`, branch \`portal-platform-foundation\`.

The Blueprint YAML is not at the repository root. In Render's Blueprint setup, set the Blueprint file path to:

\`\`\`text
Portal_Online_SkyIslands_0.4.0/Portal_Online_SkyIslands_0.3.0/render.yaml
\`\`\`

The services in the Blueprint also set that directory as their \`rootDir\`, because the Node project and package.json live there.

## 2. Configure shared account and server secrets

Use the existing Portal Postgres connection string as the API service's \`DATABASE_URL\`. Do not paste it into source code, a public issue or chat.

Set a long random \`PORTAL_SERVER_REGISTRATION_TOKEN\` in the Portal API service. Use the same value for the dedicated game-server service. The secret must be at least 32 characters. Keep it in Render's secret environment fields.

The game-server service also requires the API URL and player website origin. The Blueprint defaults both to:

- \`PORTAL_PUBLIC_API_URL=https://portal-friends-play.onrender.com\`
- \`PORTAL_ALLOWED_ORIGIN=https://portal-friends-play.onrender.com\`

Change those values if the development deployment uses a different HTTPS hostname. The process-specific game ID, region, capacity and process ID are declared in the Blueprint.

Have an adult manage the hosting account and review any provider terms or usage limits. This preview configuration uses the Render Free compute plan and does not create paid infrastructure.

## 3. Deploy in order

1. Deploy the Portal API service first. Confirm its \`/healthz\` endpoint works and its startup log shows the platform database/schema is ready.
2. Deploy \`portal-game-sky-islands-survival-01\`.
3. Confirm its \`/healthz\` returns HTTP 200 and reports \`ready: true\`. The process does not become healthy until it registers with the API.
4. Sign in to the Portal website, open Sky Islands Survival, and test Quick Play with two accounts. Also test a private room and a friend joining that room.
5. Check the game-server logs and the API's server registry/heartbeat status before inviting anyone else.

Do not deploy the game server first and expect it to work against an older API. It needs the matching registration, reservation and membership endpoints from this branch.

## 4. Add processes for other approved games

The project includes a Render provisioner that creates one separate web service for each published/approved game process. It defaults to a dry run:

\`\`\`sh
npm run provision:game-servers
\`\`\`

To create the missing Free service(s), the provisioner needs a Render API key, Render workspace ID and Portal server-registration token. It reads the approved game catalogue from the deployed development API, checks for existing named services and only creates services when \`--apply\` is supplied:

\`\`\`sh
npm run provision:game-servers -- --apply
\`\`\`

To request two separate game-server processes per approved game (existing process names are skipped):

\`\`\`sh
npm run provision:game-servers -- --apply --instances=2
\`\`\`

Alternatively use the manual GitHub Actions workflow **Provision Portal game servers**. It requires these repository Actions secrets:

- \`PORTAL_RENDER_API_KEY\`
- \`PORTAL_RENDER_OWNER_ID\`
- \`PORTAL_SERVER_REGISTRATION_TOKEN\`

And these repository Actions variables:

- \`PORTAL_PUBLIC_API_URL\`
- \`PORTAL_ALLOWED_ORIGIN\`

The provisioner is deliberately locked to Render Free, so it will refuse to create paid services. It is manual provisioning, not automatic autoscaling. One instance has one public endpoint; do not scale a single Render service behind one URL because a player must connect to the exact process that owns their room.

## 5. Portal Player builds

The separate native app repository is \`iixx14-design/Poral-Player\`, branch \`portal-native-account-integration\`.

- **Android preview:** GitHub Actions builds a debug APK and uploads it as \`portal-player-android-preview\` when the Android build succeeds. It is for testing, not a Play Store release.
- **iOS Simulator:** GitHub Actions builds an unsigned simulator app. It can run only in iOS Simulator, not on a physical iPhone.
- **Signed release:** the manual **Portal Player signed release builds** workflow needs the Expo repository Actions secret \`EXPO_TOKEN\` and Actions variable \`EXPO_PROJECT_ID\`. EAS must also have the platform signing credentials set up. The workflow waits for the selected EAS build to finish and reports the resulting build URL.

The signed workflow does not use a simulator binary as a substitute for an iOS device release.

## Free-tier limits and data retention

Render Free web services spin down after 15 minutes without inbound traffic, including WebSocket messages, and take about a minute to start again. Free services are intended for previews/hobby projects, not production hosting.

Render's Free Postgres database tier expires after 30 days. That means a Free database is temporary and is **not safe as the only long-term store for Portal accounts, friendships, Bytes balances or ownership records**. Do not treat the current free database as permanent storage or store irreplaceable user data there.

References:
- https://render.com/docs/free
- https://render.com/docs/blueprint-spec
- https://api-docs.render.com/reference/create-service

## What is and is not delivered

Delivered in the development branch: isolated game-server process, server registry, reservation-based authenticated joining, room membership/routing, health/heartbeat logic, a Render service provisioner, deployment Blueprint and CI integration tests. Portal Player has a separate native-client branch, passing TypeScript/Expo-web checks and an iOS Simulator artifact; its Android debug APK and signed store releases are separate build outputs.

Not yet verified: a live Render deployment from this branch, real Render server creation from the provisioner, production traffic, multi-region hosting, autoscaling, 24/7 availability or signed store distribution. Those require the account configuration and external credentials described above, followed by a deployment smoke test.
