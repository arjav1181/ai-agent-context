const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionsBitField } = require('discord.js');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function handleTicketCreate(interaction) {
    const { guild, member } = interaction;
    const channelName = `ticket-${member.user.username.toLowerCase().replace(/[^a-z0-9]/g, '')}`;

    try {
        const existingTicket = await prisma.ticket.findFirst({
            where: {
                guildId: guild.id,
                authorId: member.id,
                status: { in: ['OPEN', 'CLAIMED'] }
            }
        });

        if (existingTicket) {
            return await interaction.reply({
                content: `❌ You already have an open ticket: <#${existingTicket.channelId}>`,
                ephemeral: true
            });
        }

        const guildConfig = await prisma.guildConfig.findUnique({
            where: { id: guild.id }
        });

        const modRoleId = guildConfig ? guildConfig.modRoleId : null;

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
            type: 0,
            permissionOverwrites: permissionOverwrites,
        });

        const ticket = await prisma.ticket.create({
            data: {
                guildId: guild.id,
                channelId: ticketChannel.id,
                authorId: member.id,
                status: 'OPEN'
            }
        });

        const ticketEmbed = new EmbedBuilder()
            .setTitle(`🎫 Support Ticket: ${member.user.tag}`)
            .setDescription('Welcome! Support staff will be with you shortly.\n\nPlease describe your issue in detail. Staff members can use the buttons below to claim or close this ticket.')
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

        await ticketChannel.send({
            content: `${member}, welcome to your support channel!`,
            embeds: [ticketEmbed],
            components: [controlRow]
        });

        await interaction.reply({
            content: `✅ Your ticket channel has been created: ${ticketChannel}`,
            ephemeral: true
        });
    } catch (err) {
        console.error('Error creating ticket channel:', err);
        await interaction.reply({
            content: '❌ Failed to create ticket channel. Please verify bot permissions.',
            ephemeral: true
        });
    }
}

async function handleTicketClaim(interaction) {
    const ticket = await prisma.ticket.findUnique({
        where: { channelId: interaction.channel.id }
    });

    if (!ticket) {
        return interaction.reply({ content: '❌ Ticket not found in database.', ephemeral: true });
    }

    if (ticket.status !== 'OPEN') {
        return interaction.reply({ content: '❌ This ticket has already been claimed or closed.', ephemeral: true });
    }

    const guildConfig = await prisma.guildConfig.findUnique({
        where: { id: interaction.guild.id }
    });

    const isStaff = guildConfig?.modRoleId ? interaction.member.roles.cache.has(guildConfig.modRoleId) : false;
    const isAdmin = interaction.member.permissions?.has('Administrator') || false;

    if (!isStaff && !isAdmin) {
        return interaction.reply({ content: '❌ Only support staff or moderators can claim tickets.', ephemeral: true });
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
        return interaction.reply({ content: '❌ Ticket was already claimed concurrently.', ephemeral: true });
    }

    const embed = EmbedBuilder.from(interaction.message.embeds[0])
        .setColor(0xFEE75C)
        .setFooter({ text: `Claimed by ${interaction.user.tag}` });

    await interaction.update({
        embeds: [embed],
        components: interaction.message.components
    });

    await interaction.followUp({
        content: `🙋‍♂️ **Ticket Claimed:** ${interaction.user} will be handling your ticket.`
    });
}

async function handleTicketClose(interaction) {
    const ticket = await prisma.ticket.findUnique({
        where: { channelId: interaction.channel.id }
    });

    if (!ticket) {
        return interaction.reply({ content: '❌ Ticket not found.', ephemeral: true });
    }

    if (ticket.status === 'CLOSED') {
        return interaction.reply({ content: '❌ This ticket is already closed.', ephemeral: true });
    }

    const guildConfig = await prisma.guildConfig.findUnique({
        where: { id: interaction.guild.id }
    });

    const isStaff = guildConfig?.modRoleId ? interaction.member.roles.cache.has(guildConfig.modRoleId) : false;
    const isAdmin = interaction.member.permissions?.has('Administrator') || false;

    if (!isStaff && !isAdmin) {
        return interaction.reply({ content: '❌ Only support staff or moderators can close tickets.', ephemeral: true });
    }

    await interaction.reply('🔒 **Closing Ticket:** Setting status to CLOSED...');
    
    await prisma.ticket.update({
        where: { id: ticket.id },
        data: { status: 'CLOSED', closedAt: new Date() }
    });

    if (guildConfig?.logChannelId) {
        // logChannelId reference
    }

    await interaction.followUp('🔒 Ticket closed.');
}

module.exports = {
    handleTicketCreate,
    handleTicketClaim,
    handleTicketClose
};
