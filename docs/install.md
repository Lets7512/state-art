# Installing state-art

state-art is one plugin with one skill. It runs on [Bun](https://bun.sh) 1.1 or newer and has no runtime dependencies.

## Claude Code

```bash
claude plugin marketplace add Lets7512/state-art
claude plugin install state-art@state-art
```

Start a new session. Ask for a map, or run a command from the skill.

Claude Code treats third-party marketplaces as manual-update by default. Enable auto-update once from `/plugin` → **Marketplaces** → `state-art` → **Enable auto-update**, or update by hand:

```bash
claude plugin update state-art@state-art
```

## omp

```bash
omp plugin marketplace add Lets7512/state-art
omp plugin install state-art@state-art
```

omp checks marketplaces at startup according to the `marketplace.autoUpdate` setting:

| Value | Behavior |
|---|---|
| `off` | Never check |
| `notify` (default) | Check and print how many updates are available |
| `auto` | Check and install updates automatically |

Upgrade by hand with `omp plugin upgrade state-art@state-art`.

## Codex

In the Codex app: **Plugins → Add a marketplace**, enter `Lets7512/state-art`, then install **state-art**.

From a terminal:

```bash
codex plugin marketplace add Lets7512/state-art
codex plugin add state-art@state-art
```

## A working copy

```bash
git clone https://github.com/Lets7512/state-art
cd state-art
bun install
```

Install from the folder so edits apply on the next session:

```bash
claude plugin marketplace add "$PWD"
claude plugin install state-art@state-art
```

Or run the engine directly, without a marketplace:

```bash
bun skills/state-art/scripts/state-art.ts --help
```

## Requirements

| Tool | Needed for |
|---|---|
| Bun ≥ 1.1 | Everything |
| Java + `tla2tools.jar` | TLC model checking (`$TLA_JAR` or `~/.cache/state-art/tla2tools.jar`) |
| Lean 4 on `PATH` | Lean proofs |

Without Java or Lean, verification still runs the structural checks and writes the generated models.

## Removing

```bash
claude plugin uninstall state-art@state-art   # Claude Code
omp plugin uninstall state-art@state-art      # omp
codex plugin remove state-art@state-art       # Codex
```

Removing the plugin leaves `.state-art/` in your project alone; delete it yourself if you no longer want the store.
