# Custom Discord Ticketing Bot (v3.0.0)

A production-ready Discord bot built with **Discord.js v14**, **Bun 1.5**, **Prisma**, and integrated AI assistant modules.

---

## 🌟 Key Features

1. **Tickets v2 Engine**
   - **Interactive Setup:** Configure guild settings directly in Discord using the admin-only `/setup` command (ticket/archive categories, log & mod-log channels, moderator role, prefix, and per-ticket-type routing).
   - **Typed Ticket Panels:** Deploy with `/ticket-panel`; members pick General Support, Report, Billing, or Appeal. Each type can route to its own category/mod role. One open/claimed ticket per member per guild; staff are pinged on open.
   - **Claiming:** Mods/Admins claim with an atomic DB update; the embed updates to show who claimed it.
   - **Inclusive Close Actions:** Ticket creator, Mods, and Admins can close tickets.
   - **Staff-Led Post-Close Workflow:** After closing, staff choose *Delete Channel*, *Lock & Rename `closed-*`*, or *Archive to Category* (Delete/Archive are staff-only).
   - **Dual Transcripts:** On close, sends **both** HTML & plain-text transcripts to the configured log channel before any deletion.
   - **Automations:** Optional inactivity auto-close via `TICKET_AUTO_CLOSE_DAYS` (disabled by default).

2. **Moderator AI Agent (`/mod-ai`, staff only)**
   - Configured mod role + server owner only (a generic Administrator without the mod role or ownership is not enough).
   - Real LLM calls through an OpenAI-compatible gateway (`OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODEL=auto/best-free`) with guardrails (sanitization, secret redaction, prompt-injection flagging) and per-user rate limits.
   - Automatically attaches recent ticket context when used inside a ticket, so it can summarize the ticket (Issue / Done / Pending / Suggested reply) and draft staff replies.
   - **Agentic tools (permission-gated):** explicit imperatives execute for real — `claim this ticket`, `close this ticket` (outcome buttons still decide delete/lock/archive), `draft reply post kar do` (posts the draft in-channel), and immediate `warn`/`timeout` with parsed duration. Destructive `kick`/`ban`/`purge` never execute directly: the agent stages a pending action and only the requesting mod’s **Confirm** button (5-min expiry, permissions/hierarchy re-checked at execution) runs it. Self/bot/owner targets are always refused.
   - Graceful fallback checklist if the model is unconfigured/unavailable.

3. **Member Fun AI Companion (`/fun-ai` + mentions)**
   - Hinglish (Roman Hindi + English), casual GenZ-style chat for normal members — it talks like a friend hanging in the server, mirroring your language mix.
   - **Mention it anywhere** (`@bot ...`) or reply to one of its messages and it jumps into the conversation with recent channel context; unmentioned messages are ignored.
   - Occasional mild slang/swear only sometimes (code-gated, max one per reply); if someone gets angry about it, it apologizes and stays clean for a cooldown (`FUN_SWEAR_COOLDOWN_MS`, default 30 min). Toggle it per-server with `/swear on`, `/swear off`, or `/swear status` (mod role + server owner only).
   - Persistent trivia and Tic Tac Toe (you ❌ vs the bot ⭕; reply with a number 1–9 or a position name like “center”) with scoring/streaks/wins stored per member, plus would-you-rather, 8-ball, and jokes — deterministic games work even if the LLM is unavailable; open chat uses the LLM with history and a Hinglish fallback. Tic Tac Toe can be locked to a dedicated channel (setup-wizard button, mentioning the bot with “is channel ko tic tac toe channel bana do”, auto-created for new servers, or `DISCORD_TICTACTOE_CHANNEL_ID`); starts/moves elsewhere redirect there.
   - **Friend memory:** explicitly shared facts (“mera naam … hai”, “yaad rakhna …”, favourites/likes) are remembered per member and used naturally in later chats; ask “tumhe mere baare me kya pata hai” to recall them or “mere baare me sab bhool jao” to wipe memory + history. Older history is auto-summarized into long-term memory. Saying you’re bored starts a game automatically.
   - **Growth:** `/leaderboard` (top fun scores), daily first-win bonus (+20), and native polls from the agent channel (`poll banao: chai ya coffee?`). Slow replies show a placeholder that edits into the answer; a per-guild hourly LLM budget (`FUN_AI_GUILD_HOURLY_LIMIT`) caps gateway cost.

5. **Staff Applications (`/staff-panel`)**
   - Posts an “Apply for Staff” panel; the button opens a modal form (IGN, age, timezone/activity, experience, why join).
   - Submission opens a private `application-<user>` channel (like a ticket) containing the answers; duplicate pending applications are blocked.
   - Staff review with **Accept** (grants configured staff role, falling back to mod role; locks + renames channel, DMs applicant) or **Deny** (reason modal; applicant DMed the reason). Auto-setup creates a `📩｜staff-applications` channel and finishes setup by posting both panels.

4. **Moderation Suite (`/moderate`)**
   - `warn` / `timeout` / `kick` / `ban` / `purge` for staff, with case records in the DB and mod-log embeds. Hierarchy/permission checks use Discord’s kickable/bannable/timeoutable flags plus owner/self protections.

---

## 🚀 Setup & Installation

### 1. Requirements
- Bun >= 1.3 (pinned to 1.5.0 via `.bun-version` and `packageManager` in `package.json`)
- PostgreSQL database (Prisma datasource is PostgreSQL via `DATABASE_URL`; see `.env.example` / `docker-compose.yml` for a local Postgres).
- Discord Bot Token, Client ID, and Server Intents enabled.

### 2. Environment Configuration
Copy `.env.example` to `.env` and fill in your details:
```bash
cp .env.example .env
```
Ensure the following variable is configured:
```env
OPENAI_MODEL=auto/best-free
OPENAI_BASE_URL=https://your-openai-compatible-gateway-url
```

### 3. Database Migration & Validation
```bash
# Install dependencies (Bun)
bun install --frozen-lockfile

# Apply Prisma changes
bunx prisma db push

# Run the validation suite
bun run validate

# Run test runner
bun test
```

---

## ☁️ Deployment Target & Architecture

- **Primary Hosting:** Deploy as a **Web Service** on **Render Free Tier** (Bun build/start commands in `render.yaml`; Bun is included because `bun.lock` + `.bun-version` are present), or via the Bun-based `Dockerfile` / `docker-compose.yml`.
- **Keep-Alive:** Configured with a **Cloudflare Workers Cron Trigger** to periodically ping the `/health` endpoint to avoid Render's inactive spin-downs.
- **Production Database Caution:** SQLite is for local development only. Render has an **ephemeral filesystem**; use a free persistent **PostgreSQL** database in production.

---

## 🔒 Launch & Security Checklist

Ensure the following tasks are completed before launching the bot into production:

- [ ] **Rotate Credentials:** Rotate the Discord bot token and OpenAI API keys if they were ever pasted into chat or unencrypted files.
- [ ] **Enable Intents:** Enable **Message Content Intent** and **Server Members Intent** in the Discord Developer Portal under the Bot tab.
- [ ] **Validation Pass:** Run `bun run validate` and verify that all configuration settings are intact.
- [ ] **Test Execution:** Run `bun test` to ensure all bot handlers pass core behavior and structure checks.
