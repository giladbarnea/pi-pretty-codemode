import assert from "node:assert/strict";
import { after, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { createEventBus, highlightCode, initTheme, ToolExecutionComponent, type ExtensionAPI, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { createBashHighlighter } from "@giladbarnea/pi-pretty-bash/highlighting.js";
import { Text, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component, type TUI } from "@earendil-works/pi-tui";
import prettyCodemode from "../index.ts";
import type { CapturedCall, CapturedRun } from "../src/contract.ts";
import { createCodemodeRenderers } from "../src/render.ts";
import { createPreviewWindow } from "../src/previews.ts";
import { RENDERERS_CHANNEL, type RenderersRequest } from "../src/renderers/owned.ts";

const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { codemodeRenderers }: { codemodeRenderers: ToolRenderers } = await import(new URL("extensions/codemode/renderer.js", packageRoot).href);
initTheme("dark", false);
const themeModule: { theme: Theme } = await import(new URL("modes/interactive/theme/theme.js", packageRoot).href);
const highlighter = await createBashHighlighter(highlightCode);
after(highlighter.dispose);

/** Every owner renderer call, so a test can assert which draws did owner work. */
let ownerCalls = 0;
const counted = <Arguments extends unknown[]>(render: (...args: Arguments) => Component) => (...args: Arguments): Component => {
  ownerCalls += 1;
  return render(...args);
};
type Context = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];
type Options = Parameters<NonNullable<ToolRenderers["renderResult"]>>[1];
type Result = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];
const textOf = (result: Result): string => result.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n");

/** Rows clipped while collapsed and wrapped when expanded, as Self Edit draws them. */
function rows(lines: string[], wrap: boolean): Component {
  return { invalidate() {}, render: width => wrap ? lines.flatMap(line => wrapTextWithAnsi(line, width)) : lines.map(line => truncateToWidth(line, width, "…")) };
}

/** A Team-like owner: its roster names the recipients it knows, as Simple Team's renderers do. */
function teamSend(roster: string[]): ToolRenderers {
  return {
    renderShell: "self",
    renderCall: counted((args: { targets: string[] }, theme: Theme) => new Text(`${theme.fg("accent", "● ")}${theme.bold("Team Send")} → ${args.targets.map(name => roster.includes(name) ? theme.fg("accent", name) : `${name}?`).join(", ")} · roster ${roster.join("+")}`, 0, 0)),
    renderResult: counted((_result: Result, _options: Options, theme: Theme, context: Context) => new Text((context.args as { message: string }).message.split("\n").map(line => `${theme.fg("accent", "▌")} ${line}`).join("\n"), 0, 0)),
  } as ToolRenderers;
}

/** A Self Edit-like owner: the label while it runs, then a header and its table behind a faint rule, or the red label and its error. */
function statsTool(label: string): ToolRenderers {
  const head = (theme: Theme, color: "accent" | "error" | "warning"): string => `${theme.fg(color, "● ")}${theme.fg("text", theme.bold(label))}`;
  return {
    renderShell: "self",
    renderCall: counted((_args: unknown, theme: Theme, context: Context) => rows(context.isPartial ? [head(theme, "warning")] : [], false)),
    renderResult: counted((result: Result, options: Options, theme: Theme, context: Context) => {
      const [first, ...rest] = textOf(result).split("\n");
      if (context.isError) return rows([`${head(theme, "error")} · ${theme.fg("error", first!)}`, ...(options.expanded ? rest.map(line => `  ${theme.fg("error", line)}`) : [])], options.expanded);
      return rows([`${head(theme, "accent")} · ${first}`, ...rest.map(line => `${theme.fg("borderMuted", "│")} ${theme.fg("toolOutput", line)}`)], options.expanded);
    }),
  } as ToolRenderers;
}

/** A Context Meter-like owner: one line whose form follows the width. */
const meter: ToolRenderers = {
  renderShell: "self",
  renderCall: counted(() => new Text("", 0, 0)),
  renderResult: counted((_result: Result, _options: Options, theme: Theme) => ({ invalidate() {}, render: (width: number) => [width >= 60 ? `${theme.fg("accent", "● ")}Context Meter ━━━━──────  2% used · 5k of 272k · 267k left` : `${theme.fg("accent", "● ")}2% used · 267k left`] })),
} as ToolRenderers;

const TABLE = "dry run · 6 entries changed\nchange        count  alone, est.\nfold          1      ~3.9k\ndropThinking  1      ~21";
const result = (text: string): Result => ({ content: [{ type: "text", text }], details: undefined });
const finished = (toolCallId: string, toolName: string, args: Record<string, unknown>, text: string, overrides: Partial<CapturedCall> = {}): CapturedCall =>
  ({ toolCallId, parentToolCallId: "root", toolName, args, status: "ok", result: result(text), durationMs: 300, ...overrides });
const SEND = finished("send", "team_send_message", { targets: ["reviewer"], message: "Plan ready.\n\n- one\n- two" }, "Message sent.");
const EDIT = finished("edit", "edit_context", { operations: [] }, TABLE);
const METER = finished("meter", "context_meter", {}, "You have used 5k tokens out of 272k available (used 2%).");
const owners: Record<string, ToolRenderers> = { team_send_message: teamSend(["builder", "reviewer"]), edit_context: statsTool("Edit Context"), context_meter: meter, read: teamSend(["read"]) };

/** A finished Code Mode row over captured calls, drawn by Pretty Codemode with `lookup` as the renderer lookup. */
function codemodeRow(run: CapturedRun | undefined | (() => CapturedRun | undefined), lookup: (toolName: string) => ToolRenderers | undefined, { expanded = true, code = "text('x');", ui = { requestRender() {} } } = {}): ToolExecutionComponent {
  const calls = (typeof run === "function" ? run() : run)?.calls ?? [];
  const renderers = createCodemodeRenderers(typeof run === "function" ? run : () => run, codemodeRenderers, highlighter.highlight, createPreviewWindow(), lookup);
  const component = new ToolExecutionComponent("codemode", "root", { code }, { showImages: false }, renderers, ui as unknown as TUI, "/tmp");
  component.setArgsComplete();
  component.markExecutionStarted();
  const details = { calls: calls.map(call => ({ id: call.toolCallId, name: call.toolName, args: JSON.stringify(call.args), status: call.status === "running" ? "ok" : call.status })) };
  component.updateResult({ content: [{ type: "text", text: "done" }], details, isError: false, durationMs: 1900 } as never);
  component.setExpanded(expanded);
  return component;
}
const byOwner = (toolName: string): ToolRenderers | undefined => owners[toolName];
const nobody = (): undefined => undefined;
const plain = (lines: string[]): string[] => lines.map(line => stripVTControlCharacters(line));
/** The rows between the nested-tools heading and the script output, without the row's one-column padding. */
const nested = (lines: string[]): string[] => {
  const shown = plain(lines);
  return shown.slice(shown.findIndex(line => line.includes("Nested tools")) + 1, shown.findIndex(line => line.includes("Script output"))).map(line => line.slice(1).trimEnd());
};

test("a nested Team call draws its owner's rows, exactly as its direct row does, through the extension's renderer lookup", async () => {
  const handlers = new Map<string, ((event: Record<string, unknown>) => void)[]>();
  let resolver: ((name: string, next: () => ToolRenderers) => ToolRenderers) | undefined;
  const pi = {
    on: (name: string, handler: (event: Record<string, unknown>) => void) => handlers.set(name, [...handlers.get(name) ?? [], handler]),
    registerToolRenderer: (registered: typeof resolver) => { resolver = registered; },
    events: createEventBus(),
  } as unknown as ExtensionAPI;
  await prettyCodemode(pi);
  pi.events.on(RENDERERS_CHANNEL, request => { (request as RenderersRequest).renderers = owners[(request as RenderersRequest).toolName]; });
  const emit = (event: Record<string, unknown>): void => { for (const handler of handlers.get(event.type as string) ?? []) handler(event); };
  emit({ type: "tool_execution_start", toolCallId: "root", toolName: "codemode", args: {} });
  emit({ type: "tool_execution_start", toolCallId: "send", parentToolCallId: "root", toolName: "team_send_message", args: SEND.args });
  emit({ type: "tool_execution_end", toolCallId: "send", toolName: "team_send_message", result: SEND.result, isError: false, durationMs: 300 });
  const final = { content: [{ type: "text" as const, text: "done" }], details: { calls: [{ id: "send", name: "team_send_message", args: "", status: "ok" }] }, isError: false };
  emit({ type: "tool_execution_end", toolCallId: "root", toolName: "codemode", result: final, isError: false, durationMs: 1900 });
  const row = new ToolExecutionComponent("codemode", "root", { code: "text('x');" }, { showImages: false }, resolver!("codemode", () => codemodeRenderers), { requestRender() {} } as unknown as TUI, "/tmp");
  row.updateResult({ ...final, durationMs: 1900 }, false);
  row.setExpanded(true);
  const direct = new ToolExecutionComponent("team_send_message", "direct", SEND.args, { showImages: false, outputPad: 0 }, owners.team_send_message, { requestRender() {} } as unknown as TUI, "/tmp");
  direct.updateResult({ ...SEND.result!, isError: false, durationMs: 300 }, false);
  direct.setExpanded(true);
  const shown = nested(row.render(100));
  const directRows = plain(direct.render(98)).map(line => line.trimEnd());
  assert.deepEqual(shown.slice(0, directRows.length), directRows, "the nested rows must be the direct row's rows");
  assert.match(shown.join("\n"), /● Team Send → reviewer[^\n]*\n▌ Plan ready\.\n▌\n▌ - one/);
  assert.doesNotMatch(shown.join("\n"), /team_send_message \{/, "an answered lookup must replace today's name and JSON row");
});

test("an expanded toggle is its direct row: the header, then the table behind the owner's faint rule, drawn once", () => {
  for (const width of [100, 46]) {
    const lines = codemodeRow({ calls: [EDIT], incomplete: false }, byOwner).render(width);
    const direct = new ToolExecutionComponent("edit_context", "direct", EDIT.args, { showImages: false, outputPad: 0 }, owners.edit_context, { requestRender() {} } as unknown as TUI, "/tmp");
    direct.updateResult({ ...EDIT.result!, isError: false, durationMs: 300 }, false);
    direct.setExpanded(true);
    const directRows = plain(direct.render(width - 2)).map(line => line.trimEnd());
    assert.deepEqual(nested(lines).slice(0, directRows.length), directRows, `at ${width}, the nested rows must be the direct row's rows`);
  }
  const lines = codemodeRow({ calls: [EDIT], incomplete: false }, byOwner).render(100);
  assert.deepEqual(nested(lines).slice(0, 5), ["", "● Edit Context · dry run · 6 entries changed", "│ change        count  alone, est.", "│ fold          1      ~3.9k", "│ dropThinking  1      ~21"]);
  const rule = lines.find(line => stripVTControlCharacters(line).includes("│ fold"))!;
  assert.ok(rule.includes(themeModule.theme.fg("borderMuted", "│")), `the rule must be borderMuted: ${JSON.stringify(rule)}`);
  assert.ok(!nested(lines).some(line => line.startsWith("│ │")), "Code Mode must not add a second rule");
});

test("a collapsed Code Mode row without an intent shows each toggle's header line only", () => {
  const shown = nested(codemodeRow({ calls: [EDIT, METER], incomplete: false }, byOwner, { expanded: false }).render(100));
  assert.deepEqual(shown.filter(line => line), ["● Edit Context · dry run · 6 entries changed", "● Context Meter ━━━━──────  2% used · 5k of 272k · 267k left"]);
});

test("Context Meter nested is one line: its full form at 100 columns and its own short form at 46", () => {
  assert.deepEqual(nested(codemodeRow({ calls: [METER], incomplete: false }, byOwner).render(100)), ["", "● Context Meter ━━━━──────  2% used · 5k of 272k · 267k left", ""]);
  assert.deepEqual(nested(codemodeRow({ calls: [METER], incomplete: false }, byOwner).render(46)), ["", "● 2% used · 267k left", ""]);
});

test("an expanded toggle's error is its direct look C row: the first line in the header, the rest 2 columns in", () => {
  const failed = finished("failed", "edit_context", {}, "No edits applied\nbecause call x would lose its result", { status: "error" });
  assert.deepEqual(nested(codemodeRow({ calls: [failed], incomplete: false }, byOwner).render(100)).slice(1, 3), ["● Edit Context · No edits applied", "  because call x would lose its result"]);
  assert.deepEqual(nested(codemodeRow({ calls: [failed], incomplete: false }, byOwner, { expanded: false }).render(100)).filter(line => line), ["● Edit Context · No edits applied"]);
});

const FALLBACKS: Record<string, [CapturedRun | undefined, (toolName: string) => ToolRenderers | undefined]> = {
  "a saved row": [undefined, byOwner],
  "no owner answering": [{ calls: [SEND, EDIT], incomplete: false }, () => undefined],
  "a default-shell owner": [{ calls: [SEND, EDIT], incomplete: false }, name => owners[name] && { ...owners[name], renderShell: "default" }],
  "a cancelled call": [{ calls: [{ ...SEND, status: "cancelled" }, { ...EDIT, status: "cancelled" }], incomplete: false }, byOwner],
  "a finished call with no result": [{ calls: [{ ...SEND, result: undefined }, { ...EDIT, result: undefined }], incomplete: false }, byOwner],
  "a core tool, even when something answers for it": [{ calls: [finished("read", "read", { path: "a.ts" }, "const a = 1;")], incomplete: false }, byOwner],
};
for (const [name, [run, lookup]] of Object.entries(FALLBACKS)) {
  test(`today's row, byte for byte: ${name}`, () => {
    for (const expanded of [true, false]) {
      assert.deepEqual(codemodeRow(run, lookup, { expanded }).render(100), codemodeRow(run, nobody, { expanded }).render(100));
    }
  });
}

test("an owner renderer that throws, while drawing or later, leaves today's row, logs nothing and is not retried", () => {
  const run = { calls: [SEND, EDIT], incomplete: false };
  const today = codemodeRow(run, nobody).render(100);
  const throwing = (where: "renderCall" | "renderResult" | "render"): ((toolName: string) => ToolRenderers | undefined) => {
    let calls = 0;
    const boom = (): never => { calls += 1; throw new Error(`owner ${where} failed`); };
    const owner = (toolName: string): ToolRenderers | undefined => {
      const renderers = owners[toolName];
      if (!renderers) return undefined;
      if (where === "render") return { ...renderers, renderResult: () => ({ invalidate() {}, render: boom }) };
      return { ...renderers, [where]: boom };
    };
    Object.defineProperty(owner, "calls", { get: () => calls });
    return owner;
  };
  const errors: unknown[] = [];
  const error = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  try {
    for (const where of ["renderCall", "renderResult", "render"] as const) {
      const lookup = throwing(where);
      const row = codemodeRow(run, lookup);
      assert.deepEqual(row.render(100), today, `a throwing ${where} must draw today's row`);
      const before = (lookup as unknown as { calls: number }).calls;
      row.invalidate();
      assert.deepEqual(row.render(100), today, `a throwing ${where} must still draw today's row after a redraw`);
      assert.equal((lookup as unknown as { calls: number }).calls, before, `a fallen-back ${where} must not be retried on every draw`);
    }
  } finally {
    console.error = error;
  }
  assert.deepEqual(errors, [], "nothing may be logged over the TUI");
});

test("with two owners that know different rosters, the nested row names only the one that answered", () => {
  const answering = teamSend(["builder", "reviewer"]);
  const silent = teamSend(["ghost"]);
  const lookup = (toolName: string): ToolRenderers | undefined => {
    const request: RenderersRequest = { toolName };
    for (const [owned, renderers] of [[["team_send_message"], answering], [["team_spawn"], silent]] as const) if (owned.includes(toolName)) request.renderers = renderers;
    return request.renderers;
  };
  const shown = nested(codemodeRow({ calls: [SEND], incomplete: false }, lookup).render(100)).join("\n");
  assert.match(shown, /roster builder\+reviewer/);
  assert.doesNotMatch(shown, /ghost/);
});

test("a theme change recolors the owned rows", () => {
  const run = { calls: [SEND, EDIT, METER], incomplete: false };
  const row = codemodeRow(run, byOwner);
  const dark = row.render(100);
  try {
    initTheme("light", false);
    row.invalidate();
    const light = row.render(100);
    assert.notDeepEqual(light, dark, "the themes must draw differently");
    assert.deepEqual(light, codemodeRow(run, byOwner).render(100), "after a theme change, a redraw must match a fresh render");
  } finally {
    initTheme("dark", false);
  }
});

test("a second draw at the same width makes no owner renderer calls, and the first draw does not invalidate its own row", () => {
  let requests = 0;
  const row = codemodeRow({ calls: [SEND, EDIT, METER], incomplete: false }, byOwner, { ui: { requestRender: () => { requests += 1; } } });
  const before = requests;
  row.render(100);
  assert.equal(requests, before, "drawing the owned rows must not ask to repaint the Code Mode row");
  ownerCalls = 0;
  row.render(100);
  assert.equal(ownerCalls, 0);
  row.invalidate();
  const redrawn = row.render(100);
  assert.equal(ownerCalls, 0, "a full redraw without a theme change must reuse the owned rows");
  assert.deepEqual(redrawn, codemodeRow({ calls: [SEND, EDIT, METER], incomplete: false }, byOwner).render(100), "and still match a fresh render");
});

test("a running child's newer partial result redraws, and an owner's own repaint request reaches the Code Mode row", () => {
  let requests = 0;
  let invalidateOwned: (() => void) | undefined;
  const live: ToolRenderers = {
    ...owners.team_send_message,
    renderResult: (partial, _options, _theme, context) => { invalidateOwned = context.invalidate; return new Text(`partial: ${textOf(partial)}`, 0, 0); },
  };
  let run: CapturedRun = { calls: [{ ...SEND, status: "running", result: result("first") }], incomplete: false };
  const row = codemodeRow(() => run, name => name === "team_send_message" ? live : undefined, { ui: { requestRender: () => { requests += 1; } } });
  assert.match(nested(row.render(100)).join("\n"), /partial: first/);
  run = { calls: [{ ...SEND, status: "running", result: result("second") }], incomplete: false };
  row.invalidate();
  assert.match(nested(row.render(100)).join("\n"), /partial: second/);
  const before = requests;
  invalidateOwned!();
  assert.equal(requests, before + 1, "the owner's repaint request must reach the Code Mode row");
});

test("256 captured calls under collapsed rows with an intent make no owner renderer calls", () => {
  const calls = Array.from({ length: 256 }, (_, index) => ({ ...[SEND, EDIT, METER][index % 3]!, toolCallId: `call-${index}` }));
  ownerCalls = 0;
  let lookups = 0;
  for (let index = 0; index < 32; index++) {
    const row = codemodeRow({ calls, incomplete: false }, name => { lookups += 1; return owners[name]; }, { expanded: false, code: "// intent: tidy context\ntext('x');" });
    row.invalidate();
    assert.ok(row.render(100).every(line => visibleWidth(line) <= 100));
  }
  assert.equal(ownerCalls, 0);
  assert.equal(lookups, 0);
});
