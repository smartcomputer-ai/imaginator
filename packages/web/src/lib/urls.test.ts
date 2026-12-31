import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetThumbUrl as coreThumbUrl } from '@imaginator/core';
import { refreshAuthStatus } from '@/api/auth';
import { call } from '@/api/client';
import { appUrl, assetThumbUrl, assetUrl, eventsUrl } from './urls';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(['/', '/imaginator/'])('browser base %s', (base) => {
  it('uses the mount for auth and RPC', async () => {
    vi.stubEnv('BASE_URL', base);
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ enabled: false, authenticated: true }))
      .mockResolvedValueOnce(Response.json({ collections: [] }));
    vi.stubGlobal('fetch', fetch);
    await refreshAuthStatus();
    await call('collections.list', {});
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      base + 'api/auth/status',
      base + 'api/collections.list',
    ]);
  });

  it('preserves fragments and encodes event filters', () => {
    vi.stubEnv('BASE_URL', base);
    expect(appUrl('/c/demo#r1/model')).toBe(base + 'c/demo#r1/model');
    expect(eventsUrl()).toBe(base + 'api/events');
    expect(eventsUrl('a & b')).toBe(base + 'api/events?collection=a%20%26%20b');
  });

  it('mounts generated and server-provided assets without losing cache keys', () => {
    vi.stubEnv('BASE_URL', base);
    expect(assetUrl('abc123')).toBe(base + 'assets/abc123');
    expect(assetThumbUrl('abc123')).toBe(base + coreThumbUrl('abc123').slice(1));
    expect(appUrl('/assets/abc123/thumb?v=9')).toBe(base + 'assets/abc123/thumb?v=9');
    expect(appUrl('https://example.org/image')).toBe('https://example.org/image');
  });
});
