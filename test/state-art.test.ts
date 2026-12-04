import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyBoardSpec,
  applyPatchToStore,
  applyScenarioAction,
  buildLeanModel,
  buildTlaSpec,
  createEmptyStore,
  generateScenarioForChart,
  inspectStoreStatus,
  loadStore,
  parseChartDocument,
  runCli,
  saveStore,
  stampStoreHashes,
  renderViewerHtml,
  startViewerServer,
  structuralChecks,
  type ViewerServerHandle,
} from "../skills/state-art/scripts/state-art.ts";

const tempDirs: string[] = [];
const servers: ViewerServerHandle[] = [];

function makeTempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "state-art-test-"));
  tempDirs.push(dir);
  writeFileSync(
    join(dir, "auth.ts"),
    [
      "export function authenticate(token: string) {",
      "  if (!token) {",
      "    return { ok: false, reason: 'missing' };",
      "  }",
      "  if (token === 'expired') {",
      "    return { ok: false, reason: 'expired' };",
      "  }",
      "  return { ok: true, user: 'alice' };",
      "}",
      "",
      "export function refreshSession(id: string) {",
      "  return { id, renewed: true };",
      "}",
    ].join("\n"),
    "utf8",
  );
  return dir;
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await s.close();
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

describe("state-art hierarchical charts, hash tracking, and multi-pane board", () => {
  test("hash tracking distinguishes clean, shifted (auto-relocated), and modified slices", async () => {
    const root = makeTempProject();
    const storePath = join(root, ".state-art", "store.json");
    const store = createEmptyStore(root);

    const overview = parseChartDocument(
      {
        id: "system-overview",
        title: "System Overview",
        kind: "system",
        scope: "codebase",
        direction: "LR",
        summary: "Top-level auth and session architecture",
        compactSummary: "Client -> Auth -> Session",
        nodes: [
          {
            id: "auth",
            label: "Authenticate",
            kind: "subflow",
            tone: "accent",
            compactSummary: "Validate bearer token",
            summary: "Checks presence and expiry of bearer token",
            inputs: ["token: string"],
            outputs: ["AuthResult"],
            invariants: ["Empty token fails closed"],
            sourceRefs: [{ file: "auth.ts", startLine: 1, endLine: 9 }],
            childChartId: "auth-detail",
          },
          {
            id: "refresh",
            label: "Refresh Session",
            kind: "step",
            tone: "good",
            compactSummary: "Renew session token",
            sourceRefs: [{ file: "auth.ts", startLine: 11, endLine: 13 }],
          },
        ],
        edges: [
          { id: "e1", from: "auth", to: "refresh", label: "valid", guard: "ok === true", tone: "good" },
        ],
      },
      root,
    );

    const detail = parseChartDocument(
      {
        id: "auth-detail",
        title: "authenticate() Detail",
        kind: "flowchart",
        scope: "function",
        direction: "TB",
        parentChartId: "system-overview",
        parentNodeId: "auth",
        compactSummary: "Token branch logic",
        nodes: [
          { id: "start", label: "Check Token", kind: "decision", sourceRefs: [{ file: "auth.ts", startLine: 2, endLine: 4 }] },
          { id: "exp", label: "Check Expiry", kind: "decision", sourceRefs: [{ file: "auth.ts", startLine: 5, endLine: 7 }] },
          { id: "ok", label: "Return User", kind: "exit", tone: "good", sourceRefs: [{ file: "auth.ts", startLine: 8, endLine: 8 }] },
        ],
        edges: [
          { id: "d1", from: "start", to: "exp", label: "present" },
          { id: "d2", from: "exp", to: "ok", label: "fresh", tone: "good" },
        ],
      },
      root,
    );

    store.rootChartId = "system-overview";
    store.charts[overview.id] = overview;
    store.charts[detail.id] = detail;
    await stampStoreHashes(store);
    await saveStore(storePath, store);

    const cleanReport = await inspectStoreStatus(store);
    expect(cleanReport.overall).toBe("clean");
    expect(cleanReport.counts.clean).toBe(5);

    // Shift lines downward by adding a 3-line header comment above authenticate()
    const orig = [
      "// header 1",
      "// header 2",
      "// header 3",
      "export function authenticate(token: string) {",
      "  if (!token) {",
      "    return { ok: false, reason: 'missing' };",
      "  }",
      "  if (token === 'expired') {",
      "    return { ok: false, reason: 'expired' };",
      "  }",
      "  return { ok: true, user: 'alice' };",
      "}",
      "",
      "export function refreshSession(id: string) {",
      "  return { id, renewed: true };",
      "}",
    ].join("\n");
    writeFileSync(join(root, "auth.ts"), orig, "utf8");

    const shiftedReport = await inspectStoreStatus(store);
    expect(shiftedReport.overall).toBe("stale");
    expect(shiftedReport.counts.shifted).toBe(5);
    expect(shiftedReport.entries[0]?.suggestedStartLine).toBe(4);
    expect(shiftedReport.entries[0]?.suggestedEndLine).toBe(12);

    // Auto-relocate heals all 5 line ranges without rewriting chart semantics
    const rehashRes = await stampStoreHashes(store, { autoRelocate: true });
    expect(rehashRes.relocated).toBe(5);
    expect(store.charts["system-overview"]!.nodes[0]!.sourceRefs![0]!.startLine).toBe(4);
    expect(store.charts["system-overview"]!.nodes[0]!.sourceRefs![0]!.endLine).toBe(12);

    // Now actually modify inside refreshSession -> only refresh node becomes modified
    writeFileSync(
      join(root, "auth.ts"),
      orig.replace("return { id, renewed: true };", "return { id, renewed: true, ttl: 3600 };"),
      "utf8",
    );
    const modReport = await inspectStoreStatus(store);
    expect(modReport.overall).toBe("stale");
    expect(modReport.counts.modified).toBe(1);
    expect(modReport.staleChartIds).toEqual(["system-overview"]);
    expect(modReport.entries.find((e) => e.status === "modified")?.nodeId).toBe("refresh");
  });

  test("patch, multi-pane custom ordering, and live HTTP/SSE board API", async () => {
    const root = makeTempProject();
    const storePath = join(root, ".state-art", "store.json");
    const payloadFile = join(root, "charts.json");
    writeFileSync(
      payloadFile,
      JSON.stringify({
        rootChartId: "overview",
        charts: [
          {
            id: "overview",
            title: "Overview",
            kind: "system",
            scope: "codebase",
            direction: "LR",
            nodes: [
              { id: "a", label: "Ingress", kind: "entry", childChartId: "sub-a" },
              { id: "b", label: "Session", kind: "state", childChartId: "fsm-b" },
            ],
            edges: [{ id: "e1", from: "a", to: "b", label: "dispatch" }],
          },
          {
            id: "sub-a",
            title: "Ingress Detail",
            kind: "flowchart",
            scope: "function",
            direction: "TB",
            parentChartId: "overview",
            nodes: [{ id: "s1", label: "Parse Header", kind: "step", sourceRefs: [{ file: "auth.ts", startLine: 1, endLine: 4 }] }],
            edges: [],
          },
          {
            id: "fsm-b",
            title: "Session Statechart",
            kind: "statechart",
            scope: "module",
            direction: "LR",
            parentChartId: "overview",
            nodes: [
              { id: "idle", label: "Idle", kind: "state" },
              { id: "active", label: "Active", kind: "state", tone: "good" },
            ],
            edges: [
              { id: "t1", from: "idle", to: "active", label: "login", guard: "valid" },
              { id: "t2", from: "active", to: "active", label: "heartbeat", style: "dashed" },
            ],
          },
        ],
      }),
      "utf8",
    );

    expect(await runCli(["upsert", "--root", root, "--store", storePath, "--file", payloadFile])).toBe(0);
    expect(
      await runCli(["board", "--root", root, "--store", storePath, "--panes", "fsm-b:compact,overview:detailed,sub-a:compact", "--layout", "columns"]),
    ).toBe(0);

    const store = await loadStore(storePath, root);
    expect(store.board.layout).toBe("columns");
    expect(store.board.panes.map((p) => [p.chartId, p.density])).toEqual([
      ["fsm-b", "compact"],
      ["overview", "detailed"],
      ["sub-a", "compact"],
    ]);

    // Incremental patch of only one node inside sub-a
    applyPatchToStore(store, {
      chartId: "sub-a",
      upsertNodes: [
        {
          id: "s1",
          label: "Parse & Validate Header",
          kind: "step",
          compactSummary: "Updated validation",
          sourceRefs: [{ file: "auth.ts", startLine: 1, endLine: 4 }],
        },
      ],
    });
    await saveStore(storePath, store);

    const srv = await startViewerServer({ storePath, projectRoot: root, port: 0 });
    servers.push(srv);

    const htmlRes = await fetch(srv.url);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain("board-container");
    expect(html).toContain("computeChartLayout");

    // Reorder via PUT /api/board
    const reordered = applyBoardSpec(store, {
      layout: "grid",
      columns: 2,
      panes: [
        { chartId: "sub-a", density: "detailed" },
        { chartId: "fsm-b", density: "detailed" },
      ],
    });
    const putRes = await fetch(`${srv.url}/api/board`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(reordered),
    });
    expect(putRes.status).toBe(200);

    const reloaded = await loadStore(storePath, root);
    expect(reloaded.board.layout).toBe("grid");
    expect(reloaded.board.panes.map((p) => p.chartId)).toEqual(["sub-a", "fsm-b"]);
    expect(html).toContain("edge-group");
    expect(html).toContain("edge-hit");
    expect(html).toContain("selectedEdge");
    expect(html).toContain("#f8f1e6");
    expect(html).toContain("edge-overlay");
    expect(html).toContain("saveNodePositionsToServer");
    const posRes = await fetch(`${srv.url}/api/positions`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chartId: "sub-a", positions: { s1: { x: 180, y: 95 } } }),
    });
    expect(posRes.status).toBe(200);
    const posStore = await loadStore(storePath, root);
    expect(posStore.charts["sub-a"]?.nodes[0]?.x).toBe(180);
    expect(posStore.charts["sub-a"]?.nodes[0]?.y).toBe(95);
  });

  test("single-pane startup default, herdr-style pane CLI/API, inline expand, sidebar layout, and scenario playback", async () => {
    const root = makeTempProject();
    const storePath = join(root, ".state-art", "store.json");
    const payloadFile = join(root, "charts-scenario.json");
    writeFileSync(
      payloadFile,
      JSON.stringify({
        rootChartId: "overview",
        charts: [
          {
            id: "overview",
            title: "Overview",
            kind: "system",
            scope: "codebase",
            direction: "LR",
            nodes: [
              {
                id: "auth",
                label: "Authenticate",
                kind: "subflow",
                childChartId: "auth-sub",
                sourceRefs: [{ file: "auth.ts", startLine: 1, endLine: 9 }],
              },
              {
                id: "refresh",
                label: "Refresh",
                kind: "step",
                sourceRefs: [{ file: "auth.ts", startLine: 11, endLine: 13 }],
              },
            ],
            edges: [{ id: "e1", from: "auth", to: "refresh", label: "ok" }],
          },
          {
            id: "auth-sub",
            title: "Auth Detail",
            kind: "flowchart",
            scope: "function",
            direction: "TB",
            parentChartId: "overview",
            parentNodeId: "auth",
            nodes: [
              { id: "n1", label: "Check Token", kind: "decision" },
              { id: "n2", label: "Return User", kind: "exit", tone: "good" },
            ],
            edges: [{ id: "se1", from: "n1", to: "n2", label: "valid" }],
          },
        ],
        scenarios: [
          {
            id: "login-walk",
            title: "Login Walkthrough",
            speedMs: 500,
            steps: [
              { id: "s1", chartId: "overview", nodeId: "auth", title: "Enter Auth", stateVars: { authed: false } },
              { id: "s2", chartId: "overview", edgeId: "e1", title: "Dispatch Refresh", stateVars: { authed: true } },
              { id: "s3", chartId: "auth-sub", nodeId: "n2", title: "Return User", stateVars: { authed: true } },
            ],
          },
        ],
      }),
      "utf8",
    );

    expect(await runCli(["upsert", "--root", root, "--store", storePath, "--file", payloadFile])).toBe(0);
    const initial = await loadStore(storePath, root);
    // Single-pane startup default
    expect(initial.board.panes.length).toBe(1);
    expect(initial.board.panes[0]?.chartId).toBe("overview");

    // Herdr-style pane split, focus, expand, swap, resize, zoom, close
    expect(await runCli(["pane", "split", "auth-sub", "--root", root, "--store", storePath, "--dir", "right", "--density", "compact"])).toBe(0);
    expect(await runCli(["pane", "expand", "auth", "--root", root, "--store", storePath, "--pane", "pane-1"])).toBe(0);
    expect(await runCli(["pane", "swap", "--root", root, "--store", storePath, "--pane", "pane-1", "--dir", "right"])).toBe(0);
    expect(await runCli(["pane", "resize", "--root", root, "--store", storePath, "--pane", "pane-1", "--ratio", "1.6"])).toBe(0);
    expect(await runCli(["pane", "zoom", "--root", root, "--store", storePath, "--pane", "pane-2", "--mode", "on"])).toBe(0);

    let afterPaneCli = await loadStore(storePath, root);
    expect(afterPaneCli.board.panes.map((p) => p.id)).toEqual(["pane-2", "pane-1"]);
    expect(afterPaneCli.board.panes.find((p) => p.id === "pane-1")?.expandedNodes).toEqual(["auth"]);
    expect(afterPaneCli.board.panes.find((p) => p.id === "pane-1")?.ratio).toBe(1.6);
    expect(afterPaneCli.board.zoomedPaneId).toBe("pane-2");

    // Live HTTP server APIs (/api/layout, /api/pane, /api/scenario)
    const srv = await startViewerServer({ storePath, projectRoot: root, port: 0 });
    servers.push(srv);

    const layoutRes = await fetch(`${srv.url}/api/layout`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sidebarWidth: 320, inspectorWidth: 440 }),
    });
    expect(layoutRes.status).toBe(200);

    const stepRes = await fetch(`${srv.url}/api/scenario`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "next" }),
    });
    expect(stepRes.status).toBe(200);
    const stepJson = (await stepRes.json()) as { ok: boolean; playback: { stepIndex: number } };
    expect(stepJson.ok).toBe(true);
    expect(stepJson.playback.stepIndex).toBe(1);

    const step2Res = await fetch(`${srv.url}/api/scenario`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "next" }),
    });
    expect(step2Res.status).toBe(200);
    const step2Json = (await step2Res.json()) as { playback: { stepIndex: number }; board: { panes: Array<{ chartId: string }> } };
    expect(step2Json.playback.stepIndex).toBe(2);

    const closeRes = await fetch(`${srv.url}/api/pane`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "close", paneId: "pane-2" }),
    });
    expect(closeRes.status).toBe(200);

    const finalStore = await loadStore(storePath, root);
    expect(finalStore.board.sidebarWidth).toBe(320);
    expect(finalStore.board.inspectorWidth).toBe(440);
    expect(finalStore.board.panes.length).toBe(1);
    expect(finalStore.board.zoomedPaneId).toBeUndefined();
  });

  test("supports documents (Markdown, text, external DOCX/PDF) alongside code with line/paragraph hash tracking", async () => {
    const root = makeTempProject();
    const storePath = join(root, ".state-art", "store.json");
    writeFileSync(
      join(root, "spec.md"),
      [
        "# Verification Protocol",
        "",
        "## Step 1: PVT Sweep",
        "Run kriging LCB search up to 20 variables.",
        "",
        "## Step 2: 6-Sigma Yield",
        "Order samples via FFX and simulate worst-first in SPICE.",
      ].join("\n"),
      "utf8",
    );
    const store = createEmptyStore(root);
    store.charts["doc-flow"] = parseChartDocument(
      {
        id: "doc-flow",
        title: "Document Protocol Flow",
        kind: "flowchart",
        scope: "module",
        direction: "TB",
        nodes: [
          {
            id: "s1",
            label: "PVT Sweep",
            kind: "step",
            sourceRefs: [{ file: "spec.md", startLine: 3, endLine: 4 }],
          },
          {
            id: "s2",
            label: "Require 6-Sigma?",
            kind: "decision",
            tags: ["detail-only"],
            sourceRefs: [{ file: "spec.md", startLine: 6, endLine: 7 }],
          },
        ],
        edges: [
          { id: "de1", from: "s1", to: "s2", label: "Yes: check tail", guard: "vars > 30", tone: "good" },
        ],
      },
      root,
    );
    await stampStoreHashes(store);
    await saveStore(storePath, store);

    const clean = await inspectStoreStatus(store);
    expect(clean.overall).toBe("clean");
    expect(clean.counts.clean).toBe(2);

    const srv = await startViewerServer({ storePath, projectRoot: root, port: 0 });
    servers.push(srv);
    const srcRes = await fetch(`${srv.url}/api/source?file=${encodeURIComponent("spec.md")}&start=3&end=7`);
    expect(srcRes.status).toBe(200);
    const srcJson = (await srcRes.json()) as { docKind: string; lines: Array<{ line: number; text: string }> };
    expect(srcJson.docKind).toBe("text");
    expect(srcJson.lines.map((l) => l.text).join("\n")).toContain("Run kriging LCB search");

    // Verify real external PDF support if /mnt/passport/EDA/Papers/eetop.cn_Whitepaper_Fast-PVT.pdf exists
    const samplePdf = "/mnt/passport/EDA/Papers/eetop.cn_Whitepaper_Fast-PVT.pdf";
    if (require("node:fs").existsSync(samplePdf)) {
      const pdfChart = parseChartDocument(
        {
          id: "pdf-doc",
          title: "PDF Spec",
          kind: "flowchart",
          scope: "module",
          direction: "TB",
          nodes: [
            {
              id: "p1",
              label: "Fast PVT Abstract",
              kind: "entry",
              sourceRefs: [{ file: samplePdf, startLine: 1, endLine: 12 }],
            },
          ],
          edges: [],
        },
        root,
      );
      store.charts[pdfChart.id] = pdfChart;
      await stampStoreHashes(store);
      const pdfStatus = await inspectStoreStatus(store);
      expect(pdfStatus.counts.clean).toBe(3);
      const pdfSrcRes = await fetch(`${srv.url}/api/source?file=${encodeURIComponent(samplePdf)}&start=1&end=8`);
      expect(pdfSrcRes.status).toBe(200);
      const pdfSrcJson = (await pdfSrcRes.json()) as { docKind: string; lines: Array<{ text: string }> };
      expect(pdfSrcJson.docKind).toBe("pdf");
      expect(pdfSrcJson.lines.map((l) => l.text).join("\n")).toContain("Fast PVT");
    }
  });

  test("edge notes render as a secondary info line and survive parsing", () => {
    const chart = parseChartDocument(
      {
        id: "edge-note-chart",
        title: "Edge Notes",
        kind: "flowchart",
        scope: "module",
        direction: "TB",
        nodes: [
          { id: "a", label: "Step 1", kind: "entry", example: "Ngen 1.5M, 100 fails" },
          { id: "b", label: "Step 2", kind: "exit" },
        ],
        edges: [{ id: "e1", from: "a", to: "b", label: "configure Ngen", notes: "Ngen from the sigma lookup table" }],
      },
      "/tmp",
    );
    expect(chart.edges[0]?.notes).toBe("Ngen from the sigma lookup table");
    expect(chart.nodes[0]?.example).toBe("Ngen 1.5M, 100 fails");
    const html = renderViewerHtml();
    expect(html).toContain("edge-sub-bg");
    expect(html).toContain(".edge-sub {");
    expect(html).toContain("e.notes");
    expect(html).toContain("isOverlayTarget");
    expect(html).toContain('data-tab="steps"');
    expect(html).toContain("Steps Taken");
    expect(html).toContain("play-step-example");
  });

  test("scenario generation, clamped playback, and TLA+/Lean formal artifacts", () => {
    const chart = parseChartDocument(
      {
        id: "verify-chart",
        title: "Decision Chart Under Verification",
        kind: "flowchart",
        scope: "module",
        direction: "TB",
        nodes: [
          { id: "start", label: "Start", kind: "entry" },
          { id: "check", label: "Check Threshold", kind: "decision" },
          { id: "repair", label: "Repair Path", kind: "step", tags: ["detail-only"] },
          { id: "fail", label: "Reject", kind: "error" },
          { id: "done", label: "Accepted", kind: "exit", tone: "good" },
        ],
        edges: [
          { id: "e1", from: "start", to: "check", label: "begin" },
          { id: "e2", from: "check", to: "done", label: "Yes: within budget", tone: "good" },
          { id: "e3", from: "check", to: "repair", label: "No: over budget", tone: "warn" },
          { id: "e4", from: "repair", to: "fail", label: "cannot recover" },
          { id: "e5", from: "done", to: "start", label: "next case" },
        ],
      },
      "/tmp",
    );

    // Deterministic scenario generation: covers nodes and surfaces Yes/No branch edges.
    const scenario = generateScenarioForChart(chart, { id: "walk", speedMs: 500 });
    expect(scenario.chartId).toBe("verify-chart");
    expect(scenario.steps.length).toBeGreaterThanOrEqual(5);
    expect(scenario.steps[0]?.nodeId).toBe("start");
    expect(scenario.steps.some((s) => s.edgeId === "e2")).toBe(true);
    expect(scenario.steps.some((s) => s.edgeId === "e3")).toBe(true);
    expect(scenario.steps.every((s) => s.nodeId || s.edgeId)).toBe(true);

    // Playback clamps at the ends instead of wrapping, and Replay restarts from 0.
    const store = createEmptyStore("/tmp");
    store.charts[chart.id] = chart;
    store.scenarios[scenario.id] = scenario;
    store.playback = { scenarioId: "walk", stepIndex: scenario.steps.length - 1, playing: true, speedMs: 500, autoNavigate: true };
    const clamped = applyScenarioAction(store, { action: "next", scenarioId: "walk" });
    expect(clamped.playback.stepIndex).toBe(scenario.steps.length - 1);
    expect(clamped.playback.playing).toBe(false);
    const atStart = applyScenarioAction(store, { action: "reset", scenarioId: "walk" });
    expect(atStart.playback.stepIndex).toBe(0);
    expect(applyScenarioAction(store, { action: "prev", scenarioId: "walk" }).playback.stepIndex).toBe(0);
    const replayed = applyScenarioAction(store, { action: "load", scenarioId: "walk", stepIndex: scenario.steps.length - 1 });
    expect(replayed.playback.stepIndex).toBe(scenario.steps.length - 1);
    expect(applyScenarioAction(store, { action: "play", scenarioId: "walk" }).playback.stepIndex).toBe(0);

    // Structural checks catch an incomplete decision.
    expect(structuralChecks(chart).ok).toBe(true);
    const broken = structuredClone(chart);
    broken.edges = broken.edges.filter((e) => e.id !== "e3");
    const brokenIssues = structuralChecks(broken).issues.join("; ");
    expect(brokenIssues).toContain("missing a No branch");

    // Generated TLA+ / Lean carry the model + obligations that TLC and Lean consume.
    const tla = buildTlaSpec(chart);
    expect(tla.module).toContain("---- MODULE SA_verify_chart ----");
    expect(tla.module).toContain('\\/ (loc = "check" /\\ loc\' = "done")');
    expect(tla.cfg).toContain("CHECK_DEADLOCK FALSE");
    expect(tla.cfg).toContain("INVARIANTS TypeOK Progress");
    const lean = buildLeanModel(chart);
    expect(lean).toContain("inductive Step : Node → Node → Prop");
    expect(lean).toContain("theorem decision_check_total");
    expect(lean).toContain("theorem exits_nonempty");
  });
});
