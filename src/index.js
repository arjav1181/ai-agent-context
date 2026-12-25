const { Client, GatewayIntentBits, Partials, ActionRowBuilder, EmbedBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, SlashCommandBuilder, REST, Routes } = require('discord.js');
const { handleTicketCreate, handleTicketClaim, handleTicketClose, handleTicketCloseOutcome, touchTicketActivity, runInactiveTicketSweep, TICKET_TYPE_OPTIONS } = require('./ticketManager');
const { handleModAI, handleFunAI, handleBotMentionMessage } = require('./aiHandler');
const { handleAgentChannelMessage, handleAgentConfirmation } = require('./services/ai/agent');
const { handleStaffPanelCommand, handleApplyButton, handleStaffApplicationSubmit, handleStaffReviewButton, handleStaffDenySubmit } = require('./staffApplications');
const setupCommand = require('./commands/ticketing/setup');
const moderateCommand = require('./commands/moderation/moderate');
const swearCommand = require('./commands/fun/swear');
const transcriptCommand = require('./commands/transcript/transcript');
const leaderboardCommand = require('./commands/fun/leaderboard');
const { startHealthServer } = require('./utils/healthServer');
const { getAllowedGuildIds, isGuildAllowed } = require('./utils/allowlist');
require('dotenv').config();

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildPresences,
    ],
    partials: [Partials.Message, Partials.Channel, Partials.Reaction],
});

// Requirement 3: Add input validation (.setMaxLength(500)) to all slash command string options
const commands = [
    new SlashCommandBuilder()
        .setName('ticket-panel')
        .setDescription('Deploy the support ticketing panel in this channel.')
        .toJSON(),
    new SlashCommandBuilder()
        .setName('mod-ai')
        .setDescription('Moderator AI agent (mod role + owner only): triage, summaries, drafts.')
        .addStringOption(option =>
            option.setName('prompt')
                .setDescription('The question or task for the AI moderator agent')
                .setRequired(true)
                .setMaxLength(500))
        .toJSON(),
    new SlashCommandBuilder()
        .setName('fun-ai')
        .setDescription('Chat or play a mini-game with the member fun AI companion!')
        .addStringOption(option =>
            option.setName('message')
                .setDescription('Say something or start a game')
                .setRequired(true)
                .setMaxLength(500))
        .toJSON(),
    setupCommand.data.toJSON(),
    moderateCommand.data.toJSON(),
    swearCommand.data.toJSON(),
    transcriptCommand.data.toJSON(),
    leaderboardCommand.data.toJSON(),
    new SlashCommandBuilder()
        .setName('staff-panel')
        .setDescription('Deploy the staff application panel in this channel (admins/mods).')
        .toJSON(),
];

client.once('ready', async () => {
    console.log(`🚀 Bot is live as ${client.user.tag}!`);
    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
    try {
        console.log('Registering slash commands...');
        await rest.put(
            Routes.applicationCommands(client.user.id),
            { body: commands },
        );
        console.log('Successfully registered all slash commands globally!');
        // Local testing: guild commands appear instantly (global ones can lag in a guild).
        if (process.env.DISCORD_TEST_GUILD_ID) {
            await rest.put(
                Routes.applicationGuildCommands(client.user.id, process.env.DISCORD_TEST_GUILD_ID),
                { body: commands },
            );
            console.log('Successfully registered guild commands for instant testing in test guild!');
        }
    } catch (error) {
        console.error('Failed to register slash commands:', error.message || error);
    }

    // Private-bot allowlist: leave unauthorized guilds; auto-setup allowed guilds that have no config yet.
    try {
        const allowedIds = getAllowedGuildIds();
        for (const guild of client.guilds.cache.values()) {
            if (allowedIds.length && !allowedIds.includes(guild.id)) {
                console.log(`[allowlist] leaving unauthorized guild ${guild.name} (${guild.id})`);
                await guild.leave().catch(() => {});
                continue;
            }
            if (allowedIds.includes(guild.id)) {
                await setupCommand.ensureInteractiveSetup(guild).catch(() => null);
            }
        }
    } catch (error) {
        console.error('[allowlist] guild sync failed:', String(error?.message || error).slice(0, 200));
    }
});

client.on('guildCreate', async (guild) => {
    try {
        const allowedIds = getAllowedGuildIds();
        if (allowedIds.length && !allowedIds.includes(guild.id)) {
            console.log(`[allowlist] leaving unauthorized guild ${guild.name} (${guild.id})`);
            await guild.leave().catch(() => {});
            return;
        }
        if (allowedIds.includes(guild.id)) {
            await setupCommand.ensureInteractiveSetup(guild);
        }
    } catch (error) {
        console.error('[allowlist] guildCreate handling failed:', String(error?.message || error).slice(0, 200));
    }
});

client.on('interactionCreate', async interaction => {
    try {
        const interactionLabel = interaction.commandName || interaction.customId || interaction.type;
        console.log(`[interaction] ${interactionLabel} by ${interaction.user?.id} in guild ${interaction.guildId || 'DM'}`);
        if (interaction.guildId && !isGuildAllowed(interaction.guildId)) {
            try {
                await interaction.reply({ content: '🔒 Ogganger is private — it only works in servers allowed by its owner.', ephemeral: true });
            } catch (e) { /* already acked/expired */ }
            return;
        }
        // discord.js 14.29 renamed isStringSelect() -> isStringSelectMenu(); support both.
        const isStringSelectInteraction = (typeof interaction.isStringSelectMenu === 'function' && interaction.isStringSelectMenu())
            || (typeof interaction.isStringSelect === 'function' && interaction.isStringSelect());
        if (interaction.isChatInputCommand()) {
            if (interaction.commandName === 'ticket-panel') {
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

                const row = new ActionRowBuilder().addComponents(select);

                await interaction.reply({ content: '✅ Ticket panel successfully deployed!', ephemeral: true });
                await interaction.channel.send({ embeds: [embed], components: [row] });
            } else if (interaction.commandName === 'mod-ai') {
                await handleModAI(interaction);
            } else if (interaction.commandName === 'fun-ai') {
                await handleFunAI(interaction);
            } else if (interaction.commandName === 'setup') {
                await setupCommand.execute(interaction);
            } else if (interaction.commandName === 'moderate') {
                await moderateCommand.execute(interaction);
            } else if (interaction.commandName === 'swear') {
                await swearCommand.execute(interaction);
            } else if (interaction.commandName === 'transcript') {
                await transcriptCommand.execute(interaction);
            } else if (interaction.commandName === 'staff-panel') {
                await handleStaffPanelCommand(interaction);
            } else if (interaction.commandName === 'leaderboard') {
                await leaderboardCommand.execute(interaction);
            }
        } else if (isStringSelectInteraction) {
            if (String(interaction.customId).startsWith('setup_')) {
                await setupCommand.handleSetupSelect(interaction);
            } else if (interaction.customId === 'ticket_type_select') {
                await handleTicketCreate(interaction);
            }
        } else if (typeof interaction.isModalSubmit === 'function' && interaction.isModalSubmit()) {
            if (interaction.customId === 'staff_apply_modal') {
                await handleStaffApplicationSubmit(interaction);
            } else if (interaction.customId === 'staff_deny_modal') {
                await handleStaffDenySubmit(interaction);
            }
        } else if (interaction.isButton()) {
            if (interaction.customId === 'apply_staff') {
                await handleApplyButton(interaction);
            } else if (interaction.customId === 'staff_review_accept' || interaction.customId === 'staff_review_deny') {
                await handleStaffReviewButton(interaction);
            } else if (String(interaction.customId).startsWith('modtool_')) {
                await handleAgentConfirmation(interaction);
            } else if (interaction.customId === 'setup_agent_here') {
                await setupCommand.handleSetupAgentHere(interaction);
            } else if (interaction.customId === 'setup_ttt_here') {
                await setupCommand.handleSetupTicTacToeHere(interaction);
            } else if (interaction.customId === 'setup_transcript_html_toggle') {
                await setupCommand.handleSetupTranscriptToggle(interaction);
            } else if (interaction.customId === 'setup_finish') {
                await setupCommand.handleSetupFinish(interaction);
            } else if (interaction.customId === 'open_ticket') {
                await handleTicketCreate(interaction);
            } else if (interaction.customId === 'claim_ticket') {
                await handleTicketClaim(interaction);
            } else if (interaction.customId === 'close_ticket') {
                await handleTicketClose(interaction);
            } else if (String(interaction.customId).startsWith('close_outcome_')) {
                await handleTicketCloseOutcome(interaction);
            }
        }
    } catch (error) {
        console.error('Interaction handler failed:', error);
        try {
            if (interaction.replied || interaction.deferred) {
                await interaction.followUp?.({ content: '❌ Something went wrong handling that action.', ephemeral: true });
            } else if (typeof interaction.reply === 'function') {
                await interaction.reply({ content: '❌ Something went wrong handling that action.', ephemeral: true });
            }
        } catch (e) { /* last resort: log only */ }
    }
});

// Friend mode: jump into the conversation only when mentioned (or replied to).
// Plus throttled activity touch so inactivity automation reflects real conversations.
const lastTouchByChannel = new Map();
client.on('messageCreate', async (message) => {
    try {
        if (!message.guild || message.author?.bot) return;
        if (!isGuildAllowed(message.guild.id)) return;
        try {
            const handledAgent = await handleAgentChannelMessage(message);
            if (handledAgent) return;
        } catch (e) {
            console.error('Agent channel handler failed:', String(e?.message || e).slice(0, 250));
        }
        try {
            const handled = await handleBotMentionMessage(message);
            if (handled) {
                console.log(`[mention] friend reply sent by ${message.author.id} in guild ${message.guild.id} channel ${message.channelId}`);
            }
        } catch (e) {
            console.error('Mention handler failed:', e.message);
        }
        const now = Date.now();
        const last = lastTouchByChannel.get(message.channelId) || 0;
        if (now - last < 5 * 60 * 1000) return;
        lastTouchByChannel.set(message.channelId, now);
        await touchTicketActivity(message.channelId);
    } catch (e) { /* best-effort */ }
});

// Optional inactivity auto-close: set TICKET_AUTO_CLOSE_DAYS=7 (0/empty disables).
const autoCloseDays = Number(process.env.TICKET_AUTO_CLOSE_DAYS || 0);
if (Number.isFinite(autoCloseDays) && autoCloseDays > 0) {
    const sweepTimer = setInterval(() => {
        runInactiveTicketSweep(client, { inactiveDays: autoCloseDays }).catch((e) => console.error('Inactive sweep failed:', e.message));
    }, 6 * 60 * 60 * 1000);
    sweepTimer.unref?.();
}

// Start lightweight health server for Render & Cloudflare keep-alive
const healthServer = startHealthServer({ isReady: () => client.isReady() });

const shutdown = () => {
    console.log('Shutting down gracefully...');
    try {
        healthServer.close();
    } catch (e) {}
    try {
        client.destroy();
    } catch (e) {}
    process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (process.env.DISCORD_TOKEN) {
    client.login(process.env.DISCORD_TOKEN).catch(console.error);
} else {
    console.log('⚠️ DISCORD_TOKEN is missing in .env file. Please populate .env to start the client.');
}
