// A long Pi session's Code Mode calls with nested Bash children, rendered through Pi's ToolExecutionComponent
// and the real extension factory, exactly as the interactive transcript does.
import { createEventBus, initTheme, ToolExecutionComponent, type ExtensionAPI, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import prettyCodemode from "../index.ts";

const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { codemodeRenderers }: { codemodeRenderers: ToolRenderers } = await import(new URL("extensions/codemode/renderer.js", packageRoot).href);
const python = Array.from({ length: 40 }, (_, index) => `    total += values[${index}] * ${index}  # weight ${index}`).join("\n");
const javascript = Array.from({ length: 30 }, (_, index) => `  PY${index}: { "id": ${index}, "label": "item ${index}" },`).join("\n");
const SHAPES: ((index: number) => string)[] = [
  index => `git status --short && git --no-pager log --oneline -${index % 9 + 1}`,
  index => `rg -n "pattern${index}" src/ | sort | uniq -c | head -20`,
  index => `for file in src/*.ts; do\n  printf '%s\\n' "$file" >> /tmp/list-${index}\ndone`,
  index => `cat > /tmp/script-${index}.py <<'PY'\nimport sys\nvalues = list(range(40))\ntotal = 0\nfor index in range(40):\n${python}\nprint(total, file=sys.stderr)\nPY\npython3 /tmp/script-${index}.py`,
  index => `node <<'JS'\nconst table = {\n${javascript}\n};\nconsole.log(Object.keys(table).length + ${index});\nJS`,
  index => `if [[ -f "$HOME/.config/app-${index}" ]]; then\n\tcat <<-'PY'\n\tprint("nested ${index}")\n\tPY\nfi`,
  index => `MODE=test env timeout 30 bash -c 'echo "$MODE" | tr a-z A-Z' ; echo "exit=$?" # case ${index}`,
];
export const CHILDREN_PER_CALL = SHAPES.length;

type Handler = (event: Record<string, unknown>) => unknown;
type Session = { components: ToolExecutionComponent[]; frame: () => string[] };

/** Mount finished Code Mode calls, each with one nested Bash child per shape, as a session shows them after Ctrl+O.
 * A null themeName keeps the current theme. */
export async function mountSession(calls: number, { width = 120, expanded = true, themeName = "dark", commands = SHAPES, code = "await tools.bash({command: 'x'});" }: { width?: number; expanded?: boolean; themeName?: string | null; commands?: ((index: number) => string)[]; code?: string } = {}): Promise<Session> {
  if (themeName) initTheme(themeName, false);
  const handlers = new Map<string, Handler[]>();
  let resolver: ((name: string, next: () => ToolRenderers) => ToolRenderers) | undefined;
  const pi = {
    on: (name: string, handler: Handler) => handlers.set(name, [...handlers.get(name) ?? [], handler]),
    registerToolRenderer: (registered: typeof resolver) => { resolver = registered; },
    events: createEventBus(),
  } as unknown as ExtensionAPI;
  await prettyCodemode(pi);
  const emit = (event: Record<string, unknown>): void => { for (const handler of handlers.get(event.type as string) ?? []) handler(event); };
  const renderers = resolver!("codemode", () => codemodeRenderers);
  const ui = { requestRender() {} } as TUI;
  const components = Array.from({ length: calls }, (_, call) => {
    const root = `root-${call}`;
    emit({ type: "tool_execution_start", toolCallId: root, toolName: "codemode", args: {} });
    const children = commands.map((shape, index) => ({ id: `${root}/bash-${index}`, command: shape(call * commands.length + index) }));
    for (const child of children) {
      emit({ type: "tool_execution_start", toolCallId: child.id, parentToolCallId: root, toolName: "bash", args: { command: child.command } });
      emit({ type: "tool_execution_end", toolCallId: child.id, toolName: "bash", result: { content: [{ type: "text", text: `ok ${child.id}\n` }], details: undefined }, isError: false, durationMs: 1200 });
    }
    const result = { content: [{ type: "text" as const, text: "done" }], details: { calls: children.map(child => ({ id: child.id, name: "bash", args: "", status: "ok" })) }, isError: false };
    emit({ type: "tool_execution_end", toolCallId: root, toolName: "codemode", result, isError: false, durationMs: 1500 });
    const component = new ToolExecutionComponent("codemode", root, { code }, { showImages: false }, renderers, ui, process.cwd());
    component.setArgsComplete();
    component.updateResult({ ...result, durationMs: 1500 }, false);
    component.setExpanded(expanded);
    return component;
  });
  /** Draw one frame after a transcript-wide invalidation (theme change, Ctrl+O, terminal colors), as Pi's TUI.invalidate() does. */
  const frame = (): string[] => components.flatMap(component => { component.invalidate(); return component.render(width); });
  return { components, frame };
}
