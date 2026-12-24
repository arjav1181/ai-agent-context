function escapeHtml(str) {
    if (typeof str !== 'string') return '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function generatePlainTextTranscript(messages) {
    if (!Array.isArray(messages)) return '';
    return messages.map(m => {
        const author = m.author?.username || m.authorId || 'Unknown User';
        const timestamp = m.createdAt ? new Date(m.createdAt).toISOString() : new Date().toISOString();
        const content = m.content || '';
        return `[${timestamp}] ${author}: ${content}`;
    }).join('\n');
}

function generateHtmlTranscript(messages, ticketInfo = {}) {
    if (!Array.isArray(messages)) messages = [];
    
    const ticketId = escapeHtml(ticketInfo.id || 'N/A');
    const guildId = escapeHtml(ticketInfo.guildId || 'N/A');
    const authorId = escapeHtml(ticketInfo.authorId || 'N/A');
    const createdAt = escapeHtml(ticketInfo.createdAt ? new Date(ticketInfo.createdAt).toISOString() : new Date().toISOString());

    const messageRows = messages.map(m => {
        const username = escapeHtml(m.author?.username || m.authorName || m.authorId || 'User');
        const userId = escapeHtml(m.authorId || 'unknown');
        const time = escapeHtml(m.createdAt ? new Date(m.createdAt).toISOString() : new Date().toISOString());
        const content = escapeHtml(m.content || '');

        return `
        <div class="message">
            <div class="message-header">
                <span class="username">${username}</span>
                <span class="user-id">(${userId})</span>
                <span class="timestamp">${time}</span>
            </div>
            <div class="message-content">${content}</div>
        </div>`;
    }).join('\n');

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <title>Ticket Transcript - ${ticketId}</title>
    <style>
        body { font-family: sans-serif; background: #313338; color: #dbdee1; padding: 20px; }
        .container { max-width: 800px; margin: 0 auto; background: #2b2d31; padding: 20px; border-radius: 8px; }
        h1 { color: #f2f3f5; font-size: 24px; border-bottom: 1px solid #3f4147; padding-bottom: 10px; }
        .metadata { margin-bottom: 20px; font-size: 14px; color: #949ba4; }
        .message { margin-bottom: 15px; padding: 10px; background: #313338; border-radius: 6px; }
        .message-header { margin-bottom: 5px; }
        .username { font-weight: bold; color: #5865F2; }
        .user-id { font-size: 12px; color: #949ba4; margin-left: 5px; }
        .timestamp { font-size: 12px; color: #949ba4; float: right; }
        .message-content { white-space: pre-wrap; word-break: break-word; }
    </style>
</head>
<body>
    <div class="container">
        <h1>Ticket Transcript</h1>
        <div class="metadata">
            <p><strong>Ticket ID:</strong> ${ticketId}</p>
            <p><strong>Author ID:</strong> ${authorId}</p>
            <p><strong>Guild ID:</strong> ${guildId}</p>
            <p><strong>Created At:</strong> ${createdAt}</p>
        </div>
        <div class="messages">
            ${messageRows}
        </div>
    </div>
</body>
</html>`;
}

function createTranscriptBuffers(messages, ticketInfo = {}) {
    const plainTextStr = generatePlainTextTranscript(messages);
    const htmlStr = generateHtmlTranscript(messages, ticketInfo);

    return {
        plainBuffer: Buffer.from(plainTextStr, 'utf-8'),
        htmlBuffer: Buffer.from(htmlStr, 'utf-8')
    };
}

module.exports = {
    generatePlainTextTranscript,
    generateHtmlTranscript,
    createTranscriptBuffers
};
