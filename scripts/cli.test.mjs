import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import { once } from 'node:events';

async function fixture(t, respond = () => ({})) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const source = await text(req);
    const body = source ? JSON.parse(source) : undefined;
    calls.push([req.method, req.url, body, req.headers.authorization]);
    const result = respond(req.url, body, res);
    if (result !== undefined) res.end(JSON.stringify(result));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const directory = await mkdtemp(join(tmpdir(), 'imaginator-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function run(args, input = '', expected = 0) {
    const child = spawn(join(import.meta.dirname, 'cli.mjs'), ['--json', ...args], {
      cwd: directory,
      env: { ...process.env, IMAGINATOR_URL: 'http://127.0.0.1:' + server.address().port + '/',
        IMAGINATOR_API_KEY: 'test-key' },
    });
    const output = Promise.all([once(child, 'close'), text(child.stdout), text(child.stderr)]);
    child.stdin.end(input);
    const [[code], stdout, stderr] = await output;
    assert.equal(code, expected, stderr || stdout);
    const error = code === 1 || code === 3;
    assert.equal(error ? stdout : stderr, '');
    return JSON.parse(error ? stderr : stdout);
  }
  return { calls, run, directory };
}

test('help and invalid options never contact the API', async t => {
  const { calls, run } = await fixture(t);
  assert.match((await run(['--help'])).help, /add-prompt/);
  for (const args of [['create', 'draft', '--liv'], ['resume'], ['add-model', 'a', 'b', '--count', '0'],
    ['add-prompt', 'a', 'b', '--live'], ['call', 'rows.add', '[1]'], ['wait', 'a', '--timeout', 'NaN']])
    assert.ok((await run(args, '', 1)).error.message);
  assert.deepEqual(calls, []);
});

test('maps grid operations and preserves stdin, settings and sparse rows', async t => {
  const { calls, run } = await fixture(t);
  await run(['models']);
  await run(['collections']);
  await run(['create', 'demo', '--title', 'A grid', '--defaults', '{"seed":1}']);
  await run(['add-model', 'demo', 'vendor/test', '--count', '2', '--id', 'test', '--settings', '{"q":2}']);
  await run(['add-prompt', 'demo', '-', '--paused', '--columns', 'test,x'], 'a\nb');
  assert.deepEqual(calls.map(c => c.slice(1, 3)), [
    ['/api/models.list', {}], ['/api/collections.list', {}],
    ['/api/collections.create', { slug: 'demo', title: 'A grid', defaults: { seed: 1 }, status: 'paused' }],
    ['/api/columns.add', { collection: 'demo', model: 'vendor/test', count: 2, id: 'test', settings: { q: 2 } }],
    ['/api/rows.add', { collection: 'demo', rows: [{ prompt: 'a\nb', paused: true, columns: ['test', 'x'] }] }],
  ]);
  assert.ok(calls.every(([method,,,auth]) => method === 'POST' && auth === 'Bearer test-key'));
});

test('discovery and raw calls with file, stdin, inline JSON and service errors', async t => {
  const { calls, run, directory } = await fixture(t, (url, body, res) => {
    if (url === '/api/cells.get') {
      res.statusCode = 404;
      return { error: { code: 'not_found', message: 'missing' } };
    }
    return body ?? { commands: [] };
  });
  assert.deepEqual(await run(['call']), { commands: [] });
  assert.deepEqual(calls[0].slice(0, 2), ['GET', '/api']);
  const source = '{"limit":2}';
  await writeFile(join(directory, 'args.json'), source);
  for (const arg of ['@args.json', '-', source])
    assert.deepEqual(await run(['call', 'assets.list', arg], source), { limit: 2 });
  assert.deepEqual((await run(['call', 'cells.get'], '', 1)).error,
    { code: 'not_found', message: 'missing', status: 404 });
});

test('wait follows opaque cursors even with empty local queues', async t => {
  const { run, calls } = await fixture(t, (_, body) => {
    const done = body.cursor === 'next';
    return { cursor: body.cursor ? 'next' : 'first', queued: 0, inFlight: 0,
      progress: { state: done ? 'settled' : 'running', allSucceeded: done } };
  });
  assert.equal((await run(['wait', 'demo'])).progress.allSucceeded, true);
  assert.deepEqual(calls.slice(1).map(c => [c[1], c[2].cursor]),
    [['/api/collections.wait', 'first'], ['/api/collections.wait', 'next']]);
});

test('blocked and failed grids stop immediately, stalled reads time out', async t => {
  const { run, calls } = await fixture(t, (_, { collection }) => {
    if (collection !== 'stall') return { progress: { state: collection, allSucceeded: false } };
  });
  for (const state of ['blocked', 'settled'])
    assert.equal((await run(['wait', state], '', 2)).progress.state, state);
  assert.match((await run(['wait', 'stall', '--timeout', '0.15'], '', 3)).error.message, /Timed out/);
  assert.equal(calls.length, 3);
});

test('exports multiple originals safely and retains cells without outputs', async t => {
  const { run, directory, calls } = await fixture(t, (url, _, res) => {
    if (url.startsWith('/assets/')) {
      res.setHeader('content-type', 'image/jpeg');
      res.end(Buffer.from([0, 255]));
      return;
    }
    return { title: '<title>', rows: [{ id: 'r1', prompt: '<script>bad()</script>' }], cells: [
      { address: 'demo/r1/a', row: 'r1', column: 'a', outputs: ['abc234', 'abc235'], stale: true, status: 'failed' },
      { outputs: [], status: 'blocked' },
    ] };
  });
  const result = await run(['export', 'demo', 'out']);
  assert.equal(result.outputs, 2);
  const manifest = JSON.parse(await readFile(join(directory, result.manifest)));
  assert.equal(manifest.grid.cells.length, 2);
  assert.deepEqual(await readFile(join(directory, 'out', 'r1-a-2-abc235.jpg')), Buffer.from([0, 255]));
  const html = await readFile(join(directory, result.contactSheet), 'utf8');
  assert.match(html, /STALE/);
  assert.match(html, /&lt;script&gt;/);
  assert.deepEqual(calls[1], ['GET', '/assets/abc234', undefined, 'Bearer test-key']);
  assert.equal((await run(['export', 'demo', 'out'], '', 1)).error.code, 'EEXIST');
});
