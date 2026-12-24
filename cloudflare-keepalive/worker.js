export default {
  async scheduled(event, env, ctx) {
    await keepAlive(env);
  },
  async fetch(request, env, ctx) {
    await keepAlive(env);
    return new Response("Keep-alive trigger executed successfully.", { status: 200 });
  }
};

async function keepAlive(env) {
  const url = env.KEEPALIVE_URL;
  if (!url) {
    console.error("KEEPALIVE_URL environment variable is not set.");
    return;
  }

  console.log(`Sending keep-alive ping to ${url}...`);
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000); // 8-second timeout

    const response = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "Cloudflare Worker Keep-Alive" }
    });

    clearTimeout(timeoutId);

    if (response.ok) {
      console.log(`Keep-alive successful: HTTP ${response.status}`);
    } else {
      console.warn(`Keep-alive returned non-OK status: HTTP ${response.status}`);
    }
  } catch (error) {
    if (error.name === 'AbortError') {
      console.error("Keep-alive request timed out after 8 seconds.");
    } else {
      console.error(`Keep-alive request failed: ${error.message}`);
    }
  }
}
