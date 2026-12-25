// Deploy to Render via API: creates a git-based web service (public repo) if missing,
// syncs env vars, triggers a deploy, and polls until live. If the existing service is
// image-based and IMAGE is set, triggers an image deploy instead.
// Used by GitHub Actions (.github/workflows/deploy.yml); also runnable locally:
//   RENDER_API_KEY=... bun scripts/render-deploy.mjs
// Env values are read from process.env, falling back to a local .env file if present.
// Secrets are never printed (error bodies are scrubbed).
import { readFileSync, existsSync } from 'node:fs';

const API = 'https://api.render.com/v1';
const SERVICE_NAME = 'discord-ticketing-bot';
const IMAGE = process.env.IMAGE || '';
if (!process.env.RENDER_API_KEY) { console.error('RENDER_API_KEY env var is required'); process.exit(1); }

function parseEnvFile(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
const fileEnv = parseEnvFile('.env');
const getEnv = (k) => process.env[k] || fileEnv[k] || '';

const KEYS = [
  'DISCORD_TOKEN', 'CLIENT_ID', 'DATABASE_URL', 'OPENAI_API_KEY',
  'OPENAI_BASE_URL', 'OPENAI_MODEL', 'DISCORD_ALLOWED_GUILD_IDS', 'FUN_AI_GUILD_HOURLY_LIMIT',
];
const envVars = KEYS.filter((k) => getEnv(k)).map((k) => ({ key: k, value: getEnv(k) }));
const secretValues = [...envVars.map((e) => e.value), process.env.RENDER_API_KEY].filter((v) => v && v.length > 3);
function scrub(text) {
  let out = String(text || '');
  for (const s of secretValues) out = out.split(s).join('***');
  return out.slice(0, 1200);
}

const headers = {
  Authorization: `Bearer ${process.env.RENDER_API_KEY}`,
  Accept: 'application/json',
  'Content-Type': 'application/json',
};
async function api(method, path, body) {
  const res = await fetch(`${API}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  return { status: res.status, ok: res.status >= 200 && res.status < 300, json, text };
}

const listRes = await api('GET', '/services?limit=100');
if (!listRes.ok) { console.log('list services failed:', listRes.status, scrub(listRes.text)); process.exit(1); }
const existingEntry = (listRes.json || []).map((s) => s.service || s).find((s) => s.name === SERVICE_NAME);

let serviceId = existingEntry?.id;
let serviceUrl = existingEntry?.serviceDetails?.url || '';

if (!serviceId) {
  const ownersRes = await api('GET', '/owners');
  const ownerList = (ownersRes.json || []).map((o) => o.owner || o);
  const owner = (process.env.RENDER_OWNER_ID ? ownerList.find((o) => o.id === process.env.RENDER_OWNER_ID) : null) || ownerList[0];
  if (!owner?.id) { console.log('no owner found:', ownersRes.status, scrub(ownersRes.text)); process.exit(1); }
  console.log('creating git-based Render service in workspace:', owner.id);
  const createRes = await api('POST', '/services', {
    type: 'web_service',
    name: SERVICE_NAME,
    ownerId: owner.id,
    repo: 'https://github.com/arjav1181/ai-agent-context',
    autoDeploy: 'yes',
    branch: 'main',
    serviceDetails: {
      runtime: 'node',
      envSpecificDetails: {
        buildCommand: 'bun install --frozen-lockfile && bunx prisma generate',
        startCommand: 'bun run src/index.js',
      },
      healthCheckPath: '/health',
      plan: 'free',
      region: 'singapore',
      numInstances: 1,
    },
    envVars,
  });
  console.log('create service status:', createRes.status);
  if (!createRes.ok) { console.log('create error:', scrub(createRes.text)); process.exit(2); }
  const created = createRes.json?.service || createRes.json;
  serviceId = created.id;
  serviceUrl = created.serviceDetails?.url || '';
  console.log('service id:', serviceId);
  console.log('service url:', serviceUrl || '(pending)');
} else {
  console.log('existing service:', serviceId, serviceUrl || '');
  const envRes = await api('PUT', `/services/${serviceId}/env-vars`, envVars);
  console.log('sync env vars status:', envRes.status, envRes.ok ? '' : scrub(envRes.text));
  if (!envRes.ok) process.exit(2);
}

const existingRuntime = existingEntry?.serviceDetails?.runtime;
const triggerBody = existingRuntime === 'image' && IMAGE
  ? { imageUrl: IMAGE, clearCache: 'do_not_clear' }
  : { clearCache: 'do_not_clear' };
const trigger = await api('POST', `/services/${serviceId}/deploys`, triggerBody);
console.log('trigger deploy status:', trigger.status, trigger.ok ? '' : scrub(trigger.text));
let deployId = trigger.json?.id || trigger.json?.deployId || createDeployIdFrom(trigger);
function createDeployIdFrom(obj) { return obj?.json?.deployId || obj?.json?.id || null; }
if (!deployId) {
  const list = await api('GET', `/services/${serviceId}/deploys?limit=5`);
  const first = list.json?.[0];
  deployId = first?.id || first?.deploy?.id;
}
console.log('deploy id:', deployId || '(polling latest)');

const deadline = Date.now() + 12 * 60 * 1000;
let lastStatus = '';
while (Date.now() < deadline) {
  let current = null;
  if (deployId) {
    const one = await api('GET', `/services/${serviceId}/deploys/${deployId}`);
    current = one.json?.deploy || one.json;
  }
  if (!current?.status) {
    const list = await api('GET', `/services/${serviceId}/deploys?limit=5`);
    const first = list.json?.[0];
    current = first?.deploy || first;
    if (current?.id) deployId = current.id;
  }
  const status = current?.status || 'unknown';
  if (status !== lastStatus) { console.log('deploy status:', status); lastStatus = status; }
  if (status === 'live') { console.log('DEPLOY_LIVE url=' + (serviceUrl || '')); break; }
  if (['build_failed', 'update_failed', 'deactivated', 'canceled', 'failed'].includes(status)) {
    console.log('DEPLOY_FAILED terminal status:', status);
    process.exit(3);
  }
  await new Promise((r) => setTimeout(r, 20000));
}
if (lastStatus !== 'live') { console.log('DEPLOY_TIMEOUT last status:', lastStatus); process.exit(4); }
