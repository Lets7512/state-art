# state-art JSON Store & Patch Schema (`state-art.store.v1`)

All charts, source anchors, file hashes, and workspace board ordering live in a single JSON file (default `.state-art/store.json`).

## Top-level `StoreDocument`

```json
{
  "version": "state-art.store.v1",
  "projectRoot": "/abs/or/relative/root",
  "updatedAt": "2026-12-02T18:00:00.000Z",
  "fileHashes": {
    "src/auth.ts": {
      "sha256": "...",
      "lineCount": 142,
      "checkedAt": "2026-12-02T18:00:00.000Z"
    }
  },
  "board": {
    "layout": "columns",
    "columns": 2,
    "density": "detailed",
    "syncSelection": true,
    "activePaneId": "pane-1",
    "zoomedPaneId": null,
    "sidebarWidth": 268,
    "inspectorWidth": 360,
    "panes": [
      {
        "id": "pane-1",
        "chartId": "system-overview",
        "density": "compact",
        "selectedNodeId": "auth",
        "selectedEdgeId": null,
        "expandedNodes": ["auth"],
        "collapsedGroups": [],
        "ratio": 1.2
      }
    ]
  },
  "charts": {
    "system-overview": { "...ChartDocument...": true },
    "auth-flow": { "...ChartDocument...": true }
  },
  "scenarios": {
    "happy-login": { "...ScenarioDocument...": true }
  },
  "playback": {
    "scenarioId": "happy-login",
    "stepIndex": 0,
    "playing": false,
    "speedMs": 900,
    "autoNavigate": true
  }
}
```

## `ScenarioDocument` & Playback

Scenarios trace ordered execution paths across charts, nodes, and edges. When `autoNavigate` is true, stepping (`next`, `prev`, `step`, `play`) focuses/opens the target chart in the active pane and highlights the active node/edge in amber plus a banner of `stateVars`.

```json
{
  "id": "happy-login",
  "title": "Happy Login Trace",
  "description": "Walks ingress -> credential check -> MFA -> active session",
  "chartId": "auth-flow",
  "speedMs": 900,
  "steps": [
    {
      "id": "step-1",
      "chartId": "auth-flow",
      "nodeId": "receive-req",
      "title": "Receive request",
      "note": "Schema + rate limit pass",
      "event": "POST /login",
      "stateVars": { "rateBucket": 1, "authenticated": false },
      "tone": "accent"
    },
    {
      "id": "step-2",
      "chartId": "auth-flow",
      "edgeId": "e1",
      "title": "Transition to verify-hash",
      "event": "valid schema",
      "stateVars": { "rateBucket": 1, "authenticated": true }
    }
  ]
}
```

## Live HTTP Endpoints & CLI Control

- `GET /api/store`, `GET /api/status`, `GET /api/source?file=...&start=...&end=...`, `GET /api/events` (SSE: `store_updated`, `board_updated`, `playback_updated`)
- `PUT /api/board` — replace workspace board
- `PUT /api/layout` — persist `{ sidebarWidth, inspectorWidth }` from sidebar splitters
- `POST /api/pane` — herdr-style pane mutation (`open`, `split`, `focus`, `swap`, `resize`, `zoom`, `density`, `select`, `expand`, `close`)
- `POST /api/scenario` — scenario mutation/stepping (`upsert`, `generate`, `load`, `play`, `pause`, `next`, `prev`, `step`, `reset`)
- `POST /api/verify` — run structural checks + TLC + Lean for `{ chartId }` and return `{ ok, structural, tla, lean }`
- `PUT /api/positions` — persist dragged node `(x, y)` coordinates or `{ reset: true }`
## `ChartDocument`

```json
{
  "id": "auth-flow",
  "title": "Authentication & Session Flow",
  "kind": "flowchart",
  "scope": "subsystem",
  "direction": "TB",
  "summary": "Handles credential validation, MFA branching, and token issuance.",
  "compactSummary": "Validate creds -> MFA check -> issue JWT/session",
  "parentChartId": "system-overview",
  "parentNodeId": "auth",
  "tags": ["auth", "security"],
  "groups": [
    { "id": "grp-ingress", "label": "Ingress & Validation", "tone": "accent" }
  ],
  "nodes": [
    {
      "id": "receive-req",
      "label": "Receive Login Request",
      "kind": "entry",
      "group": "grp-ingress",
      "tone": "accent",
      "compactSummary": "Parse email/password payload",
      "example": "token=abc, ip=10.0.0.7 -> ok",
      "summary": "Parses JSON body, enforces schema and rate-limit bucket before DB lookup.",
      "inputs": ["email: string", "password: string", "ip: string"],
      "outputs": ["ValidatedCreds | RateLimitError"],
      "invariants": ["Password never logged", "Rate limit checked before bcrypt"],
      "effects": ["Redis INCR rate:<ip>"],
      "tags": ["auth", "detail-only"],
      "sourceRefs": [
        {
          "file": "src/auth.ts",
          "startLine": 12,
          "endLine": 41
        }
      ],
      "childChartId": "rate-limit-detail"
    }
  ],
  "edges": [
    {
      "id": "e1",
      "from": "receive-req",
      "to": "verify-hash",
      "label": "Yes: valid schema",
      "guard": "rateLimitOk && schemaValid",
      "action": "loadUser(email)",
      "tone": "good",
      "style": "solid"
    }
  ],
  "notes": [
    "Extracted without touching unrelated billing module."
  ],
  "updatedAt": "2026-12-02T18:00:00.000Z"
}
```

### Allowed enums & conventions

- `chart.kind`: `"flowchart" | "statechart" | "system" | "sequence"`
- `chart.scope`: `"codebase" | "subsystem" | "module" | "function" | "fragment"`
- `chart.direction`: `"TB" | "LR"`
- `node.kind`: `"entry" | "step" | "decision" | "state" | "subflow" | "io" | "store" | "loop" | "fork" | "join" | "error" | "exit"`
- `node.tone`: `"default" | "accent" | "good" | "warn" | "bad" | "intent"`
- `node.tags`: arbitrary strings; include `"detail-only"` to hide fine-grained decision/verification nodes in `compact` mode while showing them in `detailed` mode. Compact mode still re-includes the direct neighbours of every visible `decision` node, so each decision keeps its full input + Yes + No edges.
- `node.example`: one-line concrete worked example rendered as an `ex:` chip on the card (e.g. `1.5M samples, 100 failures`).
- `node.sourceRefs[].file`: project-relative path for any code/doc file OR absolute path for external document formats (`.pdf`, `.docx`, `.xlsx`, `.md`, `.markdown`, `.txt`, `.rst`, `.adoc`, `.html`, `.htm`, `.csv`).
- `edge.style`: `"solid" | "dashed"`
- `edge.seq`: `sequence` charts only; 1-based positive integer message order. Authored edge order is the fallback, and duplicate effective `seq` values fail verification.
- `edge.sourceRefs`: optional message anchors (same `SourceRef` shape as nodes) so a message line is SHA-256 tracked; `status` reports them with `edgeId`.
- `edge.label`: start with `"Yes..."` or `"No..."` on `decision` branches for automatic green/red branch pill styling.
- `board.layout`: `"columns" | "rows" | "grid" | "focus"`
- `density`: `"compact"` (overview card layout, hides `detail-only` nodes) | `"detailed"` (full decision/Yes-No levels, invariants, effects, guards & actions)

### Sequence charts

`kind: "sequence"` turns the same document into a sequence diagram: `nodes` are participants (authored left-to-right), `edges` are messages rendered top-to-bottom in `seq` order (dashed = reply, `from == to` = self message). Participants may carry `childChartId` (renders a `DRILL >` chip); message `notes` render as a second label line in `detailed` density.

```json
{
  "id": "checkout-sequence",
  "title": "Checkout Request Sequence",
  "kind": "sequence",
  "scope": "function",
  "direction": "TB",
  "groups": [],
  "nodes": [
    { "id": "client", "label": "Client", "kind": "entry", "tone": "accent" },
    { "id": "api", "label": "Order API", "kind": "step", "tone": "intent" },
    { "id": "db", "label": "Database", "kind": "store" }
  ],
  "edges": [
    {
      "id": "m1", "from": "client", "to": "api", "seq": 1, "label": "POST /checkout",
      "sourceRefs": [{ "file": "checkout.ts", "startLine": 1, "endLine": 1 }]
    },
    {
      "id": "m2", "from": "api", "to": "db", "seq": 2, "label": "findUser(userId)",
      "sourceRefs": [{ "file": "checkout.ts", "startLine": 2, "endLine": 2 }]
    },
    {
      "id": "m3", "from": "db", "to": "api", "seq": 3, "label": "user row", "style": "dashed",
      "sourceRefs": [{ "file": "checkout.ts", "startLine": 2, "endLine": 2 }]
    }
  ],
  "updatedAt": "2026-12-02T18:00:00.000Z"
}
```

## Scenario generation & playback semantics

`scenario generate --chart <id>` (or `POST /api/scenario { "action": "generate", "chartId": ... }`) derives a walkthrough from the chart itself:

- `sequence` charts emit **one edge step per message** ordered by `seq` (authored order as fallback), each with `stateVars.message` and `reply: true` for dashed messages; no node steps are emitted.
- Flowchart/statechart charts walk nodes in document order (the authored flow), one step per node, so tours read `Step 1, Step 2, Decision 1, ...`.
- For `decision` nodes and any `Yes:`/`No:`-labelled edge, an extra **edge step** is emitted so both branches appear in the tour.
- Step titles are numbered; `stateVars` carry `step`, `kind`, `message`, `reply`, or `branch`.

Playback guarantees:

- `next` **clamps** at the last step and pauses; `prev` clamps at 0; `play` on the last step restarts from 0 (`Replay`).
- Every client action includes `scenarioId`, so multiple scenarios cannot leak state into each other.
- Auto-navigate selects the pane already showing the step's chart, otherwise the active pane; a step targeting a `"detail-only"` node promotes that pane to `detailed` density.
- Each step also drives the **Inspector selection**: node steps select that node, edge steps select the edge (guard/action/notes shown), so stepping and clicking stay in sync.
- `Reset` refits the camera and re-centres the first step; toggling **Follow** applies immediately (and persists `autoNavigate`).
- The right-hand Inspector exposes a **Steps** tab (`data-tab="steps"`, auto-focused on Play) showing **Steps Taken** and **Remaining** steps with each node/edge's `example`, notes, `stateVars`, and direct click-to-jump controls.

## Formal verification result

`verify` / `POST /api/verify` writes `.state-art/verify/` and returns:

```json
{
  "ok": true,
  "chartId": "pricing-flow",
  "outDir": "/abs/.state-art/verify",
  "structural": { "ok": true, "issues": [] },
  "tla": { "ran": true, "ok": true, "path": ".../SA_pricing_flow.tla", "cfgPath": ".../SA_pricing_flow.cfg", "output": "Model checking completed. No error has been found." },
  "lean": { "ran": true, "ok": true, "path": ".../pricing_flow.lean", "output": "(no diagnostics)" }
}
```

- `structural`: dangling edges; decisions needing ≥1 incoming edge plus `Yes` and `No` outgoing branches (≥3 edges total); unreachable exits; non-terminal dead ends. Sequence charts check unknown participants, an empty chart, duplicate effective `seq`, and dashed replies with no label or action instead.
- `tla`: nodes → locations, edges → `Next` disjuncts; invariants `TypeOK` and `Progress` (only exits and terminal `error` nodes may be stuck).
- `lean`: core Lean 4 `inductive Step`, `succ`, exit non-emptiness, per-decision totality, and one proof term per declared edge.
- Sequence charts are not state machines: `tla` and `lean` are skipped with `ran: false` and an explanatory `output`; `ok` then depends on `structural` alone.
- `ok` ignores tools that are not installed (`ran: false`) but fails on any structural issue or tool violation.
## `upsert` payload

Pass either a single `ChartDocument`, `{ "charts": [ ... ] }`, or `{ "charts": [...], "board": { ... } }` on stdin or via `--file`:

```sh
bun <skill-dir>/scripts/state-art.ts upsert --store .state-art/store.json --root . --file charts.json
```

`upsert` validates every field, automatically resolves and writes SHA-256 hashes (`fileSha256`, `sliceSha256`, `contextBeforeSha256`, `contextAfterSha256`) for every `sourceRefs[]` entry, and broadcasts live updates if the viewer server is running.

## `patch` payload

Update only modified parts of a chart without rewriting untouched nodes or edges:

```json
{
  "chartId": "auth-flow",
  "setMeta": {
    "summary": "Updated summary after MFA fix"
  },
  "upsertNodes": [
    {
      "id": "verify-hash",
      "label": "Verify Argon2id Hash",
      "kind": "step",
      "compactSummary": "Constant-time Argon2id check",
      "sourceRefs": [{ "file": "src/auth.ts", "startLine": 44, "endLine": 68 }]
    }
  ],
  "removeNodeIds": ["legacy-md5-check"],
  "upsertEdges": [
    { "id": "e1", "from": "receive-req", "to": "verify-hash", "label": "valid" }
  ],
  "removeEdgeIds": ["e-old"],
  "upsertGroups": [],
  "removeGroupIds": []
}
```

Apply via:

```sh
bun <skill-dir>/scripts/state-art.ts patch --store .state-art/store.json --root . --file patch.json
```

## Hash Drift States (`status` / `rehash`)

Each `sourceRefs[]` item stores:
- `file`: path relative to `projectRoot`
- `startLine`, `endLine`: 1-based inclusive line numbers
- `fileSha256`: SHA-256 of the whole file when anchored
- `sliceSha256`: SHA-256 of the exact line slice `[startLine..endLine]`
- `contextBeforeSha256`, `contextAfterSha256`: SHA-256 of up to 3 lines before/after the slice

`status` classifies every node, message, and chart:
- `unanchored`: node/participant has no `sourceRefs` (messages are not counted as unanchored)
- `clean`: `fileSha256` unchanged OR `sliceSha256` still matches at `[startLine..endLine]`
- `shifted`: `sliceSha256` moved elsewhere in the file (lines added/removed above); `rehash --auto-relocate` finds the unique new `[startLine..endLine]` automatically and heals the JSON without invoking an LLM pass
- `modified`: lines inside `sliceSha256` changed (returns `file`, `oldRange`, and the owning `nodeId` or `edgeId`, plus `chartId`)
- `missing`: file no longer exists on disk

Sequence message anchors live on `ChartEdge.sourceRefs` and appear in `status.entries` with an `edgeId` instead of a `nodeId`; they count into `totalRefs` and are healed by the same `rehash --auto-relocate` pass.
