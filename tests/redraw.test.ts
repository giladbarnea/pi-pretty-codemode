import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { takeWork } from "../bench/work-counter.ts";
import { initTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { mountSession } from "../bench/session.ts";

const PAST_CALLS = 8;
const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { loadAllHighlightLanguages }: { loadAllHighlightLanguages: () => Promise<void> } = await import(new URL("utils/syntax-highlight.js", packageRoot).href);
const themeModule = new URL("modes/interactive/theme/", packageRoot);
const { loadThemeFromPath, setThemeInstance }: { loadThemeFromPath: (path: string) => Theme; setThemeInstance: (theme: Theme) => void } = await import(new URL("theme.js", themeModule).href);

test("redrawing a long session does not re-highlight the nested Bash of past Code Mode calls", async () => {
  const { frame } = await mountSession(PAST_CALLS);
  frame();
  takeWork();
  frame();
  const redraw = takeWork();
  // Generous: any per-frame work that scales with past children lands far above this.
  assert.ok(redraw.parses + redraw.queries <= 5, `A redraw of ${PAST_CALLS} past Code Mode calls must not repeat their nested Bash highlighting: ${JSON.stringify(redraw)}`);
});

test("redrawn nested Bash matches a fresh render, and a theme change recolors it", async () => {
  const session = await mountSession(2);
  session.frame();
  const darkRedraw = session.frame();
  assert.deepEqual(darkRedraw, (await mountSession(2)).frame(), "A redraw must draw exactly what a fresh render draws");
  initTheme("light", false);
  const lightRedraw = session.frame();
  assert.notDeepEqual(lightRedraw, darkRedraw, "The fixture's themes must draw differently");
  assert.deepEqual(lightRedraw, (await mountSession(2, { themeName: "light" })).frame(), "After a theme change, a redraw must use the new theme's colors");
  initTheme("dark", false);
});

test("a theme change that moves only one syntax color recolors redrawn nested Bash", async () => {
  const dark = JSON.parse(readFileSync(new URL("dark.json", themeModule), "utf8"));
  const path = join(mkdtempSync(join(tmpdir(), "codemode-theme-")), "syntax-only.json");
  writeFileSync(path, JSON.stringify({ ...dark, name: "syntax-only", colors: { ...dark.colors, syntaxFunction: "#ff0000" } }));
  const session = await mountSession(2);
  const darkRedraw = session.frame();
  setThemeInstance(loadThemeFromPath(path));
  const redraw = session.frame();
  const fresh = (await mountSession(2, { themeName: null })).frame();
  assert.notDeepEqual(fresh, darkRedraw, "The fixture theme must draw differently from dark");
  assert.deepEqual(redraw, fresh, "After a change of one syntax color, a redraw must use it");
  initTheme("dark", false);
});

// Last in this file: Pi cannot unload grammars, so every later render would use the full set.
test("nested Bash recolors heredoc bodies whose grammar Pi loads after the first draw", async () => {
  const patch = [(): string => "git apply <<'PATCH'\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\nPATCH"];
  const session = await mountSession(1, { commands: patch });
  const beforeLoad = session.frame();
  await loadAllHighlightLanguages();
  const fresh = (await mountSession(1, { commands: patch })).frame();
  assert.notDeepEqual(fresh, beforeLoad, "The fixture must draw the PATCH body differently once diff is loaded");
  assert.deepEqual(session.frame(), fresh, "After the deferred grammars load, a redraw must match a fresh render");
});
