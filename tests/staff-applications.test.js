'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EmbedBuilder } = require('discord.js');

// Load staffApplications with a mocked Prisma client (same cache technique as other suites).
const prismaResolved = require.resolve('@prisma/client');
const staffResolved = require.resolve('../src/staffApplications');
const origPrisma = require.cache[prismaResolved];

const configRow = {
    id: 'guild-1', ticketCategoryId: 'cat1', modRoleId: 'mod-role', staffRoleId: 'role-staff', logChannelId: 'log1',
};
const rows = [];
const mockPrismaStaff = {
    guildConfig: {
        async findUnique({ where } = {}) {
            return where?.id === 'guild-1' ? { ...configRow } : null;
        },
    },
    staffApplication: {
        async findFirst({ where } = {}) {
            return rows.find((r) => r.guildId === where.guildId && r.userId === where.userId && r.status === where.status) || null;
        },
        async findUnique({ where } = {}) {
            return rows.find((r) => r.channelId === where.channelId) || null;
        },
        async create({ data } = {}) {
            const row = { id: `app-${rows.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...data };
            rows.push(row);
            return row;
        },
        async update({ where, data } = {}) {
            const row = rows.find((r) => r.channelId === where.channelId);
            if (row) Object.assign(row, data);
            return row;
        },
    },
};

delete require.cache[staffResolved];
require.cache[prismaResolved] = { exports: { PrismaClient: function MockPrismaStaff() { return mockPrismaStaff; } } };
const staff = require('../src/staffApplications');
if (origPrisma) require.cache[prismaResolved] = origPrisma; else delete require.cache[prismaResolved];

function resetRows() { rows.length = 0; }

function makeGuild({ categoryType = 4 } = {}) {
    const state = { creates: [], sent: [], granted: [], dms: [], panelEdits: [], lockEdits: [] };
    const applicantUser = {
        id: 'user-1', username: 'Applicant', tag: 'Applicant#1',
        send: async (p) => { state.dms.push(p); },
    };
    const applicantMember = {
        user: applicantUser,
        roles: { add: async (roleId) => { state.granted.push(roleId); } },
    };
    const panelMessage = {
        id: 'panel-1',
        embeds: [new EmbedBuilder().setTitle('📩 Staff Application — Applicant#1').toJSON()],
        edit: async (p) => { state.panelEdits.push(p); },
    };
    const guild = {
        id: 'guild-1',
        name: 'Test Guild',
        ownerId: 'owner-1',
        client: {
            user: { id: 'bot-1' },
            users: { fetch: async (id) => (id === 'user-1' ? applicantUser : { id, send: async () => {} }) },
        },
        channels: {
            cache: new Map([['cat1', { id: 'cat1', name: 'Tickets', type: categoryType, position: 0 }]]),
            fetch: async (id) => guild.channels.cache.get(id) || null,
            create: async (opts) => {
                const ch = {
                    id: 'chan-app-1',
                    name: opts.name,
                    permissionOverwrites: { edit: async (id, perms) => { state.lockEdits.push({ id, perms }); } },
                    setName: async (n) => { ch.name = n; },
                    send: async (p) => { state.sent.push(p); },
                    messages: { fetch: async () => panelMessage },
                };
                state.creates.push({ opts, ch });
                return ch;
            },
        },
        members: { fetch: async () => applicantMember },
    };
    return { guild, state, applicantMember, applicantUser, panelMessage };
}

function memberWith(roles = [], isAdmin = false) {
    return {
        permissions: { has: (p) => isAdmin && p === 'Administrator' },
        roles: { cache: { has: (id) => roles.includes(id) } },
    };
}

function makeSubmitInteraction(guild, answers) {
    const edits = [];
    const interaction = {
        guild,
        user: { id: 'user-1', username: 'Applicant', tag: 'Applicant#1' },
        member: memberWith([]),
        client: guild.client,
        deferred: false,
        deferReply: async () => { interaction.deferred = true; },
        editReply: async (p) => { edits.push(p); },
        reply: async (p) => { edits.push(p); },
        fields: { getTextInputValue: (id) => answers[id] || '' },
    };
    return { interaction, edits };
}

function makeButtonInteraction(guild, channel, { customId, userId = 'mod-1', roles = ['mod-role'], isAdmin = false } = {}) {
    const updates = []; const followUps = [];
    let shownModal = null;
    const interaction = {
        guild,
        channel,
        customId,
        user: { id: userId, tag: `${userId}#1` },
        member: memberWith(roles, isAdmin),
        client: guild.client,
        deferred: false,
        deferUpdate: async () => { interaction.deferred = true; },
        update: async (p) => { updates.push(p); },
        followUp: async (p) => { followUps.push(p); },
        showModal: async (m) => { shownModal = m; },
        message: { embeds: [new EmbedBuilder().setTitle('📩 Staff Application — Applicant#1').toJSON()] },
    };
    return { interaction, updates, followUps, getShownModal: () => shownModal };
}

test('apply button opens the staff application modal with five fields', async () => {
    const { interaction, getShownModal } = makeButtonInteraction({ id: 'guild-1' }, { id: 'chan-panel' }, { customId: 'apply_staff', userId: 'user-1', roles: [] });
    await staff.handleApplyButton(interaction);
    const modal = getShownModal();
    assert.ok(modal, 'modal should be shown');
    const json = modal.toJSON();
    assert.equal(json.custom_id, 'staff_apply_modal');
    const inputIds = json.components.flatMap((row) => row.components.map((c) => c.custom_id));
    assert.deepEqual(inputIds, ['ign', 'age', 'timezone_activity', 'experience', 'why_join']);
});

test('submitting the form creates a private application channel, DB row, and review embed', async () => {
    resetRows();
    const { guild, state } = makeGuild();
    const { interaction, edits } = makeSubmitInteraction(guild, {
        ign: 'BuilderPro', age: '17', timezone_activity: 'IST, 3 hrs/day', experience: 'Helped on a small server', why_join: 'I want to help the community',
    });
    await staff.handleStaffApplicationSubmit(interaction);
    assert.equal(state.creates.length, 1);
    assert.equal(state.creates[0].opts.parent, 'cat1');
    const overwriteIds = state.creates[0].opts.permissionOverwrites.map((o) => o.id);
    assert.ok(overwriteIds.includes('user-1') && overwriteIds.includes('role-staff') && overwriteIds.includes('mod-role'));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'PENDING');
    assert.equal(JSON.parse(rows[0].answersJson).ign, 'BuilderPro');
    assert.match(state.sent[0].embeds[0].data.title, /Staff Application/);
    assert.ok(state.sent[0].embeds[0].data.fields.some((f) => /BuilderPro/.test(f.value)));
    assert.match(edits[0].content, /submitted/i);
});

test('a second pending application from the same member is blocked', async () => {
    resetRows();
    rows.push({ id: 'app-existing', guildId: 'guild-1', userId: 'user-1', channelId: 'chan-existing', status: 'PENDING', answersJson: '{}' });
    const { guild, state } = makeGuild();
    const { interaction, edits } = makeSubmitInteraction(guild, { ign: 'Again', timezone_activity: 'IST', why_join: 'x' });
    await staff.handleStaffApplicationSubmit(interaction);
    assert.equal(state.creates.length, 0);
    assert.match(edits[0].content, /already have a pending/i);
});

test('accept grants the staff role, locks + renames the channel, and marks ACCEPTED', async () => {
    resetRows();
    rows.push({ id: 'app-1', guildId: 'guild-1', userId: 'user-1', channelId: 'chan-app-1', status: 'PENDING', answersJson: '{}' });
    const { guild, state } = makeGuild();
    const channel = {
        id: 'chan-app-1', name: 'application-applicant',
        setName: async (n) => { channel.name = n; },
        permissionOverwrites: { edit: async (id, perms) => { state.lockEdits.push({ id, perms }); } },
        send: async (p) => { state.sent.push(p); },
    };
    const { interaction, updates, followUps } = makeButtonInteraction(guild, channel, { customId: 'staff_review_accept' });
    await staff.handleStaffReviewButton(interaction);
    assert.equal(rows[0].status, 'ACCEPTED');
    assert.equal(rows[0].reviewedBy, 'mod-1');
    assert.deepEqual(state.granted, ['role-staff']);
    assert.equal(channel.name, 'accepted-applicant');
    assert.ok(state.lockEdits.some((l) => l.id === 'user-1' && l.perms.SendMessages === false));
    assert.deepEqual(updates[0].components, []);
    assert.match(followUps.at(-1).content, /accepted/);
    assert.ok(state.dms.some((d) => /accepted/i.test(String(d))));
});

test('deny opens a reason modal, and submitting it denies + DMs the applicant with the reason', async () => {
    resetRows();
    rows.push({ id: 'app-1', guildId: 'guild-1', userId: 'user-1', channelId: 'chan-app-1', status: 'PENDING', answersJson: '{}' });
    const { guild, state, panelMessage } = makeGuild();
    const channel = {
        id: 'chan-app-1', name: 'application-applicant',
        setName: async (n) => { channel.name = n; },
        permissionOverwrites: { edit: async (id, perms) => { state.lockEdits.push({ id, perms }); } },
        send: async (p) => { state.sent.push(p); },
        messages: { fetch: async () => panelMessage },
    };
    const btn = makeButtonInteraction(guild, channel, { customId: 'staff_review_deny' });
    await staff.handleStaffReviewButton(btn.interaction);
    assert.equal(btn.getShownModal()?.toJSON().custom_id, 'staff_deny_modal');
    assert.equal(rows[0].status, 'PENDING', 'nothing decided until the reason modal is submitted');

    const edits = [];
    const submitInteraction = {
        guild,
        channel,
        user: { id: 'mod-1', tag: 'mod-1#1' },
        member: memberWith(['mod-role']),
        client: guild.client,
        message: panelMessage,
        deferred: false,
        deferReply: async () => { submitInteraction.deferred = true; },
        editReply: async (p) => { edits.push(p); },
        reply: async (p) => { edits.push(p); },
        fields: { getTextInputValue: () => 'spam application, no effort' },
    };
    await staff.handleStaffDenySubmit(submitInteraction);
    assert.equal(rows[0].status, 'DENIED');
    assert.equal(rows[0].denyReason, 'spam application, no effort');
    assert.equal(channel.name, 'denied-applicant');
    assert.ok(state.dms.some((d) => /spam application/.test(String(d))));
    assert.equal(state.panelEdits.length, 1);
});

test('staff panel command is gated to admins/mods/owner', async () => {
    const { guild, state } = makeGuild();
    const sentToChannel = [];
    const mk = (member) => {
        const edits = [];
        const interaction = {
            guild,
            user: { id: 'someone-1', tag: 'someone-1#1' },
            member,
            client: guild.client,
            channel: { send: async (p) => { sentToChannel.push(p); } },
            deferred: false,
            deferReply: async () => { interaction.deferred = true; },
            editReply: async (p) => { edits.push(p); },
            reply: async (p) => { edits.push(p); },
        };
        return { interaction, edits };
    };

    const denied = mk(memberWith([]));
    await staff.handleStaffPanelCommand(denied.interaction);
    assert.equal(sentToChannel.length, 0);
    assert.match(denied.edits[0].content, /Only admins, mods, staff/);

    const allowed = mk(memberWith([], true));
    await staff.handleStaffPanelCommand(allowed.interaction);
    assert.equal(sentToChannel.length, 1);
    assert.match(sentToChannel[0].embeds[0].data.title, /Staff Applications/);
    assert.equal(state.creates.length, 0);
});
