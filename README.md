# Custom Discord Ticketing Bot (v2.0.0)

A production-ready Discord bot built with **Discord.js v14**, **Node.js**, **Prisma**, and integrated AI assistant modules.

---

## 🌟 Key Features

1. **Tickets v2 Engine**
   - **Interactive Setup:** Configure guild settings directly in Discord using the admin-only `/setup` command.
   - **Ticket Management:** Deploy ticket panel with `/ticket-panel`. Auto-generates private channels with strict permission overrides.
   - **Inclusive Close Actions:** Ticket creator, Mods, and Admins can close tickets.
   - **Staff-Led Post-Close Workflow:** Prompts staff with dynamic choices on closure (*Delete Channel*, *Lock & Rename `closed-*`*, or *Archive to Category*).
   - **Dual Transcripts:** Automatically delivers **both** HTML & plain-text transcripts to the configured log channel.

2. **Moderator AI Assistant (`/mod-ai`)**
   - In-chat triage and auto-draft suggestions using `OPENAI_MODEL=auto/best-free` through an OpenAI-compatible gateway (`OPENAI_BASE_URL`).

3. **Member Fun AI Agent (`/fun-ai`)**
   - Interactive AI trivia sessions and mini-games.

---

## 🚀 Setup & Installation

### 1. Requirements
- Node.js (v18+)
- Local SQLite database (for dev only) or persistent PostgreSQL (mandated for production).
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
# Apply Prisma changes
npx prisma db push

# Run the validation suite
npm run validate

# Run test runner
node --test
```

---

## ☁️ Deployment Target & Architecture

- **Primary Hosting:** Deploy as a **Web Service** on **Render Free Tier**.
- **Keep-Alive:** Configured with a **Cloudflare Workers Cron Trigger** to periodically ping the `/health` endpoint to avoid Render's inactive spin-downs.
- **Production Database Caution:** SQLite is for local development only. Render has an **ephemeral filesystem**; use a free persistent **PostgreSQL** database in production.

---

## 🔒 Launch & Security Checklist

Ensure the following tasks are completed before launching the bot into production:

- [ ] **Rotate Credentials:** Rotate the Discord bot token and OpenAI API keys if they were ever pasted into chat or unencrypted files.
- [ ] **Enable Intents:** Enable **Message Content Intent** and **Server Members Intent** in the Discord Developer Portal under the Bot tab.
- [ ] **Validation Pass:** Run `npm run validate` and verify that all configuration settings are intact.
- [ ] **Test Execution:** Run `node --test` to ensure all bot handlers pass core behavior and structure checks.
