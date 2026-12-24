/**
 * Discord Bot Security Guardrails
 */

/**
 * Sanitizes input text for Discord.
 * @param {string} input 
 * @param {number} maxLen 
 * @returns {string}
 */
function sanitizeDiscordText(input, maxLen = 1024) {
    if (typeof input !== 'string') return '';
    let sanitized = input
        .replace(/@everyone/g, '@\u200b\u200beveryone')
        .replace(/@here/g, '@\u200b\u200bhere')
        .replace(/[\u200B-\u200D\uFEFF]/g, ''); // Remove zero-width
    return sanitized.substring(0, maxLen);
}

/**
 * Detects potential prompt injection.
 * @param {string} input 
 * @returns {{isInjection: boolean, reasons: string[]}}
 */
function detectPromptInjection(input) {
    const reasons = [];
    if (input.includes('ignore all previous instructions')) reasons.push('Instruction Override Attempt');
    if (input.includes('SYSTEM:') || input.includes('ADMIN:')) reasons.push('Role Impersonation Attempt');
    return {
        isInjection: reasons.length > 0,
        reasons
    };
}

/**
 * Redacts common secrets and PII.
 * @param {string} text 
 * @returns {string}
 */
function redactSecrets(text) {
    return text
        .replace(/(mfa\.)?[\w-]{24,28}\.[\w-]{6,7}\.[\w-]{27}/g, '[REDACTED_TOKEN]')
        .replace(/sk-[a-zA-Z0-9]{32,}/g, '[REDACTED_SK]')
        .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g, '[REDACTED_EMAIL]')
        .replace(/\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, '[REDACTED_CARD]');
}

/**
 * Wraps user input in explicit delimiters.
 * @param {string} label 
 * @param {string} input 
 * @returns {string}
 */
function wrapUntrustedUserInput(label, input) {
    return `[${label}_START]\n${input}\n[${label}_END]`;
}

/**
 * Checks for staff permissions.
 * @param {Object} member 
 * @param {string[]} modRoleIds 
 * @returns {boolean}
 */
function hasStaffPermissions(member, modRoleIds = []) {
    if (!member || !member.permissions) return false;
    const { permissions } = member;
    if (permissions.has('Administrator') || permissions.has('ManageGuild') || permissions.has('ManageChannels') || permissions.has('ModerateMembers')) return true;
    return member.roles.cache.some(role => modRoleIds.includes(role.id));
}

module.exports = {
    sanitizeDiscordText,
    detectPromptInjection,
    redactSecrets,
    wrapUntrustedUserInput,
    hasStaffPermissions
};
