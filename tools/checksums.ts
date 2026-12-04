// SHA-256 fingerprints for every file the plugin runs from. Committed on each release,
// so anyone can confirm an installed copy is exactly the published one.
//
//   bun tools/checksums.ts                 write CHECKSUMS.txt
//   bun tools/checksums.ts --check <dir>   compare an installed copy against CHECKSUMS.txt
//   bun tools/checksums.ts --list <file>   write/read a different list (tests use this)
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const PARTS = ["skills", ".claude-plugin", ".codex-plugin", ".agents", ".omp-plugin", "plugin.json", "package.json"];
const listIdx = process.argv.indexOf("--list");
const OUT = listIdx > 0 ? resolve(process.argv[listIdx + 1]!) : join(REPO, "CHECKSUMS.txt");

function list(root: string): string[] {
  const out: string[] = [];
  for (const part of PARTS) {
    const p = join(root, part);
    if (!existsSync(p)) continue;
    if (statSync(p).isFile()) {
      out.push(part);
      continue;
    }
    for (const entry of readdirSync(p, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) {
        out.push(relative(root, join(entry.parentPath, entry.name)).replace(/\\/g, "/"));
      }
    }
  }
  return out.sort();
}

const hash = (root: string, file: string): string =>
  createHash("sha256").update(readFileSync(join(root, file))).digest("hex");

const checkIdx = process.argv.indexOf("--check");
if (checkIdx < 0) {
  const version = JSON.parse(readFileSync(join(REPO, "plugin.json"), "utf8")).version as string;
  const lines = list(REPO).map((f) => `${hash(REPO, f)}  ${f}`);
  writeFileSync(
    OUT,
    [
      `# state-art ${version}: SHA-256 of every file the plugin runs from.`,
      "# Check an installed copy: bun tools/checksums.ts --check <installed folder>",
      ...lines,
      "",
    ].join("\n"),
  );
  console.log(`✓ wrote ${OUT.split("/").pop()} for state-art ${version} (${lines.length} files)`);
  process.exit(0);
}

const dir = process.argv[checkIdx + 1];
if (!dir || !existsSync(dir)) {
  console.error("usage: bun tools/checksums.ts --check <installed plugin folder>");
  process.exit(1);
}
const text = readFileSync(OUT, "utf8");
const version = /^# state-art (\S+):/m.exec(text)?.[1] ?? "?";
const want = new Map(
  text
    .split("\n")
    .filter((line) => /^[0-9a-f]{64}  /.test(line))
    .map((line) => [line.slice(66), line.slice(0, 64)]),
);
const have = list(dir);
const changed = have.filter((f) => want.get(f) !== undefined && want.get(f) !== hash(dir, f));
const extra = have.filter((f) => !want.has(f));
const missing = [...want.keys()].filter((f) => !have.includes(f));
if (changed.length === 0 && extra.length === 0 && missing.length === 0) {
  console.log(`✓ ${dir} matches state-art ${version}: all ${want.size} files are identical.`);
  process.exit(0);
}
console.log(`✗ ${dir} does not match state-art ${version}.`);
for (const [label, files] of [
  ["Changed", changed],
  ["Not in the release", extra],
  ["Missing", missing],
] as const) {
  if (files.length > 0) console.log(`${label}:\n${files.map((f) => `  ${f}`).join("\n")}`);
}
process.exit(1);
