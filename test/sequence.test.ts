import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEmptyStore,
  generateScenarioForChart,
  inspectStoreStatus,
  orderedSequenceMessages,
  parseChartDocument,
  renderViewerHtml,
  runFormalVerification,
  stampStoreHashes,
  structuralChecks,
} from "../skills/state-art/scripts/state-art.ts";

const tempDirs: string[] = [];

const SOURCE_LINES = [
  "export function placeOrder(req: Request) {",
  "  const user = findUser(req.userId);",
  "  const payment = chargeCard(user, req.total);",
  "  saveOrder(user, payment);",
  "  return confirm(payment);",
  "}",
  "",
  "export function refundOrder(id: string) {",
  "  const payment = loadPayment(id);",
  "  return reverseCharge(payment);",
  "}",
];

const SHIFTED_SOURCE_LINES = ["// v2", "// warm cache", "// audit header", ...SOURCE_LINES];

function makeTempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "state-art-sequence-"));
  tempDirs.push(dir);
  writeFileSync(join(dir, "checkout.ts"), SOURCE_LINES.join("\n"), "utf8");
  return dir;
}

function makeSequenceChart(root: string) {
  return parseChartDocument(
    {
      id: "checkout-sequence",
      title: "Checkout Request Sequence",
      kind: "sequence",
      scope: "function",
      direction: "TB",
      summary: "Browser checkout crosses the API, payments, and the database.",
      nodes: [
        { id: "client", label: "Client", kind: "entry", tone: "accent", compactSummary: "Browser" },
        { id: "api", label: "Order API", kind: "step", tone: "intent", compactSummary: "placeOrder()" },
        { id: "db", label: "Database", kind: "store", compactSummary: "users + orders" },
        { id: "payments", label: "Payments", kind: "io", tone: "warn", compactSummary: "charge card" },
      ],
      // Authored out of order on purpose; seq defines the wire order.
      edges: [
        {
          id: "m4",
          from: "api",
          to: "payments",
          seq: 4,
          label: "charge(amount, userId)",
          guard: "user != null",
          tone: "warn",
        },
        {
          id: "m1",
          from: "client",
          to: "api",
          seq: 1,
          label: "POST /checkout",
          action: "placeOrder(req)",
          tone: "accent",
        },
        {
          id: "m2",
          from: "api",
          to: "db",
          seq: 2,
          label: "findUser(userId)",
          sourceRefs: [{ file: "checkout.ts", startLine: 2, endLine: 2 }],
        },
        {
          id: "m5",
          from: "payments",
          to: "api",
          seq: 5,
          label: "payment receipt",
          style: "dashed",
          sourceRefs: [{ file: "checkout.ts", startLine: 3, endLine: 3 }],
        },
        {
          id: "m3",
          from: "db",
          to: "api",
          seq: 3,
          label: "user row",
          style: "dashed",
          notes: "id, email, locale",
          sourceRefs: [{ file: "checkout.ts", startLine: 9, endLine: 9 }],
        },
        { id: "m6", from: "payments", to: "payments", seq: 6, label: "audit(charge)" },
      ],
    },
    root,
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("sequence charts", () => {
  test("parses participants, seq order, and message source refs", () => {
    const root = makeTempProject();
    const chart = makeSequenceChart(root);

    expect(chart.kind).toBe("sequence");
    expect(chart.nodes.map((n) => n.id)).toEqual(["client", "api", "db", "payments"]);
    expect(chart.nodes.find((n) => n.id === "api")?.kind).toBe("step");
    expect(chart.nodes.find((n) => n.id === "payments")?.kind).toBe("io");

    const m1 = chart.edges.find((e) => e.id === "m1");
    expect(m1?.seq).toBe(1);
    expect(m1?.sourceRefs).toBeUndefined();

    const m3 = chart.edges.find((e) => e.id === "m3");
    expect(m3?.seq).toBe(3);
    expect(m3?.style).toBe("dashed");
    expect(m3?.sourceRefs?.[0]).toMatchObject({ file: "checkout.ts", startLine: 9, endLine: 9 });

    const m2 = chart.edges.find((e) => e.id === "m2");
    expect(m2?.sourceRefs?.[0]).toMatchObject({ file: "checkout.ts", startLine: 2, endLine: 2 });
  });

  test("orderedSequenceMessages honours explicit seq and falls back to authored index", () => {
    const chart = parseChartDocument(
      {
        id: "order-chart",
        title: "Order",
        kind: "sequence",
        nodes: [
          { id: "a", label: "A", kind: "entry" },
          { id: "b", label: "B", kind: "step" },
        ],
        edges: [
          { id: "b2", from: "a", to: "b", seq: 2, label: "second written first" },
          { id: "a1", from: "a", to: "b", seq: 1, label: "first" },
          { id: "d4", from: "b", to: "a", label: "fallback index 3" },
          { id: "e5", from: "a", to: "a", label: "fallback index 4" },
        ],
      },
      "/tmp",
    );

    expect(orderedSequenceMessages(chart).map((e) => e.id)).toEqual(["a1", "b2", "d4", "e5"]);
  });

  test("stamps message anchors, reports edgeId, and auto-relocates shifted message refs", async () => {
    const root = makeTempProject();
    const store = createEmptyStore(root);
    store.charts["checkout-sequence"] = makeSequenceChart(root);

    const stamped = await stampStoreHashes(store);
    expect(stamped.updated).toBe(3);

    const cleanReport = await inspectStoreStatus(store);
    expect(cleanReport.overall).toBe("clean");
    expect(cleanReport.totalRefs).toBe(3);
    expect(cleanReport.counts.clean).toBe(3);
    // Participants without refs are unanchored, not a failure.
    expect(cleanReport.counts.unanchored).toBe(4);

    const messageEntries = cleanReport.entries.filter((e) => e.edgeId !== undefined);
    expect(messageEntries.map((e) => e.edgeId).sort()).toEqual(["m2", "m3", "m5"]);
    expect(messageEntries.every((e) => e.nodeId === undefined)).toBe(true);
    expect(messageEntries.every((e) => e.status === "clean")).toBe(true);

    writeFileSync(join(root, "checkout.ts"), SHIFTED_SOURCE_LINES.join("\n"), "utf8");

    const shiftedReport = await inspectStoreStatus(store);
    expect(shiftedReport.overall).toBe("stale");
    expect(shiftedReport.counts.shifted).toBe(3);
    const shiftedM2 = shiftedReport.entries.find((e) => e.edgeId === "m2");
    expect(shiftedM2?.status).toBe("shifted");
    expect(shiftedM2?.suggestedStartLine).toBe(5);

    const reloc = await stampStoreHashes(store, { autoRelocate: true });
    expect(reloc.relocated).toBe(3);

    const chart = store.charts["checkout-sequence"]!;
    expect(chart.edges.find((e) => e.id === "m2")?.sourceRefs?.[0]?.startLine).toBe(5);
    expect(chart.edges.find((e) => e.id === "m3")?.sourceRefs?.[0]?.startLine).toBe(12);

    const healed = await inspectStoreStatus(store);
    expect(healed.overall).toBe("clean");
    expect(healed.totalRefs).toBe(3);
    expect(healed.counts.clean).toBe(3);
  });

  test("scenario generation emits one edge step per message in seq order", () => {
    const root = makeTempProject();
    const chart = makeSequenceChart(root);
    const scenario = generateScenarioForChart(chart, { id: "checkout-walk", speedMs: 400 });

    expect(scenario.chartId).toBe("checkout-sequence");
    expect(scenario.steps.length).toBe(6);
    expect(scenario.steps.map((s) => s.edgeId)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6"]);
    expect(scenario.steps.every((s) => s.nodeId === undefined)).toBe(true);
    expect(scenario.steps.map((s) => s.stateVars?.message)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(scenario.steps[0]?.title).toContain("1. Client → Order API: POST /checkout");
    // Dashed replies are flagged on their step state.
    expect(scenario.steps[2]?.stateVars?.reply).toBe(true);
    expect(scenario.steps[4]?.stateVars?.reply).toBe(true);
    expect(scenario.steps[1]?.stateVars?.reply).toBeUndefined();
  });

  test("structural checks accept a valid sequence and reject each defect", () => {
    const root = makeTempProject();
    const chart = makeSequenceChart(root);
    expect(structuralChecks(chart)).toEqual({ ok: true, issues: [] });

    const unknownReceiver = structuredClone(chart);
    unknownReceiver.edges.find((e) => e.id === "m4")!.to = "ghost";
    const receiverIssues = structuralChecks(unknownReceiver).issues.join("; ");
    expect(receiverIssues).toContain("message m4: unknown receiver ghost");

    const duplicateSeq = structuredClone(chart);
    duplicateSeq.edges.find((e) => e.id === "m2")!.seq = 1;
    const seqIssues = structuralChecks(duplicateSeq).issues.join("; ");
    expect(seqIssues).toContain("messages m1 and m2 share seq 1");

    const unlabeledReply = structuredClone(chart);
    const reply = unlabeledReply.edges.find((e) => e.id === "m5")!;
    delete reply.label;
    delete reply.action;
    const replyIssues = structuralChecks(unlabeledReply).issues.join("; ");
    expect(replyIssues).toContain("message m5: reply has no label or action");
  });

  test("formal verification skips TLA+/Lean for sequence charts with an explanation", async () => {
    const root = makeTempProject();
    const chart = makeSequenceChart(root);
    const result = await runFormalVerification(chart, { outDir: join(root, "verify"), runTools: false });

    expect(result.chartId).toBe("checkout-sequence");
    expect(result.structural).toEqual({ ok: true, issues: [] });
    expect(result.tla.ran).toBe(false);
    expect(result.lean.ran).toBe(false);
    expect(result.tla.output).toContain("skipped: sequence charts describe ordered interactions");
    expect(result.lean.output).toContain("skipped: sequence charts describe ordered interactions");
  });

  test("viewer HTML ships the sequence renderer", () => {
    const html = renderViewerHtml();
    for (const marker of [
      "computeSequenceLayout",
      "buildSequenceBodySvg",
      "seq-lifeline",
      "seq-msg",
      "data-edge-id",
      "getDriftForEdge",
    ]) {
      expect(html).toContain(marker);
    }
  });
});
