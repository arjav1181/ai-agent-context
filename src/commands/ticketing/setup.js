const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

module.exports = {
    data: new SlashCommandBuilder()
        .setName('setup')
        .setDescription('Configure ticketing system settings for this guild')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addChannelOption(option =>
            option.setName('category')
                .setDescription('The category where new tickets should be created')
                .setRequired(false))
        .addChannelOption(option =>
            option.setName('log_channel')
                .setDescription('The channel where ticket transcripts will be sent')
                .setRequired(false))
        .addRoleOption(option =>
            option.setName('mod_role')
                .setDescription('The moderator role that can claim and close tickets')
                .setRequired(false))
        .addStringOption(option =>
            option.setName('prefix')
                .setDescription('Prefix for text commands')
                .setMaxLength(500)
                .setRequired(false)),

    async execute(interaction) {
        if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
            return await interaction.reply({
                content: '❌ You must be an Administrator to use this command.',
                ephemeral: true
            });
        }

        const category = interaction.options.getChannel('category');
        const logChannel = interaction.options.getChannel('log_channel');
        const modRole = interaction.options.getRole('mod_role');
        const prefix = interaction.options.getString('prefix');

        try {
            const dataToUpdate = {};
            if (category) dataToUpdate.ticketCategoryId = category.id;
            if (logChannel) dataToUpdate.logChannelId = logChannel.id;
            if (modRole) dataToUpdate.modRoleId = modRole.id;
            if (prefix) dataToUpdate.prefix = prefix;

            const guildConfig = await prisma.guildConfig.upsert({
                where: { id: interaction.guild.id },
                update: dataToUpdate,
                create: {
                    id: interaction.guild.id,
                    ticketCategoryId: category ? category.id : null,
                    logChannelId: logChannel ? logChannel.id : null,
                    modRoleId: modRole ? modRole.id : null,
                    prefix: prefix || '!'
                }
            });

            return await interaction.reply({
                content: `✅ Successfully updated guild ticketing configuration!\n` +
                    `- **Category:** ${guildConfig.ticketCategoryId ? `<#${guildConfig.ticketCategoryId}>` : 'Not Set'}\n` +
                    `- **Log Channel:** ${guildConfig.logChannelId ? `<#${guildConfig.logChannelId}>` : 'Not Set'}\n` +
                    `- **Mod Role:** ${guildConfig.modRoleId ? `<@&${guildConfig.modRoleId}>` : 'Not Set'}\n` +
                    `- **Prefix:** \`${guildConfig.prefix}\``,
                ephemeral: true
            });
        } catch (error) {
            console.error('Error in /setup command:', error);
            return await interaction.reply({
                content: '❌ Failed to update configuration. Please try again.',
                ephemeral: true
            });
        }
    }
};
