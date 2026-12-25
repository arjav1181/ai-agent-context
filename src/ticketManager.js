const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionsBitField, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } = require('discord.js');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

// Discord interactions must be acknowledged within ~3s. Ticket handlers do
// several DB queries + channel creation first, so ack immediately with
// deferUpdate(), then use followUp() for the result (respond() picks for us).
async function deferUpdateAck(interaction) {
    try {
        if (typeof interaction.deferUpdate === 'function' && !interaction.deferred && !interaction.replied) {
            await interaction.deferUpdate();
        }
    } catch (e) { /* ack is best-effort; handlers still try to respond */ }
}

async function respond(interaction, payload) {
    if (interaction.deferred || interaction.replied) return interaction.followUp(payload);
    return interaction.reply(payload);
}

const TICKET_TYPES = {
    GENERAL: { label: 'General Support', emoji: '🎫', description: 'Help with anything on the server' },
    REPORT: { label: 'Report a Member', emoji: '🚨', description: 'Report a rule-breaking member' },
    BILLING: { label: 'Billing', emoji: '💳', description: 'Payments, boosts and subscriptions' },
    APPEAL: { label: 'Appeal', emoji: '⚖️', description: 'Appeal a punishment or decision' },
};

const TICKET_TYPE_OPTIONS = Object.entries(TICKET_TYPES).map(([value, t]) => ({
    label: t.label,
    value,
    description: t.description,
    emoji: t.emoji,
}));

function normalizeTicketType(value) {
    const key = String(value || 'GENERAL').toUpperCase();
    return Object.prototype.hasOwnProperty.call(TICKET_TYPES, key) ? key : 'GENERAL';
}

async function getGuildConfig(guildId) {
    try {
        if (prisma.guildConfig?.findUnique) {
            return await prisma.guildConfig.findUnique({ where: { id: guildId } });
        }
    } catch (e) { /* fall through to defaults */ }
    return null;
}

async function getTicketTypeConfig(guildId, typeKey) {
    try {
        if (prisma.ticketTypeConfig?.findUnique) {
            return await prisma.ticketTypeConfig.findUnique({
                where: { guildId_typeKey: { guildId, typeKey } },
            });
        }
    } catch (e) { /* optional per-type routing */ }
    return null;
}

function isStaffOrAdmin(interaction, guildConfig) {
    const isStaff = guildConfig?.modRoleId
        ? interaction.member?.roles?.cache?.has?.(guildConfig.modRoleId)
        : false;
    const isAdmin = interaction.member?.permissions?.has?.('Administrator') || false;
    return { isStaff: Boolean(isStaff), isAdmin: Boolean(isAdmin), allowed: Boolean(isStaff || isAdmin) };
}

async function handleTicketCreate(interaction, requestedType) {
    console.log(`[ticket:create] received user=${interaction.user?.id} guild=${interaction.guild?.id} custom=${interaction.customId || ''} value=${interaction.values?.[0] || requestedType || ''}`);
    await deferUpdateAck(interaction);
    const { guild, member } = interaction;
    const typeKey = normalizeTicketType(
        requestedType || interaction.values?.[0] || interaction.customId || 'GENERAL'
    );
    const typeInfo = TICKET_TYPES[typeKey];
    const safeUsername = member.user.username.toLowerCase().replace(/[^a-z0-9]/g, '') || 'user';
    const channelName = `ticket-${typeKey.toLowerCase()}-${safeUsername}`.slice(0, 100);
    console.log(`[ticket:create] start user=${member.id} guild=${guild.id} type=${typeKey} deferred=${Boolean(interaction.deferred)}`);

    try {
        const existingTicket = await prisma.ticket.findFirst({
            where: {
                guildId: guild.id,
                authorId: member.id,
                status: { in: ['OPEN', 'CLAIMED'] }
            }
        });

        if (existingTicket) {
            return await respond(interaction, {
                content: `❌ You already have an open ticket: <#${existingTicket.channelId}>`,
                ephemeral: true
            });
        }

        const guildConfig = await getGuildConfig(guild.id);
        const typeConfig = await getTicketTypeConfig(guild.id, typeKey);

        const modRoleId = typeConfig?.modRoleId || guildConfig?.modRoleId || null;
        const categoryId = typeConfig?.categoryId || guildConfig?.ticketCategoryId || null;

        // A configured "category" that is actually a text/voice channel cannot be a parent — ignore it.
        let parentId = categoryId;
        if (categoryId) {
            try {
                const categoryChannel = guild.channels.cache?.get?.(categoryId)
                    || (typeof guild.channels.fetch === 'function' ? await guild.channels.fetch(categoryId).catch(() => null) : null);
                if (categoryChannel && categoryChannel.type !== 4) { // 4 = GuildCategory
                    console.log(`[ticket:create] configured parent ${categoryId} is not a category channel (type=${categoryChannel.type}); ignoring it`);
                    parentId = null;
                }
            } catch (e) { /* keep configured parent if type cannot be determined */ }
        }
        console.log(`[ticket:create] config loaded category=${parentId || 'none'} modRole=${modRoleId || 'none'}`);

        const permissionOverwrites = [
            {
                id: guild.id,
                deny: [PermissionsBitField.Flags.ViewChannel],
            },
            {
                id: member.id,
                allow: [
                    PermissionsBitField.Flags.ViewChannel,
                    PermissionsBitField.Flags.SendMessages,
                    PermissionsBitField.Flags.ReadMessageHistory,
                    PermissionsBitField.Flags.AttachFiles
                ],
            },
            {
                id: interaction.client.user.id,
                allow: [
                    PermissionsBitField.Flags.ViewChannel,
                    PermissionsBitField.Flags.SendMessages,
                    PermissionsBitField.Flags.ManageChannels,
                    PermissionsBitField.Flags.ReadMessageHistory
                ],
            }
        ];

        if (modRoleId) {
            permissionOverwrites.push({
                id: modRoleId,
                allow: [
                    PermissionsBitField.Flags.ViewChannel,
                    PermissionsBitField.Flags.SendMessages,
                    PermissionsBitField.Flags.ReadMessageHistory,
                    PermissionsBitField.Flags.AttachFiles
                ]
            });
        }

        const ticketChannel = await guild.channels.create({
            name: channelName,
            type: 0, // GuildText
            ...(parentId ? { parent: parentId } : {}),
            permissionOverwrites: permissionOverwrites,
        });
        console.log(`[ticket:create] channel created id=${ticketChannel.id}`);

        const ticket = await prisma.ticket.create({
            data: {
                guildId: guild.id,
                channelId: ticketChannel.id,
                authorId: member.id,
                ticketType: typeKey,
                status: 'OPEN'
            }
        });
        console.log(`[ticket:create] ticket saved id=${ticket.id}`);

        const ticketEmbed = new EmbedBuilder()
            .setTitle(`${typeInfo.emoji} ${typeInfo.label}: ${member.user.tag}`)
            .setDescription('Welcome! Support staff will be with you shortly.\n\nPlease describe your issue in detail. Staff members can use the buttons below to claim or close this ticket. The ticket creator can also close their own ticket.')
            .setColor(0x00FFCC)
            .setTimestamp();

        const controlRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('claim_ticket')
                .setLabel('Claim Ticket')
                .setStyle(ButtonStyle.Success)
                .setEmoji('🙋‍♂️'),
            new ButtonBuilder()
                .setCustomId('close_ticket')
                .setLabel('Close Ticket')
                .setStyle(ButtonStyle.Danger)
                .setEmoji('🔒')
        );

        const ping = modRoleId ? ` <@&${modRoleId}>` : '';
        await ticketChannel.send({
            content: `${member}, welcome to your support channel!${ping}`,
            embeds: [ticketEmbed],
            components: [controlRow],
            allowedMentions: modRoleId ? { users: [member.id], roles: [modRoleId] } : { users: [member.id] },
        });

        await respond(interaction, {
            content: `✅ Your ticket channel has been created: ${ticketChannel}`,
            ephemeral: true
        });
        return ticket;
    } catch (err) {
        console.error('Error creating ticket channel:', String(err?.message || err).slice(0, 300));
        await respond(interaction, {
            content: '❌ Failed to create ticket channel. Please verify bot permissions.',
            ephemeral: true
        });
    }
}

async function handleTicketClaim(interaction) {
    await deferUpdateAck(interaction);
    const ticket = await prisma.ticket.findUnique({
        where: { channelId: interaction.channel.id }
    });

    if (!ticket) {
        return respond(interaction, { content: '❌ Ticket not found in database.', ephemeral: true });
    }

    if (ticket.status !== 'OPEN') {
        return respond(interaction, { content: '❌ This ticket has already been claimed or closed.', ephemeral: true });
    }

    const guildConfig = await getGuildConfig(interaction.guild.id);
    const { allowed } = isStaffOrAdmin(interaction, guildConfig);

    if (!allowed) {
        return respond(interaction, { content: '❌ Only support staff or moderators can claim tickets.', ephemeral: true });
    }

    const updateResult = await prisma.ticket.updateMany({
        where: {
            id: ticket.id,
            status: 'OPEN'
        },
        data: {
            status: 'CLAIMED',
            claimedBy: interaction.user.id
        }
    });

    if (updateResult.count === 0) {
        return respond(interaction, { content: '❌ Ticket was already claimed concurrently.', ephemeral: true });
    }

    const firstEmbed = interaction.message?.embeds?.[0];
    const embed = firstEmbed
        ? EmbedBuilder.from(firstEmbed).setColor(0xFEE75C).setFooter({ text: `Claimed by ${interaction.user.tag}` })
        : new EmbedBuilder().setTitle('🎫 Support Ticket').setColor(0xFEE75C).setFooter({ text: `Claimed by ${interaction.user.tag}` });

    await interaction.update({
        embeds: [embed],
        components: interaction.message.components
    });

    await interaction.followUp({
        content: `🙋‍♂️ **Ticket Claimed:** ${interaction.user} will be handling your ticket.`
    });
}

async function sendTranscriptIfConfigured(interaction, ticket, guildConfig) {
    if (!guildConfig?.logChannelId) return false;
    try {
        const { logTicketTranscript } = require('./utils/transcriptLogger');
        await logTicketTranscript(interaction.channel, ticket, guildConfig);
        return true;
    } catch (e) {
        console.error('Transcript logging failed:', e.message);
        return false;
    }
}

async function handleTicketClose(interaction) {
    await deferUpdateAck(interaction);
    const ticket = await prisma.ticket.findUnique({
        where: { channelId: interaction.channel.id }
    });

    if (!ticket) {
        return respond(interaction, { content: '❌ Ticket not found.', ephemeral: true });
    }

    if (ticket.status === 'CLOSED') {
        return respond(interaction, { content: '❌ This ticket is already closed.', ephemeral: true });
    }

    const guildConfig = await getGuildConfig(interaction.guild.id);
    const { allowed: isStaffOrAdminUser } = isStaffOrAdmin(interaction, guildConfig);
    const isCreator = ticket.authorId === interaction.user.id;

    if (!isStaffOrAdminUser && !isCreator) {
        return respond(interaction, { content: '❌ Only support staff, moderators, or the ticket creator can close this ticket.', ephemeral: true });
    }

    const closedAt = new Date();
    const updateResult = await prisma.ticket.updateMany({
        where: { id: ticket.id, status: { in: ['OPEN', 'CLAIMED'] } },
        data: { status: 'CLOSED', closedAt },
    });

    if (!updateResult || updateResult.count === 0) {
        return respond(interaction, { content: '❌ This ticket is already closed.', ephemeral: true });
    }

    const closedTicket = { ...ticket, status: 'CLOSED', closedAt };
    const transcriptSent = await sendTranscriptIfConfigured(interaction, closedTicket, guildConfig);

    const outcomeRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('close_outcome_delete').setLabel('Delete Channel').setStyle(ButtonStyle.Danger).setEmoji('🗑️'),
        new ButtonBuilder().setCustomId('close_outcome_lock').setLabel('Lock & Rename').setStyle(ButtonStyle.Secondary).setEmoji('🔒'),
        new ButtonBuilder().setCustomId('close_outcome_archive').setLabel('Archive').setStyle(ButtonStyle.Primary).setEmoji('🗄️'),
    );

    await respond(interaction, {
        content: `🔒 **Ticket closed.**${transcriptSent ? ' Transcript sent to the log channel.' : ''}\nStaff: choose what happens to this channel below. Delete/Archive are staff-only.`,
        components: [outcomeRow],
    });
    return closedTicket;
}

async function handleTicketCloseOutcome(interaction) {
    await deferUpdateAck(interaction);
    const action = String(interaction.customId || '').replace('close_outcome_', '').toUpperCase(); // DELETE | LOCK | ARCHIVE
    const ticket = await prisma.ticket.findUnique({ where: { channelId: interaction.channel.id } }).catch(() => null);
    const guildConfig = ticket ? await getGuildConfig(interaction.guild.id) : null;
    const { allowed: isStaffOrAdminUser } = guildConfig !== null || ticket
        ? isStaffOrAdmin(interaction, guildConfig || {})
        : { allowed: false };

    const deny = (msg) => respond(interaction, { content: msg, ephemeral: true });

    if (!ticket) return deny('❌ Ticket not found in database.');
    if (action === 'DELETE' || action === 'ARCHIVE') {
        if (!isStaffOrAdminUser) {
            return deny('❌ Only support staff or moderators can delete or archive tickets.');
        }
    } else if (action !== 'LOCK') {
        return deny('❌ Unknown close outcome.');
    }

    const channel = interaction.channel;
    try {
        if (action === 'DELETE') {
            if (typeof interaction.update === 'function') {
                await interaction.update({ content: '🗑️ Deleting ticket channel…', components: [], embeds: [] }).catch(() => {});
            }
            if (typeof channel.delete === 'function') await channel.delete();
            return;
        }

        if (action === 'LOCK') {
            try {
                if (ticket.authorId && typeof channel.permissionOverwrites?.edit === 'function') {
                    await channel.permissionOverwrites.edit(ticket.authorId, { SendMessages: false });
                }
            } catch (e) { /* rename is best-effort too */ }
            if (typeof channel.setName === 'function') {
                const base = String(channel.name || 'ticket').replace(/^closed-/, '');
                await channel.setName(`closed-${base}`.slice(0, 100)).catch(() => {});
            }
        }

        if (action === 'ARCHIVE') {
            const categoryId = guildConfig?.archiveCategoryId || guildConfig?.ticketCategoryId;
            if (!categoryId) return deny('❌ No archive/category channel configured. Run /setup archive_category first.');
            if (typeof channel.setParent === 'function') {
                await channel.setParent(categoryId, { lockPermissions: true });
            }
        }

        try {
            if (prisma.ticket.updateMany) {
                await prisma.ticket.updateMany({
                    where: { id: ticket.id },
                    data: { closeOutcome: action },
                });
            }
        } catch (e) { /* outcome persistence is best-effort */ }

        if (typeof interaction.update === 'function') {
            await interaction.update({ content: `✅ Ticket outcome applied: **${action}**.`, components: [], embeds: [] });
        } else {
            await respond(interaction, { content: `✅ Ticket outcome applied: **${action}**.`, ephemeral: true });
        }
    } catch (e) {
        console.error('Close outcome failed:', e);
        return deny('❌ Failed to apply that outcome. Check bot permissions.');
    }
}

/** Touch updatedAt (throttled by caller) so inactivity sweeps reflect real activity. */
async function touchTicketActivity(channelId) {
    try {
        if (prisma.ticket?.updateMany) {
            await prisma.ticket.updateMany({
                where: { channelId, status: { in: ['OPEN', 'CLAIMED'] } },
                data: { updatedAt: new Date() },
            });
        }
    } catch (e) { /* activity touch is best-effort */ }
}

/** Auto-close tickets inactive for longer than inactiveDays. Called on an interval from src/index.js. */
async function runInactiveTicketSweep(client, { inactiveDays = 7 } = {}) {
    const days = Number(inactiveDays);
    if (!Number.isFinite(days) || days <= 0) return [];
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    let stale = [];
    try {
        stale = await prisma.ticket.findMany({
            where: { status: { in: ['OPEN', 'CLAIMED'] }, updatedAt: { lt: cutoff } },
        });
    } catch (e) {
        console.error('Inactive ticket sweep query failed:', e.message);
        return [];
    }

    const closed = [];
    for (const ticket of stale) {
        try {
            const guild = client.guilds.cache.get(ticket.guildId) || await client.guilds.fetch(ticket.guildId).catch(() => null);
            const channel = guild?.channels.cache.get(ticket.channelId) || await guild?.channels.fetch(ticket.channelId).catch(() => null);
            if (!channel) continue;
            const guildConfig = await getGuildConfig(ticket.guildId);
            await channel.send(`⏰ Auto-closing this ticket after ${days} day(s) of inactivity.`).catch(() => {});
            await sendTranscriptIfConfigured({ channel }, { ...ticket, status: 'CLOSED' }, guildConfig).catch(() => false);
            await prisma.ticket.updateMany({
                where: { id: ticket.id, status: { in: ['OPEN', 'CLAIMED'] } },
                data: { status: 'CLOSED', closedAt: new Date(), closeOutcome: 'AUTO_INACTIVE' },
            });
            if (typeof channel.setName === 'function') {
                await channel.setName(`closed-${String(channel.name || 'ticket').replace(/^closed-/, '')}`.slice(0, 100)).catch(() => {});
            }
            closed.push(ticket.id);
        } catch (e) {
            console.error('Inactive ticket sweep item failed:', e.message);
        }
    }
    return closed;
}

// --- Agent tool cores (used by the mod AI agent; interaction-free) ---
async function claimTicketByActor({ guildId, channelId, actorUserId, actorMember }) {
    const ticket = await prisma.ticket.findUnique({ where: { channelId } });
    if (!ticket || ticket.guildId !== guildId) {
        return { ok: false, code: 'NOT_FOUND', message: 'No ticket found for this channel in the database.' };
    }
    if (ticket.status !== 'OPEN') {
        return { ok: false, code: 'NOT_OPEN', message: `Ticket is already ${ticket.status.toLowerCase()}${ticket.claimedBy ? ` (claimed by <@${ticket.claimedBy}>)` : ''}.` };
    }
    const guildConfig = await getGuildConfig(guildId);
    const { allowed } = isStaffOrAdmin({ member: actorMember }, guildConfig || {});
    if (!allowed) {
        return { ok: false, code: 'FORBIDDEN', message: 'Only support staff or moderators can claim tickets.' };
    }
    const updateResult = await prisma.ticket.updateMany({
        where: { id: ticket.id, status: 'OPEN' },
        data: { status: 'CLAIMED', claimedBy: actorUserId },
    });
    if (!updateResult || updateResult.count === 0) {
        return { ok: false, code: 'RACE', message: 'Ticket was already claimed concurrently.' };
    }
    return { ok: true, code: 'CLAIMED', message: `Ticket claimed by <@${actorUserId}>.`, ticket: { ...ticket, status: 'CLAIMED', claimedBy: actorUserId } };
}

async function closeTicketByActor({ guildId, channelId, actorUserId, actorMember, channel }) {
    const ticket = await prisma.ticket.findUnique({ where: { channelId } });
    if (!ticket || ticket.guildId !== guildId) {
        return { ok: false, code: 'NOT_FOUND', message: 'No ticket found for this channel in the database.' };
    }
    if (ticket.status === 'CLOSED') {
        return { ok: false, code: 'ALREADY_CLOSED', message: 'This ticket is already closed.' };
    }
    const guildConfig = await getGuildConfig(guildId);
    const { allowed: isStaffOrAdminUser } = isStaffOrAdmin({ member: actorMember }, guildConfig || {});
    if (!isStaffOrAdminUser && ticket.authorId !== actorUserId) {
        return { ok: false, code: 'FORBIDDEN', message: 'Only support staff, moderators, or the ticket creator can close this ticket.' };
    }
    const closedAt = new Date();
    const updateResult = await prisma.ticket.updateMany({
        where: { id: ticket.id, status: { in: ['OPEN', 'CLAIMED'] } },
        data: { status: 'CLOSED', closedAt },
    });
    if (!updateResult || updateResult.count === 0) {
        return { ok: false, code: 'ALREADY_CLOSED', message: 'This ticket is already closed.' };
    }
    const closedTicket = { ...ticket, status: 'CLOSED', closedAt };
    let transcriptSent = false;
    if (channel) {
        transcriptSent = await sendTranscriptIfConfigured({ channel }, closedTicket, guildConfig).catch(() => false);
    }
    if (channel && typeof channel.send === 'function') {
        try {
            const outcomeRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('close_outcome_delete').setLabel('Delete Channel').setStyle(ButtonStyle.Danger).setEmoji('🗑️'),
                new ButtonBuilder().setCustomId('close_outcome_lock').setLabel('Lock & Rename').setStyle(ButtonStyle.Secondary).setEmoji('🔒'),
                new ButtonBuilder().setCustomId('close_outcome_archive').setLabel('Archive').setStyle(ButtonStyle.Primary).setEmoji('🗄️'),
            );
            await channel.send({
                content: `🔒 **Ticket closed.**${transcriptSent ? ' Transcript sent to the log channel.' : ''}\nStaff: choose what happens to this channel below. Delete/Archive are staff-only.`,
                components: [outcomeRow],
                allowedMentions: { parse: [] },
            });
        } catch (e) { /* outcome post is best-effort; ticket is already closed */ }
    }
    return { ok: true, code: 'CLOSED', message: `Ticket closed.${transcriptSent ? ' Transcript sent to the log channel.' : ''} Staff can now pick Delete/Lock/Archive from the outcome buttons in the channel.`, ticket: closedTicket, transcriptSent };
}

function buildTicketPanel() {
    const embed = new EmbedBuilder()
        .setTitle('OGGANGER TICKET SUPPORT')
        .setDescription(`Welcome to OGGANGER — a Minecraft YouTuber community 🚀
If you need help, want to collaborate, or have any issues, create a ticket below.

📩 How to Create a Ticket:
Choose a ticket type below and our team will assist you shortly.

---
⚠️ RULES (IMPORTANT)
• Do NOT create tickets for fun or trolling
• Be patient — staff will respond ASAP
• Respect all staff and members
• Explain your issue clearly
• No spam or unnecessary pings

🚫 Ticket for fun = TIMEOUT
---
💡 Use Tickets For:
• Collaboration requests
• Reporting issues/bugs
• Questions related to the server or content
• Support/help

---
🔥 Enjoy your stay and keep grinding Minecraft content! 🔥`)
        .setColor(0x5865F2)
        .setFooter({ text: 'Powered by ogganger' });

    const select = new StringSelectMenuBuilder()
        .setCustomId('ticket_type_select')
        .setPlaceholder('Choose a ticket type…')
        .addOptions(TICKET_TYPE_OPTIONS.map((t) => new StringSelectMenuOptionBuilder()
            .setLabel(t.label)
            .setValue(t.value)
            .setDescription(t.description)
            .setEmoji(t.emoji)));

    return { embeds: [embed], components: [new ActionRowBuilder().addComponents(select)] };
}

module.exports = {
    buildTicketPanel,
    handleTicketCreate,
    handleTicketClaim,
    handleTicketClose,
    handleTicketCloseOutcome,
    touchTicketActivity,
    runInactiveTicketSweep,
    claimTicketByActor,
    closeTicketByActor,
    TICKET_TYPES,
    TICKET_TYPE_OPTIONS,
    normalizeTicketType,
};
