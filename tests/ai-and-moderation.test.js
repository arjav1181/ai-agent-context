'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// ---------------------------------------------------------------------------
// Mock Prisma + LLM before loading aiHandler / moderate (same technique as
// ticket-manager-contract.test.js). Restore the cache afterwards.
// ---------------------------------------------------------------------------

const prismaResolved = require.resolve('@prisma/client');
const llmResolved = require.resolve('../src/services/ai/llmClient');
const aiHandlerResolved = require.resolve('../src/aiHandler');
const moderateResolved = require.resolve('../src/commands/moderation/moderate');
const swearResolved = require.resolve('../src/commands/fun/swear');
const transcriptResolved = require.resolve('../src/commands/transcript/transcript');
const leaderboardResolved = require.resolve('../src/commands/fun/leaderboard');
const origPrisma = require.cache[prismaResolved];
const origLlm = require.cache[llmResolved];
const origAi = require.cache[aiHandlerResolved];
const origMod = require.cache[moderateResolved];
const origSwear = require.cache[swearResolved];
const origTranscript = require.cache[transcriptResolved];
const origLeaderboard = require.cache[leaderboardResolved];

let llmImpl = async () => 'mock llm reply';
const llmCalls = [];
const aiSessions = new Map(); // key -> {stateJson, score}
const aiGuildConfigs = [{ id: 'guild-ai', modRoleId: 'mod-role' }];
const modToolUpdates = [];
const mockPrismaAI = {
    guildConfig: {
        async findUnique({ where } = {}) {
            return aiGuildConfigs.find((g) => g.id === where?.id) || null;
        },
        async upsert({ where, update, create } = {}) {
            let row = aiGuildConfigs.find((g) => g.id === where?.id);
            if (!row) { row = { prefix: '!', ...create }; aiGuildConfigs.push(row); }
            else Object.assign(row, update);
            return { ...row };
        },
    },
    ticket: {
        async findUnique({ where } = {}) {
            if (where?.channelId === 'chan-mod-claim') {
                return { id: 'ticket-mod-1', guildId: 'guild-ai', channelId: 'chan-mod-claim', authorId: 'member-1', status: 'OPEN', ticketType: 'GENERAL', createdAt: new Date() };
            }
            return null;
        },
        async updateMany({ where, data } = {}) { modToolUpdates.push({ where, data }); return { count: 1 }; },
    },
    memberGameSession: {
        async findUnique({ where } = {}) {
            const k = where?.userId_guildId_gameType || {};
            const key = `${k.userId}|${k.guildId}|${k.gameType}`;
            const row = aiSessions.get(key);
            return row ? { userId: k.userId, guildId: k.guildId, gameType: k.gameType, ...row } : null;
        },
        async upsert({ where, update, create } = {}) {
            const k = where?.userId_guildId_gameType || create;
            const key = `${k.userId}|${k.guildId}|${k.gameType}`;
            const row = { stateJson: update?.stateJson ?? create?.stateJson, score: update?.score ?? create?.score ?? 0 };
            aiSessions.set(key, row);
            return row;
        },
    },
};

delete require.cache[aiHandlerResolved];
// Bun shares the module cache across test files: force ticketManager/moderate to reload under this mock,
// otherwise the agent tool cores would use a stale real-Prisma ticketManager loaded by another test file.
delete require.cache[require.resolve('../src/ticketManager')];
delete require.cache[moderateResolved];
require.cache[prismaResolved] = { exports: { PrismaClient: function MockPrismaClient() { return mockPrismaAI; } } };
require.cache[llmResolved] = {
    exports: {
        callLlm: async (messages, options) => { llmCalls.push({ messages, options }); return llmImpl(messages, options); },
    },
};
const { handleModAI, handleModToolConfirmation, handleFunAI, handleBotMentionMessage } = require('../src/aiHandler');

// --- moderation mocks ---
const modCases = [];
const modGuildConfigs = [{ id: 'guild-mod', modRoleId: 'mod-role', logChannelId: 'log-1' }];
const mockPrismaMod = {
    guildConfig: {
        async findUnique({ where } = {}) {
            return modGuildConfigs.find((g) => g.id === where?.id) || null;
        },
    },
    moderationCase: {
        async create({ data } = {}) { modCases.push(data); return data; },
    },
};
delete require.cache[moderateResolved];
require.cache[prismaResolved] = { exports: { PrismaClient: function MockPrismaClient2() { return mockPrismaMod; } } };
const moderateCommand = require('../src/commands/moderation/moderate');

// --- swear toggle mocks ---
const swearGuildConfigs = [{ id: 'guild-swear', modRoleId: 'mod-role', funSwearEnabled: true, prefix: '!' }];
const swearUpserts = [];
const mockPrismaSwear = {
    guildConfig: {
        async findUnique({ where } = {}) {
            return swearGuildConfigs.find((g) => g.id === where?.id) || null;
        },
        async upsert({ where, update, create } = {}) {
            swearUpserts.push({ where, update, create });
            let row = swearGuildConfigs.find((g) => g.id === where?.id);
            if (!row) { row = { prefix: '!', ...create }; swearGuildConfigs.push(row); }
            else Object.assign(row, update);
            return { ...row };
        },
    },
};
delete require.cache[swearResolved];
require.cache[prismaResolved] = { exports: { PrismaClient: function MockPrismaClient3() { return mockPrismaSwear; } } };
const swearCommand = require('../src/commands/fun/swear');

// --- transcript command mocks ---
const transcriptGuildConfigs = [{ id: 'guild-transcript', modRoleId: 'mod-role', transcriptHtmlEnabled: true, logChannelId: 'log-1', prefix: '!' }];
const transcriptUpserts = [];
const mockPrismaTranscript = {
    guildConfig: {
        async findUnique({ where } = {}) {
            return transcriptGuildConfigs.find((g) => g.id === where?.id) || null;
        },
        async upsert({ where, update, create } = {}) {
            transcriptUpserts.push({ where, update, create });
            let row = transcriptGuildConfigs.find((g) => g.id === where?.id);
            if (!row) { row = { prefix: '!', ...create }; transcriptGuildConfigs.push(row); }
            else Object.assign(row, update);
            return { ...row };
        },
    },
};
delete require.cache[transcriptResolved];
require.cache[prismaResolved] = { exports: { PrismaClient: function MockPrismaClient4() { return mockPrismaTranscript; } } };
const transcriptCommand = require('../src/commands/transcript/transcript');

// --- leaderboard mocks ---
const leaderboardRows = [
    { userId: 'mod-user-1', score: 120, stateJson: JSON.stringify({ wins: 9, streak: 3 }) },
    { userId: 'user-1', score: 50, stateJson: JSON.stringify({ wins: 2, streak: 0 }) },
];
const mockPrismaLeaderboard = {
    memberGameSession: {
        async findMany() { return [...leaderboardRows]; },
    },
};
delete require.cache[leaderboardResolved];
require.cache[prismaResolved] = { exports: { PrismaClient: function MockPrismaLeaderboard() { return mockPrismaLeaderboard; } } };
const leaderboardCommand = require('../src/commands/fun/leaderboard');

// restore real cache entries (already-loaded modules keep their mock references)
if (origPrisma) require.cache[prismaResolved] = origPrisma; else delete require.cache[prismaResolved];
if (origLlm) require.cache[llmResolved] = origLlm; else delete require.cache[llmResolved];
if (origAi) require.cache[aiHandlerResolved] = origAi; else delete require.cache[aiHandlerResolved];
if (origMod) require.cache[moderateResolved] = origMod; else delete require.cache[moderateResolved];
if (origSwear) require.cache[swearResolved] = origSwear; else delete require.cache[swearResolved];
if (origTranscript) require.cache[transcriptResolved] = origTranscript; else delete require.cache[transcriptResolved];
if (origLeaderboard) require.cache[leaderboardResolved] = origLeaderboard; else delete require.cache[leaderboardResolved];

const { logTicketTranscript } = require('../src/utils/transcriptLogger');
const { resetLlmBudget } = require('../src/utils/llmBudget');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeMember({ roles = [], isAdmin = false } = {}) {
    return {
        roles: {
            cache: {
                has: (id) => roles.includes(id),
                some: (fn) => roles.map((id) => ({ id })).some(fn),
            },
        },
        permissions: { has: (p) => isAdmin && p === 'Administrator' },
    };
}

function makeAIInteraction({ userId, roles = [], isAdmin = false, prompt = '', message = '' } = {}) {
    const replies = []; const deferrals = []; const edits = [];
    const interaction = {
        guild: { id: 'guild-ai', name: 'Test Guild' },
        user: { id: userId, tag: `${userId}#1` },
        member: makeMember({ roles, isAdmin }),
        channel: { id: `chan-${userId}`, messages: { fetch: async () => new Map() } },
        client: { user: { id: 'bot-1' } },
        options: { getString: (name) => (name === 'prompt' ? prompt : message) },
        deferReply: async (p) => { deferrals.push(p); },
        editReply: async (p) => { edits.push(p); },
        reply: async (p) => { replies.push(p); },
        followUp: async (p) => { replies.push(p); },
    };
    return { interaction, replies, deferrals, edits };
}

let mentionMsgCounter = 0;
function makeMentionMessage({ userId = 'mention-1', content = '<@bot-1> hello dost', mentioned = true, botAuthor = false, recent = [] } = {}) {
    const replies = [];
    mentionMsgCounter += 1;
    const message = {
        id: `mention-msg-${mentionMsgCounter}`,
        content,
        guild: { id: 'guild-ai' },
        author: { id: userId, username: userId, bot: botAuthor },
        client: { user: { id: 'bot-1' } },
        mentions: { users: { has: (id) => mentioned && id === 'bot-1' } },
        channel: {
            id: 'chan-mention',
            messages: {
                fetch: async () => new Map(recent.map((m, i) => [m.id || String(i), m])),
                cache: { get: () => undefined },
            },
        },
        reply: async (p) => { replies.push(p); },
    };
    return { message, replies };
}

function makeModInteraction({ sub, userId = 'mod-1', roles = [], isAdmin = false, amount = 2, minutes = 10 } = {}) {
    const replies = []; const followUps = []; const logSent = [];
    let dmSent = false;
    const calls = {};
    const targetUser = {
        id: 'bad-1', tag: 'Bad#1', username: 'Bad',
        send: async () => { dmSent = true; },
    };
    const targetMember = {
        id: 'bad-1', timeoutable: true, kickable: true, bannable: true,
        timeout: async (ms, reason) => { calls.timeout = [ms, reason]; },
        kick: async (reason) => { calls.kick = reason; },
        ban: async (opts) => { calls.ban = opts; },
    };
    const logChannel = { send: async (p) => { logSent.push(p); } };
    const interaction = {
        guild: {
            id: 'guild-mod', name: 'Mod Guild', ownerId: 'owner-1',
            channels: { fetch: async () => logChannel },
            members: { fetch: async () => targetMember },
        },
        user: { id: userId, tag: 'Mod#1' },
        member: makeMember({ roles, isAdmin }),
        channel: {
            id: 'chan-mod', name: 'general',
            bulkDelete: async (n) => new Map(Array.from({ length: n }, (_, i) => [String(i), {}])),
        },
        client: { user: { id: 'bot-1' } },
        options: {
            getSubcommand: () => sub,
            getUser: () => targetUser,
            getMember: () => targetMember,
            getString: () => 'test reason',
            getInteger: (name) => (name === 'amount' ? amount : minutes),
        },
        reply: async (p) => { replies.push(p); },
        followUp: async (p) => { followUps.push(p); },
    };
    return { interaction, replies, followUps, logSent, calls, wasDmSent: () => dmSent };
}

function makeSwearInteraction({ sub = 'status', userId = 'swear-user-1', roles = [], isOwner = false } = {}) {
    const replies = [];
    const interaction = {
        guild: { id: 'guild-swear', ownerId: isOwner ? userId : 'someone-else' },
        user: { id: userId, tag: `${userId}#1` },
        member: makeMember({ roles }),
        options: { getSubcommand: () => sub },
        reply: async (p) => { replies.push(p); },
    };
    return { interaction, replies };
}

function resetSwearConfig(enabled = true) {
    swearGuildConfigs[0].funSwearEnabled = enabled;
    swearGuildConfigs[0].modRoleId = 'mod-role';
    swearUpserts.length = 0;
}

function makeTranscriptInteraction({ sub = 'status', userId = 'transcript-user-1', roles = [], isOwner = false, enabled = true } = {}) {
    const replies = [];
    const interaction = {
        guild: { id: 'guild-transcript', ownerId: isOwner ? userId : 'someone-else' },
        user: { id: userId, tag: `${userId}#1` },
        member: makeMember({ roles }),
        options: { getSubcommand: () => sub, getBoolean: () => enabled },
        deferReply: async () => {},
        reply: async (p) => { replies.push(p); },
        editReply: async (p) => { replies.push(p); },
    };
    return { interaction, replies };
}

function resetTranscriptConfig(htmlEnabled = true) {
    transcriptGuildConfigs[0].transcriptHtmlEnabled = htmlEnabled;
    transcriptGuildConfigs[0].modRoleId = 'mod-role';
    transcriptUpserts.length = 0;
}

// ---------------------------------------------------------------------------
// /mod-ai agent
// ---------------------------------------------------------------------------

test('/mod-ai denies normal members and never calls the LLM', async () => {
    llmCalls.length = 0;
    llmImpl = async () => 'should not happen';
    const { interaction, replies } = makeAIInteraction({ userId: 'member-1', prompt: 'summarize the ticket' });
    await handleModAI(interaction);
    assert.equal(llmCalls.length, 0);
    assert.match(replies[0].content, /mod role or the server owner/i);
});

test('/mod-ai lets verified mods use the LLM and redacts secrets from the answer', async () => {
    llmCalls.length = 0;
    llmImpl = async () => 'Draft reply: contact test@example.com or use sk-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA for help.';
    const { interaction, edits } = makeAIInteraction({ userId: 'mod-ai-1', roles: ['mod-role'], prompt: 'draft a reply for a permissions issue' });
    await handleModAI(interaction);
    assert.equal(llmCalls.length, 1);
    const embed = edits[0].embeds[0].data;
    assert.match(embed.description, /Draft reply/);
    assert.doesNotMatch(embed.description, /test@example\.com/);
    assert.doesNotMatch(embed.description, /sk-A{10,}/);
    assert.match(embed.description, /REDACTED/);
});

test('/mod-ai falls back gracefully when the LLM throws', async () => {
    llmImpl = async () => { throw new Error('OPENAI_MODEL not configured'); };
    const { interaction, edits } = makeAIInteraction({ userId: 'mod-ai-2', roles: ['mod-role'], prompt: 'triage this report' });
    await handleModAI(interaction);
    assert.match(edits[0].embeds[0].data.description, /unavailable|checklist/i);
});

test('/mod-ai denies a generic Administrator who is neither mod-role nor owner', async () => {
    llmCalls.length = 0;
    llmImpl = async () => 'should not happen';
    const { interaction, replies } = makeAIInteraction({ userId: 'admin-only-1', isAdmin: true, roles: [], prompt: 'triage this' });
    await handleModAI(interaction);
    assert.equal(llmCalls.length, 0);
    assert.match(replies[0].content, /mod role or the server owner/i);
});

test('/mod-ai allows the server owner even without the mod role', async () => {
    llmImpl = async () => 'Owner draft reply ready.';
    const { interaction, edits } = makeAIInteraction({ userId: 'owner-1', roles: [], prompt: 'draft a reply' });
    interaction.guild.ownerId = 'owner-1';
    await handleModAI(interaction);
    assert.match(edits[0].embeds[0].data.description, /Owner draft reply/);
});

// ---------------------------------------------------------------------------
// Mod agent tool execution (claim / close / post draft / warn / timeout / kick-confirm)
// ---------------------------------------------------------------------------

function setupModTarget(interaction) {
    const calls = {};
    const targetUser = {
        id: 'bad-1', tag: 'Bad#1', username: 'baduser',
        send: async (p) => { calls.dm = p; },
    };
    const targetMember = {
        id: 'bad-1', user: targetUser, timeoutable: true, kickable: true, bannable: true,
        timeout: async (ms, r) => { calls.timeout = [ms, r]; },
        kick: async (r) => { calls.kick = r; },
        ban: async (o) => { calls.ban = o; },
    };
    interaction.guild.ownerId = 'owner-x';
    interaction.guild.members = {
        cache: new Map([['bad-1', { user: { id: 'bad-1', username: 'baduser' } }]]),
        fetch: async () => targetMember,
    };
    interaction.guild.client = { user: { id: 'bot-1' }, users: { fetch: async () => targetUser } };
    return { targetUser, targetMember, calls };
}

test('/mod-ai executes CLAIM_TICKET tool in a ticket channel', async () => {
    modToolUpdates.length = 0;
    llmImpl = async () => 'I have claimed this ticket for you.';
    const { interaction, edits } = makeAIInteraction({ userId: 'mod-claim-1', roles: ['mod-role'], prompt: 'please claim this ticket' });
    interaction.channel.id = 'chan-mod-claim';
    await handleModAI(interaction);
    assert.equal(modToolUpdates.at(-1)?.data?.status, 'CLAIMED');
    assert.equal(modToolUpdates.at(-1)?.data?.claimedBy, 'mod-claim-1');
    assert.match(JSON.stringify(llmCalls.at(-1).messages), /CLAIM_TICKET.*SUCCESS/);
    const fields = edits[0].embeds[0].data.fields || [];
    assert.ok(fields.some((f) => /Tool executed/.test(f.name)));
});

test('/mod-ai executes CLOSE_TICKET tool and posts outcome buttons', async () => {
    modToolUpdates.length = 0;
    llmImpl = async () => 'Ticket closed, staff can pick the outcome.';
    const { interaction } = makeAIInteraction({ userId: 'mod-close-1', roles: ['mod-role'], prompt: 'please close this ticket' });
    interaction.channel.id = 'chan-mod-claim';
    const sent = [];
    interaction.channel.send = async (p) => { sent.push(p); };
    await handleModAI(interaction);
    assert.equal(modToolUpdates.at(-1)?.data?.status, 'CLOSED');
    assert.match(JSON.stringify(llmCalls.at(-1).messages), /CLOSE_TICKET.*SUCCESS/);
    assert.equal(sent.length, 1);
    assert.match(sent[0].content, /Ticket closed/);
    const buttonIds = sent[0].components[0].toJSON().components.map((c) => c.custom_id);
    assert.ok(buttonIds.includes('close_outcome_delete') && buttonIds.includes('close_outcome_lock'));
});

test('/mod-ai posts the generated draft to the ticket channel when asked', async () => {
    llmImpl = async () => 'Hello, we are looking into this and will update you shortly.';
    const { interaction, edits } = makeAIInteraction({ userId: 'mod-post-1', roles: ['mod-role'], prompt: 'draft reply post kar do is channel me' });
    interaction.channel.id = 'chan-mod-claim';
    const sent = [];
    interaction.channel.send = async (p) => { sent.push(p); };
    await handleModAI(interaction);
    assert.equal(sent.length, 1);
    assert.match(sent[0].content, /looking into this/);
    assert.match(JSON.stringify(llmCalls.at(-1).messages), /ONLY the draft/);
    assert.match(edits[0].embeds[0].data.description, /Draft posted/);
});

test('/mod-ai executes WARN immediately for a verified mod', async () => {
    llmImpl = async () => 'Member warned.';
    const { interaction, edits } = makeAIInteraction({ userId: 'mod-warn-1', roles: ['mod-role'], prompt: 'warn @baduser spam kar raha hai' });
    const { calls } = setupModTarget(interaction);
    await handleModAI(interaction);
    assert.ok(calls.dm && String(calls.dm).includes('warned'));
    assert.match(JSON.stringify(llmCalls.at(-1).messages), /WARN_MEMBER.*SUCCESS/);
    assert.ok((edits[0].embeds[0].data.fields || []).some((f) => /Tool executed/.test(f.name)));
});

test('/mod-ai executes TIMEOUT with parsed duration for a verified mod', async () => {
    llmImpl = async () => 'Member timed out.';
    const { interaction } = makeAIInteraction({ userId: 'mod-timeout-1', roles: ['mod-role'], prompt: 'timeout @baduser 10 minutes spam ke liye' });
    const { calls } = setupModTarget(interaction);
    await handleModAI(interaction);
    assert.equal(calls.timeout?.[0], 600000);
    assert.match(calls.timeout?.[1] || '', /spam/);
    assert.match(JSON.stringify(llmCalls.at(-1).messages), /TIMEOUT_MEMBER.*SUCCESS/);
});

test('/mod-ai defers KICK behind confirmation buttons and executes only on confirm', async () => {
    llmImpl = async () => 'I prepared a kick — please confirm.';
    const { interaction, edits } = makeAIInteraction({ userId: 'mod-kick-1', roles: ['mod-role'], prompt: 'kick @baduser trolling ke liye' });
    const { calls } = setupModTarget(interaction);
    await handleModAI(interaction);
    assert.equal(calls.kick, undefined, 'kick must not execute before confirmation');
    const row = edits[0].components?.[0]?.toJSON?.().components || edits[0].components?.[0]?.components?.map((c) => c.data) || [];
    const ids = row.map((c) => c.custom_id || c.customId);
    assert.ok(ids.includes('modtool_confirm') && ids.includes('modtool_cancel'));
    const pendingState = JSON.parse(aiSessions.get('mod-kick-1|guild-ai|mod-agent').stateJson);
    assert.equal(pendingState.pendingAction?.tool, 'KICK_MEMBER');
    assert.equal(pendingState.pendingAction?.targetUserId, 'bad-1');

    // Confirmation by the requesting mod executes it.
    aiSessions.set('mod-kick-1|guild-ai|mod-agent', { stateJson: JSON.stringify({ pendingAction: { tool: 'KICK_MEMBER', sub: 'kick', targetUserId: 'bad-1', reasonText: 'trolling', requestedBy: 'mod-kick-1', expiresAt: Date.now() + 60000 } }), score: 0 });
    const confirm = makeAIInteraction({ userId: 'mod-kick-1', roles: ['mod-role'], prompt: '' });
    const captured = setupModTarget(confirm.interaction);
    confirm.interaction.customId = 'modtool_confirm';
    const updates = [];
    confirm.interaction.deferUpdate = async () => { confirm.interaction.deferred = true; };
    confirm.interaction.update = async (p) => { updates.push(p); };
    await handleModToolConfirmation(confirm.interaction);
    assert.equal(captured.calls.kick, 'trolling');
    assert.equal(updates.length, 1);
    assert.deepEqual(updates[0].components, []);
    assert.match(confirm.replies.at(-1).content, /Executed/);
    const after = JSON.parse(aiSessions.get('mod-kick-1|guild-ai|mod-agent').stateJson);
    assert.equal(after.pendingAction, null);
});

// ---------------------------------------------------------------------------
// /fun-ai companion
// ---------------------------------------------------------------------------

test('/fun-ai starts a persistent trivia game and awards points for the correct answer', async () => {
    llmImpl = async () => 'unused for trivia';
    const first = makeAIInteraction({ userId: 'fun-trivia-1', message: 'play trivia please' });
    await handleFunAI(first.interaction);
    assert.match(first.edits[0].content, /trivia/i);

    const row = aiSessions.get('fun-trivia-1|guild-ai|fun-ai');
    assert.ok(row, 'session should be persisted');
    const state = JSON.parse(row.stateJson);
    assert.equal(state.game?.type, 'trivia');
    const correct = state.game.aliases[0];

    const second = makeAIInteraction({ userId: 'fun-trivia-1', message: correct });
    await handleFunAI(second.interaction);
    assert.match(second.edits[0].content, /\+10 points|Sahi jawab/i);
    const after = JSON.parse(aiSessions.get('fun-trivia-1|guild-ai|fun-ai').stateJson);
    assert.equal(after.score, 30); // 10 trivia points + 20 daily first-win bonus
    assert.match(second.edits[0].content, /Daily first-win bonus/);
    assert.equal(after.game, null);
});

test('/fun-ai chats via the LLM for open conversation', async () => {
    llmImpl = async () => 'Haha sahi hai, mast scene!';
    const { interaction, edits } = makeAIInteraction({ userId: 'fun-chat-1', message: 'hello dost kya haal hai' });
    await handleFunAI(interaction);
    assert.match(edits[0].content, /Haha sahi hai/);
});

test('/fun-ai falls back to Hinglish chat when the LLM is unavailable', async () => {
    llmImpl = async () => { throw new Error('no model'); };
    const { interaction, edits } = makeAIInteraction({ userId: 'fun-fallback-1', message: 'hello' });
    await handleFunAI(interaction);
    assert.match(edits[0].content, /Hii|play trivia/i);
});

// ---------------------------------------------------------------------------
// Slang gating: occasional mild slang, apology + cooldown when someone is angry
// ---------------------------------------------------------------------------

function seedFunSession(userId, overrides = {}) {
    const state = {
        history: [], score: 0, streak: 0, wins: 0, attempts: 0, game: null, fallbackCount: 0,
        profanityCooldownUntil: 0, turnsSinceSlang: 2, apologyCount: 0, ...overrides,
    };
    aiSessions.set(`${userId}|guild-ai|fun-ai`, { stateJson: JSON.stringify(state), score: state.score || 0 });
    return state;
}
function getFunState(userId) {
    return JSON.parse(aiSessions.get(`${userId}|guild-ai|fun-ai`).stateJson);
}

test('fun AI apologizes and starts a slang cooldown when someone gets angry, without calling the LLM', async () => {
    llmCalls.length = 0;
    llmImpl = async () => 'fuck yeah whatever';
    const { interaction, edits } = makeAIInteraction({ userId: 'anger-1', message: 'gussa aa raha hai, gali mat bol!!' });
    await handleFunAI(interaction);
    assert.equal(llmCalls.length, 0);
    assert.match(edits[0].content, /sorry/i);
    assert.doesNotMatch(edits[0].content, /\b(fuck|shit|bitch)\b/i);
    const state = getFunState('anger-1');
    assert.ok(state.profanityCooldownUntil > Date.now(), 'cooldown should be in the future');
    assert.ok(state.apologyCount >= 1);
});

test('fun AI in slang cooldown gets a no-slang instruction and profanity is stripped from its reply', async () => {
    seedFunSession('cooldown-1', { profanityCooldownUntil: Date.now() + 60000, turnsSinceSlang: 99 });
    llmImpl = async () => 'arre fuck ye toh mast hai, shit yaar';
    const { interaction, edits } = makeAIInteraction({ userId: 'cooldown-1', message: 'hello dost kya scene hai' });
    await handleFunAI(interaction);
    assert.match(JSON.stringify(llmCalls.at(-1).messages), /Do NOT use any slang or swear words/);
    assert.doesNotMatch(edits[0].content, /\bfuck\b|\bshit\b/i);
    assert.match(edits[0].content, /mast/);
    assert.equal(getFunState('cooldown-1').turnsSinceSlang, 100);
});

test('fun AI may occasionally use mild slang after clean turns (gated, then counter resets)', async () => {
    seedFunSession('slang-ok-1', { profanityCooldownUntil: 0, turnsSinceSlang: 5 });
    llmImpl = async () => 'arre yaar ye scene toh mast hai';
    const originalRandom = Math.random;
    Math.random = () => 0.05;
    try {
        const { interaction, edits } = makeAIInteraction({ userId: 'slang-ok-1', message: 'hello dost kya scene hai' });
        await handleFunAI(interaction);
        assert.match(JSON.stringify(llmCalls.at(-1).messages), /MAY naturally use at most one mild slang/);
        assert.match(edits[0].content, /mast/);
        assert.equal(getFunState('slang-ok-1').turnsSinceSlang, 0);
    } finally {
        Math.random = originalRandom;
    }
});

test('fun AI learns an explicit fact and injects it into the next LLM context', async () => {
    llmImpl = async () => 'Nice naam hai, yaad rakh liya!';
    const { interaction, edits } = makeAIInteraction({ userId: 'memory-1', message: 'mera naam Rahul hai, yaad rakhna' });
    await handleFunAI(interaction);
    assert.match(edits[0].content, /yaad rakh liya/);
    assert.match(JSON.stringify(llmCalls.at(-1).messages), /Name is Rahul/);
    assert.ok(getFunState('memory-1').memory.some((f) => /Rahul/.test(f)));
});

test('fun AI recalls stored facts on request without calling the LLM', async () => {
    seedFunSession('memory-recall-1', { memory: ['Name is Priya', 'Likes cricket'] });
    const callsBefore = llmCalls.length;
    const { interaction, edits } = makeAIInteraction({ userId: 'memory-recall-1', message: 'tumhe mere baare me kya pata hai' });
    await handleFunAI(interaction);
    assert.match(edits[0].content, /Priya/);
    assert.match(edits[0].content, /cricket/);
    assert.equal(llmCalls.length, callsBefore);
});

test('fun AI forgets facts and history on request', async () => {
    seedFunSession('memory-forget-1', { memory: ['Name is X'], history: [{ role: 'user', content: 'hi' }] });
    const { interaction, edits } = makeAIInteraction({ userId: 'memory-forget-1', message: 'mere baare me sab bhool jao' });
    await handleFunAI(interaction);
    assert.match(edits[0].content, /bhool gaya/);
    const state = getFunState('memory-forget-1');
    assert.deepEqual(state.memory, []);
    assert.deepEqual(state.history, []);
});

test('fun AI starts trivia when the member is bored', async () => {
    llmImpl = async () => 'unused for deterministic boredom game';
    const { interaction, edits } = makeAIInteraction({ userId: 'bored-1', message: 'bohot bore ho raha hu' });
    await handleFunAI(interaction);
    assert.match(edits[0].content, /trivia/i);
    assert.equal(getFunState('bored-1').game?.type, 'trivia');
});

test('fun AI gives a compliment on request', async () => {
    const { interaction, edits } = makeAIInteraction({ userId: 'compliment-1', message: 'meri tareef karo' });
    await handleFunAI(interaction);
    assert.match(edits[0].content, /OG ho|vibe|mood theek/);
});

test('fun AI gets a no-game-pitch note on its first chat reply, then drops it', async () => {
    llmImpl = async () => 'or bhai, sab badhiya. Tu bata, kya scene hai?';
    const first = makeAIInteraction({ userId: 'first-chat-1', message: 'or bhai' });
    await handleFunAI(first.interaction);
    assert.match(JSON.stringify(llmCalls.at(-1).messages), /FIRST CHAT NOTE/);
    assert.doesNotMatch(first.edits[0].content, /play trivia/i);

    const second = makeAIInteraction({ userId: 'first-chat-1', message: 'aaj match dekha kya' });
    await handleFunAI(second.interaction);
    assert.doesNotMatch(JSON.stringify(llmCalls.at(-1).messages), /FIRST CHAT NOTE/);
});

test('fun fallback greeting does not pitch trivia or games', async () => {
    llmImpl = async () => { throw new Error('no model'); };
    const { interaction, edits } = makeAIInteraction({ userId: 'no-pitch-1', message: 'hello' });
    await handleFunAI(interaction);
    assert.match(edits[0].content, /Hii/);
    assert.doesNotMatch(edits[0].content, /trivia|game khelein|play trivia/i);
});

test('older chat history is summarized into long-term memory before chatting', async () => {
    const history = Array.from({ length: 16 }, (_, i) => ({
        role: i % 2 ? 'assistant' : 'user',
        content: `turn ${i} humne cricket aur exam ki baat ki`,
    }));
    seedFunSession('summary-1', { history });
    llmImpl = async (messages) => {
        const sys = String(messages[0]?.content || '');
        if (/Summarize older/.test(sys)) return '- User likes cricket\n- User is preparing for an exam';
        return 'samajh gaya, exam ki taiyari kaisi chal rahi hai?';
    };
    const { interaction, edits } = makeAIInteraction({ userId: 'summary-1', message: 'aur batao' });
    await handleFunAI(interaction);
    assert.match(edits[0].content, /exam/);
    assert.match(getFunState('summary-1').summary || '', /cricket/);
    assert.match(JSON.stringify(llmCalls.at(-1).messages), /Summary of older conversation/);
});

test('per-guild LLM budget caps fun chat calls within the hour', async () => {
    resetLlmBudget();
    const prev = process.env.FUN_AI_GUILD_HOURLY_LIMIT;
    process.env.FUN_AI_GUILD_HOURLY_LIMIT = '1';
    llmCalls.length = 0;
    llmImpl = async () => 'budget mock reply';
    try {
        const first = makeAIInteraction({ userId: 'budget-1', message: 'hello dost kya haal hai' });
        await handleFunAI(first.interaction);
        assert.match(first.edits[0].content, /budget mock reply/);
        const second = makeAIInteraction({ userId: 'budget-2', message: 'hello dost kya haal hai' });
        await handleFunAI(second.interaction);
        assert.equal(llmCalls.length, 1, 'second call in same guild/hour should not reach the LLM');
        assert.doesNotMatch(second.edits[0].content, /budget mock reply/);
    } finally {
        if (prev === undefined) delete process.env.FUN_AI_GUILD_HOURLY_LIMIT;
        else process.env.FUN_AI_GUILD_HOURLY_LIMIT = prev;
        resetLlmBudget();
    }
});

test('slow mention replies post a placeholder then edit it in place with user pings allowed', async () => {
    const prevDelay = process.env.FUN_PLACEHOLDER_DELAY_MS;
    process.env.FUN_PLACEHOLDER_DELAY_MS = '10';
    llmImpl = async () => { await new Promise((r) => setTimeout(r, 60)); return 'slow real reply'; };
    const { message, replies } = makeMentionMessage({ userId: 'mention-slow-1', content: '<@bot-1> hello dost' });
    const placeholderEdits = [];
    message.reply = async (p) => {
        replies.push(p);
        return { edit: async (fp) => { placeholderEdits.push(fp); } };
    };
    try {
        const handled = await handleBotMentionMessage(message);
        assert.equal(handled, true);
        assert.match(replies[0].content, /soch raha hu/);
        assert.equal(placeholderEdits.length, 1);
        assert.match(placeholderEdits[0].content, /slow real reply/);
        assert.deepEqual(placeholderEdits[0].allowedMentions, { parse: ['users'], repliedUser: true });
    } finally {
        if (prevDelay === undefined) delete process.env.FUN_PLACEHOLDER_DELAY_MS;
        else process.env.FUN_PLACEHOLDER_DELAY_MS = prevDelay;
    }
});

test('tic tac toe is locked to its configured channel (starts and moves redirect elsewhere)', async () => {
    llmImpl = async () => 'unused for deterministic TTT';
    aiGuildConfigs[0].ticTacToeChannelId = 'chan-ttt-locked';
    try {
        const wrongStart = makeAIInteraction({ userId: 'ttt-lock-1', message: 'tic tac toe' });
        await handleFunAI(wrongStart.interaction);
        assert.match(wrongStart.edits[0].content, /#chan-ttt-locked/);
        assert.equal(getFunState('ttt-lock-1').game, null);

        const rightStart = makeAIInteraction({ userId: 'ttt-lock-1', message: 'tic tac toe' });
        rightStart.interaction.channel.id = 'chan-ttt-locked';
        await handleFunAI(rightStart.interaction);
        assert.match(rightStart.edits[0].content, /Tic Tac Toe/);
        assert.equal(getFunState('ttt-lock-1').game?.type, 'tic-tac-toe');

        const wrongMove = makeAIInteraction({ userId: 'ttt-lock-1', message: 'center' });
        await handleFunAI(wrongMove.interaction);
        assert.match(wrongMove.edits[0].content, /chal rahi hai/);
        assert.equal(getFunState('ttt-lock-1').game.board.filter(Boolean).length, 0, 'move outside locked channel must not apply');

        const rightMove = makeAIInteraction({ userId: 'ttt-lock-1', message: 'center' });
        rightMove.interaction.channel.id = 'chan-ttt-locked';
        await handleFunAI(rightMove.interaction);
        assert.equal(getFunState('ttt-lock-1').game.board[4], 'X');
    } finally {
        delete aiGuildConfigs[0].ticTacToeChannelId;
    }
});

test('mentioning the bot to make this channel the tic tac toe channel registers it for admins', async () => {
    delete aiGuildConfigs[0].ticTacToeChannelId;
    const { message, replies } = makeMentionMessage({ userId: 'admin-ttt-1', content: '<@bot-1> is channel ko tic tac toe channel bana do' });
    message.guild.ownerId = 'admin-ttt-1';
    message.member = { permissions: { has: () => true }, roles: { cache: { has: () => false } } };
    const handled = await handleBotMentionMessage(message);
    assert.equal(handled, true);
    assert.match(replies[0].content, /Tic Tac Toe channel/);
    assert.equal(aiGuildConfigs[0].ticTacToeChannelId, message.channel.id);
    delete aiGuildConfigs[0].ticTacToeChannelId;
});

test('mention-triggered anger also apologizes and starts the cooldown', async () => {
    llmCalls.length = 0;
    llmImpl = async () => 'fuck off';
    const { message, replies } = makeMentionMessage({ userId: 'mention-anger-1', content: '<@bot-1> sorry bol, gussa aa raha hai' });
    const handled = await handleBotMentionMessage(message);
    assert.equal(handled, true);
    assert.equal(llmCalls.length, 0);
    assert.match(replies[0].content, /sorry/i);
    assert.ok(getFunState('mention-anger-1').profanityCooldownUntil > Date.now());
});

// ---------------------------------------------------------------------------
// Mention-triggered friend mode
// ---------------------------------------------------------------------------

test('mention handler ignores ordinary messages where the bot is not mentioned', async () => {
    llmCalls.length = 0;
    llmImpl = async () => 'should not happen';
    const { message, replies } = makeMentionMessage({ userId: 'mention-ignore-1', content: 'hello dost kya haal hai', mentioned: false });
    const handled = await handleBotMentionMessage(message);
    assert.equal(handled, false);
    assert.equal(replies.length, 0);
    assert.equal(llmCalls.length, 0);
});

test('mention handler ignores messages from other bots', async () => {
    const { message, replies } = makeMentionMessage({ userId: 'mention-bot-1', botAuthor: true });
    const handled = await handleBotMentionMessage(message);
    assert.equal(handled, false);
    assert.equal(replies.length, 0);
});

test('mention handler jumps into conversation with channel context and strips the mention', async () => {
    llmCalls.length = 0;
    llmImpl = async () => 'badhiya hoon bhai, tum batao scene kya hai 😄';
    const { message, replies } = makeMentionMessage({
        userId: 'mention-chat-1',
        content: '<@bot-1> hello dost kya haal hai',
        recent: [{ id: 'r1', author: { username: 'rahul' }, content: 'aaj match dekha kya' }],
    });
    const handled = await handleBotMentionMessage(message);
    assert.equal(handled, true);
    assert.match(replies[0].content, /badhiya hoon/);
    const sentPayload = JSON.stringify(llmCalls.at(-1).messages);
    assert.doesNotMatch(sentPayload, /<@bot-1>/);
    assert.match(sentPayload, /aaj match dekha kya/);
});

test('mention handler starts trivia when asked to play', async () => {
    llmImpl = async () => 'unused for deterministic trivia';
    const { message, replies } = makeMentionMessage({ userId: 'mention-trivia-1', content: '<@bot-1> play trivia' });
    const handled = await handleBotMentionMessage(message);
    assert.equal(handled, true);
    assert.match(replies[0].content, /trivia/i);
    const state = JSON.parse(aiSessions.get('mention-trivia-1|guild-ai|fun-ai').stateJson);
    assert.equal(state.game?.type, 'trivia');
});

test('replying to the bot also triggers friend mode without a mention', async () => {
    llmImpl = async () => 'haha aur bata na, scene kya hai';
    const { message, replies } = makeMentionMessage({ userId: 'mention-reply-1', content: 'aur batao', mentioned: false });
    message.reference = { messageId: 'bot-msg-1' };
    message.channel.messages.cache.get = () => ({ author: { id: 'bot-1' } });
    const handled = await handleBotMentionMessage(message);
    assert.equal(handled, true);
    assert.match(replies[0].content, /aur batao|scene kya hai/);
});

// ---------------------------------------------------------------------------
// /moderate
// ---------------------------------------------------------------------------

test('/moderate warn is denied for non-staff', async () => {
    modCases.length = 0;
    const { interaction, replies, wasDmSent } = makeModInteraction({ sub: 'warn', roles: [] });
    await moderateCommand.execute(interaction);
    assert.match(replies[0].content, /staff or moderators/i);
    assert.equal(modCases.length, 0);
    assert.equal(wasDmSent(), false);
});

test('/moderate warn DMs the member, records a case, and modlogs for staff', async () => {
    modCases.length = 0;
    const { interaction, replies, logSent, wasDmSent } = makeModInteraction({ sub: 'warn', roles: ['mod-role'] });
    await moderateCommand.execute(interaction);
    assert.equal(wasDmSent(), true);
    assert.equal(modCases[0]?.action, 'WARN');
    assert.equal(logSent.length, 1);
    assert.match(logSent[0].embeds[0].data.title, /WARN/);
    assert.match(replies[0].content, /Warned/);
});

test('/moderate timeout converts minutes to milliseconds and records a case', async () => {
    modCases.length = 0;
    const { interaction, calls } = makeModInteraction({ sub: 'timeout', roles: ['mod-role'], minutes: 10 });
    await moderateCommand.execute(interaction);
    assert.deepEqual(calls.timeout, [600000, 'test reason']);
    assert.equal(modCases[0]?.action, 'TIMEOUT');
});

test('/moderate purge deletes messages and records a case', async () => {
    modCases.length = 0;
    const { interaction, replies } = makeModInteraction({ sub: 'purge', roles: ['mod-role'], amount: 2 });
    await moderateCommand.execute(interaction);
    assert.match(replies[0].content, /Deleted 2/);
    assert.equal(modCases[0]?.action, 'PURGE');
});

// ---------------------------------------------------------------------------
// /swear toggle command + server-wide gating of the fun AI
// ---------------------------------------------------------------------------

test('/swear status reports the current server setting to anyone', async () => {
    resetSwearConfig(true);
    const { interaction, replies } = makeSwearInteraction({ sub: 'status', userId: 'anyone-1', roles: [] });
    await swearCommand.execute(interaction);
    assert.match(replies[0].content, /Swear\/slang setting/);
    assert.match(replies[0].content, /\bON\b/);
    assert.equal(swearUpserts.length, 0);
});

test('/swear off is denied for a plain admin without mod role or ownership', async () => {
    resetSwearConfig(true);
    const { interaction, replies } = makeSwearInteraction({ sub: 'off', userId: 'admin-99', roles: [] });
    interaction.member.permissions.has = () => true; // Administrator, but neither mod-role nor owner
    await swearCommand.execute(interaction);
    assert.match(replies[0].content, /mod role or the server owner/i);
    assert.equal(swearUpserts.length, 0);
    assert.equal(swearGuildConfigs[0].funSwearEnabled, true);
});

test('/swear off by mod role persists OFF, and /swear on by owner re-enables it', async () => {
    resetSwearConfig(true);
    const off = makeSwearInteraction({ sub: 'off', userId: 'mod-swear-1', roles: ['mod-role'] });
    await swearCommand.execute(off.interaction);
    assert.match(off.replies[0].content, /\bOFF\b/);
    assert.equal(swearGuildConfigs[0].funSwearEnabled, false);
    assert.equal(swearUpserts.at(-1).update.funSwearEnabled, false);

    const on = makeSwearInteraction({ sub: 'on', userId: 'owner-swear-1', roles: [], isOwner: true });
    await swearCommand.execute(on.interaction);
    assert.match(on.replies[0].content, /\bON\b/);
    assert.equal(swearGuildConfigs[0].funSwearEnabled, true);
    assert.equal(swearUpserts.at(-1).update.funSwearEnabled, true);
});

test('fun AI stays clean when the server turned swear OFF via /swear', async () => {
    seedFunSession('swear-off-1', { profanityCooldownUntil: 0, turnsSinceSlang: 99 });
    aiGuildConfigs[0].funSwearEnabled = false;
    llmImpl = async () => 'arre fuck ye toh mast hai';
    const { interaction, edits } = makeAIInteraction({ userId: 'swear-off-1', message: 'hello dost kya scene hai' });
    try {
        await handleFunAI(interaction);
    } finally {
        aiGuildConfigs[0].funSwearEnabled = true;
    }
    assert.match(JSON.stringify(llmCalls.at(-1).messages), /Do NOT use any slang or swear words/);
    assert.match(JSON.stringify(llmCalls.at(-1).messages), /swear\/slang is OFF/i);
    assert.doesNotMatch(edits[0].content, /\bfuck\b/i);
});

test('/leaderboard renders top fun scores with wins and streaks', async () => {
    const edits = [];
    const interaction = {
        guild: {
            id: 'guild-1',
            name: 'Test Guild',
            members: {
                cache: new Map([
                    ['mod-user-1', { user: { username: 'ModUser' } }],
                    ['user-1', { user: { username: 'MemberOne' } }],
                ]),
            },
        },
        user: { id: 'someone-1', tag: 'someone-1#1' },
        deferred: false,
        deferReply: async () => { interaction.deferred = true; },
        editReply: async (p) => { edits.push(p); },
        reply: async (p) => { edits.push(p); },
    };
    await leaderboardCommand.execute(interaction);
    const description = edits[0].embeds[0].data.description;
    assert.match(description, /ModUser/);
    assert.match(description, /120 pts/);
    assert.match(description, /9 wins/);
    assert.match(description, /MemberOne/);
});

// ---------------------------------------------------------------------------
// Tic Tac Toe
// ---------------------------------------------------------------------------

test('/fun-ai starts a Tic Tac Toe game and the bot answers a center move', async () => {
    llmImpl = async () => 'unused for deterministic TTT';
    const start = makeAIInteraction({ userId: 'ttt-start-1', message: 'tic tac toe khelte hain' });
    await handleFunAI(start.interaction);
    assert.match(start.edits[0].content, /Tic Tac Toe/);
    let state = getFunState('ttt-start-1');
    assert.equal(state.game?.type, 'tic-tac-toe');
    assert.ok(state.game.board.every((c) => c === null));

    const move = makeAIInteraction({ userId: 'ttt-start-1', message: '5' });
    await handleFunAI(move.interaction);
    assert.match(move.edits[0].content, /❌/);
    assert.match(move.edits[0].content, /⭕/);
    state = getFunState('ttt-start-1');
    assert.equal(state.game?.type, 'tic-tac-toe');
    assert.equal(state.game.board.filter((c) => c === 'X').length, 1);
    assert.equal(state.game.board.filter((c) => c === 'O').length, 1);
    assert.equal(state.game.board[4], 'X');
});

test('Tic Tac Toe bot blocks a winning threat', async () => {
    seedFunSession('ttt-block-1', {
        game: { type: 'tic-tac-toe', board: ['X', null, null, null, 'O', null, null, null, null], turn: 'X' },
    });
    const { interaction, edits } = makeAIInteraction({ userId: 'ttt-block-1', message: '2' });
    await handleFunAI(interaction);
    assert.match(edits[0].content, /❌/);
    assert.equal(getFunState('ttt-block-1').game.board[2], 'O', 'bot must block top row at position 3');
});

test('Tic Tac Toe rejects an occupied position without changing the board', async () => {
    seedFunSession('ttt-occupied-1', {
        game: { type: 'tic-tac-toe', board: [null, null, null, null, 'X', null, null, null, null], turn: 'X' },
    });
    const { interaction, edits } = makeAIInteraction({ userId: 'ttt-occupied-1', message: 'center' });
    await handleFunAI(interaction);
    assert.match(edits[0].content, /pehle se bhara/);
    const board = getFunState('ttt-occupied-1').game.board;
    assert.equal(board.filter((c) => c === 'X').length, 1);
    assert.equal(board.filter((c) => c === 'O').length, 0);
});

test('Tic Tac Toe awards points and a win when the member completes a row', async () => {
    seedFunSession('ttt-win-1', {
        game: { type: 'tic-tac-toe', board: ['X', 'X', null, 'O', 'O', null, null, null, null], turn: 'X' },
    });
    const { interaction, edits } = makeAIInteraction({ userId: 'ttt-win-1', message: 'top right' });
    await handleFunAI(interaction);
    assert.match(edits[0].content, /jeet gaye/);
    const state = getFunState('ttt-win-1');
    assert.equal(state.game, null);
    assert.equal(state.score, 35); // 15 TTT win points + 20 daily bonus
    assert.match(edits[0].content, /Daily first-win bonus/);
    assert.equal(state.wins, 1);
    assert.equal(state.streak, 1);
});

test('Tic Tac Toe quit clears the active game', async () => {
    seedFunSession('ttt-quit-1', {
        game: { type: 'tic-tac-toe', board: ['X', null, null, null, 'O', null, null, null, null], turn: 'X' },
    });
    const { interaction, edits } = makeAIInteraction({ userId: 'ttt-quit-1', message: 'quit' });
    await handleFunAI(interaction);
    assert.match(edits[0].content, /band kar diya/);
    assert.equal(getFunState('ttt-quit-1').game, null);
});

test('mentioning the bot with tic tac toe starts a game', async () => {
    const { message, replies } = makeMentionMessage({ userId: 'mention-ttt-1', content: '<@bot-1> tic tac toe' });
    const handled = await handleBotMentionMessage(message);
    assert.equal(handled, true);
    assert.match(replies[0].content, /Tic Tac Toe/);
    assert.equal(getFunState('mention-ttt-1').game?.type, 'tic-tac-toe');
});

// ---------------------------------------------------------------------------
// Transcript HTML toggle (logger + /transcript command)
// ---------------------------------------------------------------------------

async function captureTranscriptSend(guildConfig) {
    const sent = [];
    const logChannel = { send: async (p) => { sent.push(p); } };
    const fakeMessages = [
        { author: { username: 'rahul' }, authorId: 'u1', content: 'hello sir help chahiye', createdAt: new Date() },
        { author: { username: 'Ogganger' }, authorId: 'b1', content: 'hi, batao kya issue hai', createdAt: new Date() },
    ];
    const channel = {
        guild: { channels: { fetch: async () => logChannel } },
        messages: { fetch: async () => ({ reverse: () => [...fakeMessages] }) },
    };
    await logTicketTranscript(
        channel,
        { id: 'ticket-1', guildId: 'guild-transcript', channelId: 'c1', authorId: 'u1', createdAt: new Date() },
        guildConfig,
    );
    return sent[0];
}
const fileNames = (payload) => (payload?.files || []).map((f) => f.name || f.attachment?.name || '').sort();

test('transcript logger sends TXT only when HTML transcripts are OFF', async () => {
    const payload = await captureTranscriptSend({ logChannelId: 'log-1', transcriptHtmlEnabled: false });
    assert.deepEqual(fileNames(payload), ['transcript-ticket-1.txt']);
});

test('transcript logger sends HTML + TXT by default and when explicitly ON', async () => {
    for (const value of [undefined, true]) {
        const payload = await captureTranscriptSend({ logChannelId: 'log-1', transcriptHtmlEnabled: value });
        assert.deepEqual(fileNames(payload), ['transcript-ticket-1.html', 'transcript-ticket-1.txt']);
    }
});

test('/transcript status reports the current HTML setting to anyone', async () => {
    resetTranscriptConfig(false);
    const { interaction, replies } = makeTranscriptInteraction({ sub: 'status', userId: 'anyone-t-1', roles: [] });
    await transcriptCommand.execute(interaction);
    assert.match(replies[0].content, /HTML transcripts:\*\* OFF/);
    assert.equal(transcriptUpserts.length, 0);
});

test('/transcript html is denied without mod role or ownership', async () => {
    resetTranscriptConfig(true);
    const { interaction, replies } = makeTranscriptInteraction({ sub: 'html', userId: 'plain-t-1', roles: [], enabled: false });
    await transcriptCommand.execute(interaction);
    assert.match(replies[0].content, /mod role or the server owner/i);
    assert.equal(transcriptUpserts.length, 0);
    assert.equal(transcriptGuildConfigs[0].transcriptHtmlEnabled, true);
});

test('/transcript html off by mod role and on by owner persist the setting', async () => {
    resetTranscriptConfig(true);
    const off = makeTranscriptInteraction({ sub: 'html', userId: 'mod-t-1', roles: ['mod-role'], enabled: false });
    await transcriptCommand.execute(off.interaction);
    assert.match(off.replies[0].content, /HTML transcripts \*\*OFF\*\*/);
    assert.equal(transcriptGuildConfigs[0].transcriptHtmlEnabled, false);
    assert.equal(transcriptUpserts.at(-1).update.transcriptHtmlEnabled, false);

    const on = makeTranscriptInteraction({ sub: 'html', userId: 'owner-t-1', roles: [], isOwner: true, enabled: true });
    await transcriptCommand.execute(on.interaction);
    assert.match(on.replies[0].content, /HTML transcripts \*\*ON\*\*/);
    assert.equal(transcriptGuildConfigs[0].transcriptHtmlEnabled, true);
});
