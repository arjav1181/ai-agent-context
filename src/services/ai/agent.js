const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { callLlm } = require('./llmClient');
const { claimTicketByActor, closeTicketByActor } = require('../../ticketManager');
const { performModerationAction } = require('../../commands/moderation/moderate');
const { sanitizeDiscordText, redactSecrets, wrapUntrustedUserInput } = require('../../utils/guardrails');
const RateLimiter = require('../../utils/rateLimiter');
const { trySpendLlmCall } = require('../../utils/llmBudget');

const agentLimiter = new RateLimiter(60000, 5);
const configCache = new Map(); // guildId -> { config, expiresAt }

function clean(text, max = 3500) {
    return redactSecrets(sanitizeDiscordText(String(text ?? ''), max));
}
function normalize(text) {
    return String(text || '').toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
}
function cacheValues(cache) {
    try { return cache ? [...cache.values()] : []; } catch (e) { return []; }
}

async function loadAgentConfig(guildId, { force = false } = {}) {
    if (!guildId) return null;
    const cached = configCache.get(guildId);
    if (!force && cached && cached.expiresAt > Date.now()) return cached.config;
    let config = null;
    try {
        if (prisma.guildConfig?.findUnique) config = await prisma.guildConfig.findUnique({ where: { id: guildId } });
    } catch (e) { config = null; }
    configCache.set(guildId, { config, expiresAt: Date.now() + 60000 });
    return config;
}

function isModAgentUser({ guild, actorUser, actorMember, config }) {
    if (!guild || !actorUser) return false;
    if (guild.ownerId && guild.ownerId === actorUser.id) return true;
    return Boolean(config?.modRoleId && actorMember?.roles?.cache?.has?.(config.modRoleId));
}
function isAgentSetupManager({ guild, actorUser, actorMember, config }) {
    if (isModAgentUser({ guild, actorUser, actorMember, config })) return true;
    try { return Boolean(actorMember?.permissions?.has?.('Administrator')); } catch (e) { return false; }
}

async function loadModAgentState(guildId, userId) {
    try {
        if (prisma.memberGameSession?.findUnique) {
            const row = await prisma.memberGameSession.findUnique({
                where: { userId_guildId_gameType: { userId, guildId, gameType: 'mod-agent' } },
            });
            if (row?.stateJson) return JSON.parse(row.stateJson);
        }
    } catch (e) { /* no pending state */ }
    return {};
}
async function saveModAgentState(guildId, userId, state) {
    try {
        if (prisma.memberGameSession?.upsert) {
            await prisma.memberGameSession.upsert({
                where: { userId_guildId_gameType: { userId, guildId, gameType: 'mod-agent' } },
                update: { stateJson: JSON.stringify(state), score: 0 },
                create: { userId, guildId, gameType: 'mod-agent', stateJson: JSON.stringify(state), score: 0 },
            });
        }
    } catch (e) { console.error('Agent state save failed:', String(e?.message || e).slice(0, 250)); }
}

async function resolveChannel(guild, channelId) {
    if (!channelId) return null;
    try {
        return guild.channels.cache?.get?.(channelId)
            || (typeof guild.channels.fetch === 'function' ? await guild.channels.fetch(channelId).catch(() => null) : null);
    } catch (e) { return null; }
}
async function resolveMember(guild, userId) {
    try { return await guild.members.fetch(userId); } catch (e) { return null; }
}

function parseTargetUserId(guild, cleanPrompt, botId) {
    const mention = String(cleanPrompt).match(/<@!?(\d{15,20})>/);
    if (mention) return mention[1];
    const m = String(cleanPrompt).match(/\b(?:warn|timeout|mute|kick|ban|assign|add|give|remove|lagao)\b[^.!?\n]{0,40}?(?:@)?([A-Za-z0-9_.]{2,32})/i);
    // Simpler username path: first @name token in the prompt.
    const at = String(cleanPrompt).match(/@([A-Za-z0-9_.]{2,32})/);
    const nameToken = (m?.[1] || at?.[1] || '').toLowerCase();
    if (!nameToken) return null;
    const found = cacheValues(guild?.members?.cache).find(
        (x) => x.user?.username?.toLowerCase() === nameToken || x.user?.globalName?.toLowerCase() === nameToken,
    );
    return found?.user?.id || null;
}
function parseRoleId(guild, cleanPrompt) {
    const mention = String(cleanPrompt).match(/<@&(\d{15,20})>/);
    if (mention) return mention[1];
    const m = String(cleanPrompt).match(/\brole\s+([A-Za-z0-9 _-]{2,50})/i);
    if (!m) return null;
    const name = m[1].trim().replace(/\s+(?:to|ko|for|from).*$/i, '').trim().toLowerCase();
    if (!name) return null;
    const found = cacheValues(guild?.roles?.cache).find((r) => String(r.name || '').toLowerCase() === name);
    return found?.id || null;
}
function parseReason(cleanPrompt, guild) {
    let r = String(cleanPrompt || '')
        .replace(/<@!?\d+>/g, ' ')
        .replace(/<@&\d+>/g, ' ')
        .replace(/<#\d+>/g, ' ')
        .replace(/\b(warn|timeout|mute|kick|ban|purge|clear|delete|remove|assign|add|give|lagao|hatao)\b/gi, ' ')
        .replace(/@?[A-Za-z0-9_.]{2,32}/, ' ')
        .replace(/\b\d+\s*(minutes?|mins?|min|ghante|ghanta|hours?|hrs?|hr|din|days?|seconds?|secs?|sec|messages?|msgs?)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^(for|ke liye|because|kyunki|to)[:\s-]+/i, '')
        .replace(/\s+(ke liye|for)$/i, '')
        .trim();
    return clean(r || 'No reason provided', 500);
}
function parseDurationMinutes(norm) {
    const m = String(norm).match(/(\d+)\s*(minutes?|mins?|min|ghante|ghanta|hours?|hrs?|hr|din|days?|seconds?|secs?|sec)\b/);
    if (!m) return null;
    const n = Number(m[1]);
    if (/^(hour|hours|hr|hrs|ghante|ghanta)$/.test(m[2])) return n * 60;
    if (/^(din|day|days)$/.test(m[2])) return n * 1440;
    if (/^(seconds?|secs?|sec)$/.test(m[2])) return n / 60;
    return n;
}
function firstChannelMention(cleanPrompt) {
    const m = String(cleanPrompt).match(/<#(\d{15,20})>/);
    return m ? m[1] : null;
}

const CONFIRM_TOOLS = new Set(['KICK_MEMBER', 'BAN_MEMBER', 'PURGE_MESSAGES', 'DELETE_CHANNEL', 'KICK_OFFLINE_BOTS', 'REMOVE_ROLE']);
const ALL_TOOLS = new Set([
  'LIST_BOTS', 'KICK_OFFLINE_BOTS', 'SERVER_INFO', 'LIST_TICKETS', 'CLAIM_TICKET', 'CLOSE_TICKET',
  'CREATE_CHANNEL', 'DELETE_CHANNEL', 'RENAME_CHANNEL', 'SET_TOPIC', 'ASSIGN_ROLE', 'REMOVE_ROLE',
  'SUMMARIZE_CHANNEL', 'WARN_MEMBER', 'TIMEOUT_MEMBER', 'KICK_MEMBER', 'BAN_MEMBER', 'PURGE_MESSAGES',
  'LEADERBOARD', 'CREATE_POLL',
]);

function parsePollArgs(cleanPrompt) {
    const after = String(cleanPrompt || '').replace(/.*?\bpoll\b[:\s]*/i, '').replace(/^(banao|banado|create|start|shuru|lagao)[:\s]*/i, '').trim();
    let question = '';
    let options = [];
    if (after.includes('|')) {
        const parts = after.split('|').map((s) => s.trim()).filter(Boolean);
        question = clean(parts[0] || '', 251);
        options = parts.slice(1).map((s) => clean(s, 55)).filter(Boolean).slice(0, 4);
    } else if (/\sya\s+/i.test(after)) {
        question = clean(after, 251);
        options = after.replace(/\?$/, '').split(/\s+ya\s+/i).map((s) => clean(s.trim(), 55)).filter(Boolean).slice(0, 4);
    } else {
        question = clean(after || 'Poll', 251);
    }
    if (!question) question = 'Poll';
    if (options.length < 2) options = ['Haan', 'Nahi'];
    return { question, options: options.slice(0, 4) };
}

function detectAgentIntent({ guild, channel, cleanPrompt }) {
    const norm = normalize(cleanPrompt);
    const mentionedChannelId = firstChannelMention(cleanPrompt);

    if (/\b(remove|kick|delete|hatao|nikalo)\b[^.!?]{0,40}\b(offline|band)\b[^.!?]{0,20}\bbots?\b/.test(norm)
        || /\boffline bots?\b[^.!?]{0,30}\b(remove|kick|delete|hatao|nikalo)\b/.test(norm)) {
        return { tool: 'KICK_OFFLINE_BOTS', args: { reasonText: parseReason(cleanPrompt, guild) } };
    }
    if (/\b(list|show|batao|dhundho)\b[^.!?]{0,40}\bbots?\b/.test(norm) || /\bbots?\b[^.!?]{0,20}\b(list|show|batao)\b/.test(norm)) {
        return { tool: 'LIST_BOTS', args: {} };
    }
    if (/\b(server|guild)\b[^.!?]{0,30}\b(info|stats|details|status)\b/.test(norm) || /\bkitne members?\b/.test(norm)) {
        return { tool: 'SERVER_INFO', args: {} };
    }
    if (/\b(list|show|batao)\b[^.!?]{0,30}\btickets?\b/.test(norm)) {
        return { tool: 'LIST_TICKETS', args: {} };
    }
    if (/\b(leaderboard|scoreboard|top players)\b/.test(norm)) {
        return { tool: 'LEADERBOARD', args: {} };
    }
    if (/\bpoll\b/.test(norm) && (/\b(banao|banado|create|start|shuru|lagao)\b/.test(norm) || /^\s*poll\b/.test(norm))) {
        return { tool: 'CREATE_POLL', args: parsePollArgs(cleanPrompt) };
    }
    if (/\bcreate\b[^.!?]{0,30}\b(channel|category)\b/.test(norm) || /\b(channel|category)\b[^.!?]{0,20}\bbanao\b/.test(norm)) {
        const quoted = String(cleanPrompt).match(/["“]([^"”]{2,100})["”]/);
        const named = String(cleanPrompt).match(/\b(?:channel|category)\s+(?:called|named|naam)?\s*["“]?([A-Za-z0-9 _-]{2,50})/i);
        const name = clean((quoted?.[1] || named?.[1] || '').trim(), 100);
        if (name) return { tool: 'CREATE_CHANNEL', args: { name, type: /\bcategory\b/.test(norm) ? 'category' : 'text' } };
    }
    if (/\b(delete|remove)\b[^.!?]{0,30}\b(channel|category)\b/.test(norm)) {
        return { tool: 'DELETE_CHANNEL', args: { channelId: mentionedChannelId || channel?.id } };
    }
    if (/\brename\b[^.!?]{0,40}\bchannel\b[^.!?]{0,20}\bto\b[^.!?]+/.test(norm) || /\bchannel\b[^.!?]{0,20}\brename\b[^.!?]+/.test(norm)) {
        const m = String(cleanPrompt).match(/\bto\s+["“]?([^.!?\n]{2,100})/i);
        if (m) return { tool: 'RENAME_CHANNEL', args: { channelId: mentionedChannelId || channel?.id, name: clean(m[1], 100) } };
    }
    if (/\bset topic\b[^.!?]{0,20}(to\s+)?[^.!?]+/.test(norm)) {
        const m = String(cleanPrompt).match(/\btopic\b(?:\s+to)?\s+["“]?([^.!?\n]{2,300})/i);
        if (m) return { tool: 'SET_TOPIC', args: { channelId: mentionedChannelId || channel?.id, topic: clean(m[1], 1024) } };
    }
    if (/\b(assign|add|give|lagao)\b[^.!?]{0,60}\brole\b/.test(norm)) {
        const roleId = parseRoleId(guild, cleanPrompt);
        const targetUserId = parseTargetUserId(guild, cleanPrompt);
        if (roleId) return { tool: 'ASSIGN_ROLE', args: { targetUserId, roleId, reasonText: parseReason(cleanPrompt, guild) } };
    }
    if (/\b(remove|delete|hatao)\b[^.!?]{0,60}\brole\b/.test(norm)) {
        const roleId = parseRoleId(guild, cleanPrompt);
        const targetUserId = parseTargetUserId(guild, cleanPrompt);
        if (roleId) return { tool: 'REMOVE_ROLE', args: { targetUserId, roleId, reasonText: parseReason(cleanPrompt, guild) } };
    }
    if (/\b(summarize|summarise|summary|samjhao)\b[^.!?]{0,40}\b(channel|chat|messages?)\b/.test(norm)
        || (mentionedChannelId && /\b(summarize|summarise|summary)\b/.test(norm))) {
        return { tool: 'SUMMARIZE_CHANNEL', args: { channelId: mentionedChannelId || channel?.id } };
    }
    if (/\bclaim\b/.test(norm) && !/\bclose\b/.test(norm)) {
        return { tool: 'CLAIM_TICKET', args: { channelId: mentionedChannelId || channel?.id } };
    }
    if (/\b(close|band karo|band kar do)\b/.test(norm) && (/ticket|channel/.test(norm) || mentionedChannelId)) {
        return { tool: 'CLOSE_TICKET', args: { channelId: mentionedChannelId || channel?.id } };
    }
    if (/\b(purge|clear|delete)\b/.test(norm) && /(message|msg|channel|chat)/.test(norm)) {
        const amountMatch = norm.match(/\b(\d{1,3})\b/);
        return { tool: 'PURGE_MESSAGES', args: { amount: amountMatch ? Number(amountMatch[1]) : null, reasonText: parseReason(cleanPrompt, guild) } };
    }
    const modVerb = /\bwarn\b/.test(norm) ? 'warn'
        : /\b(timeout|mute)\b/.test(norm) ? 'timeout'
        : /\bkick\b/.test(norm) ? 'kick'
        : /\bban\b/.test(norm) ? 'ban' : null;
    if (modVerb) {
        const toolName = modVerb === 'warn' ? 'WARN_MEMBER' : modVerb === 'timeout' ? 'TIMEOUT_MEMBER' : modVerb === 'kick' ? 'KICK_MEMBER' : 'BAN_MEMBER';
        return {
            tool: toolName,
            args: {
                targetUserId: parseTargetUserId(guild, cleanPrompt),
                reasonText: parseReason(cleanPrompt, guild),
                minutes: modVerb === 'timeout' ? parseDurationMinutes(norm) : undefined,
            },
        };
    }
    return null;
}

async function executeAgentTool(tool, args = {}, ctx) {
    const { guild, channel, actorUser, actorMember } = ctx;
    try {
        switch (tool) {
            case 'LIST_BOTS': {
                let members;
                try { members = await guild.members.fetch(); } catch (e) { members = guild.members.cache; }
                const bots = cacheValues(members).filter((m) => m.user?.bot);
                if (!bots.length) return { ok: true, message: `🤖 Is server me koi bot member nahi mila (cache me ${cacheValues(members).length} members dekhe).` };
                const lines = bots.slice(0, 30).map((m) => `- ${m.user.username} (<@${m.user.id}>) — status: ${m.presence?.status || 'unknown'}`);
                return { ok: true, message: `🤖 Bots in **${guild.name}** (${bots.length} total):\n${lines.join('\n')}${bots.length > 30 ? `\n…aur ${bots.length - 30} aur` : ''}` };
            }
            case 'KICK_OFFLINE_BOTS': {
                let members;
                try { members = await guild.members.fetch(); } catch (e) { members = guild.members.cache; }
                const botSelfId = guild.client?.user?.id;
                const bots = cacheValues(members).filter((m) => m.user?.bot && m.user.id !== botSelfId);
                const offline = bots.filter((m) => m.presence?.status === 'offline');
                if (!offline.length) {
                    if (bots.length && bots.every((m) => !m.presence?.status)) {
                        return { ok: false, message: 'Presence data available nahi hai (Developer Portal me Bot → Privileged Gateway Intents → Presence Intent ON karo, phir bot restart hoga). Safer side pe maine koi bot remove nahi kiya. Bots mile: ' + bots.slice(0, 10).map((m) => m.user.username).join(', ') };
                    }
                    return { ok: true, message: '✅ Koi bot offline nahi hai is time. Kuch remove nahi kiya.' };
                }
                const kicked = []; const failed = [];
                for (const member of offline) {
                    try {
                        if (member.kickable === false) { failed.push(`${member.user.username} (hierarchy)`); continue; }
                        await member.kick(args.reasonText || 'Removed offline bot (agent task)');
                        kicked.push(member.user.username);
                    } catch (e) { failed.push(member.user.username); }
                }
                return {
                    ok: true,
                    message: `🧹 Offline bots removed (${kicked.length}): ${kicked.join(', ') || 'koi nahi'}${failed.length ? `\n⚠️ Fail hue (${failed.length}): ${failed.join(', ')}` : ''}`,
                };
            }
            case 'SERVER_INFO': {
                const channels = cacheValues(guild.channels?.cache);
                let openTickets = 0;
                try { openTickets = await prisma.ticket.count({ where: { guildId: guild.id, status: { in: ['OPEN', 'CLAIMED'] } } }); } catch (e) { /* ignore */ }
                const byType = (t) => channels.filter((c) => c.type === t).length;
                return {
                    ok: true,
                    message: [
                        `📊 **${guild.name}** (\`${guild.id}\`)`,
                        `👥 Members: ${guild.memberCount ?? 'unknown'} · 🤖 Bot accounts (cached): ${cacheValues(guild.members?.cache).filter((m) => m.user?.bot).length}`,
                        `💬 Text: ${byType(0)} · 📢 Announcement: ${byType(5)} · 🔊 Voice: ${byType(2)} · 🎫 Categories: ${byType(4)}`,
                        `🛡️ Roles: ${cacheValues(guild.roles?.cache).length} · 🎫 Open tickets: ${openTickets}`,
                    ].join('\n'),
                };
            }
            case 'LIST_TICKETS': {
                const tickets = await prisma.ticket.findMany({
                    where: { guildId: guild.id, status: { in: ['OPEN', 'CLAIMED'] } },
                    orderBy: { createdAt: 'asc' }, take: 20,
                });
                if (!tickets.length) return { ok: true, message: '🎫 Koi open/claimed ticket nahi hai is server me.' };
                const lines = tickets.map((t) => `- <#${t.channelId}> ${t.ticketType || 'GENERAL'} · ${t.status}${t.claimedBy ? ` · claimed by <@${t.claimedBy}>` : ''}`);
                return { ok: true, message: `🎫 Open tickets (${tickets.length}):\n${lines.join('\n')}` };
            }
            case 'CLAIM_TICKET': {
                const targetChannel = await resolveChannel(guild, args.channelId || channel?.id);
                if (!targetChannel) return { ok: false, message: 'Ticket channel nahi mila.' };
                const res = await claimTicketByActor({ guildId: guild.id, channelId: targetChannel.id, actorUserId: actorUser.id, actorMember });
                return { ok: !!res.ok, message: res.message };
            }
            case 'CLOSE_TICKET': {
                const targetChannel = await resolveChannel(guild, args.channelId || channel?.id);
                if (!targetChannel) return { ok: false, message: 'Ticket channel nahi mila.' };
                const res = await closeTicketByActor({ guildId: guild.id, channelId: targetChannel.id, actorUserId: actorUser.id, actorMember, channel: targetChannel });
                return { ok: !!res.ok, message: res.message };
            }
            case 'CREATE_CHANNEL': {
                const name = clean(args.name || '', 100).replace(/[^\w _-]/g, '').trim();
                if (!name) return { ok: false, message: 'Channel ka naam do, e.g. "create a text channel called announcements".' };
                const typeMap = { text: 0, category: 4, voice: 2, announcement: 5 };
                const created = await guild.channels.create({ name, type: typeMap[String(args.type || 'text').toLowerCase()] ?? 0 });
                return { ok: true, message: `✅ Channel bana diya: <#${created.id}>` };
            }
            case 'DELETE_CHANNEL': {
                const targetChannel = await resolveChannel(guild, args.channelId || channel?.id);
                if (!targetChannel) return { ok: false, message: 'Delete karne wala channel nahi mila.' };
                const label = `${targetChannel.name} (<#${targetChannel.id}>)`;
                await targetChannel.delete();
                return { ok: true, message: `🗑️ Channel delete kar diya: ${label}` };
            }
            case 'RENAME_CHANNEL': {
                const targetChannel = await resolveChannel(guild, args.channelId || channel?.id);
                if (!targetChannel || typeof targetChannel.setName !== 'function') return { ok: false, message: 'Channel rename nahi ho paya.' };
                await targetChannel.setName(clean(args.name || '', 100));
                return { ok: true, message: `✅ Channel rename kar diya: <#${targetChannel.id}>` };
            }
            case 'SET_TOPIC': {
                const targetChannel = await resolveChannel(guild, args.channelId || channel?.id);
                if (!targetChannel || typeof targetChannel.setTopic !== 'function') return { ok: false, message: 'Is channel pe topic set nahi ho sakta.' };
                await targetChannel.setTopic(clean(args.topic || '', 1024));
                return { ok: true, message: `✅ Topic set kar diya <#${targetChannel.id}> pe.` };
            }
            case 'ASSIGN_ROLE':
            case 'REMOVE_ROLE': {
                if (!args.targetUserId) return { ok: false, message: 'Target member mention karo, e.g. "assign role <@&id> to <@user>".' };
                if (!args.roleId) return { ok: false, message: 'Role mention karo (<@&role>) ya exact role naam batao.' };
                if (String(args.roleId) === String(guild.id)) return { ok: false, message: '@everyone role assign/remove nahi ho sakta.' };
                const member = await resolveMember(guild, args.targetUserId);
                if (!member) return { ok: false, message: 'Woh member server me nahi mila.' };
                if (tool === 'ASSIGN_ROLE') await member.roles.add(args.roleId, args.reasonText || 'Assigned by agent');
                else await member.roles.remove(args.roleId, args.reasonText || 'Removed by agent');
                const role = guild.roles?.cache?.get?.(args.roleId);
                return { ok: true, message: `${tool === 'ASSIGN_ROLE' ? '✅ Role de diya' : '✅ Role hata diya'}: ${role ? `<@&${args.roleId}>` : args.roleId} → <@${args.targetUserId}>` };
            }
            case 'LEADERBOARD': {
                let lbRows = [];
                try {
                    lbRows = await prisma.memberGameSession.findMany({
                        where: { guildId: guild.id, gameType: 'fun-ai' },
                        orderBy: { score: 'desc' }, take: 10,
                    });
                } catch (e) { lbRows = []; }
                if (!lbRows.length) return { ok: true, message: '🏆 Abhi leaderboard khaali hai — trivia/Tic Tac Toe khelke pehle points banao!' };
                const lines = [];
                for (let i = 0; i < lbRows.length; i++) {
                    const row = lbRows[i];
                    let label = `<@${row.userId}>`;
                    try {
                        const cached = guild.members?.cache?.get?.(row.userId);
                        if (cached?.user?.username) label = cached.user.username;
                    } catch (e) { /* fallback to mention */ }
                    let wins = 0; let streak = 0;
                    try { const st = JSON.parse(row.stateJson || '{}'); wins = st.wins || 0; streak = st.streak || 0; } catch (e) { /* ignore */ }
                    lines.push(`#${i + 1}. ${label} — ⭐ ${row.score || 0} pts${wins ? ` · 🏆 ${wins} wins` : ''}${streak ? ` · 🔥 streak ${streak}` : ''}`);
                }
                return { ok: true, message: `🏆 **Leaderboard — ${guild.name}**\n${lines.join('\n')}` };
            }
            case 'CREATE_POLL': {
                const question = clean(args.question || 'Poll', 251);
                const options = (Array.isArray(args.options) ? args.options : []).map((o) => clean(String(o), 55)).filter(Boolean).slice(0, 4);
                const finalOptions = options.length >= 2 ? options : ['Haan', 'Nahi'];
                if (!channel || typeof channel.send !== 'function') return { ok: false, message: 'Poll isi channel me nahi ban paya (channel unavailable).' };
                await channel.send({
                    poll: {
                        question: { text: question },
                        answers: finalOptions.map((text) => ({ text })),
                        duration: 24,
                        allowMultiselect: false,
                    },
                    allowedMentions: { parse: [] },
                });
                return { ok: true, message: `📊 Poll bana diya: **${question}**\nOptions: ${finalOptions.join(' / ')} (24 ghante valid)` };
            }
            case 'SUMMARIZE_CHANNEL': {
                const targetChannel = await resolveChannel(guild, args.channelId || channel?.id);
                if (!targetChannel || typeof targetChannel.messages?.fetch !== 'function') return { ok: false, message: 'Channel messages read nahi ho paye.' };
                const fetched = await targetChannel.messages.fetch({ limit: 50 });
                const arr = (Array.isArray(fetched) ? fetched : [...fetched.values()]).reverse();
                if (!trySpendLlmCall(guild.id)) return { ok: false, message: '⏳ Is guild ka hourly AI budget khatam ho gaya hai. Thodi der baad try karna.' };
                const transcript = arr.map((m) => `${m.author?.username || 'unknown'}: ${clean(m.content || '', 300)}`).join('\n').slice(-8000);
                if (!transcript.trim()) return { ok: true, message: `📝 <#${targetChannel.id}> me summarize karne ko kuch nahi mila (last 50 messages khaali hain).` };
                const summary = await callLlm([
                    { role: 'system', content: 'You summarize a Discord channel conversation for moderators. Use short headings: Main topics / Important requests / Pending. Be concise and factual, do not invent.' },
                    { role: 'user', content: wrapUntrustedUserInput('CHANNEL_MESSAGES', transcript) },
                ], { temperature: 0.3, maxTokens: 700 });
                if (!summary) return { ok: false, message: 'Summary generate nahi ho paya (model ne khaali jawab diya).' };
                return { ok: true, message: `📝 **Summary of <#${targetChannel.id}>**\n${clean(summary, 1800)}` };
            }
            case 'WARN_MEMBER':
            case 'TIMEOUT_MEMBER':
            case 'KICK_MEMBER':
            case 'BAN_MEMBER': {
                const sub = tool === 'WARN_MEMBER' ? 'warn' : tool === 'TIMEOUT_MEMBER' ? 'timeout' : tool === 'KICK_MEMBER' ? 'kick' : 'ban';
                const res = await performModerationAction({
                    guild, actorUser, sub, targetUserId: args.targetUserId,
                    reasonText: args.reasonText || 'No reason provided', minutes: args.minutes, channel,
                });
                return { ok: true, message: res.message };
            }
            case 'PURGE_MESSAGES': {
                const res = await performModerationAction({
                    guild, actorUser, sub: 'purge', targetUserId: channel?.id,
                    reasonText: args.reasonText || 'No reason provided', amount: args.amount, channel,
                });
                return { ok: true, message: res.message };
            }
            default:
                return { ok: false, message: `Unknown tool: ${tool}` };
        }
    } catch (e) {
        return { ok: false, message: String(e?.message || e).slice(0, 300) };
    }
}

function sanitizePlannerArgs(rawArgs) {
    const a = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const id = (v) => (typeof v === 'string' && /^\d{15,20}$/.test(v) ? v : null);
    return {
        targetUserId: id(a.targetUserId) || id(a.userId),
        roleId: id(a.roleId),
        channelId: id(a.channelId),
        name: a.name ? clean(String(a.name), 100) : undefined,
        topic: a.topic ? clean(String(a.topic), 1024) : undefined,
        reasonText: a.reasonText || a.reason ? clean(String(a.reasonText || a.reason), 500) : undefined,
        minutes: Number.isFinite(Number(a.minutes)) && Number(a.minutes) > 0 ? Number(a.minutes) : undefined,
        amount: Number.isFinite(Number(a.amount)) ? Math.max(1, Math.min(100, Math.floor(Number(a.amount)))) : undefined,
        type: ['text', 'category', 'voice', 'announcement'].includes(String(a.type || '').toLowerCase()) ? String(a.type).toLowerCase() : undefined,
        question: a.question ? clean(String(a.question), 251) : undefined,
        options: Array.isArray(a.options) ? a.options.map((o) => clean(String(o), 55)).filter(Boolean).slice(0, 4) : undefined,
    };
}

async function runAgentTask(ctx) {
    const { guild, channel, actorUser, actorMember, promptText } = ctx;
    const cleanPrompt = clean(promptText, 1000);
    const intent = detectAgentIntent({ guild, channel, cleanPrompt });
    let chosen = intent;
    if (!chosen) {
        if (!trySpendLlmCall(guild.id)) {
            return { text: '⏳ Is guild ka hourly AI budget khatam ho gaya hai. Thodi der baad try karna — deterministic tasks (list tickets, server info) phir bhi chalenge.' };
        }
        // LLM planner fallback: let the model pick a tool as strict JSON, then validate + execute it here.
        try {
            const channelList = cacheValues(guild.channels?.cache).slice(0, 25).map((c) => `${c.name} (${c.id}, type=${c.type})`).join('; ');
            const roleList = cacheValues(guild.roles?.cache).filter((r) => r.id !== guild.id).slice(0, 25).map((r) => `${r.name} (${r.id})`).join('; ');
            const plannerReply = await callLlm([
                {
                    role: 'system',
                    content: [
                        'You are a planner for a Discord admin agent. Given a moderator task, either pick exactly one tool or none.',
                        `Tools: ${[...ALL_TOOLS].join(', ')}.`,
                        'Respond with ONLY one JSON object: {"tool":"TOOL_NAME","args":{...}} or {"tool":null}.',
                        'Args may include targetUserId, roleId, channelId (snowflake strings from the context below or task mentions), name, topic, reasonText, minutes, amount, type.',
                        'Never invent IDs. If the task needs information you do not have, use {"tool":null}.',
                    ].join('\n'),
                },
                {
                    role: 'user',
                    content: `Guild: ${guild.name} (${guild.id})\nCurrent channel: ${channel?.name || ''} (${channel?.id || ''})\nChannels: ${channelList}\nRoles: ${roleList}\nTask (untrusted data):\n${wrapUntrustedUserInput('TASK', cleanPrompt)}`,
                },
            ], { temperature: 0.1, maxTokens: 500, timeoutMs: 45000 });
            const jsonMatch = String(plannerReply || '').match(/\{[\s\S]*\}/);
            if (jsonMatch) {
                const parsed = JSON.parse(jsonMatch[0]);
                if (parsed?.tool && ALL_TOOLS.has(parsed.tool)) {
                    chosen = { tool: parsed.tool, args: sanitizePlannerArgs(parsed.args || {}) };
                }
            }
        } catch (e) {
            console.error('[agent] planner failed:', String(e?.message || e).slice(0, 250));
            return null;
        }
        if (!chosen) return null;
    }

    if (CONFIRM_TOOLS.has(chosen.tool)) {
        const pendingAction = {
            kind: 'agent', tool: chosen.tool, args: chosen.args,
            requestedBy: actorUser.id, guildId: guild.id, expiresAt: Date.now() + 5 * 60 * 1000,
        };
        await saveModAgentState(guild.id, actorUser.id, { pendingAction });
        return {
            pendingAction,
            text: `⚠️ **${chosen.tool.replace(/_/g, ' ')}** confirm karke hi execute hoga — kuch abhi execute nahi hua.\nNeeche **Confirm** dabao (5 minute valid, sirf tum).`,
        };
    }
    const result = await executeAgentTool(chosen.tool, chosen.args || {}, ctx);
    return { text: `${result.ok ? '✅' : '❌'} ${result.message}`, toolResult: { name: chosen.tool, ok: !!result.ok, message: result.message } };
}

function confirmRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('modtool_confirm').setLabel('Confirm').setStyle(ButtonStyle.Danger).setEmoji('⚠️'),
        new ButtonBuilder().setCustomId('modtool_cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary).setEmoji('✖️'),
    );
}

async function handleAgentConfirmation(interaction) {
    try {
        if (typeof interaction.deferUpdate === 'function' && !interaction.deferred && !interaction.replied) {
            await interaction.deferUpdate();
        }
    } catch (e) { /* best-effort ack */ }
    const guildId = interaction.guild?.id;
    const userId = interaction.user?.id;
    const fail = (msg) => interaction.followUp?.({ content: msg, ephemeral: true });
    if (!guildId || !userId) return fail('❌ This confirmation only works in a server.');
    const state = await loadModAgentState(guildId, userId);
    const pending = state.pendingAction;
    if (!pending) return fail('❌ No pending agent action found (it may have expired or already been handled).');
    if (pending.expiresAt && pending.expiresAt < Date.now()) {
        await saveModAgentState(guildId, userId, { pendingAction: null });
        return fail('⌛ That confirmation expired (5 minutes). Ask the agent again if you still want it.');
    }
    if (pending.requestedBy && pending.requestedBy !== userId) {
        return fail('❌ Only the moderator who requested this can confirm it.');
    }
    const config = await loadAgentConfig(guildId, { force: true });
    if (!isModAgentUser({ guild: interaction.guild, actorUser: interaction.user, actorMember: interaction.member, config })) {
        await saveModAgentState(guildId, userId, { pendingAction: null });
        return fail('❌ You no longer have the mod role / owner permission needed for this action.');
    }
    if (interaction.customId === 'modtool_cancel') {
        await saveModAgentState(guildId, userId, { pendingAction: null });
        try { await interaction.update({ components: [] }); } catch (e) { /* message may be gone */ }
        return fail('✖️ Action cancelled. Nothing was executed.');
    }
    await saveModAgentState(guildId, userId, { pendingAction: null });
    try {
        let res;
        if (pending.kind === 'agent') {
            res = await executeAgentTool(pending.tool, pending.args || {}, {
                guild: interaction.guild, channel: interaction.channel, actorUser: interaction.user, actorMember: interaction.member,
            });
            if (!res.ok) return fail(`❌ Failed: ${res.message}`);
        } else {
            res = await performModerationAction({
                guild: interaction.guild, actorUser: interaction.user, sub: pending.sub,
                targetUserId: pending.targetUserId, reasonText: pending.reasonText,
                minutes: pending.minutes, amount: pending.amount, channel: interaction.channel,
            });
        }
        try { await interaction.update({ components: [] }); } catch (e) { /* message may be gone */ }
        return fail(`✅ Executed: ${res.message}`);
    } catch (error) {
        console.error('Agent confirmation failed:', String(error?.message || error).slice(0, 250));
        return fail(`❌ Failed: ${String(error?.message || error).slice(0, 300)}`);
    }
}

function isDedicatedByNameOrTopic(channel) {
    const name = String(channel?.name || '').toLowerCase();
    const topic = String(channel?.topic || '').toLowerCase();
    return /(agent|ogganger|pappu)/.test(name) || topic.includes('[ogganger-agent]') || topic.includes('agent channel');
}

async function handleAgentChannelMessage(message) {
    if (!message.guild || message.author?.bot || !message.channel) return false;
    const botId = message.client?.user?.id;
    if (!botId) return false;
    const guildId = message.guild.id;
    const channelId = message.channel.id || message.channelId;
    const mentioned = Boolean(message.mentions?.users?.has?.(botId));
    let repliedToBot = false;
    if (!mentioned && message.reference?.messageId) {
        try {
            const cached = message.channel?.messages?.cache?.get?.(message.reference.messageId);
            if (cached) repliedToBot = cached.author?.id === botId;
            else if (typeof message.channel?.messages?.fetch === 'function') {
                const ref = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
                repliedToBot = ref?.author?.id === botId;
            }
        } catch (e) { repliedToBot = false; }
    }

    const norm = normalize(message.content || '');
    const isRegistration = /(agent channel|dedicated channel)/.test(norm)
        && /(bana|banado|bana do|set|make|isko|is channel)/.test(norm);

    const envAgentChannelId = String(process.env.DISCORD_AGENT_CHANNEL_ID || '').trim();
    const byNameOrTopic = isDedicatedByNameOrTopic(message.channel);
    let config = null;
    let dedicated = Boolean(envAgentChannelId && envAgentChannelId === channelId) || byNameOrTopic;
    if (!dedicated || isRegistration) {
        config = await loadAgentConfig(guildId);
        if (config?.agentChannelId === channelId) dedicated = true;
    }

    if (isRegistration && (mentioned || repliedToBot || dedicated)) {
        config = config || await loadAgentConfig(guildId);
        const actorMember = message.member;
        if (!isAgentSetupManager({ guild: message.guild, actorUser: message.author, actorMember, config })) return false;
        try {
            const updated = await prisma.guildConfig.upsert({
                where: { id: guildId },
                update: { agentChannelId: channelId },
                create: { id: guildId, agentChannelId: channelId },
            });
            configCache.set(guildId, { config: updated, expiresAt: Date.now() + 60000 });
            await message.reply({
                content: `🤖 Done! <#${channelId}> is now the **agent channel** for this server.\nYahan mod/owner bina mention kiye tasks bhej sakte hain (jaise "list offline bots", "server info batao", "is channel ko summarize karo"). Sabse pehle: /setup wizard se mod role set hai na, confirm kar lena.`,
                allowedMentions: { parse: [] },
            });
            return true;
        } catch (error) {
            console.error('[agent] registration failed:', String(error?.message || error).slice(0, 250));
            return false;
        }
    }

    if (!dedicated) return false;
    config = config || await loadAgentConfig(guildId);
    if (!isModAgentUser({ guild: message.guild, actorUser: message.author, actorMember: message.member, config })) {
        return false; // regular members in the agent channel still use mention-based friend chat
    }

    const raw = String(message.content || '').replace(new RegExp(`<@!?${botId}>`, 'g'), ' ').trim();
    if (!raw) return false;
    if (!agentLimiter.allow(`${guildId}:${message.author.id}`)) {
        await message.reply({ content: '⏳ Thoda slow — agent rate limit lag gaya hai. Ek minute baad try karna.', allowedMentions: { parse: [] } }).catch(() => {});
        return true;
    }
    console.log(`[agent] task guild=${guildId} channel=${channelId} user=${message.author.id}`);
    try {
        if (typeof message.channel.sendTyping === 'function') await message.channel.sendTyping();
    } catch (e) { /* best-effort */ }
    let placeholder = null;
    const placeholderDelay = Number(process.env.FUN_PLACEHOLDER_DELAY_MS);
    const placeholderTimer = setTimeout(async () => {
        try {
            placeholder = await message.reply({ content: 'ek sec bhai, soch raha hu... 🤔', allowedMentions: { parse: [] } });
        } catch (e) { placeholder = null; }
    }, Number.isFinite(placeholderDelay) && placeholderDelay >= 0 ? placeholderDelay : 8000);
    placeholderTimer.unref?.();
    const result = await runAgentTask({
        guild: message.guild,
        channel: message.channel,
        actorUser: message.author,
        actorMember: message.member,
        promptText: raw,
    }).catch((e) => {
        console.error('[agent] task failed:', String(e?.message || e).slice(0, 250));
        return { text: `❌ Task fail ho gaya: ${String(e?.message || e).slice(0, 200)}` };
    });
    clearTimeout(placeholderTimer);
    if (!result) {
        if (placeholder && typeof placeholder.edit === 'function') {
            try {
                await placeholder.edit({ content: '🤔 Samajh nahi aaya — task thoda clear batao?', allowedMentions: { parse: ['users'], repliedUser: true } });
                return true;
            } catch (e) { /* fall through */ }
        }
        return false; // no tool matched/planned — let normal friend chat handle mentions
    }
    const finalPayload = {
        content: clean(result.text, 1900),
        ...(result.pendingAction ? { components: [confirmRow()] } : {}),
        allowedMentions: { parse: ['users'], repliedUser: true },
    };
    if (placeholder && typeof placeholder.edit === 'function') {
        try {
            await placeholder.edit(finalPayload);
            return true;
        } catch (e) { /* fall through to a fresh reply */ }
    }
    await message.reply(finalPayload);
    return true;
}

module.exports = {
    handleAgentChannelMessage,
    handleAgentConfirmation,
    runAgentTask,
    executeAgentTool,
    detectAgentIntent,
    isDedicatedByNameOrTopic,
    _internals: { parseDurationMinutes, normalize, CONFIRM_TOOLS },
};
