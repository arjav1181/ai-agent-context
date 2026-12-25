'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EmbedBuilder, PermissionsBitField } = require('discord.js');

const TICKET_MANAGER_PATH = path.resolve(__dirname, '..', 'src', 'ticketManager.js');
const prismaClientResolved = require.resolve('@prisma/client');

/**
 * Creates an in-memory mock PrismaClient and loads src/ticketManager.js against it.
 * Zero DB access, zero network calls, zero edits to src/.
 */
function loadTicketManagerWithMockPrisma({
    tickets = [],
    guildConfigs = [],
    ticketTypeConfigs = [],
    ticketMessages = [],
    delayMs = 0,
} = {}) {
    const state = {
        tickets: tickets.map((t) => ({ ...t })),
        guildConfigs: guildConfigs.map((g) => ({ ...g })),
        ticketTypeConfigs: ticketTypeConfigs.map((g) => ({ ...g })),
        ticketMessages: ticketMessages.map((m) => ({ ...m })),
        calls: {
            ticketFindFirst: [],
            ticketFindUnique: [],
            ticketCreate: [],
            ticketUpdate: [],
            ticketUpdateMany: [],
            ticketMessageCreate: [],
        },
    };

    const wait = () => (delayMs > 0 ? new Promise((r) => setTimeout(r, delayMs)) : Promise.resolve());

    function matchesWhere(record, where = {}) {
        return Object.entries(where).every(([key, value]) => {
            if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
                if (Array.isArray(value.in)) {
                    return value.in.includes(record[key]);
                }
                if (Object.prototype.hasOwnProperty.call(value, 'not')) {
                    return record[key] !== value.not;
                }
            }
            return record[key] === value;
        });
    }

    const mockPrisma = {
        ticket: {
            async findFirst({ where } = {}) {
                state.calls.ticketFindFirst.push(where);
                await wait();
                const found = state.tickets.find((t) => matchesWhere(t, where));
                return found ? { ...found } : null;
            },
            async findUnique({ where } = {}) {
                state.calls.ticketFindUnique.push(where);
                await wait();
                const found = state.tickets.find((t) => matchesWhere(t, where));
                return found ? { ...found } : null;
            },
            async create({ data }) {
                state.calls.ticketCreate.push(data);
                await wait();
                const record = {
                    id: `ticket-${state.tickets.length + 1}`,
                    claimedBy: null,
                    closedAt: null,
                    createdAt: new Date(),
                    ...data,
                };
                state.tickets.push(record);
                return { ...record };
            },
            async update({ where, data }) {
                state.calls.ticketUpdate.push({ where, data });
                await wait();
                const idx = state.tickets.findIndex((t) => matchesWhere(t, where));
                if (idx === -1) {
                    throw new Error(`Mock Prisma update failed: record not found for ${JSON.stringify(where)}`);
                }
                state.tickets[idx] = { ...state.tickets[idx], ...data };
                return { ...state.tickets[idx] };
            },
            async updateMany({ where, data }) {
                state.calls.ticketUpdateMany.push({ where, data });
                await wait();
                let count = 0;
                for (let i = 0; i < state.tickets.length; i += 1) {
                    if (matchesWhere(state.tickets[i], where)) {
                        state.tickets[i] = { ...state.tickets[i], ...data };
                        count += 1;
                    }
                }
                return { count };
            },
        },
        guildConfig: {
            async findUnique({ where } = {}) {
                const found = state.guildConfigs.find((g) => matchesWhere(g, where));
                return found ? { ...found } : null;
            },
        },
        ticketTypeConfig: {
            async findUnique({ where } = {}) {
                const key = where?.guildId_typeKey || {};
                const found = state.ticketTypeConfigs.find(
                    (g) => g.guildId === key.guildId && g.typeKey === key.typeKey,
                );
                return found ? { ...found } : null;
            },
        },
        ticketMessage: {
            async create({ data }) {
                state.calls.ticketMessageCreate.push(data);
                const record = { id: `msg-${state.ticketMessages.length + 1}`, createdAt: new Date(), ...data };
                state.ticketMessages.push(record);
                return { ...record };
            },
        },
    };

    const originalPrismaCache = require.cache[prismaClientResolved];
    delete require.cache[TICKET_MANAGER_PATH];
    require.cache[prismaClientResolved] = {
        id: prismaClientResolved,
        filename: prismaClientResolved,
        loaded: true,
        exports: {
            PrismaClient: function MockPrismaClient() {
                return mockPrisma;
            },
        },
    };

    const ticketManager = require(TICKET_MANAGER_PATH);

    // Restore original module cache entry for hygiene
    if (originalPrismaCache) {
        require.cache[prismaClientResolved] = originalPrismaCache;
    } else {
        delete require.cache[prismaClientResolved];
    }

    return { ticketManager, state };
}

function makeInteraction({
    guildId = 'guild-1',
    channelId = 'chan-1',
    userId = 'user-1',
    username = 'Alice',
    roles = [],
    isAdmin = false,
    embed = null,
    values = [],
    customId = '',
} = {}) {
    const replies = [];
    const updates = [];
    const followUps = [];
    const createdChannels = [];
    const sentMessages = [];

    const roleSet = new Set(roles);

    const interaction = {
        guild: {
            id: guildId,
            channels: {
                create: async (opts) => {
                    const chan = {
                        id: `chan-created-${createdChannels.length + 1}`,
                        opts,
                        toString: () => `<#chan-created-${createdChannels.length}>`,
                        send: async (payload) => {
                            sentMessages.push(payload);
                            return { id: `msg-${sentMessages.length}` };
                        },
                    };
                    createdChannels.push(chan);
                    return chan;
                },
            },
        },
        channel: {
            id: channelId,
            name: 'ticket-general-alice',
            messages: {
                fetch: async () => new Map(),
            },
        },
        values,
        customId,
        client: {
            user: { id: 'bot-1' },
        },
        user: {
            id: userId,
            username,
            tag: `${username}#0001`,
            toString: () => `<@${userId}>`,
        },
        member: {
            id: userId,
            user: { username, tag: `${username}#0001` },
            toString: () => `<@${userId}>`,
            roles: {
                cache: {
                    has: (roleId) => roleSet.has(roleId),
                },
            },
            permissions: {
                has: (perm) => isAdmin && (perm === 'Administrator' || perm === PermissionsBitField.Flags.Administrator),
            },
        },
        message: {
            embeds: embed
                ? [embed]
                : [new EmbedBuilder().setTitle('Support Ticket').setDescription('Open ticket').toJSON()],
            components: [],
        },
        reply: async (payload) => {
            replies.push(payload);
            return payload;
        },
        update: async (payload) => {
            updates.push(payload);
            return payload;
        },
        followUp: async (payload) => {
            followUps.push(payload);
            return payload;
        },
    };

    return { interaction, replies, updates, followUps, createdChannels, sentMessages };
}

// ---------------------------------------------------------------------------
// Passing baseline checks (current implemented behavior)
// ---------------------------------------------------------------------------

test('PASSING: handleTicketCreate blocks duplicate ticket when user already has an OPEN ticket', async () => {
    const { ticketManager } = loadTicketManagerWithMockPrisma({
        tickets: [{ id: 't-1', guildId: 'guild-1', channelId: 'chan-existing', authorId: 'user-1', status: 'OPEN' }],
    });
    const { interaction, replies, createdChannels } = makeInteraction({ userId: 'user-1' });

    await ticketManager.handleTicketCreate(interaction);

    assert.equal(createdChannels.length, 0, 'Should not create a second channel');
    assert.equal(replies.length, 1);
    assert.equal(replies[0].ephemeral, true);
    assert.match(replies[0].content, /already have an open ticket/i);
});

test('PASSING: handleTicketCreate applies @everyone deny, member/bot/modRole overwrites, and persists OPEN ticket', async () => {
    const { ticketManager, state } = loadTicketManagerWithMockPrisma({
        guildConfigs: [{ id: 'guild-1', modRoleId: 'role-mod' }],
    });
    const { interaction, createdChannels, replies } = makeInteraction({ guildId: 'guild-1', userId: 'user-2' });

    await ticketManager.handleTicketCreate(interaction);

    assert.equal(createdChannels.length, 1);
    const overwrites = createdChannels[0].opts.permissionOverwrites;
    const everyone = overwrites.find((o) => o.id === 'guild-1');
    const author = overwrites.find((o) => o.id === 'user-2');
    const bot = overwrites.find((o) => o.id === 'bot-1');
    const mod = overwrites.find((o) => o.id === 'role-mod');

    assert.ok(everyone?.deny?.includes(PermissionsBitField.Flags.ViewChannel));
    assert.ok(author?.allow?.includes(PermissionsBitField.Flags.ViewChannel));
    assert.ok(bot?.allow?.includes(PermissionsBitField.Flags.ManageChannels));
    assert.ok(mod?.allow?.includes(PermissionsBitField.Flags.ViewChannel));

    assert.equal(state.tickets.length, 1);
    assert.equal(state.tickets[0].status, 'OPEN');
    assert.equal(replies[0].ephemeral, true);
});

test('PASSING: handleTicketClaim returns ephemeral error when ticket is missing', async () => {
    const { ticketManager } = loadTicketManagerWithMockPrisma();
    const { interaction, replies, updates } = makeInteraction({ channelId: 'nonexistent' });

    await ticketManager.handleTicketClaim(interaction);

    assert.equal(updates.length, 0);
    assert.equal(replies[0].ephemeral, true);
    assert.match(replies[0].content, /not found/i);
});

test('PASSING: handleTicketClose lets the ticket creator close their own ticket (with outcome choices)', async () => {
    const { ticketManager, state } = loadTicketManagerWithMockPrisma({
        guildConfigs: [{ id: 'guild-1', modRoleId: 'role-mod' }],
        tickets: [{ id: 't-1', guildId: 'guild-1', channelId: 'chan-1', authorId: 'user-1', status: 'OPEN' }],
    });
    const { interaction, replies } = makeInteraction({ guildId: 'guild-1', channelId: 'chan-1', userId: 'user-1' });

    await ticketManager.handleTicketClose(interaction);

    assert.equal(state.tickets[0].status, 'CLOSED', 'Creator should be able to close their own ticket');
    assert.equal(replies.length, 1);
    const buttonIds = (replies[0].components?.[0]?.components || []).map((c) => c.data?.custom_id || c.data?.customId || c.customId);
    assert.ok(buttonIds.includes('close_outcome_delete'), 'Close reply should offer Delete outcome');
    assert.ok(buttonIds.includes('close_outcome_lock'), 'Close reply should offer Lock outcome');
    assert.ok(buttonIds.includes('close_outcome_archive'), 'Close reply should offer Archive outcome');
});

test('PASSING: handleTicketClose rejects a non-staff non-creator', async () => {
    const { ticketManager, state } = loadTicketManagerWithMockPrisma({
        guildConfigs: [{ id: 'guild-1', modRoleId: 'role-mod' }],
        tickets: [{ id: 't-1', guildId: 'guild-1', channelId: 'chan-1', authorId: 'user-1', status: 'OPEN' }],
    });
    const { interaction, replies } = makeInteraction({ guildId: 'guild-1', channelId: 'chan-1', userId: 'user-2' });

    await ticketManager.handleTicketClose(interaction);

    assert.equal(state.tickets[0].status, 'OPEN', 'Non-staff non-creator must not close ticket');
    assert.equal(replies.length, 1);
    assert.equal(replies[0].ephemeral, true);
    assert.match(replies[0].content, /ticket creator/i);
});

test('PASSING: handleTicketClose lets modRole staff mark ticket CLOSED with closedAt (no hard delete)', async () => {
    const { ticketManager, state } = loadTicketManagerWithMockPrisma({
        guildConfigs: [{ id: 'guild-1', modRoleId: 'role-mod' }],
        tickets: [{ id: 't-1', guildId: 'guild-1', channelId: 'chan-1', authorId: 'user-1', status: 'OPEN' }],
    });
    const { interaction, replies } = makeInteraction({
        guildId: 'guild-1',
        channelId: 'chan-1',
        userId: 'staff-1',
        roles: ['role-mod'],
    });

    await ticketManager.handleTicketClose(interaction);

    assert.equal(state.tickets[0].status, 'CLOSED');
    assert.ok(state.tickets[0].closedAt instanceof Date);
    // New contract: close replies once with staff outcome buttons (Delete/Lock/Archive).
    const buttonIds = (replies[0].components?.[0]?.components || []).map((c) => c.data?.custom_id || c.data?.customId || c.customId);
    assert.ok(buttonIds.includes('close_outcome_delete') && buttonIds.includes('close_outcome_lock') && buttonIds.includes('close_outcome_archive'));
});

test('PASSING: handleTicketClose lets Administrator mark ticket CLOSED even without modRole', async () => {
    const { ticketManager, state } = loadTicketManagerWithMockPrisma({
        guildConfigs: [{ id: 'guild-1', modRoleId: 'role-mod' }],
        tickets: [{ id: 't-1', guildId: 'guild-1', channelId: 'chan-1', authorId: 'user-1', status: 'OPEN' }],
    });
    const { interaction } = makeInteraction({
        guildId: 'guild-1',
        channelId: 'chan-1',
        userId: 'admin-1',
        isAdmin: true,
    });

    await ticketManager.handleTicketClose(interaction);

    assert.equal(state.tickets[0].status, 'CLOSED');
    assert.ok(state.tickets[0].closedAt instanceof Date);
});

test('PASSING: handleTicketClose returns ephemeral error when ticket is missing', async () => {
    const { ticketManager } = loadTicketManagerWithMockPrisma();
    const { interaction, replies } = makeInteraction({ channelId: 'nonexistent', isAdmin: true });

    await ticketManager.handleTicketClose(interaction);

    assert.equal(replies[0].ephemeral, true);
    assert.match(replies[0].content, /not found/i);
});

// ---------------------------------------------------------------------------
// QA-Gate Failing Contract Checks (documented missing protections / bugs)
// ---------------------------------------------------------------------------

test('QA GATE: handleTicketCreate prevents duplicate ticket when user already has a CLAIMED ticket', async () => {
    const { ticketManager } = loadTicketManagerWithMockPrisma({
        tickets: [
            { id: 't-1', guildId: 'guild-1', channelId: 'chan-claimed', authorId: 'user-1', status: 'CLAIMED', claimedBy: 'staff-1' },
        ],
    });
    const { interaction, createdChannels } = makeInteraction({ guildId: 'guild-1', userId: 'user-1' });

    await ticketManager.handleTicketCreate(interaction);

    assert.equal(
        createdChannels.length,
        0,
        'BUG: handleTicketCreate only queries status="OPEN" and ignores status="CLAIMED", allowing duplicate active tickets'
    );
});

test('QA GATE: handleTicketCreate scopes duplicate-ticket check by guildId', async () => {
    const { ticketManager, state } = loadTicketManagerWithMockPrisma({
        tickets: [{ id: 't-1', guildId: 'guild-A', channelId: 'chan-A', authorId: 'user-1', status: 'OPEN' }],
    });
    const { interaction, createdChannels } = makeInteraction({ guildId: 'guild-B', userId: 'user-1' });

    await ticketManager.handleTicketCreate(interaction);

    assert.equal(
        state.calls.ticketFindFirst[0]?.guildId,
        'guild-B',
        'BUG: handleTicketCreate findFirst query omits guildId filter (cross-guild collision)'
    );
    assert.equal(createdChannels.length, 1);
});

test('QA GATE: handleTicketCreate embed description uses actual newlines instead of literal \\\\n\\\\n', async () => {
    const { ticketManager } = loadTicketManagerWithMockPrisma();
    const { interaction, sentMessages } = makeInteraction({ userId: 'user-3' });

    await ticketManager.handleTicketCreate(interaction);

    const description = sentMessages[0]?.embeds?.[0]?.data?.description ?? '';
    assert.equal(
        description.includes('\\n'),
        false,
        `BUG: Embed description contains literal escaped "\\n" characters: ${JSON.stringify(description)}`
    );
});

test('QA GATE: handleTicketClaim rejects re-claiming an already CLAIMED ticket', async () => {
    const { ticketManager, state } = loadTicketManagerWithMockPrisma({
        guildConfigs: [{ id: 'guild-1', modRoleId: 'role-mod' }],
        tickets: [
            { id: 't-1', guildId: 'guild-1', channelId: 'chan-1', authorId: 'user-1', status: 'CLAIMED', claimedBy: 'staff-1' },
        ],
    });
    const { interaction } = makeInteraction({
        guildId: 'guild-1',
        channelId: 'chan-1',
        userId: 'staff-2',
        roles: ['role-mod'],
    });

    await ticketManager.handleTicketClaim(interaction);

    assert.equal(
        state.tickets[0].claimedBy,
        'staff-1',
        'BUG: handleTicketClaim overwrote claimedBy on an already CLAIMED ticket without checking ticket.status'
    );
});

test('QA GATE: handleTicketClaim prevents concurrent claim race conditions atomically', async () => {
    const { ticketManager, state } = loadTicketManagerWithMockPrisma({
        guildConfigs: [{ id: 'guild-1', modRoleId: 'role-mod' }],
        tickets: [{ id: 't-1', guildId: 'guild-1', channelId: 'chan-1', authorId: 'user-1', status: 'OPEN' }],
        delayMs: 15,
    });

    const first = makeInteraction({ guildId: 'guild-1', channelId: 'chan-1', userId: 'staff-A', roles: ['role-mod'] });
    const second = makeInteraction({ guildId: 'guild-1', channelId: 'chan-1', userId: 'staff-B', roles: ['role-mod'] });

    await Promise.all([
        ticketManager.handleTicketClaim(first.interaction),
        ticketManager.handleTicketClaim(second.interaction),
    ]);

    const successfulClaims = [first, second].filter((r) => r.updates.length > 0).length;
    assert.equal(
        successfulClaims,
        1,
        `BUG: Race condition — ${successfulClaims} concurrent claim calls succeeded (no atomic updateMany/transaction guard)`
    );
    assert.ok(state.calls.ticketUpdateMany.length > 0, 'Expected atomic conditional updateMany guard');
});

test('QA GATE: handleTicketClaim restricts claiming to staff (modRoleId) or Administrator', async () => {
    const { ticketManager, state } = loadTicketManagerWithMockPrisma({
        guildConfigs: [{ id: 'guild-1', modRoleId: 'role-mod' }],
        tickets: [{ id: 't-1', guildId: 'guild-1', channelId: 'chan-1', authorId: 'user-1', status: 'OPEN' }],
    });
    const { interaction } = makeInteraction({
        guildId: 'guild-1',
        channelId: 'chan-1',
        userId: 'user-1',
        roles: [],
        isAdmin: false,
    });

    await ticketManager.handleTicketClaim(interaction);

    assert.equal(
        state.tickets[0].status,
        'OPEN',
        'BUG: handleTicketClaim has no staff/modRole/Admin check — ticket author was able to claim their own ticket'
    );
});

test('QA GATE: handleTicketClose rejects closing an already CLOSED ticket', async () => {
    const originalClosedAt = new Date('2025-01-01T00:00:00.000Z');
    const { ticketManager, state } = loadTicketManagerWithMockPrisma({
        guildConfigs: [{ id: 'guild-1', modRoleId: 'role-mod' }],
        tickets: [
            { id: 't-1', guildId: 'guild-1', channelId: 'chan-1', authorId: 'user-1', status: 'CLOSED', closedAt: originalClosedAt },
        ],
    });
    const { interaction } = makeInteraction({
        guildId: 'guild-1',
        channelId: 'chan-1',
        userId: 'staff-1',
        roles: ['role-mod'],
    });

    await ticketManager.handleTicketClose(interaction);

    assert.equal(
        state.tickets[0].closedAt.toISOString(),
        originalClosedAt.toISOString(),
        'BUG: handleTicketClose re-closed an already CLOSED ticket and overwrote closedAt'
    );
});

test('QA GATE: ticketManager.js implements transcript logging (TicketMessage persistence or logChannelId)', () => {
    const source = fs.readFileSync(TICKET_MANAGER_PATH, 'utf8');
    const usesTicketMessage = /ticketMessage/i.test(source);
    const usesLogChannel = /logChannelId/.test(source);
    const usesTranscriptTemplate = /transcriptTemplate/.test(source);

    assert.ok(
        usesTicketMessage || usesLogChannel || usesTranscriptTemplate,
        'MISSING: ticketManager.js does not persist TicketMessage rows, log to logChannelId, or render transcriptTemplate.html'
    );
});

// ---------------------------------------------------------------------------
// Beast rebuild: ticket types, routing, and close outcomes
// ---------------------------------------------------------------------------

test('handleTicketCreate routes REPORT tickets to their configured category/mod role', async () => {
    const { ticketManager, state } = loadTicketManagerWithMockPrisma({
        guildConfigs: [{ id: 'guild-1', modRoleId: 'role-default', ticketCategoryId: 'cat-default' }],
        ticketTypeConfigs: [{ guildId: 'guild-1', typeKey: 'REPORT', categoryId: 'cat-report', modRoleId: 'role-report' }],
    });
    const { interaction, createdChannels } = makeInteraction({ guildId: 'guild-1', userId: 'user-9', values: ['REPORT'] });

    await ticketManager.handleTicketCreate(interaction);

    assert.equal(createdChannels.length, 1);
    assert.equal(createdChannels[0].opts.parent, 'cat-report');
    const overwrites = createdChannels[0].opts.permissionOverwrites;
    assert.ok(overwrites.some((o) => o.id === 'role-report'), 'per-type mod role should get access');
    assert.equal(state.tickets[0].ticketType, 'REPORT');
});

test('handleTicketCreate ignores a configured parent that is not a category channel', async () => {
    const { ticketManager, state } = loadTicketManagerWithMockPrisma({
        guildConfigs: [{ id: 'guild-1', modRoleId: 'role-mod', ticketCategoryId: 'chan-text-not-category' }],
    });
    const { interaction, createdChannels } = makeInteraction({ guildId: 'guild-1', userId: 'user-10' });
    interaction.guild.channels.cache = { get: () => ({ type: 0 }) }; // text channel, not GuildCategory (4)

    await ticketManager.handleTicketCreate(interaction);

    assert.equal(createdChannels.length, 1);
    assert.equal(createdChannels[0].opts.parent, undefined, 'non-category parent must be ignored');
    assert.equal(state.tickets[0].status, 'OPEN');
});

test('handleTicketCloseOutcome Delete is staff-only and deletes the channel for staff', async () => {
    const { ticketManager } = loadTicketManagerWithMockPrisma({
        guildConfigs: [{ id: 'guild-1', modRoleId: 'role-mod' }],
        tickets: [{ id: 't-1', guildId: 'guild-1', channelId: 'chan-del', authorId: 'user-1', status: 'CLOSED' }],
    });

    // Creator (non-staff) is denied.
    let deleted = false;
    const creator = makeInteraction({ guildId: 'guild-1', channelId: 'chan-del', userId: 'user-1', customId: 'close_outcome_delete' });
    creator.interaction.channel.delete = async () => { deleted = true; };
    await ticketManager.handleTicketCloseOutcome(creator.interaction);
    assert.equal(deleted, false, 'Creator must not delete via outcome button');
    assert.match(creator.replies[0].content, /staff/i);

    // Staff can delete.
    const staff = makeInteraction({ guildId: 'guild-1', channelId: 'chan-del', userId: 'staff-1', roles: ['role-mod'], customId: 'close_outcome_delete' });
    staff.interaction.channel.delete = async () => { deleted = true; };
    await ticketManager.handleTicketCloseOutcome(staff.interaction);
    assert.equal(deleted, true, 'Staff delete outcome should delete the channel');
});
