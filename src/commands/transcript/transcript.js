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
        if (prisma.guildConfig?.findUnique) return await prisma.guildConfig.findUnique({ where: { id: guildId } });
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

function statusText(config) {
    const htmlOn = config?.transcriptHtmlEnabled !== false;
    const logChannel = config?.logChannelId ? `<#${config.logChannelId}>` : 'Not set (no transcripts are posted)';
    return `📄 **HTML transcripts:** ${htmlOn ? 'ON (HTML + TXT)' : 'OFF (TXT only)'}\n📄 **TXT transcripts:** ${config?.logChannelId ? 'ON' : 'OFF — no log channel set'}\n📄 **Log channel:** ${logChannel}`;
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('transcript')
        .setDescription('Control transcript files posted to the log channel')
        .addSubcommand((sub) => sub
            .setName('status')
            .setDescription('Show HTML/TXT transcript settings for this server'))
        .addSubcommand((sub) => sub
            .setName('html')
            .setDescription('Turn HTML transcript posting on/off (mod role + owner)')
            .addBooleanOption((o) => o.setName('enabled').setDescription('true = post HTML+TXT, false = TXT only').setRequired(true))),

    async execute(interaction) {
        if (!interaction.guild) {
            return interaction.reply({ content: '❌ /transcript only works inside a server.', ephemeral: true });
        }

        try { await interaction.deferReply({ ephemeral: true }); } catch (e) { /* already acked */ }
        const sub = interaction.options.getSubcommand();
        let guildConfig = await getGuildConfig(interaction.guild.id);

        if (sub === 'status') {
            return respondFirst(interaction, {
                content: `${statusText(guildConfig)}\nChange HTML with /transcript html enabled:true|false (mod role + server owner). To stop transcripts entirely, set the log channel to None in the setup wizard (bare /setup).`,
                ephemeral: true,
            });
        }

        if (sub !== 'html') {
            return respondFirst(interaction, { content: '❌ Unknown /transcript subcommand. Use status or html.', ephemeral: true });
        }

        if (!isAllowedToToggle(interaction, guildConfig)) {
            return respondFirst(interaction, {
                content: '❌ Only people with the configured mod role or the server owner can change transcript settings. Ask the owner to run bare /setup and pick a mod role if needed.',
                ephemeral: true,
            });
        }

        const enabled = interaction.options.getBoolean('enabled');
        try {
            guildConfig = await prisma.guildConfig.upsert({
                where: { id: interaction.guild.id },
                update: { transcriptHtmlEnabled: enabled },
                create: { id: interaction.guild.id, transcriptHtmlEnabled: enabled },
            });
        } catch (error) {
            console.error('Error toggling HTML transcripts:', String(error?.message || error).slice(0, 300));
            return respondFirst(interaction, { content: '❌ Failed to update HTML transcript setting. Please try again.', ephemeral: true });
        }

        return respondFirst(interaction, {
            content: enabled
                ? '📄 HTML transcripts **ON** — the log channel will receive HTML + TXT transcript files.'
                : '📄 HTML transcripts **OFF** — the log channel will receive TXT transcripts only, no HTML files.',
            ephemeral: true,
        });
    },
};
