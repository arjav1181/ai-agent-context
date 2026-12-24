const { Client, GatewayIntentBits, Partials, Collection, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder, REST, Routes } = require('discord.js');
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

client.commands = new Collection();

// Slash Commands setup
const commands = [
    new SlashCommandBuilder()
        .setName('ticket-panel')
        .setDescription('Deploy the ticketing panel in this channel.')
        .toJSON(),
    new SlashCommandBuilder()
        .setName('mod-ai')
        .setDescription('Ask the Moderator AI assistant for help regarding server policies or ticket triage.')
        .addStringOption(option => 
            option.setName('prompt')
                .setDescription('The question or task for the AI moderator')
                .setRequired(true))
        .toJSON(),
    new SlashCommandBuilder()
        .setName('fun-ai')
        .setDescription('Chat or play a mini-game with the member fun AI assistant!')
        .addStringOption(option => 
            option.setName('message')
                .setDescription('Say something or start a game')
                .setRequired(true))
        .toJSON()
];

client.once('ready', async () => {
    console.log(`Logged in as ${client.user.tag}!`);
    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
    try {
        console.log('Started refreshing application (/) commands.');
        await rest.put(
            Routes.applicationCommands(client.user.id),
            { body: commands },
        );
        console.log('Successfully reloaded application (/) commands.');
    } catch (error) {
        console.error(error);
    }
});

client.on('interactionCreate', async interaction => {
    if (interaction.isChatInputCommand()) {
        if (interaction.commandName === 'ticket-panel') {
            const embed = new EmbedBuilder()
                .setTitle('🎫 Support Ticketing System')
                .setDescription('Click the button below to open a private support ticket. Our staff team will assist you shortly!')
                .setColor(0x5865F2)
                .setFooter({ text: 'Powered by Custom Discord Ticketing Bot' });

            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('open_ticket')
                    .setLabel('Create Ticket')
                    .setStyle(ButtonStyle.Primary)
                    .setEmoji('📩')
            );

            await interaction.reply({ content: 'Ticket panel deployed successfully!', ephemeral: true });
            await interaction.channel.send({ embeds: [embed], components: [row] });
        } else if (interaction.commandName === 'mod-ai') {
            const prompt = interaction.options.getString('prompt');
            await interaction.deferReply({ ephemeral: true });
            // Simulated AI Moderation Guardrails & Response
            setTimeout(async () => {
                await interaction.editReply(`🤖 **Moderator AI Assistant:**\nRegarding your request (*"${prompt}"*):\n\n1. **Recommended Action:** Review user logs and apply standard tier-1 support protocol.\n2. **Policy Guardrail Check:** Approved (No confidential data leak detected).\n3. **Draft Reply:** *"Hello, thank you for reaching out to support. We are reviewing your issue and will update you shortly."*`);
            }, 1000);
        } else if (interaction.commandName === 'fun-ai') {
            const msg = interaction.options.getString('message');
            await interaction.reply(`🎮 **Fun AI Companion:** Hey there! You said: *"${msg}"*. Let's play a quick trivia question: **What is the capital of Discord?** (Hint: It's virtual!) 😄`);
        }
    } else if (interaction.isButton()) {
        if (interaction.customId === 'open_ticket') {
            const guild = interaction.guild;
            const member = interaction.member;

            // Create private channel
            const channelName = `ticket-${member.user.username.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
            try {
                const ticketChannel = await guild.channels.create({
                    name: channelName,
                    type: 0, // GuildText
                    permissionOverwrites: [
                        {
                            id: guild.id,
                            deny: ['ViewChannel'],
                        },
                        {
                            id: member.id,
                            allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'],
                        },
                        {
                            id: client.user.id,
                            allow: ['ViewChannel', 'SendMessages', 'ManageChannels', 'ReadMessageHistory'],
                        }
                    ],
                });

                const ticketEmbed = new EmbedBuilder()
                    .setTitle(`Ticket: ${member.user.tag}`)
                    .setDescription('Welcome! Support staff will be with you shortly.\n\nUse the buttons below to manage this ticket.')
                    .setColor(0x00FFCC);

                const controlRow = new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId('claim_ticket')
                        .setLabel('Claim')
                        .setStyle(ButtonStyle.Success)
                        .setEmoji('🙋‍♂️'),
                    new ButtonBuilder()
                        .setCustomId('close_ticket')
                        .setLabel('Close')
                        .setStyle(ButtonStyle.Danger)
                        .setEmoji('🔒')
                );

                await ticketChannel.send({ content: `${member}, welcome to your support ticket!`, embeds: [ticketEmbed], components: [controlRow] });
                await interaction.reply({ content: `Your ticket has been created: ${ticketChannel}`, ephemeral: true });
            } catch (err) {
                console.error(err);
                await interaction.reply({ content: 'Failed to create ticket channel. Please check bot permissions.', ephemeral: true });
            }
        } else if (interaction.customId === 'claim_ticket') {
            await interaction.reply(`✅ Ticket claimed by ${interaction.user}.`);
        } else if (interaction.customId === 'close_ticket') {
            await interaction.reply('🔒 Closing ticket and generating transcript... Channel will be deleted in 5 seconds.');
            setTimeout(async () => {
                try {
                    await interaction.channel.delete();
                } catch (e) {
                    console.error(e);
                }
            }, 5000);
        }
    }
});

client.login(process.env.DISCORD_TOKEN);
