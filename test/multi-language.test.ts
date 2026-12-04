import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  inspectStoreStatus,
  loadStore,
  runCli,
  stampStoreHashes,
  startViewerServer,
  type ViewerServerHandle,
} from "../skills/state-art/scripts/state-art.ts";

const EXAMPLES_DIR = resolve(import.meta.dirname ?? process.cwd(), "..", "examples");
const tempDirs: string[] = [];
const servers: ViewerServerHandle[] = [];

function copyExampleToTemp(folder: string): string {
  const dst = mkdtempSync(join(tmpdir(), `sa-${folder}-`));
  tempDirs.push(dst);
  cpSync(join(EXAMPLES_DIR, folder), dst, { recursive: true });
  return dst;
}

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

interface LangCase {
  folder: string;
  sourceFile: string;
  bannerComment: string;
  targetSnippetOld: string;
  targetSnippetNew: string;
  panesArg: string;
  expectedModifiedChart: string;
  expectedModifiedNode: string;
  expectedRefCount: number;
}

const CASES: LangCase[] = [
  {
    folder: "python-orders",
    sourceFile: "order_service.py",
    bannerComment: "# shifted banner line 1\n# shifted banner line 2\n",
    targetSnippetOld: 'self.failure_reason = "out_of_stock"',
    targetSnippetNew: 'self.failure_reason = "inventory_unavailable"',
    panesArg: "python-order-fsm:compact,python-orders-system:detailed,python-authorize-flow:detailed",
    expectedModifiedChart: "python-orders-system",
    expectedModifiedNode: "reserve-fn",
    expectedRefCount: 16,
  },
  {
    folder: "cpp-transport",
    sourceFile: "session.hpp",
    bannerComment: "// shifted C++ header comment\n",
    targetSnippetOld: 'last_error_ = "tls_context_uninitialized";',
    targetSnippetNew: 'last_error_ = "tls_handshake_not_ready";',
    panesArg: "cpp-conn-statechart:compact,cpp-transport-root:detailed,cpp-on-frame-flow:detailed",
    expectedModifiedChart: "cpp-transport-root",
    expectedModifiedNode: "on-connect",
    expectedRefCount: 12,
  },
  {
    folder: "java-loans",
    sourceFile: "LoanPipeline.java",
    bannerComment: "// shifted Java license banner\n// line 2\n",
    targetSnippetOld: "return underwriterSignoff ? Decision.APPROVED : Decision.REJECTED;",
    targetSnippetNew: "return underwriterSignoff ? Decision.APPROVED : Decision.REJECTED; // audited",
    panesArg: "java-eval-flow:detailed,java-loan-root:compact",
    expectedModifiedChart: "java-loan-root",
    expectedModifiedNode: "manual-fn",
    expectedRefCount: 9,
  },
  {
    folder: "rust-scheduler",
    sourceFile: "scheduler.rs",
    bannerComment: "// shifted Rust crate doc line\n",
    targetSnippetOld: 'return Err("invalid_phase_for_lease");',
    targetSnippetNew: 'return Err("lease_requires_queued_phase");',
    panesArg: "rust-phase-fsm:compact,rust-scheduler-root:detailed,rust-exec-flow:detailed",
    expectedModifiedChart: "rust-scheduler-root",
    expectedModifiedNode: "lease-fn",
    expectedRefCount: 12,
  },
];

describe("state-art multi-language codebases (Python, C++, Java, Rust)", () => {
  for (const c of CASES) {
    test(`${c.folder}: upsert, custom multi-pane board, shift auto-relocate, and modified node detection`, async () => {
      const root = copyExampleToTemp(c.folder);
      const storePath = join(root, ".state-art", "store.json");
      const chartsPath = join(root, "charts.json");

      expect(await runCli(["upsert", "--root", root, "--store", storePath, "--file", chartsPath])).toBe(0);
      expect(await runCli(["board", "--root", root, "--store", storePath, "--panes", c.panesArg, "--layout", "columns"])).toBe(0);

      const store = await loadStore(storePath, root);
      const cleanStatus = await inspectStoreStatus(store);
      expect(cleanStatus.overall).toBe("clean");
      expect(cleanStatus.totalRefs).toBe(c.expectedRefCount);
      expect(cleanStatus.counts.clean).toBe(c.expectedRefCount);

      // Verify custom pane ordering and density preserved
      const expectedPanes = c.panesArg.split(",").map((entry) => {
        const [chartId, density] = entry.split(":");
        return [chartId, density];
      });
      expect(store.board.panes.map((p) => [p.chartId, p.density])).toEqual(expectedPanes);

      // Shift source lines downward -> all refs become shifted and auto-relocate cleanly
      const srcPath = join(root, c.sourceFile);
      const originalSrc = readFileSync(srcPath, "utf8");
      const shiftedLineDelta = c.bannerComment.split("\n").length - 1;
      const firstRefBefore = store.charts[c.expectedModifiedChart]!.nodes[0]!.sourceRefs![0]!.startLine;
      writeFileSync(srcPath, c.bannerComment + originalSrc, "utf8");

      const shiftedStatus = await inspectStoreStatus(store);
      expect(shiftedStatus.overall).toBe("stale");
      expect(shiftedStatus.counts.shifted).toBe(c.expectedRefCount);
      expect(shiftedStatus.counts.modified).toBe(0);

      const rehashRes = await stampStoreHashes(store, { autoRelocate: true });
      expect(rehashRes.relocated).toBe(c.expectedRefCount);
      const firstRefAfter = store.charts[c.expectedModifiedChart]!.nodes[0]!.sourceRefs![0]!.startLine;
      expect(firstRefAfter).toBe(firstRefBefore + shiftedLineDelta);

      // Modify a specific function body -> only the matching node reports modified
      writeFileSync(srcPath, c.bannerComment + originalSrc.replace(c.targetSnippetOld, c.targetSnippetNew), "utf8");
      const modifiedStatus = await inspectStoreStatus(store);
      expect(modifiedStatus.overall).toBe("stale");
      expect(modifiedStatus.counts.modified).toBe(1);
      const modEntry = modifiedStatus.entries.find((e) => e.status === "modified");
      expect(modEntry?.chartId).toBe(c.expectedModifiedChart);
      expect(modEntry?.nodeId).toBe(c.expectedModifiedNode);

      // Serve over HTTP and verify /api/store + /api/status + /api/source return valid payloads
      const srv = await startViewerServer({ storePath, projectRoot: root, port: 0 });
      servers.push(srv);

      const [storeRes, statusRes, srcRes] = await Promise.all([
        fetch(`${srv.url}/api/store`),
        fetch(`${srv.url}/api/status`),
        fetch(`${srv.url}/api/source?file=${encodeURIComponent(c.sourceFile)}&start=1&end=15`),
      ]);
      expect(storeRes.status).toBe(200);
      expect(statusRes.status).toBe(200);
      expect(srcRes.status).toBe(200);
      const srcJson = (await srcRes.json()) as { lines: Array<{ line: number; text: string }> };
      expect(srcJson.lines.length).toBeGreaterThan(0);
    });
  }
});
