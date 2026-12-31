import { createApp } from './app.js';
import { loadDotenv } from './config.js';

loadDotenv();

const app = createApp();
await app.start();
const url = await app.listen();
app.config.log(`imaginator server listening on ${url}`);
app.config.log(`data dir: ${app.config.dataDir}`);
app.config.log(app.mcp ? 'MCP: enabled at /mcp' : 'MCP: disabled (set IMAGINATOR_MCP=1 to enable)');
app.config.log(app.config.auth ? 'auth: enabled (web password + API key)' : 'auth: disabled (open localhost tool; set AUTH_ENABLED=1 to require a login)');
const { lightspeed, concurrency } = app.config;
app.config.log(`images: ${lightspeed ? `Lightspeed at ${lightspeed.url}, universe ${lightspeed.universe}` : 'mock models (set IMAGINATOR_LIGHTSPEED_URL for real ones)'}; ${app.registry.list().length} models, ${concurrency} at the same time`);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.config.log(`${signal} received; shutting down`);
  const timer = setTimeout(() => process.exit(1), 10_000);
  await app.stop();
  clearTimeout(timer);
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
