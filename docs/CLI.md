# Imaginator CLI

Run `./scripts/cli.mjs` from the repository with Node 24. It uses built-in modules and the HTTP API. No package install or MCP configuration is needed.

The default server is `http://127.0.0.1:8101` on Main Workspace. For a separate development server, set `IMAGINATOR_URL=http://127.0.0.1:4747`. Supply the server's bearer key through `IMAGINATOR_API_KEY` only if required. Use a trusted base URL. The client sends that key on API and asset requests and refuses redirects.

## Inspect and plan

```sh
im=./scripts/cli.mjs
"$im" --help
"$im" models
"$im" --json models
"$im" collections
"$im" get prism-test
```

Human-readable lists show model IDs and pricing or collection progress. Use `--json` for one complete compact JSON value on stdout, including model capabilities, settings schemas and any registry problem. Errors go to stderr, also as JSON in this mode.

## Stage a comparison

Choose a model ID from `models` and replace `provider/model` below. The CLI creates **paused** collections by default. This differs from the raw API, where creation defaults to live.

```sh
"$im" create light-study --title 'Light study' --defaults '{"aspectRatio":"1:1"}'
"$im" add-model light-study provider/model --id baseline --count 1
"$im" add-prompt light-study 'A glass prism on paper in morning light'
printf '%s' 'A glass prism at dusk' | "$im" add-prompt light-study - --columns baseline
"$im" --json get light-study
```

Use `--settings JSON` on a model for provider-specific keys, or on a prompt for common settings such as `seed` and `aspectRatio`. Prompt options include `--inputs JSON` for an input array, `--columns a,b` for selected column IDs and `--paused` to hold the row. Stdin preserves newlines. Use `add-prompt SLUG -- '-leading dash'` for literal text starting with a dash.

**Live edits can cost money.** Check the target's status before adding rows or columns. With generation authorized, `"$im" resume light-study` starts missing work. `create SLUG --live` opts into immediate generation on subsequent edits. `pause SLUG` cancels queued work and prevents new calls. Already running calls may finish. Changes can affect live dependent collections.

## Wait and inspect

```sh
"$im" --json wait light-study --timeout 120
"$im" --json call cells.get '{"cell":"light-study/r1/baseline"}'
```

Wait reads the current grid and long-polls with its cursor while `progress.state` is `running`, including work in upstream collections. The overall timeout defaults to 300 seconds. Waiting never resumes or retries work.

| Exit | Meaning |
| --- | --- |
| 0 | Command succeeded. For wait, all included cells succeeded. |
| 1 | Argument, transport, API or filesystem error. |
| 2 | Wait stopped with blocked or incomplete results. Read stdout for `progress.blocked` and `progress.attention`. |
| 3 | Wait deadline expired. Work can continue on the server. |

Inspect `progress.failedAttempts` even after success. An older success can remain current after a failed retry.

## Export existing results

```sh
"$im" --json export light-study ./light-study-review
"$im" --json call collections.export '{"collection":"light-study"}' > structure.json
```

Use a new directory under an existing parent. Export takes a snapshot immediately and downloads every displayed output at original resolution. Open `contact-sheet.html` beside the files for offline review. It labels stale results and shows each prompt. `manifest.json` contains the complete `grid`, including cells without images, and a `files` array mapping filenames to cells and asset IDs. A failed transfer can leave a partial directory. Rerun with a fresh path.

The separate `collections.export` API returns an envelope containing `document` for import, with grid structure and referenced input metadata. It omits generated files.

## Other API operations

```sh
"$im" --json call
"$im" --json call models.list
"$im" --json call collections.get @request.json
printf '%s' '{"collection":"light-study"}' | "$im" --json call collections.get -
```

A bare `call` discovers command names and schemas via `GET /api`. Named calls POST a JSON object to `/api/COMMAND`, defaulting to `{}`. Raw commands can mutate data or incur charges. After an ambiguous network failure, inspect the grid before repeating a write.

Run `node --test scripts/cli.test.mjs` for isolated HTTP fixture tests.
