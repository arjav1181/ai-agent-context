const fs = require('fs');
const path = require('path');

/**
 * Dynamically loads event handlers from a directory.
 * @param {Client} client - The Discord.js client instance.
 * @param {string} eventsPath - The absolute or relative path to the events directory.
 * @returns {Array<string>} - Array of loaded event names.
 */
function loadEvents(client, eventsPath = path.join(__dirname, '../events')) {
    const loadedEvents = [];
    if (!fs.existsSync(eventsPath)) {
        return loadedEvents;
    }

    const eventFiles = fs.readdirSync(eventsPath).filter(file => file.endsWith('.js'));

    for (const file of eventFiles) {
        const filePath = path.join(eventsPath, file);
        const event = require(filePath);

        if (!event || typeof event.name !== 'string') {
            continue;
        }

        const handler = event.execute || event.run;
        if (typeof handler !== 'function') {
            continue;
        }

        if (event.once) {
            client.once(event.name, (...args) => handler(client, ...args));
        } else {
            client.on(event.name, (...args) => handler(client, ...args));
        }

        loadedEvents.push(event.name);
    }

    return loadedEvents;
}

module.exports = {
    loadEvents
};
