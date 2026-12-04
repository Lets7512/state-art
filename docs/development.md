# Development

## Layout

```text
.claude-plugin/        Claude Code manifest + self-marketplace
.codex-plugin/         Codex manifest
.agents/plugins/       Codex marketplace
.omp-plugin/           omp marketplace
plugin.json            Root manifest (omp and other marketplaces)
skills/state-art/
  SKILL.md             The agent workflow
  references/schema.md Exact JSON shapes
  scripts/state-art.ts Engine: CLI, store, hashes, server, viewer, verification
examples/              Runnable example projects used by tests and screenshots
test/                  Bun tests, including release hygiene
tools/                 Version bump and checksums
docs/                  These guides
```

## Run it

```bash
bun install
bun run typecheck
bun test
```

Serve the bundled e-commerce example:

```bash
bun skills/state-art/scripts/state-art.ts upsert \
  --root examples/ecommerce-checkout \
  --store /tmp/state-art-example/store.json \
  --file examples/ecommerce-checkout/charts.json

bun skills/state-art/scripts/state-art.ts serve \
  --root examples/ecommerce-checkout \
  --store /tmp/state-art-example/store.json --port 4318
```

## Tests

- `test/state-art.test.ts`: hashing states, patches, panes, HTTP API, scenarios, verification artifacts.
- `test/multi-language.test.ts`: Python, C++, Java and Rust examples end to end.
- `test/release.test.ts`: versions, marketplaces, skill references, README assets and checksums agree.

Add a failing test before changing behavior, and keep UI claims backed by a real headless-browser check when the change is visual.

## Versioning

Marketplaces ship an update only when the version changes:

```bash
bun run bump patch
```

This updates `package.json`, `plugin.json`, `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, the README badge, `CHANGELOG.md` and `CHECKSUMS.txt` together. `test/release.test.ts` fails if any of them disagree.

## Releasing

1. Move the user-visible notes into `## Unreleased` in `CHANGELOG.md` as you work.
2. `bun run check`.
3. `bun run bump minor` (or `patch` / `major`).
4. Commit, tag `v<version>` and push `--follow-tags`.
5. Publish a GitHub release from the tag with that changelog section.

## Checksums

```bash
bun tools/checksums.ts                      # write
bun tools/checksums.ts --check <installed>  # verify an installed copy
```
