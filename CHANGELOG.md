# Changelog

## 0.1.2 (2026-12-04)

- **Plugin icon:** added a square 1024 px icon at `.claude-plugin/icon.png` (mirrored for Codex) so `claude plugin validate` reports no icon warning and listings show a mark.

## 0.1.1 (2026-12-04)

- **Docs:** Claude Code treats third-party marketplaces as manual-update until auto-update is enabled for the marketplace; the install guide now says so and still recommends updating by hand or enabling auto-update. Release flow and manifests are unchanged.

## 0.1.0 (2026-12-04)

- **First public release.** Hierarchical flowcharts and statecharts for any codebase or document, backed by one JSON store.
- **SHA-256 source anchors.** Every node and edge can point at exact lines; `status` distinguishes clean, shifted, modified and missing ranges, and `rehash --auto-relocate` heals shifted ranges without an agent pass.
- **Interactive multi-pane viewer.** Panes for any chart and density, draggable splitters, pan/zoom, inline `EXPAND`, `DRILL >`, compact and detailed modes, and an inspector with syntax-highlighted source.
- **Scenario walkthroughs.** Generate or author step traces across charts and edges; play, step, follow and reset; each step drives the Inspector; the **Steps** tab lists steps taken and remaining with their worked examples.
- **Worked examples.** Cards can carry an `ex:` line, and the bundled e-commerce checkout example walks a $184 cart through stacked coupons, tax, inventory, a fraud gate and capture.
- **Formal verification.** Structural checks, a generated TLA+ spec model-checked by TLC, and core Lean 4 proofs for decisions, edges and exits.
- **Marketplace-ready.** Installs from this repo in Claude Code, omp and Codex; `bun run bump <patch|minor|major>` keeps every manifest, badge, changelog and checksum in step so users receive the update.
