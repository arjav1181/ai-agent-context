const fs = require('fs');
const path = require('path');

/**
 * Dynamically loads all command modules from src/commands/.
 * Each command file must export an object with at least `data` (the command
 * definition) and an `execute(interaction)` function.
 *
 * @param {string} [commandsDir=path.resolve(__dirname, '..', 'commands')]
 * @returns {Array<{ data: any, execute: Function }>}
 */
function loadCommands(commandsDir = path.resolve(__dirname, '..', 'commands')) {
  const commands = [];
  if (!fs.existsSync(commandsDir)) {
    return commands;
  }

  for (const entry of fs.readdirSync(commandsDir)) {
    const fullPath = path.join(commandsDir, entry);

    // Support nested directories per command category (optional).
    if (fs.statSync(fullPath).isDirectory()) {
      commands.push(...loadCommands(fullPath));
      continue;
    }

    // Only load .js files.
    if (!entry.endsWith('.js')) {
      continue;
    }

    try {
      const mod = require(fullPath);
      if (mod && mod.data && typeof mod.execute === 'function') {
        commands.push(mod);
      }
    } catch (error) {
      // Do not fail the whole bot on one bad command file; surface the error
      // to the developer without revealing secrets.
      console.error(`[commandLoader] Failed to load ${fullPath}: ${error.message}`);
    }
  }

  return commands;
}

module.exports = { loadCommands };
