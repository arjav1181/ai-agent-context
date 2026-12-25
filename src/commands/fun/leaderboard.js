const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function respondFirst(interaction, payload) {
    if (interaction.deferred || interaction.replied) {
        const { ephemeral, ...rest } = payload;
        return interaction.editReply(rest);
    }
    return interaction.reply(payload);
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('leaderboard')
        .setDescription('Show the top fun scores (trivia + Tic Tac Toe) in this server'),

    async execute(interaction) {
        if (!interaction.guild) {
            return interaction.reply({ content: '❌ /leaderboard only works inside a server.', ephemeral: true });
        }
        try { await interaction.deferReply({ ephemeral: false }); } catch (e) { /* already acked */ }
        try {
            const rows = await prisma.memberGameSession.findMany({
                where: { guildId: interaction.guild.id, gameType: 'fun-ai' },
                orderBy: { score: 'desc' },
                take: 10,
            });
            const lines = [];
            for (let i = 0; i < rows.length; i++) {
                const row = rows[i];
                let label = `<@${row.userId}>`;
                try {
                    const cached = interaction.guild.members?.cache?.get?.(row.userId);
                    if (cached?.user?.username) label = cached.user.username;
                } catch (e) { /* fallback to mention */ }
                let wins = 0; let streak = 0;
                try { const st = JSON.parse(row.stateJson || '{}'); wins = st.wins || 0; streak = st.streak || 0; } catch (e) { /* ignore */ }
                lines.push(`#${i + 1}. ${label} — ⭐ ${row.score || 0} pts${wins ? ` · 🏆 ${wins} wins` : ''}${streak ? ` · 🔥 streak ${streak}` : ''}`);
            }
            const embed = new EmbedBuilder()
                .setTitle(`🏆 Leaderboard — ${interaction.guild.name}`)
                .setDescription(lines.length ? lines.join('\n') : 'Abhi leaderboard khaali hai — trivia/Tic Tac Toe khelke pehle points banao!')
                .setColor(0xFEE75C)
                .setFooter({ text: 'Trivia + Tic Tac Toe + fun scores' })
                .setTimestamp();
            return respondFirst(interaction, { embeds: [embed], allowedMentions: { parse: ['users'] } });
        } catch (error) {
            console.error('Leaderboard failed:', String(error?.message || error).slice(0, 250));
            return respondFirst(interaction, { content: '❌ Leaderboard load nahi ho paya. Thodi der baad try karna.', ephemeral: true });
        }
    },
};
