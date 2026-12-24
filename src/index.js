const { Client, GatewayIntentBits, Partials, Collection, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder, REST, Routes } = require('discord.js');
const { handleTicketCreate, handleTicketClaim, handleTicketClose } = require('./ticketManager');
const { handleModAI, handleFunAI } = require('./aiHandler');
const { startHealthServer } = require('./utils/healthServer');
require('dotenv').config();

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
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
        .setDescription('Ask the Moderator AI assistant for help regarding server policies or ticket triage.')
        .addStringOption(option => 
            option.setName('prompt')
                .setDescription('The question or task for the AI moderator')
                .setRequired(true)
                .setMaxLength(500))
        .toJSON(),
    new SlashCommandBuilder()
        .setName('fun-ai')
        .setDescription('Chat or play a mini-game with the member fun AI assistant!')
        .addStringOption(option => 
            option.setName('message')
                .setDescription('Say something or start a game')
                .setRequired(true)
                .setMaxLength(500))
        .toJSON()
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
    } catch (error) {
        console.error('Failed to register slash commands:', error);
    }
});

client.on('interactionCreate', async interaction => {
    if (interaction.isChatInputCommand()) {
        if (interaction.commandName === 'ticket-panel') {
            const embed = new EmbedBuilder()
                .setTitle('🎫 Support Ticketing System')
                .setDescription('Need help? Click the button below to open a private ticket channel with our support staff.')
                .setColor(0x5865F2)
                .setFooter({ text: 'Tickets v2 Style Engine' });

            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('open_ticket')
                    .setLabel('Open Ticket')
                    .setStyle(ButtonStyle.Primary)
                    .setEmoji('📩')
            );

            await interaction.reply({ content: '✅ Ticket panel successfully deployed!', ephemeral: true });
            await interaction.channel.send({ embeds: [embed], components: [row] });
        } else if (interaction.commandName === 'mod-ai') {
            await handleModAI(interaction);
        } else if (interaction.commandName === 'fun-ai') {
            await handleFunAI(interaction);
        }
    } else if (interaction.isButton()) {
        if (interaction.customId === 'open_ticket') {
            await handleTicketCreate(interaction);
        } else if (interaction.customId === 'claim_ticket') {
            await handleTicketClaim(interaction);
        } else if (interaction.customId === 'close_ticket') {
            await handleTicketClose(interaction);
        }
    }
});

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
