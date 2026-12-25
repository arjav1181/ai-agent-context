'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// Load the agent module with mocked Prisma + LLM (same cache technique as ai-and-moderation.test.js).
const prismaResolved = require.resolve('@prisma/client');
const llmResolved = require.resolve('../src/services/ai/llmClient');
const agentResolved = require.resolve('../src/services/ai/agent');
const ticketManagerResolved = require.resolve('../src/ticketManager');
const moderateResolved = require.resolve('../src/commands/moderation/moderate');
const origPrisma = require.cache[prismaResolved];
const origLlm = require.cache[llmResolved];

let llmImpl = async () => '{"tool":null}';
const llmCalls = [];
const agentSessions = new Map();
const agentGuildConfigs = [{ id: 'guild-agent', modRoleId: 'mod-role', agentChannelId: 'chan-agent-1', logChannelId: 'log-1', prefix: '!' }];
const agentUpserts = [];
const agentLeaderboardRows = [
    { userId: 'mod-user-1', score: 120, stateJson: JSON.stringify({ wins: 9, streak: 3 }) },
    { userId: 'user-1', score: 50, stateJson: JSON.stringify({ wins: 2, streak: 0 }) },
];
const mockPrismaAgent = {
    guildConfig: {
        async findUnique({ where } = {}) {
            return agentGuildConfigs.find((g) => g.id === where?.id) || null;
        },
        async upsert({ where, update, create } = {}) {
            agentUpserts.push({ where, update, create });
            let row = agentGuildConfigs.find((g) => g.id === where?.id);
            if (!row) { row = { prefix: '!', ...create }; agentGuildConfigs.push(row); }
            else Object.assign(row, update);
            return { ...row };
        },
    },
    ticket: {
        async findMany() {
            return [{ channelId: 'chan-ticket-1', authorId: 'user-1', ticketType: 'GENERAL', status: 'OPEN', claimedBy: null, createdAt: new Date() }];
        },
        async findUnique({ where } = {}) {
            if (where?.channelId === 'chan-ticket-1') return { id: 'ticket-1', guildId: 'guild-agent', channelId: 'chan-ticket-1', authorId: 'user-1', status: 'OPEN', ticketType: 'GENERAL', createdAt: new Date() };
            return null;
        },
        async updateMany({ where, data } = {}) { agentUpserts.push({ where, data }); return { count: 1 }; },
        async count() { return 1; },
    },
    memberGameSession: {
        async findUnique({ where } = {}) {
            const k = where?.userId_guildId_gameType || {};
            const row = agentSessions.get(`${k.userId}|${k.guildId}|${k.gameType}`);
            return row ? { userId: k.userId, guildId: k.guildId, gameType: k.gameType, ...row } : null;
        },
        async upsert({ where, update, create } = {}) {
            const k = where?.userId_guildId_gameType || create;
            const row = { stateJson: update?.stateJson ?? create?.stateJson, score: update?.score ?? create?.score ?? 0 };
            agentSessions.set(`${k.userId}|${k.guildId}|${k.gameType}`, row);
            return row;
        },
        async findMany() { return [...agentLeaderboardRows]; },
    },
};

delete require.cache[agentResolved];
delete require.cache[ticketManagerResolved];
delete require.cache[moderateResolved];
require.cache[prismaResolved] = { exports: { PrismaClient: function MockPrismaAgent() { return mockPrismaAgent; } } };
require.cache[llmResolved] = {
    exports: {
        callLlm: async (messages, options) => { llmCalls.push({ messages, options }); return llmImpl(messages, options); },
    },
};
const agent = require('../src/services/ai/agent');
if (origPrisma) require.cache[prismaResolved] = origPrisma; else delete require.cache[prismaResolved];
if (origLlm) require.cache[llmResolved] = origLlm; else delete require.cache[llmResolved];

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

const kicks = [];
function fakeMember(userId, username, { bot = false, status = 'online', isMod = false } = {}) {
    const member = {
        user: { id: userId, username, bot, tag: `${username}#1`, send: async () => { member._dmSent = true; } },
        presence: { status },
        timeoutable: true, kickable: true, bannable: true,
        timeout: async () => {},
        kick: async (reason) => { kicks.push({ userId, reason }); },
        ban: async () => {},
        roles: {
            cache: { has: (id) => isMod && id === 'mod-role' },
            add: async (roleId) => { member._addedRole = roleId; },
            remove: async (roleId) => { member._removedRole = roleId; },
        },
    };
    return member;
}

function makeGuild() {
    const botOffline = fakeMember('bot-off-1', 'OfflineBot', { bot: true, status: 'offline' });
    const botOnline = fakeMember('bot-on-1', 'OnlineBot', { bot: true, status: 'online' });
    const modMember = fakeMember('mod-user-1', 'ModUser', { isMod: true });
    const memberMap = new Map([
        ['mod-user-1', modMember],
        ['bot-off-1', botOffline],
        ['bot-on-1', botOnline],
        ['user-1', fakeMember('user-1', 'MemberOne')],
    ]);
    const guild = {
        id: 'guild-agent',
        name: 'Agent Guild',
        ownerId: 'owner-1',
        memberCount: 42,
        client: {
            user: { id: 'bot-self' },
            users: { fetch: async (id) => memberMap.get(id)?.user },
        },
        channels: {
            cache: new Map([
                ['chan-agent-1', { id: 'chan-agent-1', name: 'ogganger-agent', type: 0, position: 0 }],
                ['chan-ticket-1', { id: 'chan-ticket-1', name: 'ticket-1', type: 0, position: 1 }],
                ['cat-1', { id: 'cat-1', name: '🎫 Tickets', type: 4, position: 0 }],
            ]),
            fetch: async (id) => guild.channels.cache.get(id) || null,
            create: async (opts) => { guild._createdChannel = opts; return { id: 'chan-created-1', ...opts }; },
        },
        members: {
            cache: memberMap,
            fetch: async (id) => {
                if (id === undefined) return memberMap;
                const m = memberMap.get(id);
                if (!m) throw new Error('unknown member');
                return m;
            },
        },
        roles: {
            cache: new Map([
                ['guild-agent', { id: 'guild-agent', name: '@everyone', position: 0, managed: false }],
                ['mod-role', { id: 'mod-role', name: 'Moderator', position: 5, managed: false }],
                ['role-vip', { id: 'role-vip', name: 'VIP', position: 3, managed: false }],
            ]),
        },
    };
    return { guild, modMember, botOffline, botOnline };
}

function makeMessage(guild, modMember, { content, channelId = 'chan-agent-1', channelName = 'ogganger-agent', mentioned = false, userId = 'mod-user-1' } = {}) {
    const replies = [];
    const channel = {
        id: channelId,
        name: channelName,
        topic: '',
        sendTyping: async () => {},
        send: async (p) => { replies.push(p); },
        messages: {
            cache: { get: () => undefined },
            fetch: async () => new Map([
                ['m1', { id: 'm1', author: { username: 'rahul' }, content: 'aaj server pe naya event hai' }],
                ['m2', { id: 'm2', author: { username: 'priya' }, content: 'haan ticket system mast hai' }],
            ]),
        },
    };
    try { guild.channels.cache?.set?.(channelId, channel); } catch (e) { /* cache may be a plain object in some fakes */ }
    const message = {
        id: `msg-${Math.random().toString(36).slice(2, 8)}`,
        content,
        guild,
        channel,
        channelId,
        author: { id: userId, username: userId === 'mod-user-1' ? 'ModUser' : 'MemberOne', bot: false },
        member: modMember,
        client: { user: { id: 'bot-self' } },
        mentions: { users: { has: (id) => mentioned && id === 'bot-self' } },
        reply: async (p) => { replies.push(p); },
    };
    return { message, replies };
}

// ---------------------------------------------------------------------------
// Dedicated agent channel behaviour
// ---------------------------------------------------------------------------

test('agent channel: plain (unmentioned) mod message executes list_bots without LLM planner', async () => {
    llmCalls.length = 0;
    const { guild, modMember } = makeGuild();
    const { message, replies } = makeMessage(guild, modMember, { content: 'list offline bots' });
    const handled = await agent.handleAgentChannelMessage(message);
    assert.equal(handled, true);
    assert.match(replies[0].content, /OfflineBot/);
    assert.match(replies[0].content, /offline/);
    assert.equal(llmCalls.length, 0, 'deterministic intent should not need the LLM planner');
});

test('agent channel: plain message outside a dedicated channel is ignored', async () => {
    const { guild, modMember } = makeGuild();
    const { message, replies } = makeMessage(guild, modMember, { content: 'list offline bots', channelId: 'chan-random-9', channelName: 'random-chat' });
    // config agentChannelId is chan-agent-1, this channel name does not match agent pattern
    const handled = await agent.handleAgentChannelMessage(message);
    assert.equal(handled, false);
    assert.equal(replies.length, 0);
});

test('agent channel registration via mention by an admin sets agentChannelId', async () => {
    agentGuildConfigs[0].agentChannelId = 'chan-agent-1';
    agentUpserts.length = 0;
    const { guild, modMember } = makeGuild();
    const adminMember = { ...modMember, roles: { cache: { has: () => false } }, permissions: { has: (p) => p === 'Administrator' } };
    const { message, replies } = makeMessage(guild, adminMember, {
        content: '<@bot-self> is channel ko agent channel bana do',
        channelId: 'chan-new-agent',
        channelName: 'bot-commands',
        mentioned: true,
        userId: 'admin-1',
    });
    message.author = { id: 'admin-1', username: 'AdminUser', bot: false };
    const handled = await agent.handleAgentChannelMessage(message);
    assert.equal(handled, true);
    assert.match(replies[0].content, /agent channel/);
    assert.equal(agentGuildConfigs[0].agentChannelId, 'chan-new-agent');
    agentGuildConfigs[0].agentChannelId = 'chan-agent-1';
});

test('kick offline bots requires confirmation, then confirm kicks only offline bots', async () => {
    kicks.length = 0;
    llmCalls.length = 0;
    const { guild, modMember } = makeGuild();
    const { message, replies } = makeMessage(guild, modMember, { content: 'remove all the offline bots' });
    const handled = await agent.handleAgentChannelMessage(message);
    assert.equal(handled, true);
    assert.equal(kicks.length, 0, 'nothing kicked before confirmation');
    assert.match(replies[0].content, /Confirmation|confirm/i);
    const rowIds = replies[0].components?.[0]?.toJSON?.().components?.map((c) => c.custom_id) || [];
    assert.ok(rowIds.includes('modtool_confirm'));

    // Confirm as the requesting mod.
    const confirmReplies = [];
    const confirmInteraction = {
        guild,
        channel: message.channel,
        user: { id: 'mod-user-1', tag: 'ModUser#1' },
        member: modMember,
        client: { user: { id: 'bot-self' } },
        customId: 'modtool_confirm',
        deferred: false,
        deferUpdate: async () => { confirmInteraction.deferred = true; },
        update: async () => {},
        followUp: async (p) => { confirmReplies.push(p); },
    };
    await agent.handleAgentConfirmation(confirmInteraction);
    assert.deepEqual(kicks.map((k) => k.userId), ['bot-off-1'], 'only the offline bot is kicked');
    assert.match(confirmReplies.at(-1).content, /Executed/);
});

test('agent LLM planner JSON is validated and executed (server info phrased freely)', async () => {
    llmImpl = async () => '{"tool":"SERVER_INFO","args":{}}';
    const { guild, modMember } = makeGuild();
    const { message, replies } = makeMessage(guild, modMember, { content: 'guild ka haal batao zara' });
    const handled = await agent.handleAgentChannelMessage(message);
    assert.equal(handled, true);
    assert.match(replies[0].content, /Agent Guild/);
    assert.match(replies[0].content, /Members: 42/);
});

test('agent summarize_channel uses recent messages and the LLM', async () => {
    llmImpl = async () => 'Summary: members discussed the new event and ticket system.';
    const { guild, modMember } = makeGuild();
    const { message, replies } = makeMessage(guild, modMember, { content: 'summarize this channel' });
    const handled = await agent.handleAgentChannelMessage(message);
    assert.equal(handled, true);
    assert.match(replies[0].content, /Summary/);
    assert.match(JSON.stringify(llmCalls.at(-1).messages), /naya event/);
});

test('agent leaderboard tool lists top fun scores', async () => {
    const { guild, modMember } = makeGuild();
    const { message, replies } = makeMessage(guild, modMember, { content: 'leaderboard batao' });
    const handled = await agent.handleAgentChannelMessage(message);
    assert.equal(handled, true);
    const last = replies.at(-1);
    assert.match(last.content, /Leaderboard/);
    assert.match(last.content, /ModUser/);
    assert.match(last.content, /120 pts/);
    assert.deepEqual(last.allowedMentions, { parse: ['users'], repliedUser: true });
});

test('agent poll tool posts a native poll and confirms in chat', async () => {
    const { guild, modMember } = makeGuild();
    const { message, replies } = makeMessage(guild, modMember, { content: 'poll banao: chai ya coffee?', userId: 'mod-user-2' });
    const handled = await agent.handleAgentChannelMessage(message);
    assert.equal(handled, true);
    assert.equal(replies[0].poll.question.text, 'chai ya coffee?');
    assert.deepEqual(replies[0].poll.answers.map((a) => a.text), ['chai', 'coffee']);
    assert.match(replies.at(-1).content, /Poll bana diya/);
});
