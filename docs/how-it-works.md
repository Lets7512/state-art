# How it works

## One store

Everything lives in `.state-art/store.json`:

```text
StoreDocument
├─ projectRoot, updatedAt
├─ fileHashes[]        whole-file SHA-256 + line count
├─ board               layout, panes, densities, sidebar widths
├─ charts[]            ChartDocument: nodes, edges, groups, notes
├─ scenarios[]         ScenarioDocument: ordered steps across charts
└─ playback            active scenario, step index, speed, follow
```

Writes are atomic: the engine writes a temporary file and renames it. The full shape is in [`skills/state-art/references/schema.md`](../skills/state-art/references/schema.md).

## Source anchors and hash states

Every `sourceRefs` entry stores four hashes:

| Field | Covers |
|---|---|
| `fileSha256` | The whole file when anchored |
| `sliceSha256` | Exactly `[startLine..endLine]` |
| `contextBeforeSha256` | Up to 3 lines above the slice |
| `contextAfterSha256` | Up to 3 lines below the slice |

`status` classifies each anchor:

- **clean**: the slice hash still matches at the recorded lines (or the file is unchanged).
- **shifted**: the identical slice exists elsewhere; the engine reports the nearest candidate. `rehash --auto-relocate` rewrites the range.
- **modified**: the slice content changed.
- **missing**: the file no longer exists.
- **unanchored**: the node has no `sourceRefs`.

Because the hash is over content, reordering imports or adding a banner does not invalidate semantics; it only shifts line numbers.

## The viewer

`serve` starts a local HTTP server and streams changes over Server-Sent Events:

| Endpoint | Purpose |
|---|---|
| `GET /` | The viewer |
| `GET /api/store` | Current store |
| `GET /api/status` | Hash status for every anchor |
| `GET /api/source?file=&start=&end=` | Source or document lines |
| `GET /api/events` | SSE: `store_updated`, `board_updated`, `playback_updated` |
| `PUT /api/board` | Replace the pane layout |
| `PUT /api/layout` | Persist sidebar widths |
| `PUT /api/positions` | Persist dragged node coordinates |
| `POST /api/pane` | open, split, focus, swap, resize, zoom, density, select, expand, close |
| `POST /api/scenario` | upsert, generate, load, play, pause, next, prev, step, reset |
| `POST /api/verify` | Structural + TLC + Lean for a chart |

Every UI action maps to one of these calls, so an agent can drive the same viewer with the CLI.

## Panes

- `columns`, `rows`, `grid` or `focus` layout.
- Each pane has its own chart, density, expansion set and camera.
- **Compact** hides nodes tagged `detail-only`, but re-includes the direct neighbours of a visible decision so its input + Yes + No stay visible.
- **Detailed** shows all nodes, contracts, invariants, effects, and full edge pills.
- `DRILL >` changes the pane's chart; `EXPAND` renders the child chart inside the node.

## Sequence charts

A chart with `kind: "sequence"` reads the same document differently: nodes are participants drawn left to right, and edges are messages drawn top to bottom in `seq` order (authored order is the fallback). The viewer renders participant header boxes, dashed lifelines, activation bars and numbered message arrows. Dashed messages are replies, `from == to` is a self message, `tone` colors the arrow, and in Detailed density a message's `notes` appears as a second label line.

Message lines can carry their own `sourceRefs`, so they are hashed and reported by `edgeId` just like node anchors. Verification checks the sequence structurally (unknown participants, empty chart, duplicate `seq`, unlabeled replies); TLA+ and Lean are skipped because a sequence diagram is not a state machine. `scenario generate` emits one edge step per message.

## Playback

A `ScenarioDocument` is an ordered list of steps. A step targets a `nodeId` or an `edgeId` in a chart, and can carry a title, note, event and `stateVars`.

- Steps clamp at both ends; playback pauses on the last step and the button becomes **Replay**.
- **Follow** switches the pane to the step's chart, centres the target at a minimum 55% zoom, promotes `detail-only` targets to Detailed, and updates the Inspector selection.
- The **Steps** tab lists taken and remaining steps. Each row shows the target, its `ex:` worked example, notes and `stateVars`; clicking a row jumps to it.
