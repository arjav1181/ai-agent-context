const { EmbedBuilder } = require('discord.js');

async function handleModAI(interaction) {
    const prompt = interaction.options.getString('prompt');
    await interaction.deferReply({ ephemeral: true });

    // Simulated RAG / Policy Check / Guardrail Pipeline
    const responseEmbed = new EmbedBuilder()
        .setTitle('🤖 Moderator AI Guardrail & Triage Assistant')
        .setColor(0x5865F2)
        .addFields(
            { name: '📥 Question / Prompt', value: prompt },
            { name: '🛡️ Policy Guardrails', value: '✅ Pass (No sensitive token leak or toxic content detected)' },
            { name: '💡 Triage Suggestion', value: 'Tier-1 support query regarding role assignment / channel permissions.' },
            { name: '📝 Recommended Draft Reply', value: '`"Hello! Please ensure you have verified your email address in server settings to claim your member role."`' }
        )
        .setTimestamp();

    await interaction.editReply({ embeds: [responseEmbed] });
}

async function handleFunAI(interaction) {
    const msg = interaction.options.getString('message');

    const funEmbed = new EmbedBuilder()
        .setTitle('🎮 Member Fun AI Agent')
        .setColor(0xEB459E)
        .setDescription(`You said: *" ${msg} "*\n\n🎯 **Mini-Game / Chat Challenge:**\nLet's test your Discord knowledge! Answer this trivia question:\n\n**Question:** *In what year was Discord officially released to the public?*\n\nType your answer below!`)
        .setFooter({ text: 'Fun Session Active' });

    await interaction.reply({ embeds: [funEmbed] });
}

module.exports = {
    handleModAI,
    handleFunAI
};
