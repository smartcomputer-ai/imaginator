import { expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { bootApp } from './helpers.js';

vi.mock('../src/mcp/http.js', () => {
  throw new Error('Disabled MCP must not load the transport');
});

it('requires IMAGINATOR_MCP=1 to enable MCP', () => {
  expect(loadConfig({}, {}).mcpEnabled).toBe(false);
  expect(loadConfig({}, { IMAGINATOR_MCP: '0' }).mcpEnabled).toBe(false);
  expect(loadConfig({}, { IMAGINATOR_MCP: '1' }).mcpEnabled).toBe(true);
});

it('omits disabled MCP from routing and API discovery', async () => {
  const app = await bootApp({ config: { mcpEnabled: false } });
  try {
    expect(app.mcp).toBeUndefined();
    for (const method of ['GET', 'POST', 'DELETE']) {
      expect((await app.http.hono.request('/mcp', { method })).status).toBe(404);
    }
    const index = await app.http.hono.request('/api');
    expect(index.status).toBe(200);
    expect(await index.text()).not.toContain('/mcp');
  } finally {
    await app.stop();
  }
});
