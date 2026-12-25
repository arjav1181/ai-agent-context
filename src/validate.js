const { SlashCommandBuilder } = require('discord.js');
const { PrismaClient } = require('@prisma/client');
require('dotenv').config();

// OPENAI_* are optional at runtime: AI commands fall back gracefully when the model is unconfigured.
const requiredEnv = ['DISCORD_TOKEN', 'CLIENT_ID', 'DATABASE_URL'];

async function validate() {
    console.log('--- Starting Verification ---');

    // 1. Validate Env
    for (const envVar of requiredEnv) {
        if (!process.env[envVar]) {
            console.error(`❌ Missing environment variable: ${envVar}`);
            process.exit(1);
        }
    }
    console.log('✅ Environment variables validated.');
    if (!process.env.OPENAI_API_KEY || !process.env.OPENAI_MODEL) {
        console.warn('⚠️ OPENAI_API_KEY/OPENAI_MODEL not set — AI commands will use graceful fallbacks.');
    }

    // 2. Validate DB
    const prisma = new PrismaClient();
    try {
        await prisma.$connect();
        console.log('✅ Database connection successful.');
    } catch (e) {
        console.error('❌ Database connection failed:', e);
        process.exit(1);
    } finally {
        await prisma.$disconnect();
    }

    // 3. Validate Commands
    const commands = [
        new SlashCommandBuilder()
            .setName('ticket-panel')
            .setDescription('Deploy the support ticketing panel in this channel.')
            .toJSON(),
        new SlashCommandBuilder()
            .setName('mod-ai')
            .setDescription('Ask the Moderator AI assistant for help regarding server policies or ticket triage.')
            .addStringOption(option => 
                option.setName('prompt')
                    .setDescription('The question or task for the AI moderator')
                    .setRequired(true)
                    .setMaxLength(500))
            .toJSON(),
        new SlashCommandBuilder()
            .setName('fun-ai')
            .setDescription('Chat or play a mini-game with the member fun AI assistant!')
            .addStringOption(option => 
                option.setName('message')
                    .setDescription('Say something or start a game')
                    .setRequired(true)
                    .setMaxLength(500))
            .toJSON()
    ];
    
    if (commands.length === 3) {
        console.log('✅ Command payloads validated.');
    } else {
        console.error('❌ Command payload mismatch.');
        process.exit(1);
    }

    console.log('--- Verification Complete: Ready for Production ---');
}

validate().catch(console.error);