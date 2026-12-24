'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { SlashCommandBuilder } = require('discord.js');

const BOT_ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(BOT_ROOT, 'src');
const SCHEMA_PATH = path.join(BOT_ROOT, 'prisma', 'schema.prisma');
const INDEX_PATH = path.join(SRC_DIR, 'index.js');
const VALIDATE_PATH = path.join(SRC_DIR, 'validate.js');
const PACKAGE_PATH = path.join(BOT_ROOT, 'package.json');

test('all src/*.js files pass node -c syntax check', () => {
    const jsFiles = fs
        .readdirSync(SRC_DIR)
        .filter((file) => file.endsWith('.js'))
        .sort();

    assert.ok(jsFiles.length > 0, 'Expected at least one .js file in src/');

    for (const file of jsFiles) {
        const fullPath = path.join(SRC_DIR, file);
        assert.doesNotThrow(
            () => execFileSync(process.execPath, ['-c', fullPath], { stdio: 'pipe' }),
            `Syntax check (node -c) failed for src/${file}`
        );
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

    const commands = vm.runInNewContext(`(${commandsMatch[1]})`, { SlashCommandBuilder });
    assert.ok(Array.isArray(commands) && commands.length > 0, 'Expected non-empty commands array');

    let stringOptionCount = 0;
    for (const cmd of commands) {
        for (const opt of cmd.options ?? []) {
            if (opt.type === 3) { // ApplicationCommandOptionType.String
                stringOptionCount += 1;
                assert.equal(
                    typeof opt.max_length,
                    'number',
                    `/${cmd.name} option "${opt.name}" is missing max_length in serialized payload`
                );
                assert.ok(
                    opt.max_length >= 1 && opt.max_length <= 500,
                    `/${cmd.name} option "${opt.name}" has max_length=${opt.max_length}, expected 1..500`
                );
            }
        }
    }

    assert.equal(stringOptionCount, optionMatches.length, 'Mismatch between static and serialized string option counts');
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

    assert.doesNotThrow(
        () => execFileSync(process.execPath, ['-c', VALIDATE_PATH], { stdio: 'pipe' }),
        'node -c failed for src/validate.js'
    );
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
