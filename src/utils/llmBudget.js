// Per-guild fixed-window LLM call budget (protects gateway quota/cost).
// Env: FUN_AI_GUILD_HOURLY_LIMIT (default 300 calls/hour/guild; 0 = unlimited).
const windows = new Map(); // guildId -> { start, count }
const WINDOW_MS = 60 * 60 * 1000;

function guildHourlyLimit() {
    const n = Number(process.env.FUN_AI_GUILD_HOURLY_LIMIT);
    if (Number.isFinite(n) && n === 0) return 0;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 300;
}

function trySpendLlmCall(guildId) {
    const limit = guildHourlyLimit();
    if (!limit) return true;
    const key = String(guildId || 'dm');
    const now = Date.now();
    let entry = windows.get(key);
    if (!entry || entry.start + WINDOW_MS <= now) {
        entry = { start: now, count: 0 };
        windows.set(key, entry);
    }
    if (entry.count >= limit) return false;
    entry.count += 1;
    return true;
}

function getLlmBudgetCount(guildId) {
    const entry = windows.get(String(guildId || 'dm'));
    if (!entry || entry.start + WINDOW_MS <= Date.now()) return 0;
    return entry.count;
}

function resetLlmBudget() {
    windows.clear();
}

module.exports = { trySpendLlmCall, getLlmBudgetCount, resetLlmBudget, guildHourlyLimit };
