# Deploy PitchIQ

This guide deploys the frontend to Vercel, the GraphQL API to Render, and persistent application data to MongoDB Atlas. This matches the project's default `provider-cache` storage mode and keeps API credentials off the browser.

The app's main features work in this setup: provider sync, standings, fixtures, scorers when allowed by the provider plan, Team DNA, Matchup Lab, What-If, Monte Carlo forecast, CSV imports, and MongoDB Database Lab. Oracle is optional; the Oracle SQL benchmark is reported as unavailable unless you also configure a hosted Oracle database.

## 1. Prepare the repository

1. Make sure the project is pushed to a GitHub repository that you can connect to Vercel and Render.
2. Do not commit `.env` or paste its values into GitHub. It contains local credentials and is already ignored by Git.
3. Keep the root `package-lock.json`; both hosted services install from the repository root.

## 2. Create persistent MongoDB

1. Create a MongoDB Atlas account and a cluster.
2. Create a database user with a strong, unique password and read/write access to the `pitchiq` database.
3. Configure Atlas Network Access to allow the Render service to connect. Prefer allowlisting Render's outbound IP ranges if available for your service plan. If using a broad `0.0.0.0/0` rule for a small demo, use a unique strong database password and never expose the URI in client-side environment variables or source control.
4. Copy Atlas's `mongodb+srv://` connection string. Replace its username/password placeholders and URL-encode any special characters in the password.

Atlas is the production database. Local Docker/Colima database volumes are not copied automatically; after deployment, sync a real provider season and re-import any local CSV supplements you need.

## 3. Deploy the API to Render

1. In Render, create a **Web Service** and connect the GitHub repository.
2. Configure the service:
   - Root directory: `.`
   - Runtime: Node
   - Build command: `npm ci && npm run build`
   - Start command: `node apps/api/dist/index.js`
   - Health check path: `/health`
3. Add these environment variables in Render's service settings:

   | Key | Value |
   |---|---|
   | `NODE_ENV` | `production` |
   | `STORAGE_MODE` | `provider-cache` |
   | `MONGO_URI` | Your Atlas `mongodb+srv://` URI |
   | `MONGO_DATABASE` | `pitchiq` |
   | `FOOTBALL_DATA_API_TOKEN` | Your football-data.org token |
   | `FOOTBALL_DATA_COMPETITION` | `PL` |
   | `WEB_ORIGIN` | Your Vercel production origin, added in step 4 |

   Do not set `VITE_GRAPHQL_URL` on Render. It is a frontend build-time setting. Render provides `PORT`; the API now uses it automatically. The repository's [.nvmrc](../.nvmrc) selects Node 22.12.0.
4. Deploy the service. Copy its public URL, for example `https://pitchiq-api.onrender.com`.
5. Visit `https://YOUR-RENDER-SERVICE.onrender.com/health`. Confirm it returns `"status":"ok"`, `"storage":"provider-cache"`, `"mongo":"connected"`, and `"apiConfigured":true`.

If the health check shows a provider sync error, verify the token and its competition/season permissions. If MongoDB is not connected, check the Atlas URI, database user, and Atlas network access rules.

## 4. Deploy the frontend to Vercel

1. In Vercel, add a project and import the same GitHub repository.
2. Configure the project:
   - Root directory: `.`
   - Framework preset: **Other**
   - Install command: `npm ci`
   - Build command: `npm run build`
   - Output directory: `apps/web/dist`
3. Add this environment variable for the **Production** environment:

   | Key | Value |
   |---|---|
   | `VITE_GRAPHQL_URL` | `https://YOUR-RENDER-SERVICE.onrender.com/graphql` |

   Use the real Render URL from step 3. This URL is public and is not a secret. Do not put the football-data.org token or database credentials in Vercel.
4. Deploy. Copy the production origin Vercel assigns, for example `https://pitchiq.vercel.app` (no trailing slash).
5. Return to Render and set `WEB_ORIGIN` to that exact Vercel production origin. Save the environment variable and let Render redeploy.
6. If you change `VITE_GRAPHQL_URL` later, redeploy the Vercel frontend because Vite embeds it at build time.

The API uses a single allowed browser origin. Use the production Vercel domain for the teacher demo; Vercel preview URLs use different origins and are not allowed by default.

## 5. Verify the hosted app

1. Open the Vercel production URL.
2. Confirm the dashboard loads and the connection status is healthy.
3. Open the Render `/health` endpoint and confirm MongoDB and provider status.
4. Open Database Lab and confirm the MongoDB collections and document counts appear.
5. Try one feature each from analysis and simulation: Team DNA, a What-If result, and Run forecast.
6. Check Render logs if the UI reports an API error. Check Atlas Network Access if the API reports MongoDB unavailable.

If live provider sync is unavailable, the app can use a persisted real MongoDB season snapshot. A new Atlas database starts empty, so sync a season after the first deployment. No test fixtures or fictional league data are deployed.

## 6. Important hosting limitations

- Vercel hosts the static frontend; it does not run this Express API as currently structured. The API needs a Node web-service host such as Render.
- Free API instances may sleep when idle and take time to wake up. This can make the first request of a teacher demo slower.
- MongoDB Atlas is the persistent store in this setup. Render's local filesystem is not used for database persistence.
- Oracle mode requires a separately hosted, reachable Oracle Database with the PitchIQ schema migrated. Do not set `STORAGE_MODE=oracle` on Render unless that database and its credentials are configured. The project is fully usable in its default MongoDB-backed `provider-cache` mode without Oracle.
- Screenshots are not saved to MongoDB by the app. Add any presentation screenshots to the repository yourself if you want to publish them with the source.

