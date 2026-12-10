import { ToolExecutionComponent, type Theme, type ThemeColor, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import type { CapturedCall } from "../contract.ts";

/** The channel on Pi's shared event bus where the extension that registered a tool answers with that tool's definition. */
export const RENDERERS_CHANNEL = "pi-tool-renderers:lookup";
export type RenderersRequest = { toolName: string; renderers?: ToolRenderers };

/** Tools drawn as a toggle: collapsed, only the owner's header line; expanded, its direct row, whose body sits behind the owner's faint rule (Gilad, Dec 9). */
const TOGGLES = new Set(["context_outline", "context_read", "edit_context", "context_meter"]);

/** The foreground tokens owners draw with; any theme switch moves some of them. */
const OWNER_COLORS: readonly ThemeColor[] = ["accent", "border", "borderAccent", "borderMuted", "success", "error", "warning", "muted", "dim", "text", "toolTitle", "toolOutput", "mdCode", "mdQuote", "mdLink"];

type OwnedRow = { component?: ToolExecutionComponent; result?: unknown; expanded?: boolean; quiet: boolean; failed: boolean };
/** Owned rows of one Code Mode row, per nested call, kept in that row's renderer state. */
export type OwnedRows = Map<string, OwnedRow> & { colors?: string };
type Draw = { rows: OwnedRows; invalidate: () => void; cwd: string };

/** The owner's renderers, marking the row fallen back when one throws; Pi would otherwise swallow the throw and draw its own fallback. */
function guarded(renderers: ToolRenderers, row: OwnedRow): ToolRenderers {
  const guard = <Arguments extends unknown[]>(render: ((...args: Arguments) => Component) | undefined) => render && ((...args: Arguments): Component => {
    try {
      return render(...args);
    } catch (error) {
      row.failed = true;
      throw error;
    }
  });
  return { ...renderers, renderCall: guard(renderers.renderCall), renderResult: guard(renderers.renderResult) };
}

/** One captured call through Pi's own tool row with its owner's renderers, kept per key so redraws reuse it.
 * Undefined for a call the owner cannot draw truthfully (cancelled, or finished without a captured result) and for a row that fell back. */
function ownedChild(call: CapturedCall, renderers: ToolRenderers, expanded: boolean, draw: Draw, key: string): ToolExecutionComponent | undefined {
  if (call.status === "cancelled" || (call.status !== "running" && !call.result)) return undefined;
  let row = draw.rows.get(key);
  if (!row) {
    const created: OwnedRow = { quiet: true, failed: false };
    // Pi's tool row asks for a repaint from its own setters; forward only the owner's later requests (timers, partial results),
    // or every first draw would invalidate the Code Mode row it is drawing.
    const ui = { requestRender: () => { if (!created.quiet) draw.invalidate(); } } as unknown as TUI;
    draw.rows.set(key, created);
    created.component = new ToolExecutionComponent(call.toolName, call.toolCallId, call.args, { showImages: false, outputPad: 0 }, guarded(renderers, created), ui, draw.cwd);
    created.component.setArgsComplete();
    created.component.markExecutionStarted();
    row = created;
  }
  if (row.failed) return undefined;
  row.quiet = true;
  if (call.result && row.result !== call.result) {
    row.component!.updateResult({ ...call.result, isError: call.status === "error", durationMs: call.durationMs }, call.status === "running");
    row.result = call.result;
  }
  if (row.expanded !== expanded) {
    row.component!.setExpanded(expanded);
    row.expanded = expanded;
  }
  row.quiet = false;
  return row.failed ? undefined : row.component;
}

/** A nested call's rows drawn by its owner, exactly as its direct row; a collapsed toggle keeps only its header line.
 * Undefined when the call keeps today's row; a throwing owner falls back once and is not retried. Never throws. */
export function ownedLines(call: CapturedCall, renderers: ToolRenderers, expanded: boolean, draw: Draw, width: number): readonly string[] | undefined {
  if (renderers.renderShell !== "self") return undefined;
  try {
    const lines = ownedChild(call, renderers, expanded, draw, call.toolCallId)?.render(width);
    if (!lines || expanded || !TOGGLES.has(call.toolName)) return lines;
    return ["", lines.find(line => line.trim()) ?? ""];
  } catch {
    draw.rows.set(call.toolCallId, { quiet: false, failed: true });
    return undefined;
  }
}

/** Owned rows must recolor when Pi invalidates the Code Mode row after a theme change. Any other invalidation (a full redraw)
 * keeps their drawn rows, which change only with their own state, set through ownedChild. */
export function refreshOwned(rows: OwnedRows | undefined, theme: Theme): void {
  if (!rows) return;
  const colors = OWNER_COLORS.map(color => theme.fg(color, "")).join("");
  if (rows.colors === colors) return;
  rows.colors = colors;
  for (const row of rows.values()) {
    if (!row.component || row.failed) continue;
    row.quiet = true;
    row.component.invalidate();
    row.quiet = false;
  }
}
