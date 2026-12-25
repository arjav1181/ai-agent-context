const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } = require('discord.js');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { buildTicketPanel } = require('../../ticketManager');
const { buildStaffPanel } = require('../../staffApplications');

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

function cacheValues(cache) {
    try { return cache ? [...cache.values()] : []; } catch (e) { return []; }
}

function optionBuilder(o) {
    const builder = new StringSelectMenuOptionBuilder().setLabel(o.label).setValue(o.value);
    if (o.description) builder.setDescription(o.description);
    if (o.default) builder.setDefault(true);
    return builder;
}

function channelOptions(guild, types, currentId, noneLabel) {
    const channels = cacheValues(guild.channels?.cache)
        .filter((c) => types.includes(c.type))
        .sort((a, b) => ((a.position || 0) - (b.position || 0)) || String(a.name || '').localeCompare(String(b.name || '')));
    const limit = noneLabel ? 24 : 25;
    let selected = channels;
    if (currentId && !channels.slice(0, limit).some((c) => c.id === currentId)) {
        const current = channels.find((c) => c.id === currentId);
        if (current) selected = [current, ...channels.filter((c) => c.id !== currentId)];
    }
    const options = selected.slice(0, limit).map((c) => ({
        label: String(c.name || c.id).slice(0, 100),
        value: String(c.id),
        default: String(c.id) === String(currentId || ''),
    }));
    if (noneLabel) options.unshift({ label: noneLabel, value: 'none', description: 'Not set', default: !currentId });
    return options;
}

function roleOptions(guild, currentId) {
    const roles = cacheValues(guild.roles?.cache)
        .filter((r) => r.id !== guild.id && !r.managed)
        .sort((a, b) => ((b.position || 0) - (a.position || 0)) || String(a.name || '').localeCompare(String(b.name || '')));
    let selected = roles;
    if (currentId && !roles.slice(0, 24).some((r) => r.id === currentId)) {
        const current = roles.find((r) => r.id === currentId);
        if (current) selected = [current, ...roles.filter((r) => r.id !== currentId)];
    }
    const options = selected.slice(0, 24).map((r) => ({
        label: String(r.name || r.id).slice(0, 100),
        value: String(r.id),
        default: String(r.id) === String(currentId || ''),
    }));
    options.unshift({ label: 'None yet', value: 'none', description: 'Pick a mod role to finish', default: !currentId });
    return options;
}

function buildSetupPanel(guild, config = {}) {
    const embed = new EmbedBuilder()
        .setTitle('👋 Ogganger setup — pick from the dropdowns below')
        .setDescription([
            'Almost done! Use the dropdowns to confirm each thing — no commands or IDs to type.',
            '',
            `🎫 **Ticket category:** ${config.ticketCategoryId ? `<#${config.ticketCategoryId}>` : 'Not set yet (tickets go to server root)'}`,
            `📩 **Support channel:** ${config.supportChannelId ? `<#${config.supportChannelId}>` : 'Not set yet (panel posts where you finish)'}`,
            `📄 **Log channel:** ${config.logChannelId ? `<#${config.logChannelId}>` : 'Not set yet (no transcripts)'}`,
            `📄 **HTML transcripts:** ${config.transcriptHtmlEnabled === false ? 'OFF (TXT only)' : 'ON (HTML + TXT)'}`,
            `🤖 **Agent channel:** ${config.agentChannelId ? `<#${config.agentChannelId}>` : 'Not set (auto-detected by name/topic, or set via button below)'}`,
            `🎮 **Tic Tac Toe channel:** ${config.ticTacToeChannelId ? `<#${config.ticTacToeChannelId}>` : 'Not locked yet (playable anywhere — set via button below)'}`,
            `📩 **Staff applications channel:** ${config.staffChannelId ? `<#${config.staffChannelId}>` : 'Not set (use /staff-panel in that channel)'}`,
            `⭐ **Staff role (on accept):** ${config.staffRoleId ? `<@&${config.staffRoleId}>` : (config.modRoleId ? `Uses mod role <@&${config.modRoleId}>` : 'Not set yet')}`,
            `🛡️ **Mod role:** ${config.modRoleId ? `<@&${config.modRoleId}>` : 'Not set yet — **required to finish**'}`,
            '',
            'Pick a **Mod role**, then click **Finish setup** and the ticket panel posts itself. Only admins, mods, or the server owner can change these.',
        ].join('\n'))
        .setColor(0x5865F2)
        .setFooter({ text: 'Ogganger interactive setup' });

    const rows = [
        new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId('setup_category_select')
                .setPlaceholder('🎫 Ticket category…')
                .addOptions(channelOptions(guild, [4], config.ticketCategoryId, 'None — server root').map(optionBuilder)),
        ),
        new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId('setup_support_select')
                .setPlaceholder('📩 Support channel (panel goes here)…')
                .addOptions(channelOptions(guild, [0, 5], config.supportChannelId, 'None — post below Finish').map(optionBuilder)),
        ),
        new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId('setup_log_select')
                .setPlaceholder('📄 Log channel (transcripts)…')
                .addOptions(channelOptions(guild, [0, 5], config.logChannelId, 'None — no transcripts').map(optionBuilder)),
        ),
        new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId('setup_modrole_select')
                .setPlaceholder('🛡️ Mod role (required)…')
                .addOptions(roleOptions(guild, config.modRoleId).map(optionBuilder)),
        ),
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('setup_finish').setLabel('Finish setup').setStyle(ButtonStyle.Success).setEmoji('✅'),
            new ButtonBuilder()
                .setCustomId('setup_transcript_html_toggle')
                .setLabel(`HTML transcripts: ${config.transcriptHtmlEnabled === false ? 'OFF' : 'ON'}`)
                .setStyle(ButtonStyle.Secondary)
                .setEmoji('📄'),
            new ButtonBuilder()
                .setCustomId('setup_agent_here')
                .setLabel('Set agent channel here')
                .setStyle(ButtonStyle.Primary)
                .setEmoji('🤖'),
            new ButtonBuilder()
                .setCustomId('setup_ttt_here')
                .setLabel('TTT channel = here')
                .setStyle(ButtonStyle.Secondary)
                .setEmoji('🎮'),
        ),
    ];
    return { embeds: [embed], components: rows };
}

async function postSetupPanel(channel, guild, config) {
    return channel.send(buildSetupPanel(guild, config || {}));
}

function isSetupManager(interaction, guildConfig) {
    if (interaction.guild?.ownerId && interaction.guild.ownerId === interaction.user.id) return true;
    if (interaction.member?.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
    if (guildConfig?.modRoleId && interaction.member?.roles?.cache?.has?.(guildConfig.modRoleId)) return true;
    return false;
}

async function deferSetupAck(interaction) {
    try {
        if (typeof interaction.deferUpdate === 'function' && !interaction.deferred && !interaction.replied) {
            await interaction.deferUpdate();
        }
    } catch (e) { /* best-effort ack */ }
}

async function handleSetupSelect(interaction) {
    await deferSetupAck(interaction);
    const guildConfig = await getGuildConfig(interaction.guild.id);
    if (!isSetupManager(interaction, guildConfig)) {
        return interaction.followUp?.({ content: '❌ Only admins, mods, or the server owner can change setup.', ephemeral: true });
    }
    const fieldMap = {
        setup_category_select: 'ticketCategoryId',
        setup_support_select: 'supportChannelId',
        setup_log_select: 'logChannelId',
        setup_modrole_select: 'modRoleId',
    };
    const field = fieldMap[interaction.customId];
    if (!field) return;
    const rawValue = interaction.values?.[0];
    const dbValue = !rawValue || rawValue === 'none' ? null : rawValue;
    let config;
    try {
        config = await prisma.guildConfig.upsert({
            where: { id: interaction.guild.id },
            update: { [field]: dbValue },
            create: { id: interaction.guild.id, [field]: dbValue },
        });
    } catch (error) {
        console.error('Setup select save failed:', String(error?.message || error).slice(0, 300));
        return interaction.followUp?.({ content: '❌ Failed to save that choice. Please try again.', ephemeral: true });
    }
    if (field === 'modRoleId' && dbValue && config.logChannelId) {
        try {
            const logChannel = interaction.guild.channels.cache?.get?.(config.logChannelId)
                || await interaction.guild.channels.fetch(config.logChannelId).catch(() => null);
            await logChannel?.permissionOverwrites?.edit?.(dbValue, {
                ViewChannel: true, SendMessages: true, ReadMessageHistory: true,
            });
        } catch (e) { /* log channel access for the new mod role is best-effort */ }
    }
    try { await interaction.update(buildSetupPanel(interaction.guild, config)); } catch (e) { /* message may be gone */ }
    const label = !dbValue ? 'Not set' : field === 'modRoleId' ? `<@&${dbValue}>` : `<#${dbValue}>`;
    return interaction.followUp?.({ content: `✅ Saved: ${label}`, ephemeral: true });
}

async function handleSetupTranscriptToggle(interaction) {
    await deferSetupAck(interaction);
    const guildConfig = await getGuildConfig(interaction.guild.id);
    if (!isSetupManager(interaction, guildConfig)) {
        return interaction.followUp?.({ content: '❌ Only admins, mods, or the server owner can change setup.', ephemeral: true });
    }
    const newValue = !(guildConfig?.transcriptHtmlEnabled !== false);
    let config;
    try {
        config = await prisma.guildConfig.upsert({
            where: { id: interaction.guild.id },
            update: { transcriptHtmlEnabled: newValue },
            create: { id: interaction.guild.id, transcriptHtmlEnabled: newValue },
        });
    } catch (error) {
        console.error('Setup transcript toggle failed:', String(error?.message || error).slice(0, 300));
        return interaction.followUp?.({ content: '❌ Failed to update HTML transcript setting. Please try again.', ephemeral: true });
    }
    try { await interaction.update(buildSetupPanel(interaction.guild, config)); } catch (e) { /* message may be gone */ }
    return interaction.followUp?.({
        content: newValue
            ? '📄 HTML transcripts **ON** — log channel will receive HTML + TXT transcripts.'
            : '📄 HTML transcripts **OFF** — log channel will receive TXT transcripts only (no HTML files).',
        ephemeral: true,
    });
}

async function handleSetupAgentHere(interaction) {
    await deferSetupAck(interaction);
    const guildConfig = await getGuildConfig(interaction.guild.id);
    if (!isSetupManager(interaction, guildConfig)) {
        return interaction.followUp?.({ content: '❌ Only admins, mods, or the server owner can change setup.', ephemeral: true });
    }
    let config;
    try {
        config = await prisma.guildConfig.upsert({
            where: { id: interaction.guild.id },
            update: { agentChannelId: interaction.channel.id },
            create: { id: interaction.guild.id, agentChannelId: interaction.channel.id },
        });
    } catch (error) {
        console.error('Setup agent channel failed:', String(error?.message || error).slice(0, 300));
        return interaction.followUp?.({ content: '❌ Failed to set the agent channel. Please try again.', ephemeral: true });
    }
    try { await interaction.update(buildSetupPanel(interaction.guild, config)); } catch (e) { /* message may be gone */ }
    return interaction.followUp?.({
        content: `🤖 <#${interaction.channel.id}> is now the **agent channel** for this server. Mods/owner can send tasks here without mentioning the bot.`,
        ephemeral: true,
    });
}

async function handleSetupTicTacToeHere(interaction) {
    await deferSetupAck(interaction);
    const guildConfig = await getGuildConfig(interaction.guild.id);
    if (!isSetupManager(interaction, guildConfig)) {
        return interaction.followUp?.({ content: '❌ Only admins, mods, or the server owner can change setup.', ephemeral: true });
    }
    let config;
    try {
        config = await prisma.guildConfig.upsert({
            where: { id: interaction.guild.id },
            update: { ticTacToeChannelId: interaction.channel.id },
            create: { id: interaction.guild.id, ticTacToeChannelId: interaction.channel.id },
        });
    } catch (error) {
        console.error('Setup TTT channel failed:', String(error?.message || error).slice(0, 300));
        return interaction.followUp?.({ content: '❌ Failed to set the Tic Tac Toe channel. Please try again.', ephemeral: true });
    }
    try { await interaction.update(buildSetupPanel(interaction.guild, config)); } catch (e) { /* message may be gone */ }
    return interaction.followUp?.({
        content: `🎮 <#${interaction.channel.id}> is now the **Tic Tac Toe channel**. Starts and moves only happen here now.`,
        ephemeral: true,
    });
}

async function handleSetupFinish(interaction) {
    await deferSetupAck(interaction);
    const config = await getGuildConfig(interaction.guild.id);
    if (!isSetupManager(interaction, config)) {
        return interaction.followUp?.({ content: '❌ Only admins, mods, or the server owner can finish setup.', ephemeral: true });
    }
    if (!config?.modRoleId) {
        return interaction.followUp?.({ content: '🛡️ Pick a **Mod role** from the dropdown first, then click Finish setup again.', ephemeral: true });
    }
    let supportChannel = null;
    if (config.supportChannelId) {
        supportChannel = interaction.guild.channels.cache?.get?.(config.supportChannelId)
            || await interaction.guild.channels.fetch(config.supportChannelId).catch(() => null);
    }
    if (!supportChannel || typeof supportChannel.send !== 'function') supportChannel = interaction.channel;
    try {
        await supportChannel.send(buildTicketPanel());
    } catch (error) {
        console.error('Setup finish panel post failed:', String(error?.message || error).slice(0, 300));
        return interaction.followUp?.({ content: '❌ Could not post the ticket panel there. Check the bot can send messages in that channel, then try Finish again.', ephemeral: true });
    }
    try {
        if (config.staffChannelId) {
            const staffChannel = interaction.guild.channels.cache?.get?.(config.staffChannelId)
                || await interaction.guild.channels.fetch(config.staffChannelId).catch(() => null);
            if (staffChannel && typeof staffChannel.send === 'function') {
                await staffChannel.send(buildStaffPanel());
            }
        }
    } catch (e) { console.error('Setup finish staff panel post failed:', String(e?.message || e).slice(0, 250)); }
    const completed = new EmbedBuilder()
        .setTitle('✅ Setup complete!')
        .setColor(0x57F287)
        .setDescription(`Ticket panel posted in <#${supportChannel.id}>.\n🛡️ Mod role: <@&${config.modRoleId}>${config.ticketCategoryId ? `\n🎫 Category: <#${config.ticketCategoryId}>` : ''}${config.logChannelId ? `\n📄 Logs: <#${config.logChannelId}>` : ''}\n\nMembers can now create tickets from the panel. Reopen this anytime with bare /setup (no options).`);
    try { await interaction.update({ embeds: [completed], components: [] }); } catch (e) { /* message may be gone */ }
    return interaction.followUp?.({ content: `✅ Setup complete! Ticket panel posted in <#${supportChannel.id}>.`, ephemeral: true });
}

const autoSetupInFlight = new Map();
async function ensureInteractiveSetup(guild) {
    if (!guild?.id) return null;
    if (autoSetupInFlight.has(guild.id)) return autoSetupInFlight.get(guild.id);
    const promise = (async () => {
        try {
            let existing = null;
            try {
                existing = await prisma.guildConfig.findUnique({ where: { id: guild.id } });
            } catch (lookupError) {
                // Abort instead of creating duplicate channels when we cannot tell whether config exists.
                console.error('[setup] auto-setup aborted, config lookup failed:', String(lookupError?.message || lookupError).slice(0, 300));
                return null;
            }
            if (existing?.id) return existing;
            const botId = guild.client?.user?.id;
            const everyoneDenyView = [{ id: guild.id, deny: [PermissionFlagsBits.ViewChannel] }];
            const botAllow = botId ? [{
                id: botId,
                allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles],
            }] : [];
            const category = await guild.channels.create({
                name: '🎫 Tickets', type: 4, permissionOverwrites: [...everyoneDenyView, ...botAllow],
            }).catch(() => null);
            const logChannel = await guild.channels.create({
                name: 'ticket-log', type: 0, permissionOverwrites: [...everyoneDenyView, ...botAllow],
            }).catch(() => null);
            const supportChannel = await guild.channels.create({ name: 'ticket-support', type: 0 }).catch(() => null);
            const applicationsChannel = await guild.channels.create({ name: '📩｜staff-applications', type: 0 }).catch(() => null);
            const tttChannel = await guild.channels.create({ name: '🎮｜tic-tac-toe', type: 0 }).catch(() => null);
            const setupChannel = await guild.channels.create({
                name: 'ogganger-setup', type: 0, permissionOverwrites: [...everyoneDenyView, ...botAllow],
            }).catch(() => null);
            const config = await prisma.guildConfig.upsert({
                where: { id: guild.id },
                update: { id: guild.id },
                create: {
                    id: guild.id,
                    ticketCategoryId: category?.id || null,
                    logChannelId: logChannel?.id || null,
                    supportChannelId: supportChannel?.id || null,
                    staffChannelId: applicationsChannel?.id || null,
                    ticTacToeChannelId: tttChannel?.id || null,
                },
            });
            const target = setupChannel || supportChannel || guild.systemChannel;
            if (target && typeof target.send === 'function') {
                await postSetupPanel(target, guild, config).catch(() => null);
            }
            console.log(`[setup] auto-setup complete guild=${guild.id} category=${category?.id || 'none'} log=${logChannel?.id || 'none'} support=${supportChannel?.id || 'none'} staff=${applicationsChannel?.id || 'none'} ttt=${tttChannel?.id || 'none'}`);
            return config;
        } catch (error) {
            console.error('[setup] auto-setup failed:', String(error?.message || error).slice(0, 300));
            return null;
        }
    })();
    autoSetupInFlight.set(guild.id, promise);
    try { return await promise; } finally { autoSetupInFlight.delete(guild.id); }
}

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
            option.setName('archive_category')
                .setDescription('Category used by the Archive close outcome')
                .setRequired(false))
        .addChannelOption(option =>
            option.setName('log_channel')
                .setDescription('The channel where ticket transcripts will be sent')
                .setRequired(false))
        .addChannelOption(option =>
            option.setName('mod_log_channel')
                .setDescription('Channel for moderation and audit logs (defaults to log channel)')
                .setRequired(false))
        .addRoleOption(option =>
            option.setName('mod_role')
                .setDescription('The moderator role that can claim and close tickets')
                .setRequired(false))
        .addChannelOption(option =>
            option.setName('staff_channel')
                .setDescription('Channel where the staff application panel is posted on Finish')
                .setRequired(false))
        .addRoleOption(option =>
            option.setName('staff_role')
                .setDescription('Role granted when a staff application is accepted (defaults to mod role)')
                .setRequired(false))
        .addStringOption(option =>
            option.setName('ticket_type')
                .setDescription('Configure routing for one ticket type (with type_category/type_mod_role)')
                .setRequired(false)
                .setMaxLength(50)
                .addChoices(
                    { name: 'General Support', value: 'GENERAL' },
                    { name: 'Report a Member', value: 'REPORT' },
                    { name: 'Billing', value: 'BILLING' },
                    { name: 'Appeal', value: 'APPEAL' },
                ))
        .addChannelOption(option =>
            option.setName('type_category')
                .setDescription('Category for the selected ticket_type')
                .setRequired(false))
        .addRoleOption(option =>
            option.setName('type_mod_role')
                .setDescription('Moderator role for the selected ticket_type')
                .setRequired(false))
        .addStringOption(option =>
            option.setName('prefix')
                .setDescription('Prefix for text commands')
                .setMaxLength(500)
                .setRequired(false)),

    async execute(interaction) {
        try { await interaction.deferReply({ ephemeral: true }); } catch (e) { /* already acked */ }
        if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
            return await respondFirst(interaction, {
                content: '❌ You must be an Administrator to use this command.',
                ephemeral: true
            });
        }

        const category = interaction.options.getChannel('category');
        const archiveCategory = interaction.options.getChannel('archive_category');
        const logChannel = interaction.options.getChannel('log_channel');
        const modLogChannel = interaction.options.getChannel('mod_log_channel');
        const modRole = interaction.options.getRole('mod_role');
        const staffChannel = interaction.options.getChannel('staff_channel');
        const staffRole = interaction.options.getRole('staff_role');
        const ticketType = interaction.options.getString('ticket_type');
        const typeCategory = interaction.options.getChannel('type_category');
        const typeModRole = interaction.options.getRole('type_mod_role');
        const prefix = interaction.options.getString('prefix');

        // No options filled in → open the interactive dropdown wizard instead of manual setup.
        const hasAnyOption = category || archiveCategory || logChannel || modLogChannel || modRole || staffChannel || staffRole || ticketType || typeCategory || typeModRole || prefix;
        if (!hasAnyOption) {
            const existingConfig = await getGuildConfig(interaction.guild.id);
            if (interaction.channel && typeof interaction.channel.send === 'function') {
                await interaction.channel.send(buildSetupPanel(interaction.guild, existingConfig || {}));
            }
            return await respondFirst(interaction, {
                content: '👋 Interactive setup panel posted — use the dropdowns below (category, support, log, mod role), then click **Finish setup**. No need to type /setup options.',
                ephemeral: true
            });
        }

        try {
            const dataToUpdate = {};
            if (category) dataToUpdate.ticketCategoryId = category.id;
            if (archiveCategory) dataToUpdate.archiveCategoryId = archiveCategory.id;
            if (logChannel) dataToUpdate.logChannelId = logChannel.id;
            if (modLogChannel) dataToUpdate.modLogChannelId = modLogChannel.id;
            if (modRole) dataToUpdate.modRoleId = modRole.id;
            if (staffChannel) dataToUpdate.staffChannelId = staffChannel.id;
            if (staffRole) dataToUpdate.staffRoleId = staffRole.id;
            if (prefix) dataToUpdate.prefix = prefix;

            const guildConfig = await prisma.guildConfig.upsert({
                where: { id: interaction.guild.id },
                update: dataToUpdate,
                create: {
                    id: interaction.guild.id,
                    ticketCategoryId: category ? category.id : null,
                    archiveCategoryId: archiveCategory ? archiveCategory.id : null,
                    logChannelId: logChannel ? logChannel.id : null,
                    modLogChannelId: modLogChannel ? modLogChannel.id : null,
                    modRoleId: modRole ? modRole.id : null,
                    staffChannelId: staffChannel ? staffChannel.id : null,
                    staffRoleId: staffRole ? staffRole.id : null,
                    prefix: prefix || '!'
                }
            });

            let typeNote = '';
            if (ticketType && (typeCategory || typeModRole) && prisma.ticketTypeConfig?.upsert) {
                const typeUpdate = {};
                if (typeCategory) typeUpdate.categoryId = typeCategory.id;
                if (typeModRole) typeUpdate.modRoleId = typeModRole.id;
                const typeConfig = await prisma.ticketTypeConfig.upsert({
                    where: { guildId_typeKey: { guildId: interaction.guild.id, typeKey: ticketType } },
                    update: typeUpdate,
                    create: {
                        guildId: interaction.guild.id,
                        typeKey: ticketType,
                        categoryId: typeCategory ? typeCategory.id : null,
                        modRoleId: typeModRole ? typeModRole.id : null,
                    },
                });
                typeNote = `\n- **Type ${typeConfig.typeKey}:** category ${typeConfig.categoryId ? `<#${typeConfig.categoryId}>` : 'guild default'} · mod role ${typeConfig.modRoleId ? `<@&${typeConfig.modRoleId}>` : 'guild default'}`;
            } else if (ticketType) {
                typeNote = `\n- **Type ${ticketType}:** using guild defaults (pass type_category/type_mod_role to override)`;
            }

            return await respondFirst(interaction, {
                content: `✅ Successfully updated guild ticketing configuration!\n` +
                    `- **Category:** ${guildConfig.ticketCategoryId ? `<#${guildConfig.ticketCategoryId}>` : 'Not Set'}\n` +
                    `- **Archive Category:** ${guildConfig.archiveCategoryId ? `<#${guildConfig.archiveCategoryId}>` : 'Not Set'}\n` +
                    `- **Support Channel:** ${guildConfig.supportChannelId ? `<#${guildConfig.supportChannelId}>` : 'Not Set'}\n` +
                    `- **Log Channel:** ${guildConfig.logChannelId ? `<#${guildConfig.logChannelId}>` : 'Not Set'}\n` +
                    `- **Mod Log Channel:** ${guildConfig.modLogChannelId ? `<#${guildConfig.modLogChannelId}>` : (guildConfig.logChannelId ? 'Uses log channel' : 'Not Set')}\n` +
                    `- **Staff Channel:** ${guildConfig.staffChannelId ? `<#${guildConfig.staffChannelId}>` : 'Not Set'}\n` +
                    `- **Staff Role:** ${guildConfig.staffRoleId ? `<@&${guildConfig.staffRoleId}>` : 'Uses Mod Role'}\n` +
                    `- **Mod Role:** ${guildConfig.modRoleId ? `<@&${guildConfig.modRoleId}>` : 'Not Set'}\n` +
                    `- **Prefix:** \`${guildConfig.prefix}\`` + typeNote,
                ephemeral: true
            });
        } catch (error) {
            console.error('Error in /setup command:', error);
            return await respondFirst(interaction, {
                content: '❌ Failed to update configuration. Please try again.',
                ephemeral: true
            });
        }
    },

    buildSetupPanel,
    postSetupPanel,
    ensureInteractiveSetup,
    handleSetupSelect,
    handleSetupFinish,
    handleSetupTranscriptToggle,
    handleSetupAgentHere,
    handleSetupTicTacToeHere,
    isSetupManager,
};
