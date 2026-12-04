# Getting started

## First chart

Ask the agent:

> Map this codebase as flowcharts and statecharts.

Or drive the engine yourself. A chart is a JSON document; the smallest useful one has an entry, a step and an exit:

```json
{
  "rootChartId": "hello",
  "charts": [
    {
      "id": "hello",
      "title": "Hello Flow",
      "kind": "flowchart",
      "scope": "module",
      "direction": "TB",
      "nodes": [
        { "id": "start", "label": "Start", "kind": "entry", "sourceRefs": [{ "file": "src/main.ts", "startLine": 1, "endLine": 5 }] },
        { "id": "work", "label": "Do the work", "kind": "step", "sourceRefs": [{ "file": "src/main.ts", "startLine": 7, "endLine": 24 }] },
        { "id": "done", "label": "Done", "kind": "exit", "tone": "good" }
      ],
      "edges": [
        { "id": "e1", "from": "start", "to": "work", "label": "begin" },
        { "id": "e2", "from": "work", "to": "done", "label": "ok", "tone": "good" }
      ]
    }
  ]
}
```

```bash
bun skills/state-art/scripts/state-art.ts upsert \
  --root . --store .state-art/store.json --file charts.json

bun skills/state-art/scripts/state-art.ts serve \
  --root . --store .state-art/store.json --port 4318
```

Open `http://127.0.0.1:4318/`.

## Updating after a change

```bash
bun skills/state-art/scripts/state-art.ts status --root . --store .state-art/store.json
```

- `clean`: reuse the stored chart.
- `shifted`: same content, new line numbers. Run `rehash --auto-relocate`.
- `modified` / `missing`: read only those files and ranges, then `patch` the affected nodes.

```bash
bun skills/state-art/scripts/state-art.ts rehash --root . --store .state-art/store.json --auto-relocate
```

## Adding decisions

A decision must have at least one incoming edge and both a `Yes` and a `No` outgoing edge. Labels starting with `Yes` or `No` get the green/red branch styling automatically.

```json
{
  "id": "check",
  "label": "Within budget?",
  "kind": "decision",
  "example": "spend 1,240 of 2,000"
}
```

```json
[
  { "id": "d1", "from": "prev", "to": "check", "label": "evaluate" },
  { "id": "d2", "from": "check", "to": "ok", "label": "Yes: inside budget", "tone": "good" },
  { "id": "d3", "from": "check", "to": "stop", "label": "No: over budget", "tone": "bad" }
]
```

The rule is checked by `verify` and appears in the Lean obligations.

## Walkthroughs

```bash
# Generate a tour from the graph
bun skills/state-art/scripts/state-art.ts scenario generate \
  --root . --store .state-art/store.json --chart hello --id hello-tour

# Play it
bun skills/state-art/scripts/state-art.ts scenario play --root . --store .state-art/store.json --id hello-tour
```

In the viewer, press **Play**. The **Steps** tab opens and lists what has been taken and what remains, with each step's `ex:` example.

## Verifying

```bash
bun skills/state-art/scripts/state-art.ts verify --root . --store .state-art/store.json --chart hello
```

See [Verification](verification.md) for what each layer checks.

## Removing the store

`.state-art/` is plain JSON. Delete it to start over; nothing else in the project is modified.
