const { SlashCommandBuilder } = require('discord.js');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

// Ack first (deferReply), then editReply — DB work can exceed Discord's 3s window.
async function respondFirst(interaction, payload) {
    if (interaction.deferred || interaction.replied) {
        const { ephemeral, ...rest } = payload;
        return interaction.editReply(rest);
    }
    return interaction.reply(payload);
}

async function getGuildConfig(guildId) {
    try {
        if (prisma.guildConfig?.findUnique) {
            return await prisma.guildConfig.findUnique({ where: { id: guildId } });
        }
    } catch (e) { /* defaults */ }
    return null;
}

function isAllowedToToggle(interaction, guildConfig) {
    if (interaction.guild.ownerId && interaction.guild.ownerId === interaction.user.id) return true;
    return Boolean(
        guildConfig?.modRoleId &&
        interaction.member?.roles?.cache?.has?.(guildConfig.modRoleId),
    );
}

function statusText(enabled) {
    return enabled
        ? 'ON — the fun friend may occasionally use mild slang/swear (sometimes only, max one per reply; never heavy abuse).'
        : 'OFF — the fun friend will stay clean: no slang/swear words in this server.';
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('swear')
        .setDescription('Toggle occasional slang/swear in the fun AI friend (mod role + owner)')
        .addSubcommand((sub) => sub
            .setName('status')
            .setDescription('Show the current swear/slang setting for this server'))
        .addSubcommand((sub) => sub
            .setName('on')
            .setDescription('Allow occasional mild slang/swear in the fun AI (mod role + owner)'))
        .addSubcommand((sub) => sub
            .setName('off')
            .setDescription('Disallow all slang/swear in the fun AI (mod role + owner)')),

    async execute(interaction) {
        if (!interaction.guild) {
            return respondFirst(interaction, { content: '❌ /swear only works inside a server.', ephemeral: true });
        }

        try { await interaction.deferReply({ ephemeral: true }); } catch (e) { /* already acked */ }
        const sub = interaction.options.getSubcommand();
        let guildConfig = await getGuildConfig(interaction.guild.id);
        const currentlyEnabled = guildConfig?.funSwearEnabled !== false;

        if (sub === 'status') {
            return respondFirst(interaction, {
                content: `🔤 Swear/slang setting for this server: **${currentlyEnabled ? 'ON' : 'OFF'}**\n${statusText(currentlyEnabled)}\nChange it with /swear on or /swear off (mod role + server owner only). Personal anger cooldowns may also temporarily keep the friend clean.`,
                ephemeral: true,
            });
        }

        if (sub !== 'on' && sub !== 'off') {
            return respondFirst(interaction, { content: '❌ Unknown /swear subcommand. Use status, on, or off.', ephemeral: true });
        }

        if (!isAllowedToToggle(interaction, guildConfig)) {
            return respondFirst(interaction, {
                content: '❌ Only people with the configured mod role or the server owner can change this setting. Ask the owner to run /setup mod_role:<role> first if needed.',
                ephemeral: true,
            });
        }

        const enabled = sub === 'on';
        try {
            guildConfig = await prisma.guildConfig.upsert({
                where: { id: interaction.guild.id },
                update: { funSwearEnabled: enabled },
                create: { id: interaction.guild.id, funSwearEnabled: enabled },
            });
        } catch (error) {
            console.error('Error toggling swear setting:', error);
            return respondFirst(interaction, { content: '❌ Failed to update the swear setting. Please try again.', ephemeral: true });
        }

        const nowEnabled = guildConfig?.funSwearEnabled !== false;
        return respondFirst(interaction, {
            content: `🔤 Swear/slang is now **${nowEnabled ? 'ON' : 'OFF'}** for this server.\n${statusText(nowEnabled)}`,
            ephemeral: true,
        });
    },
};
