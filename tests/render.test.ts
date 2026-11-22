import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initTheme, ToolExecutionComponent, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type TUI } from "@earendil-works/pi-tui";
import type { CapturedCall, CapturedRun } from "../src/contract.ts";
import { createCodemodeRenderers } from "../src/render.ts";

const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { codemodeRenderers } = await import(new URL("extensions/codemode/renderer.js", packageRoot).href);
initTheme("dark", false);
type Result = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];
type Fixture = {
  script: string;
  starts: { toolCallId: string; args: Record<string, unknown> }[];
  nested: { toolCallId: string; parentToolCallId: string; toolName: string; result: Result; isError: boolean; durationMs: number }[];
  root: Result & { toolCallId: string; isError: boolean; durationMs?: number };
};
const fixture: Fixture = JSON.parse(readFileSync(new URL("./fixtures/codemode-reuse.json", import.meta.url), "utf8"));
const calls: CapturedCall[] = fixture.nested.map(event => ({
  toolCallId: event.toolCallId,
  parentToolCallId: event.parentToolCallId,
  toolName: event.toolName,
  args: fixture.starts.find(start => start.toolCallId === event.toolCallId)!.args,
  status: event.isError ? "error" : "ok",
  result: event.result,
  durationMs: event.durationMs,
}));

function view(run: CapturedRun | undefined | (() => CapturedRun | undefined), result = fixture.root, expanded = true): ToolExecutionComponent {
  const renderers = createCodemodeRenderers(typeof run === "function" ? run : () => run, codemodeRenderers);
  const component = new ToolExecutionComponent("codemode", result.toolCallId, { code: fixture.script.replace(/^\/\/ intent:.*\n/, "") }, { showImages: false }, renderers, { requestRender() {} } as TUI, "/tmp");
  component.setArgsComplete();
  component.updateResult(result);
  component.setExpanded(expanded);
  return component;
}

function plain(component: ToolExecutionComponent, width = 100): string {
  return stripVTControlCharacters(component.render(width).join("\n"));
}

test("real nested read output is distinct from the script-produced summary", () => {
  const component = view({ calls: [calls[0]], incomplete: false });
  const output = plain(component);
  assert.match(output, /Nested tools/, "the child section must identify actual tool results");
  assert.match(output, /export const value = 42;/, "the captured pre-edit file contents must be displayed");
  assert.match(output, /Script output[\s\S]*"originalLines":2,"exitCode":0/, "the derived script summary must remain separate");
  assert.ok(output.indexOf("export const value = 42;") < output.indexOf("Script output"), "the captured read must not be presented as a printed script item");
});

test("the four captured tools retain file colors, rich Bash and real mutation diffs", () => {
  const component = view({ calls, incomplete: false });
  const rows = component.render(100);
  const output = stripVTControlCharacters(rows.join("\n"));
  assert.match(output, /Bash[\s\S]*printf[\s\S]*┌[\s\S]*"ok":true/, "Bash must show its command and boxed result");
  assert.match(output, /-\s*1\s+export const value = 42;/, "the edit must show the removed source");
  assert.match(output, /\+\s*1\s+export const value = 99;/, "the edit must show the added source");
  assert.match(output, /-\s*1\s+export const value = 99;/, "the write must show the overwritten source, not just additions");
  assert.match(output, /\+\s*1\s+export const replacement = true;/, "the write must show the replacement");
  const sourceRow = rows.find(row => stripVTControlCharacters(row).includes("export const value = 42;") && !stripVTControlCharacters(row).trimStart().startsWith("-"))!;
  const colors = new Set(sourceRow.match(/\x1b\[38;[\d;]*m/g));
  assert.ok(colors.size >= 3, `read source must use multiple syntax colors, saw ${colors.size}`);
});

test("child status and fresh partial output do not depend on the script outcome", () => {
  let run: CapturedRun = { calls: [{ ...calls[3], status: "running", result: { content: [{ type: "text", text: "STARTING" }], details: undefined } }], incomplete: false };
  const component = view(() => run);
  component.updateResult({ ...fixture.root, content: [] }, true);
  assert.match(plain(component), /running[\s\S]*STARTING/);
  run = { calls: [{ ...calls[3], status: "error", result: { content: [{ type: "text", text: "FAILED\nCommand exited with code 9" }], details: undefined } }], incomplete: false };
  component.updateResult(fixture.root);
  assert.match(plain(component), /1 failed[\s\S]*exit 9[\s\S]*FAILED/, "a handled child failure must stay failed under a successful script");
  assert.doesNotMatch(plain(component), /STARTING/, "the old partial output must not remain after completion");
  run = { calls: [{ ...calls[3], status: "cancelled", result: { content: [{ type: "text", text: "partial bytes" }], details: undefined } }], incomplete: true };
  component.updateResult(fixture.root);
  assert.match(plain(component), /cancelled[\s\S]*partial bytes[\s\S]*incomplete or truncated/);
});

test("timed-out children show the timeout once, with or without Pi 1.5.1's background-writer sentence", () => {
  for (const footer of [
    "Command timed out after 1 seconds",
    "Command timed out after 1 seconds. The shell exited with code 0 after 0.1 seconds, but background processes it started kept writing output until the timeout.",
  ]) {
    const run: CapturedRun = { calls: [{ ...calls[3], status: "error", result: { content: [{ type: "text", text: `tick\ntick\n\n${footer}` }], details: undefined } }], incomplete: false };
    const output = plain(view(run));
    assert.match(output, /✗ timeout 1s[\s\S]*tick/, `the caption must name the timeout for: ${footer}`);
    assert.doesNotMatch(output, /Command timed out|✗ failed/, `the footer must leave the body for: ${footer}`);
  }
});

test("nested Bash strips terminal instructions without changing captured data", () => {
  const controls = "\x1b[2J\x1b[5A\x1b]0;evil-title\x07\x00\x07\x08\x7f\x9b2J";
  const call: CapturedCall = {
    ...calls[3], args: { command: `printf 'hello${controls} world'\necho END` },
    result: { content: [{ type: "text", text: `before${controls}\x1b[31mred\x1b[0mafter` }], details: { fullOutputPath: `/tmp/${controls}result.txt` } },
  };
  for (const status of ["running", "ok"] as const) {
    const run: CapturedRun = { calls: [{ ...call, status }], incomplete: false };
    const before = structuredClone(run);
    const component = view(run);
    for (const width of [20, 100]) {
      const rows = component.render(width);
      const withoutStyles = rows.join("\n").replace(/\x1b\[[\d;]*m/g, "");
      assert.doesNotMatch(withoutStyles, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/, "Only renderer-owned styles may reach terminal rows");
      assert.ok(!rows.join("\n").includes("\x1b[31m"), "Source-provided styling must be removed");
      assert.ok(rows.every(row => visibleWidth(row) <= width));
    }
    assert.deepEqual(run, before, "Display sanitization must not alter captured arguments, output or details");
  }
});

test("script, read, diff and metadata surfaces reject terminal controls", () => {
  const controls = "\x1b[2J\x1b[5A\x1b]52;c;YWJj\x07\x00\x07\x08\x7f\x9b2J";
  const run: CapturedRun = {
    calls: [
      { ...calls[0], args: { path: `/tmp/${controls}source.ts` }, result: { content: [{ type: "text", text: `const value = '${controls}visible';` }], details: undefined } },
      { ...calls[1], result: { content: [], details: { diff: `-1 old${controls}\n+1 new${controls}` } } },
      { ...calls[2], result: { content: [], details: { kendexDiff: { lines: [{ type: "add", content: `added${controls}`, oldNum: null, newNum: 1 }] } } } },
      { ...calls[0], toolName: `custom${controls}`, args: {}, result: { content: [{ type: "text", text: `custom${controls}output` }], details: undefined } },
    ], incomplete: false,
  };
  const result = { ...fixture.root, content: [{ type: "text" as const, text: `script${controls}output` }], details: { calls: [], fullOutputPath: `/tmp/${controls}full.txt` } };
  const before = structuredClone({ run, result });
  for (const expanded of [false, true]) {
    for (const code of [`// intent: Inspect ${controls}files\ntext('hello');`, `text('source${controls}visible');`]) {
      const component = view(run, result, expanded);
      component.updateArgs({ code });
      for (const width of [20, 100]) {
        const rows = component.render(width);
        assert.doesNotMatch(rows.join("\n").replace(/\x1b\[[\d;]*m/g, ""), /[\x00-\x08\x0b-\x1f\x7f-\x9f]/, "Every owned surface must sanitize before adding theme styles");
        assert.ok(rows.every(row => visibleWidth(row) <= width));
      }
    }
  }
  assert.deepEqual({ run, result }, before, "Only display copies may be sanitized");
});

test("successful output resembling an exit footer stays visible and successful", () => {
  const run: CapturedRun = { calls: [{ ...calls[3], result: { content: [{ type: "text", text: "Command exited with code 99" }], details: undefined } }], incomplete: false };
  const output = plain(view(run));
  assert.match(output, /Command exited with code 99/);
  assert.doesNotMatch(output, /✗ exit 99|1 failed/);
});

test("rendered rows fit narrow widths and expansion restores complete child content", () => {
  const text = Array.from({ length: 30 }, (_, index) => `const label${index} = "שלום 🚀 café";`).join("\n");
  const run: CapturedRun = { calls: [{ ...calls[0], result: { content: [{ type: "text", text }], details: undefined } }], incomplete: false };
  const component = view(run, fixture.root, false);
  assert.doesNotMatch(plain(component), /label29/, "the collapsed read must have a bounded preview");
  assert.match(plain(component), /more rows/);
  component.setExpanded(true);
  assert.match(plain(component, 44), /label29/, "expansion must restore the final line");
  for (const width of [100, 44, 20, 8]) {
    assert.ok(component.render(width).every(row => visibleWidth(row) <= width), `a rendered row exceeded width ${width}`);
  }
});

test("script JSON remains un-attributed even when it resembles a file result", () => {
  const result = { ...fixture.root, content: [{ type: "text" as const, text: '{"path":"fixture.ts","content":"invented"}' }] };
  const output = plain(view({ calls: [calls[0]], incomplete: false }, result));
  const [children, scriptOutput] = output.split("Script output");
  assert.doesNotMatch(children, /invented/, "printed metadata must not redirect an actual child result");
  assert.match(scriptOutput, /"content":"invented"/);
});

test("collapsed truncated script output keeps the complete-output path visible", () => {
  const result = { ...fixture.root, content: [{ type: "text" as const, text: Array.from({ length: 30 }, (_, index) => `row ${index}`).join("\n") }], details: { calls: [], fullOutputPath: "/tmp/complete-script-output.txt" } };
  const output = plain(view({ calls: [], incomplete: false }, result, false));
  assert.match(output, /Full output: \/tmp\/complete-script-output.txt/, "the bounded preview must not hide the producer's recovery path");
});

test("numbered JSON script items receive syntax colors without tool attribution", () => {
  const output = '==> text 1/2 <==\n{"ready":true,"count":2}\n==> text 2/2 <==\nhello';
  const result = { ...fixture.root, content: [{ type: "text" as const, text: output }] };
  const rows = view({ calls: [], incomplete: false }, result).render(100);
  const json = rows.find(row => stripVTControlCharacters(row).includes('{"ready":true,"count":2}'))!;
  assert.ok(new Set(json.match(/\x1b\[38;[\d;]*m/g)).size >= 3, "JSON item keys and values must have syntax colors");
  assert.match(stripVTControlCharacters(rows.join("\n")), /Script output[\s\S]*==> text 1\/2 <==[\s\S]*==> text 2\/2 <==[\s\S]*hello/);
});

test("read line numbers honor the range independently of the output budget", () => {
  for (const outputSizeLimitKb of [8, "unlimited"]) {
    const run: CapturedRun = { calls: [{ ...calls[0], args: { ...calls[0].args, offset: 50, outputSizeLimitKb } }], incomplete: false };
    assert.match(plain(view(run)), /50\s+│ export const value = 42;/, "numeric and unlimited budgets must retain the selected first line");
  }
});

test("self-rendered source and results reserve the configured output padding", () => {
  for (const padding of [1, 3]) {
    for (const run of [{ calls, incomplete: false }, undefined]) {
      const component = view(run);
      component.setOutputPad(padding);
      const rows = component.render(82).map(stripVTControlCharacters).filter(row => row.trim());
      assert.ok(rows.every(row => row.startsWith(" ".repeat(padding))), `source or result ignored left padding ${padding}`);
      assert.ok(rows.every(row => visibleWidth(row.trimEnd()) <= 82 - padding), `source or result consumed right padding ${padding}`);
      assert.ok(rows.some(row => row.includes("Code Mode")), "source must remain present");
      assert.ok(rows.some(row => row.includes('"originalLines":2,"exitCode":0')), "result must remain present");
    }
  }
});

test("missing in-memory capture retains the original Code Mode result view", () => {
  const output = plain(view(undefined));
  assert.match(output, /"originalLines":2,"exitCode":0/);
  assert.doesNotMatch(output, /export const value = 42;/, "old child results must not be invented from the current filesystem");
});
