---
name: imaginator
description: Use the Imaginator shell CLI to inspect image models, stage prompt comparisons, check grid progress and export existing outputs or contact sheets.
---

# Imaginator

Run `./scripts/cli.mjs --help` from the Imaginator repository. On Main Workspace the repository is `/workspace/brand-design/repos/imaginator`. Use the direct local API on port 8101. Node 24 is sufficient.

- Start with `--json collections`, `--json get SLUG` or `--json models`. Use exact model IDs and check capabilities, pricing and any registry problem.
- Stage a new grid with `create SLUG`, then `add-model SLUG MODEL` and `add-prompt SLUG TEXT`. CLI creation starts paused. Check existing grids before editing. Live edits, resume, retries and downstream updates can spend money. Only trigger generation within the user's authorization.
- Use `--json wait SLUG` for dependency-aware progress. Inspect stdout on exit 2 for blocked or failed cells. On exit 3 check progress again. Avoid automatically repeating writes after timeouts.
- Run `--json export SLUG NEW_DIR` to review existing outputs offline. Check stale flags and missing cells in the manifest before recommending results. Treat experiments as separate from approved assets.
- Discover additional command schemas with `--json call`. Raw calls use server defaults, including live collection creation.

See [CLI usage](docs/CLI.md) for examples, settings, exit codes and export formats.
