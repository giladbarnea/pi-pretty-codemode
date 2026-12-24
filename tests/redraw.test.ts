import { stripVTControlCharacters } from "node:util";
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

test("redrawing a long session does not re-highlight the JavaScript previews of past Code Mode calls", async () => {
  const { frame } = await mountSession(PAST_CALLS);
  const first = frame();
  assert.ok(first.some(row => stripVTControlCharacters(row).includes("JavaScript formatted")), "The fixture must show expanded JavaScript previews");
  takeWork();
  frame();
  const redraw = takeWork();
  assert.equal(redraw.javascriptHighlights, 0, `A redraw of ${PAST_CALLS} past Code Mode calls must reuse their JavaScript previews: ${JSON.stringify(redraw)}`);
});

test("resizing a long session wraps past JavaScript previews again without re-highlighting them", async () => {
  const { components, frame } = await mountSession(PAST_CALLS);
  frame();
  takeWork();
  const narrow = components.flatMap(component => component.render(100));
  assert.equal(takeWork().javascriptHighlights, 0, "A resize must reuse the highlighted JavaScript previews");
  assert.deepEqual(narrow, (await mountSession(PAST_CALLS, { width: 100 })).frame(), "A resized preview must match a fresh render at that width");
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

test("a theme change that moves only the dim color recolors the caption of a formatted script", async () => {
  const dark = JSON.parse(readFileSync(new URL("dark.json", themeModule), "utf8"));
  const path = join(mkdtempSync(join(tmpdir(), "codemode-theme-")), "dim-only.json");
  writeFileSync(path, JSON.stringify({ ...dark, name: "dim-only", colors: { ...dark.colors, dim: "#010203" } }));
  const session = await mountSession(1, { commands: [] });
  const darkRedraw = session.frame();
  setThemeInstance(loadThemeFromPath(path));
  const redraw = session.frame();
  const fresh = (await mountSession(1, { themeName: null, commands: [] })).frame();
  assert.notDeepEqual(fresh, darkRedraw, "The dim color must change the caption");
  assert.deepEqual(redraw, fresh, "After a change of the dim color, a redraw must use it");
  initTheme("dark", false);
});

test("a theme change that moves only one JavaScript syntax color recolors redrawn previews", async () => {
  const dark = JSON.parse(readFileSync(new URL("dark.json", themeModule), "utf8"));
  const path = join(mkdtempSync(join(tmpdir(), "codemode-theme-")), "keyword-only.json");
  writeFileSync(path, JSON.stringify({ ...dark, name: "keyword-only", colors: { ...dark.colors, syntaxKeyword: "#00ff00" } }));
  const session = await mountSession(2, { commands: [] });
  const darkRedraw = session.frame();
  setThemeInstance(loadThemeFromPath(path));
  const redraw = session.frame();
  const fresh = (await mountSession(2, { themeName: null, commands: [] })).frame();
  assert.notDeepEqual(fresh, darkRedraw, "The keyword color must change the JavaScript preview");
  assert.deepEqual(redraw, fresh, "After a change of one JavaScript syntax color, a redraw must use it");
  initTheme("dark", false);
});

// Last in this file: Pi cannot unload grammars, so every later render would use the full set.
test("nested Bash and JavaScript previews recolor code whose grammar Pi loads after the first draw", async () => {
  const patch = [(): string => "git apply <<'PATCH'\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\nPATCH"];
  const styled = { commands: [], code: "const markup = html`<div class=\"a\">x</div>`; await tools.bash({command: 'x'});" };
  const session = await mountSession(1, { commands: patch });
  const preview = await mountSession(1, styled);
  const beforeLoad = session.frame();
  const previewBeforeLoad = preview.frame();
  await loadAllHighlightLanguages();
  const fresh = (await mountSession(1, { commands: patch })).frame();
  assert.notDeepEqual(fresh, beforeLoad, "The fixture must draw the PATCH body differently once diff is loaded");
  assert.deepEqual(session.frame(), fresh, "After the deferred grammars load, a redraw must match a fresh render");
  const previewFresh = (await mountSession(1, styled)).frame();
  assert.notDeepEqual(previewFresh, previewBeforeLoad, "The fixture must draw the html template differently once xml is loaded");
  assert.deepEqual(preview.frame(), previewFresh, "After the deferred grammars load, a redrawn JavaScript preview must match a fresh render");
});
