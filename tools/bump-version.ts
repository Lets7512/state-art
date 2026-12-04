// Bump the plugin version everywhere it is declared, in one command. Users of the
// Claude Code, omp and Codex marketplaces only receive an update when the version
// changes, so every change that ships should bump it.
//
//   bun tools/bump-version.ts patch    0.1.0 -> 0.1.1
//   bun tools/bump-version.ts minor    0.1.0 -> 0.2.0
//   bun tools/bump-version.ts major    0.1.0 -> 1.0.0
//   bun tools/bump-version.ts 0.4.2    explicit version
//
// Updates: package.json, plugin.json, .claude-plugin/plugin.json, .codex-plugin/plugin.json,
// the README version badge, the CHANGELOG heading, and CHECKSUMS.txt.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const read = (p: string): string => readFileSync(join(REPO, p), "utf8");
const write = (p: string, s: string): void => writeFileSync(join(REPO, p), s);

const pluginPath = "plugin.json";
const current = (JSON.parse(read(pluginPath)) as { version: string }).version;
const arg = process.argv[2] ?? "patch";

function nextVersion(from: string, spec: string): string {
  if (/^\d+\.\d+\.\d+$/.test(spec)) return spec;
  const [major = 0, minor = 0, patch = 0] = from.split(".").map((n) => Number.parseInt(n, 10));
  if (spec === "patch") return `${major}.${minor}.${patch + 1}`;
  if (spec === "minor") return `${major}.${minor + 1}.0`;
  if (spec === "major") return `${major + 1}.0.0`;
  throw new Error(`Unknown bump "${spec}". Use patch | minor | major | X.Y.Z`);
}

const version = nextVersion(current, arg);
if (version === current) throw new Error(`Version is already ${version}`);
const today = new Date().toISOString().slice(0, 10);

for (const p of ["package.json", "plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"]) {
  const text = read(p);
  const next = text.replace(/("version":\s*)"\d+\.\d+\.\d+"/, `$1"${version}"`);
  if (next === text) throw new Error(`No version field updated in ${p}`);
  write(p, next);
}

const readme = read("README.md").replace(/badge\/version-\d+\.\d+\.\d+-/, `badge/version-${version}-`);
write("README.md", readme);

const changelog = read("CHANGELOG.md");
const released = changelog.includes("## Unreleased")
  ? changelog.replace("## Unreleased", `## ${version} (${today})`)
  : changelog.replace(/^# Changelog\n/, `# Changelog\n\n## ${version} (${today})\n`);
write("CHANGELOG.md", released);

const checksums = Bun.spawnSync(["bun", join(REPO, "tools/checksums.ts")], { stdout: "inherit", stderr: "inherit" });
if (checksums.exitCode !== 0) throw new Error("checksums failed");

console.log(`\nstate-art ${version}: manifests, README badge, CHANGELOG and CHECKSUMS.txt updated.`);
console.log("Next: git add -A && git commit -m \"state-art " + version + ": <headline>\" && git tag v" + version + " && git push --follow-tags");
