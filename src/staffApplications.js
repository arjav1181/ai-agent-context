const {
    EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
    ModalBuilder, TextInputBuilder, TextInputStyle, PermissionsBitField,
} = require('discord.js');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { sanitizeDiscordText, redactSecrets } = require('./utils/guardrails');

function clean(text, max = 1000) {
    return redactSecrets(sanitizeDiscordText(String(text ?? ''), max));
}

async function respondFirst(interaction, payload) {
    if (interaction.deferred || interaction.replied) {
        const { ephemeral, ...rest } = payload;
        return interaction.editReply(rest);
    }
    return interaction.reply(payload);
}

async function deferUpdateAck(interaction) {
    try {
        if (typeof interaction.deferUpdate === 'function' && !interaction.deferred && !interaction.replied) {
            await interaction.deferUpdate();
        }
    } catch (e) { /* best-effort ack */ }
}

async function getGuildConfig(guildId) {
    try {
        if (prisma.guildConfig?.findUnique) return await prisma.guildConfig.findUnique({ where: { id: guildId } });
    } catch (e) { /* defaults */ }
    return null;
}

function isPrivileged(interaction, guildConfig) {
    if (interaction.guild?.ownerId && interaction.guild.ownerId === interaction.user.id) return true;
    const member = interaction.member;
    try { if (member?.permissions?.has?.('Administrator')) return true; } catch (e) { /* ignore */ }
    const roleIds = [guildConfig?.modRoleId, guildConfig?.staffRoleId].filter(Boolean);
    return roleIds.some((id) => member?.roles?.cache?.has?.(id));
}

async function resolveCategoryParentId(guild, categoryId) {
    if (!categoryId) return null;
    try {
        const channel = guild.channels.cache?.get?.(categoryId)
            || (typeof guild.channels.fetch === 'function' ? await guild.channels.fetch(categoryId).catch(() => null) : null);
        if (channel && channel.type !== 4) return null; // only real categories can be parents
    } catch (e) { /* keep configured parent if type cannot be determined */ }
    return categoryId;
}

function buildStaffPanel() {
    const embed = new EmbedBuilder()
        .setTitle('📩 Staff Applications')
        .setDescription(`Want to join the **OGGANGER** staff team? 🚀

Click the button below, fill the form honestly, and submit. Our team will review your application in a private channel.

⚠️ **Before you apply:**
• Be honest — fake answers get denied instantly
• Don’t spam applications or DM staff to rush your review
• Activity + respectful behaviour matter more than fancy words
• Staff will respond ASAP — please be patient`)
        .setColor(0x5865F2)
        .setFooter({ text: 'Powered by ogganger' });

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('apply_staff')
            .setLabel('Apply for Staff')
            .setStyle(ButtonStyle.Primary)
            .setEmoji('📩'),
    );
    return { embeds: [embed], components: [row] };
}

async function handleStaffPanelCommand(interaction) {
    try { await interaction.deferReply({ ephemeral: true }); } catch (e) { /* already acked */ }
    const guildConfig = await getGuildConfig(interaction.guild.id);
    if (!isPrivileged(interaction, guildConfig)) {
        return respondFirst(interaction, {
            content: '❌ Only admins, mods, staff, or the server owner can deploy the staff application panel.',
            ephemeral: true,
        });
    }
    try {
        await interaction.channel.send(buildStaffPanel());
    } catch (error) {
        console.error('Staff panel post failed:', String(error?.message || error).slice(0, 250));
        return respondFirst(interaction, { content: '❌ Could not post the panel here. Check the bot can send messages + embeds in this channel.', ephemeral: true });
    }
    return respondFirst(interaction, { content: '✅ Staff application panel deployed in this channel!', ephemeral: true });
}

function buildApplicationModal() {
    const makeInput = (id, label, style, placeholder, required) => new TextInputBuilder()
        .setCustomId(id)
        .setLabel(label)
        .setStyle(style)
        .setPlaceholder(placeholder)
        .setRequired(required);
    const modal = new ModalBuilder()
        .setCustomId('staff_apply_modal')
        .setTitle('Staff Application — OGGANGER');
    modal.addComponents(
        new ActionRowBuilder().addComponents(makeInput('ign', 'Minecraft username (IGN)', TextInputStyle.Short, 'e.g. xXBuilderXx', true)),
        new ActionRowBuilder().addComponents(makeInput('age', 'Your age', TextInputStyle.Short, 'e.g. 16 (optional)', false)),
        new actionRowFor(makeInput('timezone_activity', 'Timezone + daily activity hours', TextInputStyle.Short, 'e.g. IST, 3-4 hrs/day', true)),
        new ActionRowBuilder().addComponents(makeInput('experience', 'Any staff/helper experience?', TextInputStyle.Paragraph, 'Servers you helped on, what you did… (or "none")', false)),
        new ActionRowBuilder().addComponents(makeInput('why_join', 'Why do you want to join staff?', TextInputStyle.Paragraph, 'Tell us honestly in 2-4 lines…', true)),
    );
    return modal;
}
// Wrap a modal text input in an action row.
function actionRowFor(input) {
    return new ActionRowBuilder().addComponents(input);
}

async function handleApplyButton(interaction) {
    await interaction.showModal(buildApplicationModal());
}

const FIELD_LABELS = [
    ['ign', '🎮 Minecraft Username'],
    ['age', '🎂 Age'],
    ['timezone_activity', '🌍 Timezone + Activity'],
    ['experience', '🛠️ Experience'],
    ['why_join', '💡 Why join staff?'],
];

async function handleStaffApplicationSubmit(interaction) {
    try { await interaction.deferReply({ ephemeral: true }); } catch (e) { /* already acked */ }
    const guild = interaction.guild;
    const userId = interaction.user.id;
    const answers = {};
    for (const [id] of FIELD_LABELS) {
        try { answers[id] = clean(interaction.fields.getTextInputValue(id), 900); } catch (e) { answers[id] = ''; }
    }

    try {
        const existing = await prisma.staffApplication.findFirst({
            where: { guildId: guild.id, userId, status: 'PENDING' },
        });
        if (existing) {
            return respondFirst(interaction, {
                content: `❌ You already have a pending staff application: <#${existing.channelId}>. Please wait for staff to review it — don’t submit again.`,
                ephemeral: true,
            });
        }

        const guildConfig = await getGuildConfig(guild.id);
        const parentId = await resolveCategoryParentId(guild, guildConfig?.ticketCategoryId);
        const safeName = String(interaction.user.username || 'user').toLowerCase().replace(/[^a-z0-9]/g, '') || 'user';
        const overwrites = [
            { id: guild.id, deny: [PermissionsBitField.Flags.ViewChannel] },
            {
                id: userId,
                allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory, PermissionsBitField.Flags.AttachFiles],
            },
            {
                id: interaction.client.user.id,
                allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ManageChannels, PermissionsBitField.Flags.ReadMessageHistory],
            },
        ];
        for (const roleId of [guildConfig?.modRoleId, guildConfig?.staffRoleId]) {
            if (roleId) {
                overwrites.push({
                    id: roleId,
                    allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory, PermissionsBitField.Flags.AttachFiles],
                });
            }
        }

        const channel = await guild.channels.create({
            name: `application-${safeName}`.slice(0, 100),
            type: 0,
            ...(parentId ? { parent: parentId } : {}),
            permissionOverwrites: overwrites,
        });

        await prisma.staffApplication.create({
            data: {
                guildId: guild.id,
                userId,
                channelId: channel.id,
                status: 'PENDING',
                answersJson: JSON.stringify(answers),
            },
        });

        const embed = new EmbedBuilder()
            .setTitle(`📩 Staff Application — ${interaction.user.tag}`)
            .setColor(0xFEE75C)
            .setFooter({ text: 'Status: Pending review' })
            .setTimestamp();
        for (const [id, label] of FIELD_LABELS) {
            embed.addFields({ name: label, value: (answers[id] || '—').slice(0, 1024) });
        }
        const reviewRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('staff_review_accept').setLabel('Accept').setStyle(ButtonStyle.Success).setEmoji('✅'),
            new ButtonBuilder().setCustomId('staff_review_deny').setLabel('Deny').setStyle(ButtonStyle.Danger).setEmoji('⛔'),
        );
        const ping = guildConfig?.modRoleId ? ` <@&${guildConfig.modRoleId}>` : '';
        await channel.send({
            content: `${interaction.user}, your application is submitted! Staff will review it here.${ping}`,
            embeds: [embed],
            components: [reviewRow],
            allowedMentions: guildConfig?.modRoleId ? { users: [userId], roles: [guildConfig.modRoleId] } : { users: [userId] },
        });

        return respondFirst(interaction, {
            content: `✅ Application submitted! Staff will review it in ${channel}. Please be patient — don’t DM staff asking for faster review.`,
            ephemeral: true,
        });
    } catch (error) {
        console.error('Staff application submit failed:', String(error?.message || error).slice(0, 300));
        return respondFirst(interaction, {
            content: '❌ Could not submit your application right now. Please try again in a bit.',
            ephemeral: true,
        });
    }
}

async function loadApplicationForChannel(channelId) {
    try {
        if (prisma.staffApplication?.findUnique) {
            return await prisma.staffApplication.findUnique({ where: { channelId } });
        }
    } catch (e) { /* treat as not found */ }
    return null;
}

async function lockApplicationChannel(channel, applicantId, prefix) {
    try {
        if (channel?.permissionOverwrites?.edit && applicantId) {
            await channel.permissionOverwrites.edit(applicantId, { SendMessages: false });
        }
    } catch (e) { /* best-effort lock */ }
    try {
        if (typeof channel?.setName === 'function') {
            const base = String(channel.name || 'application').replace(/^(application|accepted|denied)-/, '');
            await channel.setName(`${prefix}-${base}`.slice(0, 100));
        }
    } catch (e) { /* best-effort rename */ }
}

async function handleStaffReviewButton(interaction) {
    const isAccept = interaction.customId === 'staff_review_accept';
    const application = await loadApplicationForChannel(interaction.channel?.id);
    const guildConfig = await getGuildConfig(interaction.guild.id);

    if (!application) {
        await deferUpdateAck(interaction);
        return interaction.followUp?.({ content: '❌ Application not found in the database for this channel.', ephemeral: true });
    }
    if (!isPrivileged(interaction, guildConfig)) {
        await deferUpdateAck(interaction);
        return interaction.followUp?.({ content: '❌ Only staff/mods or the server owner can review applications.', ephemeral: true });
    }
    if (application.userId === interaction.user.id) {
        await deferUpdateAck(interaction);
        return interaction.followUp?.({ content: '❌ You cannot review your own application.', ephemeral: true });
    }
    if (application.status !== 'PENDING') {
        await deferUpdateAck(interaction);
        return interaction.followUp?.({ content: `❌ This application was already ${application.status.toLowerCase()}.`, ephemeral: true });
    }

    if (!isAccept) {
        // Deny needs a reason modal — showModal must be the first response, so no defer here.
        const modal = new ModalBuilder()
            .setCustomId('staff_deny_modal')
            .setTitle('Deny Staff Application');
        modal.addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('deny_reason')
                    .setLabel('Reason (shared with the applicant)')
                    .setStyle(TextInputStyle.Paragraph)
                    .setPlaceholder('e.g. Not enough activity right now — apply again in a month.')
                    .setRequired(false),
            ),
        );
        return interaction.showModal(modal);
    }

    await deferUpdateAck(interaction);
    const roleId = guildConfig?.staffRoleId || guildConfig?.modRoleId || null;
    let roleNote = 'No staff/mod role configured — assign the role manually.';
    if (roleId) {
        try {
            const applicantMember = await interaction.guild.members.fetch(application.userId);
            await applicantMember.roles.add(roleId, 'Staff application accepted');
            roleNote = `Role <@&${roleId}> granted.`;
        } catch (e) {
            roleNote = `⚠️ Accepted, but role grant failed (${String(e?.message || e).slice(0, 120)}) — assign <@&${roleId}> manually.`;
        }
    }
    await prisma.staffApplication.update({
        where: { channelId: interaction.channel.id },
        data: { status: 'ACCEPTED', reviewedBy: interaction.user.id, reviewedAt: new Date() },
    });
    await lockApplicationChannel(interaction.channel, application.userId, 'accepted');
    try {
        const embed = EmbedBuilder.from(interaction.message.embeds[0])
            .setColor(0x57F287)
            .setTitle(`✅ Staff Application Accepted — <@${application.userId}>`)
            .setFooter({ text: `Accepted by ${interaction.user.tag}` });
        await interaction.update({ embeds: [embed], components: [] });
    } catch (e) { /* panel message may be gone */ }
    try {
        const applicantUser = await interaction.client.users.fetch(application.userId).catch(() => null);
        await applicantUser?.send(`🎉 Congratulations! Your staff application in **${interaction.guild.name}** was **accepted**. ${roleNote}`);
    } catch (e) { /* closed DMs */ }
    return interaction.followUp?.({
        content: `✅ Application accepted for <@${application.userId}>. ${roleNote}`,
        ephemeral: true,
    });
}

async function handleStaffDenySubmit(interaction) {
    try { await interaction.deferReply({ ephemeral: true }); } catch (e) { /* already acked */ }
    let reason = '';
    try { reason = clean(interaction.fields.getTextInputValue('deny_reason'), 900); } catch (e) { reason = ''; }
    if (!reason) reason = 'No reason provided — feel free to apply again later if things change.';

    const application = await loadApplicationForChannel(interaction.channel?.id);
    const guildConfig = await getGuildConfig(interaction.guild.id);
    if (!application) {
        return respondFirst(interaction, { content: '❌ Application not found in the database for this channel.', ephemeral: true });
    }
    if (!isPrivileged(interaction, guildConfig) || application.userId === interaction.user.id) {
        return respondFirst(interaction, { content: '❌ Only staff/mods (not the applicant) can deny applications.', ephemeral: true });
    }
    if (application.status !== 'PENDING') {
        return respondFirst(interaction, { content: `❌ This application was already ${application.status.toLowerCase()}.`, ephemeral: true });
    }

    await prisma.staffApplication.update({
        where: { channelId: interaction.channel.id },
        data: { status: 'DENIED', reviewedBy: interaction.user.id, reviewedAt: new Date(), denyReason: reason },
    });
    await lockApplicationChannel(interaction.channel, application.userId, 'denied');
    try {
        const panelMessage = interaction.message?.id && typeof interaction.channel?.messages?.fetch === 'function'
            ? await interaction.channel.messages.fetch(interaction.message.id).catch(() => null)
            : null;
        const targetMessage = panelMessage || interaction.message;
        if (targetMessage && typeof targetMessage.edit === 'function' && targetMessage.embeds?.[0]) {
            const embed = EmbedBuilder.from(targetMessage.embeds[0])
                .setColor(0xED4245)
                .setTitle('⛔ Staff Application Denied')
                .setFooter({ text: `Denied by ${interaction.user.tag}` });
            await targetMessage.edit({ embeds: [embed], components: [] });
        }
    } catch (e) { /* panel message may be gone */ }
    try {
        const applicantUser = await interaction.client.users.fetch(application.userId).catch(() => null);
        await applicantUser?.send(`⛔ Your staff application in **${interaction.guild.name}** was denied.\nReason: ${reason}\nThank you for applying — you’re welcome to improve and apply again later.`);
    } catch (e) { /* closed DMs */ }
    return respondFirst(interaction, {
        content: `⛔ Application denied for <@${application.userId}>. ${reason}`,
        ephemeral: true,
    });
}

module.exports = {
    buildStaffPanel,
    buildApplicationModal,
    handleStaffPanelCommand,
    handleApplyButton,
    handleStaffApplicationSubmit,
    handleStaffReviewButton,
    handleStaffDenySubmit,
    isPrivileged,
};
