const { AttachmentBuilder } = require('discord.js');
const { createTranscriptBuffers } = require('../services/ticketing/transcriptService');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function logTicketTranscript(channel, ticket, guildConfig) {
    if (!guildConfig?.logChannelId) return;

    try {
        const logChannel = await channel.guild.channels.fetch(guildConfig.logChannelId);
        if (!logChannel) return;

        const messages = await channel.messages.fetch({ limit: 100 });
        const transcriptMessages = messages.reverse().map(m => ({
            author: { username: m.author.username },
            authorId: m.author.id,
            content: m.content,
            createdAt: m.createdAt
        }));

        const { htmlBuffer, plainBuffer } = createTranscriptBuffers(transcriptMessages, {
            id: ticket.id,
            guildId: ticket.guildId,
            authorId: ticket.authorId,
            createdAt: ticket.createdAt
        });

        const files = [new AttachmentBuilder(plainBuffer, { name: `transcript-${ticket.id}.txt` })];
        if (guildConfig.transcriptHtmlEnabled !== false) {
            files.push(new AttachmentBuilder(htmlBuffer, { name: `transcript-${ticket.id}.html` }));
        }
        await logChannel.send({
            content: `📄 Transcript for ticket <#${ticket.channelId}> (Author: <@${ticket.authorId}>)`,
            files,
            allowedMentions: { parse: [] },
        });
    } catch (error) {
        console.error('Failed to generate/log transcript:', String(error?.message || error).slice(0, 300));
    }
}

module.exports = { logTicketTranscript };
