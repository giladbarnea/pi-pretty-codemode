import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { createEventBus, initTheme, ToolExecutionComponent, type ExtensionAPI, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import prettyCodemode from "../index.ts";

const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { codemodeRenderers }: { codemodeRenderers: ToolRenderers } = await import(new URL("extensions/codemode/renderer.js", packageRoot).href);
const { createToolHtmlRenderer } = await import(new URL("core/export-html/tool-renderer.js", packageRoot).href);
const { theme } = await import(new URL("modes/interactive/theme/theme.js", packageRoot).href);
initTheme("dark", false);
const WIDTH = 100;

type Handler = (event: Record<string, unknown>, context: unknown) => unknown;
type Entry = Record<string, unknown>;
type Session = {
  view(index: number, options?: { intent?: boolean; expanded?: boolean; live?: boolean }): ToolExecutionComponent;
  replay(index: number, status?: "ok" | "error" | "pending"): ToolExecutionComponent;
  emit(type: string, entries: Entry[]): void;
  renderers: ToolRenderers;
};

const code = (index: number): string => `text({run:${index}});`;
const toolCallId = (index: number): string => `call-${index}`;
const finished = { content: [{ type: "text" as const, text: "done" }], details: { calls: [] }, isError: false, durationMs: 10 };

/** Saved entries as Pi's chat rebuild reads them: assistant tool calls, interleaved with another tool and a user turn. */
function entries(indexes: Iterable<number>): Entry[] {
  return Array.from(indexes).flatMap(index => [
    { type: "message", id: `user-${index}`, message: { role: "user", content: "go" } },
    { type: "message", id: `assistant-${index}`, message: { role: "assistant", content: [
      { type: "toolCall", id: `read-${index}`, name: "read", arguments: { path: "x" } },
      { type: "toolCall", id: toolCallId(index), name: "codemode", arguments: { code: code(index) } },
    ] } },
    { type: "message", id: `result-${index}`, message: { role: "toolResult", toolCallId: toolCallId(index), toolName: "codemode", content: finished.content } },
  ]);
}

async function session(): Promise<Session> {
  const handlers = new Map<string, Handler[]>();
  let resolver: ((name: string, next: () => ToolRenderers) => ToolRenderers) | undefined;
  const pi = {
    on: (name: string, handler: Handler) => handlers.set(name, [...handlers.get(name) ?? [], handler]),
    registerToolRenderer: (registered: typeof resolver) => { resolver = registered; },
    events: createEventBus(),
  } as unknown as ExtensionAPI;
  await prettyCodemode(pi);
  const renderers = resolver!("codemode", () => codemodeRenderers);
  const ui = { requestRender() {} } as TUI;
  return {
    renderers,
    emit(type, saved) {
      const context = { sessionManager: { buildContextEntries: () => saved } };
      for (const handler of handlers.get(type) ?? []) handler({ type }, context);
    },
    replay(index, status = "ok") {
      // As Pi's renderSessionItems draws saved history: no live tool events and no setArgsComplete.
      const component = new ToolExecutionComponent("codemode", toolCallId(index), { code: code(index) }, { showImages: false }, renderers, ui, process.cwd());
      component.setExpanded(true);
      if (status === "ok") component.updateResult(finished);
      if (status === "error") component.updateResult({
        content: [{ type: "text", text: "Operation aborted" }], details: {}, isError: true,
      });
      return component;
    },
    view(index, { intent = false, expanded = true, live = true } = {}) {
      if (live) for (const handler of handlers.get("tool_execution_start") ?? []) handler({ type: "tool_execution_start", toolCallId: toolCallId(index), toolName: "codemode", args: {} }, {});
      const source = intent ? `// intent: Live call ${index}\n${code(index)}` : code(index);
      const component = new ToolExecutionComponent("codemode", toolCallId(index), { code: source }, { showImages: false }, renderers, ui, process.cwd());
      component.setArgsComplete();
      component.updateResult(finished);
      component.setExpanded(expanded);
      return component;
    },
  };
}

function caption(component: ToolExecutionComponent): "preview" | "original" {
  const rows = stripVTControlCharacters(component.render(WIDTH).join("\n"));
  assert.match(rows, /┌─ JavaScript/, "an expanded Code Mode call must show its JavaScript");
  return rows.includes("JavaScript formatted") ? "preview" : "original";
}

const captions = (components: ToolExecutionComponent[]): string[] => components.map(caption);
const expected = (original: number, preview: number): string[] => [...Array(original).fill("original"), ...Array(preview).fill("preview")];

test("a rebuilt chat formats only the newest 256 Code Mode calls and shows older ones as written", async () => {
  const chat = await session();
  chat.emit("session_start", entries(Array.from({ length: 300 }, (_, index) => index)));
  const components = Array.from({ length: 300 }, (_, index) => chat.replay(index));
  assert.deepEqual(captions(components), expected(44, 256));
  const oldest = stripVTControlCharacters(components[0].render(WIDTH).join("\n"));
  assert.match(oldest, /text\(\{run:0\}\);/, "an older call must show its original JavaScript");
  for (const component of components) component.setExpanded(false);
  for (const component of components) component.setExpanded(true);
  assert.deepEqual(captions(components), expected(44, 256), "collapse and expand must keep the same cutoff");
});

test("other tools and user turns do not count toward the cutoff", async () => {
  const chat = await session();
  chat.emit("session_start", entries(Array.from({ length: 256 }, (_, index) => index)));
  const components = Array.from({ length: 256 }, (_, index) => chat.replay(index));
  assert.deepEqual(captions(components), expected(0, 256));
});

test("a new call that crosses the cutoff shows the oldest preview as written again", async () => {
  const chat = await session();
  chat.emit("session_start", entries(Array.from({ length: 256 }, (_, index) => index)));
  const components = Array.from({ length: 256 }, (_, index) => chat.view(index));
  assert.deepEqual(captions(components), expected(0, 256));
  components.push(chat.view(256));
  assert.deepEqual(captions(components), expected(1, 256), "the 257th call must move the oldest call past the cutoff");
  components.push(chat.view(257));
  assert.deepEqual(captions(components), expected(2, 256));
});

test("navigating to a shorter branch restores previews for the calls that are newest again", async () => {
  const chat = await session();
  chat.emit("session_start", entries(Array.from({ length: 300 }, (_, index) => index)));
  const first = Array.from({ length: 300 }, (_, index) => chat.replay(index));
  assert.deepEqual(captions(first), expected(44, 256));
  chat.emit("session_tree", entries(Array.from({ length: 100 }, (_, index) => index)));
  const rebuilt = Array.from({ length: 100 }, (_, index) => chat.replay(index));
  assert.deepEqual(captions(rebuilt), expected(0, 100));
});

test("a fork or resume rebuilds the cutoff from its own history", async () => {
  const chat = await session();
  chat.emit("session_start", entries(Array.from({ length: 10 }, (_, index) => index)));
  Array.from({ length: 10 }, (_, index) => chat.replay(index));
  chat.emit("session_start", entries(Array.from({ length: 260 }, (_, index) => index)));
  const resumed = Array.from({ length: 260 }, (_, index) => chat.replay(index));
  assert.deepEqual(captions(resumed), expected(4, 256));
});

test("live calls drawn collapsed behind an intent keep their chat order when expanded", async () => {
  const chat = await session();
  const components = Array.from({ length: 300 }, (_, index) => chat.view(index, { intent: index % 2 === 0, expanded: false }));
  for (const component of components) component.setExpanded(true);
  assert.deepEqual(captions(components), expected(44, 256));
});

test("exporting saved calls outside the chat leaves the chat's previews as they are", async () => {
  const chat = await session();
  chat.emit("session_start", entries(Array.from({ length: 100 }, (_, index) => index)));
  const live = Array.from({ length: 10 }, (_, index) => chat.view(1000 + index));
  assert.deepEqual(captions(live), expected(0, 10));
  // Pi's /export renders every saved entry, including abandoned branches and calls compacted out of the chat.
  const exporter = createToolHtmlRenderer({ getToolRenderers: (name: string) => name === "codemode" ? chat.renderers : undefined, theme, cwd: process.cwd() });
  for (let index = 0; index < 300; index++) exporter.renderCall(`exported-${index}`, "codemode", { code: code(index) });
  for (const component of live) component.invalidate();
  assert.deepEqual(captions(live), expected(0, 10), "an export must not move live calls past the cutoff");
});

test("a reload draws at most one extra time for each newly eligible preview", async () => {
  const chat = await session();
  const renderCall = chat.renderers.renderCall!;
  let calls = 0;
  chat.renderers.renderCall = (...args) => { calls++; return renderCall(...args); };
  // In-process /resume, /fork, /clone and /reload draw the chat before session_start.
  const replayed = Array.from({ length: 300 }, (_, index) => chat.replay(index));
  chat.emit("session_start", entries(Array.from({ length: 300 }, (_, index) => index)));
  assert.ok(calls <= 3 * 300 + 256, `only Pi's three initial draws and at most 256 preview redraws are allowed, saw ${calls}`);
  assert.deepEqual(captions(replayed), expected(44, 256));
});

test("failed saved calls show the error and keep their original JavaScript", async () => {
  const chat = await session();
  const replayed = [chat.replay(0, "error"), chat.replay(1, "pending"), chat.replay(2)];
  chat.emit("session_start", entries([0, 1, 2]));
  const failure = stripVTControlCharacters(replayed[0].render(WIDTH).join("\n"));
  assert.match(failure, /Operation aborted/, "the saved failure must remain readable even without nested details");
  assert.deepEqual(captions(replayed), ["original", "original", "preview"]);
});
