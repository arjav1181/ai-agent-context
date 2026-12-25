'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { SlashCommandBuilder } = require('discord.js');
const setupCommand = require('../src/commands/ticketing/setup');
const moderateCommand = require('../src/commands/moderation/moderate');
const swearCommand = require('../src/commands/fun/swear');
const transcriptCommand = require('../src/commands/transcript/transcript');
const leaderboardCommand = require('../src/commands/fun/leaderboard');
const { trySpendLlmCall, getLlmBudgetCount, resetLlmBudget } = require('../src/utils/llmBudget');
const { getAllowedGuildIds, isGuildAllowed } = require('../src/utils/allowlist');

const BOT_ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(BOT_ROOT, 'src');
const SCHEMA_PATH = path.join(BOT_ROOT, 'prisma', 'schema.prisma');
const INDEX_PATH = path.join(SRC_DIR, 'index.js');
const VALIDATE_PATH = path.join(SRC_DIR, 'validate.js');
const PACKAGE_PATH = path.join(BOT_ROOT, 'package.json');

function collectJsFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) return collectJsFiles(fullPath);
        return entry.isFile() && entry.name.endsWith('.js') ? [fullPath] : [];
    });
}

test('all src/**/*.js files pass syntax check (node -c or Bun transpiler)', () => {
    const jsFiles = collectJsFiles(SRC_DIR).sort();

    assert.ok(jsFiles.length > 0, 'Expected at least one .js file in src/');

    if (typeof Bun !== 'undefined') {
        // Under Bun's runtime, `process.execPath -c` would EXECUTE the file — use the transpiler instead.
        const transpiler = new Bun.Transpiler({ loader: 'js' });
        for (const fullPath of jsFiles) {
            assert.doesNotThrow(
                () => transpiler.transformSync(fs.readFileSync(fullPath, 'utf8')),
                `Syntax check failed for ${path.relative(BOT_ROOT, fullPath)}`
            );
        }
    } else {
        for (const fullPath of jsFiles) {
            assert.doesNotThrow(
                () => execFileSync(process.execPath, ['-c', fullPath], { stdio: 'pipe' }),
                `Syntax check (node -c) failed for ${path.relative(BOT_ROOT, fullPath)}`
            );
        }
    }
});

test('src/index.js enforces maxLength <= 500 on every slash command string option', () => {
    const source = fs.readFileSync(INDEX_PATH, 'utf8');

    // Static check: every addStringOption(...) block must declare setMaxLength(n) with 1 <= n <= 500
    const optionMatches = [...source.matchAll(/\.addStringOption\(([\s\S]*?)\)\s*(?=\.add|\.toJSON\(\))/g)];
    assert.ok(optionMatches.length >= 2, `Expected at least 2 string options in src/index.js, found ${optionMatches.length}`);

    for (const match of optionMatches) {
        const block = match[1];
        const maxLenMatch = block.match(/\.setMaxLength\(\s*(\d+)\s*\)/);
        assert.ok(maxLenMatch, `String option missing .setMaxLength(): ${block.trim()}`);
        const maxLen = Number(maxLenMatch[1]);
        assert.ok(maxLen >= 1 && maxLen <= 500, `Expected maxLength between 1 and 500, got ${maxLen}`);
    }

    // Behavioral payload check: evaluate only the `commands` array in an isolated VM (no Discord login)
    const commandsMatch = source.match(/const\s+commands\s*=\s*(\[[\s\S]*?\n\]);/);
    assert.ok(commandsMatch, 'Could not locate `const commands = [...]` in src/index.js');

    const commands = vm.runInNewContext(`(${commandsMatch[1]})`, { SlashCommandBuilder, setupCommand, moderateCommand, swearCommand, transcriptCommand, leaderboardCommand });
    assert.ok(Array.isArray(commands) && commands.length >= 5, 'Expected ticket-panel/mod-ai/fun-ai/setup/moderate commands');

    // Recursively check every string option (including /setup and /moderate subcommands) for a bounded max_length.
    let stringOptionCount = 0;
    const walk = (opts, cmdName) => {
        for (const opt of opts ?? []) {
            if (opt.type === 3) { // ApplicationCommandOptionType.String
                stringOptionCount += 1;
                assert.equal(
                    typeof opt.max_length,
                    'number',
                    `/${cmdName} option "${opt.name}" is missing max_length in serialized payload`
                );
                assert.ok(
                    opt.max_length >= 1 && opt.max_length <= 500,
                    `/${cmdName} option "${opt.name}" has max_length=${opt.max_length}, expected 1..500`
                );
            }
            if (opt.options) walk(opt.options, cmdName);
        }
    };
    for (const cmd of commands) walk(cmd.options, cmd.name);

    assert.ok(stringOptionCount >= optionMatches.length, 'Serialized payload should include at least the inline string options');
});

test('src/validate.js parses cleanly without HTML entity corruption', () => {
    const source = fs.readFileSync(VALIDATE_PATH, 'utf8');

    const htmlEntityPattern = /&(gt|lt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g;
    const foundEntities = source.match(htmlEntityPattern) ?? [];
    assert.deepEqual(
        foundEntities,
        [],
        `Found HTML entity corruption in src/validate.js: ${foundEntities.join(', ')}`
    );

    if (typeof Bun !== 'undefined') {
        const transpiler = new Bun.Transpiler({ loader: 'js' });
        assert.doesNotThrow(
            () => transpiler.transformSync(fs.readFileSync(VALIDATE_PATH, 'utf8')),
            'Transpile failed for src/validate.js'
        );
    } else {
        assert.doesNotThrow(
            () => execFileSync(process.execPath, ['-c', VALIDATE_PATH], { stdio: 'pipe' }),
            'node -c failed for src/validate.js'
        );
    }
});

test('prisma/schema.prisma declares required models', () => {
    const schema = fs.readFileSync(SCHEMA_PATH, 'utf8');
    const requiredModels = ['GuildConfig', 'Ticket', 'TicketMessage', 'MemberGameSession'];

    for (const modelName of requiredModels) {
        const modelRegex = new RegExp(`^model\\s+${modelName}\\s*\\{[\\s\\S]*?^\\}`, 'm');
        assert.match(schema, modelRegex, `Missing Prisma model "${modelName}" in prisma/schema.prisma`);
    }
});

test('package.json is valid JSON with expected entry point and scripts', () => {
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_PATH, 'utf8'));
    assert.equal(pkg.main, 'src/index.js');
    assert.equal(typeof pkg.scripts?.start, 'string');
    assert.equal(typeof pkg.scripts?.validate, 'string');
    assert.equal(typeof pkg.scripts?.['db:push'], 'string');
});

test('guild allowlist parses env and only allows listed guilds', () => {
    const original = process.env.DISCORD_ALLOWED_GUILD_IDS;
    try {
        delete process.env.DISCORD_ALLOWED_GUILD_IDS;
        assert.deepEqual(getAllowedGuildIds(), []);
        assert.equal(isGuildAllowed('111'), false, 'unset allowlist allows nothing');

        process.env.DISCORD_ALLOWED_GUILD_IDS = ' 111, 222,,abc,111 ';
        assert.deepEqual(getAllowedGuildIds(), ['111', '222']);
        assert.equal(isGuildAllowed('222'), true);
        assert.equal(isGuildAllowed('333'), false);
        assert.equal(isGuildAllowed(''), false);
        assert.equal(isGuildAllowed(null), false);
    } finally {
        if (original === undefined) delete process.env.DISCORD_ALLOWED_GUILD_IDS;
        else process.env.DISCORD_ALLOWED_GUILD_IDS = original;
    }
});

test('interactive setup panel builds dropdowns with current selections as defaults', () => {
    const guild = {
        id: 'guild-1',
        channels: {
            cache: new Map([
                ['cat1', { id: 'cat1', name: '🎫 Tickets', type: 4, position: 0 }],
                ['cat2', { id: 'cat2', name: 'Support', type: 4, position: 1 }],
                ['support1', { id: 'support1', name: 'ticket-support', type: 0, position: 0 }],
                ['log1', { id: 'log1', name: 'ticket-log', type: 0, position: 1 }],
                ['voice1', { id: 'voice1', name: 'Lounge', type: 2, position: 2 }],
            ]),
        },
        roles: {
            cache: new Map([
                ['guild-1', { id: 'guild-1', name: '@everyone', position: 0, managed: false }],
                ['botrole', { id: 'botrole', name: 'Ogganger', position: 10, managed: true }],
                ['role-mod', { id: 'role-mod', name: 'Moderator', position: 5, managed: false }],
                ['role-member', { id: 'role-member', name: 'Member', position: 1, managed: false }],
            ]),
        },
    };
    const config = { ticketCategoryId: 'cat1', supportChannelId: 'support1', logChannelId: 'log1', modRoleId: 'role-mod' };
    const panel = setupCommand.buildSetupPanel(guild, config);

    assert.match(panel.embeds[0].data.title, /setup/i);
    const rows = panel.components.map((r) => r.toJSON().components[0]);
    assert.deepEqual(
        rows.map((c) => c.custom_id),
        ['setup_category_select', 'setup_support_select', 'setup_log_select', 'setup_modrole_select', 'setup_finish'],
    );
    const finishRow = panel.components[4].toJSON().components;
    assert.deepEqual(finishRow.map((c) => c.custom_id), ['setup_finish', 'setup_transcript_html_toggle', 'setup_agent_here', 'setup_ttt_here']);
    assert.match(finishRow[1].label, /HTML transcripts: ON/);
    const categoryOptions = rows[0].options;
    assert.equal(categoryOptions.find((o) => o.default)?.value, 'cat1');
    const roleOptions = rows[3].options;
    assert.equal(roleOptions.find((o) => o.default)?.value, 'role-mod');
    assert.ok(!roleOptions.some((o) => o.value === 'botrole'), 'managed bot role must not be offered as mod role');
    assert.ok(!roleOptions.some((o) => o.value === 'guild-1'), '@everyone must not be offered as mod role');
});

test('src/index.js dispatch uses the discord.js 14.29 select-menu API (isStringSelectMenu)', () => {
    // Regression: checking the old isStringSelect() name silently skipped every
    // select-menu interaction (ticket types + setup dropdowns) with no ack.
    const source = fs.readFileSync(INDEX_PATH, 'utf8');
    assert.match(source, /isStringSelectMenu\(\)/, 'must call isStringSelectMenu() for select interactions');
    assert.match(source, /isStringSelectInteraction/, 'dispatch must branch on the computed select flag');
});

test('per-guild LLM budget allows up to the hourly limit, then blocks', () => {
    const original = process.env.FUN_AI_GUILD_HOURLY_LIMIT;
    try {
        resetLlmBudget();
        process.env.FUN_AI_GUILD_HOURLY_LIMIT = '2';
        assert.equal(trySpendLlmCall('guild-budget-test'), true);
        assert.equal(trySpendLlmCall('guild-budget-test'), true);
        assert.equal(getLlmBudgetCount('guild-budget-test'), 2);
        assert.equal(trySpendLlmCall('guild-budget-test'), false);
        assert.equal(trySpendLlmCall('guild-budget-other'), true, 'other guilds have their own window');
    } finally {
        if (original === undefined) delete process.env.FUN_AI_GUILD_HOURLY_LIMIT;
        else process.env.FUN_AI_GUILD_HOURLY_LIMIT = original;
        resetLlmBudget();
    }
});
