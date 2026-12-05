// Measure a reload of expanded history and steady-state invalidation. From the repository root: bun bench/saved-history.ts
import { VERSION, createEventBus, initTheme, ToolExecutionComponent, type ExtensionAPI, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import prettyCodemode from "../index.ts";

const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { codemodeRenderers }: { codemodeRenderers: ToolRenderers } = await import(new URL("extensions/codemode/renderer.js", packageRoot).href);
initTheme("dark", false);
const ui = { requestRender() {} } as TUI;
const width = 111;
const frames = 9;
const rows = [];
for (const calls of [300, 2048]) {
  type Handler = (event: unknown, context: unknown) => void;
  const handlers: Handler[] = [];
  let resolveRenderers: ((name: string, next: () => ToolRenderers) => ToolRenderers) | undefined;
  await prettyCodemode({
    on: (name: string, handler: Handler) => { if (name === "session_start") handlers.push(handler); },
    registerToolRenderer: (registered: typeof resolveRenderers) => { resolveRenderers = registered; },
    events: createEventBus(),
  } as unknown as ExtensionAPI);
  const renderers = resolveRenderers!("codemode", () => codemodeRenderers);
  const entries = Array.from({ length: calls }, (_, index) => ({ type: "message", message: { role: "assistant", content: [{
    type: "toolCall", id: `call-${index}`, name: "codemode", arguments: {
      code: `// intent: Summarize build status ${index}\nconst projects=["alpha","beta","gamma"];const results=[];\nfor(const project of projects){const r=await tools.bash({command: \`echo \${project}\`});results.push({project,ok:!r.isError});}\ntext({run:${index},results});`,
    },
  }] } }));
  const started = performance.now();
  const components = entries.map(({ message: { content: [{ id, arguments: args }] } }, index) => {
    const component = new ToolExecutionComponent("codemode", id, args, { showImages: false }, renderers, ui, process.cwd());
    component.setExpanded(true);
    component.updateResult({
      content: [{ type: "text", text: "Script completed\nWall time 0.011 seconds\nOutput:\n" }, { type: "text", text: `{"run":${index},"ok":true}` }],
      details: { calls: [{ id: `${id}/child`, status: "ok", name: "bash", args: '{"command":"echo alpha"}', durationMs: 3 }] },
      isError: false, durationMs: 11,
    });
    return component;
  });
  for (const handler of handlers) handler({ type: "session_start" }, { sessionManager: { buildContextEntries: () => entries } });
  const first = components.flatMap(component => component.render(width));
  const reloadMs = performance.now() - started;
  const durations = Array.from({ length: frames }, () => {
    const before = performance.now();
    for (const component of components) {
      component.invalidate();
      component.render(width);
    }
    return performance.now() - before;
  }).sort((left, right) => left - right);
  rows.push({ calls, "reload ms": +reloadMs.toFixed(1), "redraw ms (median)": +durations[Math.floor(frames / 2)].toFixed(1),
    "previews": first.filter(row => row.includes("JavaScript preview")).length, "script boxes": first.filter(row => row.includes("Script output")).length });
}
console.log(`Pi ${VERSION}, Bun ${Bun.version}`);
console.table(rows);
