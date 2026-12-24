const http = require('node:http');

function startHealthServer({ port, isReady }) {
    const serverPort = port || Number(process.env.PORT) || 3000;
    
    const server = http.createServer((req, res) => {
        // Parse the requested URL path
        const url = req.url;
        if (url === '/' || url === '/health') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            
            let botReady = false;
            if (typeof isReady === 'function') {
                try {
                    botReady = Boolean(isReady());
                } catch (e) {
                    // ignored
                }
            }
            
            const responseBody = JSON.stringify({
                status: 'ok',
                botReady,
                uptimeSeconds: Math.floor(process.uptime()),
                timestamp: new Date().toISOString()
            });
            res.end(responseBody);
        } else {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Not Found' }));
        }
    });

    server.listen(serverPort, '0.0.0.0', () => {
        console.log(`🏥 Health server running on port ${serverPort}`);
    });

    return server;
}

module.exports = { startHealthServer };
