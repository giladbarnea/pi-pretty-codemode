import assert from "node:assert/strict";
import { after, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { highlightCode, initTheme, ToolExecutionComponent, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { createBashHighlighter } from "@giladbarnea/pi-pretty-bash/highlighting.js";
import { visibleWidth, type TUI } from "@earendil-works/pi-tui";
import type { CapturedCall, CapturedRun } from "../src/contract.ts";
import { createCodemodeRenderers } from "../src/render.ts";
import { createPreviewWindow } from "../src/previews.ts";

const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { codemodeRenderers } = await import(new URL("extensions/codemode/renderer.js", packageRoot).href);
initTheme("dark", false);
const { theme }: { theme: Theme } = await import(new URL("modes/interactive/theme/theme.js", packageRoot).href);
const highlighter = await createBashHighlighter(highlightCode);
after(highlighter.dispose);

type Result = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0] & { isError: boolean; durationMs?: number };
type State = { run: CapturedRun | undefined; result: Result; partial?: boolean };

const CODE = '// intent: message the reviewer and read the brief\nawait tools.team_send_message({ targets: ["reviewer"], message: "Brief ready" });\nconst brief = await tools.read({ path: "BRIEF.md" });\ntext(brief.slice(0, 80));';
const INTENT = "message the reviewer and read the brief";
const STACK = "TypeError: Cannot read properties of undefined (reading 'slice')\n    at <eval>:4:12";
const header = (failed: boolean) => ({ type: "text" as const, text: `Script ${failed ? "failed" : "completed"}\nWall time 1.4 seconds\nOutput:\n` });
const text = (value: string) => ({ type: "text" as const, text: value });

const sent: CapturedCall = { toolCallId: "root/0", parentToolCallId: "root", toolName: "team_send_message", args: { targets: ["reviewer"], message: "Brief ready" }, status: "ok", result: { content: [text("Message sent to reviewer.")], details: undefined }, durationMs: 300 };
const read: CapturedCall = { toolCallId: "root/1", parentToolCallId: "root", toolName: "read", args: { path: "BRIEF.md" }, status: "ok", result: { content: [text("# Brief")], details: undefined }, durationMs: 300 };
const missing: CapturedCall = { ...read, status: "error", result: { content: [text("ENOENT: no such file or directory, open 'BRIEF.md'")], details: undefined } };
const saved = (calls: CapturedCall[]) => ({ calls: calls.map(call => ({ id: call.toolCallId, name: call.toolName, args: JSON.stringify(call.args), status: call.status })) });
const live = (calls: CapturedCall[]): CapturedRun => ({ calls, incomplete: false });

const failure = (error: string, calls: CapturedCall[]): Result => ({
  content: [header(true), text("printed before the failure\n"), text(`Script error:\n${error}\n\nTool calls made before the failure (they are not undone): ${calls.map(call => `${call.toolName} (${call.status})`).join(", ")}`)],
  details: saved(calls), isError: true, durationMs: 1400,
});
const failed = failure(STACK, [sent, missing]);
const midScriptAbort = [sent, { ...read, status: "cancelled" as const, result: undefined }];

/** Every state of the collapsed row: its expected plain summary line and bullet color. */
const STATES: Record<string, State & { summary: string; bullet: "warning" | "accent" | "error" }> = {
  running: {
    run: live([sent, { ...read, status: "running", result: undefined }]), partial: true,
    result: { content: [], details: saved([sent, { ...read, status: "running" }]), isError: false },
    summary: "2 tool calls · 1 ok · 1 running · running 0s", bullet: "warning",
  },
  done: {
    run: live([sent, read]), result: { content: [header(false), text("# Brief")], details: saved([sent, read]), isError: false, durationMs: 1400 },
    summary: "2 tool calls · 2 ok · took 1.4s", bullet: "accent",
  },
  "done with a failed nested call": {
    run: live([sent, missing]), result: { content: [header(false), text("Brief not found; told the reviewer to wait.")], details: saved([sent, missing]), isError: false, durationMs: 1400 },
    summary: "2 tool calls · 1 ok · 1 error · took 1.4s", bullet: "accent",
  },
  "script error, live": {
    run: live([sent, missing]), result: failed,
    summary: "TypeError: Cannot read properties of undefined (reading 'slice') · 2 tool calls · 1 ok · 1 error · took 1.4s", bullet: "error",
  },
  "script error, reopened": {
    run: undefined, result: failed,
    summary: "TypeError: Cannot read properties of undefined (reading 'slice') · 2 tool calls · 1 ok · 1 error · took 1.4s", bullet: "error",
  },
  "aborted mid-script, live": {
    run: live(midScriptAbort), result: failure("Script aborted: This operation was aborted", midScriptAbort),
    summary: "Script aborted: This operation was aborted · 2 tool calls · 1 ok · 1 cancelled · took 1.4s", bullet: "error",
  },
  // Pi's own abort result, live or reopened: no header, no details, no duration.
  "aborted before the script ran": {
    run: undefined, result: { content: [text("Operation aborted")], details: undefined, isError: true },
    summary: "Operation aborted · 0 tool calls · done", bullet: "error",
  },
};

const ui = { requestRender() {} } as TUI;

function component({ run, result, partial = false }: State, expanded = false): ToolExecutionComponent {
  const previews = createPreviewWindow();
  previews.add("root");
  const renderers = createCodemodeRenderers(() => run, codemodeRenderers, highlighter.highlight, previews, () => undefined);
  const view = new ToolExecutionComponent("codemode", "root", { code: CODE }, { showImages: false }, renderers, ui, "/tmp");
  view.setArgsComplete();
  view.markExecutionStarted();
  view.updateResult(result, partial);
  view.setExpanded(expanded);
  return view;
}

const plainRows = (rows: string[]): string[] => rows.map(row => stripVTControlCharacters(row).trimEnd());
const occurrences = (rows: string[], needle: string): number => stripVTControlCharacters(rows.join("\n")).split(needle).length - 1;

for (const [name, state] of Object.entries(STATES)) {
  test(`collapsed ${name}: the ${state.bullet} bullet, the intent, then one summary line`, () => {
    const rows = component(state).render(160);
    assert.deepEqual(plainRows(rows), ["", ` ● Code Mode ${INTENT}`, `   ${state.summary}`], "The collapsed row is exactly the header and its summary line");
    assert.ok(rows[1].includes(theme.fg(state.bullet, "● ")), `The bullet must be ${state.bullet}: ${JSON.stringify(rows[1])}`);
    assert.ok(rows[1].includes(theme.fg("text", theme.bold("Code Mode"))), "The label uses the bar's bold text color");
  });

  test(`expanded ${name}: the source and every output line, without the bullet`, () => {
    const rows = plainRows(component(state, true).render(160));
    assert.equal(rows[1].trim(), "Code Mode", "Expanded rows keep today's source header");
    assert.ok(rows.some(row => row.includes("┌─ JavaScript")), "Expansion shows the source");
    for (const line of state.result.content.map(block => block.type === "text" ? block.text : "").join("\n").split("\n")) {
      if (/^(Script (completed|failed)|Wall time|Output:)/.test(line) || !line.trim()) continue;
      assert.ok(rows.some(row => row.includes(line.trim())), `Expansion must show the output line ${JSON.stringify(line)}`);
    }
  });
}

test("a script that succeeded with failed nested calls keeps the accent bullet and colors only the failed count", () => {
  const rows = component(STATES["done with a failed nested call"]).render(160);
  assert.ok(rows[1].includes(theme.fg("accent", "● ")));
  assert.ok(rows[2].includes(theme.fg("error", "1 error")), `The failed count must be red: ${JSON.stringify(rows[2])}`);
  assert.ok(rows[2].includes(theme.fg("muted", "1 ok")));
  assert.ok(component(STATES.running).render(160)[2].includes(theme.fg("warning", "1 running")));
});

test("a failed script's error line is red and leads the summary; the rest waits for Ctrl+O", () => {
  for (const name of ["script error, live", "script error, reopened"]) {
    const rows = component(STATES[name]).render(160);
    assert.ok(rows[2].includes(theme.fg("error", "TypeError: Cannot read properties of undefined (reading 'slice')")), `${name}: ${JSON.stringify(rows[2])}`);
    for (const hidden of ["at <eval>:4:12", "Tool calls made before the failure", "printed before the failure"]) {
      assert.equal(occurrences(rows, hidden), 0, `${name}: collapsed must hide ${hidden}`);
    }
  }
});

test("printed text that looks like Pi's error heading never replaces the real error line", () => {
  const impostor = { ...failed, content: [header(true), text("Script error:\nprinted by the script, not thrown\n"), ...failed.content.slice(2)] };
  const rows = plainRows(component({ run: live([sent, missing]), result: impostor }).render(160));
  assert.equal(rows[2], `   ${STATES["script error, live"].summary}`, "The error line comes from Pi's last Script error heading");
});

test("a collapsed failed script never falls through to Pi's rows or the nested tree", () => {
  for (const name of ["script error, live", "script error, reopened", "aborted mid-script, live", "aborted before the script ran"]) {
    const rows = component(STATES[name]).render(160);
    const output = stripVTControlCharacters(rows.join("\n"));
    assert.equal(rows.length, 3, `${name} must stay the designed two-line row: ${output}`);
    assert.doesNotMatch(output, /Nested tools|Script output|codemode|✓|✗|Took|Elapsed/, `${name} must not show Pi's native rows or the nested tree: ${output}`);
  }
});

test("a one-line error shows once, collapsed and expanded", () => {
  for (const expanded of [false, true]) {
    const rows = component(STATES["aborted before the script ran"], expanded).render(160);
    assert.equal(occurrences(rows, "Operation aborted"), 1, `expanded=${expanded}: ${stripVTControlCharacters(rows.join("\n"))}`);
  }
  const rows = component(STATES["script error, live"], true).render(160);
  assert.equal(occurrences(rows, "TypeError: Cannot read properties of undefined (reading 'slice')"), 1, "Expansion must not repeat the error line above the output");
});

test("the bullet follows one live row from running to its outcome", () => {
  const view = component(STATES.running);
  assert.ok(view.render(160)[1].includes(theme.fg("warning", "● ")));
  view.updateResult(failed);
  assert.ok(view.render(160)[1].includes(theme.fg("error", "● ")), "A script that fails turns the running bullet red");
  view.updateResult(STATES.done.result);
  assert.ok(view.render(160)[1].includes(theme.fg("accent", "● ")));
});

test("at phone width the whole intent wraps under the label, and the summary stays one clipped line", () => {
  for (const [name, state] of Object.entries(STATES)) {
    const rows = component(state).render(46);
    assert.ok(rows.every(row => visibleWidth(row) <= 46), `${name} overflowed 46 columns`);
    assert.deepEqual(plainRows(rows).slice(0, 3), ["", " ● Code Mode message the reviewer and read", "   the brief"], `${name} must show the whole intent`);
    assert.equal(rows.length, 4, `${name} must keep one summary line`);
    assert.ok(plainRows(rows)[3].startsWith(`   ${state.summary.slice(0, 20)}`), `${name}: ${plainRows(rows)[3]}`);
  }
});

test("a failed script whose output was truncated keeps the complete-output path", () => {
  const rows = plainRows(component({ ...STATES["script error, live"], result: { ...failed, details: { ...saved([sent, missing]), fullOutputPath: "/tmp/full.txt" } } }).render(160));
  assert.deepEqual(rows.slice(2), [`   ${STATES["script error, live"].summary}`, "   Full output: /tmp/full.txt"]);
});

test("running rows add no timer: the elapsed time changes only when Pi redraws the row", () => {
  const scheduled: string[] = [];
  const { setTimeout: timeout, setInterval: interval } = globalThis;
  globalThis.setTimeout = ((...args: Parameters<typeof timeout>) => { scheduled.push("setTimeout"); return timeout(...args); }) as typeof timeout;
  globalThis.setInterval = ((...args: Parameters<typeof interval>) => { scheduled.push("setInterval"); return interval(...args); }) as typeof interval;
  try {
    const views = Array.from({ length: 300 }, () => component(STATES.running));
    for (const view of views) {
      view.invalidate();
      view.render(100);
    }
  } finally {
    Object.assign(globalThis, { setTimeout: timeout, setInterval: interval });
  }
  assert.deepEqual(scheduled, [], "Rendering running rows must not schedule work");
});
