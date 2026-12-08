# Commands

Run the engine with `bun skills/state-art/scripts/state-art.ts <command>`. Common flags: `--root <path>` (default `.`), `--store <path>` (default `.state-art/store.json`).

| Command | What it does |
|---|---|
| `init` | Create an empty store |
| `upsert` | Create or replace charts and scenarios from `--file`, `--json` or stdin, and stamp hashes |
| `patch` | Update or remove specific nodes, edges, groups or metadata on one chart |
| `delete` | Remove a chart and detach parent references |
| `status` | Classify every anchor as clean, shifted, modified, missing or unanchored |
| `rehash` | Recompute hashes; `--auto-relocate` repairs shifted line ranges |
| `board` | Set pane order, layout, density and focus; optionally `--serve` |
| `pane` | Live pane control: `list`, `current`, `open`, `split`, `focus`, `swap`, `resize`, `zoom`, `density`, `select`, `expand`, `close` |
| `scenario` | `list`, `upsert`, `generate`, `load`, `play`, `pause`, `next`, `prev`, `step`, `reset` |
| `verify` | Structural checks + TLA+/TLC + Lean 4; sequence charts run structural checks only (`--chart <id>` or `--all`) |
| `list` / `get` | Inspect charts or print one chart / the whole store |
| `serve` | Start the HTTP + SSE viewer |

## Examples

```bash
# Arrange two panes and open the viewer
bun skills/state-art/scripts/state-art.ts board \
  --root . --store .state-art/store.json \
  --panes "checkout-system:detailed,pricing-flow:detailed" \
  --layout columns --serve --port 4318

# Drive a running viewer's panes
bun skills/state-art/scripts/state-art.ts pane split \
  --root . --store .state-art/store.json --dir right --chart payment-flow --density compact

# Inspect hash drift without touching source
bun skills/state-art/scripts/state-art.ts status --root . --store .state-art/store.json

# Verify one chart, writing models to .state-art/verify
bun skills/state-art/scripts/state-art.ts verify \
  --root . --store .state-art/store.json --chart pricing-flow --out .state-art/verify
```

`upsert` accepts a single chart, `{ "charts": [...] }`, or `{ "charts": [...], "scenarios": [...], "board": {...}, "playback": {...} }`.

`kind` is `flowchart`, `statechart`, `system` or `sequence`. For a `sequence` chart, nodes are participants and edges are messages ordered by `seq` (authored order as fallback); `"style": "dashed"` marks a reply, and `sourceRefs` on an edge anchors that message line.

`patch` accepts `{ "chartId": "...", "setMeta": {...}, "upsertNodes": [...], "removeNodeIds": [...], "upsertEdges": [...], "removeEdgeIds": [...] }`, so an agent can rewrite only the nodes whose anchors drifted.
