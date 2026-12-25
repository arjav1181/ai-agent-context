const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require('discord.js');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

// Ack first (deferReply), then editReply — DB/Discord work can exceed Discord's 3s window.
async function respondFirst(interaction, payload) {
    if (interaction.deferred || interaction.replied) {
        const { ephemeral, ...rest } = payload;
        return interaction.editReply(rest);
    }
    return interaction.reply(payload);
}
const { sanitizeDiscordText, redactSecrets, hasStaffPermissions } = require('../../utils/guardrails');

function reason(interaction) {
    const raw = interaction.options.getString?.('reason') || 'No reason provided';
    return redactSecrets(sanitizeDiscordText(raw, 500));
}

async function getGuildConfig(guildId) {
    try {
        if (prisma.guildConfig?.findUnique) return await prisma.guildConfig.findUnique({ where: { id: guildId } });
    } catch (e) { /* defaults */ }
    return null;
}

async function logModAction(ctx, action, targetUser, reasonText, extra = '') {
    try {
        if (prisma.moderationCase?.create) {
            await prisma.moderationCase.create({
                data: {
                    guildId: ctx.guild.id,
                    userId: targetUser.id,
                    moderatorId: ctx.user.id,
                    action,
                    reason: reasonText,
                },
            });
        }
    } catch (e) { console.error('ModerationCase log failed:', String(e?.message || e).slice(0, 250)); }

    try {
        const guildConfig = await getGuildConfig(ctx.guild.id);
        const logChannelId = guildConfig?.modLogChannelId || guildConfig?.logChannelId;
        if (!logChannelId) return;
        const logChannel = await ctx.guild.channels.fetch(logChannelId).catch(() => null);
        if (!logChannel) return;
        const embed = new EmbedBuilder()
            .setTitle(`🛡️ ${action}`)
            .setColor(0xED4245)
            .addFields(
                { name: 'Target', value: `${targetUser.tag || targetUser.username || targetUser.id} (${targetUser.id})`, inline: true },
                { name: 'Moderator', value: `${ctx.user.tag} (${ctx.user.id})`, inline: true },
                { name: 'Reason', value: reasonText.slice(0, 1024) },
            )
            .setTimestamp();
        if (extra) embed.addFields({ name: 'Detail', value: String(extra).slice(0, 1024) });
        await logChannel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    } catch (e) { console.error('Modlog failed:', String(e?.message || e).slice(0, 250)); }
}

async function resolveTargetMember(interaction, user) {
    if (typeof interaction.options.getMember === 'function') {
        const m = interaction.options.getMember('user');
        if (m) return m;
    }
    try { return await interaction.guild.members.fetch(user.id); } catch (e) { return null; }
}

// Shared moderation execution core used by the mod AI agent (permission/hierarchy checks enforced here).
async function performModerationAction({ guild, actorUser, sub, targetUserId, reasonText = 'No reason provided', minutes, amount, channel }) {
    const ctx = { guild, user: actorUser };
    if (sub === 'purge') {
        if (!channel || typeof channel.bulkDelete !== 'function') throw new Error('No channel available to purge messages from.');
        const countInput = Math.max(1, Math.min(100, Math.floor(Number(amount) || 0)));
        if (!countInput) throw new Error('Specify how many messages to delete (1-100).');
        const deleted = await channel.bulkDelete(countInput, true);
        const count = deleted?.size ?? countInput;
        await logModAction(ctx, 'PURGE', { id: channel.id, tag: `#${channel.name || channel.id}` }, reasonText, `${count} messages in <#${channel.id}>`);
        return { ok: true, message: `🧹 Deleted ${count} message(s).` };
    }

    if (!targetUserId) throw new Error('No target member specified.');
    if (targetUserId === actorUser.id) throw new Error('You cannot moderate yourself.');
    if (guild.client?.user?.id && targetUserId === guild.client.user.id) throw new Error('I cannot moderate myself.');
    if (guild.ownerId && targetUserId === guild.ownerId) throw new Error('The server owner cannot be moderated.');

    let member = null;
    try { member = await guild.members.fetch(targetUserId); } catch (e) { member = null; }
    let targetUser = member?.user || null;
    if (!targetUser) {
        try { targetUser = await guild.client.users.fetch(targetUserId); } catch (e) { targetUser = null; }
    }
    if (!targetUser) throw new Error('Could not find that member/user.');

    if (sub === 'warn') {
        let dmNote = 'DM could not be delivered (closed DMs).';
        try {
            await targetUser.send(`⚠️ You were warned in **${guild.name}**.\nReason: ${reasonText}\nModerator: ${actorUser.tag}`);
            dmNote = 'DM delivered.';
        } catch (e) { /* closed DMs */ }
        await logModAction(ctx, 'WARN', targetUser, reasonText, dmNote);
        return { ok: true, message: `⚠️ Warned <@${targetUser.id}> — ${reasonText} (${dmNote})` };
    }

    if (!member) throw new Error('That member is not in this server (or I cannot fetch them).');

    if (sub === 'timeout') {
        if (member.timeoutable === false) throw new Error('I cannot timeout that member (role hierarchy/permissions).');
        const mins = Number(minutes);
        if (!Number.isFinite(mins) || mins <= 0) throw new Error('Specify a timeout duration, e.g. 10 minutes.');
        await member.timeout(Math.round(mins * 60 * 1000), reasonText);
        await logModAction(ctx, 'TIMEOUT', targetUser, reasonText, `${mins} minute(s)`);
        return { ok: true, message: `⏱️ Timed out <@${targetUser.id}> for ${mins} minute(s). Reason: ${reasonText}` };
    }
    if (sub === 'kick') {
        if (member.kickable === false) throw new Error('I cannot kick that member (role hierarchy/permissions).');
        await member.kick(reasonText);
        await logModAction(ctx, 'KICK', targetUser, reasonText);
        return { ok: true, message: `👢 Kicked <@${targetUser.id}>. Reason: ${reasonText}` };
    }
    if (sub === 'ban') {
        if (member.bannable === false) throw new Error('I cannot ban that member (role hierarchy/permissions).');
        await member.ban({ reason: reasonText });
        await logModAction(ctx, 'BAN', targetUser, reasonText);
        return { ok: true, message: `🔨 Banned <@${targetUser.id}>. Reason: ${reasonText}` };
    }
    throw new Error(`Unknown moderation action: ${sub}`);
}

module.exports = {
    performModerationAction,
    data: new SlashCommandBuilder()
        .setName('moderate')
        .setDescription('Moderation actions (staff only)')
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addSubcommand((sub) => sub
            .setName('warn')
            .setDescription('Warn a member (DM + modlog + case record)')
            .addUserOption((o) => o.setName('user').setDescription('Member to warn').setRequired(true))
            .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false).setMaxLength(500)))
        .addSubcommand((sub) => sub
            .setName('timeout')
            .setDescription('Timeout a member')
            .addUserOption((o) => o.setName('user').setDescription('Member to timeout').setRequired(true))
            .addIntegerOption((o) => o.setName('minutes').setDescription('Duration in minutes (1-40320)').setRequired(true).setMinValue(1).setMaxValue(40320))
            .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false).setMaxLength(500)))
        .addSubcommand((sub) => sub
            .setName('kick')
            .setDescription('Kick a member from the server')
            .addUserOption((o) => o.setName('user').setDescription('Member to kick').setRequired(true))
            .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false).setMaxLength(500)))
        .addSubcommand((sub) => sub
            .setName('ban')
            .setDescription('Ban a member from the server')
            .addUserOption((o) => o.setName('user').setDescription('Member to ban').setRequired(true))
            .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false).setMaxLength(500)))
        .addSubcommand((sub) => sub
            .setName('purge')
            .setDescription('Delete recent messages in this channel')
            .addIntegerOption((o) => o.setName('amount').setDescription('Messages to delete (1-100)').setRequired(true).setMinValue(1).setMaxValue(100))
            .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false).setMaxLength(500))),

    async execute(interaction) {
        try { await interaction.deferReply({ ephemeral: true }); } catch (e) { /* already acked */ }
        const sub = interaction.options.getSubcommand();
        const guildConfig = await getGuildConfig(interaction.guild.id);
        const modRoleIds = guildConfig?.modRoleId ? [guildConfig.modRoleId] : [];
        if (!hasStaffPermissions(interaction.member, modRoleIds)) {
            return respondFirst(interaction, { content: '❌ Only support staff or moderators can use moderation commands.', ephemeral: true });
        }

        const reasonText = reason(interaction);

        try {
            if (sub === 'purge') {
                const amount = interaction.options.getInteger('amount');
                const deleted = await interaction.channel.bulkDelete(amount, true);
                const count = deleted?.size ?? amount;
                await respondFirst(interaction, { content: `🧹 Deleted ${count} message(s).`, ephemeral: true });
                await logModAction(interaction, 'PURGE', { id: interaction.channel.id, tag: `#${interaction.channel.name || interaction.channel.id}` }, reasonText, `${count} messages in <#${interaction.channel.id}>`);
                return;
            }

            const user = interaction.options.getUser('user');
            if (!user) return respondFirst(interaction, { content: '❌ User not found.', ephemeral: true });
            if (user.id === interaction.user.id) return respondFirst(interaction, { content: '❌ You cannot moderate yourself.', ephemeral: true });
            if (user.id === interaction.client.user.id) return respondFirst(interaction, { content: '❌ I cannot moderate myself.', ephemeral: true });
            if (interaction.guild.ownerId && user.id === interaction.guild.ownerId) {
                return respondFirst(interaction, { content: '❌ The server owner cannot be moderated.', ephemeral: true });
            }

            const member = await resolveTargetMember(interaction, user);

            if (sub === 'warn') {
                let dmNote = 'DM could not be delivered (closed DMs).';
                try {
                    await user.send(`⚠️ You were warned in **${interaction.guild.name}**.\nReason: ${reasonText}\nModerator: ${interaction.user.tag}`);
                    dmNote = 'DM delivered.';
                } catch (e) { /* closed DMs */ }
                await logModAction(interaction, 'WARN', user, reasonText, dmNote);
                return respondFirst(interaction, { content: `⚠️ Warned ${user} — ${reasonText} (${dmNote})`, ephemeral: true });
            }

            if (!member) return respondFirst(interaction, { content: '❌ That member is not in this server (or I cannot fetch them).', ephemeral: true });

            if (sub === 'timeout') {
                if (member.timeoutable === false) return respondFirst(interaction, { content: '❌ I cannot timeout that member (role hierarchy/permissions).', ephemeral: true });
                const minutes = interaction.options.getInteger('minutes');
                await member.timeout(minutes * 60 * 1000, reasonText);
                await logModAction(interaction, 'TIMEOUT', user, reasonText, `${minutes} minute(s)`);
                return respondFirst(interaction, { content: `⏱️ Timed out ${user} for ${minutes} minute(s). Reason: ${reasonText}`, ephemeral: true });
            }

            if (sub === 'kick') {
                if (member.kickable === false) return respondFirst(interaction, { content: '❌ I cannot kick that member (role hierarchy/permissions).', ephemeral: true });
                await member.kick(reasonText);
                await logModAction(interaction, 'KICK', user, reasonText);
                return respondFirst(interaction, { content: `👢 Kicked ${user}. Reason: ${reasonText}`, ephemeral: true });
            }

            if (sub === 'ban') {
                if (member.bannable === false) return respondFirst(interaction, { content: '❌ I cannot ban that member (role hierarchy/permissions).', ephemeral: true });
                await member.ban({ reason: reasonText });
                await logModAction(interaction, 'BAN', user, reasonText);
                return respondFirst(interaction, { content: `🔨 Banned ${user}. Reason: ${reasonText}`, ephemeral: true });
            }

            return respondFirst(interaction, { content: '❌ Unknown moderation subcommand.', ephemeral: true });
        } catch (error) {
            console.error('Moderation command failed:', String(error?.message || error).slice(0, 300));
            const msg = `❌ Failed to ${sub}: ${String(error?.message || 'unknown error').slice(0, 300)}`;
            try {
                return await respondFirst(interaction, { content: msg, ephemeral: true });
            } catch (e2) {
                return interaction.followUp?.({ content: msg, ephemeral: true });
            }
        }
    },
};
