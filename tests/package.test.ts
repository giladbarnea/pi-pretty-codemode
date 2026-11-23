import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), "utf8");
const manifest: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = JSON.parse(read("package.json"));

test("the old Bash highlighter is gone from the manifest, the lockfile and the source", () => {
  const sources = readdirSync(new URL("src/", root), { recursive: true, encoding: "utf8" }).filter(path => path.endsWith(".ts")).map(path => `src/${path}`);
  for (const path of ["package.json", "package-lock.json", "index.ts", ...sources]) {
    assert.ok(!read(path).includes("cli-highlight"), `${path} must not reference cli-highlight`);
  }
});

test("Pretty Bash is a pinned registry runtime dependency", () => {
  const version = manifest.dependencies?.["@giladbarnea/pi-pretty-bash"];
  assert.match(version ?? "", /^\d+\.\d+\.\d+$/, `dependencies must pin an exact registry version, got ${version}`);
  assert.equal(manifest.devDependencies?.["@giladbarnea/pi-pretty-bash"], undefined, "Pretty Bash must not also be a devDependency");
});
