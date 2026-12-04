// Release hygiene: every manifest, the README badge, the changelog and CHECKSUMS.txt
// agree on one version, so a release never ships half-bumped.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const read = (p: string): string => readFileSync(join(REPO, p), "utf8");
const readJson = (p: string): Record<string, unknown> => JSON.parse(read(p)) as Record<string, unknown>;

const plugin = readJson("plugin.json") as { name: string; version: string; skills?: string };
const marketplace = readJson(".claude-plugin/marketplace.json") as {
  name: string;
  plugins: Array<{ name: string; source: string }>;
};

describe("state-art release hygiene", () => {
  test("the version is semantic and identical in every manifest", () => {
    expect(plugin.version).toMatch(/^\d+\.\d+\.\d+$/);
    for (const p of ["package.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"]) {
      expect((readJson(p) as { version: string }).version).toBe(plugin.version);
    }
  });

  test("each marketplace lists this plugin from the repo root", () => {
    expect(marketplace.name).toBe(plugin.name);
    const entry = marketplace.plugins.find((p) => p.name === plugin.name);
    expect(entry?.source).toBe("./");

    const omp = readJson(".omp-plugin/marketplace.json") as typeof marketplace;
    expect(omp.plugins.find((p) => p.name === plugin.name)?.source).toBe("./");

    const codex = readJson(".agents/plugins/marketplace.json") as {
      plugins: Array<{ name: string; source: { source: string; path: string } }>;
    };
    expect(codex.plugins.find((p) => p.name === plugin.name)?.source).toEqual({ source: "local", path: "./" });
  });

  test("the skill exists and every reference it points at exists", () => {
    const skillDir = join(REPO, "skills", plugin.name);
    expect(existsSync(join(skillDir, "SKILL.md"))).toBe(true);
    const skill = read(join("skills", plugin.name, "SKILL.md"));
    expect(skill).toMatch(/^---\nname: state-art\ndescription: .{50,}\n---/);
    for (const [, ref] of skill.matchAll(/\]\((references\/[\w.-]+\.md)/g)) {
      expect(existsSync(join(skillDir, ref!))).toBe(true);
    }
  });

  test("the README badge and the changelog name the current version", () => {
    expect(read("README.md")).toContain(`badge/version-${plugin.version}-`);
    expect(read("CHANGELOG.md")).toMatch(
      new RegExp(`^## ${plugin.version.replaceAll(".", "\\.")} \\(\\d{4}-\\d{2}-\\d{2}\\)$`, "m"),
    );
    expect(read("CHECKSUMS.txt")).toMatch(
      new RegExp(`^# state-art ${plugin.version.replaceAll(".", "\\.")}:`),
    );
  });

  test("the README screenshots exist", () => {
    for (const shot of ["docs/images/checkout.png", "docs/images/steps.png", "docs/images/logo.svg", ".claude-plugin/icon.png", ".codex-plugin/icon.png"]) {
      expect(existsSync(join(REPO, shot))).toBe(true);
    }
  });
});
