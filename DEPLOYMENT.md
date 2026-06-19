# Deploying Workzee to Railway

## Prerequisites

- A [Railway](https://railway.app) account
- A GitHub repo with this project pushed
- API keys for: Anthropic, HubSpot, Zendesk, Google Cloud (BigQuery + Vertex AI embeddings)

## Step 1: Create Railway Project

1. Go to [railway.app/new](https://railway.app/new)
2. Select **Deploy from GitHub repo**
3. Connect your GitHub account and select this repository
4. Railway detects the `Dockerfile` automatically via `railway.toml`

## Step 2: Add PostgreSQL

1. In your Railway project, click **+ New** → **Database** → **PostgreSQL**
2. Railway automatically sets the `DATABASE_URL` variable on your service
3. No manual connection string needed — Drizzle ORM reads `DATABASE_URL` at runtime
4. The schema is created automatically via Drizzle on first run

## Step 3: Set Environment Variables

In your Railway service settings → **Variables**, add:

| Variable | Description |
|---|---|
| `ANTHROPIC_API_KEY` | Claude API key (`sk-ant-...`) |
| `HUBSPOT_ACCESS_TOKEN` | HubSpot private app token (`pat-...`) |
| `ZENDESK_SUBDOMAIN` | Your Zendesk subdomain (e.g. `yourcompany`) |
| `ZENDESK_EMAIL` | Zendesk API user email |
| `ZENDESK_API_TOKEN` | Zendesk API token |
| `BIGQUERY_PROJECT_ID` | Google Cloud project ID for BigQuery |
| `GOOGLE_APPLICATION_CREDENTIALS_JSON` | Base64-encoded GCP service account JSON for BigQuery |
| `VERTEX_AI_CREDENTIALS_JSON` | Base64-encoded GCP service account JSON for Vertex AI embeddings |
| `VERTEX_AI_PROJECT_ID` | Google Cloud project ID for Vertex AI |
| `API_SECRET_KEY` | Shared secret for Make.com webhook auth |

Optional (defaults shown):

| Variable | Default |
|---|---|
| `PORT` | `8000` |
| `GCP_LOCATION` | `us-central1` |
| `FETCHER_TIMEOUT_MS` | `15000` |
| `PIPELINE_TIMEOUT_MS` | `55000` |
| `DOCS_REPO_PATH` | `./md_files` |
| `FAISS_INDEX_PATH` | `./data/faiss_index.bin` |
| `CHUNKS_METADATA_PATH` | `./data/chunks_metadata.json` |

## Step 4: Set Build-Time Variables

The FAISS index is built during the Docker build step using Google Vertex AI embeddings.

In Railway → service **Settings** → **Build** section, add these build variables:

1. `VERTEX_AI_CREDENTIALS_JSON` = base64-encoded Vertex AI service account key
2. `VERTEX_AI_PROJECT_ID` = your Vertex AI GCP project ID

Railway passes build-time variables as Docker `ARG`s automatically.

## Step 5: GCP Credentials

This project uses two separate GCP service accounts:

- **BigQuery** — for billing/subscription queries (employer's GCP project)
- **Vertex AI** — for text embeddings (can be a separate GCP project)

For each, download the service account JSON and base64-encode it:
```bash
base64 -i bigquery-service-account.json | tr -d '\n'    # → GOOGLE_APPLICATION_CREDENTIALS_JSON
base64 -i vertex-ai-service-account.json | tr -d '\n'   # → VERTEX_AI_CREDENTIALS_JSON
```

Set both in Railway variables. The BigQuery credentials are decoded to a temp file at startup (for the `@google-cloud/bigquery` SDK). The Vertex AI credentials are passed directly to the auth library.

## Step 6: Deploy

1. Push to your main branch — Railway deploys automatically
2. Watch the build logs in Railway dashboard
3. The build will:
   - Install dependencies
   - Compile TypeScript
   - Build the FAISS index from `md_files/` (~1,274 docs, takes 2-5 minutes)
4. After deploy, Railway runs the health check at `/health`

## Step 7: Configure Make.com

1. Create a new Make.com scenario
2. Add a **Slack** trigger: "Watch Events" → message events in your target channel
3. Add an **HTTP** module: Make a Request
   - URL: `https://your-service.up.railway.app/ask`
   - Method: POST
   - Headers: `X-API-Key: <your API_SECRET_KEY>`
   - Body:
     ```json
     {
       "question": "{{message.text}}",
       "user_id": "{{message.user}}",
       "user_name": "{{message.user_name}}",
       "channel_id": "{{message.channel}}",
       "thread_ts": "{{message.thread_ts}}"
     }
     ```
4. Add a **Slack** action: "Send a Reply" back to the channel/thread
   - Text: `{{answer}}`
   - Thread TS: `{{thread_ts}}` from the original message
5. Optionally add feedback buttons via Slack Block Kit and a second Make.com scenario that calls `POST /feedback`

## Re-indexing Documentation

When your `md_files/` docs change:

1. Push the updated docs to your repo
2. Trigger a redeploy in Railway (or push any commit)
3. The Docker build step re-runs `build-index.ts`, creating a fresh FAISS index

## Monitoring

- **Logs**: Railway dashboard → your service → **Logs** tab
- Every pipeline run logs structured JSON with timing per stage:
  ```
  {"stage":"router","duration_ms":1200,"sources":["hubspot","bigquery"]}
  {"stage":"fetch_hubspot","duration_ms":450,"records":3}
  {"stage":"synthesis","duration_ms":2100,"answer_length":340}
  {"stage":"verification","duration_ms":1800,"confidence":"high"}
  {"stage":"total","duration_ms":6350,"qa_log_id":"uuid"}
  ```
- **Database**: Connect to Railway Postgres via the dashboard to query `qa_logs` and `feedback` tables

## Troubleshooting

| Issue | Fix |
|---|---|
| Build fails at FAISS index step | Check that `VERTEX_AI_CREDENTIALS_JSON` and `VERTEX_AI_PROJECT_ID` are set as build variables, and the service account has Vertex AI User role |
| Health check fails | Check logs — likely a missing env var or DB connection issue |
| 401 on /ask | Verify `API_SECRET_KEY` matches between Railway vars and Make.com header |
| BigQuery errors | Verify `GOOGLE_APPLICATION_CREDENTIALS_JSON` is valid base64 and the service account has BigQuery read access |
| Slow responses | Check per-stage timing in logs — individual fetcher timeouts are 15s, total pipeline timeout is 55s |
