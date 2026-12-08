#!/usr/bin/env bun
/**
 * state-art: Single-script hierarchical flowchart/statechart store,
 * SHA-256 line-slice drift tracker, and live multi-pane interactive viewer.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, watch, type FSWatcher } from "node:fs";
import { appendFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export const STORE_VERSION = "state-art.store.v1" as const;

export type ChartKind = "flowchart" | "statechart" | "system" | "sequence";
export type ChartScope = "codebase" | "subsystem" | "module" | "function" | "fragment";
export type ChartDirection = "TB" | "LR";
export type NodeKind =
  | "entry"
  | "step"
  | "decision"
  | "state"
  | "subflow"
  | "io"
  | "store"
  | "loop"
  | "fork"
  | "join"
  | "error"
  | "exit";
export type SemanticTone = "default" | "accent" | "good" | "warn" | "bad" | "intent";
export type EdgeStyle = "solid" | "dashed";
export type BoardLayout = "columns" | "rows" | "grid" | "focus";
export type DensityMode = "detailed" | "compact";

export interface SourceRef {
  file: string;
  startLine: number;
  endLine: number;
  fileSha256?: string;
  sliceSha256?: string;
  contextBeforeSha256?: string;
  contextAfterSha256?: string;
  verifiedAt?: string;
}

export interface ChartGroup {
  id: string;
  label: string;
  tone?: SemanticTone;
  collapsed?: boolean;
  summary?: string;
}

export interface ChartNode {
  id: string;
  label: string;
  kind: NodeKind;
  group?: string;
  tone?: SemanticTone;
  compactSummary?: string;
  summary?: string;
  example?: string;
  inputs?: string[];
  outputs?: string[];
  invariants?: string[];
  effects?: string[];
  tags?: string[];
  sourceRefs?: SourceRef[];
  childChartId?: string;
  x?: number;
  y?: number;
}

export interface ChartEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  guard?: string;
  action?: string;
  tone?: SemanticTone;
  style?: EdgeStyle;
  notes?: string;
  /** Sequence charts: 1-based message order. Authored order is the fallback. */
  seq?: number;
  sourceRefs?: SourceRef[];
}

export interface ChartDocument {
  id: string;
  title: string;
  kind: ChartKind;
  scope: ChartScope;
  direction: ChartDirection;
  summary?: string;
  compactSummary?: string;
  parentChartId?: string;
  parentNodeId?: string;
  tags?: string[];
  groups: ChartGroup[];
  nodes: ChartNode[];
  edges: ChartEdge[];
  notes?: string[];
  updatedAt: string;
}

export interface WorkspacePane {
  id: string;
  chartId: string;
  density?: DensityMode;
  selectedNodeId?: string;
  selectedEdgeId?: string;
  expandedNodes?: string[];
  collapsedGroups?: string[];
  titleOverride?: string;
  ratio?: number;
}

export interface ScenarioStep {
  id: string;
  chartId: string;
  nodeId?: string;
  edgeId?: string;
  title: string;
  note?: string;
  event?: string;
  stateVars?: Record<string, string | number | boolean>;
  tone?: SemanticTone;
  delayMs?: number;
}

export interface ScenarioDocument {
  id: string;
  title: string;
  description?: string;
  chartId?: string;
  speedMs?: number;
  steps: ScenarioStep[];
  updatedAt: string;
}

export interface PlaybackState {
  scenarioId?: string;
  stepIndex: number;
  playing: boolean;
  speedMs: number;
  autoNavigate: boolean;
}

export interface WorkspaceBoard {
  layout: BoardLayout;
  columns: number;
  density: DensityMode;
  syncSelection: boolean;
  activePaneId?: string;
  zoomedPaneId?: string;
  sidebarWidth?: number;
  inspectorWidth?: number;
  panes: WorkspacePane[];
}

export interface FileHashRecord {
  sha256: string;
  lineCount: number;
  checkedAt: string;
}

export interface StoreDocument {
  version: typeof STORE_VERSION;
  projectRoot: string;
  updatedAt: string;
  rootChartId?: string;
  fileHashes: Record<string, FileHashRecord>;
  board: WorkspaceBoard;
  charts: Record<string, ChartDocument>;
  scenarios: Record<string, ScenarioDocument>;
  playback?: PlaybackState;
}
export type RefStatusKind = "clean" | "shifted" | "modified" | "missing" | "unanchored";

export interface SourceRefStatus {
  chartId: string;
  nodeId?: string;
  /** Set when the anchor belongs to a sequence message (ChartEdge.sourceRefs). */
  edgeId?: string;
  refIndex: number;
  file: string;
  startLine: number;
  endLine: number;
  status: RefStatusKind;
  suggestedStartLine?: number;
  suggestedEndLine?: number;
  reason?: string;
}

export interface StatusReport {
  generatedAt: string;
  projectRoot: string;
  overall: "clean" | "stale";
  totalCharts: number;
  totalNodes: number;
  totalRefs: number;
  counts: Record<RefStatusKind, number>;
  staleChartIds: string[];
  entries: SourceRefStatus[];
  changedFiles: string[];
}

export interface ChartPatchPayload {
  chartId: string;
  setMeta?: Partial<
    Pick<
      ChartDocument,
      "title" | "kind" | "scope" | "direction" | "summary" | "compactSummary" | "parentChartId" | "parentNodeId" | "tags" | "notes"
    >
  >;
  upsertGroups?: ChartGroup[];
  removeGroupIds?: string[];
  upsertNodes?: ChartNode[];
  removeNodeIds?: string[];
  upsertEdges?: ChartEdge[];
  removeEdgeIds?: string[];
}

export interface BoardPresetSpec {
  panes: Array<{ chartId: string; density?: DensityMode; selectedNodeId?: string }>;
  layout?: BoardLayout;
  columns?: number;
  density?: DensityMode;
  syncSelection?: boolean;
  activePaneId?: string;
}

// ---------------------------------------------------------------------------
// Boundary parsing & validation helpers (zero unvalidated `as` casts)
// ---------------------------------------------------------------------------

const CHART_KINDS: ReadonlySet<ChartKind> = new Set(["flowchart", "statechart", "system", "sequence"]);
const CHART_SCOPES: ReadonlySet<ChartScope> = new Set(["codebase", "subsystem", "module", "function", "fragment"]);
const CHART_DIRECTIONS: ReadonlySet<ChartDirection> = new Set(["TB", "LR"]);
const NODE_KINDS: ReadonlySet<NodeKind> = new Set([
  "entry",
  "step",
  "decision",
  "state",
  "subflow",
  "io",
  "store",
  "loop",
  "fork",
  "join",
  "error",
  "exit",
]);
const TONES: ReadonlySet<SemanticTone> = new Set(["default", "accent", "good", "warn", "bad", "intent"]);
const EDGE_STYLES: ReadonlySet<EdgeStyle> = new Set(["solid", "dashed"]);
const BOARD_LAYOUTS: ReadonlySet<BoardLayout> = new Set(["columns", "rows", "grid", "focus"]);
const DENSITIES: ReadonlySet<DensityMode> = new Set(["detailed", "compact"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asNonEmptyString(v: unknown, field: string): string {
  if (typeof v !== "string" || v.trim().length === 0) {
    throw new Error(`Invalid ${field}: expected non-empty string`);
  }
  return v.trim();
}

function asOptionalString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

function asOptionalStringArray(v: unknown, field: string): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) throw new Error(`Invalid ${field}: expected string[]`);
  return v.map((item, idx) => asNonEmptyString(item, `${field}[${idx}]`));
}

function asPositiveInt(v: unknown, field: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
    throw new Error(`Invalid ${field}: expected positive integer`);
  }
  return v;
}

function asEnum<T extends string>(v: unknown, allowed: ReadonlySet<T>, fallback: T | undefined, field: string): T {
  if (v === undefined && fallback !== undefined) return fallback;
  if (typeof v === "string") {
    for (const candidate of allowed) {
      if (candidate === v) return candidate;
    }
  }
  throw new Error(`Invalid ${field}: expected one of ${[...allowed].join(", ")}`);
}

export function normalizePosixPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function isDocumentPath(filePath: string): boolean {
  const low = filePath.toLowerCase();
  return (
    low.endsWith(".pdf") ||
    low.endsWith(".docx") ||
    low.endsWith(".xlsx") ||
    low.endsWith(".md") ||
    low.endsWith(".markdown") ||
    low.endsWith(".txt") ||
    low.endsWith(".rst") ||
    low.endsWith(".adoc") ||
    low.endsWith(".html") ||
    low.endsWith(".htm") ||
    low.endsWith(".csv")
  );
}

export function resolveSafeProjectPath(
  projectRoot: string,
  relOrAbs: string,
  opts: { allowExternalDoc?: boolean } = {},
): { rel: string; abs: string; external?: boolean } {
  const rootAbs = resolve(projectRoot);
  const abs = isAbsolute(relOrAbs) ? resolve(relOrAbs) : resolve(rootAbs, relOrAbs);
  const rel = normalizePosixPath(relative(rootAbs, abs));
  if (rel.startsWith("../") || rel === "..") {
    if (opts.allowExternalDoc && isAbsolute(relOrAbs) && isDocumentPath(abs)) {
      return { rel: normalizePosixPath(abs), abs, external: true };
    }
    throw new Error(`Path escapes projectRoot: ${relOrAbs}`);
  }
  return { rel, abs };
}

export function parseSourceRef(raw: unknown, projectRoot: string, field: string): SourceRef {
  if (!isRecord(raw)) throw new Error(`Invalid ${field}: expected object`);
  const fileRaw = asNonEmptyString(raw.file, `${field}.file`);
  const { rel } = resolveSafeProjectPath(projectRoot, fileRaw, { allowExternalDoc: isDocumentPath(fileRaw) });
  const startLine = asPositiveInt(raw.startLine, `${field}.startLine`);
  const endLine = raw.endLine === undefined ? startLine : asPositiveInt(raw.endLine, `${field}.endLine`);
  if (endLine < startLine) {
    throw new Error(`Invalid ${field}: endLine (${endLine}) < startLine (${startLine})`);
  }
  return {
    file: rel,
    startLine,
    endLine,
    fileSha256: asOptionalString(raw.fileSha256),
    sliceSha256: asOptionalString(raw.sliceSha256),
    contextBeforeSha256: asOptionalString(raw.contextBeforeSha256),
    contextAfterSha256: asOptionalString(raw.contextAfterSha256),
    verifiedAt: asOptionalString(raw.verifiedAt),
  };
}
export function parseChartGroup(raw: unknown, field: string): ChartGroup {
  if (!isRecord(raw)) throw new Error(`Invalid ${field}: expected object`);
  return {
    id: asNonEmptyString(raw.id, `${field}.id`),
    label: asNonEmptyString(raw.label, `${field}.label`),
    tone: raw.tone === undefined ? undefined : asEnum(raw.tone, TONES, "default", `${field}.tone`),
    collapsed: typeof raw.collapsed === "boolean" ? raw.collapsed : undefined,
    summary: asOptionalString(raw.summary),
  };
}

export function parseChartNode(raw: unknown, projectRoot: string, field: string): ChartNode {
  if (!isRecord(raw)) throw new Error(`Invalid ${field}: expected object`);
  const sourceRefs =
    raw.sourceRefs === undefined
      ? undefined
      : Array.isArray(raw.sourceRefs)
        ? raw.sourceRefs.map((r, i) => parseSourceRef(r, projectRoot, `${field}.sourceRefs[${i}]`))
        : (() => {
            throw new Error(`Invalid ${field}.sourceRefs: expected array`);
          })();

  return {
    id: asNonEmptyString(raw.id, `${field}.id`),
    label: asNonEmptyString(raw.label, `${field}.label`),
    kind: asEnum(raw.kind, NODE_KINDS, "step", `${field}.kind`),
    group: asOptionalString(raw.group),
    tone: raw.tone === undefined ? "default" : asEnum(raw.tone, TONES, "default", `${field}.tone`),
    compactSummary: asOptionalString(raw.compactSummary),
    summary: asOptionalString(raw.summary),
    example: asOptionalString(raw.example),
    inputs: asOptionalStringArray(raw.inputs, `${field}.inputs`),
    outputs: asOptionalStringArray(raw.outputs, `${field}.outputs`),
    invariants: asOptionalStringArray(raw.invariants, `${field}.invariants`),
    effects: asOptionalStringArray(raw.effects, `${field}.effects`),
    tags: asOptionalStringArray(raw.tags, `${field}.tags`),
    sourceRefs,
    childChartId: asOptionalString(raw.childChartId),
    x: typeof raw.x === "number" && Number.isFinite(raw.x) ? raw.x : undefined,
    y: typeof raw.y === "number" && Number.isFinite(raw.y) ? raw.y : undefined,
  };
}

export function parseChartEdge(raw: unknown, idx: number, projectRoot: string, field: string): ChartEdge {
  if (!isRecord(raw)) throw new Error(`Invalid ${field}: expected object`);
  const from = asNonEmptyString(raw.from, `${field}.from`);
  const to = asNonEmptyString(raw.to, `${field}.to`);
  const sourceRefs =
    raw.sourceRefs === undefined
      ? undefined
      : Array.isArray(raw.sourceRefs)
        ? raw.sourceRefs.map((r, i) => parseSourceRef(r, projectRoot, `${field}.sourceRefs[${i}]`))
        : (() => {
            throw new Error(`Invalid ${field}.sourceRefs: expected array`);
          })();
  let seq: number | undefined;
  if (raw.seq !== undefined) {
    if (typeof raw.seq !== "number" || !Number.isInteger(raw.seq) || raw.seq < 1) {
      throw new Error(`Invalid ${field}.seq: expected positive integer`);
    }
    seq = raw.seq;
  }
  return {
    id: asOptionalString(raw.id) ?? `e_${idx + 1}_${from}_${to}`,
    from,
    to,
    label: asOptionalString(raw.label),
    guard: asOptionalString(raw.guard),
    action: asOptionalString(raw.action),
    tone: raw.tone === undefined ? "default" : asEnum(raw.tone, TONES, "default", `${field}.tone`),
    style: asEnum(raw.style, EDGE_STYLES, "solid", `${field}.style`),
    notes: asOptionalString(raw.notes),
    seq,
    sourceRefs,
  };
}

export function parseChartDocument(raw: unknown, projectRoot: string, field = "chart"): ChartDocument {
  if (!isRecord(raw)) throw new Error(`Invalid ${field}: expected object`);
  const id = asNonEmptyString(raw.id, `${field}.id`);
  const title = asNonEmptyString(raw.title, `${field}.title`);
  const kind = asEnum(raw.kind, CHART_KINDS, "flowchart", `${field}.kind`);
  const scope = asEnum(raw.scope, CHART_SCOPES, "module", `${field}.scope`);
  const direction = asEnum(raw.direction, CHART_DIRECTIONS, "TB", `${field}.direction`);

  const groupsRaw = raw.groups === undefined ? [] : raw.groups;
  if (!Array.isArray(groupsRaw)) throw new Error(`Invalid ${field}.groups: expected array`);
  const groups = groupsRaw.map((g, i) => parseChartGroup(g, `${field}.groups[${i}]`));

  const nodesRaw = raw.nodes === undefined ? [] : raw.nodes;
  if (!Array.isArray(nodesRaw)) throw new Error(`Invalid ${field}.nodes: expected array`);
  const nodes = nodesRaw.map((n, i) => parseChartNode(n, projectRoot, `${field}.nodes[${i}]`));

  const seenNodeIds = new Set<string>();
  for (const node of nodes) {
    if (seenNodeIds.has(node.id)) {
      throw new Error(`Duplicate node id "${node.id}" in chart "${id}"`);
    }
    seenNodeIds.add(node.id);
  }

  const edgesRaw = raw.edges === undefined ? [] : raw.edges;
  if (!Array.isArray(edgesRaw)) throw new Error(`Invalid ${field}.edges: expected array`);
  const edges = edgesRaw.map((e, i) => parseChartEdge(e, i, projectRoot, `${field}.edges[${i}]`));

  return {
    id,
    title,
    kind,
    scope,
    direction,
    summary: asOptionalString(raw.summary),
    compactSummary: asOptionalString(raw.compactSummary),
    parentChartId: asOptionalString(raw.parentChartId),
    parentNodeId: asOptionalString(raw.parentNodeId),
    tags: asOptionalStringArray(raw.tags, `${field}.tags`),
    groups,
    nodes,
    edges,
    notes: asOptionalStringArray(raw.notes, `${field}.notes`),
    updatedAt: asOptionalString(raw.updatedAt) ?? new Date().toISOString(),
  };
}

export function parseScenarioStep(raw: unknown, idx: number, field: string): ScenarioStep {
  if (!isRecord(raw)) throw new Error(`Invalid ${field}: expected object`);
  const chartId = asNonEmptyString(raw.chartId, `${field}.chartId`);
  const nodeId = asOptionalString(raw.nodeId);
  const edgeId = asOptionalString(raw.edgeId);
  if (!nodeId && !edgeId) {
    throw new Error(`Invalid ${field}: expected nodeId and/or edgeId`);
  }
  let stateVars: Record<string, string | number | boolean> | undefined;
  if (isRecord(raw.stateVars)) {
    stateVars = {};
    for (const [k, v] of Object.entries(raw.stateVars)) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        stateVars[k] = v;
      }
    }
  }
  const delayMs =
    typeof raw.delayMs === "number" && Number.isFinite(raw.delayMs) && raw.delayMs >= 100
      ? Math.min(10000, Math.round(raw.delayMs))
      : undefined;
  return {
    id: asOptionalString(raw.id) ?? `step-${idx + 1}`,
    chartId,
    nodeId,
    edgeId,
    title: asNonEmptyString(raw.title ?? edgeId ?? nodeId, `${field}.title`),
    note: asOptionalString(raw.note),
    event: asOptionalString(raw.event),
    stateVars,
    tone: raw.tone === undefined ? undefined : asEnum(raw.tone, TONES, "accent", `${field}.tone`),
    delayMs,
  };
}

export function parseScenarioDocument(raw: unknown, field = "scenario"): ScenarioDocument {
  if (!isRecord(raw)) throw new Error(`Invalid ${field}: expected object`);
  const id = asNonEmptyString(raw.id, `${field}.id`);
  const title = asNonEmptyString(raw.title, `${field}.title`);
  const stepsRaw = Array.isArray(raw.steps) ? raw.steps : [];
  if (stepsRaw.length === 0) throw new Error(`Invalid ${field}.steps: expected non-empty array`);
  const steps = stepsRaw.map((s, i) => parseScenarioStep(s, i, `${field}.steps[${i}]`));
  const speedMs =
    typeof raw.speedMs === "number" && Number.isFinite(raw.speedMs) && raw.speedMs >= 100
      ? Math.min(10000, Math.round(raw.speedMs))
      : undefined;
  return {
    id,
    title,
    description: asOptionalString(raw.description),
    chartId: asOptionalString(raw.chartId) ?? steps[0]?.chartId,
    speedMs,
    steps,
    updatedAt: asOptionalString(raw.updatedAt) ?? new Date().toISOString(),
  };
}

export function parsePlaybackState(raw: unknown): PlaybackState {
  if (!isRecord(raw)) {
    return { stepIndex: 0, playing: false, speedMs: 900, autoNavigate: true };
  }
  const stepIndex =
    typeof raw.stepIndex === "number" && Number.isInteger(raw.stepIndex) && raw.stepIndex >= 0
      ? raw.stepIndex
      : 0;
  const speedMs =
    typeof raw.speedMs === "number" && Number.isFinite(raw.speedMs) && raw.speedMs >= 100
      ? Math.min(10000, Math.round(raw.speedMs))
      : 900;
  return {
    scenarioId: asOptionalString(raw.scenarioId),
    stepIndex,
    playing: typeof raw.playing === "boolean" ? raw.playing : false,
    speedMs,
    autoNavigate: typeof raw.autoNavigate === "boolean" ? raw.autoNavigate : true,
  };
}

export function parseWorkspacePane(raw: unknown, idx: number): WorkspacePane {
  if (!isRecord(raw)) throw new Error(`Invalid pane[${idx}]: expected object`);
  const chartId = asNonEmptyString(raw.chartId, `pane[${idx}].chartId`);
  const ratio =
    typeof raw.ratio === "number" && Number.isFinite(raw.ratio) && raw.ratio > 0.1 && raw.ratio < 10
      ? Number(raw.ratio.toFixed(3))
      : undefined;
  return {
    id: asOptionalString(raw.id) ?? `pane-${idx + 1}`,
    chartId,
    density: raw.density === undefined ? undefined : asEnum(raw.density, DENSITIES, "detailed", `pane[${idx}].density`),
    selectedNodeId: asOptionalString(raw.selectedNodeId),
    selectedEdgeId: asOptionalString(raw.selectedEdgeId),
    expandedNodes: asOptionalStringArray(raw.expandedNodes, `pane[${idx}].expandedNodes`),
    collapsedGroups: asOptionalStringArray(raw.collapsedGroups, `pane[${idx}].collapsedGroups`),
    titleOverride: asOptionalString(raw.titleOverride),
    ratio,
  };
}

export function parseWorkspaceBoard(raw: unknown): WorkspaceBoard {
  if (!isRecord(raw)) throw new Error("Invalid board: expected object");
  const layout = asEnum(raw.layout, BOARD_LAYOUTS, "columns", "board.layout");
  const columns =
    typeof raw.columns === "number" && Number.isInteger(raw.columns) && raw.columns >= 1 && raw.columns <= 6
      ? raw.columns
      : 2;
  const density = asEnum(raw.density, DENSITIES, "detailed", "board.density");
  const syncSelection = typeof raw.syncSelection === "boolean" ? raw.syncSelection : true;
  const panesRaw = Array.isArray(raw.panes) ? raw.panes : [];
  const panes = panesRaw.map((p, i) => parseWorkspacePane(p, i));
  const sidebarWidth =
    typeof raw.sidebarWidth === "number" && Number.isFinite(raw.sidebarWidth)
      ? Math.min(680, Math.max(180, Math.round(raw.sidebarWidth)))
      : undefined;
  const inspectorWidth =
    typeof raw.inspectorWidth === "number" && Number.isFinite(raw.inspectorWidth)
      ? Math.min(720, Math.max(220, Math.round(raw.inspectorWidth)))
      : undefined;
  return {
    layout,
    columns,
    density,
    syncSelection,
    activePaneId: asOptionalString(raw.activePaneId) ?? panes[0]?.id,
    zoomedPaneId: asOptionalString(raw.zoomedPaneId),
    sidebarWidth,
    inspectorWidth,
    panes,
  };
}

export function createEmptyStore(projectRoot: string): StoreDocument {
  return {
    version: STORE_VERSION,
    projectRoot: resolve(projectRoot),
    updatedAt: new Date().toISOString(),
    fileHashes: {},
    board: {
      layout: "columns",
      columns: 2,
      density: "detailed",
      syncSelection: true,
      panes: [],
    },
    charts: {},
    scenarios: {},
  };
}

export function parseStoreDocument(raw: unknown, fallbackRoot: string): StoreDocument {
  if (!isRecord(raw)) throw new Error("Invalid store JSON: expected object");
  if (raw.version !== STORE_VERSION) {
    throw new Error(`Unsupported store version: ${String(raw.version)} (expected ${STORE_VERSION})`);
  }
  const projectRoot = resolve(asOptionalString(raw.projectRoot) ?? fallbackRoot);
  const fileHashes: Record<string, FileHashRecord> = {};
  if (isRecord(raw.fileHashes)) {
    for (const [k, v] of Object.entries(raw.fileHashes)) {
      if (isRecord(v) && typeof v.sha256 === "string" && typeof v.lineCount === "number") {
        fileHashes[normalizePosixPath(k)] = {
          sha256: v.sha256,
          lineCount: v.lineCount,
          checkedAt: asOptionalString(v.checkedAt) ?? new Date().toISOString(),
        };
      }
    }
  }
  const charts: Record<string, ChartDocument> = {};
  if (isRecord(raw.charts)) {
    for (const [k, v] of Object.entries(raw.charts)) {
      const parsed = parseChartDocument(v, projectRoot, `charts.${k}`);
      charts[parsed.id] = parsed;
    }
  }
  const scenarios: Record<string, ScenarioDocument> = {};
  if (isRecord(raw.scenarios)) {
    for (const [k, v] of Object.entries(raw.scenarios)) {
      const parsed = parseScenarioDocument(v, `scenarios.${k}`);
      scenarios[parsed.id] = parsed;
    }
  }
  const playback = raw.playback ? parsePlaybackState(raw.playback) : undefined;
  const board = raw.board ? parseWorkspaceBoard(raw.board) : createEmptyStore(projectRoot).board;
  return {
    version: STORE_VERSION,
    projectRoot,
    updatedAt: asOptionalString(raw.updatedAt) ?? new Date().toISOString(),
    rootChartId: asOptionalString(raw.rootChartId),
    fileHashes,
    board,
    charts,
    scenarios,
    playback,
  };
}

// ---------------------------------------------------------------------------
// SHA-256 hashing & line-slice drift engine
// ---------------------------------------------------------------------------

export function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function splitLinesNormalized(content: string): string[] {
  return content.replace(/\r\n/g, "\n").split("\n");
}

const DOC_CACHE = new Map<
  string,
  { mtimeMs: number; size: number; entry: { content: string; sha256: string; lines: string[]; docKind: "pdf" | "docx" | "xlsx" | "text" } }
>();

async function readDocumentNormalized(absPath: string): Promise<{
  content: string;
  sha256: string;
  lines: string[];
  docKind: "pdf" | "docx" | "xlsx" | "text";
} | null> {
  const low = absPath.toLowerCase();
  try {
    const st = await stat(absPath);
    const cached = DOC_CACHE.get(absPath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.entry;
    }
    const rawBytes = await readFile(absPath);
    const rawSha = createHash("sha256").update(rawBytes).digest("hex");

    if (low.endsWith(".pdf")) {
      const proc = Bun.spawn(["pdftotext", "-layout", absPath, "-"], { stdout: "pipe", stderr: "pipe" });
      const [exitCode, stdoutBuf] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
      if (exitCode === 0) {
        const pages = stdoutBuf.split("\f");
        const lines: string[] = [];
        for (let pi = 0; pi < pages.length; pi += 1) {
          const pg = pages[pi]!.trimEnd();
          if (!pg && pi === pages.length - 1) continue;
          if (pages.length > 1) lines.push(`=== Page ${pi + 1} ===`);
          for (const ln of splitLinesNormalized(pg)) {
            lines.push(ln);
          }
        }
        const normalizedContent = lines.join("\n");
        const entry = { content: normalizedContent, sha256: rawSha, lines, docKind: "pdf" as const };
        DOC_CACHE.set(absPath, { mtimeMs: st.mtimeMs, size: st.size, entry });
        return entry;
      }
      return null;
    }
    if (low.endsWith(".docx")) {
      const proc = Bun.spawnSync(
        [
          "python3",
          "-c",
          "import sys,zipfile,xml.etree.ElementTree as ET\n" +
            "with zipfile.ZipFile(sys.argv[1]) as z:\n" +
            "  xml_data=z.read('word/document.xml')\n" +
            "root=ET.fromstring(xml_data)\n" +
            "out=[]\n" +
            "for p in root.iter('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}p'):\n" +
            "  t=''.join(x.text or '' for x in p.iter('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t'))\n" +
            "  if t.strip(): out.append(t.strip())\n" +
            "sys.stdout.write('\\n'.join(out))",
          absPath,
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      if (proc.exitCode === 0) {
        const normalizedContent = proc.stdout.toString("utf8");
        return {
          content: normalizedContent,
          sha256: rawSha,
          lines: splitLinesNormalized(normalizedContent),
          docKind: "docx",
        };
      }
      return null;
    }

    if (low.endsWith(".xlsx")) {
      const proc = Bun.spawnSync(
        [
          "python3",
          "-c",
          "import sys,openpyxl\n" +
            "wb=openpyxl.load_workbook(sys.argv[1],data_only=True)\n" +
            "out=[]\n" +
            "for name in wb.sheetnames:\n" +
            "  out.append(f'=== Sheet {name} ===')\n" +
            "  ws=wb[name]\n" +
            "  for row in ws.iter_rows(values_only=True):\n" +
            "    vals=[str(v) if v is not None else '' for v in row]\n" +
            "    if any(vals): out.append(' | '.join(vals))\n" +
            "sys.stdout.write('\\n'.join(out))",
          absPath,
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      if (proc.exitCode === 0) {
        const normalizedContent = proc.stdout.toString("utf8");
        return {
          content: normalizedContent,
          sha256: rawSha,
          lines: splitLinesNormalized(normalizedContent),
          docKind: "xlsx",
        };
      }
      return null;
    }

    const text = rawBytes.toString("utf8");
    const entry = {
      content: text,
      sha256: rawSha,
      lines: splitLinesNormalized(text),
      docKind: "text" as const,
    };
    DOC_CACHE.set(absPath, { mtimeMs: st.mtimeMs, size: st.size, entry });
    return entry;
  } catch {
    return null;
  }
}

function hashLineRange(lines: readonly string[], start1: number, end1: number): string {
  const clampedStart = Math.max(1, start1);
  const clampedEnd = Math.min(lines.length, end1);
  if (clampedEnd < clampedStart) return sha256Text("");
  return sha256Text(lines.slice(clampedStart - 1, clampedEnd).join("\n"));
}

function computeContextHashes(lines: readonly string[], start1: number, end1: number): { before: string; after: string } {
  const before = hashLineRange(lines, Math.max(1, start1 - 3), start1 - 1);
  const after = hashLineRange(lines, end1 + 1, Math.min(lines.length, end1 + 3));
  return { before, after };
}

async function readProjectFileLines(
  projectRoot: string,
  relPath: string,
  cache: Map<string, { content: string; sha256: string; lines: string[]; docKind?: string } | null>,
): Promise<{ content: string; sha256: string; lines: string[]; docKind?: string } | null> {
  const key = normalizePosixPath(relPath);
  const existing = cache.get(key);
  if (existing !== undefined) return existing;
  try {
    const { abs } = resolveSafeProjectPath(projectRoot, key, { allowExternalDoc: isDocumentPath(key) });
    const entry = await readDocumentNormalized(abs);
    cache.set(key, entry);
    return entry;
  } catch {
    cache.set(key, null);
    return null;
  }
}
export async function stampStoreHashes(
  store: StoreDocument,
  opts: { targetChartIds?: ReadonlySet<string>; autoRelocate?: boolean } = {},
): Promise<{ relocated: number; updated: number; missing: number }> {
  const fileCache = new Map<string, { content: string; sha256: string; lines: string[] } | null>();
  const now = new Date().toISOString();
  let relocated = 0;
  let updated = 0;
  let missing = 0;

  const stampRefs = async (refs: SourceRef[] | undefined): Promise<void> => {
    if (!refs) return;
    for (const ref of refs) {
      const fileData = await readProjectFileLines(store.projectRoot, ref.file, fileCache);
      if (!fileData) {
        missing += 1;
        continue;
      }
      store.fileHashes[ref.file] = {
        sha256: fileData.sha256,
        lineCount: fileData.lines.length,
        checkedAt: now,
      };

      const span = ref.endLine - ref.startLine;
      const currentSlice =
        ref.endLine <= fileData.lines.length ? hashLineRange(fileData.lines, ref.startLine, ref.endLine) : "";

      if (opts.autoRelocate && ref.sliceSha256 && currentSlice !== ref.sliceSha256) {
        const matches: number[] = [];
        for (let candidateStart = 1; candidateStart + span <= fileData.lines.length; candidateStart += 1) {
          if (hashLineRange(fileData.lines, candidateStart, candidateStart + span) === ref.sliceSha256) {
            matches.push(candidateStart);
          }
        }
        if (matches.length === 1) {
          ref.startLine = matches[0]!;
          ref.endLine = matches[0]! + span;
          relocated += 1;
        } else if (matches.length > 1) {
          // Tie-break by nearest line distance + context match
          let bestStart = matches[0]!;
          let bestScore = -1;
          for (const m of matches) {
            const ctx = computeContextHashes(fileData.lines, m, m + span);
            let score = 0;
            if (ref.contextBeforeSha256 && ctx.before === ref.contextBeforeSha256) score += 2;
            if (ref.contextAfterSha256 && ctx.after === ref.contextAfterSha256) score += 2;
            if (score > bestScore || (score === bestScore && Math.abs(m - ref.startLine) < Math.abs(bestStart - ref.startLine))) {
              bestScore = score;
              bestStart = m;
            }
          }
          if (bestScore > 0) {
            ref.startLine = bestStart;
            ref.endLine = bestStart + span;
            relocated += 1;
          }
        }
      }

      const clampedEnd = Math.min(ref.endLine, fileData.lines.length);
      const clampedStart = Math.min(ref.startLine, Math.max(1, clampedEnd));
      ref.startLine = clampedStart;
      ref.endLine = clampedEnd;
      ref.fileSha256 = fileData.sha256;
      ref.sliceSha256 = hashLineRange(fileData.lines, ref.startLine, ref.endLine);
      const ctx = computeContextHashes(fileData.lines, ref.startLine, ref.endLine);
      ref.contextBeforeSha256 = ctx.before;
      ref.contextAfterSha256 = ctx.after;
      ref.verifiedAt = now;
      updated += 1;
    }
  };

  for (const chart of Object.values(store.charts)) {
    if (opts.targetChartIds && !opts.targetChartIds.has(chart.id)) continue;
    for (const node of chart.nodes) {
      await stampRefs(node.sourceRefs);
    }
    for (const edge of chart.edges) {
      await stampRefs(edge.sourceRefs);
    }
  }

  store.updatedAt = now;
  return { relocated, updated, missing };
}
export async function inspectStoreStatus(store: StoreDocument): Promise<StatusReport> {
  const fileCache = new Map<string, { content: string; sha256: string; lines: string[] } | null>();
  const counts: Record<RefStatusKind, number> = {
    clean: 0,
    shifted: 0,
    modified: 0,
    missing: 0,
    unanchored: 0,
  };
  const entries: SourceRefStatus[] = [];
  const staleChartSet = new Set<string>();
  const changedFileSet = new Set<string>();
  let totalNodes = 0;
  let totalRefs = 0;

  const checkRefs = async (
    chart: ChartDocument,
    refs: SourceRef[] | undefined,
    owner: { nodeId?: string; edgeId?: string; unanchored?: boolean },
  ): Promise<void> => {
    const { unanchored, ...ids } = owner;
    if (!refs || refs.length === 0) {
      if (!unanchored) return;
      counts.unanchored += 1;
      entries.push({
        chartId: chart.id,
        ...ids,
        refIndex: -1,
        file: "",
        startLine: 0,
        endLine: 0,
        status: "unanchored",
      });
      return;
    }

    for (let i = 0; i < refs.length; i += 1) {
      const ref = refs[i]!;
      totalRefs += 1;
      const fileData = await readProjectFileLines(store.projectRoot, ref.file, fileCache);
      if (!fileData) {
        counts.missing += 1;
        staleChartSet.add(chart.id);
        changedFileSet.add(ref.file);
        entries.push({
          chartId: chart.id,
          ...ids,
          refIndex: i,
          file: ref.file,
          startLine: ref.startLine,
          endLine: ref.endLine,
          status: "missing",
          reason: "File deleted or unreadable",
        });
        continue;
      }

      if (ref.fileSha256 && fileData.sha256 !== ref.fileSha256) {
        changedFileSet.add(ref.file);
      }

      if (!ref.sliceSha256) {
        counts.modified += 1;
        staleChartSet.add(chart.id);
        entries.push({
          chartId: chart.id,
          ...ids,
          refIndex: i,
          file: ref.file,
          startLine: ref.startLine,
          endLine: ref.endLine,
          status: "modified",
          reason: "No stored sliceSha256; run rehash",
        });
        continue;
      }

      if (ref.endLine <= fileData.lines.length) {
        const currentSlice = hashLineRange(fileData.lines, ref.startLine, ref.endLine);
        if (currentSlice === ref.sliceSha256) {
          counts.clean += 1;
          entries.push({
            chartId: chart.id,
            ...ids,
            refIndex: i,
            file: ref.file,
            startLine: ref.startLine,
            endLine: ref.endLine,
            status: "clean",
          });
          continue;
        }
      }

      // Check if exact line slice shifted vertically elsewhere in the file
      const span = ref.endLine - ref.startLine;
      const shiftedStarts: number[] = [];
      for (let s = 1; s + span <= fileData.lines.length; s += 1) {
        if (hashLineRange(fileData.lines, s, s + span) === ref.sliceSha256) {
          shiftedStarts.push(s);
        }
      }
      if (shiftedStarts.length >= 1) {
        const best = shiftedStarts.reduce((a, b) =>
          Math.abs(b - ref.startLine) < Math.abs(a - ref.startLine) ? b : a,
        );
        counts.shifted += 1;
        staleChartSet.add(chart.id);
        changedFileSet.add(ref.file);
        entries.push({
          chartId: chart.id,
          ...ids,
          refIndex: i,
          file: ref.file,
          startLine: ref.startLine,
          endLine: ref.endLine,
          status: "shifted",
          suggestedStartLine: best,
          suggestedEndLine: best + span,
          reason: `Identical code moved to lines ${best}..${best + span}`,
        });
        continue;
      }

      counts.modified += 1;
      staleChartSet.add(chart.id);
      changedFileSet.add(ref.file);
      entries.push({
        chartId: chart.id,
        ...ids,
        refIndex: i,
        file: ref.file,
        startLine: ref.startLine,
        endLine: ref.endLine,
        status: "modified",
        reason: `Lines ${ref.startLine}..${ref.endLine} content changed`,
      });
    }
  };

  for (const chart of Object.values(store.charts)) {
    for (const node of chart.nodes) {
      totalNodes += 1;
      await checkRefs(chart, node.sourceRefs, { nodeId: node.id, unanchored: true });
    }
    for (const edge of chart.edges) {
      await checkRefs(chart, edge.sourceRefs, { edgeId: edge.id });
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    projectRoot: store.projectRoot,
    overall: staleChartSet.size > 0 ? "stale" : "clean",
    totalCharts: Object.keys(store.charts).length,
    totalNodes,
    totalRefs,
    counts,
    staleChartIds: [...staleChartSet],
    entries,
    changedFiles: [...changedFileSet],
  };
}

// ---------------------------------------------------------------------------
// Store persistence & mutations
// ---------------------------------------------------------------------------

export async function loadStore(storePath: string, projectRoot: string): Promise<StoreDocument> {
  if (!existsSync(storePath)) {
    return createEmptyStore(projectRoot);
  }
  const text = await readFile(storePath, "utf8");
  const raw: unknown = JSON.parse(text);
  return parseStoreDocument(raw, projectRoot);
}

export async function saveStore(storePath: string, store: StoreDocument): Promise<void> {
  await mkdir(dirname(storePath), { recursive: true });
  store.updatedAt = new Date().toISOString();
  const tmpPath = `${storePath}.${process.pid}.tmp`;
  await writeFile(tmpPath, JSON.stringify(store, null, 2) + "\n", "utf8");
  const { rename } = await import("node:fs/promises");
  await rename(tmpPath, storePath);
}

export function ensureDefaultBoard(store: StoreDocument): void {
  const validPanes = store.board.panes.filter((p) => Boolean(store.charts[p.chartId]));
  if (validPanes.length > 0) {
    store.board.panes = validPanes;
    if (!store.board.activePaneId || !validPanes.some((p) => p.id === store.board.activePaneId)) {
      store.board.activePaneId = validPanes[0]!.id;
    }
    if (store.board.zoomedPaneId && !validPanes.some((p) => p.id === store.board.zoomedPaneId)) {
      delete store.board.zoomedPaneId;
    }
    return;
  }
  const firstId =
    (store.rootChartId && store.charts[store.rootChartId] ? store.rootChartId : undefined) ??
    Object.keys(store.charts)[0];
  if (!firstId) {
    store.board.panes = [];
    store.board.activePaneId = undefined;
    delete store.board.zoomedPaneId;
    return;
  }
  // Default to one focused pane (agents can split or add panes dynamically like herdr)
  const firstPane: WorkspacePane = { id: "pane-1", chartId: firstId, density: store.board.density };
  store.board.panes = [firstPane];
  store.board.activePaneId = firstPane.id;
  delete store.board.zoomedPaneId;
}

function nextUniquePaneId(board: WorkspaceBoard): string {
  const used = new Set(board.panes.map((p) => p.id));
  let n = board.panes.length + 1;
  while (used.has(`pane-${n}`)) n += 1;
  return `pane-${n}`;
}

export function applyPaneAction(store: StoreDocument, rawAction: unknown): { board: WorkspaceBoard; pane?: WorkspacePane } {
  ensureDefaultBoard(store);
  if (!isRecord(rawAction)) throw new Error("Invalid pane action: expected object");
  const action = asNonEmptyString(rawAction.action, "action");
  const board = store.board;

  const findIdx = (pid?: unknown): number => {
    const id = asOptionalString(pid) ?? board.activePaneId ?? board.panes[0]?.id;
    if (!id) return -1;
    return board.panes.findIndex((p) => p.id === id);
  };

  if (action === "open") {
    const chartId = asNonEmptyString(rawAction.chartId, "chartId");
    if (!store.charts[chartId]) throw new Error(`Unknown chart "${chartId}"`);
    const density = rawAction.density === undefined ? undefined : asEnum(rawAction.density, DENSITIES, undefined, "density");
    const idx = findIdx(rawAction.paneId);
    if (idx < 0) {
      const pane: WorkspacePane = { id: nextUniquePaneId(board), chartId, density };
      board.panes.push(pane);
      board.activePaneId = pane.id;
      return { board, pane };
    }
    const target = board.panes[idx]!;
    target.chartId = chartId;
    if (density) target.density = density;
    delete target.selectedNodeId;
    delete target.selectedEdgeId;
    if (rawAction.focus !== false) board.activePaneId = target.id;
    return { board, pane: target };
  }

  if (action === "split") {
    const requestedChart = asOptionalString(rawAction.chartId);
    const baseIdx = findIdx(rawAction.paneId);
    const basePane = baseIdx >= 0 ? board.panes[baseIdx] : undefined;
    const chartId = requestedChart ?? basePane?.chartId ?? store.rootChartId ?? Object.keys(store.charts)[0];
    if (!chartId || !store.charts[chartId]) throw new Error(`Unknown chart "${chartId ?? ""}"`);
    const direction = asOptionalString(rawAction.direction);
    if (direction === "down") board.layout = "rows";
    else if (direction === "right") board.layout = "columns";
    const density = rawAction.density === undefined ? undefined : asEnum(rawAction.density, DENSITIES, undefined, "density");
    const ratio =
      typeof rawAction.ratio === "number" && Number.isFinite(rawAction.ratio) && rawAction.ratio > 0.1 && rawAction.ratio < 10
        ? Number(rawAction.ratio.toFixed(3))
        : undefined;
    const newPane: WorkspacePane = {
      id: nextUniquePaneId(board),
      chartId,
      density: density ?? board.density,
      ratio,
    };
    const insertAt = baseIdx >= 0 ? baseIdx + 1 : board.panes.length;
    board.panes.splice(insertAt, 0, newPane);
    if (rawAction.focus !== false) {
      board.activePaneId = newPane.id;
    }
    delete board.zoomedPaneId;
    return { board, pane: newPane };
  }

  if (action === "focus") {
    if (board.panes.length === 0) throw new Error("No open panes");
    const explicitId = asOptionalString(rawAction.paneId);
    const dir = asOptionalString(rawAction.direction);
    if (dir && !explicitId) {
      const curIdx = Math.max(0, findIdx(undefined));
      const delta = dir === "left" || dir === "up" ? -1 : 1;
      const nextIdx = Math.min(board.panes.length - 1, Math.max(0, curIdx + delta));
      board.activePaneId = board.panes[nextIdx]!.id;
      return { board, pane: board.panes[nextIdx] };
    }
    const idx = findIdx(explicitId);
    if (idx < 0) throw new Error(`Pane "${explicitId ?? ""}" not found`);
    board.activePaneId = board.panes[idx]!.id;
    return { board, pane: board.panes[idx] };
  }

  if (action === "swap") {
    if (board.panes.length < 2) throw new Error("Need at least 2 panes to swap");
    const srcIdx = findIdx(rawAction.paneId);
    if (srcIdx < 0) throw new Error("Source pane not found");
    let dstIdx = -1;
    const targetId = asOptionalString(rawAction.targetPaneId);
    const dir = asOptionalString(rawAction.direction);
    if (targetId) {
      dstIdx = board.panes.findIndex((p) => p.id === targetId);
    } else if (dir) {
      const delta = dir === "left" || dir === "up" ? -1 : 1;
      dstIdx = srcIdx + delta;
    }
    if (dstIdx < 0 || dstIdx >= board.panes.length) {
      throw new Error("Target neighbor pane out of bounds");
    }
    const tmp = board.panes[srcIdx]!;
    board.panes[srcIdx] = board.panes[dstIdx]!;
    board.panes[dstIdx] = tmp;
    return { board, pane: board.panes[dstIdx] };
  }

  if (action === "resize") {
    const idx = findIdx(rawAction.paneId);
    if (idx < 0) throw new Error("Pane not found");
    const amount = typeof rawAction.amount === "number" && Number.isFinite(rawAction.amount) ? rawAction.amount : undefined;
    const ratio = typeof rawAction.ratio === "number" && Number.isFinite(rawAction.ratio) ? rawAction.ratio : undefined;
    const pane = board.panes[idx]!;
    const cur = pane.ratio ?? 1;
    const nextRatio = ratio ?? (amount !== undefined ? cur + amount : cur);
    pane.ratio = Number(Math.min(6, Math.max(0.25, nextRatio)).toFixed(3));
    return { board, pane };
  }

  if (action === "zoom") {
    const idx = findIdx(rawAction.paneId);
    if (idx < 0) throw new Error("Pane not found");
    const targetId = board.panes[idx]!.id;
    const mode = asOptionalString(rawAction.mode) ?? "toggle";
    if (mode === "on") board.zoomedPaneId = targetId;
    else if (mode === "off") delete board.zoomedPaneId;
    else if (board.zoomedPaneId === targetId) delete board.zoomedPaneId;
    else board.zoomedPaneId = targetId;
    board.activePaneId = targetId;
    return { board, pane: board.panes[idx] };
  }

  if (action === "density") {
    const idx = findIdx(rawAction.paneId);
    if (idx < 0) throw new Error("Pane not found");
    const pane = board.panes[idx]!;
    const explicit = rawAction.density === undefined ? undefined : asEnum(rawAction.density, DENSITIES, undefined, "density");
    const cur = pane.density ?? board.density;
    pane.density = explicit ?? (cur === "detailed" ? "compact" : "detailed");
    return { board, pane };
  }

  if (action === "select") {
    const idx = findIdx(rawAction.paneId);
    if (idx < 0) throw new Error("Pane not found");
    const pane = board.panes[idx]!;
    const chart = store.charts[pane.chartId];
    const nodeId = asOptionalString(rawAction.nodeId);
    const edgeId = asOptionalString(rawAction.edgeId);
    if (nodeId) {
      if (chart && !chart.nodes.some((n) => n.id === nodeId)) throw new Error(`Node "${nodeId}" not in chart "${pane.chartId}"`);
      pane.selectedNodeId = nodeId;
      delete pane.selectedEdgeId;
    } else if (edgeId) {
      if (chart && !chart.edges.some((e) => e.id === edgeId)) throw new Error(`Edge "${edgeId}" not in chart "${pane.chartId}"`);
      pane.selectedEdgeId = edgeId;
      delete pane.selectedNodeId;
    } else {
      delete pane.selectedNodeId;
      delete pane.selectedEdgeId;
    }
    board.activePaneId = pane.id;
    return { board, pane };
  }

  if (action === "expand") {
    const idx = findIdx(rawAction.paneId);
    if (idx < 0) throw new Error("Pane not found");
    const pane = board.panes[idx]!;
    const nodeId = asNonEmptyString(rawAction.nodeId, "nodeId");
    const chart = store.charts[pane.chartId];
    const node = chart?.nodes.find((n) => n.id === nodeId);
    if (!node) throw new Error(`Node "${nodeId}" not found in chart "${pane.chartId}"`);
    if (!node.childChartId || !store.charts[node.childChartId]) {
      throw new Error(`Node "${nodeId}" has no expandable childChartId`);
    }
    const list = new Set(pane.expandedNodes ?? []);
    const mode = asOptionalString(rawAction.mode) ?? "toggle";
    if (mode === "on") list.add(nodeId);
    else if (mode === "off") list.delete(nodeId);
    else if (list.has(nodeId)) list.delete(nodeId);
    else list.add(nodeId);
    pane.expandedNodes = [...list];
    board.activePaneId = pane.id;
    return { board, pane };
  }

  if (action === "close") {
    const idx = findIdx(rawAction.paneId);
    if (idx < 0) throw new Error("Pane not found");
    if (board.panes.length <= 1) throw new Error("Cannot close the last remaining pane");
    const [removed] = board.panes.splice(idx, 1);
    if (board.zoomedPaneId === removed?.id) delete board.zoomedPaneId;
    if (board.activePaneId === removed?.id) {
      board.activePaneId = board.panes[Math.max(0, idx - 1)]?.id;
    }
    return { board, pane: board.panes.find((p) => p.id === board.activePaneId) };
  }

  throw new Error(`Unsupported pane action "${action}"`);
}
export function applyScenarioAction(
  store: StoreDocument,
  rawAction: unknown,
): { playback: PlaybackState; board: WorkspaceBoard } {
  ensureDefaultBoard(store);
  if (!isRecord(rawAction)) throw new Error("Invalid scenario action: expected object");
  const action = asNonEmptyString(rawAction.action, "action");
  const cur: PlaybackState = store.playback
    ? { ...store.playback }
    : { stepIndex: 0, playing: false, speedMs: 900, autoNavigate: true };

  if (action === "upsert") {
    const sc = parseScenarioDocument(rawAction.scenario, "scenario");
    store.scenarios[sc.id] = sc;
    cur.scenarioId = sc.id;
    cur.stepIndex = 0;
    cur.playing = false;
    if (sc.speedMs) cur.speedMs = sc.speedMs;
    store.playback = cur;
    return { playback: cur, board: store.board };
  }

  if (action === "generate") {
    const chartId =
      asOptionalString(rawAction.chartId) ??
      store.board.panes.find((p) => p.id === store.board.activePaneId)?.chartId ??
      store.rootChartId ??
      Object.keys(store.charts)[0];
    if (!chartId || !store.charts[chartId]) throw new Error(`Chart "${chartId ?? ""}" not found`);
    const scenario = generateScenarioForChart(store.charts[chartId]!, {
      id: asOptionalString(rawAction.scenarioId),
      title: asOptionalString(rawAction.title),
      speedMs:
        typeof rawAction.speedMs === "number" && Number.isFinite(rawAction.speedMs) ? rawAction.speedMs : undefined,
      maxSteps:
        typeof rawAction.maxSteps === "number" && Number.isFinite(rawAction.maxSteps) ? rawAction.maxSteps : undefined,
    });
    store.scenarios[scenario.id] = scenario;
    const pb: PlaybackState = {
      scenarioId: scenario.id,
      stepIndex: 0,
      playing: false,
      speedMs: scenario.speedMs ?? 1200,
      autoNavigate: true,
    };
    store.playback = pb;
    return { playback: pb, board: store.board };
  }

  const scenarioIds = Object.keys(store.scenarios);
  const targetId = asOptionalString(rawAction.scenarioId) ?? cur.scenarioId ?? scenarioIds[0];
  if (!targetId || !store.scenarios[targetId]) {
    throw new Error(`Scenario "${targetId ?? ""}" not found`);
  }
  const scenario = store.scenarios[targetId]!;
  cur.scenarioId = scenario.id;
  if (typeof rawAction.speedMs === "number" && Number.isFinite(rawAction.speedMs) && rawAction.speedMs >= 100) {
    cur.speedMs = Math.min(10000, Math.round(rawAction.speedMs));
  }
  if (typeof rawAction.autoNavigate === "boolean") {
    cur.autoNavigate = rawAction.autoNavigate;
  }

  if (action === "load") {
    const idx =
      typeof rawAction.stepIndex === "number" && Number.isInteger(rawAction.stepIndex) ? rawAction.stepIndex : 0;
    cur.stepIndex = Math.min(scenario.steps.length - 1, Math.max(0, idx));
    cur.playing = Boolean(rawAction.play);
  } else if (action === "play") {
    // Replaying a finished scenario restarts it instead of sitting at the last step.
    if (!rawAction.keepIndex && cur.stepIndex >= scenario.steps.length - 1) cur.stepIndex = 0;
    cur.playing = true;
  } else if (action === "pause") {
    cur.playing = false;
  } else if (action === "reset") {
    cur.stepIndex = 0;
    cur.playing = false;
  } else if (action === "next") {
    const last = scenario.steps.length - 1;
    if (cur.stepIndex < last) {
      cur.stepIndex += 1;
    } else {
      // Clamp at the end (never silently wrap) and stop playback there.
      cur.stepIndex = last;
      cur.playing = false;
    }
  } else if (action === "prev") {
    cur.stepIndex = Math.max(0, cur.stepIndex - 1);
  } else if (action === "step") {
    const idx =
      typeof rawAction.stepIndex === "number" && Number.isInteger(rawAction.stepIndex)
        ? rawAction.stepIndex
        : cur.stepIndex;
    cur.stepIndex = Math.min(scenario.steps.length - 1, Math.max(0, idx));
  } else {
    throw new Error(`Unsupported scenario action "${action}"`);
  }

  store.playback = cur;
  const step = scenario.steps[cur.stepIndex];
  if (step && cur.autoNavigate) {
    const board = store.board;
    const matchingPane =
      board.panes.find((p) => p.id === board.activePaneId && p.chartId === step.chartId) ??
      board.panes.find((p) => p.chartId === step.chartId) ??
      board.panes.find((p) => p.id === board.activePaneId) ??
      board.panes[0];
    if (matchingPane && store.charts[step.chartId]) {
      matchingPane.chartId = step.chartId;
      const chart = store.charts[step.chartId]!;
      // A step that targets a "detail-only" node (or an edge touching one) is only
      // rendered in Detailed density, so auto-switch the pane instead of "following" nothing.
      const touchedIds = step.nodeId
        ? [step.nodeId]
        : step.edgeId
          ? (() => {
              const edge = chart.edges.find((e) => e.id === step.edgeId);
              return edge ? [edge.from, edge.to] : [];
            })()
          : [];
      const needsDetailed = touchedIds.some((id) =>
        (chart.nodes.find((n) => n.id === id)?.tags ?? []).includes("detail-only"),
      );
      if (needsDetailed) matchingPane.density = "detailed";
      if (step.nodeId) {
        matchingPane.selectedNodeId = step.nodeId;
        delete matchingPane.selectedEdgeId;
      } else if (step.edgeId) {
        matchingPane.selectedEdgeId = step.edgeId;
        delete matchingPane.selectedNodeId;
      }
      board.activePaneId = matchingPane.id;
    }
  }

  return { playback: cur, board: store.board };
}

// ---------------------------------------------------------------------------
// Scenario generation (agents can mint deterministic walkthroughs on demand)
// ---------------------------------------------------------------------------

function scenarioSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function orderedSequenceMessages(chart: ChartDocument): ChartEdge[] {
  return chart.edges
    .map((edge, index) => ({ edge, index }))
    .sort((a, b) => {
      const seqA = a.edge.seq ?? a.index + 1;
      const seqB = b.edge.seq ?? b.index + 1;
      return seqA - seqB || a.index - b.index;
    })
    .map(({ edge }) => edge);
}

export function generateScenarioForChart(
  chart: ChartDocument,
  opts: { id?: string; title?: string; speedMs?: number; maxSteps?: number } = {},
): ScenarioDocument {
  const maxSteps = Math.max(2, Math.min(200, opts.maxSteps ?? 60));
  const byId = new Map(chart.nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, ChartEdge[]>();
  for (const e of chart.edges) {
    if (!outgoing.has(e.from)) outgoing.set(e.from, []);
    outgoing.get(e.from)!.push(e);
  }
  for (const list of outgoing.values()) {
    list.sort((a, b) => a.id.localeCompare(b.id));
  }

  const steps: ScenarioStep[] = [];
  let counter = 0;
  const pushStep = (step: Omit<ScenarioStep, "id" | "chartId">) => {
    if (steps.length >= maxSteps) return;
    counter += 1;
    steps.push({ id: `s${counter}`, chartId: chart.id, ...step });
  };

  // Follow document order so the tour matches the Step N / Decision N numbering on the cards.
  if (chart.kind === "sequence") {
    orderedSequenceMessages(chart).forEach((edge, messageIndex) => {
      if (steps.length >= maxSteps) return;
      const from = byId.get(edge.from);
      const to = byId.get(edge.to);
      pushStep({
        edgeId: edge.id,
        title: `${messageIndex + 1}. ${from?.label ?? edge.from} → ${to?.label ?? edge.to}${edge.label ? ": " + edge.label : ""}`,
        note: edge.notes || edge.action,
        event: edge.guard,
        tone: edge.tone ?? "default",
        stateVars: { message: messageIndex + 1, ...(edge.style === "dashed" ? { reply: true } : {}) },
      });
    });
  }
  for (const node of chart.kind === "sequence" ? [] : chart.nodes) {
    if (steps.length >= maxSteps) break;
    pushStep({
      nodeId: node.id,
      title: `${node.label}${node.compactSummary ? " · " + node.compactSummary : ""}`,
      note: node.compactSummary,
      tone: node.tone ?? "accent",
      stateVars: { step: steps.length + 1, kind: node.kind },
    });
    const outs = (outgoing.get(node.id) ?? []).filter((e) => byId.has(e.to));
    for (const edge of outs) {
      const isBranch = node.kind === "decision" || /^(yes|no)\b/i.test(edge.label ?? "");
      if (!isBranch) continue;
      if (steps.length >= maxSteps) break;
      pushStep({
        edgeId: edge.id,
        title: `${node.label} → ${edge.label || edge.guard || "branch"}`,
        note: edge.action,
        event: edge.guard,
        tone: edge.tone ?? "default",
        stateVars: { branch: (edge.label ?? "").split(":")[0] || "next" },
      });
    }
  }

  if (steps.length === 0) {
    for (const n of chart.nodes.slice(0, maxSteps)) {
      pushStep({ nodeId: n.id, title: `${n.label}${n.compactSummary ? " · " + n.compactSummary : ""}`, note: n.compactSummary, tone: n.tone ?? "accent" });
    }
  }

  const title = opts.title ?? `Walkthrough: ${chart.title}`;
  return {
    id: opts.id ?? (scenarioSlug(`tour-${chart.id}`) || `tour-${chart.id}`),
    title,
    description:
      chart.kind === "sequence"
        ? `Auto-generated ${steps.length}-step walkthrough over ${chart.edges.length} messages between ${chart.nodes.length} participants (ordered by seq).`
        : `Auto-generated ${steps.length}-step walkthrough over ${chart.nodes.length} nodes / ${chart.edges.length} edges (decision branches included).`,
    chartId: chart.id,
    speedMs: opts.speedMs ?? 1200,
    steps,
    updatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Formal verification: TLA+ / TLC model check + Lean 4 proof obligations
// ---------------------------------------------------------------------------

export interface FormalCheck {
  ran: boolean;
  ok: boolean;
  path: string;
  output: string;
}

export interface FormalVerificationResult {
  chartId: string;
  outDir: string;
  structural: { ok: boolean; issues: string[] };
  tla: FormalCheck & { cfgPath: string };
  lean: FormalCheck;
}

function leanIdent(id: string): string {
  const cleaned = id.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[A-Za-z]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

function tlaIdent(id: string): string {
  return id.replace(/[^A-Za-z0-9_]/g, "_");
}

export function structuralChecks(chart: ChartDocument): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  const ids = new Set(chart.nodes.map((n) => n.id));
  if (chart.kind === "sequence") {
    if (chart.nodes.length === 0) issues.push("sequence chart has no participants (nodes)");
    if (chart.edges.length === 0) issues.push("sequence chart has no messages (edges)");
    const seenSeq = new Map<number, string>();
    for (const [index, e] of chart.edges.entries()) {
      if (!ids.has(e.from)) issues.push(`message ${e.id}: unknown sender ${e.from}`);
      if (!ids.has(e.to)) issues.push(`message ${e.id}: unknown receiver ${e.to}`);
      const seq = e.seq ?? index + 1;
      const prior = seenSeq.get(seq);
      if (prior !== undefined) issues.push(`messages ${prior} and ${e.id} share seq ${seq}`);
      else seenSeq.set(seq, e.id);
      if (e.style === "dashed" && !e.label && !e.action) {
        issues.push(`message ${e.id}: reply has no label or action`);
      }
    }
    return { ok: issues.length === 0, issues };
  }
  for (const e of chart.edges) {
    if (!ids.has(e.from)) issues.push(`edge ${e.id}: unknown source ${e.from}`);
    if (!ids.has(e.to)) issues.push(`edge ${e.id}: unknown target ${e.to}`);
  }
  for (const n of chart.nodes) {
    if (n.kind !== "decision") continue;
    const outs = chart.edges.filter((e) => e.from === n.id);
    const yes = outs.some((e) => /^yes\b/i.test(e.label ?? "") || /yes/i.test(e.guard ?? ""));
    const no = outs.some((e) => /^no\b/i.test(e.label ?? "") || /no/i.test(e.guard ?? ""));
    const ins = chart.edges.filter((e) => e.to === n.id);
    if (ins.length < 1) issues.push(`decision ${n.id}: needs >=1 incoming edge (input)`);
    if (ins.length + outs.length < 3) {
      issues.push(`decision ${n.id}: needs >=3 edges total (input + Yes + No), has ${ins.length + outs.length}`);
    }
    if (outs.length < 2) issues.push(`decision ${n.id}: needs >=2 outgoing branches (has ${outs.length})`);
    if (!yes) issues.push(`decision ${n.id}: missing a Yes branch`);
    if (!no) issues.push(`decision ${n.id}: missing a No branch`);
  }
  const exits = chart.nodes.filter((n) => n.kind === "exit");
  if (chart.nodes.length > 0 && exits.length === 0) issues.push("chart has no exit node");
  for (const n of chart.nodes) {
    const outs = chart.edges.filter((e) => e.from === n.id);
    if (outs.length === 0 && n.kind !== "exit" && n.kind !== "error") {
      issues.push(`node ${n.id}: dead end (no outgoing edge and not kind "exit"/"error")`);
    }
  }
  // Reachability of at least one exit from an entry / indegree-0 node.
  const indeg = new Map<string, number>();
  for (const n of chart.nodes) indeg.set(n.id, 0);
  for (const e of chart.edges) if (indeg.has(e.to)) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const starts = chart.nodes.filter((n) => n.kind === "entry" || (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  const seen = new Set<string>(starts);
  const bfs: string[] = [...starts];
  const outMap = new Map<string, string[]>();
  for (const e of chart.edges) {
    if (!outMap.has(e.from)) outMap.set(e.from, []);
    outMap.get(e.from)!.push(e.to);
  }
  while (bfs.length > 0) {
    const cur = bfs.shift()!;
    for (const nxt of outMap.get(cur) ?? []) {
      if (!seen.has(nxt)) {
        seen.add(nxt);
        bfs.push(nxt);
      }
    }
  }
  for (const ex of exits) {
    if (!seen.has(ex.id)) issues.push(`exit ${ex.id} is unreachable from any entry`);
  }
  return { ok: issues.length === 0, issues };
}

export function buildTlaSpec(chart: ChartDocument): { module: string; cfg: string; moduleName: string } {
  const moduleName = `SA_${tlaIdent(chart.id)}`.slice(0, 60);
  const nodeIds = chart.nodes.map((n) => n.id);
  const exits = chart.nodes.filter((n) => n.kind === "exit").map((n) => n.id);
  const terminalSinks = chart.nodes
    .filter((n) => n.kind === "error" && !chart.edges.some((e) => e.from === n.id))
    .map((n) => n.id);
  const terminalIds = [...new Set([...exits, ...terminalSinks])];
  const entries = chart.nodes.filter((n) => n.kind === "entry").map((n) => n.id);
  const starts = entries.length > 0 ? entries : [nodeIds[0]!].filter(Boolean);
  const lit = (id: string) => `"${id.replace(/"/g, "")}"`;
  const nextBranches = chart.edges
    .filter((e) => nodeIds.includes(e.from) && nodeIds.includes(e.to))
    .map((e) => `    \\/ (loc = ${lit(e.from)} /\\ loc' = ${lit(e.to)})  \\* ${e.id} ${(e.label ?? "").replace(/\*\//g, "")}`)
    .join("\n");
  const hasNext = nodeIds
    .map((id) => {
      const outs = chart.edges.filter((e) => e.from === id && nodeIds.includes(e.to));
      return outs.length > 0 ? `    \\/ loc = ${lit(id)}` : "";
    })
    .filter(Boolean)
    .join("\n");
  const exitSet = terminalIds.length > 0 ? terminalIds.map(lit).join(", ") : lit("__no_exit__");
  const module = `---- MODULE ${moduleName} ----
EXTENDS Naturals, TLC

\\* Generated by state-art verify from chart "${chart.id}".
VARIABLES loc

TypeOK == loc \\in {${nodeIds.map(lit).join(", ")}}

Init == loc \\in {${starts.map(lit).join(", ")}}

Next ==
${nextBranches || "    \\/ UNCHANGED loc"}

Spec == Init /\\ [][Next]_loc /\\ WF_loc(Next)

ExitOK == loc \\in {${exitSet}}

\\* Every non-exit location must still have an outgoing transition (no stuck states).
HasNext ==
${hasNext || "    \\/ FALSE"}

Progress == ExitOK \\/ HasNext
====`;

  const cfg = `SPECIFICATION Spec
INVARIANTS TypeOK Progress
CHECK_DEADLOCK FALSE
`;
  return { module, cfg, moduleName };
}

export function buildLeanModel(chart: ChartDocument): string {
  const nodeCtor = (id: string) => `n_${leanIdent(id)}`;
  const nodeLines = chart.nodes.map((n) => `  | ${nodeCtor(n.id)}  -- ${n.label.replace(/\n/g, " ")}`).join("\n");
  const edges = chart.edges.filter(
    (e) => chart.nodes.some((n) => n.id === e.from) && chart.nodes.some((n) => n.id === e.to),
  );
  const stepLines = edges
    .map((e) => `  | e_${leanIdent(e.id)} : Step ${nodeCtor(e.from)} ${nodeCtor(e.to)}  -- ${(e.label ?? "").replace(/\n/g, " ")}`)
    .join("\n");
  const succLines = chart.nodes
    .map((n) => {
      const outs = edges.filter((e) => e.from === n.id).map((e) => nodeCtor(e.to));
      return `  | ${nodeCtor(n.id)} => [${outs.join(", ")}]`;
    })
    .join("\n");
  const exits = chart.nodes.filter((n) => n.kind === "exit").map((n) => nodeCtor(n.id));
  const decisionProofs = chart.nodes
    .filter((n) => n.kind === "decision")
    .map((n) => {
      const outs = edges.filter((e) => e.from === n.id);
      const yes = outs.find((e) => /^yes\b/i.test(e.label ?? "") || /yes/i.test(e.guard ?? ""));
      const no = outs.find((e) => /^no\b/i.test(e.label ?? "") || /no/i.test(e.guard ?? ""));
      const ins = edges.filter((e) => e.to === n.id);
      const inputT = ins.length > 0 ? `⟨_, Step.e_${leanIdent(ins[0]!.id)}⟩` : "by decide";
      const yT = yes ? `Step.e_${leanIdent(yes.id)}` : "by decide";
      const nT = no ? `Step.e_${leanIdent(no.id)}` : "by decide";
      return `theorem decision_${leanIdent(n.id)}_total : (succ ${nodeCtor(n.id)}).length ≥ 2 := by decide
example : ∃ a, Step a ${nodeCtor(n.id)} := ${inputT}   -- input edge
example : ∃ b, Step ${nodeCtor(n.id)} b := ⟨_, ${yT}⟩  -- Yes branch
example : ∃ b, Step ${nodeCtor(n.id)} b := ⟨_, ${nT}⟩  -- No branch`;
    })
    .join("\n\n");
  const edgeProofs = edges.map((e) => `example : Step ${nodeCtor(e.from)} ${nodeCtor(e.to)} := Step.e_${leanIdent(e.id)}`).join("\n");
  const exitLine = exits.length > 0 ? `[${exits.join(", ")}]` : "[]";

  return `-- Generated by state-art verify from chart "${chart.id}" (${chart.nodes.length} nodes, ${edges.length} edges).
-- Core Lean 4 only: no Mathlib required.

inductive Node where
${nodeLines}
deriving DecidableEq, Repr

namespace Generated

open Node

inductive Step : Node → Node → Prop
${stepLines || "  -- no edges"}

def succ : Node → List Node
${succLines}

def exits : List Node := ${exitLine}

theorem exits_nonempty : exits ≠ [] := by decide

-- Every decision node has at least two successors, and both a Yes and a No edge exist.
${decisionProofs || "-- no decision nodes"}

-- Every declared transition is derivable (edge coverage).
${edgeProofs || "-- no edges"}

end Generated
`;
}

async function findTlaJar(): Promise<string | null> {
  const candidates = [
    process.env.TLA_JAR,
    process.env.HOME ? `${process.env.HOME}/.cache/state-art/tla2tools.jar` : undefined,
    "/usr/local/lib/tla2tools.jar",
    "/opt/tla2tools.jar",
  ].filter((p): p is string => Boolean(p));
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

export async function runFormalVerification(
  chart: ChartDocument,
  opts: { outDir?: string; runTools?: boolean } = {},
): Promise<FormalVerificationResult> {
  const outDir = resolve(opts.outDir ?? ".state-art/verify");
  await mkdir(outDir, { recursive: true });
  const structural = structuralChecks(chart);
  if (chart.kind === "sequence") {
    return {
      chartId: chart.id,
      outDir,
      structural,
      tla: {
        ran: false,
        ok: false,
        path: "",
        cfgPath: "",
        output: "skipped: sequence charts describe ordered interactions, not a state machine",
      },
      lean: {
        ran: false,
        ok: false,
        path: "",
        output: "skipped: sequence charts describe ordered interactions, not a state machine",
      },
    };
  }
  const { module: tlaModule, cfg: tlaCfg, moduleName } = buildTlaSpec(chart);
  const tlaPath = join(outDir, `${moduleName}.tla`);
  const cfgPath = join(outDir, `${moduleName}.cfg`);
  await writeFile(tlaPath, tlaModule, "utf8");
  await writeFile(cfgPath, tlaCfg, "utf8");

  const leanPath = join(outDir, `${leanIdent(chart.id)}.lean`);
  await writeFile(leanPath, buildLeanModel(chart), "utf8");

  const runTools = opts.runTools !== false;
  let tlaResult: FormalCheck & { cfgPath: string } = {
    ran: false,
    ok: false,
    path: tlaPath,
    cfgPath,
    output: "skipped",
  };
  let leanResult: FormalCheck = { ran: false, ok: false, path: leanPath, output: "skipped" };

  if (runTools) {
    const jar = await findTlaJar();
    if (jar) {
      const proc = Bun.spawnSync(["java", "-cp", jar, "tlc2.TLC", "-config", cfgPath, "-workers", "1", tlaPath], {
        stdout: "pipe",
        stderr: "pipe",
        cwd: outDir,
      });
      const out = `${proc.stdout.toString("utf8")}\n${proc.stderr.toString("utf8")}`.trim();
      tlaResult = {
        ran: true,
        ok: proc.exitCode === 0 && /No error has been found/i.test(out),
        path: tlaPath,
        cfgPath,
        output: out.split("\n").slice(-40).join("\n"),
      };
    } else {
      tlaResult.output = "tla2tools.jar not found (set TLA_JAR); spec generated only";
    }

    const leanBin = Bun.which("lean");
    if (leanBin) {
      const proc = Bun.spawnSync([leanBin, leanPath], { stdout: "pipe", stderr: "pipe" });
      const out = `${proc.stdout.toString("utf8")}\n${proc.stderr.toString("utf8")}`.trim();
      leanResult = {
        ran: true,
        ok: proc.exitCode === 0 && out.length === 0,
        path: leanPath,
        output: out.split("\n").slice(-40).join("\n") || "(no diagnostics)",
      };
    } else {
      leanResult.output = "lean not found on PATH; model generated only";
    }
  }

  return { chartId: chart.id, outDir, structural, tla: tlaResult, lean: leanResult };
}
export function applyPatchToStore(store: StoreDocument, rawPatch: unknown): ChartDocument {
  if (!isRecord(rawPatch)) throw new Error("Invalid patch payload: expected object");
  const chartId = asNonEmptyString(rawPatch.chartId, "patch.chartId");
  const existing = store.charts[chartId];
  if (!existing) throw new Error(`Chart "${chartId}" not found in store`);

  const next: ChartDocument = structuredClone(existing);

  if (isRecord(rawPatch.setMeta)) {
    const m = rawPatch.setMeta;
    if (m.title !== undefined) next.title = asNonEmptyString(m.title, "setMeta.title");
    if (m.kind !== undefined) next.kind = asEnum(m.kind, CHART_KINDS, undefined, "setMeta.kind");
    if (m.scope !== undefined) next.scope = asEnum(m.scope, CHART_SCOPES, undefined, "setMeta.scope");
    if (m.direction !== undefined) next.direction = asEnum(m.direction, CHART_DIRECTIONS, undefined, "setMeta.direction");
    if (m.summary !== undefined) next.summary = asOptionalString(m.summary);
    if (m.compactSummary !== undefined) next.compactSummary = asOptionalString(m.compactSummary);
    if (m.parentChartId !== undefined) next.parentChartId = asOptionalString(m.parentChartId);
    if (m.parentNodeId !== undefined) next.parentNodeId = asOptionalString(m.parentNodeId);
    if (m.tags !== undefined) next.tags = asOptionalStringArray(m.tags, "setMeta.tags");
    if (m.notes !== undefined) next.notes = asOptionalStringArray(m.notes, "setMeta.notes");
  }

  const removeGroups = new Set(asOptionalStringArray(rawPatch.removeGroupIds, "patch.removeGroupIds") ?? []);
  if (removeGroups.size > 0) {
    next.groups = next.groups.filter((g) => !removeGroups.has(g.id));
  }
  if (Array.isArray(rawPatch.upsertGroups)) {
    for (let i = 0; i < rawPatch.upsertGroups.length; i += 1) {
      const grp = parseChartGroup(rawPatch.upsertGroups[i], `patch.upsertGroups[${i}]`);
      const idx = next.groups.findIndex((g) => g.id === grp.id);
      if (idx >= 0) next.groups[idx] = grp;
      else next.groups.push(grp);
    }
  }

  const removeNodes = new Set(asOptionalStringArray(rawPatch.removeNodeIds, "patch.removeNodeIds") ?? []);
  if (removeNodes.size > 0) {
    next.nodes = next.nodes.filter((n) => !removeNodes.has(n.id));
    next.edges = next.edges.filter((e) => !removeNodes.has(e.from) && !removeNodes.has(e.to));
  }
  if (Array.isArray(rawPatch.upsertNodes)) {
    for (let i = 0; i < rawPatch.upsertNodes.length; i += 1) {
      const node = parseChartNode(rawPatch.upsertNodes[i], store.projectRoot, `patch.upsertNodes[${i}]`);
      const idx = next.nodes.findIndex((n) => n.id === node.id);
      if (idx >= 0) next.nodes[idx] = node;
      else next.nodes.push(node);
    }
  }

  const removeEdges = new Set(asOptionalStringArray(rawPatch.removeEdgeIds, "patch.removeEdgeIds") ?? []);
  if (removeEdges.size > 0) {
    next.edges = next.edges.filter((e) => !removeEdges.has(e.id));
  }
  if (Array.isArray(rawPatch.upsertEdges)) {
    for (let i = 0; i < rawPatch.upsertEdges.length; i += 1) {
      const edge = parseChartEdge(rawPatch.upsertEdges[i], next.edges.length + i, store.projectRoot, `patch.upsertEdges[${i}]`);
      const idx = next.edges.findIndex((e) => e.id === edge.id);
      if (idx >= 0) next.edges[idx] = edge;
      else next.edges.push(edge);
    }
  }

  next.updatedAt = new Date().toISOString();
  store.charts[chartId] = next;
  return next;
}

export function applyBoardSpec(store: StoreDocument, spec: BoardPresetSpec): WorkspaceBoard {
  const panes: WorkspacePane[] = [];
  for (let i = 0; i < spec.panes.length; i += 1) {
    const item = spec.panes[i]!;
    if (!store.charts[item.chartId]) {
      throw new Error(`Cannot open unknown chart "${item.chartId}" in pane ${i + 1}`);
    }
    panes.push({
      id: `pane-${i + 1}`,
      chartId: item.chartId,
      density: item.density,
      selectedNodeId: item.selectedNodeId,
    });
  }
  store.board = {
    layout: spec.layout ?? store.board.layout,
    columns: spec.columns ?? store.board.columns,
    density: spec.density ?? store.board.density,
    syncSelection: spec.syncSelection ?? store.board.syncSelection,
    activePaneId: spec.activePaneId ?? panes[0]?.id,
    panes,
  };
  ensureDefaultBoard(store);
  return store.board;
}

export function parsePanesArg(raw: string): Array<{ chartId: string; density?: DensityMode }> {
  const tokens = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return tokens.map((tok) => {
    const idx = tok.lastIndexOf(":");
    if (idx > 0) {
      const maybeDensity = tok.slice(idx + 1);
      if (maybeDensity === "compact" || maybeDensity === "detailed") {
        return { chartId: tok.slice(0, idx), density: maybeDensity };
      }
    }
    return { chartId: tok };
  });
}

// ---------------------------------------------------------------------------
// Live Server Discovery + Interactive Multi-Pane HTML/SVG Viewer
// ---------------------------------------------------------------------------

export interface ServerDiscoveryRecord {
  pid: number;
  url: string;
  port: number;
  storePath: string;
  startedAt: string;
}

function serverDiscoveryPath(storePath: string): string {
  return join(dirname(resolve(storePath)), "server.json");
}

async function readRunningServer(storePath: string): Promise<ServerDiscoveryRecord | null> {
  const p = serverDiscoveryPath(storePath);
  if (!existsSync(p)) return null;
  try {
    const raw: unknown = JSON.parse(await readFile(p, "utf8"));
    if (!isRecord(raw) || typeof raw.url !== "string" || typeof raw.pid !== "number") return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    try {
      const res = await fetch(`${raw.url}/api/health`, { signal: controller.signal });
      if (res.ok) {
        return {
          pid: raw.pid,
          url: raw.url,
          port: typeof raw.port === "number" ? raw.port : 0,
          storePath: typeof raw.storePath === "string" ? raw.storePath : storePath,
          startedAt: typeof raw.startedAt === "string" ? raw.startedAt : "",
        };
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Stale discovery file
  }
  return null;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderViewerHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>state-art · Hierarchical Multi-Pane Architecture & Flow Viewer</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Barlow+Semi+Condensed:wght@600;700&family=Barlow:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet" />
<style>
  :root {
    --bg: #f8f1e6;
    --bg-deep: #f2e8da;
    --surface: #fffbf6;
    --surface-2: #fbf6ee;
    --surface-3: #efe6d8;
    --border: #e5d8c5;
    --border-strong: #d6c6af;
    --text: #0f2239;
    --ink: #5b6168;
    --muted: #6e7277;
    --faint: #a49a8c;
    --accent: #f86b1d;
    --accent-deep: #dc5812;
    --accent-soft: #fdecdd;
    --good: #27a689;
    --good-soft: rgba(39, 166, 137, 0.14);
    --warn: #d97706;
    --warn-soft: rgba(217, 119, 6, 0.14);
    --bad: #dc2626;
    --bad-soft: rgba(220, 38, 38, 0.13);
    --intent: #2c5f9e;
    --intent-soft: rgba(44, 95, 158, 0.12);
    --shadow: 0 10px 26px -20px rgba(110, 78, 38, 0.45);
    --mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: "Barlow", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --cond: "Barlow Semi Condensed", "Barlow", system-ui, sans-serif;
  }
  [data-theme="dark"] {
    --bg: #0f1622;
    --bg-deep: #0b111b;
    --surface: #151e2e;
    --surface-2: #1b263a;
    --surface-3: #223048;
    --border: #2c3b57;
    --border-strong: #41557a;
    --text: #f3ece1;
    --ink: #c6d0df;
    --muted: #93a3b8;
    --faint: #6c7a8e;
    --accent: #f86b1d;
    --accent-deep: #ff8542;
    --accent-soft: rgba(248, 107, 29, 0.16);
    --good: #2ec4a3;
    --good-soft: rgba(46, 196, 163, 0.15);
    --warn: #fbbf24;
    --warn-soft: rgba(251, 191, 36, 0.15);
    --bad: #f87171;
    --bad-soft: rgba(248, 113, 113, 0.15);
    --intent: #60a5fa;
    --intent-soft: rgba(96, 165, 250, 0.15);
    --shadow: 0 12px 28px -18px rgba(0, 0, 0, 0.7);
  }
  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    background: var(--bg);
    color: var(--text);
    font-family: var(--sans);
    font-size: 13px;
    overflow: hidden;
  }
  button, select, input {
    font: inherit;
    color: inherit;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 5px 9px;
    cursor: pointer;
    transition: border-color 120ms ease, background 120ms ease;
  }
  button:hover, select:hover { border-color: var(--border-strong); background: var(--surface-3); }
  button.primary { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); font-weight: 600; }
  button.active { border-color: var(--accent); background: var(--accent-soft); }
  button.icon-btn { padding: 4px 7px; font-size: 12px; }
  input[type="text"], input[type="search"] { cursor: text; }

  .app {
    display: flex;
    flex-direction: column;
    height: 100vh;
    width: 100vw;
  }

  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 12px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
    flex-wrap: wrap;
  }
  .topbar-group {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    font-family: var(--cond);
    font-weight: 700;
    font-size: 17px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--text);
  }
  .brand-dot {
    width: 10px;
    height: 10px;
    border-radius: 999px;
    background: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--surface-2);
    font-family: var(--mono);
    font-size: 11px;
    color: var(--muted);
  }
  .pill.clean { color: var(--good); border-color: var(--good); background: var(--good-soft); }
  .pill.stale { color: var(--warn); border-color: var(--warn); background: var(--warn-soft); }
  .pill.live { color: var(--good); }
  .sep { width: 1px; height: 20px; background: var(--border); }

  .workspace {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .sidebar {
    width: 268px;
    min-width: 180px;
    max-width: 680px;
    flex-shrink: 0;
    background: var(--surface);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .sidebar.collapsed { display: none; }
  .splitter-v {
    width: 6px;
    flex-shrink: 0;
    cursor: col-resize;
    background: transparent;
    position: relative;
    transition: background 120ms ease;
    z-index: 4;
  }
  .splitter-v::after {
    content: "";
    position: absolute;
    top: 50%;
    left: 2px;
    width: 2px;
    height: 36px;
    transform: translateY(-50%);
    border-radius: 2px;
    background: var(--border-strong);
    opacity: 0.45;
    transition: opacity 120ms ease, background 120ms ease;
  }
  .splitter-v:hover, .splitter-v.dragging { background: var(--accent-soft); }
  .splitter-v:hover::after, .splitter-v.dragging::after { background: var(--accent); opacity: 1; }
  .splitter-v.hidden { display: none; }
  .sidebar-head {
    padding: 10px;
    border-bottom: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .sidebar-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
    font-weight: 600;
  }
  .tree-scroll {
    flex: 1;
    overflow: auto;
    padding: 8px;
  }
  .tree-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 6px 8px;
    border-radius: 6px;
    border: 1px solid transparent;
    cursor: pointer;
    margin-bottom: 3px;
  }
  .tree-item:hover { background: var(--surface-2); border-color: var(--border); }
  .tree-item.in-board { border-color: var(--accent-soft); background: var(--accent-soft); }
  .tree-item-main {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
  }
  .tree-item-title {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-weight: 500;
  }
  .badge-mini {
    font-family: var(--mono);
    font-size: 10px;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--surface-3);
    color: var(--muted);
    flex-shrink: 0;
  }
  .badge-mini.stale { color: var(--warn); background: var(--warn-soft); }
  .badge-mini.clean { color: var(--good); background: var(--good-soft); }
  .tree-actions {
    display: flex;
    gap: 3px;
    flex-shrink: 0;
  }

  .board-wrap {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
  }
  .board-container {
    flex: 1;
    min-height: 0;
    padding: 10px;
    gap: 10px;
    display: flex;
    overflow: hidden;
  }
  .board-container.layout-columns { flex-direction: row; overflow-x: auto; }
  .board-container.layout-rows { flex-direction: column; overflow-y: auto; }
  .board-container.layout-grid { display: grid; overflow: auto; }
  .board-container.layout-focus { flex-direction: row; }

  .pane {
    flex: 1 1 0;
    min-width: 300px;
    min-height: 260px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: var(--shadow);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    position: relative;
  }
  .layout-rows .pane { min-width: 0; min-height: 300px; }
  .layout-focus .pane:first-child { flex: 2.2 1 0; }
  .layout-focus .pane:not(:first-child) { flex: 1 1 0; min-width: 280px; }
  .pane.active { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent-soft); }
  .pane.zoomed { flex: 1 1 100% !important; min-width: 0 !important; }
  .pane.hidden-by-zoom { display: none; }
  .pane-header {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 7px 10px;
    background: var(--surface-2);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .pane-crumbs {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    overflow: hidden;
    flex-wrap: wrap;
  }
  .crumb-btn {
    padding: 2px 6px;
    font-size: 11px;
    border-radius: 4px;
    background: var(--surface-3);
    border: 1px solid var(--border);
    max-width: 180px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .crumb-btn.current {
    border-color: var(--accent);
    color: var(--accent);
    font-weight: 600;
  }
  .pane-controls {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    flex-wrap: wrap;
  }
  .pane-chart-sel {
    flex: 1 1 90px;
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .zoom-ctl {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 1px 3px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface-2);
    flex-shrink: 0;
  }
  .zoom-ctl .icon-btn { border: 0; background: transparent; padding: 2px 5px; }
  .zoom-pct {
    font-family: var(--mono);
    font-size: 10.5px;
    color: var(--muted);
    min-width: 36px;
    text-align: center;
    cursor: pointer;
    user-select: none;
  }

  .pane-summary-strip {
    padding: 5px 10px;
    font-size: 11px;
    color: var(--muted);
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .pane-summary-strip > span:first-child {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .stage {
    flex: 1;
    min-height: 0;
    position: relative;
    overflow: hidden;
    background-color: var(--bg);
    background-image:
      radial-gradient(120% 90% at 45% 45%, rgba(255, 252, 246, 0.72), transparent 65%),
      radial-gradient(var(--border-strong) 1px, transparent 1px);
    background-size: 100% 100%, 22px 22px;
    cursor: grab;
    user-select: none;
  }
  [data-theme="dark"] .stage {
    background-image:
      radial-gradient(120% 90% at 45% 45%, rgba(34, 48, 72, 0.35), transparent 65%),
      radial-gradient(var(--border) 1px, transparent 1px);
  }
  .stage svg {
    width: 100%;
    height: 100%;
    display: block;
  }

  .pane-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 10px;
    font-family: var(--mono);
    font-size: 11px;
    color: var(--muted);
    border-top: 1px solid var(--border);
    background: var(--surface-2);
  }

  .inspector {
    width: 360px;
    min-width: 220px;
    max-width: 720px;
    flex-shrink: 0;
    background: var(--surface);
    border-left: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .inspector.collapsed { display: none; }
  .inspector-tabs {
    display: flex;
    border-bottom: 1px solid var(--border);
    background: var(--surface-2);
  }
  .inspector-tab {
    flex: 1;
    border: 0;
    border-bottom: 2px solid transparent;
    border-radius: 0;
    padding: 8px 6px;
    font-size: 12px;
    font-weight: 600;
    background: transparent;
  }
  .inspector-tab.active {
    border-bottom-color: var(--accent);
    color: var(--accent);
    background: var(--surface);
  }
  .play-step-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .play-step-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px 9px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--surface);
    cursor: pointer;
    text-align: left;
    transition: border-color 120ms ease, background 120ms ease;
  }
  .play-step-row:hover { border-color: var(--border-strong); background: var(--surface-3); }
  .play-step-row.visited { border-left: 3px solid var(--good); }
  .play-step-row.current {
    border-color: var(--accent);
    border-left: 3px solid var(--accent);
    background: var(--accent-soft);
  }
  .play-step-row.upcoming { opacity: 0.68; }
  .play-step-row-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 12px;
    font-weight: 600;
    color: var(--text);
  }
  .play-step-example {
    font-family: var(--mono);
    font-size: 10.5px;
    color: var(--accent-deep);
    font-weight: 600;
  }
  .play-step-note {
    font-size: 11.5px;
    color: var(--ink);
  }
  .play-step-vars {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .inspector-body {
    flex: 1;
    overflow: auto;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .card {
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .card-label {
    font-family: var(--mono);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .kv-list {
    margin: 0;
    padding-left: 16px;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .code-widget {
    background: var(--surface);
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    overflow: hidden;
    box-shadow: var(--shadow);
  }
  .code-widget-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 10px;
    background: var(--surface-3);
    border-bottom: 1px solid var(--border);
    font-family: var(--mono);
    font-size: 11px;
  }
  .code-widget-file {
    font-weight: 600;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .code-widget-meta {
    color: var(--muted);
    font-size: 10px;
    flex-shrink: 0;
  }
  .code-lines {
    max-height: 300px;
    overflow: auto;
    background: #fffcf8;
    font-family: var(--mono);
    font-size: 11.5px;
    line-height: 1.5;
    padding: 6px 0;
  }
  [data-theme="dark"] .code-lines {
    background: #0d1420;
  }
  .code-line {
    display: grid;
    grid-template-columns: 44px 1fr;
    padding: 0 10px 0 0;
  }
  .code-line:hover { background: var(--accent-soft); }
  .code-ln {
    text-align: right;
    padding-right: 10px;
    color: var(--faint);
    user-select: none;
    border-right: 1px solid var(--border);
    margin-right: 10px;
  }
  .code-src {
    white-space: pre;
    color: var(--text);
  }
  .tok-kw { color: #2c5f9e; font-weight: 600; }
  .tok-str { color: #3b9450; }
  .tok-num { color: #3a6aa6; }
  .tok-com { color: #8c8274; font-style: italic; }
  [data-theme="dark"] .tok-kw { color: #7db4ff; }
  [data-theme="dark"] .tok-str { color: #6ee7b7; }
  [data-theme="dark"] .tok-num { color: #93c5fd; }
  [data-theme="dark"] .tok-com { color: #7a889e; }
  .play-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 6px 12px;
    background: var(--surface-2);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
    flex-wrap: wrap;
  }
  .play-bar.hidden { display: none; }
  .play-group { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .play-step-banner {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 4px 8px;
    max-width: 540px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .node-group.play-active .node-card {
    stroke: var(--accent) !important;
    stroke-width: 3 !important;
    fill: var(--accent-soft) !important;
    filter: drop-shadow(0 0 12px var(--accent-soft));
  }
  .edge-group.play-active .edge-path {
    stroke: var(--accent) !important;
    stroke-width: 3.4 !important;
  }
  .edge-group.play-active .edge-label-bg {
    fill: var(--accent-soft) !important;
    stroke: var(--accent) !important;
  }
  .expanded-box {
    fill: var(--surface);
    fill-opacity: 0.94;
    stroke: var(--accent);
    stroke-width: 1.8;
    stroke-dasharray: 6 3;
  }
  .expanded-title {
    fill: var(--accent-deep);
    font-family: var(--cond);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .node-chip.active {
    fill: var(--accent);
    stroke: var(--accent-deep);
  }
  .node-chip-text.active {
    fill: #ffffff;
  }
  /* SVG node & edge styling */
  .node-group { cursor: grab; }
  .node-group.dragging { cursor: grabbing; }
  .node-group.dragging .node-card {
    stroke: var(--accent);
    stroke-width: 2.2;
    filter: drop-shadow(0 8px 18px rgba(110, 78, 38, 0.28));
  }
  .node-card {
    fill: var(--surface);
    stroke: var(--border-strong);
    stroke-width: 1.5;
    transition: stroke 120ms ease, filter 120ms ease;
  }
  .node-group:hover .node-card { stroke: var(--accent); }
  .node-group.selected .node-card {
    stroke: var(--accent);
    stroke-width: 2.5;
    filter: drop-shadow(0 0 8px var(--accent-soft));
  }
  .node-group.tone-accent .node-card { stroke: var(--accent); }
  .node-group.tone-good .node-card { stroke: var(--good); }
  .node-group.tone-warn .node-card { stroke: var(--warn); }
  .node-group.tone-bad .node-card { stroke: var(--bad); }
  .node-group.tone-intent .node-card { stroke: var(--intent); }
  .node-group.drift-modified .node-card { stroke: var(--bad); stroke-dasharray: 5 3; }
  .node-group.drift-shifted .node-card { stroke: var(--warn); stroke-dasharray: 4 3; }

  .node-group text { pointer-events: none; user-select: none; }
  .node-chip-wrap, .node-expand-wrap { cursor: pointer; pointer-events: all; }
  .node-chip-wrap text, .node-expand-wrap text { pointer-events: none; }
  .node-title { fill: var(--text); font-family: var(--sans); font-size: 12.5px; font-weight: 650; }
  .node-kind { fill: var(--muted); font-family: var(--mono); font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.06em; }
  .node-summary { fill: var(--muted); font-family: var(--sans); font-size: 11px; }
  .node-chip { fill: var(--surface-3); stroke: var(--border); stroke-width: 1; }
  .node-chip-text { fill: var(--accent); font-family: var(--mono); font-size: 9.5px; font-weight: 600; }
  .group-box { fill: var(--surface-2); fill-opacity: 0.45; stroke: var(--border); stroke-width: 1; stroke-dasharray: 5 4; }
  .group-label { fill: var(--muted); font-family: var(--mono); font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; }

  .edge-group { cursor: pointer; }
  .edge-hit { fill: none; stroke: transparent; stroke-width: 14; pointer-events: stroke; }
  .edge-path { fill: none; stroke: var(--border-strong); stroke-width: 1.6; transition: stroke 120ms ease, stroke-width 120ms ease; }
  .edge-path.tone-accent { stroke: var(--accent); }
  .edge-path.tone-good { stroke: var(--good); }
  .edge-path.tone-warn { stroke: var(--warn); }
  .edge-path.tone-bad { stroke: var(--bad); }
  .edge-path.tone-intent { stroke: var(--intent); }
  .edge-path.dashed { stroke-dasharray: 5 4; }
  .edge-group:hover .edge-path { stroke-width: 2.6; filter: drop-shadow(0 0 4px var(--accent-soft)); }
  .edge-group:hover .edge-label-bg { stroke: var(--accent); }
  .edge-group.selected .edge-path { stroke: var(--accent); stroke-width: 3; filter: drop-shadow(0 0 8px var(--accent-soft)); }
  .edge-group.selected .edge-label-bg { stroke: var(--accent); stroke-width: 1.6; fill: var(--surface-3); }
  .edge-group.selected .edge-label { fill: var(--text); font-weight: 600; }
  .edge-label-bg { fill: var(--surface); stroke: var(--border); stroke-width: 1; }
  .edge-label-bg.branch-yes { fill: var(--good-soft); stroke: var(--good); stroke-width: 1.3; }
  .edge-label-bg.branch-no { fill: var(--bad-soft); stroke: var(--bad); stroke-width: 1.3; }
  .edge-label { fill: var(--muted); font-family: var(--mono); font-size: 10px; pointer-events: none; }
  .edge-label.branch-yes { fill: var(--good); font-weight: 700; }
  .edge-label.branch-no { fill: var(--bad); font-weight: 700; }
  .edge-sub-bg { fill: var(--surface-2); stroke: var(--border); stroke-width: 0.8; pointer-events: none; }
  .edge-sub { fill: var(--ink); font-family: var(--mono); font-size: 8.6px; pointer-events: none; }
  .edge-group.selected .edge-sub-bg { stroke: var(--accent); fill: var(--surface-3); }
  .edge-group.selected .edge-sub { fill: var(--text); }
  .node-detail-line { fill: var(--ink); font-family: var(--mono); font-size: 9.8px; }
  .node-example { fill: var(--accent-deep); font-family: var(--mono); font-size: 9.2px; font-weight: 600; }
  .node-decision-card { stroke-width: 2; }

  /* Sequence diagram */
  .seq-lifeline { stroke: var(--border-strong); stroke-width: 1.2; stroke-dasharray: 4 5; }
  .seq-head { fill: var(--surface); }
  .seq-name { font-size: 12px; }
  .seq-kind { font-size: 8.6px; }
  .seq-activation { fill: var(--surface-3); stroke: var(--border-strong); stroke-width: 1; }
  .seq-participant { cursor: pointer; }
  .seq-participant:hover .seq-head { stroke: var(--accent); }
  .seq-participant.selected .seq-head { stroke: var(--accent); stroke-width: 2.5; filter: drop-shadow(0 0 8px var(--accent-soft)); }
  .seq-participant.play-active .seq-head { stroke: var(--accent) !important; stroke-width: 3; fill: var(--accent-soft) !important; }
  .seq-msg { cursor: pointer; }
  .seq-msg .seq-line { stroke: var(--border-strong); stroke-width: 1.6; fill: none; }
  .seq-msg .seq-line.tone-accent { stroke: var(--accent); }
  .seq-msg .seq-line.tone-good { stroke: var(--good); }
  .seq-msg .seq-line.tone-warn { stroke: var(--warn); }
  .seq-msg .seq-line.tone-bad { stroke: var(--bad); }
  .seq-msg .seq-line.tone-intent { stroke: var(--intent); }
  .seq-msg .seq-line.dashed, .seq-msg.seq-reply .seq-line { stroke-dasharray: 5 4; }
  .seq-msg:hover .seq-line { stroke-width: 2.6; }
  .seq-msg.selected .seq-line { stroke: var(--accent); stroke-width: 3; filter: drop-shadow(0 0 8px var(--accent-soft)); }
  .seq-msg.play-active .seq-line { stroke: var(--accent) !important; stroke-width: 3.4 !important; }
  .seq-msg.drift-modified .seq-line { stroke: var(--bad); stroke-dasharray: 5 3; }
  .seq-msg.drift-shifted .seq-line { stroke: var(--warn); stroke-dasharray: 4 3; }
  .seq-label-bg { fill: var(--surface); stroke: var(--border); stroke-width: 1; }
  .seq-label-bg.reply { fill: var(--surface-2); }
  .seq-msg.selected .seq-label-bg { fill: var(--surface-3); stroke: var(--accent); stroke-width: 1.6; }
  .seq-msg.play-active .seq-label-bg { fill: var(--accent-soft) !important; stroke: var(--accent) !important; }
  .seq-label { fill: var(--text); font-family: var(--mono); font-size: 9.8px; pointer-events: none; }
  .seq-index { fill: var(--surface-2); stroke: var(--border-strong); stroke-width: 1; }
  .seq-index-text { fill: var(--muted); font-family: var(--mono); font-size: 8.6px; pointer-events: none; }
  .empty-state {
    margin: auto;
    padding: 24px;
    text-align: center;
    background: var(--surface);
    border: 1px dashed var(--border-strong);
    border-radius: 12px;
    color: var(--muted);
  }
</style>
</head>
<body>
<div class="app" id="app">
  <header class="topbar">
    <div class="topbar-group">
      <div class="brand"><span class="brand-dot"></span><span>state-art</span></div>
      <span class="pill" id="pill-store">loading...</span>
      <span class="pill" id="pill-drift">checking hashes...</span>
      <span class="pill live" id="pill-sse">SSE connecting</span>
    </div>
    <div class="topbar-group">
      <button id="btn-toggle-sidebar" title="Toggle chart hierarchy sidebar">Tree</button>
      <button id="btn-toggle-playbar" title="Toggle Scenario Play / Step bar">Play</button>
      <div class="sep"></div>
      <label>Layout:
        <select id="sel-layout" title="Workspace pane arrangement">
          <option value="columns">Side-by-side (Columns)</option>
          <option value="rows">Stacked (Rows)</option>
          <option value="grid">Grid</option>
          <option value="focus">Primary + Strip</option>
        </select>
      </label>
      <button id="btn-density-global" title="Toggle Compact / Detailed across panes">Density: detailed</button>
      <button id="btn-add-pane" class="primary" title="Split / add another pane side by side">+ Pane</button>
      <button id="btn-rehash" title="Auto-relocate shifted line hashes and refresh SHA-256 anchors">Rehash</button>
      <button id="btn-theme" title="Toggle Dark / Light theme">Theme</button>
      <button id="btn-toggle-inspector" title="Toggle inspector sidebar">Inspector</button>
    </div>
  </header>

  <div class="play-bar" id="play-bar">
    <div class="play-group">
      <span class="card-label">Scenario:</span>
      <select id="sel-scenario" title="Choose a scenario trace to play across states"></select>
      <button id="btn-play-prev" title="Previous step">&lt; Step</button>
      <button id="btn-play-toggle" class="primary" title="Play / Pause scenario walkthrough">Play</button>
      <button id="btn-play-next" title="Next step">Step &gt;</button>
      <button id="btn-play-reset" title="Reset to step 1">Reset</button>
      <button id="btn-play-follow" class="active" title="Auto-follow the active step: switch/highlight its chart and centre the node">Follow</button>
    </div>
    <div class="play-group">
      <span class="play-step-banner" id="play-step-banner">No scenario loaded</span>
      <span class="pill" id="play-counter">0 / 0</span>
    </div>
  </div>

  <div class="workspace">
    <aside class="sidebar" id="sidebar">
      <div class="sidebar-head">
        <div class="sidebar-title-row">
          <span>Hierarchy &amp; Charts</span>
          <span id="chart-count-badge" class="badge-mini">0</span>
        </div>
        <input id="tree-search" type="search" placeholder="Filter charts or nodes..." />
      </div>
      <div class="tree-scroll" id="tree-list"></div>
    </aside>
    <div class="splitter-v" id="splitter-left" title="Drag to resize hierarchy sidebar"></div>

    <main class="board-wrap">
      <div class="board-container layout-columns" id="board-container"></div>
    </main>

    <div class="splitter-v" id="splitter-right" title="Drag to resize inspector sidebar"></div>
    <aside class="inspector" id="inspector">
      <div class="inspector-tabs">
        <button class="inspector-tab active" data-tab="details">Node / Edge</button>
        <button class="inspector-tab" data-tab="steps">Steps</button>
        <button class="inspector-tab" data-tab="hashes">Hashes</button>
        <button class="inspector-tab" data-tab="board">Panes</button>
      </div>
      <div class="inspector-body" id="inspector-body"></div>
    </aside>
  </div>
</div>

<script>
const STATE = {
  store: null,
  status: null,
  inspectorTab: "details",
  inspNote: "",
  scenarioSelKey: "",
  selected: null, // { paneId, chartId, nodeId }
  selectedEdge: null, // { paneId, chartId, edgeId }
  cameras: new Map(), // paneId -> { tx, ty, scale }
  paneSignatures: new Map(),
  search: "",
  theme: "light",
  sourceCache: new Map(),
  playTimer: null,
  playBarOpen: true,
};
const qs = (sel, root = document) => root.querySelector(sel);
const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function truncate(s, max) {
  const txt = String(s ?? "");
  return txt.length > max ? txt.slice(0, max - 1) + "…" : txt;
}

function getDriftForNode(chartId, nodeId) {
  if (!STATE.status || !Array.isArray(STATE.status.entries)) return "clean";
  const hits = STATE.status.entries.filter((e) => e.chartId === chartId && e.nodeId === nodeId);
  if (hits.some((e) => e.status === "modified" || e.status === "missing")) return "modified";
  if (hits.some((e) => e.status === "shifted")) return "shifted";
  return "clean";
}

function getDriftForChart(chartId) {
  if (!STATE.status || !Array.isArray(STATE.status.entries)) return "clean";
  const hits = STATE.status.entries.filter((e) => e.chartId === chartId);
  if (hits.some((e) => e.status === "modified" || e.status === "missing")) return "modified";
  if (hits.some((e) => e.status === "shifted")) return "shifted";
  return "clean";
}

function getAncestors(chartId) {
  const chain = [];
  const seen = new Set();
  let cur = STATE.store?.charts?.[chartId];
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentChartId ? STATE.store?.charts?.[cur.parentChartId] : null;
  }
  return chain;
}

function getDriftForEdge(chartId, edgeId) {
  if (!STATE.status || !Array.isArray(STATE.status.entries)) return "clean";
  const hits = STATE.status.entries.filter((e) => e.chartId === chartId && e.edgeId === edgeId);
  if (hits.some((e) => e.status === "modified" || e.status === "missing")) return "modified";
  if (hits.some((e) => e.status === "shifted")) return "shifted";
  return "clean";
}

function sequenceMessages(chart) {
  return (chart.edges || [])
    .map((edge, index) => ({ edge: edge, index: index }))
    .sort((a, b) => {
      const seqA = typeof a.edge.seq === "number" ? a.edge.seq : a.index + 1;
      const seqB = typeof b.edge.seq === "number" ? b.edge.seq : b.index + 1;
      return seqA - seqB || a.index - b.index;
    })
    .map((entry) => entry.edge);
}

function computeSequenceLayout(chart, density) {
  const isCompact = density === "compact";
  const participants = chart.nodes || [];
  const messages = sequenceMessages(chart);
  const headerH = 52;
  const top = 26;
  const gap = 36;
  const left = 56;
  const rowH = isCompact ? 58 : 72;
  const firstY = top + headerH + 56;
  let cursor = left;
  const pos = new Map();
  for (const n of participants) {
    const labelLen = String(n.label || "").length;
    const w = Math.max(148, Math.min(260, labelLen * 7.6 + 52));
    pos.set(n.id, { x: cursor, y: top, w: w, h: headerH, node: n, cx: cursor + w / 2 });
    cursor += w + gap;
  }
  const width = Math.max(460, cursor - gap + left);
  const lastY = firstY + Math.max(0, messages.length - 1) * rowH;
  return {
    pos: pos,
    groupBoxes: [],
    expandedSubLayouts: new Map(),
    messages: messages,
    firstY: firstY,
    rowH: rowH,
    bounds: { x: 0, y: 0, w: width, h: Math.max(320, lastY + 84) },
  };
}

// Sequence diagrams: participants are nodes (document order = left-to-right lifelines),
// messages are edges ordered by seq (falling back to authored order); dashed edges are replies.
function buildSequenceBodySvg(pane, chart, density, isSubRender) {
  const layout = computeChartLayout(chart, density, pane);
  const pos = layout.pos;
  const messages = layout.messages || [];
  const bounds = layout.bounds;
  const isCompact = density === "compact";
  const activePlay = getActivePlayStep();
  const bottom = bounds.h - 30;
  let svg = "";

  const spans = new Map();
  const msgPos = new Map();
  const touch = (id, y) => {
    const p = pos.get(id);
    if (!p) return;
    const cur = spans.get(id) || { min: y, max: y, cx: p.cx };
    cur.min = Math.min(cur.min, y);
    cur.max = Math.max(cur.max, y);
    cur.cx = p.cx;
    spans.set(id, cur);
  };
  messages.forEach((e, i) => {
    const y = layout.firstY + i * layout.rowH;
    touch(e.from, y);
    touch(e.to, y);
  });

  for (const n of chart.nodes || []) {
    const box = pos.get(n.id);
    if (!box) continue;
    const drift = getDriftForNode(chart.id, n.id);
    const isSel =
      !isSubRender &&
      ((STATE.selected && STATE.selected.chartId === chart.id && STATE.selected.nodeId === n.id) ||
        pane.selectedNodeId === n.id);
    const isPlayNode = Boolean(activePlay && activePlay.step.chartId === chart.id && activePlay.step.nodeId === n.id);
    const span = spans.get(n.id);
    const cls = [
      "seq-participant",
      "node-group",
      "tone-" + (n.tone || "default"),
      drift !== "clean" ? "drift-" + drift : "",
      isSel ? "selected" : "",
      isPlayNode ? "play-active" : "",
    ]
      .filter(Boolean)
      .join(" ");
    svg += '<g class="' + cls + '" data-pane-id="' + esc(pane.id) + '" data-chart-id="' + esc(chart.id) + '" data-node-id="' + esc(n.id) + '">';
    svg += '<line class="seq-lifeline" x1="' + box.cx + '" y1="' + (box.y + box.h) + '" x2="' + box.cx + '" y2="' + bottom + '" />';
    if (span) {
      svg += '<rect class="seq-activation" x="' + (box.cx - 4) + '" y="' + (span.min - 10) + '" width="8" height="' + (span.max - span.min + 20) + '" rx="2" />';
    }
    svg += '<rect class="node-card seq-head" x="' + box.x + '" y="' + box.y + '" width="' + box.w + '" height="' + box.h + '" rx="7" />';
    if (!isSubRender && n.childChartId && STATE.store?.charts?.[n.childChartId]) {
      svg += '<g class="node-chip-wrap" style="cursor:pointer">';
      svg += '<rect class="node-chip" x="' + (box.x + box.w - 58) + '" y="' + (box.y + box.h - 18) + '" width="50" height="14" rx="3" />';
      svg += '<text class="node-chip-text" x="' + (box.x + box.w - 33) + '" y="' + (box.y + box.h - 8) + '" text-anchor="middle">DRILL &gt;</text>';
      svg += '</g>';
    }
    svg += '<text class="node-title seq-name" x="' + box.cx + '" y="' + (box.y + 22) + '" text-anchor="middle">' + esc(truncate(n.label, isCompact ? 24 : 30)) + '</text>';
    svg += '<text class="node-kind seq-kind" x="' + box.cx + '" y="' + (box.y + 38) + '" text-anchor="middle">' + esc(n.kind + (drift !== "clean" ? " · " + drift.toUpperCase() : "")) + '</text>';
    svg += "</g>";
  }

  messages.forEach((e, i) => {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) return;
    const y = layout.firstY + i * layout.rowH;
    const tone = e.tone || "default";
    const isSel =
      !isSubRender &&
      ((STATE.selectedEdge && STATE.selectedEdge.chartId === chart.id && STATE.selectedEdge.edgeId === e.id) ||
        pane.selectedEdgeId === e.id);
    const isPlayEdge = Boolean(activePlay && activePlay.step.chartId === chart.id && activePlay.step.edgeId === e.id);
    const drift = getDriftForEdge(chart.id, e.id);
    const cls = [
      "edge-group",
      "seq-msg",
      "tone-" + tone,
      e.style === "dashed" ? "seq-reply" : "",
      drift !== "clean" ? "drift-" + drift : "",
      isSel ? "selected" : "",
      isPlayEdge ? "play-active" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const marker = "url(#arr-" + esc(pane.id) + "-" + tone + ")";
    const dashed = e.style === "dashed" ? " dashed" : "";
    msgPos.set(e.id, { x: (a.cx + b.cx) / 2, y: y, w: 0, h: 0 });
    let d = "";
    let labelX = 0;
    let labelY = y - 14;
    let anchor = "middle";
    if (e.from === e.to) {
      d = "M " + a.cx + " " + (y - 6) + " C " + (a.cx + 72) + " " + (y - 6) + ", " + (a.cx + 72) + " " + (y + 28) + ", " + (a.cx + 2) + " " + (y + 24);
      labelX = a.cx + 84;
      labelY = y + 2;
      anchor = "start";
    } else {
      const dir = b.cx > a.cx ? 1 : -1;
      d = "M " + (a.cx + dir * 6) + " " + y + " L " + (b.cx - dir * 6) + " " + y;
      labelX = (a.cx + b.cx) / 2;
    }
    const rawLabel = e.label || e.action || e.guard || "";
    const txt = rawLabel ? truncate(rawLabel, isCompact ? 30 : 44) : "";
    const subTxt = !isCompact && e.notes ? truncate(e.notes, 56) : "";
    const lw = txt ? Math.max(44, txt.length * 6.4 + 14) : 0;
    const sw = subTxt ? Math.max(40, subTxt.length * 5.2 + 12) : 0;
    const boxW = Math.max(lw, sw);
    const centerX = Math.min(bounds.w - boxW / 2 - 8, Math.max(boxW / 2 + 8, labelX));

    svg += '<g class="' + cls + '" data-pane-id="' + esc(pane.id) + '" data-chart-id="' + esc(chart.id) + '" data-edge-id="' + esc(e.id) + '">';
    svg += '<path class="edge-hit" d="' + d + '" />';
    svg += '<path class="edge-path seq-line' + dashed + ' tone-' + esc(tone) + '" d="' + d + '" marker-end="' + marker + '" />';
    svg += '<circle class="seq-index" cx="16" cy="' + y + '" r="9" />';
    svg += '<text class="seq-index-text" x="16" y="' + (y + 3.4) + '" text-anchor="middle">' + (i + 1) + '</text>';
    if (txt) {
      const textX = anchor === "start" ? centerX - boxW / 2 + 3 : centerX;
      svg += '<rect class="seq-label-bg' + (e.style === "dashed" ? " reply" : "") + '" x="' + (centerX - boxW / 2) + '" y="' + (labelY - 11) + '" width="' + boxW + '" height="' + (subTxt ? 30 : 18) + '" rx="4" />';
      svg += '<text class="seq-label" x="' + textX + '" y="' + labelY + '" text-anchor="' + (anchor === "start" ? "start" : "middle") + '">' + esc(txt) + '</text>';
      if (subTxt) {
        svg += '<text class="edge-sub" x="' + (centerX - boxW / 2 + 6) + '" y="' + (labelY + 14) + '">' + esc(subTxt) + '</text>';
      }
    }
    svg += "</g>";
  });

  return { bodySvg: svg, bounds: bounds, pos: pos, msgPos: msgPos };
}

// Deterministic layered Sugiyama-style layout (Compact = card overview; Detailed = full decision/Yes-No levels + contracts/invariants/effects)
function computeChartLayout(chart, density, pane) {
  if (chart && chart.kind === "sequence") return computeSequenceLayout(chart, density);
  const isCompact = density === "compact";
  const isLR = chart.direction === "LR";
  const allNodes = chart.nodes || [];
  const allEdges = chart.edges || [];
  const expandedSet = new Set((pane && pane.expandedNodes) || []);

  // Compact mode focuses on overview topology (collapses secondary leaf detail nodes tagged 'detail-only' if marked);
  // Detailed mode shows ALL decision/Yes-No levels, guards, contracts, invariants, and effects.
  let nodes = isCompact
    ? allNodes.filter((n) => !(n.tags && n.tags.includes("detail-only")))
    : allNodes;
  if (isCompact) {
    // Compact hides detail-only nodes, but a decision must still show its full
    // input + Yes + No connectivity: re-include its direct neighbours.
    const keep = new Set(nodes.map((n) => n.id));
    const neighbours = new Set();
    for (const n of nodes) {
      if (n.kind !== "decision") continue;
      for (const e of allEdges) {
        if (e.to === n.id) neighbours.add(e.from);
        if (e.from === n.id) neighbours.add(e.to);
      }
    }
    nodes = allNodes.filter((n) => keep.has(n.id) || neighbours.has(n.id));
  }
  const activeNodeIds = new Set(nodes.map((n) => n.id));
  const edges = allEdges.filter((e) => activeNodeIds.has(e.from) && activeNodeIds.has(e.to));

  const expandedSubLayouts = new Map();
  for (const n of nodes) {
    if (expandedSet.has(n.id) && n.childChartId && STATE.store?.charts?.[n.childChartId]) {
      const childChart = STATE.store.charts[n.childChartId];
      const childLayout = computeChartLayout(childChart, "compact", { id: (pane?.id || "p") + "__sub_" + n.id, expandedNodes: [] });
      expandedSubLayouts.set(n.id, { childChart, layout: childLayout });
    }
  }
  // Compact mode inherits the clean 254px card layout previously used by Detailed mode;
  // Detailed mode expands card geometry to render multi-line contracts, invariants, effects, and decision branches cleanly.
  const baseW = isCompact ? 254 : 304;
  const nodeW = (n) => {
    const exp = expandedSubLayouts.get(n.id);
    if (!exp) return baseW;
    const padW = exp.layout.bounds.w * 0.72 + 44;
    return Math.max(baseW + 64, Math.round(padW));
  };
  const nodeH = (n) => {
    let h = 52;
    if (isCompact) {
      if (n.summary || n.compactSummary) h += 24;
      if ((n.inputs && n.inputs.length) || (n.outputs && n.outputs.length)) h += 16;
      if (n.example) h += 14;
      if (n.childChartId || (n.sourceRefs && n.sourceRefs.length)) h += 18;
      h = Math.min(146, Math.max(66, h));
    } else {
      const sumText = n.summary || n.compactSummary || "";
      if (sumText) h += sumText.length > 42 ? 32 : 18;
      if ((n.inputs && n.inputs.length) || (n.outputs && n.outputs.length)) h += 16;
      if (n.example) h += 14;
      if (n.invariants && n.invariants.length) h += 16;
      if (n.effects && n.effects.length) h += 16;
      if (n.childChartId || (n.sourceRefs && n.sourceRefs.length)) h += 18;
      h = Math.min(196, Math.max(82, h));
    }
    const exp = expandedSubLayouts.get(n.id);
    if (exp) {
      h += Math.round(exp.layout.bounds.h * 0.72) + 38;
    }
    return h;
  };

  const inDeg = new Map(nodes.map((n) => [n.id, 0]));
  const adj = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (inDeg.has(e.to) && adj.has(e.from) && e.from !== e.to) {
      adj.get(e.from).push(e.to);
      inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
    }
  }

  const level = new Map();
  const queue = [];
  for (const n of nodes) {
    if ((inDeg.get(n.id) || 0) === 0) {
      level.set(n.id, 0);
      queue.push(n.id);
    }
  }
  if (queue.length === 0 && nodes.length > 0) {
    level.set(nodes[0].id, 0);
    queue.push(nodes[0].id);
  }
  const visited = new Set(queue);
  while (queue.length > 0) {
    const u = queue.shift();
    const lu = level.get(u) || 0;
    for (const v of adj.get(u) || []) {
      const nextLv = Math.max(level.get(v) || 0, lu + 1);
      if (nextLv <= nodes.length) level.set(v, nextLv);
      if (!visited.has(v)) {
        visited.add(v);
        queue.push(v);
      }
    }
  }
  for (const n of nodes) {
    if (!level.has(n.id)) level.set(n.id, 0);
  }

  const layers = new Map();
  for (const n of nodes) {
    const lv = level.get(n.id) || 0;
    if (!layers.has(lv)) layers.set(lv, []);
    layers.get(lv).push(n);
  }
  const sortedLevels = [...layers.keys()].sort((a, b) => a - b);

  // Barycenter crossing-minimization across layers so multi-branch flowcharts minimize edge crossings
  const adjIn = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (adjIn.has(e.to) && e.from !== e.to) adjIn.get(e.to).push(e.from);
  }
  for (let li = 0; li < sortedLevels.length; li += 1) {
    const row = layers.get(sortedLevels[li]);
    if (li === 0) {
      row.sort((a, b) => (a.group || "").localeCompare(b.group || "") || a.id.localeCompare(b.id));
    } else {
      const prevOrder = new Map();
      const prevRow = layers.get(sortedLevels[li - 1]);
      prevRow.forEach((pn, pi) => prevOrder.set(pn.id, pi));
      const score = (n) => {
        const preds = (adjIn.get(n.id) || []).filter((p) => prevOrder.has(p));
        if (preds.length === 0) return Number.MAX_SAFE_INTEGER;
        return preds.reduce((s, p) => s + prevOrder.get(p), 0) / preds.length;
      };
      row.sort((a, b) => score(a) - score(b) || (a.group || "").localeCompare(b.group || "") || a.id.localeCompare(b.id));
    }
  }

  const pos = new Map();
  const gapMain = isCompact ? 82 : 104;
  const gapCross = isCompact ? 56 : 74;
  let cursorMain = 48;
  for (const lv of sortedLevels) {
    const row = layers.get(lv);
    let maxMainDim = 0;
    let cursorCross = 48;
    for (const n of row) {
      const w = nodeW(n);
      const h = nodeH(n);
      const x = typeof n.x === "number" ? n.x : isLR ? cursorMain : cursorCross;
      const y = typeof n.y === "number" ? n.y : isLR ? cursorCross : cursorMain;
      pos.set(n.id, { x, y, w, h, node: n });
      cursorCross += (isLR ? h : w) + gapCross;
      maxMainDim = Math.max(maxMainDim, isLR ? w : h);
    }
    cursorMain += maxMainDim + gapMain;
  }
  let maxCrossExtent = 0;
  const layerExtents = new Map();
  for (const lv of sortedLevels) {
    const row = layers.get(lv);
    let lo = Infinity;
    let hi = -Infinity;
    for (const n of row) {
      const b = pos.get(n.id);
      lo = Math.min(lo, isLR ? b.y : b.x);
      hi = Math.max(hi, isLR ? b.y + b.h : b.x + b.w);
    }
    const span = Number.isFinite(lo) ? hi - lo : 0;
    layerExtents.set(lv, { lo, span });
    maxCrossExtent = Math.max(maxCrossExtent, span);
  }
  for (const lv of sortedLevels) {
    const ext = layerExtents.get(lv);
    if (!ext) continue;
    const shift = Math.round((maxCrossExtent - ext.span) / 2);
    if (shift <= 0) continue;
    for (const n of layers.get(lv)) {
      if ((isLR && typeof n.y === "number") || (!isLR && typeof n.x === "number")) continue;
      const b = pos.get(n.id);
      if (isLR) b.y += shift;
      else b.x += shift;
    }
  }

  // Group-aware collision resolution only against auto-placed or expanded nodes so manual drag targets are respected
  const boxArr = [...pos.values()];
  const padX = 32;
  const padY = 32;
  for (let pass = 0; pass < 6; pass += 1) {
    let movedAny = false;
    for (let i = 0; i < boxArr.length; i += 1) {
      for (let j = i + 1; j < boxArr.length; j += 1) {
        const a = boxArr[i];
        const b = boxArr[j];
        const aExp = expandedSubLayouts.has(a.node.id);
        const bExp = expandedSubLayouts.has(b.node.id);
        const aFixed = typeof a.node.x === "number" && typeof a.node.y === "number";
        const bFixed = typeof b.node.x === "number" && typeof b.node.y === "number";
        // Skip pushing if both were explicitly placed by user drag and neither is expanded
        if (aFixed && bFixed && !aExp && !bExp) continue;
        const overlapX = Math.min(a.x + a.w + padX, b.x + b.w + padX) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.h + padY, b.y + b.h + padY) - Math.max(a.y, b.y);
        if (overlapX > 0 && overlapY > 0) {
          const pushB = bExp ? false : (!bFixed || aExp || !aFixed);
          const target = pushB ? b : a;
          const anchor = target === b ? a : b;
          if (isLR) {
            if (anchor.x + anchor.w * 0.5 < target.x + target.w * 0.5 && Math.abs(anchor.y - target.y) < anchor.h) {
              target.x = anchor.x + anchor.w + padX;
            } else {
              target.y = anchor.y + anchor.h + padY;
            }
          } else {
            if (anchor.y + anchor.h * 0.5 < target.y + target.h * 0.5 && Math.abs(anchor.x - target.x) < anchor.w) {
              target.y = anchor.y + anchor.h + padY;
            } else {
              target.x = anchor.x + anchor.w + padX;
            }
          }
          movedAny = true;
        }
      }
    }
    if (!movedAny) break;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const box of pos.values()) {
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    maxX = Math.max(maxX, box.x + box.w);
    maxY = Math.max(maxY, box.y + box.h);
  }
  if (!Number.isFinite(minX)) {
    minX = 0; minY = 0; maxX = 400; maxY = 240;
  }

  const groupBoxes = [];
  for (const grp of chart.groups || []) {
    const members = [...pos.values()].filter((b) => b.node.group === grp.id);
    if (members.length === 0) continue;
    const gx = Math.min(...members.map((m) => m.x)) - 16;
    const gy = Math.min(...members.map((m) => m.y)) - 26;
    const gw = Math.max(...members.map((m) => m.x + m.w)) - gx + 16;
    const gh = Math.max(...members.map((m) => m.y + m.h)) - gy + 16;
    groupBoxes.push({ group: grp, x: gx, y: gy, w: gw, h: gh });
  }

  return {
    pos,
    groupBoxes,
    expandedSubLayouts,
    bounds: {
      x: minX - 48,
      y: minY - 48,
      w: Math.max(360, maxX - minX + 96),
      h: Math.max(240, maxY - minY + 96),
    },
  };
}

function getActivePlayStep() {
  const pb = STATE.store?.playback;
  if (!pb?.scenarioId) return null;
  const sc = STATE.store?.scenarios?.[pb.scenarioId];
  if (!sc?.steps?.length) return null;
  const idx = Math.min(sc.steps.length - 1, Math.max(0, pb.stepIndex || 0));
  return { scenario: sc, step: sc.steps[idx], index: idx, total: sc.steps.length };
}

function buildChartBodySvg(pane, chart, density, isSubRender) {
  if (chart.kind === "sequence") return buildSequenceBodySvg(pane, chart, density, isSubRender);
  const layout = computeChartLayout(chart, density, pane);
  const { pos, groupBoxes, expandedSubLayouts, bounds } = layout;
  const isCompact = density === "compact";
  const isLR = chart.direction === "LR";
  const activePlay = getActivePlayStep();

  let svg = "";
  for (const gb of groupBoxes) {
    svg += '<g class="chart-group-rect">';
    svg += '<rect class="group-box" x="' + gb.x + '" y="' + gb.y + '" width="' + gb.w + '" height="' + gb.h + '" rx="10" />';
    svg += '<text class="group-label" x="' + (gb.x + 12) + '" y="' + (gb.y + 16) + '">' + esc(gb.group.label) + '</text>';
    svg += '</g>';
  }

  const activeNodes = (chart.nodes || []).filter((n) => pos.has(n.id));
  const activeEdges = (chart.edges || []).filter((e) => pos.has(e.from) && pos.has(e.to));

  const selfCount = new Map();
  const pairTotals = new Map();
  for (const e of activeEdges) {
    const key = e.from + "->" + e.to;
    pairTotals.set(key, (pairTotals.get(key) || 0) + 1);
  }
  const pairSeen = new Map();
  const edgeGeom = (e, pairIdxOverride) => {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) return null;
    const pairKey = e.from + "->" + e.to;
    const pairIdx = pairIdxOverride !== undefined ? pairIdxOverride : (pairSeen.get(pairKey) || 0);
    if (pairIdxOverride === undefined) pairSeen.set(pairKey, pairIdx + 1);
    const pairTotal = pairTotals.get(pairKey) || 1;
    const pairOffset = (pairIdx - (pairTotal - 1) / 2) * 32;
    let d = "";
    let lx = 0;
    let ly = 0;
    if (e.from === e.to) {
      const k = pairIdxOverride !== undefined ? pairIdxOverride : (selfCount.get(e.from) || 0);
      if (pairIdxOverride === undefined) selfCount.set(e.from, k + 1);
      const sx = a.x + a.w;
      const sy = a.y + 18;
      const swing = 46 + k * 24;
      d = 'M ' + sx + ' ' + sy + ' C ' + (sx + swing) + ' ' + (sy - 28) + ', ' + (sx + swing) + ' ' + (sy + 42) + ', ' + sx + ' ' + (sy + 26);
      lx = sx + swing * 0.72;
      ly = sy + 12;
    } else if (isLR) {
      const x1 = a.x + a.w;
      const y1 = a.y + a.h / 2 + pairOffset * 0.35;
      const x2 = b.x;
      const y2 = b.y + b.h / 2 + pairOffset * 0.35;
      const dx = Math.max(52, Math.abs(x2 - x1) * 0.5);
      const blockers = [...pos.values()].filter((bx) =>
        bx.node.id !== e.from && bx.node.id !== e.to &&
        bx.x + bx.w > Math.min(x1, x2) + 8 && bx.x < Math.max(x1, x2) - 8 &&
        Math.abs((y1 + y2) / 2 - (bx.y + bx.h / 2)) < bx.h * 0.68
      );
      if (x2 >= x1 && blockers.length === 0) {
        const cy = (y1 + y2) / 2 + pairOffset;
        d = 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + dx) + ' ' + (y1 + pairOffset * 0.7) + ', ' + (x2 - dx) + ' ' + (y2 + pairOffset * 0.7) + ', ' + x2 + ' ' + y2;
        lx = (x1 + x2) / 2;
        ly = cy;
      } else if (x2 >= x1) {
        const minBlockY = Math.min(...blockers.map((bx) => bx.y));
        const laneY = Math.min(a.y, b.y, minBlockY) - 42 - pairIdx * 26;
        d = 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + 44) + ' ' + laneY + ', ' + (x2 - 44) + ' ' + laneY + ', ' + x2 + ' ' + y2;
        lx = (x1 + x2) / 2;
        ly = laneY + 12;
      } else {
        const arcY = Math.min(a.y, b.y) - 52 - pairIdx * 28;
        d = 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + 54) + ' ' + arcY + ', ' + (x2 - 54) + ' ' + arcY + ', ' + x2 + ' ' + y2;
        lx = (x1 + x2) / 2;
        ly = arcY + 12;
      }
    } else {
      const x1 = a.x + a.w / 2 + pairOffset * 0.35;
      const y1 = a.y + a.h;
      const x2 = b.x + b.w / 2 + pairOffset * 0.35;
      const y2 = b.y;
      const dy = Math.max(44, Math.abs(y2 - y1) * 0.5);
      const blockers = [...pos.values()].filter((bx) =>
        bx.node.id !== e.from && bx.node.id !== e.to &&
        bx.y + bx.h > Math.min(y1, y2) + 8 && bx.y < Math.max(y1, y2) - 8 &&
        Math.abs((x1 + x2) / 2 - (bx.x + bx.w / 2)) < bx.w * 0.68
      );
      if (y2 >= y1 && blockers.length === 0) {
        const cx = (x1 + x2) / 2 + pairOffset;
        d = 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + pairOffset * 0.7) + ' ' + (y1 + dy) + ', ' + (x2 + pairOffset * 0.7) + ' ' + (y2 - dy) + ', ' + x2 + ' ' + y2;
        lx = cx;
        ly = (y1 + y2) / 2;
      } else if (y2 >= y1) {
        const maxBlockX = Math.max(...blockers.map((bx) => bx.x + bx.w));
        const laneX = Math.max(a.x + a.w, b.x + b.w, maxBlockX) + 52 + pairIdx * 28;
        d = 'M ' + x1 + ' ' + y1 + ' C ' + laneX + ' ' + (y1 + 26) + ', ' + laneX + ' ' + (y2 - 26) + ', ' + x2 + ' ' + y2;
        lx = laneX - 8;
        ly = (y1 + y2) / 2;
      } else {
        const arcX = Math.max(a.x + a.w, b.x + b.w) + 60 + pairIdx * 28;
        d = 'M ' + x1 + ' ' + y1 + ' C ' + arcX + ' ' + (y1 + 26) + ', ' + arcX + ' ' + (y2 - 26) + ', ' + x2 + ' ' + y2;
        lx = arcX - 10;
        ly = (y1 + y2) / 2;
      }
    }
    return { a, b, d, lx, ly };
  };

  const overlayEdgeId =
    !isSubRender && activePlay && activePlay.step.chartId === chart.id && activePlay.step.edgeId
      ? activePlay.step.edgeId
      : !isSubRender && STATE.selectedEdge && STATE.selectedEdge.chartId === chart.id
        ? STATE.selectedEdge.edgeId
        : !isSubRender
          ? pane.selectedEdgeId
          : null;
  const labelMetrics = (e) => {
    const rawBranch = [e.label, e.guard ? "[" + e.guard + "]" : "", !isCompact && e.action ? "/ " + e.action : ""].filter(Boolean).join(" ");
    const edgeLabel = isCompact ? (e.label || e.guard || "") : rawBranch;
    const txt = edgeLabel ? truncate(edgeLabel, isCompact ? 26 : 38) : "";
    const bw = txt ? Math.max(38, txt.length * 6.3 + 14) : 0;
    const subInfo = edgeLabel ? (e.notes || (isCompact ? [e.guard ? "[" + e.guard + "]" : "", e.action ? "/ " + e.action : ""].filter(Boolean).join(" ") : "")).trim() : "";
    const subTxt = subInfo ? truncate(subInfo, isCompact ? 44 : 60) : "";
    const sbw = subTxt ? Math.max(34, subTxt.length * 5.1 + 12) : 0;
    return { edgeLabel, txt, bw, subTxt, sbw, footprintW: Math.max(bw, sbw), hasSub: Boolean(subTxt) };
  };
  const placedLabels = [];
  const placeEdgeLabel = (lx, ly, w, hasSub) => {
    const needH = hasSub ? 36 : 22;
    let cy = ly;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const clash = placedLabels.some((p) => Math.abs(p.x - lx) < (p.w + w) * 0.5 + 10 && Math.abs(p.y - cy) < Math.max(p.h, needH));
      if (!clash) break;
      cy += (attempt % 2 === 0 ? 1 : -1) * (Math.floor(attempt / 2) + 1) * 26;
    }
    placedLabels.push({ x: lx, y: cy, w, h: needH });
    return cy;
  };
  const renderEdgeBody = (e, geom, opts) => {
    const { d, lx, ly } = geom;
    const { edgeLabel, txt, bw, subTxt, sbw, footprintW, hasSub } = labelMetrics(e);
    const lblLow = edgeLabel.toLowerCase();
    const branchCls = lblLow.startsWith("yes") ? " branch-yes" : lblLow.startsWith("no") ? " branch-no" : "";
    const cls = [
      "edge-group",
      opts.selected ? "selected" : "",
      opts.playActive ? "play-active" : "",
      opts.overlay ? "edge-overlay" : "",
    ].filter(Boolean).join(" ");
    let out = '<g class="' + cls + '" data-pane-id="' + esc(pane.id) + '" data-chart-id="' + esc(chart.id) + '" data-edge-id="' + esc(e.id) + '">';
    out += '<path class="edge-hit" d="' + d + '" />';
    out += '<path class="edge-path' + (opts.overlay ? "" : " tone-" + esc(opts.tone)) + opts.dashedCls + '" d="' + d + '" marker-end="' + opts.marker + '" />';
    if (edgeLabel) {
      const labelY = placeEdgeLabel(lx, ly, footprintW, hasSub);
      out += '<rect class="edge-label-bg' + branchCls + '" x="' + (lx - bw / 2) + '" y="' + (labelY - 10) + '" width="' + bw + '" height="18" rx="4" />';
      out += '<text class="edge-label' + branchCls + '" x="' + lx + '" y="' + (labelY + 3) + '" text-anchor="middle">' + esc(txt) + '</text>';
      if (hasSub) {
        const subY = labelY + 20;
        out += '<rect class="edge-sub-bg" x="' + (lx - sbw / 2) + '" y="' + (subY - 9) + '" width="' + sbw + '" height="13" rx="3" />';
        out += '<text class="edge-sub" x="' + lx + '" y="' + (subY + 1) + '" text-anchor="middle">' + esc(subTxt) + '</text>';
        if (subY + 6 > bounds.y + bounds.h) bounds.h = subY + 6 - bounds.y;
      }
    }
    out += '</g>';
    return out;
  };

  const edgeGeoms = new Map();
  for (const e of activeEdges) {
    const geom = edgeGeom(e);
    if (!geom) continue;
    edgeGeoms.set(e.id, geom);
    const isOverlayTarget = overlayEdgeId === e.id;
    const { a, b, d, lx, ly } = geom;
    const tone = e.tone || "default";
    const marker = 'url(#arr-' + esc(pane.id) + '-' + tone + ')';

    if (e.from === e.to) {
      bounds.w = Math.max(bounds.w, (lx + 96) - bounds.x);
      const topNeed = ly - 44;
      if (topNeed < bounds.y) {
        bounds.h += bounds.y - topNeed;
        bounds.y = topNeed;
      }
    } else if (!isLR && b.y < a.y) {
      bounds.w = Math.max(bounds.w, (lx + 96) - bounds.x);
    } else if (isLR && b.x < a.x) {
      const topNeed = ly - 40;
      if (topNeed < bounds.y) {
        bounds.h += bounds.y - topNeed;
        bounds.y = topNeed;
      }
    }
    const isEdgeSel =
      !isSubRender &&
      ((STATE.selectedEdge && STATE.selectedEdge.chartId === chart.id && STATE.selectedEdge.edgeId === e.id) ||
        pane.selectedEdgeId === e.id);
    const isPlayEdge = Boolean(activePlay && activePlay.step.chartId === chart.id && activePlay.step.edgeId === e.id);
    const dashedCls = e.style === "dashed" ? " dashed" : "";
    if (isOverlayTarget) continue;
    svg += renderEdgeBody(e, geom, {
      selected: isEdgeSel,
      playActive: isPlayEdge,
      overlay: false,
      tone,
      marker,
      dashedCls,
    });
  }

  for (const n of activeNodes) {
    const box = pos.get(n.id);
    if (!box) continue;
    const drift = getDriftForNode(chart.id, n.id);
    const isSel =
      !isSubRender &&
      ((STATE.selected && STATE.selected.chartId === chart.id && STATE.selected.nodeId === n.id) ||
        pane.selectedNodeId === n.id);
    const exp = expandedSubLayouts.get(n.id);
    const isPlayNode = Boolean(activePlay && activePlay.step.chartId === chart.id && activePlay.step.nodeId === n.id);
    const rx = n.kind === "entry" || n.kind === "exit" || n.kind === "state" ? 18 : n.kind === "decision" ? 4 : 8;
    const cls = [
      "node-group",
      "tone-" + (n.tone || "default"),
      drift !== "clean" ? "drift-" + drift : "",
      isSel ? "selected" : "",
      isPlayNode ? "play-active" : "",
    ]
      .filter(Boolean)
      .join(" ");

    svg += '<g class="' + cls + '" data-pane-id="' + esc(pane.id) + '" data-chart-id="' + esc(chart.id) + '" data-node-id="' + esc(n.id) + '" transform="translate(' + box.x + ',' + box.y + ')">';
    svg += '<rect class="node-card" width="' + box.w + '" height="' + box.h + '" rx="' + rx + '" />';
    svg += '<text class="node-kind" x="11" y="16">' + esc(n.kind) + (drift !== "clean" ? " · " + drift.toUpperCase() : "") + '</text>';

    if (!isSubRender && n.childChartId && STATE.store?.charts?.[n.childChartId]) {
      const chipW = 52;
      const expW = 58;
      const expActive = Boolean(exp);
      svg += '<g class="node-expand-wrap" style="cursor:pointer">';
      svg += '<rect class="node-chip' + (expActive ? " active" : "") + '" x="' + (box.w - chipW - expW - 14) + '" y="6" width="' + expW + '" height="16" rx="4" />';
      svg += '<text class="node-chip-text' + (expActive ? " active" : "") + '" x="' + (box.w - chipW - expW / 2 - 14) + '" y="17" text-anchor="middle">' + (expActive ? "COLLAPSE" : "EXPAND") + '</text>';
      svg += '</g>';
      svg += '<g class="node-chip-wrap" style="cursor:pointer">';
      svg += '<rect class="node-chip" x="' + (box.w - chipW - 8) + '" y="6" width="' + chipW + '" height="16" rx="4" />';
      svg += '<text class="node-chip-text" x="' + (box.w - chipW / 2 - 8) + '" y="17" text-anchor="middle">DRILL &gt;</text>';
      svg += '</g>';
    }
    svg += '<text class="node-title" x="11" y="34">' + esc(truncate(n.label, isCompact ? 32 : 40)) + '</text>';

    let footerBaseY = box.h - 10;
    if (exp) {
      const subBounds = exp.layout.bounds;
      const headerH = isCompact ? 82 : 108;
      const subW = box.w - 20;
      const subH = box.h - headerH - 12;
      const subInner = buildChartBodySvg({ id: pane.id, expandedNodes: [] }, exp.childChart, "compact", true);
      const innerScale = Math.min(0.7, (subW - 16) / Math.max(1, subBounds.w));
      const subOffsetX = 10 + (subW - subBounds.w * innerScale) / 2 - subBounds.x * innerScale;
      const subOffsetY = headerH + 22 - subBounds.y * innerScale;
      svg += '<rect class="expanded-box" x="10" y="' + headerH + '" width="' + subW + '" height="' + subH + '" rx="8" />';
      svg += '<text class="expanded-title" x="18" y="' + (headerH + 15) + '">' + esc(exp.childChart.title) + '</text>';
      svg += '<g class="expanded-sub" transform="translate(' + subOffsetX + ',' + subOffsetY + ') scale(' + innerScale + ')">' + subInner.bodySvg + '</g>';
      footerBaseY = headerH - 6;
    }

    let rowY = 51;
    const bodyText = isCompact ? (n.summary || n.compactSummary) : (n.summary || n.compactSummary);
    if (bodyText) {
      if (!isCompact && bodyText.length > 42) {
        const mid = bodyText.lastIndexOf(" ", 42);
        const splitAt = mid > 18 ? mid : 42;
        svg += '<text class="node-summary" x="11" y="' + rowY + '">' + esc(bodyText.slice(0, splitAt).trim()) + '</text>';
        rowY += 14;
        svg += '<text class="node-summary" x="11" y="' + rowY + '">' + esc(truncate(bodyText.slice(splitAt).trim(), 44)) + '</text>';
        rowY += 16;
      } else {
        svg += '<text class="node-summary" x="11" y="' + rowY + '">' + esc(truncate(bodyText, isCompact ? 38 : 44)) + '</text>';
        rowY += 16;
      }
    }
    if (!exp && ((n.inputs && n.inputs.length) || (n.outputs && n.outputs.length))) {
      const ioLine =
        (n.inputs && n.inputs.length ? "in:" + n.inputs[0] : "") +
        (n.inputs?.length && n.outputs?.length ? " -> " : "") +
        (n.outputs && n.outputs.length ? "out:" + n.outputs[0] : "");
      svg += '<text class="node-summary" x="11" y="' + rowY + '">' + esc(truncate(ioLine, isCompact ? 38 : 46)) + '</text>';
      rowY += 16;
    }
    if (!exp && n.example) {
      svg += '<text class="node-example" x="11" y="' + rowY + '">ex: ' + esc(truncate(n.example, isCompact ? 36 : 52)) + '</text>';
      rowY += 14;
    }
    if (!isCompact && !exp && n.invariants && n.invariants.length) {
      svg += '<text class="node-detail-line" x="11" y="' + rowY + '">inv: ' + esc(truncate(n.invariants[0], 42)) + '</text>';
      rowY += 15;
    }
    if (!isCompact && !exp && n.effects && n.effects.length) {
      svg += '<text class="node-detail-line" x="11" y="' + rowY + '">eff: ' + esc(truncate(n.effects[0], 42)) + '</text>';
      rowY += 15;
    }
    if (!exp && n.sourceRefs && n.sourceRefs.length > 0) {
      const r0 = n.sourceRefs[0];
      svg += '<text class="node-kind" x="11" y="' + footerBaseY + '">' + esc(truncate(r0.file + ":" + r0.startLine + "-" + r0.endLine, isCompact ? 36 : 44)) + '</text>';
    }

    svg += '</g>';
  }
  // Foreground overlay for the selected or active playback edge so arrows behind nodes stay visible
  if (overlayEdgeId) {
    const selE = activeEdges.find((ed) => ed.id === overlayEdgeId);
    const geom = selE ? edgeGeoms.get(selE.id) : null;
    if (selE && geom) {
      svg += renderEdgeBody(selE, geom, {
        selected: true,
        playActive: Boolean(activePlay && activePlay.step.edgeId === selE.id),
        overlay: true,
        tone: selE.tone || "default",
        marker: 'url(#arr-' + esc(pane.id) + '-accent)',
        dashedCls: selE.style === "dashed" ? " dashed" : "",
      });
    }
  }

  return { bodySvg: svg, bounds, pos };
}

function renderChartSvg(pane, chart, density) {
  let svg = '<defs>';
  for (const tone of ["default", "accent", "good", "warn", "bad", "intent"]) {
    const color = tone === "default" ? "var(--border-strong)" : "var(--" + tone + ")";
    svg += '<marker id="arr-' + esc(pane.id) + '-' + tone + '" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" fill="' + color + '" /></marker>';
  }
  svg += '</defs>';
  svg += '<g class="viewport-layer">';
  const rendered = buildChartBodySvg(pane, chart, density, false);
  svg += rendered.bodySvg;
  svg += '</g>';
  return { svg, bounds: rendered.bounds, pos: rendered.pos, msgPos: rendered.msgPos };
}
function renderZoomBadge(paneId) {
  const badge = qs("#zoom-pct-" + paneId);
  if (!badge) return;
  const cam = STATE.cameras.get(paneId);
  badge.textContent = Math.round((cam?.scale ?? 1) * 100) + "%";
}

function zoomPaneAt(paneId, stageEl, factor, clientX, clientY) {
  const cam = STATE.cameras.get(paneId) || { tx: 20, ty: 20, scale: 1 };
  const rect = stageEl.getBoundingClientRect();
  const mx = typeof clientX === "number" ? clientX - rect.left : (rect.width || 560) / 2;
  const my = typeof clientY === "number" ? clientY - rect.top : (rect.height || 380) / 2;
  const nextScale = Math.min(4, Math.max(0.08, cam.scale * factor));
  cam.tx = mx - ((mx - cam.tx) / cam.scale) * nextScale;
  cam.ty = my - ((my - cam.ty) / cam.scale) * nextScale;
  cam.scale = nextScale;
  STATE.cameras.set(paneId, cam);
  applyCameraTransform(stageEl, cam);
  renderZoomBadge(paneId);
}

function fitCameraToStage(paneId, stageEl, bounds) {
  const rect = stageEl.getBoundingClientRect();
  const w = Math.max(240, rect.width || 560);
  const h = Math.max(200, rect.height || 380);
  const scale = Math.min(1.25, Math.max(0.2, Math.min(w / bounds.w, h / bounds.h) * 0.92));
  const tx = (w - bounds.w * scale) / 2 - bounds.x * scale;
  const ty = (h - bounds.h * scale) / 2 - bounds.y * scale;
  const cam = { tx, ty, scale };
  STATE.cameras.set(paneId, cam);
  applyCameraTransform(stageEl, cam);
  renderZoomBadge(paneId);
}

function applyCameraTransform(stageEl, cam) {
  const g = stageEl.querySelector("g.viewport-layer");
  if (g) g.setAttribute("transform", "translate(" + cam.tx + "," + cam.ty + ") scale(" + cam.scale + ")");
}

function screenDeltaToGraph(paneId, dx, dy) {
  const cam = STATE.cameras.get(paneId) || { tx: 20, ty: 20, scale: 1 };
  const s = cam.scale || 1;
  return { dx: dx / s, dy: dy / s };
}

function saveNodePositionsToServer(chartId, nodes) {
  const positions = {};
  for (const n of nodes || []) {
    if (typeof n.x === "number" && typeof n.y === "number") {
      positions[n.id] = { x: Math.round(n.x), y: Math.round(n.y) };
    }
  }
  fetch("/api/positions", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chartId, positions }),
  }).catch(() => {});
}

function bindStageInteractions(paneId, stageEl, bounds, rendered, forceFit) {
  if (forceFit || !STATE.cameras.has(paneId)) {
    fitCameraToStage(paneId, stageEl, bounds);
    requestAnimationFrame(() => fitCameraToStage(paneId, stageEl, bounds));
  } else {
    applyCameraTransform(stageEl, STATE.cameras.get(paneId));
  }
  stageEl.ondblclick = (ev) => {
    if (!ev.target.closest(".node-group")) {
      fitCameraToStage(paneId, stageEl, bounds);
    }
  };
  let panDrag = null;
  let nodeDrag = null;
  const releasePointer = () => {
    window.removeEventListener("pointermove", onDocMove);
    window.removeEventListener("pointerup", finishDrag);
    window.removeEventListener("pointercancel", finishDrag);
    window.removeEventListener("mousemove", onDocMove);
    window.removeEventListener("mouseup", finishDrag);
    if (nodeDrag?.captureEl && nodeDrag.pointerId !== undefined) {
      try { nodeDrag.captureEl.releasePointerCapture(nodeDrag.pointerId); } catch {}
    }
  };
  const onDocMove = (ev) => {
    if (nodeDrag) {
      if (nodeDrag.pointerId !== undefined && ev.pointerId !== undefined && ev.pointerId !== nodeDrag.pointerId) return;
      const dist = Math.hypot(ev.clientX - nodeDrag.startX, ev.clientY - nodeDrag.startY);
      if (!nodeDrag.moved && dist > 3) {
        nodeDrag.moved = true;
        nodeDrag.nodeEl.classList.add("dragging");
      }
      if (nodeDrag.moved) {
        const delta = screenDeltaToGraph(paneId, ev.clientX - nodeDrag.startX, ev.clientY - nodeDrag.startY);
        nodeDrag.node.x = Math.round(nodeDrag.origX + delta.dx);
        nodeDrag.node.y = Math.round(nodeDrag.origY + delta.dy);
        const paneObj = (STATE.store?.board?.panes || []).find((p) => p.id === paneId);
        const density = paneObj?.density || STATE.store?.board?.density || "detailed";
        const nextRendered = renderChartSvg(paneObj || { id: paneId }, nodeDrag.chart, density);
        rendered = nextRendered;
        bounds = nextRendered.bounds;
        const svgEl = stageEl.querySelector("svg");
        if (svgEl) {
          svgEl.innerHTML = nextRendered.svg;
          const liveEl = svgEl.querySelector('.node-group[data-node-id="' + nodeDrag.node.id + '"]');
          if (liveEl) {
            liveEl.classList.add("dragging");
            nodeDrag.nodeEl = liveEl;
          }
          applyCameraTransform(stageEl, STATE.cameras.get(paneId) || { tx: 20, ty: 20, scale: 1 });
        }
      }
      return;
    }
    if (!panDrag) return;
    const cam = STATE.cameras.get(paneId) || { tx: 20, ty: 20, scale: 1 };
    cam.tx = panDrag.tx + (ev.clientX - panDrag.x);
    cam.ty = panDrag.ty + (ev.clientY - panDrag.y);
    STATE.cameras.set(paneId, cam);
    applyCameraTransform(stageEl, cam);
  };
  const finishDrag = () => {
    releasePointer();
    if (nodeDrag) {
      nodeDrag.nodeEl.classList.remove("dragging");
      if (nodeDrag.moved) {
        STATE.justDraggedNodeUntil = Date.now() + 240;
        saveNodePositionsToServer(nodeDrag.chart.id, nodeDrag.chart.nodes);
      }
      nodeDrag = null;
    }
    panDrag = null;
  };
  const beginDrag = (ev) => {
    if (ev.button !== 0) return;
    const chipEl = ev.target.closest(".node-chip-wrap, .node-expand-wrap");
    if (chipEl) return;
    // Hit-test directly against rendered node boxes OR DOM node-group so dragging works even on nested/expanded nodes or text
    let nodeEl = ev.target.closest(".node-group");
    if (nodeEl && nodeEl.closest(".expanded-box, .expanded-sub")) {
      nodeEl = nodeEl.parentElement?.closest(".node-group") || nodeEl;
    }
    if (nodeEl) {
      const chart = STATE.store?.charts?.[nodeEl.dataset.chartId];
      const paneObj = (STATE.store?.board?.panes || []).find((p) => p.id === paneId);
      const density = paneObj?.density || STATE.store?.board?.density || "detailed";
      const nodeId = nodeEl.dataset.nodeId;
      const nodeObj = chart?.nodes?.find((n) => n.id === nodeId);
      const box = rendered?.pos?.get(nodeId) || (chart ? computeChartLayout(chart, density, paneObj).pos.get(nodeId) : null);
      if (chart && nodeObj && box) {
        if (chart.kind === "sequence") return;
        ev.preventDefault();
        ev.stopPropagation();
        nodeDrag = {
          chart,
          node: nodeObj,
          nodeEl,
          pointerId: ev.pointerId,
          captureEl: null,
          startX: ev.clientX,
          startY: ev.clientY,
          origX: typeof nodeObj.x === "number" ? nodeObj.x : box.x,
          origY: typeof nodeObj.y === "number" ? nodeObj.y : box.y,
          moved: false,
        };
        window.addEventListener("pointermove", onDocMove);
        window.addEventListener("pointerup", finishDrag);
        window.addEventListener("pointercancel", finishDrag);
        window.addEventListener("mousemove", onDocMove);
        window.addEventListener("mouseup", finishDrag);
      }
      return;
    }
    if (ev.target.closest(".edge-group")) return;
    ev.preventDefault();
    const cam = STATE.cameras.get(paneId) || { tx: 20, ty: 20, scale: 1 };
    panDrag = { x: ev.clientX, y: ev.clientY, tx: cam.tx, ty: cam.ty };
    window.addEventListener("pointermove", onDocMove);
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);
    window.addEventListener("mousemove", onDocMove);
    window.addEventListener("mouseup", finishDrag);
  };
  stageEl.onpointerdown = beginDrag;
  stageEl.onmousedown = (ev) => {
    if (!nodeDrag && !panDrag) beginDrag(ev);
  };
  stageEl.onwheel = (ev) => {
    ev.preventDefault();
    const raw = Math.exp(-ev.deltaY * 0.0018);
    const factor = Math.min(1.35, Math.max(0.72, raw));
    zoomPaneAt(paneId, stageEl, factor, ev.clientX, ev.clientY);
  };
}

async function mutateBoard(nextBoard) {
  STATE.store.board = nextBoard;
  renderAll();
  await fetch("/api/board", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(nextBoard),
  });
}

async function mutatePaneAction(payload) {
  const res = await fetch("/api/pane", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (res.ok) {
    const out = await res.json();
    if (out.board) STATE.store.board = out.board;
    renderAll();
  }
}

async function mutateScenarioAction(payload) {
  const res = await fetch("/api/scenario", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scenarioId: STATE.store?.playback?.scenarioId, ...payload }),
  });
  if (res.ok) {
    const out = await res.json();
    if (out.playback) STATE.store.playback = out.playback;
    if (out.board) STATE.store.board = out.board;
    renderAll();
  }
}

function applySidebarWidths() {
  const sb = qs("#sidebar");
  const insp = qs("#inspector");
  const sl = qs("#splitter-left");
  const sr = qs("#splitter-right");
  const b = STATE.store?.board;
  if (sb && b?.sidebarWidth) sb.style.width = b.sidebarWidth + "px";
  if (insp && b?.inspectorWidth) insp.style.width = b.inspectorWidth + "px";
  if (sl && sb) sl.classList.toggle("hidden", sb.classList.contains("collapsed"));
  if (sr && insp) sr.classList.toggle("hidden", insp.classList.contains("collapsed"));
}

function renderCodeWidget(file, startLine, endLine, sliceSha256, lines, docKind) {
  const isDoc = Boolean(docKind && docKind !== "text") || /\.(pdf|docx|xlsx|md|markdown|txt|rst|adoc|html?|csv)$/i.test(file || "");
  const kwRe = new RegExp("\\\\b(export|import|from|function|async|await|return|const|let|var|if|else|for|while|switch|case|break|continue|class|interface|type|enum|struct|impl|pub|fn|match|def|self|public|private|true|false|null|undefined|None|True|False|new|try|catch|throw)\\\\b", "g");
  const highlightLine = (raw) => {
    const escaped = esc(raw);
    if (isDoc) {
      if (/^(===|#|\d+\.)/.test(raw.trim())) {
        return '<span class="tok-kw">' + escaped + '</span>';
      }
      return escaped;
    }
    const commentIdx = escaped.indexOf("//");
    const pyComIdx = escaped.trimStart().startsWith("#") ? escaped.indexOf("#") : -1;
    const cut = commentIdx >= 0 ? commentIdx : pyComIdx;
    const codePart = cut >= 0 ? escaped.slice(0, cut) : escaped;
    const comPart = cut >= 0 ? '<span class="tok-com">' + escaped.slice(cut) + '</span>' : "";
    const strings = [];
    const withPlaceholders = codePart.replace(new RegExp("(&quot;[^&]*?&quot;|&#39;[^&]*?&#39;|'[^']*?')", "g"), (m) => {
      const idx = strings.length;
      strings.push(m);
      return "@@STR" + idx + "@@";
    });
    let highlighted = withPlaceholders
      .replace(kwRe, '<span class="tok-kw">$1</span>')
      .replace(new RegExp("\\\\b(\\\\d+)\\\\b", "g"), '<span class="tok-num">$1</span>');
    for (let si = 0; si < strings.length; si += 1) {
      highlighted = highlighted.replace("@@STR" + si + "@@", '<span class="tok-str">' + strings[si] + '</span>');
    }
    return highlighted + comPart;
  };
  const unitLabel = docKind === "pdf" ? "PDF lines" : docKind === "docx" ? "DOCX paras" : docKind === "xlsx" ? "XLSX rows" : isDoc ? "doc" : "code";
  return (
    '<div class="code-widget">' +
      '<div class="code-widget-head">' +
        '<span class="code-widget-file" title="' + esc(file) + '">' + esc(file.split("/").slice(-2).join("/")) + ':' + startLine + '-' + endLine + '</span>' +
        '<span class="code-widget-meta">' + esc(unitLabel + " · " + (sliceSha256 || "").slice(0, 10)) + '</span>' +
      '</div>' +
      '<div class="code-lines">' +
        lines
          .map(
            (l) =>
              '<div class="code-line">' +
                '<span class="code-ln">' + l.line + '</span>' +
                '<span class="code-src" style="' + (isDoc ? "white-space:pre-wrap" : "") + '">' + highlightLine(l.text) + '</span>' +
              '</div>'
          )
          .join("") +
      '</div>' +
    '</div>'
  );
}

function renderPlayBar() {
  const bar = qs("#play-bar");
  if (!bar) return;
  bar.classList.toggle("hidden", !STATE.playBarOpen);
  const scenarios = Object.values(STATE.store?.scenarios || {});
  const sel = qs("#sel-scenario");
  if (scenarios.length === 0) {
    sel.innerHTML = '<option value="">No scenarios yet</option>';
    qs("#play-step-banner").textContent = "Add scenarios via state-art scenario or JSON";
    qs("#play-counter").textContent = "0 / 0";
    qs("#btn-play-toggle").textContent = "Play";
    return;
  }
  const pb = STATE.store?.playback || { scenarioId: scenarios[0].id, stepIndex: 0, playing: false, speedMs: 900 };
  const activeId = pb.scenarioId && STATE.store.scenarios[pb.scenarioId] ? pb.scenarioId : scenarios[0].id;
  sel.innerHTML = scenarios.map((s) => '<option value="' + esc(s.id) + '">' + esc(s.title) + '</option>').join("");
  sel.value = activeId;
  const active = getActivePlayStep();
  if (active) {
    const varsTxt = active.step.stateVars ? " · " + Object.entries(active.step.stateVars).map(([k, v]) => k + "=" + v).join(", ") : "";
    qs("#play-step-banner").textContent = active.step.title + (active.step.note ? " — " + active.step.note : "") + varsTxt;
    qs("#play-counter").textContent = (active.index + 1) + " / " + active.total;
  }
  const stepIdx = active ? active.index : 0;
  const stepTotal = active ? active.total : 0;
  const atLast = stepTotal > 0 && stepIdx >= stepTotal - 1;
  qs("#btn-play-toggle").textContent = pb.playing ? "Pause" : atLast ? "Replay" : "Play";
  const prevBtn = qs("#btn-play-prev");
  const nextBtn = qs("#btn-play-next");
  if (prevBtn) prevBtn.disabled = stepIdx <= 0;
  if (nextBtn) nextBtn.disabled = atLast;
  const followBtn = qs("#btn-play-follow");
  if (followBtn) followBtn.classList.toggle("active", pb.autoNavigate !== false);

  const timerKey = activeId + "|" + (pb.speedMs || 900) + "|" + stepIdx;
  if (pb.playing) {
    if (STATE.playTimer && STATE.playTimerKey !== timerKey) {
      clearInterval(STATE.playTimer);
      STATE.playTimer = null;
    }
    if (!STATE.playTimer) {
      STATE.playTimerKey = timerKey;
      STATE.playTimer = setInterval(() => {
        const cur = getActivePlayStep();
        if (!cur) return;
        if (cur.index + 1 >= cur.total) {
          mutateScenarioAction({ action: "pause" });
        } else {
          mutateScenarioAction({ action: "next" });
        }
      }, Math.max(250, pb.speedMs || 900));
    }
  } else if (STATE.playTimer) {
    clearInterval(STATE.playTimer);
    STATE.playTimer = null;
    STATE.playTimerKey = null;
  }
}

function renderTopbar() {
  const store = STATE.store;
  if (!store) return;
  const chartCount = Object.keys(store.charts || {}).length;
  const paneCount = store.board?.panes?.length || 0;
  qs("#pill-store").textContent = chartCount + " charts · " + paneCount + (paneCount === 1 ? " pane" : " panes");

  const driftPill = qs("#pill-drift");
  if (STATE.status) {
    const staleCount = (STATE.status.staleChartIds || []).length;
    driftPill.className = "pill " + (staleCount > 0 ? "stale" : "clean");
    driftPill.textContent = staleCount > 0
      ? staleCount + " stale (" + STATE.status.counts.shifted + " shifted / " + STATE.status.counts.modified + " modified)"
      : "hashes clean (" + STATE.status.counts.clean + " refs)";
  }

  qs("#sel-layout").value = store.board?.layout || "columns";
  const paneDensities = new Set(((store.board && store.board.panes) || []).map((p) => p.density || store.board.density));
  const densityLabel = paneDensities.size === 1 ? [...paneDensities][0] : paneDensities.size > 1 ? "mixed" : store.board?.density || "detailed";
  qs("#btn-density-global").textContent = "Density: " + densityLabel;
}

function renderTreeSidebar() {
  const store = STATE.store;
  if (!store) return;
  const charts = Object.values(store.charts || {});
  qs("#chart-count-badge").textContent = String(charts.length);

  const q = STATE.search.trim().toLowerCase();
  const boardChartSet = new Set((store.board?.panes || []).map((p) => p.chartId));

  const childrenMap = new Map();
  const roots = [];
  for (const c of charts) {
    if (c.parentChartId && store.charts[c.parentChartId]) {
      if (!childrenMap.has(c.parentChartId)) childrenMap.set(c.parentChartId, []);
      childrenMap.get(c.parentChartId).push(c);
    } else {
      roots.push(c);
    }
  }
  roots.sort((a, b) => (a.id === store.rootChartId ? -1 : b.id === store.rootChartId ? 1 : a.id.localeCompare(b.id)));

  const rows = [];
  function walk(chart, depth) {
    const matches =
      !q ||
      chart.id.toLowerCase().includes(q) ||
      chart.title.toLowerCase().includes(q) ||
      (chart.nodes || []).some((n) => n.label.toLowerCase().includes(q));
    if (matches) {
      const drift = getDriftForChart(chart.id);
      rows.push(
        '<div class="tree-item ' + (boardChartSet.has(chart.id) ? "in-board" : "") + '" style="padding-left:' + (8 + depth * 14) + 'px" data-chart-id="' + esc(chart.id) + '">' +
          '<div class="tree-item-main">' +
            '<span class="badge-mini">' + esc(chart.scope.slice(0, 3)) + '</span>' +
            '<span class="tree-item-title" title="' + esc(chart.title + " (" + chart.id + ")") + '">' + esc(chart.title) + '</span>' +
          '</div>' +
          '<div class="tree-actions">' +
            (drift !== "clean" ? '<span class="badge-mini stale">' + esc(drift) + '</span>' : '') +
            '<button class="icon-btn" data-action="open-active" data-chart-id="' + esc(chart.id) + '" title="Open in active pane">Open</button>' +
            '<button class="icon-btn" data-action="add-pane" data-chart-id="' + esc(chart.id) + '" title="Split into new side-by-side pane">+</button>' +
          '</div>' +
        '</div>'
      );
    }
    const kids = (childrenMap.get(chart.id) || []).sort((a, b) => a.id.localeCompare(b.id));
    for (const kid of kids) walk(kid, depth + 1);
  }
  for (const r of roots) walk(r, 0);
  qs("#tree-list").innerHTML = rows.join("") || '<div style="color:var(--muted);padding:8px">No matching charts.</div>';
}

function renderBoard() {
  const store = STATE.store;
  if (!store) return;
  const board = store.board || { layout: "columns", columns: 2, density: "detailed", panes: [] };
  const container = qs("#board-container");
  container.className = "board-container layout-" + (board.layout || "columns");
  if (board.layout === "grid") {
    container.style.gridTemplateColumns = "repeat(" + (board.columns || 2) + ", minmax(320px, 1fr))";
  } else {
    container.style.gridTemplateColumns = "";
  }

  const panes = board.panes || [];
  if (panes.length === 0) {
    container.innerHTML =
      '<div class="empty-state"><h3>No charts open</h3><p>Click <b>+ Pane</b> or select any chart in the hierarchy tree on the left.</p></div>';
    return;
  }

  const chartOptions = Object.values(store.charts || {})
    .map((c) => '<option value="' + esc(c.id) + '">' + esc(c.title + " (" + c.id + ")") + '</option>')
    .join("");

  const zoomedId = board.zoomedPaneId && panes.some((p) => p.id === board.zoomedPaneId) ? board.zoomedPaneId : null;
  const renderedByPane = new Map();
  container.innerHTML = panes
    .map((pane, index) => {
      const chart = store.charts[pane.chartId];
      if (!chart) return "";
      const density = pane.density || board.density || "detailed";
      const crumbs = getAncestors(chart.id);
      const isActive = board.activePaneId === pane.id;
      const isZoomed = zoomedId === pane.id;
      const hiddenZoom = Boolean(zoomedId && zoomedId !== pane.id);
      const summaryLine = density === "compact" ? (chart.compactSummary || chart.summary || "") : (chart.summary || chart.compactSummary || "");
      const rendered = renderChartSvg(pane, chart, density);
      renderedByPane.set(pane.id, rendered);
      const ratioStyle = !zoomedId && pane.ratio ? ' style="flex:' + pane.ratio + ' 1 0"' : "";

      return (
        '<section class="pane ' + (isActive ? "active" : "") + (isZoomed ? " zoomed" : "") + (hiddenZoom ? " hidden-by-zoom" : "") + '" data-pane-id="' + esc(pane.id) + '"' + ratioStyle + '>' +
          '<div class="pane-header">' +
            '<div class="pane-crumbs">' +
              crumbs
                .map((c, ci) =>
                  (ci > 0 ? '<span style="color:var(--muted)">/</span>' : "") +
                  '<button class="crumb-btn ' + (c.id === chart.id ? "current" : "") + '" data-pane-action="nav" data-pane-id="' + esc(pane.id) + '" data-chart-id="' + esc(c.id) + '" title="' + esc(c.title) + '">' + esc(c.title) + '</button>'
                )
                .join("") +
            '</div>' +
            '<div class="pane-controls">' +
              '<select class="pane-chart-sel" data-pane-id="' + esc(pane.id) + '" title="Switch chart in this pane">' + chartOptions + '</select>' +
              '<button class="icon-btn" data-pane-action="density" data-pane-id="' + esc(pane.id) + '" title="Toggle compact/detailed for this pane">' + (density === "compact" ? "Compact" : "Detailed") + '</button>' +
              '<button class="icon-btn" data-pane-action="fit" data-pane-id="' + esc(pane.id) + '" title="Fit chart to pane">Fit</button>' +
              '<span class="zoom-ctl">' +
                '<button class="icon-btn" data-pane-action="zoom-out" data-pane-id="' + esc(pane.id) + '" title="Zoom out (or scroll down over the canvas)">-</button>' +
                '<span class="zoom-pct" id="zoom-pct-' + esc(pane.id) + '" data-pane-action="zoom-reset" data-pane-id="' + esc(pane.id) + '" title="Click to reset zoom to fit">' + Math.round(((STATE.cameras.get(pane.id) || {}).scale ?? 1) * 100) + '%</span>' +
                '<button class="icon-btn" data-pane-action="zoom-in" data-pane-id="' + esc(pane.id) + '" title="Zoom in (or scroll up over the canvas)">+</button>' +
              '</span>' +
              '<button class="icon-btn" data-pane-action="reset-pos" data-pane-id="' + esc(pane.id) + '" title="Reset custom dragged node positions">Auto</button>' +
              '<button class="icon-btn' + (isZoomed ? " active" : "") + '" data-pane-action="zoom" data-pane-id="' + esc(pane.id) + '" title="Zoom / unzoom pane">' + (isZoomed ? "Unzoom" : "Zoom") + '</button>' +
              (index > 0 ? '<button class="icon-btn" data-pane-action="move-left" data-pane-id="' + esc(pane.id) + '" title="Move pane earlier">&lt;</button>' : '') +
              (index < panes.length - 1 ? '<button class="icon-btn" data-pane-action="move-right" data-pane-id="' + esc(pane.id) + '" title="Move pane later">&gt;</button>' : '') +
              (panes.length > 1 ? '<button class="icon-btn" data-pane-action="close" data-pane-id="' + esc(pane.id) + '" title="Close panel">x</button>' : '') +
            '</div>' +
          '</div>' +
          '<div class="pane-summary-strip">' +
            '<span>' + esc(summaryLine || chart.scope + " · " + chart.kind) + '</span>' +
            '<span class="badge-mini">' + esc(pane.id + " · " + chart.kind + " · " + chart.direction) + '</span>' +
          '</div>' +
          '<div class="stage" data-pane-id="' + esc(pane.id) + '">' +
            '<svg data-pane-id="' + esc(pane.id) + '">' + rendered.svg + '</svg>' +
          '</div>' +
          '<div class="pane-footer">' +
            '<span>' + chart.nodes.length + ' nodes · ' + chart.edges.length + ' edges</span>' +
            '<span>EXPAND inline · DRILL step inside · Drag nodes apart</span>' +
          '</div>' +
        '</section>'
      );
    })
    .join("");

  for (const pane of panes) {
    const chart = store.charts[pane.chartId];
    if (!chart) continue;
    const paneEl = qs('.pane[data-pane-id="' + pane.id + '"]', container);
    if (!paneEl) continue;
    const sel = qs(".pane-chart-sel", paneEl);
    if (sel) sel.value = pane.chartId;
    const stage = qs(".stage", paneEl);
    const rendered = renderedByPane.get(pane.id);
    if (stage && rendered) {
      const sig = chart.id + "|" + (pane.density || board.density || "detailed") + "|" + ((pane.expandedNodes || []).join(","));
      const prevSig = STATE.paneSignatures.get(pane.id);
      const shouldFit = !STATE.cameras.has(pane.id) || prevSig !== sig;
      STATE.paneSignatures.set(pane.id, sig);
      bindStageInteractions(pane.id, stage, rendered.bounds, rendered, shouldFit);
      renderZoomBadge(pane.id);
      // Follow the active scenario step: centre its node in this pane (zoom untouched).
      const play = getActivePlayStep();
      if (play && play.step.chartId === chart.id && (play.step.nodeId || play.step.edgeId)) {
        const followKey =
          play.scenario.id + "|" + play.index + "|" + pane.id + "|" + (pane.density || board.density || "detailed");
        if (STATE.followedStepKey !== followKey) {
          STATE.followedStepKey = followKey;
          requestAnimationFrame(() => {
            let focus = null;
            if (play.step.nodeId) {
              focus = rendered.pos.get(play.step.nodeId) ?? null;
            } else if (play.step.edgeId) {
              focus = rendered.msgPos?.get(play.step.edgeId) ?? null;
              const edge = (chart.edges || []).find((e) => e.id === play.step.edgeId);
              const a = !focus && edge ? rendered.pos.get(edge.from) : null;
              const b = !focus && edge ? rendered.pos.get(edge.to) : null;
              if (a && b) {
                focus = {
                  x: (a.x + a.w / 2 + b.x + b.w / 2) / 2,
                  y: (a.y + a.h / 2 + b.y + b.h / 2) / 2,
                  w: 0,
                  h: 0,
                };
              }
            }
            if (!focus) return;
            const rect = stage.getBoundingClientRect();
            const cam = STATE.cameras.get(pane.id) || { tx: 20, ty: 20, scale: 1 };
            const w = Math.max(240, rect.width || 560);
            const h = Math.max(200, rect.height || 380);
            // Keep the step readable: never follow below 55% zoom.
            cam.scale = Math.min(1.05, Math.max(0.55, cam.scale));
            cam.tx = w / 2 - (focus.x + focus.w / 2) * cam.scale;
            cam.ty = h / 2 - (focus.y + focus.h / 2) * cam.scale;
            STATE.cameras.set(pane.id, cam);
            applyCameraTransform(stage, cam);
            renderZoomBadge(pane.id);
          });
        }
      }
    }
  }
}

async function fetchSourceSnippet(ref) {
  const key = ref.file + ":" + ref.startLine + "-" + ref.endLine;
  if (STATE.sourceCache.has(key)) return STATE.sourceCache.get(key);
  const res = await fetch("/api/source?file=" + encodeURIComponent(ref.file) + "&start=" + ref.startLine + "&end=" + ref.endLine);
  if (!res.ok) return null;
  const data = await res.json();
  STATE.sourceCache.set(key, data);
  return data;
}

function syncScenarioSelection() {
  const play = getActivePlayStep();
  if (!play) return;
  const key = play.scenario.id + "|" + play.index;
  if (STATE.scenarioSelKey === key) return;
  STATE.scenarioSelKey = key;
  const step = play.step;
  const paneId =
    STATE.store?.board?.activePaneId ||
    (STATE.store?.board?.panes || []).find((p) => p.chartId === step.chartId)?.id ||
    STATE.store?.board?.panes?.[0]?.id;
  if (step.nodeId) {
    STATE.selectedEdge = null;
    STATE.selected = { paneId, chartId: step.chartId, nodeId: step.nodeId };
  } else if (step.edgeId) {
    STATE.selected = null;
    STATE.selectedEdge = { paneId, chartId: step.chartId, edgeId: step.edgeId };
  }
  if (STATE.store?.playback?.playing) {
    STATE.inspectorTab = "steps";
    qsa(".inspector-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === "steps"));
  }
}

async function renderInspector() {
  const body = qs("#inspector-body");
  const store = STATE.store;
  if (!store) return;
  syncScenarioSelection();

  if (STATE.inspectorTab === "hashes") {
    const entries = STATE.status?.entries || [];
    const stale = entries.filter((e) => e.status === "shifted" || e.status === "modified" || e.status === "missing");
    body.innerHTML =
      '<div class="card">' +
        '<div class="card-label">Incremental Hash Coverage</div>' +
        '<div>Total anchors: <b>' + (STATE.status?.totalRefs || 0) + '</b></div>' +
        '<div>Clean: <b>' + (STATE.status?.counts?.clean || 0) + '</b> · Shifted: <b>' + (STATE.status?.counts?.shifted || 0) + '</b> · Modified: <b>' + (STATE.status?.counts?.modified || 0) + '</b></div>' +
        '<button id="btn-insp-rehash" class="primary">Run Rehash (--auto-relocate)</button>' +
        '<button id="btn-insp-gen-scenario">Generate Walkthrough</button>' +
        '<button id="btn-insp-verify">Formal Verify (TLA+/Lean)</button>' +
        '<div id="insp-verify-result" style="font-family:var(--mono);font-size:11px;color:var(--muted);white-space:pre-wrap">' + esc(STATE.inspNote || "TLC model check + Lean 4 proofs for the active chart.") + '</div>' +
      '</div>' +
      (stale.length === 0
        ? '<div class="card"><div class="card-label">Status</div><div>All anchored code ranges match their saved SHA-256 hashes.</div></div>'
        : stale
            .map(
              (e) =>
                '<div class="card">' +
                  '<div class="card-label">' + esc(e.status.toUpperCase() + " · " + e.chartId + " / " + (e.edgeId ? "msg " + e.edgeId : e.nodeId)) + '</div>' +
                  '<div style="font-family:var(--mono);font-size:11px">' + esc(e.file + ":" + e.startLine + "-" + e.endLine) + '</div>' +
                  (e.reason ? '<div style="color:var(--muted)">' + esc(e.reason) + '</div>' : '') +
                '</div>'
            )
            .join(""));
    const btn = qs("#btn-insp-rehash", body);
    if (btn) btn.onclick = triggerRehash;
    const genBtn = qs("#btn-insp-gen-scenario", body);
    if (genBtn) genBtn.onclick = triggerGenerateScenario;
    const verifyBtn = qs("#btn-insp-verify", body);
    if (verifyBtn) verifyBtn.onclick = triggerVerify;
    return;
  }

  if (STATE.inspectorTab === "steps") {
    const scenarios = Object.values(store.scenarios || {});
    if (scenarios.length === 0) {
      body.innerHTML = '<div class="card"><div class="card-label">Scenario Walkthrough</div><div>No scenarios loaded yet. Generate a walkthrough from the Hashes tab or CLI.</div></div>';
      return;
    }
    const active = getActivePlayStep();
    const sc = active?.scenario || scenarios[0];
    const curIdx = active ? active.index : 0;
    const pb = store.playback || { playing: false, autoNavigate: true };
    const takenCount = Math.min(sc.steps.length, curIdx + 1);
    const renderStepRow = (st, idx) => {
      const chart = store.charts?.[st.chartId];
      const node = st.nodeId && chart ? chart.nodes.find((n) => n.id === st.nodeId) : null;
      const edge = st.edgeId && chart ? chart.edges.find((e) => e.id === st.edgeId) : null;
      const edgeFrom = edge && chart ? chart.nodes.find((n) => n.id === edge.from) : null;
      const edgeTo = edge && chart ? chart.nodes.find((n) => n.id === edge.to) : null;
      const exampleText = node?.example || (edgeFrom?.example && edgeTo?.example ? edgeFrom.example + " -> " + edgeTo.example : edgeFrom?.example || edgeTo?.example || "");
      const statusCls = idx < curIdx ? "visited" : idx === curIdx ? "current" : "upcoming";
      const statusLbl = idx < curIdx ? "taken" : idx === curIdx ? "current" : "upcoming";
      const varsHtml = st.stateVars
        ? '<div class="play-step-vars">' + Object.entries(st.stateVars).map(([k, v]) => '<span class="badge-mini">' + esc(k + "=" + v) + '</span>').join("") + '</div>'
        : "";
      const detailText = st.note || edge?.notes || edge?.action || node?.compactSummary || "";
      const targetBadge = node ? (node.label + " · " + node.kind) : edge ? ((edgeFrom?.label || edge.from) + " -> " + (edgeTo?.label || edge.to)) : st.chartId;
      return (
        '<button type="button" class="play-step-row ' + statusCls + '" data-step-index="' + idx + '">' +
          '<div class="play-step-row-head">' +
            '<span>' + (idx + 1) + '. ' + esc(st.title) + '</span>' +
            '<span class="badge-mini ' + (idx === curIdx ? "stale" : idx < curIdx ? "clean" : "") + '">' + esc(statusLbl) + '</span>' +
          '</div>' +
          '<div style="font-family:var(--mono);font-size:10px;color:var(--muted)">' + esc(targetBadge) + (st.event ? " · " + esc(st.event) : "") + '</div>' +
          (exampleText ? '<div class="play-step-example">ex: ' + esc(exampleText) + '</div>' : '') +
          (detailText ? '<div class="play-step-note">' + esc(detailText) + '</div>' : '') +
          varsHtml +
        '</button>'
      );
    };
    const takenRows = sc.steps.slice(0, takenCount).map((st, idx) => renderStepRow(st, idx)).join("");
    const upcomingRows = sc.steps.slice(takenCount).map((st, off) => renderStepRow(st, takenCount + off)).join("");

    body.innerHTML =
      '<div class="card">' +
        '<div class="card-label">Playback Steps (' + takenCount + ' / ' + sc.steps.length + ' taken)</div>' +
        '<div style="font-size:14px;font-weight:700">' + esc(sc.title) + '</div>' +
        (sc.description ? '<div style="color:var(--muted)">' + esc(sc.description) + '</div>' : '') +
        '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
          '<button id="btn-insp-play-toggle" class="primary">' + (pb.playing ? "Pause" : curIdx >= sc.steps.length - 1 ? "Replay" : "Play") + '</button>' +
          '<button id="btn-insp-step-prev"' + (curIdx <= 0 ? ' disabled' : '') + '>&lt; Step</button>' +
          '<button id="btn-insp-step-next"' + (curIdx >= sc.steps.length - 1 ? ' disabled' : '') + '>Step &gt;</button>' +
          '<button id="btn-insp-step-reset">Reset</button>' +
        '</div>' +
      '</div>' +
      '<div class="card">' +
        '<div class="card-label">Steps Taken (' + takenCount + ')</div>' +
        '<div class="play-step-list">' + takenRows + '</div>' +
      '</div>' +
      (upcomingRows
        ? '<div class="card"><div class="card-label">Remaining (' + (sc.steps.length - takenCount) + ')</div><div class="play-step-list">' + upcomingRows + '</div></div>'
        : '');

    const tglBtn = qs("#btn-insp-play-toggle", body);
    if (tglBtn) tglBtn.onclick = () => mutateScenarioAction({ action: pb.playing ? "pause" : "play" });
    const pBtn = qs("#btn-insp-step-prev", body);
    if (pBtn) pBtn.onclick = () => mutateScenarioAction({ action: "prev" });
    const nBtn = qs("#btn-insp-step-next", body);
    if (nBtn) nBtn.onclick = () => mutateScenarioAction({ action: "next" });
    const rBtn = qs("#btn-insp-step-reset", body);
    if (rBtn) {
      rBtn.onclick = () => {
        STATE.followedStepKey = null;
        const paneId = store.board?.activePaneId || store.board?.panes?.[0]?.id;
        if (paneId) STATE.cameras.delete(paneId);
        mutateScenarioAction({ action: "reset" });
      };
    }
    qsa("[data-step-index]", body).forEach((rowBtn) => {
      rowBtn.onclick = () => {
        const stepIndex = Number.parseInt(rowBtn.dataset.stepIndex || "0", 10);
        if (Number.isInteger(stepIndex)) {
          mutateScenarioAction({ action: "step", stepIndex });
        }
      };
    });
    const curEl = qs(".play-step-row.current", body);
    if (curEl) {
      const desiredTop = Math.max(0, curEl.offsetTop - body.clientHeight * 0.35);
      body.scrollTop = desiredTop;
    }
    return;
  }
  if (STATE.inspectorTab === "board") {
    const panes = store.board?.panes || [];
    body.innerHTML =
      '<div class="card">' +
        '<div class="card-label">Active Panes (' + panes.length + ')</div>' +
        panes
          .map(
            (p) =>
              '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:4px 0;border-bottom:1px solid var(--border)">' +
                '<span><b>' + esc(p.id) + '</b> ' + esc(store.charts[p.chartId]?.title || p.chartId) + ' <span class="badge-mini">' + esc(p.density || store.board.density) + '</span></span>' +
                (panes.length > 1 ? '<button class="icon-btn" data-insp-close-pane="' + esc(p.id) + '">x</button>' : '') +
              '</div>'
          )
          .join("") +
      '</div>';
    qsa("[data-insp-close-pane]", body).forEach((btn) => {
      btn.onclick = () => mutatePaneAction({ action: "close", paneId: btn.dataset.inspClosePane });
    });
    return;
  }

  const edgeSel = STATE.selectedEdge;
  if (edgeSel && store.charts[edgeSel.chartId]) {
    const eChart = store.charts[edgeSel.chartId];
    const edge = (eChart.edges || []).find((ed) => ed.id === edgeSel.edgeId);
    if (edge) {
      const fromNode = eChart.nodes.find((n) => n.id === edge.from);
      const toNode = eChart.nodes.find((n) => n.id === edge.to);
      let eHtml =
        '<div class="card">' +
          '<div class="card-label">' + esc(eChart.title + " · edge / transition") + '</div>' +
          '<div style="font-size:15px;font-weight:700">' + esc(edge.label || edge.id) + '</div>' +
          (edge.seq !== undefined ? '<div><span class="badge-mini">message #' + edge.seq + '</span></div>' : '') +
          '<div><span class="badge-mini">' + esc(edge.style || "solid") + ' · ' + esc(edge.tone || "default") + '</span></div>' +
        '</div>' +
        '<div class="card">' +
          '<div class="card-label">Endpoints</div>' +
          '<div><b>From:</b> <button class="icon-btn" id="btn-edge-jump-from">' + esc(fromNode?.label || edge.from) + '</button></div>' +
          '<div><b>To:</b> <button class="icon-btn" id="btn-edge-jump-to">' + esc(toNode?.label || edge.to) + '</button></div>' +
          (edge.guard ? '<div><b>Guard:</b> <code>' + esc(edge.guard) + '</code></div>' : '') +
          (edge.action ? '<div><b>Action:</b> <code>' + esc(edge.action) + '</code></div>' : '') +
          (edge.notes ? '<div style="color:var(--muted)">' + esc(edge.notes) + '</div>' : '') +
        '</div>';
      const refs = (edge.sourceRefs?.length ? edge.sourceRefs : fromNode?.sourceRefs?.length ? fromNode.sourceRefs : toNode?.sourceRefs) || [];
      if (refs.length > 0) {
        eHtml += '<div id="insp-source-card" style="color:var(--muted)">Loading lines...</div>';
      }
      body.innerHTML = eHtml;
      const jumpFrom = qs("#btn-edge-jump-from", body);
      if (jumpFrom && fromNode) {
        jumpFrom.onclick = () => {
          STATE.selectedEdge = null;
          STATE.selected = { paneId: edgeSel.paneId, chartId: eChart.id, nodeId: fromNode.id };
          renderBoard();
          renderInspector();
        };
      }
      const jumpTo = qs("#btn-edge-jump-to", body);
      if (jumpTo && toNode) {
        jumpTo.onclick = () => {
          STATE.selectedEdge = null;
          STATE.selected = { paneId: edgeSel.paneId, chartId: eChart.id, nodeId: toNode.id };
          renderBoard();
          renderInspector();
        };
      }
      if (refs.length > 0) {
        const ref = refs[0];
        const snippet = await fetchSourceSnippet(ref);
        const srcCard = qs("#insp-source-card", body);
        if (srcCard && snippet) {
          srcCard.outerHTML = renderCodeWidget(ref.file, ref.startLine, ref.endLine, ref.sliceSha256, snippet.lines, snippet.docKind);
        }
      }
      return;
    }
  }
  const sel = STATE.selected;
  const chart = sel ? store.charts[sel.chartId] : store.charts[store.board?.panes?.[0]?.chartId];
  const node = sel && chart ? chart.nodes.find((n) => n.id === sel.nodeId) : chart?.nodes?.[0];
  if (!chart || !node) {
    body.innerHTML = '<div class="card"><div class="card-label">Selection</div><div>Select any node or edge in a pane to inspect details, guards, invariants, child charts, and hashed source lines.</div></div>';
    return;
  }

  const outEdges = chart.edges.filter((e) => e.from === node.id);
  const inEdges = chart.edges.filter((e) => e.to === node.id);
  const drift = getDriftForNode(chart.id, node.id);

  let html =
    '<div class="card">' +
      '<div class="card-label">' + esc(chart.title + " · " + node.kind) + '</div>' +
      '<div style="font-size:15px;font-weight:700">' + esc(node.label) + '</div>' +
      (node.summary ? '<div>' + esc(node.summary) + '</div>' : '') +
      (node.compactSummary ? '<div style="color:var(--muted)"><b>Compact:</b> ' + esc(node.compactSummary) + '</div>' : '') +
      '<div><span class="badge-mini ' + (drift === "clean" ? "clean" : "stale") + '">hash: ' + esc(drift) + '</span></div>' +
      (node.childChartId && store.charts[node.childChartId]
        ? '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
            '<button class="primary" id="btn-insp-drill">Drill into ' + esc(store.charts[node.childChartId].title) + '</button>' +
            '<button id="btn-insp-expand">Expand Inline</button>' +
          '</div>'
        : '') +
    '</div>';

  if (node.inputs?.length || node.outputs?.length || node.invariants?.length || node.effects?.length) {
    html += '<div class="card"><div class="card-label">Contract &amp; Effects</div>';
    if (node.inputs?.length) html += '<div><b>Inputs:</b></div><ul class="kv-list">' + node.inputs.map((x) => '<li>' + esc(x) + '</li>').join("") + '</ul>';
    if (node.outputs?.length) html += '<div><b>Outputs:</b></div><ul class="kv-list">' + node.outputs.map((x) => '<li>' + esc(x) + '</li>').join("") + '</ul>';
    if (node.invariants?.length) html += '<div><b>Invariants:</b></div><ul class="kv-list">' + node.invariants.map((x) => '<li>' + esc(x) + '</li>').join("") + '</ul>';
    if (node.effects?.length) html += '<div><b>Effects:</b></div><ul class="kv-list">' + node.effects.map((x) => '<li>' + esc(x) + '</li>').join("") + '</ul>';
    html += '</div>';
  }

  if (inEdges.length || outEdges.length) {
    html += '<div class="card"><div class="card-label">Transitions / Edges</div><ul class="kv-list">';
    for (const e of inEdges) html += '<li>&larr; <b>' + esc(e.from) + '</b> ' + esc(e.label || e.guard || "") + '</li>';
    for (const e of outEdges) html += '<li>&rarr; <b>' + esc(e.to) + '</b> ' + esc(e.label || e.guard || "") + '</li>';
    html += '</ul></div>';
  }

  if (node.sourceRefs?.length) {
    html += '<div id="insp-source-card" style="color:var(--muted)">Loading lines...</div>';
  }

  body.innerHTML = html;

  const drillBtn = qs("#btn-insp-drill", body);
  if (drillBtn && node.childChartId) {
    drillBtn.onclick = () => drillIntoChild(sel?.paneId || store.board.activePaneId, node.childChartId);
  }
  const expBtn = qs("#btn-insp-expand", body);
  if (expBtn && node.childChartId) {
    expBtn.onclick = () => mutatePaneAction({ action: "expand", paneId: sel?.paneId || store.board.activePaneId, nodeId: node.id });
  }

  if (node.sourceRefs?.length) {
    const ref = node.sourceRefs[0];
    const snippet = await fetchSourceSnippet(ref);
    const srcCard = qs("#insp-source-card", body);
    if (srcCard && snippet) {
      srcCard.outerHTML = renderCodeWidget(ref.file, ref.startLine, ref.endLine, ref.sliceSha256, snippet.lines, snippet.docKind);
    }
  }
}

function drillIntoChild(paneId, childChartId) {
  if (!STATE.store?.charts?.[childChartId]) return;
  const board = structuredClone(STATE.store.board);
  const target = board.panes.find((p) => p.id === paneId) || board.panes[0];
  if (!target) return;
  target.chartId = childChartId;
  target.selectedNodeId = undefined;
  board.activePaneId = target.id;
  STATE.cameras.delete(target.id);
  mutateBoard(board);
}

async function triggerRehash() {
  const res = await fetch("/api/rehash", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ autoRelocate: true }),
  });
  if (res.ok) await refreshAll();
}

async function triggerGenerateScenario() {
  const chartId =
    STATE.selected?.chartId ||
    STATE.store?.board?.panes?.find((p) => p.id === STATE.store?.board?.activePaneId)?.chartId ||
    STATE.store?.board?.panes?.[0]?.chartId ||
    STATE.store?.rootChartId ||
    Object.keys(STATE.store?.charts || {})[0];
  STATE.inspNote = "Generating walkthrough…";
  renderInspector();
  const res = await fetch("/api/scenario", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "generate", chartId }),
  });
  const data = await res.json();
  if (!res.ok) {
    STATE.inspNote = "Generate failed: " + (data.error || res.status);
    renderInspector();
    return;
  }
  if (data.playback) STATE.store.playback = data.playback;
  const sc = data.playback?.scenarioId ? STATE.store.scenarios?.[data.playback.scenarioId] : null;
  STATE.inspNote =
    "Generated scenario " + (data.playback?.scenarioId || "") + (sc ? " (" + sc.steps.length + " steps)" : "") + " — use the Play bar.";
  await refreshAll();
  renderInspector();
}

async function triggerVerify() {
  const chartId =
    STATE.selected?.chartId ||
    STATE.store?.board?.panes?.find((p) => p.id === STATE.store?.board?.activePaneId)?.chartId ||
    STATE.store?.board?.panes?.[0]?.chartId ||
    STATE.store?.rootChartId ||
    Object.keys(STATE.store?.charts || {})[0];
  STATE.inspNote = "Running TLC + Lean…";
  renderInspector();
  const res = await fetch("/api/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chartId }),
  });
  const data = await res.json();
  if (!res.ok) {
    STATE.inspNote = "Verify failed: " + (data.error || res.status);
    renderInspector();
    return;
  }
  const tla = data.tla || {};
  const lean = data.lean || {};
  const issues = data.structural?.issues || [];
  const lines = [
    (data.ok ? "PASS" : "FAIL") + " · structural " + (data.structural?.ok ? "ok" : issues.length + " issue(s)"),
    "TLC: " + (tla.ran ? (tla.ok ? "no error" : "violation") : "skipped") +
      " · Lean: " + (lean.ran ? (lean.ok ? "proved" : "errors") : "skipped"),
    ...issues.slice(0, 4).map((i) => "! " + i),
  ];
  if (tla.ran && !tla.ok) lines.push((tla.output || "").split(String.fromCharCode(10)).slice(-3).join(" "));
  if (lean.ran && !lean.ok) lines.push((lean.output || "").split(String.fromCharCode(10)).slice(-3).join(" "));
  STATE.inspNote = lines.join(String.fromCharCode(10));
  renderInspector();
}

function renderAll() {
  applySidebarWidths();
  renderTopbar();
  renderPlayBar();
  renderTreeSidebar();
  renderBoard();
  renderInspector();
}

async function refreshAll() {
  const storeRes = await fetch("/api/store");
  STATE.store = await storeRes.json();
  STATE.sourceCache.clear();
  renderAll();
  fetch("/api/status")
    .then((r) => (r.ok ? r.json() : null))
    .then((status) => {
      if (status) {
        STATE.status = status;
        renderTopbar();
        renderTreeSidebar();
        renderBoard();
        renderInspector();
      }
    })
    .catch(() => {});
}
function bindSplitter(splitterEl, side) {
  if (!splitterEl) return;
  let drag = null;
  const onMove = (ev) => {
    if (!drag) return;
    const dx = ev.clientX - drag.x;
    if (side === "left") {
      const w = Math.min(680, Math.max(180, drag.w + dx));
      qs("#sidebar").style.width = w + "px";
      STATE.store.board.sidebarWidth = w;
    } else {
      const w = Math.min(720, Math.max(220, drag.w - dx));
      qs("#inspector").style.width = w + "px";
      STATE.store.board.inspectorWidth = w;
    }
  };
  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    splitterEl.classList.remove("dragging");
    if (drag) {
      for (const p of STATE.store?.board?.panes || []) STATE.cameras.delete(p.id);
      fetch("/api/layout", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sidebarWidth: STATE.store?.board?.sidebarWidth,
          inspectorWidth: STATE.store?.board?.inspectorWidth,
        }),
      }).then(() => renderBoard()).catch(() => {});
      drag = null;
    }
  };
  const start = (ev) => {
    ev.preventDefault();
    const targetEl = side === "left" ? qs("#sidebar") : qs("#inspector");
    drag = { x: ev.clientX, w: targetEl.getBoundingClientRect().width };
    splitterEl.classList.add("dragging");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };
  splitterEl.onpointerdown = start;
  splitterEl.onmousedown = (ev) => { if (!drag) start(ev); };
}

function bindGlobalEvents() {
  bindSplitter(qs("#splitter-left"), "left");
  bindSplitter(qs("#splitter-right"), "right");

  qs("#btn-toggle-sidebar").onclick = () => {
    qs("#sidebar").classList.toggle("collapsed");
    applySidebarWidths();
  };
  qs("#btn-toggle-inspector").onclick = () => {
    qs("#inspector").classList.toggle("collapsed");
    applySidebarWidths();
  };
  qs("#btn-toggle-playbar").onclick = () => {
    STATE.playBarOpen = !STATE.playBarOpen;
    renderPlayBar();
    if (STATE.playBarOpen) {
      STATE.inspectorTab = "steps";
      qsa(".inspector-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === "steps"));
      qs("#inspector")?.classList.remove("collapsed");
      applySidebarWidths();
      renderInspector();
    }
  };
  qs("#sel-scenario").onchange = (ev) => {
    if (ev.target.value) mutateScenarioAction({ action: "load", scenarioId: ev.target.value, stepIndex: 0 });
  };
  qs("#btn-play-prev").onclick = () => mutateScenarioAction({ action: "prev" });
  qs("#btn-play-next").onclick = () => mutateScenarioAction({ action: "next" });
  qs("#btn-play-reset").onclick = () => {
    STATE.followedStepKey = null;
    const paneId = STATE.store?.board?.activePaneId || STATE.store?.board?.panes?.[0]?.id;
    if (paneId) STATE.cameras.delete(paneId);
    mutateScenarioAction({ action: "reset" });
  };
  qs("#btn-play-follow").onclick = () => {
    const cur = Boolean(STATE.store?.playback?.autoNavigate !== false);
    STATE.followedStepKey = null;
    mutateScenarioAction({ action: "step", stepIndex: STATE.store?.playback?.stepIndex ?? 0, autoNavigate: !cur });
  };
  qs("#btn-play-toggle").onclick = () => {
    const playing = Boolean(STATE.store?.playback?.playing);
    if (!playing) {
      STATE.inspectorTab = "steps";
      qsa(".inspector-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === "steps"));
      qs("#inspector")?.classList.remove("collapsed");
      applySidebarWidths();
      renderInspector();
    }
    mutateScenarioAction({ action: playing ? "pause" : "play" });
  };
  qs("#btn-rehash").onclick = triggerRehash;
  qs("#btn-theme").onclick = () => {
    STATE.theme = STATE.theme === "light" ? "dark" : "light";
    if (STATE.theme === "dark") {
      document.documentElement.setAttribute("data-theme", "dark");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
  };
  qs("#tree-search").oninput = (ev) => {
    STATE.search = ev.target.value;
    renderTreeSidebar();
  };
  qs("#sel-layout").onchange = (ev) => {
    const board = structuredClone(STATE.store.board);
    board.layout = ev.target.value;
    mutateBoard(board);
  };
  qs("#btn-density-global").onclick = () => {
    const board = structuredClone(STATE.store.board);
    board.density = board.density === "detailed" ? "compact" : "detailed";
    for (const p of board.panes) p.density = board.density;
    STATE.cameras.clear();
    mutateBoard(board);
  };
  qs("#btn-add-pane").onclick = () => {
    const allIds = Object.keys(STATE.store.charts || {});
    if (allIds.length === 0) return;
    const openIds = new Set((STATE.store.board?.panes || []).map((p) => p.chartId));
    const nextChartId = allIds.find((id) => !openIds.has(id)) || allIds[0];
    mutatePaneAction({ action: "split", direction: "right", chartId: nextChartId });
  };

  qsa(".inspector-tab").forEach((btn) => {
    btn.onclick = () => {
      qsa(".inspector-tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      STATE.inspectorTab = btn.dataset.tab;
      renderInspector();
    };
  });

  qs("#tree-list").onclick = (ev) => {
    const btn = ev.target.closest("[data-action]");
    const item = ev.target.closest(".tree-item");
    if (!item) return;
    const chartId = (btn?.dataset?.chartId) || item.dataset.chartId;
    if (btn?.dataset?.action === "add-pane") {
      mutatePaneAction({ action: "split", direction: "right", chartId });
      return;
    }
    mutatePaneAction({ action: "open", chartId });
  };

  document.addEventListener("keydown", (ev) => {
    if (ev.target.closest("input, select, textarea")) return;
    const board = STATE.store?.board;
    const paneId = board?.activePaneId || board?.panes?.[0]?.id;
    if (!paneId) return;
    const stage = qs('.stage[data-pane-id="' + paneId + '"]');
    if (!stage) return;
    if (ev.key === "+" || ev.key === "=") {
      ev.preventDefault();
      zoomPaneAt(paneId, stage, 1.25);
    } else if (ev.key === "-" || ev.key === "_") {
      ev.preventDefault();
      zoomPaneAt(paneId, stage, 0.8);
    } else if (ev.key === "0") {
      ev.preventDefault();
      const pane = (board.panes || []).find((p) => p.id === paneId);
      const chart = pane && STATE.store.charts[pane.chartId];
      if (chart) {
        fitCameraToStage(paneId, stage, computeChartLayout(chart, pane.density || board.density || "detailed", pane).bounds);
      }
    }
  });

  const boardEl = qs("#board-container");
  boardEl.onchange = (ev) => {
    const sel = ev.target.closest(".pane-chart-sel");
    if (!sel) return;
    const paneId = sel.dataset.paneId;
    STATE.cameras.delete(paneId);
    mutatePaneAction({ action: "open", paneId, chartId: sel.value });
  };

  boardEl.onclick = (ev) => {
    const actBtn = ev.target.closest("[data-pane-action]");
    if (actBtn) {
      const paneId = actBtn.dataset.paneId;
      const action = actBtn.dataset.paneAction;
      const board = structuredClone(STATE.store.board);
      const idx = board.panes.findIndex((p) => p.id === paneId);
      if (idx < 0) return;

      if (action === "nav") {
        STATE.cameras.delete(paneId);
        mutatePaneAction({ action: "open", paneId, chartId: actBtn.dataset.chartId });
      } else if (action === "density") {
        STATE.cameras.delete(paneId);
        mutatePaneAction({ action: "density", paneId });
      } else if (action === "zoom") {
        STATE.cameras.delete(paneId);
        mutatePaneAction({ action: "zoom", paneId, mode: "toggle" });
      } else if (action === "zoom-in" || action === "zoom-out" || action === "zoom-reset") {
        const stage = qs('.stage[data-pane-id="' + paneId + '"]', boardEl);
        if (stage) {
          if (action === "zoom-reset") {
            const chart = STATE.store.charts[board.panes[idx].chartId];
            const d = board.panes[idx].density || board.density || "detailed";
            if (chart) fitCameraToStage(paneId, stage, computeChartLayout(chart, d, board.panes[idx]).bounds);
          } else {
            zoomPaneAt(paneId, stage, action === "zoom-in" ? 1.25 : 0.8);
          }
        }
      } else if (action === "fit") {
        const chart = STATE.store.charts[board.panes[idx].chartId];
        const stage = qs('.stage[data-pane-id="' + paneId + '"]', boardEl);
        if (chart && stage) {
          const d = board.panes[idx].density || board.density || "detailed";
          fitCameraToStage(paneId, stage, computeChartLayout(chart, d, board.panes[idx]).bounds);
        }
      } else if (action === "reset-pos") {
        const chart = STATE.store.charts[board.panes[idx].chartId];
        if (chart) {
          for (const n of chart.nodes || []) {
            delete n.x;
            delete n.y;
          }
          STATE.cameras.delete(paneId);
          fetch("/api/positions", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ chartId: chart.id, reset: true }),
          }).then(() => renderAll());
        }
      } else if (action === "move-left" && idx > 0) {
        mutatePaneAction({ action: "swap", paneId, direction: "left" });
      } else if (action === "move-right" && idx < board.panes.length - 1) {
        mutatePaneAction({ action: "swap", paneId, direction: "right" });
      } else if (action === "close" && board.panes.length > 1) {
        mutatePaneAction({ action: "close", paneId });
      }
      return;
    }

    const expChip = ev.target.closest(".node-expand-wrap");
    if (expChip) {
      const ng = expChip.closest(".node-group");
      if (ng) {
        STATE.cameras.delete(ng.dataset.paneId);
        mutatePaneAction({ action: "expand", paneId: ng.dataset.paneId, nodeId: ng.dataset.nodeId });
        return;
      }
    }

    const drillChip = ev.target.closest(".node-chip-wrap");
    if (drillChip) {
      const ng = drillChip.closest(".node-group");
      const ch = STATE.store?.charts?.[ng?.dataset?.chartId];
      const nd = ch?.nodes?.find((n) => n.id === ng?.dataset?.nodeId);
      if (nd?.childChartId && STATE.store?.charts?.[nd.childChartId]) {
        drillIntoChild(ng.dataset.paneId, nd.childChartId);
        return;
      }
    }

    const edgeGroup = ev.target.closest(".edge-group");
    if (edgeGroup) {
      const paneId = edgeGroup.dataset.paneId;
      const chartId = edgeGroup.dataset.chartId;
      const edgeId = edgeGroup.dataset.edgeId;
      STATE.selected = null;
      STATE.selectedEdge = { paneId, chartId, edgeId };
      STATE.store.board.activePaneId = paneId;
      STATE.inspectorTab = "details";
      qsa(".inspector-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === "details"));
      qsa(".node-group.selected", boardEl).forEach((el) => el.classList.remove("selected"));
      qsa(".edge-group.selected", boardEl).forEach((el) => el.classList.remove("selected"));
      edgeGroup.classList.add("selected");
      qsa(".pane", boardEl).forEach((el) => el.classList.toggle("active", el.dataset.paneId === paneId));
      renderBoard();
      renderInspector();
      return;
    }

    const nodeGroup = ev.target.closest(".node-group");
    if (nodeGroup) {
      if (STATE.justDraggedNodeUntil && Date.now() < STATE.justDraggedNodeUntil) return;
      const paneId = nodeGroup.dataset.paneId;
      const chartId = nodeGroup.dataset.chartId;
      const nodeId = nodeGroup.dataset.nodeId;
      const prevSelected = STATE.selected;
      STATE.selectedEdge = null;
      STATE.selected = { paneId, chartId, nodeId };
      STATE.store.board.activePaneId = paneId;
      STATE.inspectorTab = "details";
      qsa(".inspector-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === "details"));
      qsa(".edge-group.selected", boardEl).forEach((el) => el.classList.remove("selected"));
      qsa(".node-group.selected", boardEl).forEach((el) => el.classList.remove("selected"));
      nodeGroup.classList.add("selected");
      qsa(".pane", boardEl).forEach((el) => el.classList.toggle("active", el.dataset.paneId === paneId));
      if (prevSelected?.paneId === paneId && prevSelected?.nodeId === nodeId && ev.detail >= 2) {
        const ch = STATE.store?.charts?.[chartId];
        const nd = ch?.nodes?.find((n) => n.id === nodeId);
        if (nd?.childChartId && STATE.store?.charts?.[nd.childChartId]) {
          drillIntoChild(paneId, nd.childChartId);
          return;
        }
      }
      renderInspector();
      return;
    }
    const paneEl = ev.target.closest(".pane");
    if (paneEl && STATE.store?.board && STATE.store.board.activePaneId !== paneEl.dataset.paneId) {
      STATE.store.board.activePaneId = paneEl.dataset.paneId;
      qsa(".pane", boardEl).forEach((el) => el.classList.toggle("active", el.dataset.paneId === paneEl.dataset.paneId));
    }
  };

  boardEl.ondblclick = (ev) => {
    if (ev.target.closest(".node-expand-wrap, .node-chip-wrap")) return;
    const nodeGroup = ev.target.closest(".node-group");
    if (!nodeGroup) return;
    const chart = STATE.store?.charts?.[nodeGroup.dataset.chartId];
    const node = chart?.nodes?.find((n) => n.id === nodeGroup.dataset.nodeId);
    if (node?.childChartId && STATE.store?.charts?.[node.childChartId]) {
      drillIntoChild(nodeGroup.dataset.paneId, node.childChartId);
    }
  };
}

function connectSse() {
  const es = new EventSource("/api/events");
  const pill = qs("#pill-sse");
  es.onopen = () => { pill.textContent = "SSE live"; pill.className = "pill live"; };
  es.onerror = () => { pill.textContent = "SSE reconnecting"; pill.className = "pill stale"; };
  es.addEventListener("store_updated", () => {
    // Keep camera/zoom: node positions and step highlighting must not refit the graph.
    refreshAll();
  });
  es.addEventListener("board_updated", () => {
    refreshAll();
  });
  es.addEventListener("playback_updated", () => {
    refreshAll();
  });
}

bindGlobalEvents();
refreshAll().then(connectSse);
</script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// HTTP + SSE Server
// ---------------------------------------------------------------------------

export interface ViewerServerHandle {
  server: Server;
  url: string;
  port: number;
  close: () => Promise<void>;
  broadcast: (event: string, data: unknown) => void;
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(raw);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

export async function startViewerServer(opts: {
  storePath: string;
  projectRoot: string;
  port?: number;
  host?: string;
}): Promise<ViewerServerHandle> {
  const storePath = resolve(opts.storePath);
  const projectRoot = resolve(opts.projectRoot);
  const host = opts.host ?? "127.0.0.1";
  const sseClients = new Set<ServerResponse>();
  let storeWatcher: FSWatcher | null = null;
  let internalWriteLock = false;
  let lastInternalWriteAt = 0;
  const beginInternalWrite = (): void => {
    lastInternalWriteAt = Date.now();
    internalWriteLock = true;
  };
  const endInternalWrite = (): void => {
    lastInternalWriteAt = Date.now();
    internalWriteLock = false;
  };

  const broadcast = (event: string, data: unknown): void => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(msg);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  if (!existsSync(storePath)) {
    const initial = createEmptyStore(projectRoot);
    await saveStore(storePath, initial);
  }

  const server = createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
      const pathname = reqUrl.pathname;

      if (req.method === "GET" && pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(renderViewerHtml());
        return;
      }

      if (req.method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, { ok: true, storePath, projectRoot });
        return;
      }

      if (req.method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.write(`event: ready\ndata: {"ok":true}\n\n`);
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      if (req.method === "GET" && pathname === "/api/store") {
        const store = await loadStore(storePath, projectRoot);
        ensureDefaultBoard(store);
        sendJson(res, 200, store);
        return;
      }

      if (req.method === "GET" && pathname === "/api/status") {
        const store = await loadStore(storePath, projectRoot);
        const status = await inspectStoreStatus(store);
        sendJson(res, 200, status);
        return;
      }

      if (req.method === "GET" && pathname === "/api/source") {
        const fileParam = reqUrl.searchParams.get("file") ?? "";
        const start = Number.parseInt(reqUrl.searchParams.get("start") ?? "1", 10);
        const end = Number.parseInt(reqUrl.searchParams.get("end") ?? "40", 10);
        const { rel, abs } = resolveSafeProjectPath(projectRoot, fileParam, { allowExternalDoc: isDocumentPath(fileParam) });
        const doc = await readDocumentNormalized(abs);
        if (!doc) {
          throw new Error(`Unable to read source or document: ${fileParam}`);
        }
        const allLines = doc.lines;
        const from = Math.max(1, Number.isFinite(start) ? start : 1);
        const to = Math.min(allLines.length, Number.isFinite(end) ? end : from + 40);
        const lines = [];
        for (let ln = from; ln <= to; ln += 1) {
          lines.push({ line: ln, text: allLines[ln - 1] ?? "" });
        }
        sendJson(res, 200, { file: rel, startLine: from, endLine: to, lines, docKind: doc.docKind });
        return;
      }
      if (req.method === "POST" && pathname === "/api/verify") {
        const body = await readJsonBody(req);
        const store = await loadStore(storePath, projectRoot);
        const chartId =
          isRecord(body) && typeof body.chartId === "string"
            ? body.chartId
            : store.rootChartId ?? Object.keys(store.charts)[0];
        const chart = chartId ? store.charts[chartId] : undefined;
        if (!chart) throw new Error(`Chart "${chartId ?? ""}" not found`);
        const result = await runFormalVerification(chart, { outDir: join(dirname(storePath), "verify") });
        const ok = result.structural.ok && (!result.tla.ran || result.tla.ok) && (!result.lean.ran || result.lean.ok);
        sendJson(res, 200, { ok, ...result });
        return;
      }
      if (req.method === "PUT" && pathname === "/api/board") {
        const body = await readJsonBody(req);
        const nextBoard = parseWorkspaceBoard(body);
        const store = await loadStore(storePath, projectRoot);
        store.board = nextBoard;
        ensureDefaultBoard(store);
        beginInternalWrite();
        await saveStore(storePath, store);
        endInternalWrite();
        broadcast("board_updated", { board: store.board });
        sendJson(res, 200, { ok: true, board: store.board });
        return;
      }

      if (req.method === "PUT" && pathname === "/api/positions") {
        const body = await readJsonBody(req);
        if (!isRecord(body)) throw new Error("Invalid positions payload");
        const chartId = asNonEmptyString(body.chartId, "positions.chartId");
        const store = await loadStore(storePath, projectRoot);
        const chart = store.charts[chartId];
        if (!chart) throw new Error(`Chart "${chartId}" not found`);
        if (body.reset === true) {
          for (const n of chart.nodes) {
            delete n.x;
            delete n.y;
          }
        } else if (isRecord(body.positions)) {
          for (const n of chart.nodes) {
            const p = body.positions[n.id];
            if (isRecord(p) && typeof p.x === "number" && Number.isFinite(p.x) && typeof p.y === "number" && Number.isFinite(p.y)) {
              n.x = Math.round(p.x);
              n.y = Math.round(p.y);
            }
          }
        }
        beginInternalWrite();
        await saveStore(storePath, store);
        endInternalWrite();
        sendJson(res, 200, { ok: true, chartId });
        return;
      }

      if (req.method === "POST" && pathname === "/api/rehash") {
        const raw = await readJsonBody(req).catch(() => ({}));
        const autoRelocate = isRecord(raw) && typeof raw.autoRelocate === "boolean" ? raw.autoRelocate : true;
        const store = await loadStore(storePath, projectRoot);
        const summary = await stampStoreHashes(store, { autoRelocate });
        beginInternalWrite();
        await saveStore(storePath, store);
        endInternalWrite();
        broadcast("store_updated", { reason: "rehash", ...summary });
        sendJson(res, 200, { ok: true, ...summary });
        return;
      }
      if (req.method === "PUT" && pathname === "/api/layout") {
        const body = await readJsonBody(req);
        if (!isRecord(body)) throw new Error("Invalid layout payload");
        const store = await loadStore(storePath, projectRoot);
        ensureDefaultBoard(store);
        if (typeof body.sidebarWidth === "number" && Number.isFinite(body.sidebarWidth)) {
          store.board.sidebarWidth = Math.min(680, Math.max(180, Math.round(body.sidebarWidth)));
        }
        if (typeof body.inspectorWidth === "number" && Number.isFinite(body.inspectorWidth)) {
          store.board.inspectorWidth = Math.min(720, Math.max(220, Math.round(body.inspectorWidth)));
        }
        beginInternalWrite();
        await saveStore(storePath, store);
        endInternalWrite();
        broadcast("board_updated", { board: store.board });
        sendJson(res, 200, { ok: true, board: store.board });
        return;
      }
      if (req.method === "POST" && pathname === "/api/pane") {
        const body = await readJsonBody(req);
        const store = await loadStore(storePath, projectRoot);
        const result = applyPaneAction(store, body);
        beginInternalWrite();
        await saveStore(storePath, store);
        endInternalWrite();
        broadcast("board_updated", { board: result.board });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (req.method === "POST" && pathname === "/api/scenario") {
        const body = await readJsonBody(req);
        const store = await loadStore(storePath, projectRoot);
        const result = applyScenarioAction(store, body);
        beginInternalWrite();
        await saveStore(storePath, store);
        endInternalWrite();
        broadcast("playback_updated", { playback: result.playback, board: result.board });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      endInternalWrite();
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { error: message });
    }
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(opts.port ?? 0, host, () => resolveListen());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : opts.port ?? 0;
  const url = `http://${host}:${actualPort}`;

  const discoveryPath = serverDiscoveryPath(storePath);
  await mkdir(dirname(discoveryPath), { recursive: true });
  await writeFile(
    discoveryPath,
    JSON.stringify({ pid: process.pid, url, port: actualPort, storePath, startedAt: new Date().toISOString() }, null, 2),
    "utf8",
  );

  // Watch store directory for external agent CLI updates
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  storeWatcher = watch(dirname(storePath), (_eventType, filename) => {
    if (internalWriteLock) return;
    // Debounced fs.watch events land after our own save finished; ignore that window too.
    if (Date.now() - lastInternalWriteAt < 1500) return;
    if (filename && filename !== relative(dirname(storePath), storePath)) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      if (Date.now() - lastInternalWriteAt < 1500) return;
      broadcast("store_updated", { reason: "external_store_edit" });
    }, 120);
  });

  return {
    server,
    url,
    port: actualPort,
    broadcast,
    close: async () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      storeWatcher?.close();
      for (const c of sseClients) c.end();
      sseClients.clear();
      try {
        rmSync(discoveryPath, { force: true });
      } catch {
        // ignore
      }
      await new Promise<void>((resClose) => server.close(() => resClose()));
    },
  };
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------

interface ParsedCli {
  cmd: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseCliArgs(argv: string[]): ParsedCli {
  const [cmd = "help", ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 2) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = rest[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { cmd, positional, flags };
}

async function readPayloadJson(flags: Record<string, string | boolean>): Promise<unknown> {
  if (typeof flags.file === "string") {
    return JSON.parse(await readFile(resolve(flags.file), "utf8"));
  }
  if (typeof flags.json === "string") {
    return JSON.parse(flags.json);
  }
  const stdinText = await new Promise<string>((resolveStdin) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolveStdin(data));
  });
  if (!stdinText.trim()) {
    throw new Error("Expected JSON input via --file <path>, --json '<json>', or stdin");
  }
  return JSON.parse(stdinText);
}

function printHelp(): void {
  process.stdout.write(`state-art — Hierarchical Flowchart/Statechart Store, Hash Sync & Multi-Pane Viewer

Usage:
  bun state-art.ts <command> [options]

Commands:
  init       Initialize empty store JSON (--store .state-art/store.json --root .)
  upsert     Upsert ChartDocument(s) & auto-stamp SHA-256 hashes (--file / --json / stdin)
             kind: flowchart | statechart | system | sequence (sequence: nodes = participants, edges = ordered messages)
  patch      Incrementally update specific nodes/edges/meta on one chart (--file / --json / stdin)
  delete     Delete a chart by ID (and unlink parent childChartId references)
  status     Verify all sourceRefs hashes against disk (clean / shifted / modified / missing)
  rehash     Recompute hashes (--auto-relocate heals shifted line numbers automatically)
  board      Set multi-pane side-by-side layout & exact chart ordering (--panes a:compact,b:detailed --layout columns|rows|grid|focus)
  list       Print compact hierarchy summary of stored charts
  get        Print JSON for one chart (--chart <id>) or entire store
  pane       Herdr-style live pane control: list|current|open|split|focus|swap|resize|zoom|density|select|expand|close
  scenario   Upsert, generate, load, play, pause, step (next/prev/reset) walkthrough traces
  verify     Generate + run TLA+/TLC model check and Lean 4 proofs for a chart (--chart <id> | --all)
  serve      Launch interactive HTTP + SSE viewer (--port 4318 --host 127.0.0.1)

Common flags:
  --store <path>   Store JSON path (default: .state-art/store.json)
  --root <path>    Project root for sourceRefs (default: .)
`);
}

export async function runCli(argv: string[]): Promise<number> {
  const { cmd, positional, flags } = parseCliArgs(argv);
  if (cmd === "help" || cmd === "--help" || cmd === "-h" || flags.help) {
    printHelp();
    return 0;
  }

  const projectRoot = resolve(typeof flags.root === "string" ? flags.root : ".");
  const storePath = resolve(
    projectRoot,
    typeof flags.store === "string" ? flags.store : ".state-art/store.json",
  );

  if (cmd === "init") {
    const store = existsSync(storePath) ? await loadStore(storePath, projectRoot) : createEmptyStore(projectRoot);
    await saveStore(storePath, store);
    process.stdout.write(JSON.stringify({ ok: true, storePath, projectRoot: store.projectRoot }) + "\n");
    return 0;
  }

  if (cmd === "upsert") {
    const payload = await readPayloadJson(flags);
    const store = await loadStore(storePath, projectRoot);
    const touchedIds = new Set<string>();

    const items: unknown[] = isRecord(payload) && Array.isArray(payload.charts)
      ? payload.charts
      : Array.isArray(payload)
        ? payload
        : [payload];

    for (let i = 0; i < items.length; i += 1) {
      const chart = parseChartDocument(items[i], store.projectRoot, `charts[${i}]`);
      store.charts[chart.id] = chart;
      touchedIds.add(chart.id);
    }
    if (isRecord(payload) && typeof payload.rootChartId === "string") {
      store.rootChartId = payload.rootChartId;
    }
    if (isRecord(payload) && payload.board !== undefined) {
      store.board = parseWorkspaceBoard(payload.board);
    }
    if (isRecord(payload) && isRecord(payload.scenarios)) {
      for (const [k, v] of Object.entries(payload.scenarios)) {
        const sc = parseScenarioDocument(v, `scenarios.${k}`);
        store.scenarios[sc.id] = sc;
      }
    } else if (isRecord(payload) && Array.isArray(payload.scenarios)) {
      for (let i = 0; i < payload.scenarios.length; i += 1) {
        const sc = parseScenarioDocument(payload.scenarios[i], `scenarios[${i}]`);
        store.scenarios[sc.id] = sc;
      }
    }
    if (isRecord(payload) && payload.playback !== undefined) {
      store.playback = parsePlaybackState(payload.playback);
    }

    ensureDefaultBoard(store);
    const hashStats = await stampStoreHashes(store, { targetChartIds: touchedIds });
    await saveStore(storePath, store);
    process.stdout.write(JSON.stringify({ ok: true, upserted: [...touchedIds], ...hashStats }) + "\n");
    return 0;
  }

  if (cmd === "patch") {
    const payload = await readPayloadJson(flags);
    const store = await loadStore(storePath, projectRoot);
    const patched = applyPatchToStore(store, payload);
    const hashStats = await stampStoreHashes(store, { targetChartIds: new Set([patched.id]) });
    await saveStore(storePath, store);
    process.stdout.write(JSON.stringify({ ok: true, chartId: patched.id, ...hashStats }) + "\n");
    return 0;
  }

  if (cmd === "delete") {
    const targetId = typeof flags.chart === "string" ? flags.chart : positional[0];
    if (!targetId) throw new Error("delete requires <chartId> or --chart <chartId>");
    const store = await loadStore(storePath, projectRoot);
    if (!store.charts[targetId]) throw new Error(`Chart "${targetId}" not found`);
    delete store.charts[targetId];
    for (const c of Object.values(store.charts)) {
      for (const n of c.nodes) {
        if (n.childChartId === targetId) delete n.childChartId;
      }
      if (c.parentChartId === targetId) delete c.parentChartId;
    }
    if (store.rootChartId === targetId) delete store.rootChartId;
    ensureDefaultBoard(store);
    await saveStore(storePath, store);
    process.stdout.write(JSON.stringify({ ok: true, deleted: targetId }) + "\n");
    return 0;
  }

  if (cmd === "status") {
    const store = await loadStore(storePath, projectRoot);
    const report = await inspectStoreStatus(store);
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    return 0;
  }

  if (cmd === "rehash") {
    const store = await loadStore(storePath, projectRoot);
    const autoRelocate = Boolean(flags["auto-relocate"] ?? true);
    const targetChartIds = typeof flags.chart === "string" ? new Set([flags.chart]) : undefined;
    const stats = await stampStoreHashes(store, { autoRelocate, targetChartIds });
    await saveStore(storePath, store);
    process.stdout.write(JSON.stringify({ ok: true, ...stats }) + "\n");
    return 0;
  }

  if (cmd === "list") {
    const store = await loadStore(storePath, projectRoot);
    const status = await inspectStoreStatus(store);
    const staleSet = new Set(status.staleChartIds);
    const rows = Object.values(store.charts).map((c) => ({
      id: c.id,
      title: c.title,
      kind: c.kind,
      scope: c.scope,
      parentChartId: c.parentChartId ?? null,
      nodes: c.nodes.length,
      edges: c.edges.length,
      stale: staleSet.has(c.id),
    }));
    process.stdout.write(JSON.stringify({ rootChartId: store.rootChartId ?? null, board: store.board, charts: rows }, null, 2) + "\n");
    return 0;
  }

  if (cmd === "get") {
    const store = await loadStore(storePath, projectRoot);
    const chartId = typeof flags.chart === "string" ? flags.chart : positional[0];
    if (chartId) {
      const c = store.charts[chartId];
      if (!c) throw new Error(`Chart "${chartId}" not found`);
      process.stdout.write(JSON.stringify(c, null, 2) + "\n");
    } else {
      process.stdout.write(JSON.stringify(store, null, 2) + "\n");
    }
    return 0;
  }

  if (cmd === "board") {
    const store = await loadStore(storePath, projectRoot);
    const panesRaw = typeof flags.panes === "string" ? flags.panes : positional[0];
    if (!panesRaw) {
      throw new Error("board requires --panes <id1[:compact|detailed],id2[:compact|detailed],...>");
    }
    const panes = parsePanesArg(panesRaw);
    const layout = typeof flags.layout === "string" ? asEnum(flags.layout, BOARD_LAYOUTS, undefined, "--layout") : undefined;
    const density = typeof flags.density === "string" ? asEnum(flags.density, DENSITIES, undefined, "--density") : undefined;
    const columns = typeof flags.cols === "string" ? Number.parseInt(flags.cols, 10) : undefined;
    const board = applyBoardSpec(store, { panes, layout, density, columns });
    await saveStore(storePath, store);

    const running = await readRunningServer(storePath);
    if (running) {
      await fetch(`${running.url}/api/board`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(board),
      });
      process.stdout.write(JSON.stringify({ ok: true, syncedToServer: running.url, board }) + "\n");
      return 0;
    }

    if (flags.serve) {
      const port = typeof flags.port === "string" ? Number.parseInt(flags.port, 10) : 4318;
      const host = typeof flags.host === "string" ? flags.host : "127.0.0.1";
      const srv = await startViewerServer({ storePath, projectRoot: store.projectRoot, port, host });
      process.stdout.write(JSON.stringify({ ok: true, url: srv.url, storePath, board }) + "\n");
      await new Promise<void>(() => {});
    }

    process.stdout.write(JSON.stringify({ ok: true, board }) + "\n");
    return 0;
  }
  if (cmd === "pane") {
    const sub = positional[0] ?? "list";
    const store = await loadStore(storePath, projectRoot);
    ensureDefaultBoard(store);

    if (sub === "list") {
      process.stdout.write(JSON.stringify({ ok: true, activePaneId: store.board.activePaneId, panes: store.board.panes }, null, 2) + "\n");
      return 0;
    }
    if (sub === "current") {
      const cur = store.board.panes.find((p) => p.id === store.board.activePaneId) ?? store.board.panes[0] ?? null;
      process.stdout.write(JSON.stringify({ ok: true, activePaneId: store.board.activePaneId ?? null, pane: cur }, null, 2) + "\n");
      return 0;
    }

    const payload: Record<string, unknown> = {
      action: sub,
      paneId: typeof flags.pane === "string" ? flags.pane : sub === "open" || sub === "split" || sub === "expand" ? undefined : positional[1],
      chartId: typeof flags.chart === "string" ? flags.chart : sub === "open" || sub === "split" ? positional[1] : undefined,
      direction: typeof flags.dir === "string" ? flags.dir : typeof flags.direction === "string" ? flags.direction : undefined,
      density: typeof flags.density === "string" ? flags.density : undefined,
      mode: typeof flags.mode === "string" ? flags.mode : undefined,
      nodeId: typeof flags.node === "string" ? flags.node : sub === "expand" ? positional[1] : undefined,
      edgeId: typeof flags.edge === "string" ? flags.edge : undefined,
      targetPaneId: typeof flags.target === "string" ? flags.target : undefined,
      amount: typeof flags.amount === "string" ? Number.parseFloat(flags.amount) : undefined,
      ratio: typeof flags.ratio === "string" ? Number.parseFloat(flags.ratio) : undefined,
    };
    if ((sub === "focus" || sub === "swap") && typeof flags.dir === "string" && typeof flags.pane !== "string") {
      payload.paneId = undefined;
    }
    if (sub === "select" && typeof flags.pane !== "string") {
      payload.paneId = undefined;
    }
    const res = applyPaneAction(store, payload);
    await saveStore(storePath, store);
    const running = await readRunningServer(storePath);
    if (running) {
      const syncRes = await fetch(`${running.url}/api/pane`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!syncRes.ok) {
        throw new Error(`Failed syncing pane action to ${running.url}: ${await syncRes.text()}`);
      }
    }
    process.stdout.write(JSON.stringify({ ok: true, syncedToServer: running?.url ?? null, ...res }) + "\n");
    return 0;
  }

  if (cmd === "scenario") {
    const sub = positional[0] ?? "list";
    const store = await loadStore(storePath, projectRoot);
    if (sub === "list") {
      process.stdout.write(JSON.stringify({ ok: true, playback: store.playback ?? null, scenarios: Object.values(store.scenarios) }, null, 2) + "\n");
      return 0;
    }
    if (sub === "generate") {
      const requested = typeof flags.chart === "string" ? flags.chart : positional[1];
      const all = Boolean(flags.all);
      const targets = all
        ? Object.keys(store.charts)
        : [requested ?? store.rootChartId ?? Object.keys(store.charts)[0]].filter((x): x is string => Boolean(x));
      if (targets.length === 0) throw new Error("No charts available to generate a scenario for");
      const generated: Array<{ id: string; chartId: string; steps: number }> = [];
      for (const cid of targets) {
        const chart = store.charts[cid];
        if (!chart) throw new Error(`Chart "${cid}" not found`);
        const scenario = generateScenarioForChart(chart, {
          id: typeof flags.id === "string" ? flags.id : undefined,
          title: typeof flags.title === "string" ? flags.title : undefined,
          speedMs: typeof flags.speed === "string" ? Number.parseInt(flags.speed, 10) : undefined,
          maxSteps: typeof flags.steps === "string" ? Number.parseInt(flags.steps, 10) : undefined,
        });
        store.scenarios[scenario.id] = scenario;
        generated.push({ id: scenario.id, chartId: cid, steps: scenario.steps.length });
      }
      ensureDefaultBoard(store);
      const first = generated[0]!;
      const firstScenario = store.scenarios[first.id]!;
      store.playback = {
        scenarioId: first.id,
        stepIndex: 0,
        playing: false,
        speedMs: firstScenario.speedMs ?? 1200,
        autoNavigate: true,
      };
      await saveStore(storePath, store);
      const running = await readRunningServer(storePath);
      if (running) {
        for (const g of generated) {
          const syncRes = await fetch(`${running.url}/api/scenario`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "upsert", scenario: store.scenarios[g.id] }),
          });
          if (!syncRes.ok) throw new Error(`Failed syncing generated scenario: ${await syncRes.text()}`);
        }
        await fetch(`${running.url}/api/scenario`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "load", scenarioId: first.id, stepIndex: 0 }),
        });
      }
      process.stdout.write(JSON.stringify({ ok: true, generated, syncedToServer: running?.url ?? null }) + "\n");
      return 0;
    }
    let payload: Record<string, unknown>;
    if (sub === "upsert") {
      const scenario = await readPayloadJson(flags);
      payload = { action: "upsert", scenario };
    } else {
      payload = {
        action: sub,
        scenarioId: typeof flags.id === "string" ? flags.id : positional[1],
        stepIndex: typeof flags.step === "string" ? Number.parseInt(flags.step, 10) : undefined,
        speedMs: typeof flags.speed === "string" ? Number.parseInt(flags.speed, 10) : undefined,
        play: Boolean(flags.play),
      };
    }
    const res = applyScenarioAction(store, payload);
    await saveStore(storePath, store);
    const running = await readRunningServer(storePath);
    if (running) {
      const syncRes = await fetch(`${running.url}/api/scenario`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!syncRes.ok) {
        throw new Error(`Failed syncing scenario action to ${running.url}: ${await syncRes.text()}`);
      }
    }
    process.stdout.write(JSON.stringify({ ok: true, syncedToServer: running?.url ?? null, ...res }) + "\n");
    return 0;
  }

  if (cmd === "verify") {
    const store = await loadStore(storePath, projectRoot);
    const requested = typeof flags.chart === "string" ? flags.chart : positional[0];
    const outDir = resolve(projectRoot, typeof flags.out === "string" ? flags.out : ".state-art/verify");
    const charts = flags.all
      ? Object.values(store.charts)
      : [requested ?? store.rootChartId ?? Object.keys(store.charts)[0]]
          .filter((id): id is string => Boolean(id))
          .map((id) => {
            const chart = store.charts[id];
            if (!chart) throw new Error(`Chart "${id}" not found`);
            return chart;
          });
    if (charts.length === 0) throw new Error("No charts to verify");
    const results: FormalVerificationResult[] = [];
    for (const chart of charts) {
      results.push(await runFormalVerification(chart, { outDir }));
    }
    const ok = results.every(
      (r) => r.structural.ok && (!r.tla.ran || r.tla.ok) && (!r.lean.ran || r.lean.ok),
    );
    process.stdout.write(JSON.stringify({ ok, results }, null, 2) + "\n");
    return ok ? 0 : 1;
  }

  if (cmd === "serve") {
    const store = await loadStore(storePath, projectRoot);
    ensureDefaultBoard(store);
    await saveStore(storePath, store);
    const port = typeof flags.port === "string" ? Number.parseInt(flags.port, 10) : 4318;
    const host = typeof flags.host === "string" ? flags.host : "127.0.0.1";
    const srv = await startViewerServer({ storePath, projectRoot: store.projectRoot, port, host });
    process.stdout.write(JSON.stringify({ ok: true, url: srv.url, storePath, projectRoot: store.projectRoot }) + "\n");
    await new Promise<void>(() => {});
    return 0;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

if (import.meta.main) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      if (code !== 0) process.exit(code);
    },
    (err) => {
      process.stderr.write(`state-art error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    },
  );
}
