# Portal preview deployment

This is a **separate preview deployment** for the `portal-platform-foundation` branch. It is not the live Portal website, and it does not merge the branch into the production branch.

## Use this Blueprint file only

In Render, choose **New → Blueprint**, connect `iixx14-design/online-game`, choose branch `portal-platform-foundation`, and set the Blueprint Path to:

`Portal_Online_SkyIslands_0.4.0/Portal_Online_SkyIslands_0.3.0/render.preview.yaml`

Do **not** use the production `render.yaml` for this preview. That file declares the existing production service names.

Before approving the first sync, check that the resource list contains only these new names:

- `portal-friends-play-preview`
- `portal-game-sky-islands-survival-preview-01`

Both are configured as Render Free services. Do not approve the sync if Render proposes changing `portal-friends-play`, `portal-game-sky-islands-survival-01`, or any existing database.

## Database separation

The preview Blueprint does not create another Postgres instance. Set its `DATABASE_URL` to the existing Render Postgres internal connection string only if the account owner is comfortable sharing that database host.

The preview API also sets `PORTAL_DB_SCHEMA=portal_preview`. Its database connection pool creates that schema when needed and sets it as the **only application search path** for every connection. The preview migrations and account/game data therefore use tables in `portal_preview`, not the live app's default `public` schema.

This is logical schema separation, **not a separate database or a hard security boundary**: the same database instance, credentials, backups and resource limits are shared. Do not use this arrangement for untrusted production workloads. A fully separate database requires a separate Postgres instance or a separate database with its own credentials and permissions.

## Secrets required in Render

The Blueprint will ask for manual values:

- `DATABASE_URL`: the Postgres internal connection string, as described above.
- `PORTAL_SERVER_REGISTRATION_TOKEN`: a long random secret of at least 32 characters. Enter the **same value** for the API service and the dedicated game-server service.

Keep these values in Render's secret fields. Do not paste them into GitHub commits, code, or chat. Have the account owner/adult handle hosting credentials.

Email verification/reset email, authenticator-based two-factor setup and real-money Bytes checkout are not activated by this minimal preview configuration; they need their own SMTP, TOTP and Stripe configuration. No real payment should be used for preview testing.

## First checks after the Blueprint deploys

The expected preview website is:

`https://portal-friends-play-preview.onrender.com`

Check:

1. `/healthz` responds.
2. `/api/catalog` lists Sky Islands Survival.
3. Create a test Portal account and sign in.
4. Test friend requests and joining a room with two test accounts.
5. The dedicated server's `/healthz` reports ready after it registers with the preview API.

The preview services are separate from the live service names, but Render Free services can sleep when idle. They are not guaranteed 24/7 hosting.

## GitHub Actions: additional preview servers

The existing manual `Provision Portal game servers` workflow has been restricted to the preview API and preview service-name suffix. It no longer reads public API URLs from repository variables, so it cannot silently target the live Portal URL.

To use it later, add these **repository Actions secrets**:

- `PORTAL_RENDER_API_KEY`
- `PORTAL_RENDER_OWNER_ID`
- `PORTAL_SERVER_REGISTRATION_TOKEN` (the same value used in Render)

No Actions variables are needed. The workflow defaults to `sky-islands-survival` and creates only Render Free services. The first preview server is already in the Blueprint, so the provisioner should report it as existing rather than create a duplicate.

Do not run the workflow until the preview API and its catalogue have been checked. The workflow is manual; no extra game servers are created just by pushing commits.
