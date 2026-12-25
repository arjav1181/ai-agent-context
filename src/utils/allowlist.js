// Private-bot guild allowlist, controlled by the bot owner via env:
//   DISCORD_ALLOWED_GUILD_IDS=serverId1,serverId2
// The bot only works in listed guilds and leaves any others (when a list is set).
function getAllowedGuildIds() {
    const raw = String(process.env.DISCORD_ALLOWED_GUILD_IDS || '');
    return [...new Set(raw.split(',').map((s) => s.trim()).filter((s) => /^\d+$/.test(s)))];
}

function isGuildAllowed(guildId) {
    if (!guildId) return false;
    return getAllowedGuildIds().includes(String(guildId));
}

module.exports = { getAllowedGuildIds, isGuildAllowed };
