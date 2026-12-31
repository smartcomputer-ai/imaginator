#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { exportGrid } from './cli-export.mjs';

const base = (process.env.IMAGINATOR_URL || 'http://127.0.0.1:8101').replace(/\/+$/, '');
const help = `Usage: scripts/cli.mjs [--json] COMMAND [OPTIONS]

  help | -h | --help
  models                                  List model IDs and prices
  collections                             List grids and progress
  get SLUG                                Inspect the grid and outputs
  create SLUG [--title TEXT] [--defaults JSON] [--live]
  add-model SLUG MODEL [--id COLUMN] [--count N] [--settings JSON]
  add-prompt SLUG TEXT|- [--settings JSON] [--inputs JSON] [--columns a,b] [--paused]
  pause SLUG | resume SLUG
  wait SLUG [--timeout SECONDS]           Wait up to 300s for terminal progress
  export SLUG DIR                         Save originals, manifest and contact-sheet.html
  call [COMMAND [JSON|-|@FILE]]           Discover API or POST a command

Creation defaults to paused. Live edits and resume can incur charges.
--json emits compact JSON. Use -- before a prompt starting with a dash.
IMAGINATOR_URL defaults to http://127.0.0.1:8101. Optional IMAGINATOR_API_KEY.
See docs/CLI.md for examples and exit codes.`;

const args = process.argv.slice(2);
let json = args.includes('--json');

async function request(path, body, signal = AbortSignal.timeout(150_000)) {
  const headers = {};
  if (process.env.IMAGINATOR_API_KEY) headers.Authorization = 'Bearer ' + process.env.IMAGINATOR_API_KEY;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers, body: JSON.stringify(body), signal, redirect: 'error',
  });
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error?.message || response.statusText), {
      status: response.status, code: error?.code, issues: error?.issues,
    });
  }
  return response;
}

async function call(name, body = {}, signal) {
  if (!/^[a-zA-Z]+\.[a-zA-Z]+$/.test(name)) throw new Error('Expected a command such as collections.get');
  return (await request('/api/' + name, body, signal)).json();
}

async function wait(collection, seconds) {
  const duration = Number(seconds) * 1000;
  if (!Number.isSafeInteger(duration) || duration < 1 || duration > 2147483647)
    throw new Error('Expected a positive timeout in seconds (maximum 2147483)');
  const signal = AbortSignal.timeout(duration);
  const end = performance.now() + duration;
  try {
    let view = await call('collections.get', { collection }, signal);
    while (view.progress.state === 'running') {
      const timeoutMs = Math.max(0, Math.min(30000, Math.floor(end - performance.now())));
      view = await call('collections.wait', { collection, cursor: view.cursor, timeoutMs }, signal);
    }
    const { cursor, progress, queued, inFlight } = view;
    if (!progress.allSucceeded) process.exitCode = 2;
    return { collection, cursor, progress, queued, inFlight };
  } catch (error) {
    if (!signal.aborted) throw error;
    process.exitCode = 3;
    throw new Error('Timed out waiting for ' + collection);
  }
}

function integer(value) {
  if (!Number.isSafeInteger(Number(value)) || Number(value) < 1) throw new Error('Expected a positive count');
  return Number(value);
}

function decode(value) {
  return value === undefined ? undefined : JSON.parse(value);
}

async function run() {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' }, json: { type: 'boolean' },
      live: { type: 'boolean' }, paused: { type: 'boolean' },
      ...Object.fromEntries(['title', 'defaults', 'id', 'count', 'settings', 'inputs', 'columns', 'timeout']
        .map(key => [key, { type: 'string' }])),
    },
  });
  json = !!values.json;
  const [command, slug, arg] = positionals;
  if (values.help || !command || command === 'help') return json ? { help } : help;
  function check(n, allowed = []) {
    if (positionals.length !== n + 1) throw new Error('Wrong arguments for ' + command + '. See --help');
    for (const key of Object.keys(values))
      if (key !== 'json' && !allowed.includes(key)) throw new Error('Unexpected --' + key + ' for ' + command);
  }
  const { title, defaults, live, id, count, settings, inputs, columns, paused, timeout } = values;
  const collection = slug;
  switch (command) {
    case 'models':
      check(0);
      return call('models.list');
    case 'collections':
      check(0);
      return call('collections.list');
    case 'get':
    case 'pause':
    case 'resume':
      check(1);
      return call('collections.' + command, { collection });
    case 'create':
      check(1, ['title', 'defaults', 'live']);
      return call('collections.create', { slug, title, defaults: decode(defaults), status: live ? 'live' : 'paused' });
    case 'add-model':
      check(2, ['id', 'count', 'settings']);
      return call('columns.add', { collection, model: arg, id,
        count: count === undefined ? undefined : integer(count), settings: decode(settings) });
    case 'add-prompt': {
      check(2, ['settings', 'inputs', 'columns', 'paused']);
      const prompt = arg === '-' ? await text(process.stdin) : arg;
      const row = { prompt, settings: decode(settings), inputs: decode(inputs), columns: columns?.split(','), paused };
      return call('rows.add', { collection, rows: [row] });
    }
    case 'wait':
      check(1, ['timeout']);
      return wait(collection, timeout ?? 300);
    case 'export':
      check(2);
      return exportGrid(await call('collections.get', { collection }), arg, request);
    case 'call': {
      check(Math.min(2, positionals.length - 1));
      if (slug === undefined) return (await request('/api')).json();
      let source = arg ?? '{}';
      if (source === '-') source = await text(process.stdin);
      else if (source.startsWith('@')) source = await readFile(source.slice(1), 'utf8');
      const body = decode(source);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Expected a JSON object');
      return call(slug, body);
    }
    default:
      throw new Error('Unknown command ' + command + '. See --help');
  }
}

function display(result) {
  if (json) return JSON.stringify(result);
  if (typeof result === 'string') return result;
  if (result.models) {
    const lines = result.models.map(m => [m.id, m.name, m.pricing, m.notRecommended].filter(Boolean).join('\t'));
    if (result.problem) lines.unshift('Warning: ' + result.problem);
    return lines.join('\n') || 'No models';
  }
  if (result.collections) return result.collections.map(c =>
    [c.slug, c.status, c.progress, c.succeeded + '/' + c.cells, c.title].join('\t')).join('\n') || 'No collections';
  return JSON.stringify(result, null, 2);
}

try {
  console.log(display(await run()));
} catch ({ message, code, issues, status, cause }) {
  const detail = cause?.message ? message + ': ' + cause.message : message;
  console.error(json ? JSON.stringify({ error: { message: detail, code, issues, status } })
    : [status, code, detail, issues && JSON.stringify(issues)].filter(Boolean).join(' '));
  process.exitCode ||= 1;
}
