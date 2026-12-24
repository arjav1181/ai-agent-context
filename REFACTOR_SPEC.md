# Refactoring & Interface Specification for Discord Ticketing Bot (`discord-bot/REFACTOR_SPEC.md`)

This technical specification defines the modular refactoring architecture, exact JavaScript function signatures, input/output contracts, SQLite vs. PostgreSQL compatibility rules, and confirmed decisions for the custom Discord Ticketing & AI Moderation Bot (`v2.0.0`).

---

## 1. Target Folder Layout

To eliminate monolithic script coupling and establish a clean, production-grade structure, the project adopts the following directory layout under `discord-bot/`:

```
discord-bot/
├── config/                      # Environment variables and global configurations
├── prisma/                      # Prisma schema and local SQLite database
├── src/
│   ├── commands/                # Modularized Discord Slash Commands
│   │   ├── ticketing/           # /ticket-panel, /claim, /close, /setup
│   │   ├── mod_ai/              # /mod-ai (Moderator Agent triage & policies)
│   │   └── member_fun/          # /fun-ai (Member Fun mini-games & trivia)
│   ├── events/                  # Discord event listeners
│   │   ├── ready.js             # Client ready & global command registration
│   │   └── interactionCreate.js # Unified dispatcher for chat inputs and button/component interactions
│   ├── services/                # Core business logic engines
│   │   ├── ticketing/           # Ticket channel provisioning, state management, permission overrides
│   │   ├── ai/                  # LLM client wrapper, multi-stage guardrails, rate limiters
│   │   └── transcripts/         # HTML transcript generation and file export logic
│   ├── templates/               # HTML/CSS templates for transcripts
│   │   └── transcriptTemplate.html
│   └── utils/                   # Shared utilities, loggers, validation helpers
├── package.json
└── REFACTOR_SPEC.md             # This specification document
```

---

## 2. Module Contracts & Exact Function Signatures

### A. Command & Event Loaders (`src/events/interactionCreate.js`)
Responsible for routing slash commands and button interactions to their handlers.
* **Function Signature:** `async function handleInteraction(interaction: ChatInputCommandInteraction | ButtonInteraction): Promise<void>`
* **Inputs:** `interaction` (Discord.js Interaction object)
* **Outputs:** `void` (executes database updates or channel operations).
* **Contracts & Guarantees:** 
  - Validates option length (`.setMaxLength(500)` on all string inputs).
  - Handles deferral (`interaction.deferReply({ ephemeral: true })`) for long-running AI tasks.

### B. Ticket Service (`src/services/ticketing/ticketManager.js`)
Manages ticket creation, permission synchronization, claim actions, and closure states.
* **Function Signatures:**
  1. `async function handleTicketCreate(interaction: ButtonInteraction): Promise<{ channel: GuildTextBasedChannel, ticket: Ticket }>`
  2. `async function handleTicketClaim(interaction: ButtonInteraction): Promise<{ success: boolean, claimedBy: string }>`
  3. `async function handleTicketClose(interaction: ButtonInteraction): Promise<{ success: boolean, transcriptUrl: string }>`
* **Input / Output Contracts:**
  - `handleTicketCreate`: Prevents duplicate `OPEN` tickets per author. Creates a private channel under the configured category with explicit permission overrides (`ViewChannel`, `SendMessages`, etc.) for the member and staff.
  - `handleTicketClaim`: Verifies staff membership (via `modRoleId`), updates ticket status to `CLAIMED`, and assigns `claimedBy`.
  - `handleTicketClose`: Restricts closure to **Mods, Admins, and the Ticket Creator**. Sets status to `CLOSED`, triggers transcript generation, and starts the post-close workflow.
  - **Post-Close Workflow:** staff-only interactive prompt is sent to the staff each time to decide whether to "Delete Channel", "Lock & Rename (closed-*)" or "Archive to Category".

### C. Transcript Service (`src/services/transcripts/transcriptService.js`)
Compiles message history into formatted audit records.
* **Function Signature:** `async function generateTranscript(ticketId: string): Promise<{ htmlText: string, plainText: string }>`
* **Input / Output Contracts:**
  - **Input:** `ticketId` (String UUID).
  - **Output:** Compiles transcript into **both** HTML and plain-text attachment formats, sent to the configured log channel.

### D. LLM Client Wrapper (`src/services/ai/llmClient.js`)
Encapsulates communication with OpenAI (or compatible API endpoints).
* **Function Signatures:**
  1. `async function completeChat(messages: Array<{ role: string, content: string }>, options?: { temperature?: number, maxTokens?: number }): Promise<string>`
* **Input / Output Contracts:**
  - **Input:** Array of chat messages and optional parameters.
  - **Output:** Response using `OPENAI_MODEL=auto/best-free` via the OpenAI-compatible gateway (`OPENAI_BASE_URL`). Enforces context window truncation.

### E. Guardrails & Rate Limiter (`src/services/ai/guardrails.js`, `rateLimiter.js`)
Protects against prompt injections, toxic content, and API abuse.
* **Function Signatures:**
  1. `async function validatePromptGuardrails(prompt: string): Promise<{ passed: boolean, reason?: string }>`
  2. `function checkRateLimit(userId: string): { allowed: boolean, remaining: number, resetInMs: number }`

### F. Setup Command (`src/commands/ticketing/setup.js`)
Admin-only `/setup` command for guild configuration inside Discord.
* **Function Signature:** `async function handleSetup(interaction: ChatInputCommandInteraction): Promise<void>`

---

## 3. SQLite-Dev vs. PostgreSQL-Prod Compatibility Rules in Prisma

To ensure seamless transitions from local SQLite testing (`file:./dev.db`) to production PostgreSQL (`DATABASE_URL`), the following Prisma schema and type compatibility rules are enforced:

1. **Datasource Provider Switching:** Parametrized or switched via environment configuration.
2. **Auto-increment & UUIDs:** Primary keys use `@id @default(uuid())` or `@default(autoincrement())` for cross-database compatibility.
3. **JSON Fields:** SQLite stores JSON objects as serialized `String` (`stateJson`), whereas PostgreSQL natively supports the `Json` type. Helpers parse/stringify JSON data transparently.
4. **Database Caveat:** Local SQLite development databases are ephemeral on Render. **Must use a free persistent PostgreSQL database in production!**

---

## 4. Confirmed Architecture & System Design Decisions

All previous open questions have been fully resolved with the following confirmed engineering decisions:

1. **AI Engine:**
   - **OpenAI Model:** `OPENAI_MODEL=auto/best-free`
   - **Gateway:** Connected via OpenAI-compatible gateway using `OPENAI_BASE_URL` in `.env`.

2. **Ticket Closure & Workflow:**
   - **Close Permissions:** Mods, Admins, and the **Ticket Creator** are authorized to initiate ticket closure.
   - **Post-Close Action:** Staff is actively **prompted each time** via interactive choices:
     - *Delete Channel*
     - *Lock & Rename (`closed-*`)*
     - *Archive to Category*
     - (Note: Workflow selection is restricted to staff-only).

3. **Audit Transcripts:**
   - **Format:** Generates **both** HTML and plain-text file attachments.
   - **Destination:** Dispatched automatically to the configured Discord log channel.

4. **Bot Configuration:**
   - Managed directly within Discord using an Admin `/setup` command to easily store and update Guild configuration.

5. **Deployment & Runtime Infrastructure:**
   - **Deployment Target:** Hosted on Render Free Tier as a Web Service.
   - **Health Server:** Express server running a `/health` endpoint to handle Render's web traffic checks.
   - **Keep-Alive Cron:** Kept active using a Cloudflare Workers Cron Trigger keep-alive ping to prevent Render service sleep/spin-downs.
   - **Production Storage:** PostgreSQL database (e.g. Supabase, Neon, etc.) is mandated since Render Web Service local file storage is ephemeral.
