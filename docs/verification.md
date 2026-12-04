# Verification

```bash
bun skills/state-art/scripts/state-art.ts verify \
  --root . --store .state-art/store.json --chart <id>
```

`--all` verifies every chart. `--out <dir>` changes where generated models go (default `.state-art/verify`). The command prints JSON and exits non-zero when any check fails.

## Structural checks

Always run, no external tools needed:

- Edges must reference known nodes.
- A `decision` needs at least one incoming edge, at least two outgoing edges, and both a `Yes` and a `No` branch (three edges total).
- At least one `exit` must exist and be reachable from an entry or indegree-zero node.
- A node that is neither `exit` nor `error` cannot be a dead end.

## TLA+

The chart becomes a module where nodes are locations and edges are `Next` disjuncts:

```tla
Init == loc \in {"start"}

Next ==
    \/ (loc = "start" /\ loc' = "check")
    \/ (loc = "check" /\ loc' = "done")

Spec == Init /\ [][Next]_loc /\ WF_loc(Next)

Progress == ExitOK \/ HasNext
```

TLC is launched with `CHECK_DEADLOCK FALSE`; `TypeOK` and `Progress` are the invariants. The jar is found from `$TLA_JAR`, `~/.cache/state-art/tla2tools.jar`, `/usr/local/lib/tla2tools.jar` or `/opt/tla2tools.jar`.

## Lean 4

Core Lean only, no Mathlib:

```lean
inductive Node where
  | n_start
  | n_check

inductive Step : Node → Node → Prop
  | e_e1 : Step n_start n_check

def succ : Node → List Node
  | n_start => [n_check]

theorem exits_nonempty : exits ≠ [] := by decide
```

Per decision, the generated file also proves: at least two successors, an incoming edge, a `Yes` branch and a `No` branch. Every declared edge gets its own proof term.

## Results

```json
{
  "ok": true,
  "chartId": "pricing-flow",
  "structural": { "ok": true, "issues": [] },
  "tla": { "ran": true, "ok": true, "output": "Model checking completed. No error has been found." },
  "lean": { "ran": true, "ok": true, "output": "(no diagnostics)" }
}
```

A missing Java or Lean runtime is reported as `ran: false` and does not fail the command; a violation does. The Inspector's **Hashes → Formal Verify** button shows the same result.
