import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { createEventBus, initTheme, ToolExecutionComponent, type ExtensionAPI, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { NestedToolCallRecord } from "@earendil-works/pi-ai";
import { Text, type TUI } from "@earendil-works/pi-tui";
import prettyCodemode from "../index.ts";
import { RENDERERS_CHANNEL, type RenderersRequest } from "../src/renderers/owned.ts";
import { takeWork } from "../bench/work-counter.ts";

const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { codemodeRenderers }: { codemodeRenderers: ToolRenderers } = await import(new URL("extensions/codemode/renderer.js", packageRoot).href);
initTheme("dark", false);

type Handler = (event: Record<string, unknown>, context: unknown) => unknown;
type Child = Omit<NestedToolCallRecord, "id">;
const ok = (name: string, args: Record<string, unknown>, more: Partial<Child> = {}): Child => ({ name, arguments: args as never, status: "ok", durationMs: 1200, ...more });

/** Simple Team's Team Send, reduced to what a row shows: whom it went to, and the message. */
const teamSend = {
  renderShell: "self",
  renderCall: () => new Text("", 0, 0),
  renderResult: (_result, _options, _theme, context) => new Text(`● Team Send → ${context.args.targets.join(", ")}\n▌ ${context.args.message}`, 0, 0),
} as ToolRenderers;

/** One finished script as Pi keeps it: a display list cut at 200 characters, and the nested-call record on the message. */
function script(id: string, children: Child[]) {
  const calls = children.map((child, index) => ({
    id: `${id}/${index + 1}`, name: child.name, args: JSON.stringify(child.arguments ?? {}).slice(0, 200),
    status: child.status === "unfinished" ? "cancelled" : child.status, durationMs: child.durationMs, ...(child.error ? { error: child.error } : {}),
  }));
  const message = {
    role: "toolResult", toolCallId: id, toolName: "codemode", content: [{ type: "text" as const, text: "done" }], details: { calls }, isError: false, durationMs: 1400,
    nestedCalls: { calls: children.map((child, index) => ({ id: `${id}/${index + 1}`, ...child })), complete: true },
  };
  const entries = [
    { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id, name: "codemode", arguments: { code: "text('done');" } }] } },
    { type: "message", message },
  ];
  return { id, children, message, entries };
}
type Script = ReturnType<typeof script>;

async function mount() {
  const handlers = new Map<string, Handler[]>();
  let resolver: ((name: string, next: () => ToolRenderers) => ToolRenderers) | undefined;
  const pi = {
    on: (name: string, handler: Handler) => handlers.set(name, [...handlers.get(name) ?? [], handler]),
    registerToolRenderer: (registered: typeof resolver) => { resolver = registered; },
    events: createEventBus(),
  } as unknown as ExtensionAPI;
  await prettyCodemode(pi);
  pi.events.on(RENDERERS_CHANNEL, request => { if ((request as RenderersRequest).toolName === "team_send_message") (request as RenderersRequest).renderers = teamSend; });
  const emit = (event: Record<string, unknown>, entries: unknown[] = []): void => {
    for (const handler of handlers.get(event.type as string) ?? []) handler(event, { sessionManager: { buildContextEntries: () => entries } });
  };
  const renderers = resolver!("codemode", () => codemodeRenderers);
  return {
    emit,
    /** A row as Pi draws saved history: no live events. */
    row({ id, message }: Script, { expanded = true, code = "text('done');" } = {}): ToolExecutionComponent {
      const row = new ToolExecutionComponent("codemode", id, { code }, { showImages: false }, renderers, { requestRender() {} } as unknown as TUI, "/tmp");
      row.setExpanded(expanded);
      row.updateResult(message);
      return row;
    },
    /** Run a script live, as Pi reports it: nested events, the script's end, then its message with the record. */
    run({ id, message, children }: Script, result = "live result"): void {
      emit({ type: "tool_execution_start", toolCallId: id, toolName: "codemode", args: {} });
      children.forEach((child, index) => {
        emit({ type: "tool_execution_start", toolCallId: `${id}/${index + 1}`, parentToolCallId: id, toolName: child.name, args: child.arguments });
        emit({ type: "tool_execution_end", toolCallId: `${id}/${index + 1}`, toolName: child.name, isError: child.status === "error", durationMs: child.durationMs,
          result: { content: [{ type: "text", text: child.error ?? result }], details: undefined } });
      });
      emit({ type: "tool_execution_end", toolCallId: id, toolName: "codemode", result: message, isError: false, durationMs: 1400 });
      emit({ type: "message_end", message });
    },
  };
}

const plain = (row: ToolExecutionComponent, width = 100): string[] => row.render(width).map(line => stripVTControlCharacters(line).slice(1).trimEnd());
const nested = (row: ToolExecutionComponent, width = 100): string[] => {
  const lines = plain(row, width);
  return lines.slice(lines.findIndex(line => line.startsWith("Nested tools")) + 1, lines.indexOf("Script output"));
};
/** Without box edges, which only depend on the width. */
const inside = (lines: string[]): string[] => lines.map(line => line.replace(/ *│$/, "")).filter(line => line && !/^[┌└]/.test(line));

const everyLook = script("looks", [
  ok("read", { path: "src/checkout.ts" }),
  ok("edit", { path: "src/checkout.ts", edits: [{ oldText: "  const tax = 1;\n  let cents = 0;", newText: "  const tax = 1;\n  let cents = 5;\n  let items = 0;" }] }),
  ok("write", { path: "src/tax.ts", content: "export const TAX = 0.18;\nexport const NAME = 'vat';\n" }),
  ok("team_status", {}),
  ok("bash", { command: "bun test 2>&1 | tail -40" }),
  ok("team_send_message", { targets: ["reviewer"], message: "Please review." }),
]);
const EVERY_LOOK = [
  "✓ Read src/checkout.ts · 1.2s", "result not saved",
  "✓ Edit src/checkout.ts · 1.2s", "│      const tax = 1;", "│ -    let cents = 0;", "│ +    let cents = 5;", "│ +    let items = 0;",
  "✓ Write src/tax.ts · 1.2s", "│ 1 │ export const TAX = 0.18;", "│ 2 │ export const NAME = 'vat';",
  "✓ team_status {} 1.2s",
  "● Bash bun test 2>&1 | tail -40", "✓ · 1.2s · output not saved",
  "● Team Send → reviewer", "▌ Please review.",
];

test("a resumed session's expanded script draws each saved call in its usual look, in order, and names what Pi did not save", async () => {
  const chat = await mount();
  chat.emit({ type: "session_start" }, everyLook.entries);
  const shown = nested(chat.row(everyLook));
  assert.deepEqual(inside(shown), EVERY_LOOK);
  assert.ok(shown.some(line => /^┌─ \+2 -1 ─/.test(line)), "the edit must count its changed lines, not its unchanged ones");
  assert.ok(shown.some(line => /^┌─ 2 lines ─/.test(line)), "the write must count its lines");
  assert.ok(plain(chat.row(everyLook)).includes("Nested tools · 6 calls"));
});

test("a reload draws the chat before session_start: the looks return once Pi's records can be read", async () => {
  const chat = await mount();
  const row = chat.row(everyLook);
  assert.match(nested(row).join("\n"), /✓ read \{"path":"src\/checkout\.ts"\}/, "without a record there is only today's line");
  chat.emit({ type: "session_start" }, everyLook.entries);
  assert.deepEqual(inside(nested(row)), EVERY_LOOK);
});

test("a script pushed out by 32 newer ones keeps its looks, also when only the width changes", async () => {
  const chat = await mount();
  chat.emit({ type: "session_start" });
  chat.run(everyLook);
  const row = chat.row(everyLook);
  assert.match(nested(row).join("\n"), /live result/);
  for (let index = 0; index < 32; index++) chat.run(script(`newer-${index}`, [ok("read", { path: "x.ts" })]));
  assert.deepEqual(inside(nested(row, 90)), EVERY_LOOK);
  row.invalidate();
  assert.deepEqual(inside(nested(row)), EVERY_LOOK);
});

test("only the newest 256 scripts get the looks back; the next script returns the oldest of them to today's lines", async () => {
  const saved = Array.from({ length: 257 }, (_, index) => script(`old-${index}`, [ok("read", { path: `${index}.ts` })]));
  const chat = await mount();
  chat.emit({ type: "session_start" }, saved.flatMap(one => one.entries));
  const rows = saved.slice(0, 3).map(one => chat.row(one));
  const shown = (): string[] => rows.map(row => nested(row).filter(Boolean).join(" "));
  assert.deepEqual(shown(), ['✓ read {"path":"0.ts"} 1.2s', "✓ Read 1.ts · 1.2s result not saved", "✓ Read 2.ts · 1.2s result not saved"]);
  chat.run(script("newer", []));
  assert.deepEqual(shown(), ['✓ read {"path":"0.ts"} 1.2s', '✓ read {"path":"1.ts"} 1.2s', "✓ Read 2.ts · 1.2s result not saved"]);
});

test("a failed call whose whole error was saved looks as it did live", async () => {
  const failed = script("failed", [
    ok("bash", { command: "exit 3" }, { status: "error", error: "no such table\n\nCommand exited with code 3" }),
    ok("read", { path: "gone.ts" }, { status: "error", error: "ENOENT: no such file" }),
    ok("team_send_message", { targets: ["reviewer"], message: "Hi" }, { status: "error", error: "Team is closed" }),
  ]);
  const live = await mount();
  live.run(failed);
  const saved = await mount();
  saved.emit({ type: "session_start" }, failed.entries);
  assert.match(nested(live.row(failed)).join("\n"), /✗ exit 3[\s\S]*no such table[\s\S]*ENOENT/);
  assert.deepEqual(saved.row(failed).render(100), live.row(failed).render(100));
});

const TODAY: Record<string, Child> = {
  "arguments Pi left out": { name: "write", argumentsBytes: 9000, status: "ok", durationMs: 5 },
  "an error Pi cut": ok("bash", { command: "npm test" }, { status: "error", error: "x".repeat(500) }),
  "a call the script did not wait for": ok("read", { path: "a.ts" }, { status: "unfinished" }),
  "a look that needs the result": ok("context_outline", {}),
};
for (const [name, child] of Object.entries(TODAY)) {
  test(`today's line, byte for byte: ${name}`, async () => {
    const saved = script("thin", [child, ok("list_wakes", {})]);
    const [chat, without] = [await mount(), await mount()];
    chat.emit({ type: "session_start" }, saved.entries);
    // The same chat without Pi's record.
    without.emit({ type: "session_start" }, saved.entries.slice(0, 1));
    assert.deepEqual(chat.row(saved).render(100), without.row(saved).render(100));
  });
}

test("a Team Send keeps today's line when no extension draws it", async () => {
  const saved = script("main", [ok("send_main_message", { message: "Done." })]);
  const chat = await mount();
  chat.emit({ type: "session_start" }, saved.entries);
  assert.deepEqual(nested(chat.row(saved)), ["", '✓ send_main_message {"message":"Done."} 1.2s', ""]);
});

test("an Edit whose texts were not strings shows the text Pi wrote", async () => {
  const saved = script("values", [ok("edit", { path: "a.json", edits: [{ oldText: 5, newText: null }, { oldText: 0, newText: true }] })]);
  const chat = await mount();
  chat.emit({ type: "session_start" }, saved.entries);
  assert.deepEqual(inside(nested(chat.row(saved))), ["✓ Edit a.json · 1.2s", "│ -  5", "│ +  null", "│    ...", "│ -  0", "│ +  true"]);
});

test("saved arguments cannot send terminal controls", async () => {
  const control = "\x1b]52;c;aGk=\x07\x1b[2J";
  const saved = script("controls", [
    ok("read", { path: `a${control}.ts` }), ok("write", { path: "b.ts", content: `one${control}` }), ok("bash", { command: `echo ${control}hi` }),
    ok("edit", { path: "c.ts", edits: [{ oldText: "x", newText: `y${control}` }] }),
  ]);
  const chat = await mount();
  chat.emit({ type: "session_start" }, saved.entries);
  const drawn = chat.row(saved).render(100).join("\n");
  assert.match(drawn, /output not saved/);
  assert.doesNotMatch(drawn, /\x1b\]52|\x1b\[2J|\x07/);
});

test("collapsed saved scripts do no work for their nested calls, and an expanded one highlights a command once", async () => {
  const saved = Array.from({ length: 300 }, (_, index) => script(`old-${index}`, [ok("bash", { command: `echo ${index}` })]));
  const chat = await mount();
  chat.emit({ type: "session_start" }, saved.flatMap(one => one.entries));
  const code = "// intent: Look around\ntext('done');";
  const rows = saved.map(one => chat.row(one, { expanded: false, code }));
  takeWork();
  for (const row of rows) row.render(100);
  assert.deepEqual(takeWork().parses, 0);
  rows[299].setExpanded(true);
  rows[299].render(100);
  assert.ok(takeWork().parses > 0, "the counter must see an expanded row's command");
  rows[299].invalidate();
  rows[299].render(100);
  assert.equal(takeWork().parses, 0);
});
