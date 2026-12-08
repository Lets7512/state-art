---
name: state-art
description: Build, navigate, hash-sync, and arrange hierarchical flowcharts, statecharts, and sequence diagrams for any codebase or document (PDF, DOCX, XLSX, Markdown, text). Use when mapping execution flows, state machines, request traces, algorithms, specs, papers, runbooks, or incremental changes side by side in an interactive drill-down viewer.
---

# state-art

Generate and maintain **hierarchical**, **SHA-256 hash-tracked** flowcharts, statecharts, and sequence diagrams backed by a single JSON store (`.state-art/store.json`) for **any codebase or document** (`.ts`, `.py`, `.rs`, `.cpp`, `.java`, `.pdf`, `.docx`, `.xlsx`, `.md`, `.txt`), and open any subset or ordering of charts side by side in the live viewer.

Invoke the engine script via `bun <skill-dir>/scripts/state-art.ts` (or `./scripts/state-art.ts` inside the `state-art` repo). Run `--help` for exact flags.

## Workflow

Work in this order. Do not rebuild charts whose source hashes are still fresh.

1. **Check status before parsing code**
   Run:
   ```sh
   bun <skill-dir>/scripts/state-art.ts status --store .state-art/store.json --root .
   ```
   - Read `.state-art/store.json` (or `list` / `get <chartId>` output) before touching source files.
   - If every chart's `sourceRefs` match current SHA-256 line hashes, reuse the stored charts and skip re-reading unchanged files.
   - If `status` lists **stale** or **drifted** charts/nodes: read ONLY the changed files and reported line ranges (`read` on shifted or edited ranges), then patch ONLY the affected chart/node/edge IDs via `patch`.

2. **Choose scope and granularity (Code or Documents)**
   - **Full codebase or document corpus**: start with a root `system` / `flowchart` chart (`rootChartId`) whose nodes represent subsystems, whitepapers, or sections.
   - **Subsystem / module / paper / manual**: create a child chart linked via `node.childChartId` (set `parentChartId` + `parentNodeId` on the child).
   - **Single function or decision procedure**: create a detailed `flowchart` or `statechart` with explicit `decision` nodes, `Yes` / `No` branched edges (`guard` + `action`), `step`, `state`, `io`, `error`, `loop`, `fork`, `join`, `subflow`, and exact `sourceRefs: [{ file, startLine, endLine }]` anchors (lines in code/Markdown/text, normalized `pdftotext` lines in PDFs, paragraph indices in DOCX, row indices in XLSX). Both project-relative paths and external absolute document paths (`.pdf`, `.docx`, `.xlsx`, `.md`, `.txt`, etc.) are supported.
   - **Request trace / interaction**: create a `sequence` chart. `nodes` are participants authored left-to-right; `edges` are messages with `seq` (1-based order, authored order as fallback), `style: "dashed"` for replies, `from == to` for self messages, and `sourceRefs` on messages anchored by `edgeId`.

   **Sequence authoring recipe:** one `node` per participant (`label` is the lifeline name; `kind` drives the icon text; `childChartId` adds a `DRILL >` chip); one `edge` per message, `from` sender → `to` receiver, numbered with `seq: 1, 2, 3, ...`; replies use `"style": "dashed"` and must carry a `label` or `action` (`tone` colors the arrow, `notes` shows as a second line in detailed density); anchor message lines with `sourceRefs` on the edge, which `status` tracks by `edgeId`.

3. **Capture Compact Overview + Detailed Decision-Level Semantics**
   Every node and edge supports two distinct viewer densities:
   - **Compact Mode** (254px overview card layout): shows primary topology, node label/summary/I-O/ref, hides secondary nodes tagged `"tags": ["detail-only"]`, and shows concise edge labels (`e.label || e.guard`).
   - **Detailed Mode** (304px decision-level layout): shows **all** nodes including `detail-only` branches, multi-line summaries, `inputs`/`outputs`, `invariants`, `effects`, and full `label [guard] / action` edge pills with green/red `Yes`/`No` highlighting.
   - **Hierarchy**: whenever a node encapsulates deeper logic, set `childChartId` pointing to its child chart so the viewer supports double-click / `DRILL >` navigation and inline `EXPAND` / `COLLAPSE` nesting.
   - Reference [`references/schema.md`](references/schema.md) for the exact JSON shape and `upsert` / `patch` payloads.

4. **Hash-save source & document anchors**
   Whenever creating or updating a chart, pass `--root .` (or run `rehash`) so the engine computes and stores:
   - `fileHashes[path]` (raw file SHA-256)
   - `sourceRef.sliceSha256` (hash of normalized `[startLine..endLine]` slice — works uniformly across source code, PDF pages/lines, DOCX paragraphs, XLSX sheet rows, and Markdown/text)
   - `sourceRef.contextBeforeSha256` / `contextAfterSha256` (surrounding line hashes to detect line shifts vs content edits)
   On subsequent edits, `status` detects three distinct states automatically:
   - `clean`: untouched
   - `shifted`: surrounding lines inserted/deleted above the block, slice hash intact — `rehash --auto-relocate` heals line ranges without rewriting charts!
   - `modified` / `missing`: lines inside the anchor changed or file deleted — inspect only those files/ranges and `patch` affected charts.

5. **Drive panes, inline expansion, and scenario walkthroughs**
   By default the viewer opens a single focused pane (`pane-1` on `rootChartId`), and agents or users can open, split, resize, zoom, expand inline, close, or step scenarios live over HTTP/SSE without restarting the server:
   ```sh
   # Herdr-style live pane control (mirrors UI + syncs running viewer via POST /api/pane)
   bun <skill-dir>/scripts/state-art.ts pane split --dir right --chart auth-flow --density detailed
   bun <skill-dir>/scripts/state-art.ts pane expand --pane pane-1 --node auth
   bun <skill-dir>/scripts/state-art.ts pane zoom --pane pane-2 --mode toggle
   bun <skill-dir>/scripts/state-art.ts pane swap --dir left
   bun <skill-dir>/scripts/state-art.ts pane close --pane pane-2

   # Or arrange an explicit multi-pane board in one shot
   bun <skill-dir>/scripts/state-art.ts board \
     --store .state-art/store.json \
     --panes "overview:detailed,auth-flow:compact,session-fsm:detailed" \
     --layout columns \
     --serve --port 4318

   # Author a scenario by hand, or let the engine write one from the chart topology
   bun <skill-dir>/scripts/state-art.ts scenario upsert --file scenario.json
   bun <skill-dir>/scripts/state-art.ts scenario generate --chart auth-flow --speed 1000
   bun <skill-dir>/scripts/state-art.ts scenario generate --all

   # Step/play statechart or flow scenarios across charts & edges
   bun <skill-dir>/scripts/state-art.ts scenario next
   bun <skill-dir>/scripts/state-art.ts scenario play
   ```
   - `--panes` accepts any ordered comma-separated list of `<chartId>` or `<chartId>:<compact|detailed>` entries (duplicates allowed).
   - `--layout`: `columns` (horizontal side-by-side), `rows` (vertical stack), `grid` (auto 2-column or custom `--cols N`), or `focus` (one large primary + secondary strip).
   - Subflow nodes with a `childChartId` expose both **EXPAND** (inline nested diagram inside the current node) and **DRILL >** (step into child chart in the pane).
   - Both left (Hierarchy) and right (Inspector with syntax-highlighted code/document widget) sidebars have draggable splitters that persist widths via `PUT /api/layout`.
   - Playback semantics: steps **clamp** at both ends (never silently wrap), playback auto-pauses on the last step, the Play button becomes **Replay** and restarts from step 0. Every step sends `scenarioId`, so multiple scenarios stay isolated.
   - **Follow** (on by default, `#btn-play-follow`): each step switches the pane to the step's chart, highlights the node/edge, centres it with a minimum 55% zoom, and updates the Inspector selection (node or edge). Steps that target `"tags": ["detail-only"]` nodes automatically promote the pane to `detailed` density. **Reset** refits and re-centres step 1; toggling Follow applies immediately.
   - Cards may carry `example`: a concrete one-line numeric worked example rendered as an `ex:` chip; `scenario generate` plus an authored example scenario can walk a single numeric run end to end.
   - **Steps** sidebar tab (`data-tab="steps"`, auto-opened when pressing Play or opening the Play bar): lists **Steps Taken** and **Remaining** steps in order, with each step's `ex:` worked example, notes, `stateVars`, and playback controls; clicking any step jumps directly to it.

6. **Formal verification (TLA+/TLC and Lean 4)**
   Every chart can be checked mechanically. The engine emits the model plus proof obligations, then runs the available tools:
   ```sh
   bun <skill-dir>/scripts/state-art.ts verify --store .state-art/store.json --root . --chart auth-flow
   bun <skill-dir>/scripts/state-art.ts verify --root . --all
   ```
   - **Structural checks** (always): dangling edges, decisions missing an input (`>=1` incoming) or a `Yes`/`No` branch (`>=3` edges total), unreachable exits, non-terminal dead ends. For `sequence` charts: unknown participants, empty chart, duplicate effective `seq`, and dashed replies with no label or action.
   - **Sequence charts** are not state machines: TLA+/Lean are skipped (`ran: false`, output explains) while structural checks still run and `ok` depends on them.
   - **TLA+** (`.state-art/verify/<MODULE>.tla` + `.cfg`): locations = nodes, transitions = edges, `Spec == Init /\ [][Next]_loc /\ WF_loc(Next)`, invariants `TypeOK` and `Progress` (only exits/terminal errors may be stuck). TLC runs with `CHECK_DEADLOCK FALSE`; the jar is auto-discovered from `$TLA_JAR` or `~/.cache/state-art/tla2tools.jar`.
   - **Lean 4** (`.state-art/verify/<chart>.lean`, core Lean, no Mathlib): `inductive Node`, `inductive Step`, `succ : Node → List Node`, plus proofs that every decision node has ≥2 successors and both a Yes and a No edge exist, that every declared edge is derivable, and that exits are non-empty. Compiled with `lean`.
   - Exit code/JSON `ok` is false when any check fails; TLC/Lean output is reported verbatim (last lines) for triage. The viewer exposes the same run via **Inspector → Hashes → Formal Verify (TLA+/Lean)**, and `scenario generate` via **Generate Walkthrough**.

## Subcommands (quick index)

- `init` — create `.state-art/store.json`
- `upsert` — create or replace charts/scenarios (`--file` or stdin) and automatically compute `sourceRef` hashes
- `patch` — update/remove specific nodes, edges, or metadata on an existing chart without rewriting untouched siblings
- `delete` — remove a chart (and optionally detach parent `childChartId` pointers)
- `status` — verify all `sourceRef` hashes against disk (`clean` / `shifted` / `modified` / `missing`)
- `rehash` — update stored hashes (`--auto-relocate` repairs shifted line ranges automatically when the block content hash still matches nearby lines)
- `board` — set ordered side-by-side panes, layout (`columns | rows | grid | focus`), per-pane density (`compact | detailed`), and active focus; optionally `--serve`
- `pane` — herdr-style pane control (`list`, `current`, `open`, `split`, `focus`, `swap`, `resize`, `zoom`, `density`, `select`, `expand`, `close`) synced live to any running viewer
- `scenario` — manage and control scenario walkthroughs (`list`, `upsert`, `generate`, `load`, `play`, `pause`, `next`, `prev`, `step`, `reset`)
- `verify` — generate and run TLA+/TLC model checking plus Lean 4 proofs (`--chart <id> | --all`, `--out <dir>`)
- `list` / `get` — inspect stored chart IDs, hierarchy tree, or full JSON without loading source files
- `serve` — run the standalone HTTP + SSE interactive viewer server (with live board/chart/pane/scenario/layout sync)

For exact JSON schemas, patch operations, scenario documents, and multi-chart recipes, read [`references/schema.md`](references/schema.md).
