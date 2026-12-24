// Measure a reload of expanded history, a resize and steady-state invalidation. Every script made four nested calls. From the repository root: bun bench/saved-history.ts
import { stripVTControlCharacters } from "node:util";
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
  const nested = (index: number) => [
    { name: "read", arguments: { path: `src/module-${index}.ts`, offset: 40, limit: 80 } },
    { name: "bash", arguments: { command: `cd ~/dev/project-${index} && rg -n "pattern${index}" src/ | sort | uniq -c | head -20` } },
    { name: "bash", arguments: { command: `for file in src/*.ts; do\n  printf '%s\\n' "$file" >> /tmp/list-${index}\ndone\npython3 - <<'PY'\nimport sys\nprint(${index}, file=sys.stderr)\nPY` } },
    { name: "edit", arguments: { path: `src/module-${index}.ts`, edits: [{ oldText: `const value = ${index};\nexport default value;`, newText: `const value = ${index + 1};\nexport default value;` }] } },
  ].map((call, child) => ({ ...call, id: `call-${index}/${child + 1}`, status: "ok" as const, durationMs: 3 }));
  const entries = Array.from({ length: calls }, (_, index) => ({ type: "message", message: { role: "assistant", content: [{
    type: "toolCall", id: `call-${index}`, name: "codemode", arguments: {
      code: `// intent: Summarize build status ${index}\nconst projects=["alpha","beta","gamma"];const results=[];\nfor(const project of projects){const r=await tools.bash({command: \`echo \${project}\`});results.push({project,ok:!r.isError});}\ntext({run:${index},results});`,
    },
  }] } }));
  const saved = entries.flatMap((entry, index) => [entry, { type: "message", message: { role: "toolResult", toolCallId: `call-${index}`, toolName: "codemode", nestedCalls: { calls: nested(index), complete: true } } }]);
  const started = performance.now();
  const components = entries.map(({ message: { content: [{ id, arguments: args }] } }, index) => {
    const component = new ToolExecutionComponent("codemode", id, args, { showImages: false }, renderers, ui, process.cwd());
    component.setExpanded(true);
    component.updateResult({
      content: [{ type: "text", text: "Script completed\nWall time 0.011 seconds\nOutput:\n" }, { type: "text", text: `{"run":${index},"ok":true}` }],
      details: { calls: nested(index).map(({ arguments: args, ...call }) => ({ ...call, args: JSON.stringify(args).slice(0, 200) })) },
      isError: false, durationMs: 11,
    });
    return component;
  });
  for (const handler of handlers) handler({ type: "session_start" }, { sessionManager: { buildContextEntries: () => saved } });
  const first = components.flatMap(component => component.render(width));
  const reloadMs = performance.now() - started;
  const beforeResize = performance.now();
  for (const component of components) component.render(width - 1);
  const resizeMs = performance.now() - beforeResize;
  for (const component of components) component.render(width);
  const durations = Array.from({ length: frames }, () => {
    const before = performance.now();
    for (const component of components) {
      component.invalidate();
      component.render(width);
    }
    return performance.now() - before;
  }).sort((left, right) => left - right);
  for (const component of components) component.setExpanded(false);
  const beforeCollapsed = performance.now();
  for (const component of components) {
    component.invalidate();
    component.render(width);
  }
  const collapsedMs = performance.now() - beforeCollapsed;
  rows.push({ calls, "reload ms": +reloadMs.toFixed(1), "resize ms": +resizeMs.toFixed(1), "collapsed redraw ms": +collapsedMs.toFixed(1), "redraw ms (median)": +durations[Math.floor(frames / 2)].toFixed(1),
    "previews": first.filter(row => stripVTControlCharacters(row).includes("JavaScript formatted")).length, "script boxes": first.filter(row => row.includes("Script output")).length });
}
console.log(`Pi ${VERSION}, Bun ${Bun.version}`);
console.table(rows);
