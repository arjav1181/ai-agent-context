# Production Deployment Guide: Render & Cloudflare Workers

This guide explains how to deploy the Discord Ticketing Bot to production on Render's free tier, and configure a Cloudflare Workers cron trigger to prevent the bot from sleeping.

---

## 🚀 1. Deploying on Render (Free Tier)

Render offers a Free Web Service plan that is perfect for testing, but has some limitations (e.g., spin-down after inactivity). Follow these steps to deploy:

### Step-by-Step Instructions:
1. Push your repository to GitHub or GitLab.
2. Sign in to the [Render Dashboard](https://dashboard.render.com/).
3. Click **New +** and select **Blueprint**.
4. Connect your repository containing `render.yaml`.
5. Render will automatically parse `render.yaml` and create a **Web Service** named `discord-ticketing-bot`. The blueprint uses Bun (`bun install --frozen-lockfile && bunx prisma generate` to build, `bun run src/index.js` to start); Bun is pinned via `.bun-version`/`BUN_VERSION` and included because `bun.lock` is present.
6. Configure the required environment variables in the Render Dashboard under **Environment**:
   - `DISCORD_TOKEN`: Your Discord Bot Token.
   - `CLIENT_ID`: Your Discord application's Client ID.
   - `DATABASE_URL`: A persistent PostgreSQL database URL (see caveats below).
   - `OPENAI_API_KEY`: Your OpenAI API key.
   - `OPENAI_BASE_URL`: Left as default (`https://abc1181-omniroute.hf.space/v1`).
   - `OPENAI_MODEL`: Left as default (`auto/best-free`).
7. Once deployed, the bot registers its slash commands globally: `/ticket-panel`, `/mod-ai`, `/fun-ai`, `/setup`, and `/moderate`. Run `/setup` (admin only) to configure the ticket category, archive category, log/mod-log channels, and moderator role before opening tickets. Note: Prisma now uses PostgreSQL via `DATABASE_URL` — run `bunx prisma db push` against your production database before first use.

---

## ⏰ 2. Cloudflare Workers Keep-Alive (Prevent Sleep)

Render's free tier Web Services spin down (sleep) after 15 minutes of inactivity. To keep the bot awake for prompt Discord interactions, a Cloudflare Worker triggers a keep-alive ping every 10 minutes.

### Steps to Deploy Keep-Alive:
1. Ensure you have the [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/install-and-update/) installed.
2. Run the following command from `/workspace/discord-bot/cloudflare-keepalive`:
   ```bash
   wrangler deploy
   ```
3. In the Cloudflare Dashboard, navigate to the deployed Worker's settings and add/modify the `KEEPALIVE_URL` environment variable to match your Render Web Service's URL (e.g., `https://your-bot-name.onrender.com/health`).
4. The Cron Trigger is configured to run automatically every 10 minutes (`*/10 * * * *`). You can also invoke it manually using an HTTP GET request to your Cloudflare Worker endpoint.

---

## 🚨 Crucial Free-Tier Caveats & Production Recommendations

When deploying on the free tier, please keep the following warnings and solutions in mind:

### 💾 1. Ephemeral Filesystem (SQLite Reset)
Render's free tier uses an ephemeral filesystem. If you run the bot using the default SQLite provider, **your database will reset to its initial state every time the service redeploys or restarts**.
- **Solution:** Render's Free PostgreSQL databases expire after 30 days. We highly recommend using a free, persistent, external PostgreSQL provider such as **Neon** or **Supabase** and pasting its connection string into `DATABASE_URL`.

### 🚫 2. Shared-IP Discord Rate Limits
Render's free tier services are hosted on a shared pool of IP addresses. If another service on Render has caused rate limits with the Discord API, your bot's startup or interaction handler may be temporarily throttled or blocked.
- **Solution:** If you experience Discord connectivity issues, consider upgrading to Render's starter plan ($7/mo) for a dedicated IP address, or use another cloud provider with dedicated hosting options.

### 🔐 3. Secret Rotation Warning
Do **not** commit actual tokens, API keys, or connection strings to git. Use the Render Environment panel to configure and rotate secrets such as `DISCORD_TOKEN` and `OPENAI_API_KEY`. Commitments of `.env` files to public or shared repositories pose severe security risks.
