const fetch = global.fetch;

async function callLlm(messages, options = {}) {
    const baseUrl = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
    const apiKey = process.env.OPENAI_API_KEY;
    const model = process.env.OPENAI_MODEL;

    if (!model) {
        throw new Error('Configuration Error: OPENAI_MODEL environment variable is not set. Please configure a valid model name in .env.');
    }

    if (!apiKey) {
        throw new Error('Configuration Error: OPENAI_API_KEY environment variable is not set.');
    }

    if (!Array.isArray(messages)) {
        throw new Error('Invalid argument: messages must be an array of { role, content } objects.');
    }

    for (const msg of messages) {
        if (!msg || !['system', 'user', 'assistant'].includes(msg.role) || typeof msg.content !== 'string') {
            throw new Error('Invalid message format: each message must have a valid role ("system", "user", "assistant") and string content.');
        }
    }

    const timeoutMs = options.timeoutMs || 30000;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model: model,
                messages: messages,
                temperature: options.temperature ?? 0.7,
                max_tokens: options.maxTokens ?? 1000
            }),
            signal: controller.signal
        });

        clearTimeout(timeoutId);

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`LLM API error status ${response.status}: ${errorText}`);
        }

        const data = await response.json();
        const choice = data.choices?.[0];
        const content = choice?.message?.content;
        if (Array.isArray(content)) {
            return content.map((part) => (typeof part === 'string' ? part : part?.text || part?.content || '')).join('');
        }
        if (typeof content === 'string') return content;
        if (typeof choice?.text === 'string') return choice.text;
        if (typeof choice?.delta?.content === 'string') return choice.delta.content;
        return '';
    } catch (err) {
        clearTimeout(timeoutId);
        if (err.name === 'AbortError') {
            throw new Error(`LLM request timed out after ${timeoutMs}ms`);
        }
        throw err;
    }
}

module.exports = {
    callLlm
};
