<div align="center">

<img src="docs/images/logo.svg" alt="state-art logo" width="96" height="64">

# state-art

**See what the code is actually doing.**

An agent reads your codebase or document and draws hierarchical flowcharts, statecharts, and sequence diagrams with exact source anchors. Step through a scenario, compare charts side by side, and check the model with TLA+ and Lean 4.

[![Claude Code plugin](https://img.shields.io/badge/Claude%20Code-plugin-D97757?style=flat-square)](https://claude.com/claude-code)
[![omp plugin](https://img.shields.io/badge/omp-plugin-f86b1d?style=flat-square)](https://github.com/Lets7512/state-art)
[![Codex plugin](https://img.shields.io/badge/Codex-plugin-111?style=flat-square)](docs/install.md#codex)
[![Tests](https://img.shields.io/github/actions/workflow/status/Lets7512/state-art/test.yml?branch=main&style=flat-square&label=tests)](https://github.com/Lets7512/state-art/actions/workflows/test.yml)
[![Version](https://img.shields.io/badge/version-0.2.0-111?style=flat-square)](CHANGELOG.md)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/license-GPL--3.0--or--later-111?style=flat-square)](LICENSE)
[![Bun ≥1.1](https://img.shields.io/badge/bun-%E2%89%A51.1-111?style=flat-square)](https://bun.sh)
[![Zero runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-111?style=flat-square)](#how-it-works)

<a href="#install">Install</a> · <a href="#quick-start">Quick start</a> · <a href="#features">Features</a> · <a href="#see-it-in-action">See it in action</a> · <a href="#how-it-works">How it works</a> · <a href="#formal-verification">Verification</a> · <a href="docs/README.md">Docs</a> · <a href="#faq">FAQ</a>

</div>

<p align="center">
  <img src="docs/images/checkout.png" alt="state-art showing an e-commerce checkout pricing flowchart and payment fraud gate side by side, with decision cards, Yes/No branch labels, worked examples, and the source for apply_promotions() in the inspector">
</p>
<p align="center"><sub>An e-commerce checkout, mapped from <code>checkout.py</code>: promotion stacking and the fraud gate side by side, each decision with its Yes/No branches, worked example, and hashed source.</sub></p>

## Why state-art?

Reading a flow out of code is easy for a minute and hard for a week. The branches drift, the diagram in the doc goes stale, and nobody knows which file still matches it.

state-art keeps the diagram and the code tied together:

- **Flowcharts that stay honest.** Every node can anchor to exact lines. `status` reports `clean`, `shifted`, `modified` or `missing`, and `rehash --auto-relocate` repairs shifted ranges without an agent pass.
- **Two densities, one chart.** **Compact** shows the topology an owner needs; **Detailed** shows decisions, guards, invariants, effects and every `Yes`/`No` branch.
- **Walkthroughs you can replay.** Author a scenario, or generate one from the graph, and step through it while the viewer follows the active node or edge.
- **Request traces too.** A `sequence` chart puts participants on lifelines and numbers every message in `seq` order, with dashed replies, self messages, and message anchors tracked by edge id.
- **A model you can check.** Turn the same chart into a TLA+ spec for TLC and core Lean 4 proofs for decisions, edges and exits.
- **Any input.** Code in a dozen languages, or a PDF, DOCX, XLSX, Markdown or text document, with line/paragraph anchors that survive edits.

## Features

<table>
<tr>
<td width="50%" valign="top">

**🗺️ Drill down without losing the plot**<br>
One system chart at the top, child charts underneath. `DRILL >` steps into a child in the pane; `EXPAND` nests it inline inside the node.

</td>
<td width="50%" valign="top">

**🧭 Side-by-side panes**<br>
Columns, rows, grid or focus layout. Every pane picks its own chart and density, and both sidebars resize with draggable splitters.

</td>
</tr>
<tr>
<td valign="top">

**🔗 SHA-256 anchors that heal**<br>
Line slices, surrounding context and whole-file hashes. A three-line insertion above a block is `shifted`, not `modified`, and one command relocates it.

</td>
<td valign="top">

**🎬 Scenario walkthroughs**<br>
Generate a tour from the topology or author one by hand. Play, step, follow and reset; the Inspector selection and the **Steps** tab follow along.

</td>
</tr>
<tr>
<td valign="top">

**🧪 Formal verification built in**<br>
Structural checks, TLA+ with TLC model checking, and Lean 4 proof obligations, all from the same JSON chart. Runs from the CLI or the Inspector.

</td>
<td valign="top">

**🖥️ Live, local, single file**<br>
One Bun script serves the viewer and syncs panes, charts, scenarios and layouts over HTTP + SSE. Agents drive it with the same commands the UI uses.

</td>
</tr>
</table>

## See it in action

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/images/checkout.png" alt="Pricing decisions and payment fraud gate in detailed mode, with a decision card and its Yes/No branches plus the source inspector">
<p><b>Detailed decisions.</b> Every decision shows its guard, both branches, a worked example and the exact source slice. The fraud gate routes high-risk approvals to <code>REVIEW</code> instead of capturing them.</p>
</td>
<td width="50%" valign="top">
<img src="docs/images/steps.png" alt="The Steps tab listing steps taken and remaining, each with its worked example and state variables">
<p><b>Steps you can audit.</b> The <b>Steps</b> tab lists what has been taken and what remains, with each step's <code>ex:</code> example, notes and state variables. Click any step to jump to it.</p>
</td>
</tr>
</table>

The bundled example is a synthetic e-commerce checkout in `examples/ecommerce-checkout/`: a $184 cart, two stackable coupons, an exclusive coupon, gold loyalty, 8.25% tax, inventory reservation, a gateway result, and a fraud score that decides between auto-capture and manual review.

## Install

You need [Bun](https://bun.sh) 1.1 or newer. The engine has no runtime dependencies.

### Claude Code

```bash
claude plugin marketplace add Lets7512/state-art
claude plugin install state-art@state-art
```

Start a new session and ask for a map. Third-party marketplaces are manual-update by default: enable auto-update once from `/plugin` → **Marketplaces** → `state-art`, or run `claude plugin update state-art@state-art`. Every release changes the version, which is what makes the update visible.

### omp

```bash
omp plugin marketplace add Lets7512/state-art
omp plugin install state-art@state-art
```

omp checks marketplaces on startup according to `marketplace.autoUpdate` (`off`, `notify` or `auto`). To upgrade by hand:

```bash
omp plugin upgrade state-art@state-art
```

### Codex

```bash
codex plugin marketplace add Lets7512/state-art
codex plugin add state-art@state-art
```

Or, in the Codex app: **Plugins → Add a marketplace**, enter `Lets7512/state-art`, then install **state-art**. See [Installing](docs/install.md#codex).

### From a working copy

```bash
git clone https://github.com/Lets7512/state-art
cd state-art
bun install
bun skills/state-art/scripts/state-art.ts serve --store .state-art/store.json --root . --port 4318
```

Then point your agent at the checkout, or open `http://127.0.0.1:4318/`.

## Quick start

1. Open a project in Claude Code, omp or Codex.
2. Ask:
   > Map this codebase as flowcharts and statecharts.

   Or ask for a specific shape:
   > Map the checkout flow, including every decision and both branches.

3. The viewer opens with a system chart. Double-click a node to drill in, or press **Play** to walk the generated scenario.
4. After the code changes:
   > Update the charts.

   Only anchors that moved or changed are re-read; everything else is reused from the store.

### Things to ask

| Ask the agent | Ask the viewer |
|---|---|
| "Map the authentication state machine" | "What happens when a payment is declined?" |
| "Update the chart for the refactor" | "Where is the risk threshold checked?" |
| "Generate a walkthrough of checkout" | "What changes if inventory is short?" |
| "Verify this statechart with TLA+ and Lean" | "Which files implement this decision?" |

## How it works

```mermaid
flowchart LR
    code["Codebase or document"] --> scan["Read files and line ranges"]
    scan --> charts["Charts: nodes, edges, decisions"]
    charts --> anchors["SHA-256 anchors<br/>file + slice + context"]
    anchors --> store[".state-art/store.json"]
    store --> viewer["HTTP + SSE viewer<br/>panes, scenarios, inspector"]
    store --> verify["TLA+ / TLC and Lean 4"]
    viewer -. "update the charts" .-> scan
```

The engine is one Bun script (`skills/state-art/scripts/state-art.ts`) with no runtime dependencies. It owns boundary validation, hashing, the atomic JSON store, the HTTP/SSE server and the SVG viewer. The agent owns the part only a reader can do: deciding what the chart should say.

**Inputs:** TypeScript, JavaScript, Python, Go, Rust, Java, C/C++, plus PDF, DOCX, XLSX, Markdown, text, RST, AsciiDoc and CSV documents. Line numbers are code lines, normalized text lines, PDF text lines, DOCX paragraphs or XLSX rows.

## What it adds to your project

- `.state-art/store.json`: charts, board layout, scenarios and playback state.
- `.state-art/verify/`: generated TLA+ modules, `.cfg` files and Lean 4 files when you verify.
- `.state-art/server.json`: written while a viewer is running; ignored by git.

The store is plain JSON, so it reviews and merges like code. Anchors are content hashes, not timestamps, so a rebase that moves a block does not automatically invalidate it.

## Formal verification

```bash
bun skills/state-art/scripts/state-art.ts verify --store .state-art/store.json --root . --all
```

- **Structural:** dangling edges; decisions need at least one input and both a `Yes` and a `No` branch (three edges total); exits must be reachable; non-exit nodes cannot be dead ends.
- **TLA+:** nodes become locations, edges become `Next` disjuncts, `TypeOK` and `Progress` are checked by TLC. The jar is found via `$TLA_JAR` or `~/.cache/state-art/tla2tools.jar`.
- **Lean 4:** core Lean only, no Mathlib: `inductive Node`, `inductive Step`, `succ`, exit non-emptiness, decision totality, and one proof term per declared edge.

Sequence charts run the structural checks only: TLA+ and Lean are skipped because a sequence diagram is not a state machine.

The Inspector runs the same three checks under **Hashes → Formal Verify**.

## Versioning

Marketplaces only deliver an update when the declared version changes. Every change that ships bumps it in one command:

```bash
bun run bump patch    # 0.1.0 -> 0.1.1
bun run bump minor    # 0.1.0 -> 0.2.0
bun run bump major    # 0.1.0 -> 1.0.0
```

That writes `package.json`, `plugin.json`, `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, the README badge, the `CHANGELOG.md` heading and `CHECKSUMS.txt`. A release test fails if any of them disagree, so a half-bumped version cannot ship. Users then receive the update through Claude Code's plugin updater, `omp plugin upgrade`, or Codex's plugin update.

## Documentation

| | |
|---|---|
| [Installing](docs/install.md) | Claude Code, omp, Codex and a local working copy |
| [Getting started](docs/getting-started.md) | First chart, updating, verifying, removing |
| [How it works](docs/how-it-works.md) | Store, hashes, viewer, panes and scenarios |
| [Commands](docs/commands.md) | Every CLI command and flag |
| [Verification](docs/verification.md) | Structural checks, TLA+ and Lean 4 output |
| [Privacy](docs/privacy.md) | What runs where and what leaves your machine |
| [Development](docs/development.md) | Repo layout, tests, version bumps and releases |

## FAQ

<details>
<summary><b>Does it run code from my project?</b></summary>

No. It reads files and hashes line ranges. It never imports, executes or evaluates your code, and it never runs a build.
</details>

<details>
<summary><b>What happens when the code moves?</b></summary>

`status` compares the stored slice hash at the recorded lines, then searches for the same slice elsewhere. If it moved, the entry is `shifted` and `rehash --auto-relocate` rewrites only the line numbers. If the content changed, it is `modified` and only that chart and node need another read.
</details>

<details>
<summary><b>Is it only for code?</b></summary>

No. PDFs, DOCX, XLSX, Markdown and plain text are anchored the same way, using normalized text lines, paragraphs or sheet rows. That makes specs, papers and runbooks first-class inputs.
</details>

<details>
<summary><b>Do I need TLA+ or Lean installed?</b></summary>

Only to run those checks. Without them, `verify` still runs the structural checks and writes the generated models, reporting `ran: false` for the missing tool. The viewer's Formal Verify button shows the same status.
</details>

<details>
<summary><b>Does it work with several repos?</b></summary>

Yes. Point it at a folder that holds the repos, or at a monorepo. Parent and child charts connect subsystems across folders, and the viewer can show any subset side by side.
</details>

<details>
<summary><b>How do updates reach me?</b></summary>

Through the marketplace that installed the plugin. Claude Code updates when `plugin.json` changes version and auto-update is enabled for the marketplace (otherwise `claude plugin update state-art@state-art`); omp checks according to `marketplace.autoUpdate`; Codex updates through its plugin manager. Only the versioned manifest change triggers an update, which is why every release bumps it.
</details>

## Contributing

Issues and pull requests are welcome. Read [Development](docs/development.md) for the layout, the test command and the release checklist. New behavior needs a test that fails without it.

## License

[GPL-3.0-or-later](LICENSE) © 2026 Omar Ibrahim Sabek
